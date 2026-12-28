# SR Emergency Lighting — Firebase sync health note

_22 Dec 2026. Branch `fix/concurrent-edit-conflict-guard`. Not merged, not deployed._

## Where the data lives

- Firebase Realtime Database, project `rawson-labs`, one shared record at **`sr-lighting/v1`**.
  Stewart has decided to stay on Firebase.
- The record holds `{ sites, current, reports, engineer, client, clientLogo, schemaVersion }`,
  plus the new `rev`, `updatedAt` and `updatedBy` fields.
- Each phone also keeps a copy in `localStorage` (`srEmergencyLighting_v1`) so it works offline.

## The problem on `main`

- Every save uploaded the **whole record** with a plain `PUT` (`syncUp`), so the last write won.
- A download (`pullAll`) **replaced** the phone's `sites`, `current` and `reports` with the cloud copy.
- When the phone came back online, the offline queue replayed its whole-record `PUT`.
- So if two devices edited at the same time, or one edited while offline, the later write could
  silently wipe the other engineer's BS 5266-1 checks.
- PR #2 (merged 9 Dec) fixed three related bugs but did not add merge or conflict protection.
- PR #1 proposed merging plus ETag writes. It is still open, conflicts with `main`, and predates
  PRs #4 and #5.

## What this branch changes

1. **Revision number.** Each guarded write stores `rev` (previous + 1), `updatedAt` and `updatedBy`
   (a random id for that device). A record without `rev`, meaning anything written before this change
   or by an older app version, counts as **rev 0**.
2. **Conditional writes.** Before writing, the app reads the record with `X-Firebase-ETag: true` and
   writes with `if-match: <etag>`. If anyone wrote in between, Firebase answers **412** and nothing is
   overwritten. The app then reads again, merges and retries, up to 6 times. Firebase sends
   `Access-Control-Expose-Headers: ETag`, and a headless Chrome check from a web origin could read
   the ETag. If the ETag still can't be read, the app writes without `if-match` and then **reads back**.
   If the read-back differs, it merges and retries.
3. **Base copy.** Each device stores the shared record as it last saw it (`srLightingBase_v1`, with
   its rev) and a dirty flag (`srLightingDirty_v1`) that is set on every local `save()`.
4. **Three-way merge** (`sync-guard.js`), comparing the base, this device's copy and the cloud copy:
   - If only one side changed something, that side is taken.
   - If both sides changed different things, both changes are kept.
   - Sites, fittings and advisories are matched by `id`. `current` and `reports` are merged together
     as one set of reports, matched by report id, so parking a round or opening another month never
     loses a report.
   - Faults and carry-forward lists have no ids. Additions from both sides are combined, and a
     removal is honoured. If both sides edited or removed entries, every entry from both sides is kept
     and the clash is flagged.
   - A deletion is honoured only if the other side didn't change that item. If one side deleted an
     item the other side edited, the item is kept and flagged.
   - If both devices started the same month separately, both reports are kept. The signed one becomes
     the open round if the other isn't signed.
   - If both sides changed the **same field** differently, this device's value stays in the record
     and the clash is flagged.
5. **Both copies kept.** Whenever a clash is flagged, a copy holding the base, this device's full
   record, the cloud's full record and the merged result is saved to
   **`sr-lighting/conflicts/<id>`** and on the phone (`srLightingConflicts_v1`). It sits next to `v1`,
   so an older app version replacing the whole of `v1` can't wipe it. An amber banner tells the
   engineer that another device changed the same record and both versions were saved.
6. **Downloads and the offline queue go through the same guarded sync.** A download no longer
   replaces unsynced edits on the phone, and queued offline writes are no longer replayed as blind
   `PUT`s.
7. **Older app versions.** If an older version overwrites the record, `rev` disappears or goes
   backwards. The next guarded sync notices, treats the stored base as unusable and merges as a
   safe union, so the older version's changes aren't lost.
8. **First sync after the update.** If a device has no base yet and nothing waiting to upload, it
   loads the shared record, as before. If its own copy differs and contains engineer-entered data,
   that copy is saved aside first. A brand-new phone holding only the starter round saves nothing.
9. The service worker cache is bumped to `sr-el-v3` so `sync-guard.js` is cached for offline use.

## Invariants after this change

- A guarded write never lands on top of a change it hasn't seen, because of `if-match` plus read-back.
- No report, site, fitting, fault or note from either side is dropped by a merge without a copy being
  kept. Same-field clashes keep both full records.
- Records without `rev` keep working and are treated as rev 0.

## Remaining limits

- **Older app versions still write blindly.** Until every phone and the office computer has loaded
  the new version, an old cached copy can still overwrite `v1`. The new versions detect this on their
  next sync and merge, but only while the overwritten device still has its own copy. Close and
  reopen the app on every device after release so the service worker updates.
- **Firebase rules for `sr-lighting/conflicts`** haven't been checked, because the database refuses
  unauthenticated reads. If the rules don't allow signed-in users to write there, the copy is still
  kept on the phone, but not in the cloud.
- **Storage size.** The base copy and conflict copies include photos, so they use `localStorage`
  space. If storage is full, the base is dropped and the next sync uses the safe union merge.
- **"Restore from back-up"** now goes through the merge, so months that exist only in the cloud are
  kept rather than replaced by the file.
- There is no screen yet for viewing or resolving conflict copies. They can be read from
  `sr-lighting/conflicts` in the Firebase console or from the phone's `localStorage`.

## Open PRs

- **PR #3** "Add a service worker so the app (and PDF library) open with no signal" is **superseded
  by PR #5**, which was merged on 10 Dec 2026 and added `sw.js` (`sr-el-v2`). PR #3 conflicts with
  `main` in both `index.html` and `sw.js`. Don't merge it. It is left open here and should be closed
  only when Stewart agrees.
- **PR #1** is still open and conflicting. This branch covers its concurrent-overwrite concern with a
  smaller change on top of current `main`.

## Tests

- `npm test`: 16 unit tests in `test/sync-guard.test.js`, run against an in-memory Firebase stand-in
  with ETag and `if-match`. They cover normal saves, a write racing between GET and PUT (412 retry),
  concurrent edits to different fields, a concurrent same-field edit with both copies kept,
  delete-vs-edit, starting a new month on two devices, legacy records without `rev`, an older app
  version overwriting, offline queue replay (including after the update with no base), Firebase
  array quirks, and a download while local edits are unsynced.
- `npm run build`: checks that the scripts parse, that `sync-guard.js` is loaded and cached, and
  that there are no blind whole-record writes.
- `test-fitting-persistence.html`: the existing browser test, 16/16 pass.
