// Static site: "build" = syntax-check every script and make sure index.html loads sync-guard.js
// and the service worker caches it for offline use.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const root = path.resolve(__dirname, "..");
let ok = true;
function fail(m) { console.error("BUILD FAIL: " + m); ok = false; }

["sync-guard.js", "sw.js"].forEach(f => {
  const r = spawnSync(process.execPath, ["--check", path.join(root, f)], { stdio: "inherit" });
  if (r.status !== 0) fail("syntax error in " + f);
});
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
if (!html.includes('<script src="sync-guard.js"><\/script>')) fail("index.html does not load sync-guard.js");
const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
if (!sw.includes("'./sync-guard.js'")) fail("sw.js does not cache sync-guard.js");
if (/cloudSend\("PUT",\s*"",\s*snapshot\(\)\)/.test(html)) fail("index.html still has a blind whole-record PUT");
const pull = html.slice(html.indexOf("function pullAll(){"), html.indexOf("function startStream(){"));
if (/d\.current\s*=\s*d\.current/.test(pull)) fail("pullAll still copies fields straight from the cloud download");
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
scripts.forEach((m, i) => {
  const f = path.join(os.tmpdir(), "sr-el-inline-" + i + ".js");
  fs.writeFileSync(f, m[1]);
  const r = spawnSync(process.execPath, ["--check", f], { stdio: "inherit" });
  if (r.status !== 0) fail("syntax error in inline script #" + i);
});
if (ok) console.log("BUILD OK: scripts parse, sync-guard wired in, no blind whole-record writes");
process.exit(ok ? 0 : 1);
