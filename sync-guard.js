/* SR Emergency Lighting — concurrent-edit guard (pure merge + helpers).
 *
 * The shared record lives at Firebase sr-lighting/v1 and used to be written with a
 * whole-record PUT (last writer wins). This module holds the pure, side-effect-free
 * three-way merge used by index.html so that two devices editing at the same time
 * never silently overwrite each other:
 *   base   = the shared record as this device last saw / wrote it
 *   local  = this device's current data
 *   remote = the shared record as it is in Firebase right now
 *
 * Rules
 *  - Only one side changed something  -> take that side.
 *  - Both sides made the same change  -> take it.
 *  - Both sides changed different things -> combine them.
 *  - Both sides changed the SAME thing differently -> keep the local value in the
 *    record and hand back the remote version as a "conflict copy" (index.html saves
 *    both full records to sr-lighting/conflicts and on the phone). Nothing is dropped.
 *  - Deletions are honoured only when the other side did not change the item; an item
 *    deleted on one side but edited on the other is kept and flagged.
 *  - Legacy records without "rev" are treated as rev 0.
 *
 * Firebase quirks handled: arrays come back as objects with numeric keys, and empty
 * arrays / null / "" are omitted, so undefined, null, "" and [] / {} compare equal.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SRSyncGuard = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var META = { rev: 1, updatedAt: 1, updatedBy: 1 };
  var MAX_DEPTH = 40;

  function isObj(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }
  function isNumKeyObj(x) {
    if (!isObj(x)) return false;
    var k = Object.keys(x);
    return k.length > 0 && k.every(function (n) { return /^\d+$/.test(n); });
  }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

  /* Turn Firebase's numeric-key objects back into arrays and drop meta fields. */
  function canon(x, depth) {
    depth = depth || 0;
    if (depth > MAX_DEPTH || x === null || typeof x !== "object") return x;
    if (Array.isArray(x) || isNumKeyObj(x)) {
      var arr = Array.isArray(x) ? x : Object.keys(x).sort(function (a, b) { return a - b; }).map(function (k) { return x[k]; });
      return arr.map(function (v) { return canon(v, depth + 1); });
    }
    var o = {};
    Object.keys(x).forEach(function (k) {
      var v = canon(x[k], depth + 1);
      if (v === undefined) return;
      o[k] = v;
    });
    return o;
  }

  function isEmpty(x) {
    if (x === undefined || x === null || x === "") return true;
    if (Array.isArray(x)) return x.every(function (v) { return isEmpty(v); });
    if (isObj(x)) return Object.keys(x).every(function (k) { return META[k] || isEmpty(x[k]); });
    return false;
  }

  function stable(x) {
    if (Array.isArray(x)) return "[" + x.map(stable).join(",") + "]";
    if (isObj(x)) return "{" + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ":" + stable(x[k]); }).join(",") + "}";
    return JSON.stringify(x === undefined ? null : x);
  }

  function eq(a, b) {
    if (isEmpty(a) && isEmpty(b)) return true;
    if (isEmpty(a) || isEmpty(b)) return false;
    if (typeof a !== "object" && typeof b !== "object") return a === b;
    return stable(a) === stable(b);
  }

  function revOf(rec) {
    var r = rec && +rec.rev;
    return (typeof r === "number" && isFinite(r) && r > 0) ? Math.floor(r) : 0;
  }

  /* The data part of a record: canonical, without rev/updatedAt/updatedBy. */
  function dataOf(rec) {
    if (!rec || typeof rec !== "object") return null;
    var d = canon(rec);
    Object.keys(META).forEach(function (k) { delete d[k]; });
    if (d.sites !== undefined && !Array.isArray(d.sites)) d.sites = [];
    if (d.reports !== undefined && !Array.isArray(d.reports)) d.reports = asList(d.reports);
    if (!d.reports) d.reports = [];
    return d;
  }
  function asList(x) {
    if (!x) return [];
    if (Array.isArray(x)) return x;
    if (isObj(x)) return Object.keys(x).map(function (k) { return x[k]; });
    return [];
  }

  /* ---------- three-way merge ---------- */

  function keyedId(list) {
    if (!Array.isArray(list)) return false;
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!isObj(it) || typeof it.id !== "string" || !it.id) return false;
      if (seen[it.id]) return false;
      seen[it.id] = 1;
    }
    return true;
  }

  function Merger() { this.conflicts = []; this.copies = []; }
  Merger.prototype.flag = function (path, base, local, remote, note) {
    this.conflicts.push({ path: path, note: note || "both changed", base: clone(base), local: clone(local), remote: clone(remote) });
  };

  Merger.prototype.merge = function (base, local, remote, path, depth) {
    depth = depth || 0;
    if (eq(local, remote)) return clone(local);
    if (eq(local, base)) return clone(remote);
    if (eq(remote, base)) return clone(local);
    /* both changed, differently */
    if (depth < MAX_DEPTH) {
      if ((isObj(local) || isEmpty(local)) && (isObj(remote) || isEmpty(remote)) && (isObj(base) || isEmpty(base))
          && (isObj(local) || isObj(remote))) {
        return this.mergeObj(isObj(base) ? base : {}, isObj(local) ? local : {}, isObj(remote) ? remote : {}, path, depth);
      }
      if ((Array.isArray(local) || isEmpty(local)) && (Array.isArray(remote) || isEmpty(remote)) && (Array.isArray(base) || isEmpty(base))
          && (Array.isArray(local) || Array.isArray(remote))) {
        var b = Array.isArray(base) ? base : [], l = Array.isArray(local) ? local : [], r = Array.isArray(remote) ? remote : [];
        if (keyedId(b) && keyedId(l) && keyedId(r)) return this.mergeKeyed(b, l, r, path, depth);
        return this.mergeList(b, l, r, path);
      }
    }
    this.flag(path, base, local, remote);
    return clone(local);
  };

  Merger.prototype.mergeObj = function (base, local, remote, path, depth) {
    var out = {}, keys = {}, self = this;
    [remote, local, base].forEach(function (o) { Object.keys(o).forEach(function (k) { keys[k] = 1; }); });
    Object.keys(keys).forEach(function (k) {
      var v = self.merge(base[k], local[k], remote[k], path ? path + "." + k : k, depth + 1);
      if (v !== undefined) out[k] = v;
    });
    return out;
  };

  /* Arrays of objects with unique string ids: sites, fittings, advisories. */
  Merger.prototype.mergeKeyed = function (base, local, remote, path, depth) {
    var self = this, idx = function (list) { var m = {}; list.forEach(function (x) { m[x.id] = x; }); return m; };
    var B = idx(base), L = idx(local), R = idx(remote), out = [], done = {};
    function side(id) {
      var b = B[id], l = L[id], r = R[id], p = path + "[" + id + "]";
      if (l && r) return self.merge(b, l, r, p, depth + 1);
      if (!l && !r) return undefined;               /* deleted on both sides */
      if (b && !l && r) {                            /* deleted locally */
        if (eq(r, b)) return undefined;
        self.flag(p, b, undefined, r, "deleted on this device but changed elsewhere — kept");
        return clone(r);
      }
      if (b && l && !r) {                            /* deleted remotely */
        if (eq(l, b)) return undefined;
        self.flag(p, b, l, undefined, "deleted elsewhere but changed on this device — kept");
        return clone(l);
      }
      if (!b && l && !r) return clone(l);            /* added locally */
      if (!b && !l && r) return clone(r);            /* added remotely */
      return undefined;
    }
    /* keep remote order, then this device's order for items only it has */
    remote.concat(local).forEach(function (x) {
      if (done[x.id]) return;
      done[x.id] = 1;
      var v = side(x.id);
      if (v !== undefined) out.push(v);
    });
    return out;
  };

  /* Lists without ids (faults, carry-forward faults, photos…). */
  Merger.prototype.mergeList = function (base, local, remote, path) {
    var self = this;
    function minus(a, b) { /* items of a not in b (multiset by content) */
      var pool = b.map(stable), out = [];
      a.forEach(function (x) { var i = pool.indexOf(stable(x)); if (i >= 0) pool.splice(i, 1); else out.push(x); });
      return out;
    }
    var localRemoved = minus(base, local), remoteRemoved = minus(base, remote);
    var edited = localRemoved.length && remoteRemoved.length;
    if (edited) {
      /* both sides removed/edited entries: can't tell edits from deletions apart, so keep
         every version from both sides and flag it. */
      self.flag(path, base, local, remote, "list changed on both devices — every entry from both kept");
      var out = clone(remote), have = remote.map(stable);
      local.forEach(function (x) { if (have.indexOf(stable(x)) < 0) { out.push(clone(x)); have.push(stable(x)); } });
      return out;
    }
    /* union of additions, honour the removals made by whichever side removed */
    var removed = localRemoved.concat(remoteRemoved).map(stable);
    var res = [], pool = removed.slice();
    function drop(x) { var i = pool.indexOf(stable(x)); if (i >= 0) { pool.splice(i, 1); return true; } return false; }
    var seen = {};
    remote.forEach(function (x) { if (!drop(x)) { res.push(clone(x)); } });
    var remoteAll = remote.concat(remoteRemoved).map(stable);
    local.forEach(function (x) {
      var s = stable(x);
      var inRemoteSide = remoteAll.indexOf(s) >= 0;
      if (inRemoteSide) { remoteAll.splice(remoteAll.indexOf(s), 1); return; }
      /* added locally */
      if (!drop(x)) res.push(clone(x));
    });
    return res;
  };

  /* ---------- reports: current + reports treated as one set keyed by report id ---------- */

  function rkey(r) {
    if (!r) return null;
    if (typeof r.id === "string" && r.id) return "id:" + r.id;
    return "mt:" + (r.month || "") + "|" + (r.type || "monthly");
  }
  function reportSet(d) {
    var m = {};
    if (!d) return m;
    asList(d.reports).forEach(function (r) { if (r && typeof r === "object") { var k = rkey(r); if (!m[k]) m[k] = r; } });
    if (d.current && typeof d.current === "object") m[rkey(d.current)] = d.current; /* current wins over a stale parked copy */
    return m;
  }
  function sortReports(list) {
    return list.sort(function (a, b) {
      if (a.month !== b.month) return a.month < b.month ? 1 : -1;
      return (a.type === "annual" ? 1 : 0) - (b.type === "annual" ? 1 : 0);
    });
  }
  function label(r) { return r ? (r.month || "?") + (r.type === "annual" ? " annual" : "") : "none"; }

  Merger.prototype.mergeReports = function (base, local, remote, copies) {
    var self = this;
    var B = reportSet(base), L = reportSet(local), R = reportSet(remote);
    var keys = {}, merged = {};
    [R, L, B].forEach(function (m) { Object.keys(m).forEach(function (k) { keys[k] = 1; }); });
    Object.keys(keys).forEach(function (k) {
      var b = B[k], l = L[k], r = R[k], p = "reports[" + label(l || r || b) + "]";
      if (l && r) { merged[k] = self.merge(b, l, r, p, 1); return; }
      if (!l && !r) return;
      if (b && !l && r) { if (eq(r, b)) return; self.flag(p, b, undefined, r, "removed on this device but changed elsewhere — kept"); merged[k] = clone(r); return; }
      if (b && l && !r) { if (eq(l, b)) return; self.flag(p, b, l, undefined, "removed elsewhere but changed on this device — kept"); merged[k] = clone(l); return; }
      merged[k] = clone(l || r);
    });

    var bk = base && base.current ? rkey(base.current) : null;
    var lk = local && local.current ? rkey(local.current) : null;
    var rk = remote && remote.current ? rkey(remote.current) : null;
    var ck;
    if (lk === rk) ck = lk;
    else if (lk === bk) ck = rk;
    else if (rk === bk) ck = lk;
    else {
      /* both devices moved to a different open round */
      ck = lk;
      this.conflicts.push({ path: "current", note: "each device has a different round open — this device's round stays open, the other is kept under Previous reports",
        local: label(local.current), remote: label(remote.current) });
    }
    if (!ck || !merged[ck]) ck = lk && merged[lk] ? lk : (rk && merged[rk] ? rk : Object.keys(merged)[0]);
    var current = ck ? merged[ck] : clone(local && local.current);
    var reports = Object.keys(merged).filter(function (k) { return k !== ck; }).map(function (k) { return merged[k]; });

    /* Two reports for the same month + type (e.g. both devices started the month offline):
       keep both; the less complete one is parked under Previous reports. */
    var slot = {};
    function slotKey(r) { return (r.month || "") + "|" + (r.type || "monthly"); }
    if (current) slot[slotKey(current)] = true;
    var keep = [];
    sortReports(reports).forEach(function (r) {
      var s = slotKey(r);
      if (slot[s]) {
        var dupNote = "two separate reports for " + label(r);
        if (current && slotKey(current) === s && !current.done && r.done) {
          /* the signed one should be the open round; park the unsigned one */
          keep.push(current); current = r;
        } else keep.push(r);
        self.conflicts.push({ path: "reports[" + label(r) + "]", note: dupNote + " — both kept" });
      } else { slot[s] = true; keep.push(r); }
    });
    return { current: current, reports: sortReports(keep) };
  };

  /* Merge local into remote given the base both started from.
     base may be null (device has never synced with this version): then a missing value is
     treated as "unknown", so nothing that exists on either side is dropped. */
  function merge3(base, local, remote) {
    var m = new Merger();
    var L = dataOf(local) || {}, R = dataOf(remote) || {};
    var B = base ? dataOf(base) : null;
    var noBase = !B;
    if (noBase) B = {};
    var out = {};
    var keys = {};
    [R, L, B].forEach(function (o) { Object.keys(o).forEach(function (k) { if (k !== "current" && k !== "reports" && !META[k]) keys[k] = 1; }); });
    Object.keys(keys).forEach(function (k) {
      var b = B[k], l = L[k], r = R[k];
      if (noBase && k === "sites") {
        /* no base: union sites by id, merging same-id sites field by field without dropping */
        b = []; l = asList(l); r = asList(r);
      }
      var v = m.merge(b, l, r, k, 1);
      if (v !== undefined) out[k] = v;
    });
    var rr = m.mergeReports(noBase ? null : B, L, R);
    out.current = rr.current;
    out.reports = rr.reports;
    return { merged: out, conflicts: m.conflicts, noBase: noBase };
  }

  function sameData(a, b) {
    var A = dataOf(a), B = dataOf(b);
    if (!A || !B) return A === B;
    return eq(A, B);
  }


  /* Does a device copy hold any engineer-entered test data? Used to avoid saving a
     "conflict" copy of the untouched starter round on a brand-new phone. */
  function hasEngineerData(d) {
    if (!d) return false;
    if (asList(d.reports).length) return true;
    var r = d.current || {};
    if (r.done || r.sig || r.revisedDate) return true;
    var res = r.results || {};
    var ids = Object.keys(res);
    for (var j = 0; j < ids.length; j++) {
      var x = res[ids[j]] || {};
      if (x.checked || (x.faults && x.faults.length) || x.note || x.fireNote || x.testNote || x.testAdvisory || x.fire) return true;
      var fr = x.results || {};
      if (Object.keys(fr).some(function (k) { return fr[k] && (fr[k].status || fr[k].note); })) return true;
    }
    var sites = asList(d.sites);
    for (var k = 0; k < sites.length; k++) {
      var st = sites[k] || {};
      if (st.notes) return true;
      if ((st.advisories || []).length) return true;
      if ((st.fittings || []).some(function (f) { return f && f.notes; })) return true;
    }
    return false;
  }

  /* ---------- sync protocol (transport injected, so it is unit-testable) ----------
   *
   * io.getRoot()            -> Promise<{status, data, etag}>   GET sr-lighting/v1 with X-Firebase-ETag
   * io.putRoot(body, etag)  -> Promise<{status, etag}>        PUT; with if-match when etag given; 412 = changed
   * io.putConflict(id, rec) -> Promise                        PUT sr-lighting/conflicts/<id>
   * io.saveConflictLocal(rec)                                 keep a copy on this device
   *
   * state = { base, baseRev, dirty, clientId }
   * returns Promise<{ status: "clean"|"written"|"merged"|"seeded"|"error",
   *                   record, conflicts, conflictCopies, state, error }>
   */
  function sync(io, localSnap, state, opts) {
    opts = opts || {};
    var maxTries = opts.maxTries || 6;
    var st = { base: state.base || null, baseRev: state.baseRev || 0, dirty: !!state.dirty, clientId: state.clientId || "unknown" };
    var conflicts = [], copies = [], etagUnsupported = false;

    function conflictId() {
      return "c" + Date.now().toString(36) + "-" + String(st.clientId).replace(/[^\w-]/g, "").slice(0, 24) + "-" + Math.random().toString(36).slice(2, 6);
    }
    function keepCopies(list) {
      return Promise.all(list.map(function (c) {
        try { io.saveConflictLocal && io.saveConflictLocal(c); } catch (e) {}
        return Promise.resolve().then(function () { return io.putConflict && io.putConflict(c.id, c); })
          .then(function () { c.uploaded = true; }, function () { c.uploaded = false; });
      }));
    }
    function attempt(n) {
      return io.getRoot().then(function (got) {
        if (got.status === 401 || got.status === 403) throw new Error("auth");
        if (got.status && got.status >= 400) throw new Error("HTTP " + got.status);
        var remote = got.data && typeof got.data === "object" ? got.data : null;
        var etag = etagUnsupported ? null : (got.etag || null);
        var local = dataOf(localSnap);

        if (!remote || !remote.sites) {
          /* nothing in the cloud yet: create it, but only if still empty */
          var seed = clone(local); seed.rev = 1; seed.updatedAt = Date.now(); seed.updatedBy = st.clientId;
          return io.putRoot(seed, remote === null && etag ? etag : null).then(function (w) {
            if (w.status === 412) return retry(n);
            if (w.status >= 400) throw new Error("HTTP " + w.status);
            st.base = dataOf(seed); st.baseRev = 1; st.dirty = false;
            return { status: "seeded", record: seed, conflicts: conflicts, conflictCopies: copies, state: st };
          });
        }

        var remoteRev = revOf(remote);
        var remoteData = dataOf(remote);
        /* Unsynced local edits: flagged dirty, or (flag lost) local differs from the stored base. */
        var localChanged = st.dirty || (!!st.base && !sameData(local, st.base));
        var baseUsable = !!st.base && st.baseRev === remoteRev && sameData(st.base, remoteData);

        var out, status;
        if (sameData(local, remoteData)) {
          st.base = remoteData; st.baseRev = remoteRev; st.dirty = false;
          return { status: "clean", record: remoteData, conflicts: [], conflictCopies: [], state: st };
        }
        if (baseUsable && !localChanged) {
          /* nothing changed here since last sync: take the cloud copy */
          st.base = remoteData; st.baseRev = remoteRev;
          return { status: "clean", record: remoteData, conflicts: [], conflictCopies: [], state: st };
        }
        if (baseUsable) {
          out = clone(local); status = "written";
        } else {
          /* the cloud moved on since this device last synced (or this device has no base yet) */
          /* baseRev > remoteRev means an older app version overwrote the record and dropped rev.
             The stored base is still the last shared record this device synced, so keep using it
             as the merge base: a field the old app changed (and this device did not) is then taken
             from the old app's record instead of being treated as a clash and kept as this
             device's older value. */
          var base = st.base || null;
          if (!localChanged && st.base && sameData(local, st.base)) {
            st.base = remoteData; st.baseRev = remoteRev;
            return { status: "clean", record: remoteData, conflicts: [], conflictCopies: [], state: st };
          }
          if (!st.dirty && !st.base) {
            /* never synced with this version and nothing waiting to go up: the cloud is the
               shared truth, but keep this device's copy aside if it differs. */
            var cp = { id: conflictId(), at: new Date().toISOString(), clientId: st.clientId,
              reason: "device copy differed from the shared record on first sync with the conflict guard",
              paths: [], deviceCopy: clone(local), sharedCopy: clone(remoteData) };
            if (hasEngineerData(local)) copies.push(cp);
            return keepCopies(copies).then(function () {
              st.base = remoteData; st.baseRev = remoteRev;
              return { status: "clean", record: remoteData, conflicts: [], conflictCopies: copies.slice(), state: st, keptDeviceCopy: copies.length > 0 };
            });
          }
          var m = merge3(base, local, remoteData);
          out = m.merged; status = "merged";
          if (m.conflicts.length) {
            conflicts = conflicts.concat(m.conflicts);
            copies.push({ id: conflictId(), at: new Date().toISOString(), clientId: st.clientId,
              reason: "concurrent edits", paths: m.conflicts.map(function (c) { return c.path + ": " + c.note; }),
              details: m.conflicts, baseCopy: base ? clone(base) : null,
              deviceCopy: clone(local), sharedCopy: clone(remoteData), mergedCopy: clone(out) });
          }
        }
        out.rev = remoteRev + 1;
        out.updatedAt = Date.now();
        out.updatedBy = st.clientId;
        var pending = copies.filter(function (c) { return !c.saved; });
        pending.forEach(function (c) { c.saved = true; });
        return keepCopies(pending).then(function () {
          return io.putRoot(out, etag);
        }).then(function (w) {
          if (w.status === 412) return retry(n);
          if (w.status === 400 && etag) { etagUnsupported = true; return retry(n); }
          if (w.status >= 400) throw new Error("HTTP " + w.status);
          /* Read back: catches a write from an older app version that landed after ours. */
          return io.getRoot().then(function (back) {
            var bd = back.data && back.data.sites ? back.data : null;
            if (bd && !sameData(bd, out)) return retry(n);
            st.base = dataOf(out); st.baseRev = out.rev; st.dirty = false;
            return { status: status, record: dataOf(out), rev: out.rev, conflicts: conflicts, conflictCopies: copies, state: st };
          });
        });
      });
    }
    function retry(n) {
      if (n + 1 >= maxTries) return Promise.reject(new Error("sync busy"));
      return new Promise(function (res) { setTimeout(res, 50 * (n + 1)); }).then(function () { return attempt(n + 1); });
    }
    return attempt(0);
  }

  return {
    canon: canon, eq: eq, revOf: revOf, dataOf: dataOf, clone: clone,
    merge3: merge3, sameData: sameData, stable: stable, rkey: rkey, sync: sync
  };
});
