/* Browser regression: pending-debounce race window + cloud read cap (PR #6).
 * Runs the real app against a local mock Firebase (dummy data only, never the live project).
 *   node test/race-window.browser.js
 * Needs playwright-core (PLAYWRIGHT_CORE env or the default path) and Chrome (CHROME env).
 */
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { spawn } = require("child_process");
const ROOT = path.resolve(__dirname, "..");
const PW = process.env.PLAYWRIGHT_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core";
const { chromium } = require(PW);
const PORT = +(process.env.PORT || 8797), MOCK = "http://localhost:" + PORT;
const READ_CAP = 4; /* cloud GETs of sr-lighting/v1 after the other device's write; the bug made 350-400 */

const req = (m, p, b) => new Promise((res, rej) => { const r = http.request(MOCK + p, { method: m }, x => { let d = ""; x.on("data", c => d += c); x.on("end", () => res(d)); }); r.on("error", rej); if (b) r.write(b); r.end(); });
const state = async () => JSON.parse(await req("GET", "/__state"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  -- " + detail : "")); };

function fixture() { return { rev: 5, sites: [{ id: "t1", name: "TEST Site One", notes: "", fittings: [], advisories: [] }, { id: "t2", name: "TEST Site Two", notes: "", fittings: [], advisories: [] }], current: { id: "rDec", month: "2026-12", type: "monthly", done: false, results: { t1: { checked: false, faults: [], note: "" }, t2: { checked: false, faults: [], note: "" } } }, reports: [], engineer: "TEST", client: "TEST CLIENT", schemaVersion: 2 }; }

async function device(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", e => errs.push(e.message));
  await page.goto(MOCK + "/");
  await page.selectOption("#who", name); await page.fill("#pw", "TEST-dummy-pw"); await page.click("#inBtn");
  await page.waitForSelector("#app", { state: "visible" }); await sleep(1500);
  await page.evaluate(() => { window.__n = 0; const os = SRSyncGuard.sync; SRSyncGuard.sync = function () { window.__n++; return os.apply(this, arguments); }; });
  return { ctx, page, errs };
}
const afterLegacy = log => { const i = log.map(l => l.startsWith("LEGACY")).lastIndexOf(true); return log.slice(i + 1); };
const reads = log => afterLegacy(log).filter(l => l.startsWith("GET")).length;

(async () => {
  /* serve a copy of the app pointed at the mock */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-el-race-"));
  for (const f of ["index.html", "sync-guard.js", "sw.js"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  let html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  html = html.split("https://rawson-labs-default-rtdb.europe-west1.firebasedatabase.app").join(MOCK)
    .split("https://identitytoolkit.googleapis.com").join(MOCK + "/identity")
    .split("https://securetoken.googleapis.com").join(MOCK);
  fs.writeFileSync(path.join(dir, "index.html"), html);
  const mock = spawn(process.execPath, [path.join(__dirname, "mock-firebase.js")], { env: { ...process.env, PORT: String(PORT), APPDIR: dir }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) { try { await req("GET", "/__state"); break; } catch (e) { await sleep(100); } }
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  try {
    /* 1. Another (new-app) device writes, then this phone saves 0..800 ms later, inside its own debounce window. */
    for (const delay of [0, 5, 20, 100, 300, 600, 800]) {
      await req("GET", "/__reset"); await req("POST", "/__seed", JSON.stringify(fixture()));
      const A = await device(browser, "Ryan Harper");
      const cur = (await state()).store; const rem = JSON.parse(JSON.stringify(cur));
      rem.sites[1].notes = "B checked site two, all ok"; rem.rev = (cur.rev || 0) + 1; rem.updatedBy = "deviceB";
      await req("POST", "/__legacyput", JSON.stringify(rem));
      if (delay) await sleep(delay);
      await A.page.evaluate(() => { db.current.results.t1.note = "A checked site one"; save(); });
      await sleep(3500);
      const s = await state();
      const aT2 = await A.page.evaluate(() => db.sites[1].notes);
      const n = await A.page.evaluate(() => window.__n);
      const both = s.store.sites[1].notes === "B checked site two, all ok" && s.store.current.results.t1.note === "A checked site one";
      check(`race delay ${delay} ms: cloud keeps B's site two note and A's site one note`, both, JSON.stringify({ t2: s.store.sites[1].notes, t1: s.store.current.results.t1.note }));
      check(`race delay ${delay} ms: A's phone shows B's site two note`, aT2 === "B checked site two, all ok", JSON.stringify(aT2));
      const puts = afterLegacy(s.log).filter(l => l.startsWith("PUT "));
      check(`race delay ${delay} ms: no later write drops B's note`, puts.every(l => l.includes('t2="B checked site two, all ok"')), puts.join(" | "));
      check(`race delay ${delay} ms: cloud reads after B's write <= ${READ_CAP} (no burst)`, reads(s.log) <= READ_CAP, `reads=${reads(s.log)} syncCalls=${n}`);
      check(`race delay ${delay} ms: no page errors`, A.errs.length === 0, A.errs.join(" | "));
      await A.ctx.close();
    }
    /* 2. Older app version overwrites (rev dropped) and changes a note this phone already had;
          this phone saves straight after, inside the debounce window. */
    for (const delay of [0, 20]) {
      await req("GET", "/__reset"); await req("POST", "/__seed", JSON.stringify(fixture()));
      const A = await device(browser, "Ryan Harper");
      await A.page.evaluate(() => { db.sites[1].notes = "A earlier note on site two"; db.sites[0].notes = "A earlier note on site one"; save(); });
      await sleep(2000);
      const cur = (await state()).store; const old = JSON.parse(JSON.stringify(cur));
      delete old.rev; delete old.updatedAt; delete old.updatedBy;
      old.sites[0].notes = "OLD APP note on site one";
      await req("POST", "/__legacyput", JSON.stringify(old));
      if (delay) await sleep(delay);
      await A.page.evaluate(() => { db.current.results.t1.note = "A checked site one"; save(); });
      await sleep(3500);
      const s = await state();
      check(`old-app overwrite, delay ${delay} ms: old app's note kept in cloud`, s.store.sites[0].notes === "OLD APP note on site one", JSON.stringify(s.store.sites[0].notes));
      check(`old-app overwrite, delay ${delay} ms: A's new note and earlier site two note kept`, s.store.current.results.t1.note === "A checked site one" && s.store.sites[1].notes === "A earlier note on site two");
      check(`old-app overwrite, delay ${delay} ms: rev restored`, s.store.rev >= 1, "rev=" + s.store.rev);
      check(`old-app overwrite, delay ${delay} ms: cloud reads after overwrite <= ${READ_CAP}`, reads(s.log) <= READ_CAP, "reads=" + reads(s.log));
      await A.ctx.close();
    }
    /* 3. Edit made while a sync is in flight, while another device's change is being merged. */
    {
      await req("GET", "/__reset"); await req("POST", "/__seed", JSON.stringify(fixture()));
      const A = await device(browser, "Ryan Harper");
      const cur = (await state()).store; const rem = JSON.parse(JSON.stringify(cur));
      rem.sites[1].notes = "B checked site two, all ok"; rem.rev = (cur.rev || 0) + 1; rem.updatedBy = "deviceB";
      await req("POST", "/__legacyput", JSON.stringify(rem));
      await A.page.evaluate(async () => {
        db.current.results.t1.note = "A checked site one"; save();
        const p = syncNow();               /* sync starts now, snapshot taken */
        db.sites[0].notes = "A typed during sync"; save();  /* edit while in flight */
        await p;
      });
      await sleep(3500);
      const s = await state();
      check("edit during in-flight sync: B's note, A's note and the mid-sync edit all in cloud",
        s.store.sites[1].notes === "B checked site two, all ok" && s.store.current.results.t1.note === "A checked site one" && s.store.sites[0].notes === "A typed during sync",
        JSON.stringify({ t2: s.store.sites[1].notes, t1: s.store.current.results.t1.note, t1site: s.store.sites[0].notes }));
      check("edit during in-flight sync: cloud reads after B's write <= " + READ_CAP, reads(s.log) <= READ_CAP, "reads=" + reads(s.log));
      await A.ctx.close();
    }
  } finally {
    await browser.close(); mock.kill(); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`TOTAL ${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
