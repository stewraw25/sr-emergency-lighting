// Minimal in-memory Firebase RTDB REST stand-in with ETag / if-match semantics.
const G = require("../sync-guard.js");

function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

class FakeDb {
  constructor(initial) { this.root = clone(initial) || null; this.conflicts = {}; this.version = 1; this.log = []; this.hideEtag = false; this.beforePut = null; }
  etag() { return '"e' + this.version + '"'; }
  // Firebase drops null, "", empty arrays/objects and turns arrays into objects when sparse — keep simple here.
  io(clientName) {
    const db = this;
    return {
      getRoot: async () => { db.log.push(clientName + " GET"); return { status: 200, data: clone(db.root), etag: db.hideEtag ? null : db.etag() }; },
      putRoot: async (body, etag) => {
        if (db.beforePut) { const f = db.beforePut; db.beforePut = null; await f(db); }
        if (etag && etag !== db.etag()) { db.log.push(clientName + " PUT 412"); return { status: 412 }; }
        db.root = clone(body); db.version++; db.log.push(clientName + " PUT ok");
        return { status: 200 };
      },
      putConflict: async (id, rec) => { db.conflicts[id] = clone(rec); },
      saveConflictLocal: (rec) => { (db.localCopies = db.localCopies || []).push(clone(rec)); }
    };
  }
  // an older app version: blind whole-record PUT, drops rev
  legacyPut(rec) { this.root = clone(rec); this.version++; }
}

class Device {
  constructor(db, name, data) { this.db = db; this.name = name; this.data = clone(data); this.base = null; this.baseRev = 0; this.dirty = false; this.queue = []; this.online = true; this.results = []; this.localCopies = []; }
  edit(fn) { fn(this.data); this.dirty = true; if (!this.online) this.queue = [{ m: "PUT", p: "" }]; }
  async sync() {
    if (!this.online) return null;
    const io = this.db.io(this.name);
    const self = this;
    io.saveConflictLocal = (r) => self.localCopies.push(clone(r));
    const res = await G.sync(io, this.data, { base: this.base, baseRev: this.baseRev, dirty: this.dirty, clientId: this.name });
    this.results.push(res);
    this.base = res.state.base; this.baseRev = res.state.baseRev; this.dirty = res.state.dirty;
    if (res.record) this.data = Object.assign({}, clone(res.record), pickMeta(this.data));
    this.queue = [];
    return res;
  }
  // offline queue replay on reconnect
  async flush() { this.online = true; if (this.queue.length) this.dirty = true; return this.sync(); }
}
function pickMeta(d) { const o = {}; ["engineer", "client"].forEach(k => { if (d[k] !== undefined && o[k] === undefined) o[k] = d[k]; }); return {}; }

function fixture() {
  return {
    sites: [
      { id: "cs1", name: "Charles Street", fittings: [{ id: "f1", location: "Hall", type: "bulkhead", notes: "" }], advisories: [] },
      { id: "cs2", name: "7A Charles Street", fittings: [{ id: "f2", location: "Stairs", type: "bulkhead", notes: "" }], advisories: [] }
    ],
    current: { id: "rDec", month: "2026-12", type: "monthly", done: false, engineer: "", results: {
      cs1: { checked: false, faults: [], note: "" }, cs2: { checked: false, faults: [], note: "" } } },
    reports: [{ id: "rNov", month: "2026-11", type: "monthly", done: true, engineer: "Ryan", results: { cs1: { checked: true, faults: [], note: "Nov ok" } } }],
    engineer: "Ryan", client: "Wingetts", schemaVersion: 2
  };
}

module.exports = { FakeDb, Device, fixture, clone };
