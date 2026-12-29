# FORMAT.md — the binding contract for EPSNodes

Naming (2026-07-18 rebrand, refined same day): the PACK is **EPSNodes**
everywhere a user sees it (node-browser category, Settings section, About
badge); the REPO/install folder is **`comfyui-epsnodes`**, matching the
sibling plugins' `comfyui-*` convention (owner decision). The python
module `lora_library/`, the `/lora_library/*` route prefix, and the
`LoraLibrary*` node class ids are the pack's first FEATURE FAMILY and stay
frozen (§8) — future non-lora features arrive as sibling modules under the
same EPSNodes banner, without repo churn. `LoraLibraryNotebook`'s display
name is **"EPS Prompt Notebook"** (it stores prompts; the original name was a
misnomer).

This document is BINDING, in the comfyui-photoshop-bridge PROTOCOL.md sense:
the backend (`lora_library/`), the frontend (`web/`), and the on-disk file
formats must all match what is written here. Any interface change amends this
file FIRST, in the same commit as the code. Section numbers are stable —
cite them in code comments as `FORMAT.md §N`.

New here? Read [DEVELOPING.md](DEVELOPING.md) first: a short architecture
map, module ownership and where to add a node, route or panel control. This
file is the contract it cites by section.

Contents: §1 library directory · §2 security posture · §3 notebook markdown
grammar · §4 set files · §5 HTTP routes · §6 nodes · §7 frontend surfaces ·
§8 versioning & stability · §9 Node Audit.

---

## §1 The library directory

One directory holds everything a user shares between machines:

```
<library_dir>/
  loras.md          # default notebook file (§3) — users may add more .md files
  sets/             # one JSON file per saved LoRA set (§4)
    <slug>.json
  lora_sets_layout.json     # §4.2 sets layout: groups + display order (v0.65.0)
  lora_picker.json          # §6.13 LoRA Picker favorites/recents
  resolution_presets.json   # §6.5 M3 EPS Resolution size presets
```

- `library_dir` is persisted server-side in `<comfyui user dir>/lora_library/
  config.json` as `{"library_dir": "<absolute path>"}`. When unset, the
  default is `<comfyui user dir>/lora_library/library/`.
- The whole point of the setting is that it may point ANYWHERE the server
  process can read/write — a NAS share (`\\nas\share\comfy-library`, a mounted
  volume, a Dropbox folder). Multi-machine sharing = both machines' ComfyUIs
  pointing at the same directory. This is the design center (owner
  requirement), not an edge case.
- The notebook node's `file` value resolves per
  `LibraryContext.resolve_notebook_file`: relative → under `library_dir`;
  absolute (incl. UNC) → used as-is. Set files are ALWAYS under
  `<library_dir>/sets/` — sets are library-wide, not per-workflow.
- Writes are atomic (same-directory temp file + `os.replace`) and preserve
  the target file's dominant line-ending style (§3.6). Never call
  `os.path.relpath` against ComfyUI dirs (cross-drive crash on Windows).

**Cross-OS foreign-absolute paths (v0.84.0, owner report 2026-08-28).** A
value absolute in the OTHER platform's syntax — a Windows drive-letter/UNC
path read on macOS/Linux, or a POSIX path read on Windows — is NOT
`is_absolute()` under this platform's own `Path` flavor, so it used to join
WHOLE under `library_dir`: `Z:\docs\short_prompts.md` became
`…/personal_folder/docs/Z:\docs\short_prompts.md`, which a real gvfs mount
rejects with `[Errno 22]` (`:` and `\` are legal POSIX filename chars, so
nothing objects earlier). `context.is_foreign_absolute` (explicit
`PureWindowsPath`/`PurePosixPath`, never a bare `Path`) now catches it at
every `is_absolute()` decision point. The Notebook/Prompt Builder resolvers
HEAL it — `heal_foreign_absolute` tries tails of the foreign path's own
segments under `library_dir`, longest first, taking the first that EXISTS and
otherwise the longest candidate so error text names something sane. Healing
is UNCONDITIONAL and read-only: it fires only on a value that cannot resolve
locally and never rewrites the stored widget (contrast §7.6's model healing,
which rewrites values that might legitimately differ, hence its setting).
fs-browse and the Frame Saver have no library folder to heal against, so
they 400 cleanly instead of browsing the wrong place.
`LibraryContext.relativize_library_path` is the forward fix: a path inside
`library_dir` is stored RELATIVE, portable by construction.

**gvfs/FUSE mounts can't rename-over-existing (v0.80.1, owner traceback
2026-08-25).** On the owner's Linux box the share is mounted via gvfs
(`/run/user/1000/gvfs/smb-share:…`), where `os.replace` onto an EXISTING
target raises `FileExistsError` even though POSIX rename replaces — so every
save to an existing notebook there failed. Both atomic writers
(`lora_library/context.py::_atomic_write_text`,
`eps_image/image_grid_store.py::_atomic_write_bytes` — deliberate twins)
now fall back: move the original aside to a sibling `<name>.<hex>.bak`
(a plain rename to a NEW name works on gvfs), rename the temp into place,
then delete the backup. If that rename fails too, the new content is written
directly into the (free) target; if that also fails the original is moved
back and the save raises, so the previous file is intact. (Until 2026-11-13
the fallback unlinked the original and direct-wrote on failure; a share
dropping mid-save could lose both versions.) If even the move-back fails,
neither file is deleted and the raised `AtomicSaveError` (an `OSError`) names
the `.bak` and `.tmp` paths that hold the two complete copies. At every
point at least one complete version is on disk. Same rule when the target
vanished before the backup rename (nothing to restore): a partial direct
write is removed and `AtomicSaveError` names the temp holding the complete
new content, which is kept. Ordinary filesystems never
enter the fallback; the single `os.replace` is unchanged there.

**Library on a NAS (v0.74.0, 2026-08-22).** Every read of this folder may
be a network round trip, so the server (a) performs every library-folder
read/write from route handlers in a worker thread (`asyncio.to_thread`) — a
slow or unmounted share delays only the request that touched it, never the
queue or other requests; (b) memoizes "this folder exists" for 30 s per
path (`LibraryContext._ensure_dir`, forgotten on `POST /config` and whenever
a store meets a directory-level `FileNotFoundError`; a FAILING mkdir is
never memoized) instead of `mkdir`-ing on every call; (c) caches the sets
listing on the sets DIRECTORY's mtime_ns with a per-file `(mtime_ns, size)`
second layer re-verified at most every 30 s, and the layout file on its own
mtime. A save through this pack (any machine, atomic temp+replace) changes
the directory mtime and is seen on the next listing; an IN-PLACE edit of a
set file (an editor that truncates+writes) does not, and shows within 30 s;
SMB/NFS clients may additionally hold a stale directory mtime for their
attribute-cache window (NFS `acdirmax`, 60 s by default). Measured: `GET
/sets` with 13 sets went from 122 library syscalls per call (54 mkdir, 54
stat, 13 open, 1 scandir) to 1 stat; `GET /notebook` with `known_mtime` to 1
stat; `/config`, `/picker`, `/eps_resolution/presets` lost their per-request
mkdir.

## §2 Security posture

ComfyUI custom routes have no auth layer, so exposure follows the server's
own bind address:

- **Loopback requests** (`request.remote` is 127.0.0.1/::1): full capability —
  read/write any path the process user can touch, per §1.
- **Non-loopback requests** (the server is `--listen`-ing and the caller is
  another machine): mutating routes (§5 POST) and arbitrary-path reads REFUSE
  paths outside `library_dir` **and outside the host's `remote_dirs`
  allow-list** with `403 {"error": ...}` naming this section. Everything
  inside those still works — a remote browser tab driving a shared library is
  legitimate.
- **`remote_dirs` — the allow-list, and why it has to exist** (owner report
  2026-07-29). A notebook on a NAS mount
  (`/run/user/1000/gvfs/smb-share:…/docs/loras.md`) worked from the Linux box
  running ComfyUI and 403'd from his Mac. Two rules that were each correct
  collided: §1 explicitly blesses absolute NAS paths as "the design center,
  not an edge case", and the rule above confines remote callers to
  `library_dir` — so the node was unusable from any second machine.
  - The reconciliation is a host-owned list of extra folders, in `config.json`
    alongside `library_dir`, written ONLY through the loopback-only
    `POST /lora_library/remote_dirs`. §7.2's "Share this folder with remote
    browsers" toggle is its one UI, and it appears only for a LOCAL viewer.
    Once ticked it stays visible, ticked, for exactly the folder in the list
    (v1.52.0; it used to disappear, leaving no way to revoke). Unticking a
    folder that sits inside another shared folder says it is still shared, and
    through which one.
  - **Why not simply let remote reads through.** The `file` value arrives in
    the request, and the workflow that "chose" it lives in the browser — so
    the server cannot distinguish a path the host's workflow configured from
    one a caller invented. Permitting an arbitrary remote `file` is therefore
    an arbitrary-file read on the host, which is the one thing this section
    exists to prevent. Only a host-side list can tell the two apart.
  - **Containment rules** (each pinned in `tests/test_routes_notebook.py`):
    both sides fully resolved, so `..` traversal escapes and — importantly —
    a **symlink planted inside a shared folder resolves to its real target and
    is refused**. That is the safe direction, and it is also why "symlink the
    NAS file into the library folder" is NOT a workaround for this guard.
    Matching is by path SEGMENT, so `/nas/docs` never grants `/nas/docs-private`,
    and never grants the parent. A listed folder is never created (`mkdir`
    would shadow a real mount point while its NAS is offline), and an
    unresolvable entry simply doesn't match instead of failing the check.
  - **What changed to surface this**: nothing loosened — this confinement has
    been in place since the first commit. Before v0.35.8 a remote browser
    never actually REQUESTED the workflow's saved absolute path (litegraph
    restores `widgets_values` after attach and nothing re-read the file), so
    it silently loaded the backend DEFAULT notebook inside `library_dir` and
    looked like it worked. v0.35.8's `wireConfigureReload` made the node
    honour its saved path, which exposed a wall that had always been there.
    General lesson: **fixing "the node ignores its saved state" can surface
    permission errors that the bug was masking** — when a state-restore fix
    ships, re-check the remote/gated paths it now genuinely exercises.
- Notebook writes additionally require the resolved path to end in `.md`
  (any request origin). Set slugs must match `^[a-z0-9][a-z0-9-_]*$` and
  resolve strictly inside `sets/` (no traversal).
- `POST /lora_library/config` is loopback-only: `library_dir` IS the
  boundary the two rules above enforce for remote callers, so only the
  local machine may move it.

- `POST /lora_library/sets/open_folder` is loopback-only exactly like the notebook's `open_folder`: it drives the SERVER machine's desktop file manager (v0.74.0).

## §3 Notebook markdown grammar

A notebook file is plain Markdown, hand-editable in any editor. The unit of
retrieval is the **entry**.

### §3.1 Structure

```
(optional preamble — anything before the first heading, preserved verbatim)

# Category Name          ← optional H1 = category (groups entries)

## Entry Name            ← H2 = one entry
entry body …             ← everything until the next H1/H2 heading

## Another Entry
…
```

- `## ` (H2) starts an entry; the heading text (trimmed) is the entry name.
- `# ` (H1) starts a category; entries that follow belong to it until the
  next H1. Entries before any H1 have category `""`.
- **Category description** (owner ask 2026-07-19): the prose between a
  `# Category` heading and its first `## entry` (or the next heading) is
  that category's DESCRIPTION — plain text, preserved verbatim on
  round-trip, empty when absent. It is presentation/reference prose only:
  it is never an entry, never appears in the node's outputs.
- `###` and deeper headings belong to the entry body (they do NOT split).
- Fenced code blocks (``` … ```) are respected: heading-looking lines inside
  a fence are body text, not boundaries.

### §3.2 Names

- Entry names are unique per file, compared case-sensitively after trimming.
  A file with duplicates still parses: the FIRST occurrence is addressable;
  every duplicate is reported in the route's `problems` array (§5) so the UI
  can warn. Names cannot contain newlines; empty H2 headings are reported as
  problems and skipped.

### §3.3 Entry text (what the node outputs)

- The entry's text is its body verbatim, minus leading/trailing blank lines,
  joined with `\n`. Internal blank lines are preserved. This exact string is
  the node's STRING output — no substitution, no templating (v1).

### §3.4 Write operations (roundtrip safety)

Writers re-emit the file from the parse, with these guarantees:

- Preamble, category headings, category order, entry order, and every
  untouched entry's body are preserved byte-for-byte (modulo §3.6 line
  endings and a single guaranteed trailing newline).
- **Update** replaces one entry's body in place (and/or renames its heading).
- **Create** appends the entry: to the end of the named category when
  `category` is provided (creating the category heading at end-of-file if
  new), else to the end of the file.
- **Delete** removes the entry's heading + body. Deleting a category's last
  entry leaves the (now empty) category heading in place — categories are
  the user's prose, not derived state.
- **Delete category** removes ONE `# heading` line and nothing else: the
  block's §3.1 description and all of its entries merge into the block above
  it, exactly as if that line had been erased by hand (entries append after
  that block's own; the two descriptions concatenate with a blank line
  between when both are non-empty). Deleting the FIRST category merges into
  the implicit head region, i.e. uncategorizes its entries. No entry is ever
  removed by this operation — it is "merge this section upward", and it is
  the only write that can retire the emptied heading the rule above leaves
  behind (owner report 2026-08-25). A repeated category name targets the
  last block with that name; the head region itself has no heading to delete
  and is refused.
- A body line that itself starts with `# ` or `## ` (outside a fence) cannot
  be represented — it would read back as a boundary. **Since v0.48.1 saves
  containing one succeed anyway: the writer DEMOTES each such line by two
  levels** (`# X` → `### X`, `## X` → `#### X`, bare `#`/`##` likewise,
  leading indentation kept), landing it in the H3+ range §3.1 defines as
  body text while keeping every heading a heading and h1-vs-h2 hierarchy
  intact. (Until v0.48.1 these saves were refused with a 400 — the owner
  hit that constantly pasting LLM output, 2026-08-02, and a refused save
  reads as "it just fails".) The save response reports
  `adjusted_headings` (0 on the ordinary save) and, only when non-zero,
  echoes the STORED `text` so the editor can fold disk truth in; fenced
  heading-looking lines are body text already and are never touched.
- **Reload safety (2026-11-13).** Fence state is file-wide in the parser,
  so a body or description with an UNCLOSED ``` fence would turn every
  heading below it into fenced body text on the next reload — the entries
  after it would silently disappear. The writer therefore closes such a
  fence with one appended ``` line (reported as `closed_fences`, 0 or 1,
  alongside `adjusted_headings`; the stored text is echoed back whenever
  either is non-zero), normalizes `\r\n`/`\r` in incoming text to `\n`
  (the file's own line ending is chosen at save time, §3.6), and refuses an
  entry or category name containing a CR or LF (a name is exactly one
  heading line — the same rule categories always had, now for entries too).
  Finally every write re-parses its own serialization and compares: an edit
  the file cannot carry — today only a hand-edited file whose ``` fence is
  left open above the insertion point — is REFUSED with a 400 naming the
  open fence's line, instead of being saved and vanishing on reload; and
  the in-memory model is replaced by that re-parse, so an entry shadowed by
  a hand-edited duplicate name becomes addressable the moment its twin is
  deleted rather than on the next reload.
  The panel follows both: a body it never received (the surviving twin of
  a deleted duplicate) is cached as UNKNOWN (no `text`, fetched on
  selection, and read before an inline rename) — never as `''`; and an
  inline rename adopts the echoed `text`/`description` into the cache and,
  for the open item, the editor baseline/textarea through the same fold
  Save uses (`foldStoredBody`), never over typing made since.
- **Create category** appends a new `# Name` heading at end-of-file (name
  must be unique among categories, non-empty after trimming, no newlines);
  **Set category description** replaces the §3.1 description block under
  an existing heading (same demote-two-levels rule as entry bodies for a
  description line starting with `# `/`## ` outside a fence, reported as
  `adjusted_headings` + a stored-`description` echo on the category
  route's response).
- **Move** relocates one entry (drag-reorder's primitive): to just before a
  named sibling entry, or to the END of a named category (creating that
  category heading at end-of-file when new), or to the end of the file
  (`category: ""` targets the uncategorized head region only when one
  exists, else the file start). Category membership FOLLOWS position — the
  file is the truth, so dragging an entry under another category heading IS
  the category change. The moved entry's body travels byte-identically.
- **Create after** (owner ask 2026-07-19 "New makes an entry right below
  the selected one"): create supports an optional `after` = an existing
  entry name; the new entry is inserted immediately BELOW it (same
  category), rather than at end-of-file/category. `after` naming an unknown
  entry, or omitted, falls back to the existing append behavior. The new
  entry's name must still be unique (§3.2).
- **Move category** (owner ask 2026-07-19 "drag category and everything in
  it"): relocate a whole category block — its `# heading`, its §3.1
  description, and ALL its entries as one unit — to just before another
  named category, or to end-of-file. Every moved entry's body and the
  description travel byte-identically; the relative order inside the block
  is preserved. The uncategorized head region (`""`) is not a movable
  category.

### §3.5 Concurrency (the two-machine case)

Save/delete requests carry `base_mtime` (the file mtime the client last
loaded, as a float). If the file's current mtime differs by more than 1e-6,
the server refuses with `409 {"error", "mtime"}` and writes nothing; the UI
offers reload-then-reapply. Omitting `base_mtime` skips the check (first
save to a brand-new file).

**The mtime always describes the contents it came with.** A loader reads the
text and takes the mtime from the SAME open handle (`os.fstat(fh.fileno())`),
never from a second `stat` of the path: an atomic save landing between the
two would otherwise return the old text stamped with the new file's mtime,
and a later edit would pass the check and overwrite that save.
`markdown_store.load_notebook`, `lora_picker_store.load_state` and
`resolution_presets_store.load_presets` follow this. (The set / Universal
State / config loaders `stat` BEFORE they read and key a cache on it, which
fails safe: a newer file just re-reads.)

**A save keeps the file's permissions, and refuses a read-only file
(v1.52.0).** The temp file is created with ordinary umask permissions and
then takes the target's mode (`_open_temp_beside`, in both atomic writers).
`mkstemp`'s private `0600` used to replace it, so one save locked every other
user of a share out of the notebook. A target with no write bit at all raises
`PermissionError` before anything is written: `os.replace` needs only the
FOLDER to be writable and would overwrite it silently. The check reads mode
bits, never `os.access`, which network mounts answer unreliably. The temp, and
the direct write used where no rename works, are CREATED with the target's
mode, so a private file stays private on a mount that refuses `chmod`.

**A failed save is a JSON 5xx.** Every save goes through
`context._atomic_write_text`, which turns any `OSError` (read-only share →
`PermissionError`, full disk, disconnected mount) into `AtomicSaveError`
with the message `could not write <path>: <OS error>` and leaves the target
as it was. The routes that save answer `500 {"error": <that message>}`:
the six notebook mutations (via `markdown_store.NotebookWriteError`, which
the routes map by `status`: 400 validation, 500 write), `POST /set`,
`POST /universal_state`, the two layout sidecars, the four picker writes
(§6.13) and the two resolution-preset writes (§6.5). Deleting a set or
Universal State file is not a save and is not covered.

**Within one server, each mutation is one locked transaction (v0.107.0; 2026-09-13
release review #3).** The check above only compares mtimes. Every
notebook mutation route used to load, check, mutate and save as four separate
awaits, so two overlapping requests from the same base both passed the check
and the second save silently dropped the first's change, even when they
touched different entries.

- **What is locked.** All six routes (`entry`, `category`, `delete`, `move`,
  `move_category`, `delete_category`) now run the whole sequence inside ONE
  `asyncio.to_thread` call while holding `path_locks.lock_for(path)`. That is
  a `threading.Lock` found by file identity (`st_dev`, `st_ino`) when the file
  exists, else by the `realpath` + `normcase` string, and it is resolved in
  the worker because a NAS `realpath` can block. Identity is what makes
  `Loras.md` and `loras.md` one lock on a case-insensitive macOS volume
  (`normcase` folds case on Windows only). The string fallback is
  case-folded on every OS: on a case-sensitive volume two differently-cased
  names are different files that merely share a lock (over-serializing is the
  safe side). It must not depend on the inode, which an atomic save changes.
  Residual window: a hard link or Unicode-normalization variant of a file
  that does not exist yet.
- **The effect.** A request that overlaps another now gets an honest 409 (its
  base really is stale by then) and the panel's Reload/Overwrite banner.
  Each request re-reads the file under the lock, so even where a
  coarse-mtime filesystem lets the second request pass the check, its change
  is applied on top of the first rather than to a stale copy of the file.
  Successful responses are unchanged.
- **The panel never races itself.** Every write path sets `state.busy` before
  its first await; the multi-select move and delete functions now also check
  it themselves.
- **Other shared files that are read, changed and rewritten take the same
  lock.** `lora_picker.json` (§6.13: star, recents stamp, clear recents,
  favorites reorder) and `resolution_presets.json` (§6.5: preset save and
  delete; added in the 2026-11-03 sidecar audit, same race).
- **Still NOT locked, deliberately.**
  - Both groups/layout sidecars (`lora_sets_layout.json` §4.2,
    `universal_states_layout.json` §4.3) and updates to an existing set or
    Universal State file: the client sends the whole document and the server
    heals it against the folder listing, never against the old file. Two
    overlapping writes are plain last-write-wins; there is no server-side
    merge to race. (Two saves of a NEW set or state under the same name at
    the same instant can both pick the same slug and one replaces the other;
    accepted as too rare to lock.)
  - `config.json` (`POST /config`, `POST /remote_dirs`): it IS a
    read-modify-write across a thread handoff (load on the event loop, await
    `_probe_writable_dir` / `_merge_remote_dirs` in a worker, save), so two
    overlapping settings changes can drop one. Left unfixed: both routes are
    loopback-only and user-initiated, and the fix is not a one-liner (the
    save runs on the loop, while the lock must be taken in a worker).

The lock is per PROCESS. Two ComfyUI servers sharing a NAS notebook still rely
on `base_mtime` alone, which catches their saves when they happen one after
another. A truly simultaneous save from two machines is not guarded.

### §3.6 Line endings

On write, the file's dominant existing line ending (CRLF vs LF; LF for new
files) is preserved across the whole file — a library shared between the
Windows PC and the Mac must not flip-flop diffs.

## §4 Set files

One JSON file per set: `<library_dir>/sets/<slug>.json`, UTF-8, format:

```json
{
  "format": 1,
  "name": "Cinematic portrait",
  "loras": [
    {"file": "subdir/detailer.safetensors", "on": true,  "strength": 0.8, "strength_clip": null},
    {"file": "film_grain.safetensors",      "on": false, "strength": 1.0, "strength_clip": 0.5}
  ],
  "trigger_words": "cinematic, film grain",
  "notes": ""
}
```

- `format`: integer, `1` or `2` (see §4.1). Readers reject GREATER values
  with a clear "update the pack" error and tolerate missing optional fields.

### §4.1 Format 2 — composite multi-loader state (owner ask 2026-07-20)

For the WAN high/low workflow (two+ Power Lora Loaders, each with its OWN
distinct set), a state may store per-loader configs. Format 2 ADDS a
`loaders` array; it is fully backward/forward-compatible:

```json
{
  "format": 2,
  "name": "WAN hi+lo",
  "loaders": [
    {"loras": [ {"file": "...", "on": true, "strength": 0.8, "strength_clip": null} ]},
    {"loras": [ {"file": "...", "on": true, "strength": 0.3, "strength_clip": null} ]}
  ],
  "loras": [ {"file": "...", "on": true, "strength": 0.8, "strength_clip": null} ],
  "trigger_words": "",
  "notes": ""
}
```

- `loaders[i].loras` = the i-th loader's rows, ordered by ascending node id at
  capture time (loader 0 = the lowest-id Power Lora Loader). Each `loras` list
  obeys every §4 rule (order = apply order, separator-insensitive resolve,
  `on:false` kept-not-applied, `strength_clip:null`).
- `loras` (top level) is MIRRORED = `loaders[0].loras`, so a format-1-only
  reader (old pack, or any consumer that only knows `loras`) still gets a
  sane single-loader config instead of nothing. Writers MUST keep it in sync
  with `loaders[0]`.
- A **format-1** state (no `loaders`) is a single-loader config: applying it
  to N loaders applies the same `loras` to all (the pre-2026-07-20 behavior,
  unchanged). Readers treat "no `loaders` key" as format 1 regardless of the
  `format` integer, so a hand-edited file degrades gracefully.
- Consumers pick their slice by INDEX (see §6.2 Apply `loader_slot`, §6.3
  controller capture/apply). Index out of range clamps to the last available
  loader (never errors).
- `loras[]` order **is** application order (reordering is a first-class
  feature). `file` holds the lora exactly as ComfyUI lists it
  (`folder_paths.get_filename_list("loras")`) — NOTE that ComfyUI uses the
  OS's native separator there, so a set written on Windows carries `\` and
  one written on macOS carries `/`. Resolution at apply time is therefore
  SEPARATOR-INSENSITIVE and returns the INSTALLED spelling for this
  The same separator-insensitive rule is applied by §7.6 to EVERY model combo on load and by §6.12 to the Checkpoint Switcher's `selection` (v0.71.0).
  machine: exact match after normalizing both sides' separators to `/`
  first, then unique basename match (rgthree-style leniency for
  cross-machine subfolder differences; basename = last segment across
  either separator); a lora that still doesn't resolve — including an
  AMBIGUOUS basename — is SKIPPED WITH A LOGGED WARNING — a missing file
  must not fail the whole run.
- `on: false` rows are kept (they round-trip through the UI) but not applied.
- `strength_clip: null` means "use `strength` for both model and clip"
  (parity with rgthree's single-strength mode).
- `slug` = filename stem; derived from `name` when saving (lowercase; spaces
  → `-`; strip everything outside `[a-z0-9-_]`; collision → `-2`, `-3`, …).
  `name` is the display name and may be any string.

### §4.2 Sets layout — groups + display order (v0.65.0)

Owner ask 2026-08-14: the controller's left pane gets the Notebook's
grouping — "add a # to the left row and create groups … same drag and
drop". One JSON file, `lora_sets_layout.json`, directly inside
`library_dir` (a sibling of `lora_picker.json`, deliberately NOT inside
`sets_dir` — `list_sets` globs `*.json` there and would warn about it on
every listing):

```json
{ "categories": ["Portraits", "Styles"],
  "order": { "": ["slug-a"], "Portraits": ["slug-b", "slug-c"] } }
```

- **Set files (§4) never change shape.** The layout is a pure sidecar: an
  older build neither reads nor writes it, so a downgrade loses nothing —
  the same reasoning that keeps picker favorites out of workflow files.
- **Self-healing on every read/write** (the picker `favorites_order`
  posture): unknown slugs are dropped, duplicate slugs keep their first
  appearance, and sets missing from the layout append (name-sorted) to the
  UNCATEGORIZED (`""`) tail — so a set saved on another machine, or by an
  older build, always shows up rather than vanishing from the pane.
- Uncategorized entries render BEFORE any category header (the Notebook's
  rule for entries above the first `#` heading). Empty categories persist.
- Two machines' concurrent writes are an accepted read-modify-write race
  that heals on the next write (the picker store's documented posture).
- Collapse state is per-browser view state — never in this file, never in
  the workflow.

## §4.3 Universal states on disk (v0.83.0)

`library/states/<slug>.json` — snapshots of many nodes' widget values,
captured by §6.16's Universal State Controller. Shape:

```json
{"format": 1, "name": "Portrait pass", "notes": "",
 "captured": "2026-08-26T12:00:00Z",
 "nodes": [
   {"class": "EPSResolution", "id": "12", "title": "Hero size",
    "widgets": {"width": 1024, "height": 1024, "resize_method": "stretch"}}
 ]}
```

- `name` required non-empty; `notes`/`captured` optional strings
  (`captured` defaults to UTC now, `Z`-suffixed); `nodes` a list. Node
  entry: `class`/`id` required non-empty strings (`id` = the frontend's
  opaque subgraph path id, e.g. `"3:2"`); `title` optional; `widgets` a
  required object. Filename = `slugify(name)`, byte-identical rules to
  §4's set slugs. Sidecar `universal_states_layout.json` (groups) uses
  §4.2's exact self-healing layout mechanics. JSON-kind widget values are
  stored STRUCTURALLY (parsed objects/arrays), not as the widget's own
  JSON string — the frontend parses at capture and re-serializes at apply
  (the v0.83.0 rig-caught seam).
- **Registry validation on save** (`EPS_STATE_WIDGETS`, §6.16): a KNOWN
  class rejects undeclared/excluded widget keys loudly
  (`StateValidationError` naming `<class>.<widget>`) and type-checks every
  value per kind (the closed set, §6.16 -- `boolean` joined it in v0.99.0:
  `bool` only, never a `1`/`0`; a `string` may also carry an anchored
  `pattern`, checked with `re.fullmatch` -- 2026-10-05, EPS Resolution's
  typed `ratio`). A class with NO registry entry (future pack, third-party,
  not loaded here) is kept as-is and echoed in the save response's
  `foreign` list — save is tolerant-but-loud, load silently tolerant, so a
  state from a newer build survives a round trip through an older one.
- Store = `sets_store.py`'s blueprint verbatim (atomic gvfs-safe writes,
  three-layer caches, v0.82.0 splice-on-save), own module
  `universal_states_store.py`.

## §5 HTTP routes

Mostly under `/lora_library/`; the `eps_image/` node families register their
own prefixes (`/eps_ckpt/`, `/eps_image_grid/`, `/eps_frame_saver/`,
`/eps_resolution/`, `/eps/` — summarized at the foot of the table, each
documented in full in its §6.x section). JSON in/out; errors are `{"error":
"<human message>"}` with a 4xx status (5xx when the server could not write,
e.g. a read-only share, §3.5). `mtime` values are float POSIX seconds.

| Route | → |
|---|---|
| `GET /lora_library/version` | `{"version": "X.Y.Z"}` |
| `POST /lora_library/remote_dirs` `{"dir","allow"?}` | §2 remote allow-list: add (`allow` omitted/true) or remove (`false`) one absolute folder non-loopback callers may also touch. **LOOPBACK-ONLY** (403 otherwise) — this list IS part of the boundary §2 enforces, so a remote caller able to extend it could grant itself the arbitrary-file read that boundary denies. Non-absolute / `scheme://` / non-bool `allow` ⇒ 400. Adding a folder already covered is a no-op. → `{"ok","remote_dirs"}` |
| `GET /lora_library/config` | `{"library_dir", "default_library_dir", "configured": bool, "is_local": bool, "library_dir_exists": bool, "library_dir_note": str}` — `is_local` = §2 loopback verdict for THIS request (drives §7.2's remote read-only gating). `library_dir_exists` = whether the SERVER can see the configured folder right now — the owner's 2026-07-19 NAS confusion was a library path the server machine couldn't resolve, invisible until a node errored. `library_dir_note` = "" when fine, else a one-line human diagnosis chosen server-side: unreachable path, or a path whose SHAPE doesn't match the server's OS (e.g. `/Volumes/…` configured while the server is Windows, or `C:\`/UNC while it's POSIX — a strong sign it was set from the wrong machine's perspective). `remote_dirs` = the §2 allow-list, driving §7.2's host-only share toggle |
| `GET /lora_library/fs/list?dir=` | **loopback-only** (403 remote): server-filesystem browser for the §7.2 picker. Empty/missing `dir` ⇒ `library_dir`. `dir="ROOTS"` (sentinel) ⇒ the top level: the library folder (labeled) + "Home" always, then a platform tail — every existing drive on Windows (`C:\`, `D:\`, `U:\`, …); every `/Volumes` mount on macOS; or on Linux **every filesystem the OS reports mounted** (read from `/proc/self/mounts`, network shares first and labeled — a GVFS share becomes `<share> on <server>`, everything else `<folder> (<fstype>)`), then the conventional mount parents that exist (`/`, `/mnt`, `/media`, `/media/<user>`, `/run/media/<user>`, `/srv`, `/run/user/<uid>/gvfs`) as a fallback for browsing somewhere not yet mounted. Pseudo filesystems, snap/container/EFI subtrees, `/` itself (offered as "Filesystem root") and anything this process cannot list are filtered out. **2026-07-26**: the POSIX tail used to read `/Volumes` ONLY, which does not exist on Linux, so a Linux user's ROOTS collapsed to library+Home; then reading the mount table replaced guessing at parents — owner: "How do I get to my shared drives? Mounting can't be the answer." Reading the table means an already-mounted share is offered **wherever it lives**, with no path knowledge required. Entries are de-duplicated by path, and **every** root entry (including Home) is dropped when the server can't actually list it — his `HOME=/root` on a non-root process made "Home" a guaranteed `could not list /root: Permission denied` 400. → `{"dir": <abs or "ROOTS">, "parent": <abs, "ROOTS", or null>, "dirs": [names], "files": [names]}` — `files` limited to `.md`; entries sorted case-insensitively; a directory at a drive root reports `parent: "ROOTS"` so the picker can climb to the drive list (the 2026-07-19 "stuck at top of C:\, can't reach another drive/NAS" fix); a UNC path (`\\server\share\…`) passed as `dir` lists normally; unreadable/nonexistent dir ⇒ 400; a `dir` containing `://` (a typed `smb://`/`nfs://`/… address) ⇒ 400 whose message says in plain language that it is a network address, not a file path, and names a mount point to use instead (2026-07-26) |
| `POST /lora_library/notebook/open_folder` `{"file"}` | **loopback-only** (403 remote): reveals the resolved notebook file's folder in the OS file manager ON THE SERVER MACHINE (Explorer/Finder). Missing folder ⇒ 404; `{"ok": true}` |
| `POST /lora_library/config` `{"library_dir"}` | validates (absolute, creatable, writable), persists; `{"ok", "library_dir"}` |
| `GET /lora_library/loras` | `{"loras": [".."]}` — installed loras for pickers |
| `GET /lora_library/notebook?file=` | `{"file": <resolved abs>, "exists": bool, "mtime", "entries": [{"name","category"}], "categories": [names in file order — includes EMPTY categories, which `entries` alone can't reveal], "problems": [".."]}` (missing file ⇒ `exists:false`, empty lists — NOT an error). `include_text=1` (v0.53.0, the §7.2 search field) adds each entry's body `text` to its row — opt-in, so every pre-existing caller's payload is byte-identical |
| `GET /lora_library/notebook/category?file=&name=` | `{"name","description","mtime"}`; 404 if no such category |
| `POST /lora_library/notebook/category` `{"file","name","description"?,"after"?,"rename_to"?,"base_mtime"?}` | §3.4 create-or-describe: unknown `name` ⇒ CREATE the category (default end-of-file; `after` = insert the new `# heading` right after that entry/category — used by New-below when the active item is a category) with the given description; known `name` ⇒ replace its description and, when `rename_to` is present, rename the heading (unique among categories). §3.5 ⇒ 409; un-representable description lines ⇒ 400. → `{"ok","mtime","entries","categories"}` |
| `GET /lora_library/notebook/entry?file=&name=` | `{"name","category","text","mtime"}`; 404 if absent |
| `POST /lora_library/notebook/entry` `{"file","name","text","category"?,"after"?,"rename_to"?,"base_mtime"?}` | create-or-update per §3.4/§3.5; `after` = insert a NEW entry directly below that entry (§3.4 Create after); `{"ok","mtime","entries"}` (fresh list) |
| `POST /lora_library/notebook/move_category` `{"file","name","before"?,"base_mtime"?}` | §3.4 Move category: relocate the whole block before the named category, or to end-of-file when `before` omitted; unknown `name`/`before` ⇒ 404; §3.5 ⇒ 409; `{"ok","mtime","entries","categories"}` |
| `POST /lora_library/notebook/delete` `{"file","name","base_mtime"?}` | `{"ok","mtime","entries"}` |
| `POST /lora_library/notebook/delete_category` `{"file","name","base_mtime"?}` | §3.4 Delete category: remove that one `# heading` line, MERGING its §3.1 description and every entry it held into the block above it (the implicit head region when it was the first category, which uncategorizes them). Deletes no entry — unknown `name`, including the header-less head region, ⇒ 404; §3.5 ⇒ 409. → `{"ok","mtime","entries","categories","merged_into","entries_moved"}` |
| `GET /lora_library/universal_states` | §4.3 listing + `layout` + `states_dir`/`is_default_library`/`mtime` in ONE round trip (v0.82.0 lesson) |
| `GET /lora_library/universal_state?slug=` | one full normalized §4.3 state (per-file cached) |
| `POST /lora_library/universal_state` `{state[,slug]}` | normalize+registry-validate, splice-warm caches → `{"ok","slug","states","foreign"}` |
| `POST /lora_library/universal_state/delete` `{slug}` | splice discipline → `{"ok","states"}` |
| `POST /lora_library/universal_states/layout` `{layout}` | §4.2-mechanics sidecar save, full-replace + self-heal |
| `GET /eps/state_registry` | every node class's `EPS_STATE_WIDGETS` (§6.16) — process-lifetime memo, the `/eps/list_flags` shape |
| `POST /lora_library/notebook/move` `{"file","name","before"?,"category"?,"base_mtime"?}` | §3.4 Move: exactly one of `before` (entry name to insert before) or `category` (append to that category's end; `""` = uncategorized/file-end rule) — both/neither ⇒ 400; unknown `name`/`before` ⇒ 404; §3.5 conflicts ⇒ 409; `{"ok","mtime","entries"}` |
| `GET /lora_library/sets` | `{"sets": [{"slug","name","count"}]}` sorted by name |
| `GET /lora_library/set?slug=` | the full §4 JSON + `"slug"` |
| `POST /lora_library/set` `{"slug"?, "set": {…}}` | save (slug derived from `set.name` when absent); `{"ok","slug","sets"}` |
| `POST /lora_library/set/delete` `{"slug"}` | `{"ok","sets"}` |
| `GET /lora_library/sets_layout` | §4.2: `{"layout": {"categories", "order"}}`, HEALED against the sets on disk. No loopback gate — the file lives inside `library_dir` (§2 grants remote read+write; the picker feed's rationale) |
| `POST /lora_library/sets_layout` `{"layout"}` | §4.2 full replace; body normalized + healed server-side (unknown slugs dropped, missing sets appended uncategorized), so a stale client can never vanish a set. → `{"ok","layout"}`; 400 non-JSON body / non-object layout |
| `GET /eps/list_flags` | §6.10 estimator feed (v0.68.0): `{"classes": {"<ClassName>": {"input_is_list": bool, "output_is_list": [bool, …]}}}` over `nodes.NODE_CLASS_MAPPINGS`, `getattr` defaults exactly as `execution.py` reads them; per-class inspection failures skipped. No loopback gate — class metadata every viewer already gets in bulk via `/object_info` (plus the one boolean it omits) |
| `GET /lora_library/notebook?file=[&include_text=1][&known_mtime=<float>]` (v0.74.0 addendum) | **`known_mtime`** = the mtime the caller last painted; when the file exists and still carries it (`abs(diff) < 1e-6`) the answer is `{"ok": true, "unchanged": true, "mtime", "exists": true, "file"}` and NOTHING else — one `stat`, no read/parse. Missing file, mismatch, absent/empty/non-numeric value ⇒ the full payload exactly as before. The §2 guard runs first |
| `GET /lora_library/sets` (v0.74.0 addendum) | payload now also carries `"sets_dir": "<library>/sets"` (config-derived, no mkdir — reported even while the folder is unreachable) and `"is_default_library": bool` (library_dir is the pack's default folder); the listing is served from the §1 NAS cache |
| `POST /lora_library/sets/open_folder` (no body) | **loopback-only** (403, the notebook `open_folder` wording): reveals `<library>/sets` in the OS file manager ON THE SERVER MACHINE; unreachable library ⇒ 400 naming the folder; ⇒ `{"ok": true, "path": "<sets dir>"}` (v0.74.0) |
| `GET /lora_library/picker` | §6.13 panel feed: `{"loras": [installed spellings, `get_filename_list("loras")` order], "previews": [subset of `loras` with a sidecar preview image — v0.61.2, computed with one directory listing per unique folder, case-insensitive name match; the panel builds a thumbnail `<img>` ONLY for these, so no-preview rows never fire a 404 probe or paint a placeholder (owner jank report 2026-08-14)], "favorites": [forward-slash names, store order], "recents": [{"file","ts"} newest first], "mtime": float\|null}`. NO loopback gate — the picker file lives inside `library_dir`, which §2 already grants remote read+write (the presets-routes rationale verbatim; the lora LIST is the same one `/object_info` exposes to every viewer) |
| `POST /lora_library/picker/favorite` `{"file","on"}` | star/unstar one lora (name normalized to forward slashes in the store). `file` non-empty string, `on` bool, else 400. NOT required to be installed — unstarring a favorite that only exists on the other machine must work. → `{"ok","favorites","mtime"}` |
| `POST /lora_library/picker/recent` `{"files": [..]}` | record used loras: each moves to the FRONT of `recents` (dedup by file, fresh server-stamped `ts`), list capped at 30. Empty list = no-op 200. Non-list / non-string entry ⇒ 400. → `{"ok","recents","mtime"}` |
| `POST /lora_library/picker/clear_recents` `{}` | empty the recents list (favorites untouched). → `{"ok","recents": [],"mtime"}` |
| `GET /lora_library/picker/preview?file=` | §6.13 M3 thumbnails: resolves the lora NAME (§4-lenient, then `resolve_lora_path`) and serves a sibling image — `<stem>.png/.jpg/.jpeg/.webp` or `<stem>.preview.<ext>`, that priority order — via `FileResponse`. 404 unresolvable name / no sibling; 400 blank `file`. NO loopback gate: the value never becomes a path directly — it resolves only through `folder_paths`' allow-listed lora dirs (traversal-probed in review), and LAN browsers must load thumbnails |
| `GET /lora_library/picker/info?file=` | `{"trigger_words": "<sidecar .txt text or empty>"}` — same resolution + reuses the node's own sidecar reader. 404/400 as preview |
| `POST /lora_library/picker/favorites_order` `{"files": [..]}` | §6.13 M3 drag-reorder: full-list replace — unknown names ignored (never invents a favorite), current favorites missing from the list appended at the end in their existing relative order (two machines' concurrent edits can't drop stars). → `{"ok","favorites","mtime"}` |
| `GET /eps_ckpt/checkpoints` | §6.12: `{"checkpoints": [...]}` — the Checkpoint Switcher panel's list, `folder_paths` spelling |
| `POST /eps_image_grid/clear` `{uuid}` · `POST /eps_image_grid/add` · `POST /eps_image_grid/remove` · `POST /eps_image_grid/clone` `{from,to}` · `GET /eps_image_grid/list?uuid=` | §6.6 grid buffer: wipe, append one uploaded image, delete one tile, clone on paste/duplicate, list the buffer (attach/restore refresh) — each documented at its §6.6 bullet |
| `GET /eps_image_grid/list?uuid=` / `POST /eps_image_grid/add` / `POST /eps_image_grid/remove` / `POST /eps_image_grid/clone` | **v0.69.0:** every ref these return carries `"mtime"` — that frame FILE's mtime in integer **milliseconds** (the `generation` unit, NOT this table's float-seconds convention), `0` when un-stat-able. The frontend's stable per-image cache key (`v=`); `generation` stays on `/list`/`/add`/`/remove` as the fallback key. The node's own `ui.images` refs are unchanged (core's triple). |
| `GET /eps_image_grid/frame?uuid=&filename=[&preview=…][&v=…]` | **v0.69.0:** ONE manifest-listed frame. With `preview` (any value; the frontend sends core's `webp;80` spelling) → a genuinely DOWNSCALED disk-cached webp thumbnail (`<buffer>/.thumbs/<frame>.webp`, long edge ≤ 256, q80, built off the event loop, stamped with the source's `mtime_ns` and reused only while equal); without `preview` → the full PNG. The `preview` toggle mirrors core `/view` ON PURPOSE: core's Open/Save/Copy Image items delete `preview` from `img.src` and re-fetch, so they land on the full frame. `Cache-Control: public, max-age=31536000, immutable` when `v` present, else `no-cache` (ETag → 304). 400 bad uuid / missing `filename`; 404 unlisted/traversal/missing file/un-thumbnailable (the frontend degrades that image to `/view?preview=`). No loopback gate — same posture as `/list`; the value only resolves through the manifest, never to a path. |
| `GET /eps_frame_saver/probe?path=` · `GET /eps_frame_saver/stream?path=` | §6.7: probe a video's `{fps, frame_count, …}` / stream it to the on-node preview (`FileResponse`) |
| `GET /eps_resolution/presets` · `POST /eps_resolution/presets/save` `{name, values{5}, base_mtime?}` · `POST /eps_resolution/presets/delete` `{name, base_mtime?}` | §6.5 M3 size-preset store (`resolution_presets.json` in `library_dir`; no loopback gate — §6.5 explains why) |

Route paths are FROZEN once shipped (§8).

## §6 Nodes

**Node-browser grouping (v0.91.0, owner's picks 2026-09-07; supersedes the
v0.50.1 layout):** a node's `CATEGORY` is a browse-menu path and NOTHING
else — saved workflows, search, and class ids are untouched by it, so
category moves are always display-safe and need no migration. Every one of
the pack's 24 registered nodes now sits in exactly one folder (EPS Bypass joined
`Utilities` in v0.99.0, §6.18; EPS Splat Placement in v0.100.0, §6.19; EPS
Audio Switcher in v1.8.0, `Switchers`; EPS Group Bypass in v1.14.0, §6.20); `EPSNodes`
itself holds no loose nodes:

| Folder | Nodes |
| --- | --- |
| `EPSNodes/Images` | Image Grid, Save Image, Resolution, Frame Saver |
| `EPSNodes/Prompts` | Prompt Notebook, Prompt Builder |
| `EPSNodes/Controllers` | Value Controller (`EPSNumberController`; "Number Controller" until v1.49.0), Universal State Controller (via `universal_controller.js`'s `NODE_CATEGORY`) |
| `EPSNodes/Utilities` | Node Audit, Distributor, Bypass, Group Bypass, Splat Placement, Run Multiplier |
| `EPSNodes/LoRA` | LoRA Picker, Apply LoRA Set, LoRA Iterator, Lora Loader State Controller (via `controller.js`'s `NODE_CATEGORY`) |
| `EPSNodes/Switchers` | Image/Model/CLIP/VAE/Audio (the `nodes_switcher.py` factory's `"CATEGORY"` key), Checkpoint Switcher |

`EPSNodes/audit` is retired — its one node moved to `Utilities`. Note the
two frontend-only virtual nodes (both State Controllers) carry their
category in a JS `NODE_CATEGORY` constant, not a Python `CATEGORY`, so a
sweep of `.py` files alone will miss them. The Lora Loader State Controller
stays under `LoRA` rather than `Controllers` (owner's explicit list) —
it belongs to the LoRA family it drives. Per-section "category" mentions
below are the pre-split wording; this note is authoritative.

Class ids are FROZEN once shipped. Both nodes re-read their files at every
execution — **the file is the truth; the UI is a view.**

### §6.1 `LoraLibraryNotebook` (display: "EPS Prompt Notebook")

**Category descriptions get the same draft protection, plus the open pane
now survives a rebuild too (§7.9, same owner report extended to category
mode).** Two separate gaps, both closed:
1. **An unsaved CATEGORY description was destroyed exactly like an entry
   draft used to be** — `draftTextFor`/`commitDraftForActiveEntry`/
   `refreshDirty` all gained a category-mode branch, storing the draft in
   the SAME `drafts` widget under `categoryDraftKey(name)`: a
   NUL-prefixed key (`categoryDraftKey` prefixes the raw name with a
   literal NUL byte on each side) — no legal markdown heading (or entry
   name) can ever start with a NUL byte, so it can never collide with —
   or be shadowed by — an entry draft of the same name.
   Backward compatible with the v0.87.0 flat `{entryName: text}` shape
   already saved in workflows (an old value has no key with this prefix, so
   it round-trips unchanged) and invisible to the Python side without
   touching it (`resolve_selection` only ever looks up names from the
   `entry` widget's SELECTED list, which never contains a NUL byte — a
   category draft is structurally unreachable from there, which is correct:
   a description is never part of a run's prompt text). `pruneDraftsToSelection`
   — the ENTRY-selection prune — now exempts every `CATEGORY_DRAFT_PREFIX`
   key outright: an entry click/ctrl-click/delete/move has no business
   sweeping away an untouched category draft sitting in the same `drafts`
   object (§7.9's second-half variant, concretely: this is what it would
   have been without the exemption).
   **Renames move the draft key** (`renameDraft`, called from
   `applyRenameResult` before the active name changes): inline-renaming an
   entry carries its entry-keyed draft to the new name, and renaming a
   category moves its `categoryDraftKey` entry, in one `drafts` write after
   flushing any pending debounce — otherwise the entry draft is pruned by
   `pruneDraftsToSelection` and the category draft lingers under a name the
   file no longer has.
   Every `drafts` read/write treats keys as OWN properties only
   (`hasDraft`, `Object.fromEntries`), because an entry may legitimately be
   named `__proto__` or `constructor`.
2. **The open category PANE itself is now a node PROPERTY** (`Open
   category`, `PROP_OPEN_CATEGORY`) **— not just the draft text inside it.**
   Before this, `state.activeCategory` was a plain field on the `state`
   object `attach()` recreates from scratch on every rebuild (§7.9): the
   draft text survived a tab switch, but the editor pane came back blank
   (category mode exited), because nothing pointed the reopened panel back
   at it. Fixed with the §7.9 two-phase pattern: `applyNotebookPayload`
   adopts the property's remembered name into `state.activeCategory` ONLY
   when nothing is already active (never clobbering an in-session
   navigation), then runs the existing "still exists?" validity check
   unconditionally on whichever value it now holds — a stale/deleted name
   is dropped and the property written back to `''`. Verified live: the
   pane reopens on the SAME category after a tab switch, the unsaved draft
   text is still in it, and nothing reaches disk until the user saves.

**A repaint must never destroy a draft (v0.87.3, owner report
2026-08-28: "tabbing to another workflow and tabbing back erases any
changes ... switching between workflows shouldn't ever reset anything in
our nodes").** A tab switch tears the panel down and rebuilds it, and the
rebuild repainted the editor from the FILE — then `refreshDirty()` saw
`textarea === lastSavedText` and CLEARED the draft. The edit wasn't merely
hidden, it was destroyed by a re-render the user never asked for. Fixed on
both sides of the restore race, because either can win: `populateEditor`
now shows `draftTextFor(state, name)` when one exists (keeping the FILE's
text as `lastSavedText`, so dirty/Save comparisons are unchanged), and
`syncDraftsFromWidget` re-applies the draft to the editor afterwards for
the case where `reloadNow`'s INSTANT CACHED PAINT beat the widget parse.
Both are idempotent and neither ever overwrites a textarea the user is
typing in. `draftTextFor` returns `null`, never `''`, so "cleared the box
and hasn't saved" stays a real draft. RULE: only a user ACTION clears a
draft — saving, typing back to the saved text, or selecting a different
entry (the owner's own list of acceptable resets). A re-render is not an
action.

**Unsaved-edit `drafts` (v0.87.0, owner ask 2026-08-28: "if you change a
prompt that is selected and run it without saving, it should run the
changed prompt").** A TAIL-appended (after `pinned`, §8) hidden `drafts`
STRING widget, default `"{}"` — a JSON object mapping selected entry name
→ unsaved text. `resolve_selection` (the shared live path `read_entry` AND
§6.14's pin capture both call) applies a draft on top of the file's text
for any SELECTED name it holds; text only, so v0.85.0's file-order sort is
untouched. A draft naming an unselected or nonexistent entry is ignored
(scratch buffer, not a contract); malformed JSON degrades to "no drafts"
with a warning, `parse_pinned`'s posture. **Pinned mode wins outright.**
`IS_CHANGED` folds the EFFECTIVE (draft-overridden) text into its digest,
so a changed draft alone re-executes — without that, auditioning an edit
would silently replay the cached render. §6.14's `_capture_notebook`
forwards `drafts` too, so a baked pin records the text the run actually
used rather than the stale file. The panel keeps `drafts` in sync with the
active entry (400 ms debounce; cleared immediately on save or on typing
back to the saved text; pruned when selection changes) and the muted hint
gains "N unsaved edit(s) — runs as edited". The §6.15 Prompt Builder HONORS DRAFTS TOO
since v0.90.0 (owner report 2026-09-02: routing a prompt through a Builder
silently ran the saved text while this very hint promised otherwise). It
still never goes through `resolve_selection` — it resolves blocks by NAME,
not a selection — so it carries its own tail `drafts` widget, mirrored from
whichever Notebook it shows, and applies it in `_resolve_blocks`/
`_blocks_token` reusing `nodes_notebook.parse_drafts` rather than
reimplementing it. The pre-v0.90.0 sentence here claimed the Builder was
"unaffected BY DESIGN"; that WAS the deliberate v0.87.0 call, and it was
wrong — a hint that says "runs as edited" must be true wherever the text
goes.
The §6.16 state registry EXCLUDES `drafts` ("unsaved mid-edit scratch
text, not user-chosen state") so a Universal State can never capture or
replay someone's half-finished sentence.


**Three drag/write defects (v0.85.1, owner report 2026-08-28).**
1. *"If the top group has nothing in it you can't drag new items into it —
   they always end up in the last group."* `reorderEntriesLocally`'s
   `category` branch appended after the target category's LAST existing
   entry and fell back to `entries.length` when it had none — i.e. the end
   of the whole list, which renders inside whatever group is last. Purely
   an OPTIMISTIC-paint bug: `markdown_store.move_entry` finds the block by
   name and appends correctly, which is why it looked position-dependent
   and why "move the group down, drag, move it back" appeared to work. The
   empty case now derives its slot from the CATEGORY ORDER
   (`emptyCategoryInsertIndex`: first entry whose category ranks after the
   target; head region `''` ranks first; unknown names rank last).
2. **A refused move stayed on screen.** Both move paths painted
   optimistically and, on a 409, showed the conflict banner while LEAVING
   the row at its new slot — the panel displaying a move the server had
   just refused. Both now restore the pre-drag order before showing the
   banner (`entriesBeforeMove`).
3. **Spurious "file changed on disk".** `baseMtime` (what writes send as
   §3.5's `base_mtime`) and `paintedMtime` (what the cached paint and the
   inline-rename path read) were refreshed by different code paths, so one
   of the panel's OWN writes could leave the other stale and the next write
   was then refused verbatim by `check_conflict` — reproduced end to end.
   One helper (`noteFileMtime`) now sets both from every write response.


**Selection emits in FILE order, not click order (v0.85.0, owner report
2026-08-28: "sometimes the order of images doesn't match the order of
list").** `entry` records the order the user CLICKED, and the panel's own
gestures never agreed on what that meant — ctrl+click APPENDS, shift+click
takes a list-ordered `entries.slice()`, and toggling an entry off then on
moved it to the end — so §6.10's run token `t{N}`, the save-path
components and the image order all followed click history rather than
anything visible in the list. Fixed at BOTH ends: the panel stores the
selection through `orderNamesByList(names, state.entries)` (so the widget
itself is honest), and `resolve_selection` sorts by the parsed file order
before returning (so ALREADY-SAVED workflows and hand-built `/prompt`
callers are canonical too — the widget keeps whatever it holds, the OUTPUT
is what's sorted). Both are stable, and unknown names are kept LAST rather
than dropped (a stale selection mid-reload must never lose entries).
`resolve_selection` is also §6.14's pin-capture path, so a pin records
exactly the order its run used. CONSEQUENCE: for a workflow whose click
order differed from list order, `t{N}` renumbers — a solo token written
down from an earlier run points at a different combination now.


**Header parity with §6.2's controller (v0.81.0, owner: "this should be
consistent in the prompt library as well").** `buildCategoryHeaderRow` is
now label + delete button (`.llnb-category-label`/`.llnb-category-delete`,
the controller's `.llsc-category-*` trio llnb-prefixed): collapsed headers
show `▸ name (N)` (client-side count over loaded entries, no fetch), and
every header carries an armed two-click ✕ (per-button `_armed`/timer,
`DELETE_CONFIRM_MS` 4 s) that routes through the EXISTING
`performDeleteCategory` → §5 `/delete_category` (non-destructive §3.4
merge-upward; conflict/mtime handling and the `Collapsed sections`
property cleanup ride along for free). The ✕ is isolated from the header's
tap/rename machinery (stopPropagation + target guards); pinned mode never
renders headers, so never the new UI. NOTE (shared-tree archaeology,
2026-08-25): the §3.4 `delete_category` primitive + §5 route + the
contextual Delete button shipped from a CONCURRENT session's working-tree
round adopted into v0.81.0 — its FORMAT rows landed a commit early, inside
v0.80.1's docs stage.


**Content-derived `IS_CHANGED` (v0.80.0 sweep-performance round).** Through
v0.79.0 the token was the whole file's mtime+size — so editing ANY entry in
a big library file, even one the node never selected, cascaded through
core's recursive node signatures and re-ran entire downstream sweeps. Now
`_selection_token`: a valid pin → the constant `"pinned"` (the pin JSON is
a widget already in core's input-hash key, and the FILE is irrelevant while
pinned — file edits no longer re-run pinned nodes at all); live → sha1 of
resolved path + each SELECTED entry's name and current text (`<missing>`
markers keep appear/disappear visible). Unselected entries change freely.
`_load_notebook_cached` memoizes the parse by `(mtime_ns, size)` —
re-`stat`ed every call, so cross-machine edits are never missed — and
`resolve_selection` reads through it too.


**Option/Alt-click opens or closes every section (v1.14.0, owner ask
2026-11-02: "You should be able to option click on arrows to open/close all
sections at once").** The clicked header decides the direction: an open one
closes every section, a closed one opens every section (the Finder
disclosure-triangle convention). One shared pure helper, `api.js`
`collapseAllFrom(collapsed, categories, clicked)`, returns the new collapsed
Set; the Notebook (`setAllCategoriesCollapse`), the Prompt Builder
(`toggleGroupCollapse(state, category, all)`), the Lora Loader State
Controller and the Universal State Controller
(`_toggleCategoryCollapsed(category, all)`) all call it and then write the
result through their usual `Collapsed sections` / `Collapsed groups`
property, so it persists exactly like a single collapse. The Alt state is
read at pointerdown OR pointerup (whichever carries it). It never selects a
category (the Notebook's "first tap only selects" rule does not apply), and a
header's `dblclick` returns early when Alt is held, so two quick Option-clicks
are close-all then open-all, never a rename. Keyboard: Alt+Enter/Space on a
focused header does the same. Every header's tooltip
(`api.js` `sectionHeaderTitle`) names the gesture.

**Collapsed sections persist per workflow (v0.79.0, owner ask 2026-08-23:
"I often group by type of workflow so I never want to see specific prompts
in specific workflows but they keep opening up").** The panel's
`state.collapsedCategories` Set became a render-time CACHE over
`node.properties['Collapsed sections']` (an array of collapsed category
names — a PROPERTY, not a widget, so no §8 positional hazard; Title-Case
name per the pack's property convention). Registered at attach via the
addProperty + wrapped-onPropertyChanged + explicit-apply idiom; since
attach precedes `configure()` and the entries-populated render is always
async, configure's properties loop lands the saved array before the first
real paint — collapsed from first paint, no flash. All five Set-mutation
sites write through (`syncCollapsedSectionsProperty` + setDirtyCanvas):
both `toggleCategoryCollapse` branches,
`restoreCategoryCollapseAfterDoubleClick`, and the two rename-migration
sites. Unknown names are kept harmlessly and drop out on the next write.
A hand-edited property repaints. No localStorage anywhere in the path.
Pure helpers `toggleCollapsedSection`/`isSectionCollapsed` exported
(its parser is the shared `parseCollapsedGroups`, `lora_library/group_helpers.js`). (Tap semantics unchanged: the selecting tap
on an inactive header only reveals; the second tap toggles.)


**NAS round (v0.74.0, 2026-08-22; owner: "sometimes looks broken but just
takes over a minute to load, even when just tabbing between open
workflows", usually from a remote browser):** the notebook routes no longer
touch the disk on the event loop (resolve + §2 guard + read/write all run
in a worker thread), and `GET /notebook` accepts `known_mtime` so a reload
of an unchanged file costs one `stat` (§5). The frontend paints instantly
from a per-file session cache, sends the mtime it last painted and keeps
the painted list when `unchanged` comes back (§7.2). Frontend detail:
`notebook.js` keeps a module-level `Map` keyed by the `file` value exactly
as the panel sends it (per file, never cross-file) → `{payload, mtime}` of
the last successful load or mutating POST response in this browser
session; `reloadNow()` paints a cached payload IMMEDIATELY through the same
`applyNotebookPayload()` a successful fetch uses (a subtle "cached —
refreshing…" mark in the status row), then runs the normal fetch; every
successful load and every mutating POST updates the cache
(`syncNotebookCache`; entry text too, so the search corpus stays current
across Save/New/Delete/rename). The reload GET carries
`known_mtime=<state.paintedMtime>` (per node; never for a file the panel
has not painted); an `unchanged` answer clears the mark, keeps cache and
mtime, re-renders nothing (only an explicit reload on an already-showing
file — conflict Reload, unpin — re-runs the editor half). The v0.68.1
one-load-per-restore logic, `loadToken`/`configureReloaded` and the M3 pin
reconcile are untouched; a failed fetch still lands in the §7.2 error
state. Pure halves `notebookCacheGet`/`notebookCacheSet`/
`isUnchangedResponse` exported; pins in `tests/test_notebook_restore_js.py`,
`tests/test_notebook_search_js.py`.

**`pinned` (STRING, optional, TAIL-appended per §8, default `""`, `multiline:
false`, `"hidden": true` — provenance M3, v0.72.0).** Empty = live (the file
is re-read every run). Non-empty = the pin JSON EPS Save Image (§6.14)
captured when an image was made: `{"format": 1, "entries": [{"name":
"<entry name>", "text": "<entry text>"}, …], "source": {"file": "<notebook
file>", "token": "<run token or null>", "captured": "<ISO-8601 UTC>"}}`.
When parseable with ≥1 entry, `read_entry` outputs the pinned entries'
`text`/`name` lists IN PIN ORDER and never opens the file (it may have been
edited, renamed or deleted — that is the point); a malformed pin or empty
`entries` logs a warning and falls back to live. The live path's loud
missing-file / missing-entry errors are unchanged. `IS_CHANGED` folds the
pin value in. The frontend (§7.2) shows the pinned (old) text with a
"📌 Pinned — captured from image" badge, says whether it matches or differs
from the current library, and unpins in one click (= `""`); the §6.10
estimator counts a pinned notebook as `len(entries)`. Helpers:
`parse_pinned`, `make_pin`, `resolve_selection` (the shared live path). Frontend strings: badge `📌 Pinned — captured from image <token> —
matches library | differs from current library | library not loaded`; a
`≠` marker per drifted/missing entry (title: the current text's first line
or "not in the library anymore"); the clicked entry's OLD text read-only
(`readOnly`, not `disabled` — legible and copyable) in the editor; every
mutation (New/Delete/Save/rename/drag/move, keyboard flows) refused with a
status line while pinned; `entry`/`file` never written; **Unpin** writes
`""` (value + callback) and toasts "Unpinned — back to the live notebook".
Nothing in the UI creates a pin. Pins: `tests/test_m3_pinning_js.py`.

**v0.68.1 audit round (perf/bugs):** (1) **one load per restore** — the
attach-time reload is deferred one tick and stands down when `onConfigure`
already reloaded (`configureReloaded`), so a restored node fetches its
notebook once and a fresh node once (it used to fetch twice, full text,
on every workflow load / tab switch); (2) **search** builds a lowercase
corpus once per load (`buildSearchCorpus`, right after the `include_text`
payload) and repaints on a 120 ms debounce — Escape clears instantly,
semantics unchanged; (3) **header rename**: the dblclick-rename path
restores the header's collapse state from before the first tap of the
pair (`categoryTapMemo`), so renaming a not-yet-active category never
hides its entries (the first tap selects/expands, the second used to
collapse, and the rename then landed on a collapsed header).

- **A `scheme://` `file` value is REJECTED, loudly (2026-07-26 fix).**
  `Path("smb://host/share/x.md")` collapses the double slash to
  `smb:/host/share/x.md`, which is NOT absolute on POSIX — so a typed
  network address used to fall through to the relative branch and get
  joined UNDER the library folder. It failed in the worst way: the node
  reported a missing file (indistinguishable from an empty notebook) and
  the first SAVE would `mkdir -p` a bogus `smb:/host/…` tree inside the
  user's real library folder (`:` is a legal POSIX filename character).
  `LibraryContext.resolve_notebook_file` now raises `ValueError` naming
  the caller's own scheme, which `routes_notebook._resolve_path` turns
  into a 400 and the node surfaces at queue time. A NAS is reached by its
  MOUNT POINT (`/mnt/nas/loras.md`, `/Volumes/share/loras.md`,
  `/run/user/<uid>/gvfs/smb-share:server=…`), never by its URL.

- **List scroll position is preserved across re-renders (2026-07-24 owner
  fix):** `renderList()` rebuilds the left column on every selection,
  save, poll refresh, drag, and collapse — the rebuild now restores the
  prior `scrollTop` instead of resetting to the top.
- Widgets: `file` (STRING, default `"loras.md"`), `entry` (STRING — the
  SELECTION; the DOM widget UI sets it, but it stays a plain serialized
  STRING so workflows and the API can drive it without our JS). Multi-
  select: `entry` holds one entry name per LINE (newline-separated, order =
  selection order); a single name is the degenerate one-line case, so every
  pre-multiselect workflow keeps working unchanged.
- The two-pane editor (§7.2) is a DOM widget that does NOT serialize into
  the workflow — only `file` + `entry` persist (owner requirement: the
  workflow stores the pointer, never the text).
- Outputs: `text` (STRING) + `name` (STRING), both declared
  `OUTPUT_IS_LIST` — one element per selected entry, in selection order.
  ComfyUI's list execution then runs every downstream consumer once per
  element: selecting three prompts queues one run that generates with each
  prompt separately (the owner's fan-out ask), and a single selection
  behaves exactly like a plain STRING for typical wiring. `name` is the
  entry's heading text (§3.2) — usable for filename prefixes, captions, or
  routing.
- Execution: resolve → parse → return the entries' texts+names. Missing
  file, an empty selection, or ANY missing selected entry ⇒ node error
  naming the file/entry (a failed lookup must be loud at queue time, §3.5
  notwithstanding).
- `IS_CHANGED` → `(resolved_path, mtime, size, entry)` tuple-ish string so an
  on-disk edit from the *other* machine re-executes; `VALIDATE_INPUTS`
  returns True (entry names are dynamic).

### §6.2 `LoraLibraryApplySet` (display: "EPS Apply LoRA Set")

**v0.81.0 consistency round (owner reports 2026-08-25).** (1) `# name`
creation: `_doNewCategory` paints the fresh group BEFORE `_saveLayout`'s
POST (the sibling rename/drag flows already did; on a NAS the un-painted
second read as "didn't create") and `_saveLayout`'s shared catch now toasts
— a failed layout write was previously status-line-only, which is hidden by
default. (2) Collapsed groups persist per workflow:
`properties['Collapsed groups']` mirrors §6.1's `Collapsed sections` idiom
(shared pure `parseCollapsedGroups` from `group_helpers.js`, read/write halves, 5 write-through sites,
apply at construct + configure). (3) Delete State is optimistic:
`_doDelete(entry)` removes the row from `_setsCache` and toasts
`Deleting "X"…` before the POST; failure restores from a pre-mutation
snapshot + loud toast; `_deleteInFlightSlugs` (a Set — concurrent deletes)
filters every `_applySetsResponse` so a stale poller snapshot can never
resurrect the row mid-flight.


**`pinned_state` (STRING, optional, TAIL-appended after `set`/`strength_scale`/
`loader_slot` and the model/clip sockets, default `""`, `multiline: false`,
`"hidden": true` — provenance M3, v0.72.0).** Empty = live. Non-empty =
`{"format": 1, "slug": "<slug>", "name": "<set name>", "set": {<the
normalized §4 set dict exactly as sets_store.load_set returns it — format 1
rows or a format 2 composite>}, "source": {"token", "captured"}}`.
`apply()` runs the pinned `set` dict through `normalize_set` and the SAME
`loader_slot`/resolve/apply path as a loaded file, never reading the sets
folder; a pin wins even if the combo reads `None`. Malformed/invalid pin →
warning + live. `IS_CHANGED` folds it in. **§8 hazard, handled by
`sets.js`:** its frontend-appended `mirrors loader` combo stays AFTER
`pinned_state`; a pre-M3 workflow carried the mirrors value in slot 3, so
on configure a non-pin string found in `pinned_state` while `mirrors
loader` is still default is MOVED to mirrors and `pinned_state` blanked
(one-time, silent, console-logged). Frontend: a display-only `addDOMWidget` row
appended LAST (after `mirrors loader` — litegraph's save leaves a hole at a
`serialize:false` index and restore skips it, so the non-serialized row
must follow every serialized widget), hidden (both flags) until a pin
arrives: `📌 Pinned state: <name> — captured from image <token> — matches
current state | differs from current state | state no longer exists (404) |
current state unavailable | checking current state…` from one token-guarded
`GET /lora_library/set?slug=`, a `stem strength` summary (`L0 … / L1 …` for
format 2), **Unpin** (toast "Unpinned — back to the live state"); the `set`
combo reads `set (ignored while pinned)` + disabled while pinned and is
restored exactly on unpin. `migrateLegacyMirrorsValue` /
`healLegacyWidgetShift` run inside the chained `onConfigure` before the
pin sync.

- Optional inputs: `model` (MODEL), `clip` (CLIP).
- Widgets: `set` (COMBO of set names by slug + `"None"`), `strength_scale`
  (FLOAT 0.0–2.0, default 1.0, step 0.05 — master multiplier on every
  applied strength). **`strength_scale` is HIDDEN by default** (owner ask
  2026-07-20: "this should be turned off by default … by default the
  strength should pass through what is set in the loader … it's an edge
  case"): a node property `Show strength scale` (default false, right-click
  Properties) reveals the widget. Hidden, its value stays `1.0`, so the
  default is a clean pass-through of each set's stored strengths — the
  multiplier never silently overrides them. Move `strength_scale` to
  `optional` (default `1.0`) as part of this change (same rationale as the
  Switcher's `toggles`, §6.4): a hidden widget still serializes from the
  frontend, and `optional` makes a hand-built `/prompt` that omits it get
  `1.0` rather than a "required input missing" rejection. The apply math
  (`strength * strength_scale`) is otherwise unchanged.
- Outputs: `MODEL`, `CLIP`, `LORA_STACK`, `STRING` (`trigger_words`),
  `STRING` (`loras_text`).
- `loras_text` is the normalized summary of what was applied (owner format,
  2026-07-18c — filename/caption-friendly, no `<>`/`:` punctuation): the
  enabled, resolved rows in order as `stem_strength` tokens —
  `MYLORA_HIGH_1`, `detailer_0.8` (dual strengths append both:
  `detailer_0.8_0.4`) — `stem` = basename without extension, strengths
  post-`strength_scale` formatted `%g`, tokens space-joined; `""` when
  nothing applied.
- **`loader_slot` (INT, optional, default 0, owner ask 2026-07-20, §4.1):**
  which loader's slice of a COMPOSITE (format-2) state to apply. `0` = the
  first loader (and the whole config for a plain format-1 state, where the
  slot is ignored). For the WAN workflow: an Apply node representing the high
  loader uses slot 0, the low loader uses slot 1 — so two Apply nodes on the
  SAME composite state produce DISTINCT `loras_text` (this is the fix for the
  owner's "both Apply nodes show the same loras_text" report — same root
  cause as the controller's shared-config bug). Out-of-range clamps to the
  last loader. HIDDEN by default behind a `Show loader slot` node property
  (same declutter pattern as `strength_scale`); most single-loader users
  never see it. In `optional` (API-omit-safe), default 0.
- Behavior: loads the §4 file; selects the slice per `loader_slot` when the
  file is format 2 (else the single `loras`); applies enabled rows IN ORDER
  via the same core machinery ComfyUI's own LoraLoader uses, when
  `model`/`clip` are wired; always emits `LORA_STACK` = `[(file, strength_model,
  strength_clip), …]` for enabled rows (efficiency-nodes-compatible) and
  `trigger_words`. With no model/clip wired the node is a pure
  stack/trigger source. `"None"` (or a missing/unresolvable set) with
  model/clip wired ⇒ passthrough + empty stack; missing SET file logs a
  warning, missing individual loras follow §4 skip rules.
- `IS_CHANGED` → set file mtime/size + widget values; `VALIDATE_INPUTS`
  True (set list is dynamic).
- **Sync target of the controller's Push State (§6.3).** EPS Apply LoRA Set
  needs no structural change for this: the controller's Push State button
  sets each EPS Apply LoRA Set node's `set` widget to a chosen state and
  triggers a re-read. So one controller can keep any number of EPS Apply LoRA Set nodes on the same state at once — the owner's "multiple EPS Apply LoRA Set nodes all controlled by one controller, kept in sync" use case.
- **`mirrors loader` tag (owner ask 2026-07-19c: "set different EPS Apply LoRA Set nodes to different Power Lora Loaders as targets"; since v0.64.0 the tag may name an EPS LoRA Picker too, anywhere in the workflow — candidates walk subgraphs and labels carry path ids, `#3:2`-style, matching §6.3's target combo).** A FRONTEND-ONLY
  combo widget (added by `sets.js` on nodeCreated; the server never sees
  it) listing the graph's PLL nodes plus `"(any)"` (default). It's a
  GROUPING TAG for §6.3's selective Push — naming a Power Lora Loader does
  not change what the node executes (states still come from the file).
  **Naming an EPS LoRA Picker does (v1.51.0, owner report and decision
  2026-12-22: "picker always wins"):** at queue time `sets.js` gives the
  `pinned_state` widget a `serializeValue` that finds the picker by path id
  and sends `{"format": 1, "picker": {"loras": [<the picker's rows>]}}`.
  `apply()` runs those rows through `nodes_picker.selection_stack` (the
  picker's own code), then `strength_scale`; `set` and `loader_slot` are not
  read, and an empty list applies nothing. Order: image pin, then picker,
  then `set`. The widget's own value stays `""`, so the saved workflow holds
  only the tag; EPS Save Image skips a node whose `pinned_state` is filled,
  and the image's workflow already carries the picker's rows. `scope` is not
  sent. `IS_CHANGED` uses the picker's token (rows + sidecar mtimes). Serialized with the
  node (appended after the server widgets — appended-last consistently so
  positional restore stays aligned); stores the tagged PLL's node id,
  displayed by title; tolerates the id disappearing (falls back to
  "(any)").

**Nested subgraphs (v1.2.0, owner ask 2026-10-03: "make sure all of the
nodes that can control other nodes also looks into nested nodes"; §7.10).**
The `mirrors loader` combo lists every Power Lora Loader and EPS LoRA Picker
in the WHOLE workflow, subgraphs included, as `<title> #<path id>` (`#3:2` =
node 2 inside SubgraphNode 3 — exactly what the API prompt calls it), and
`healMirrorsTags()` (a tag whose loader vanished falls back to `(any)`) hears
`onNodeRemoved` on EVERY graph through the shared stored-and-re-verified watch
(`api.watchAllGraphs`, key `__epsSetsMirrorsWatch`), re-verified from each
`nodeCreated`, each heal pass and each dropdown open. It used to be an
install-once flag: core restores a graph's hooks on every subgraph enter/exit,
after which a deleted loader silently stopped resetting the tag. An Apply node
that itself sits inside a subgraph is found by the controller's Push State
(§6.3) the same way (`walkLiveNodes`). A node inside a subgraph definition that
several SubgraphNodes share is one node object listed once per instance path;
all of its instances read the same widgets.

### §6.3 `EPS Lora Loader State Controller` (frontend-only virtual node)

**An in-progress group rename survives a tab switch instead of being
silently destroyed (§7.9, owner report 2026-08-28, same bug class as the
Notebook's `drafts` widget).** `_categoryRename` (the open inline
group-rename `<input>`, `_beginCategoryRename()`) was pure in-memory/DOM
state: `onRemoved()` just nulled it, uncommitted, with no chance to save —
so a typed-but-not-yet-confirmed rename was destroyed, not merely hidden, by
a rebuild the user never asked for. `PROP_RENAME_DRAFT` (`'Group rename
draft'`) fixes it: a `[category, text]` node property (empty `[]` = no open
rename), kept in sync on every keystroke (`_syncRenameDraftProperty`, called
from the input's own `input` listener) and cleared ONLY on a real end-of-edit
— commit (Enter/blur) or cancel (Escape) — never as a side effect of a
repaint; `onRemoved()` deliberately does NOT clear it, since an involuntary
teardown is exactly what this property exists to survive. Restore is the
§7.9 two-phase pattern, because the property (restored synchronously by
`configure()`) and the layout/sets data the rename needs (an async fetch, the
category's header) can land in either order: `onPropertyChanged()` stashes
the restored value in `_pendingRenameDraft`; `_restorePendingRenameDraft()`
— called at the tail of every `_renderStateList()` — reopens the editor the
moment that category's header actually exists in the DOM, and is a no-op
otherwise; both call sites are idempotent, so whichever notices first wins.
`universal_controller.js` (§6.16) mirrors this exactly, superseding an
earlier attempt at the same problem that is worth naming as the cautionary
example: its old `onRemoved()` tried to FLUSH the open rename by calling
`_commitCategoryRename()` at teardown, as if the user had pressed Enter —
the §7.9 "second-half" failure mode, silently committing an edit the user
never confirmed, off a network round trip fired while the node is being torn
down. Never do that; persist-and-reopen, don't auto-commit-on-teardown.

**Three separate things have to say "EPS Lora Loader State Controller", and
missing any one of them makes the node look unrenamed.** Reported twice
(2026-07-22, again 2026-07-27) before all three were covered:

1. **The canvas title** — `static title` on the class. Always worked.
2. **The node library / search entry** — `app.ts`'s `registerNodes`
   synthesizes a def for every frontend-registered litegraph type with
   `display_name` HARDCODED to the registration name; it reads the class's
   `category` and `description` statics but never its `title`. The fix is the
   `beforeRegisterVueAppNodeDefs` extension hook, which `registerNodes`
   invokes on the def ARRAY *between* synthesis and
   `nodeDefStore.updateNodeDefs`. Patching the store afterwards (the first
   attempt) only reaches what hasn't already been derived from the def —
   which is why the search index agreed while the visible name did not.
3. **A title baked into an ALREADY-SAVED workflow** — the one that actually
   kept the bug alive. `configure()` restores `info.title` verbatim, so a
   graph saved back when the title *was* the class id carries
   `"title": "LoraLibrarySetController"` forever, and no amount of fixing the
   registration can reach it. Fresh nodes were always fine (they serialize no
   `title` at all), which is exactly why this looked fixed from the dev rig
   and stayed broken on the owner's machine. The class's `configure()`
   override rewrites that ONE exact stale string, leaving any deliberate
   rename alone.

Naming (owner 2026-07-18c, refined 2026-07-19): the node's DISPLAY name is
**"EPS Lora Loader State Controller"** (was "Power Lora Loader State
Controller" — "Power" dropped) and every user-facing word in its UI says
**state**, not set — widget label `state`, buttons in this order (Delete
last — owner ask 2026-07-22): `New State` (capture current rows as a new
state — the ONLY create path), `Save State` (overwrite the selected state
with current rows; a changed `name` field renames it IN PLACE, slug
unchanged — see below), `Push State` (broadcast — below), and
`Delete State` (two-click confirm). The class id `LoraLibrarySetController` stays frozen
(§8), and states ARE §4 set files — same storage, same routes, same files
the EPS Apply LoRA Set node reads; only the controller's vocabulary changes.

**Push State** (owner ask 2026-07-19; SELECTIVE since 2026-07-19c): sets
`LoraLibraryApplySet` nodes to the controller's currently-selected state
(writing each one's `set` widget + firing its callback). WHICH Apply nodes
it touches follows the controller's `target` and each Apply node's §6.2
`mirrors loader` tag: controller target = a specific PLL ⇒ only Apply
nodes tagged to that PLL (plus, when none are tagged to it, a toast says
so instead of silently doing nothing); controller target = `All…` ⇒ every
Apply node regardless of tag; an Apply tagged `"(any)"` is included in
every push. The toast reports the count. This is the sync mechanism for
"different Apply nodes represent different loaders, one controller keeps
each group in step." It also double-serves as an explicit re-apply.

**Composite multi-loader capture/apply (owner ask 2026-07-20, §4.1
format 2): with target = `All Power Lora Loaders (N)`, each loader keeps its
OWN config.** The prior behavior — capture read only the lowest-id PLL and
apply wrote that one config to ALL — is replaced FOR THE `All` TARGET ONLY:
- **New State / Save State with target `All`:** capture EVERY PLL's rows, in
  ascending-node-id order, into a §4.1 format-2 state (`loaders[i]` = the
  i-th PLL). Also mirror `loras` = `loaders[0]` (§4.1). The read-back toast
  summarizes per loader ("Saved 'WAN': L0 detailer 0.8 / L1 detailer 0.3").
- **Selecting/applying a format-2 state with target `All`:** apply
  `loaders[i]` to the i-th PLL by ascending id; if the state has FEWER
  loaders than the graph, extra PLLs are left untouched (never guess) and a
  toast notes the mismatch; extra state loaders beyond the PLLs are ignored.
- **Single-PLL target** (target = one specific loader): capture writes a
  plain format-1 state (that one loader's rows). Applying a format-2 state to
  a single target uses the slice for THAT loader's ascending-id index among
  the graph's PLLs (clamped), so single-targeting the low loader restores the
  low slice; a format-1 state applies its single `loras` as before.
- **Backward compatible:** a format-1 state through target `All` still
  applies its one config to every PLL (unchanged). Nothing about the
  single-loader common case changes.

**State selection must not depend on widget-internals (2026-07-19c
hardening).** v0.12.0's apply-on-select shadowed the combo's `setValue` —
correct on the dev rig's frontend but STILL reported broken on the owner's
ComfyUI 0.28.1 ("strengths are still not saved or updated"), i.e. the
shadow point is not stable across frontend builds. The durable design: the
controller OWNS its state dropdown end to end — clicking the state widget
opens a menu the controller builds itself (`LiteGraph.ContextMenu` or
equivalent), and every pick runs capture-independent apply logic directly.
No reliance on `BaseWidget.setValue`/`callback` semantics, so no
same-value no-op and no version skew. Additionally: `Save State` performs
a READ-BACK after saving (GET the state and toast the saved rows —
"Saved 'X': detailer 0.8, grain 1.2") so file truth is visible; and while
`Show status` is on, the status line names the capture-source loader id +
row count on every capture/save. Diagnose the 0.28.1 failure by upgrading
the dev rig's `comfyui-frontend-package` to the version ComfyUI 0.28.1
pins before concluding anything.

**Strength persistence — 2026-07-19 bug fixes (owner: "Save State doesn't
work; the loader isn't remembering strengths; re-picking reverts").** Two
distinct causes, both fixed here:
1. Re-selecting the SAME state in the `state` combo is a no-op on this
   litegraph fork (the callback only fires when the value CHANGES), so
   after Save State a re-pick never re-applied and looked like a revert.
   Fix: apply must be invokable independently of a combo-value change —
   `Save State` re-applies immediately after saving, and any state
   selection (even to the current value) forces an apply. Verify the
   fork's actual same-value callback behavior live and route around it.
2. Capture must read the LIVE dragged strength. rgthree stores it at
   `widget.value.strength` and mutates in place on step/drag
   (power_lora_loader.js `stepStrength`: `this.value[prop] = …`), so a
   live read is correct — VERIFY on the rig with a REAL strength drag
   (not a programmatic value swap) against a real lora, since real loras
   carry `loraInfo` (strengthMin/Max) that rgthree clamps against; confirm
   capture and apply both preserve a hand-dragged value end to end. If the
   real drag path stores strength anywhere other than `value.strength`,
   read that and document it.

Registered purely in JS (like core's MarkdownNote) under the type name
`LoraLibrarySetController`; it never executes server-side and never blocks a
queue. It drives a **genuine, untouched `Power Lora Loader (rgthree)`**:

- **TWO-PANE layout (owner ask 2026-07-21 — supersedes the state DROPDOWN;
  "just the two-pane layout"):** replace the `state` COMBO with a Notebook-
  style two-pane DOM widget — LEFT: a scrolling list of ALL states (one row
  per state, the current one highlighted); RIGHT: the buttons stacked
  vertically. **Select vs. apply are SEPARATE clicks (owner ask 2026-07-21 —
  supersedes "clicking a row IS the apply"):** a SINGLE click only *selects* a
  row (highlights it, loads its name into the `name` field) and does NOT touch
  any loader — so the user can rename or delete a state without rewriting every
  wired loader. A SECOND click on the already-selected row (i.e. a double-click,
  or a click on the row that is already highlighted) is what *applies* the state
  to the target loader(s) — forcing the apply even when re-picking the same row,
  per the strength-persistence fix. (The old auto-apply-on-single-click was too
  eager: selecting to rename/delete detonated an apply across all loaders.) A
  `name` text field for New/Save stays. **Save State renames IN PLACE
  (REVERSED 2026-07-22, owner bug report: "selecting a state, changing the
  name of a state, and clicking save will create a new entry" — supersedes
  the 2026-07-21 save-as-new interpretation):** Save State ALWAYS writes to
  the selected state's own slug (`POST /lora_library/set` slug-form,
  `{slug, set}`); a non-empty `name` field that differs from the selected
  state's name rides along as `set.name` — a rename-in-place. The slug
  NEVER changes (sets_store.save_set's caller-supplied-slug contract), so
  EPS Apply LoRA Set nodes referencing the state by slug keep working.
  Renaming to another state's display name is allowed (slugs stay unique;
  the list's dedup "(slug)" suffix disambiguates). `New State` (empty name
  → capture current rows) is the ONLY create path. The selected
  state must still round-trip as a serialized value
  (keep the internal `set` STRING widget, hidden, driven by the list
  selection — the Notebook's `entry`-widget trick, §7.2), so a saved
  workflow reopens on the same state and re-selecting never auto-re-applies
  on load. Storage is UNCHANGED (per-state JSON files in the shared library
  folder, configured in Settings as today — NO file/Browse panel this round,
  owner scoped it to "just the two-pane layout"). Mirror the Notebook's
  list-render/scroll/click/highlight (`web/lora_library/notebook.js`) and its
  DOM-widget sizing so the panel fills the node and never collapses.
- Widgets/controls retained: `target` (COMBO of PLL nodes by title `#id`,
  PLUS `All Power Lora Loaders (N)` when N ≥ 2 — the WAN high/low case;
  auto-selects when exactly one exists). **The saved target is never
  rewritten by a refresh that finds NO loader** (configure order, undo,
  subgraph swap or delete + re-add pass through an empty graph): only an
  empty value becomes `(none found)`; a saved one, including a sticky
  `All ... (N)`, stays and the status line reports "not found" until the
  loader is back — the same tolerance as a stale id among 2+ loaders
  (`tests/test_controller_target_persist_js.py`). **Target discovery must NEVER
  depend on drawing (v0.63.1, owner report 2026-08-14: "won't see a Power
  Lora Loader node when dropped into a workflow").** It rode only on
  `_heartbeat()`, which runs from `onDrawForeground()`, and that loses the
  event three separate ways: the heartbeat self-throttles to 1/sec so the
  draws a drop triggers are swallowed and an idle canvas never re-triggers
  it; litegraph only draws VISIBLE nodes, so an off-screen controller
  never beats; and the Vue renderer never calls `onDrawForeground` at all
  (the §7.5 rule, biting a THIRD time after the v0.61.3 run-count readout).
  Rig-proven: after a drop the combo still read `(none found)` until a draw
  was forced by hand. **The same watch was audited across the pack and
  added where it was load-bearing (v0.63.2): the Run Multiplier's run-count
  readout** (its count depends on the WHOLE upstream graph, but its other
  triggers only fire for its own edits, and `EPSCrossSweep` is deliberately
  NOT in `eps_image.js`'s `VUE_AFFECTED_CLASSES`, so Vue support is a
  promise that file has to keep) **and the LoRA Picker's Send row** (whose
  behavior was already correct -- options rebuild on open, the click
  re-probes -- but whose printed "no loader" message could outlive the
  truth). Audited and deliberately NOT changed: `sets.js`'s `mirrors
  loader` combo (dynamic `options.values`, re-evaluated on every open),
  `image_grid.js`'s graph scans (action- and event-driven), and
  `switcher.js`'s shared checkbox column (canvas-drawn by nature, so the
  draw IS its trigger). NOTE for anyone extending this: litegraph has NO
  dependable graph-level CONNECTION hook -- rig-probed 2026-08-14,
  `onConnectionChange` never fired at all and `onAfterChange` caught a
  programmatic connect but not a disconnect -- so `onAfterChange` may ride
  along as an opportunistic extra, never as the guarantee. The node now also watches the GRAPH — a chained,
  install-once wrap of `onNodeAdded`/`onNodeRemoved` (verified on the rig
  to fire for a manual drop, a delete, and every node of a
  `loadGraphData`, in both renderers, with `app.graph` surviving a load as
  the same object), refreshing every controller in that graph coalesced to
  one pass per tick (a DEFERRAL, not a polling timer — `onNodeAdded` fires
  once per node, so a workflow load would otherwise re-scan hundreds of
  times). The heartbeat stays for slower drift (titles, row counts).
  **TWO TARGET FAMILIES + NESTING (v0.64.0, owner ask 2026-08-14: "eps
  lora state controller and eps apply lora set should be able to control
  eps lora picker. make sure it works even when the nodes are nested"):**
  the target combo lists BOTH `Power Lora Loader (rgthree)` and
  `EPSLoraPicker` nodes, found by `api.walkLiveNodes(app.graph)` — the
  whole workflow, subgraphs included. Identity is the execution-shaped
  PATH id (`#3:2` = node 2 inside SubgraphNode 3; rig ground truth: that
  is exactly what `graphToPrompt` calls it), so an inner id colliding
  with a root id can never mis-resolve; `api.findByPathId` resolves
  segment by segment and degrades to null on a stale tail. The picker
  family's technique: its whole state IS the hidden `selection` JSON
  widget (§6.13), whose row shape equals the controller's internal
  `{file, on, strength, strength_clip}` — probe = widget present,
  capture = parse, apply = rewrite `loras` with the picker's per-workflow
  `scope` PRESERVED, then poke `node.__epsLpReload` (picker.js publishes
  it) so the panel repaints from the widget. The no-rgthree gate lives
  INSIDE the PLL branch — a picker target works with rgthree
  uninstalled. The multi-target entry is now **`All loaders (N)`** across
  both families; the regex still accepts the sticky pre-v0.64.0 "All
  Power Lora Loaders (N)" value from saved workflows and the first combo
  refresh rewrites it. Ascending order (All-capture reads lowest,
  composites map `loaders[i]` by rank) is `comparePathIds` —
  segment-numeric over the path. Push State reaches Apply Set nodes in
  subgraphs too, and `mirrors loader` tags carry path ids and may name a
  PICKER (§6.2). Graph watches install on EVERY graph
  (`api.walkGraphs`) — a subgraph's `onNodeAdded` fires only on the
  subgraph itself — re-armed on each refresh so a newly created
  subgraph is watched before anything happens inside it.
  **GROUPS in the left pane (§4.2, v0.65.0 — owner: "the same ability to
  add a # to the left row and create groups as the lora notebooks. Same
  drag and drop etc."):** a `#`-prefixed name in the `name` field turns
  New State into New GROUP (the Notebook's exact New-button contract;
  `isGroupNameInput`/`groupNameFromInput`, shared from `group_helpers.js`). The
  pane renders uncategorized rows first, then each group's header +
  rows, from the §4.2 layout merged with the sets cache (layout-only
  slugs skipped, cache-only sets appended ungrouped). Headers: tap =
  collapse toggle (▸ + count when collapsed; per-browser state), drag =
  move the whole group, hover ✕ = armed two-click GROUP remove (its
  states move to ungrouped — a state is never deleted from a header).
  Rows: the Notebook's pointerdown machinery verbatim — movement under
  STATE_DRAG_THRESHOLD_PX stays a click and lands in `_onSetPicked()`
  (select-vs-apply untouched); a real drag reorders/moves with the same
  nearest-midpoint drop geometry, headers meaning "append to this
  group". CAPTURE-phase window listeners (the 2026-07-30 Vue lesson).
  Every drop is a client-side layout edit + one full-replace POST; the
  server's HEALED response replaces the cache, and a failed save
  refetches so the pane snaps back to stored truth. `New State`
  (captureBtn) left the probe-driven disable loop for this — group
  creation must work with no loader in the graph; `_doCapture()` already
  probes first and toasts (the picker Send button's blocked-not-disabled
  precedent).
  **The `set` combo displays NAMES (v0.65.0, owner report: a pushed
  state showed as "state-1"):** sets.js installs ComboWidget's own
  `options.getOptionLabel` (frontend source: it drives both the
  on-canvas text and the dropdown rows) mapping slug → display name from
  the same feed the values come from; the VALUE stays the slug — that is
  what the API prompt executes — and an unknown slug falls back to
  itself, never blank.
  Buttons (stacked in the RIGHT
  pane, Delete LAST — owner ask 2026-07-22): `New State`, `Save State`,
  `Push State` (broadcast to all EPS Apply LoRA Set nodes), `Delete State`
  (two-click "Are you sure?" confirm; the armed button is visually
  distinct, survives background cache refreshes for its full window, and
  selection is slug-anchored so a mid-window sets-poll cannot invalidate
  it — the 2026-07-18 "delete does nothing during a running workflow"
  bug). **v0.67.2 (owner reports 2026-08-20):** (1) the §4.2 layout is
  TOKENED — every local edit bumps `_layoutToken` in `_saveLayout`, the
  4s poll snapshots it before its GETs and discards a response the token
  outran or one landing mid-save, and saves coalesce (a newer edit during
  an in-flight POST re-posts instead of racing) — a reorder no longer
  "moves, moves back, then lands"; (2) `_renderStateList` never rebuilds
  under an active drag (deferred; pointerup/cancel flush AFTER the drag
  is nulled so the drop's own render is immediate); (3) repaints are
  change-gated — the sets apply and the layout GET compare a JSON
  signature, and the 1 Hz probe only writes status/buttons/dirty when
  its verdict changed (`_disarmDeleteButton` re-syncs its own disabled
  state) — the poll used to tear every row down twice per tick and force
  a canvas redraw every second per controller; (4) `# name` → group
  clears the name field through `_clearNameField` (value + callback +
  dirty — the Vue input only follows the callback; rig-verified under
  both renderers) and opens the group, the Notebook's behaviour.
  **v0.68.1 (2026-08-21, owner: "saving a state is slow / non-responsive"):**
  (1) the per-node 4 s sets/layout poll that rode on `_heartbeat()` is gone
  — it was draw-driven (2N requests per tick with N controllers on a busy
  canvas, NONE under the Vue renderer) and nobody listened to the
  `lora_library:sets-changed` event controllers dispatch. Controllers now
  SUBSCRIBE to it (per node, removed in `onRemoved`) so a capture/save/
  delete anywhere reaches every controller at once in both renderers, and
  ONE module-level shared poller (`registerController`/`runSharedSetsFetch`:
  a single `setInterval` at `SETS_POLL_MS` = 15 s, one in-flight fetch pair
  feeding every live controller, paused while `document.hidden`, a catch-up
  refresh when the tab is shown again, stopped with the last controller)
  covers out-of-band edits; each receiver applies the v0.67.2 token/
  save-in-flight guards in `_applyLayoutResponse`. A successful layout POST
  fans its healed response out to the other live controllers in memory, so
  a group edit shows in every controller immediately. `_refreshSetsCache()`
  survives only for the explicit refetch after a failed layout save. (2) The
  `target` combo's `values` (a whole-workflow walk) no longer runs per draw:
  ComboWidget's `_displayValue` evaluates `values()` only when no
  `options.getOptionLabel` is installed (installed bundle), so the combo
  carries an identity mapper; `values` stays a function and rebuilds on
  open. (3) DATA-LOSS fix: `_layoutLoaded` (true after the first successful
  layout GET or POST) gates every layout edit — drag, `#` group, group
  delete, rename. Before it the local layout is the EMPTY default, and an
  edit used to POST that as a full replace and wipe every shared group; now
  an edit on an unloaded layout first awaits one GET (applied, the edit
  lands on top), and a failed GET REFUSES the edit with a status line +
  toast ("Group layout not loaded yet — try again") instead of posting. (4)
  `onRemoved` tears down an in-flight row drag's capture-phase window
  listeners (`drag.cleanup`), the sets-changed subscription and the poller
  membership, and `_removed` keeps late responses from painting a detached
  pane (tab switch). (5) Notebook parity: double-click a group header to
  RENAME it in place (inline `<input>` — Enter/blur commits, Escape cancels;
  `layout.order` key and `layout.categories` entry move together, collapse
  state follows, one `_saveLayout`; empty/duplicate names refused on the
  status line; the list never rebuilds under an open editor), and a row/
  group dropped back onto its own slot is a no-op — no render, no POST
  (`_isNoopStateDrop`, the Notebook's `isNoopMove` twin).
  **v0.73.0 (owner reports 2026-08-22):** (1) a click on a state no longer
  rebuilds the list — `_setSetValueSilently` → `_repaintSelection` toggles
  the active class on the rows already in the DOM (fallback to the rebuild
  only when the selected row is not there), and `_renderStateList` itself
  remembers/restores `listEl.scrollTop` across `replaceChildren()` (it used
  to clamp to 0 on every rebuild — a long list scrolled away on every
  click); (2) `# name` group creation, a duplicate name and a missing name
  are announced with toasts (the status line is hidden by default, so the
  flow was silent; on pre-v0.67.2 builds a poll landing right after could
  also momentarily paint the new group away).
  **States location line (v0.74.0, owner: "Surface it just like for the
  prompt library" — the Notebook shares between his computers because each
  node points at an absolute NAS file, while states live in the LIBRARY
  FOLDER `<library_dir>/sets/*.json` + `lora_sets_layout.json`, still the
  pack's default LOCAL folder on his machines):** the left pane ends in a
  compact `.llsc-states-loc` line (`flex: 0 0 auto` under the `flex: 1 1
  auto; min-height: 0` list — the list shrinks and scrolls, the line never
  crops it; its 30 px ride in `getMinHeight`). Two rows: "States:
  `<library_dir>/sets`" (monospace, front-truncated, full path in `title`,
  tooltip "Shared by every machine whose Library folder points here") + an
  **Open folder** button, and a one-line hint (or the server's §5
  `library_dir_note` diagnosis when it has one). When the library IS the
  pack default (`is_default_library`, else `library_dir` =
  `default_library_dir` separator-/trailing-slash-insensitively) the row
  reads "States: this machine only (default library folder)" and the hint
  "To share between computers, set Settings → EPSNodes → Library folder to
  the same NAS folder on every machine." (two fixed rows on purpose: one row
  ellipsised to nothing at the 300 px floor and wrapped prose swallowed the
  list). Open folder → `POST /lora_library/sets/open_folder` (§5,
  loopback-only; hidden when `is_local` is false; a 404 from an older
  backend toasts "Open folder needs a newer EPSNodes backend…"). Data: `GET
  /lora_library/config` through ONE module-level 30 s cache shared by every
  controller (`fetchControllerConfig`), fetched on attach and ridden by the
  shared 15 s poller; `GET /lora_library/sets`'s `sets_dir` +
  `is_default_library` preferred when present. No settings-change event
  exists, so the line follows a change within the TTL and at once on the
  next attach. DOM only; an element `ResizeObserver` re-fits the truncation
  (disconnected in `onRemoved`). Pure `statesLocationLine(config)` +
  `setsDirOf` exported; pins in `tests/test_pll_bridge_js.py`.
  **Browse… (v0.74.1, owner: "there is an 'open folder' button but not a
  browse button like other nodes. Why is this inconsistent?")** sits BEFORE
  Open folder, `is_local`-gated like it: opens the Notebook's server-folder
  picker in folder mode (`pickServerFolder`, §7.2) titled "Library folder
  for this machine" at the current library folder (the drive list when the
  server can't see it); "Use this folder" asks once more in-dialog ("Set
  this machine's Library folder to <path>? States, groups, favorites,
  presets and the default notebook will then be read from there." → "Set
  library folder" / "Back"), then `POST /lora_library/config` via
  settings.js's exported `setLibraryDir` (the `loraLibrary.libraryDir`
  setting mirrored so the dialog agrees); the shared /config cache is
  dropped, every controller's sets-feed copy forgotten,
  `lora_library:sets-changed` fired; toast "Library folder set to <path> —
  states, groups, favorites, presets and the default notebook now live
  there. Set the same folder on your other machines to share." Hint row,
  two variants clamped to two lines: LOCAL "To share between computers, set
  the Library folder to the same NAS folder on every machine — Browse… here
  (on the machine running ComfyUI), or Settings (gear) → EPSNodes → Library
  → Library folder. A remote browser sees that setting read-only."; REMOTE
  "Set the Library folder on the machine running ComfyUI (its Settings →
  EPSNodes → Library → Library folder, or Browse… in a controller there) —
  a remote browser can only view it." (no buttons). Row 1 and the button
  pair wrap at the 300 px floor; `STATES_LOCATION_PX = 72`. Owner fact
  behind it: the setting IS registered (EPSNodes → Library → Library
  folder) but only the host may change it (§2) — a remote browser sees it
  read-only, which reads as "missing". All existing behavior — apply-on-select, composite
  capture/apply with target `All`, selective Push, `Show status`,
  serialize-based capture (v0.14.1), own-menu version-proof apply (v0.13.0) —
  is PRESERVED; only the state-selection UI changes from a dropdown to the
  left list.
- Multi-target semantics: with `All…` selected, CAPTURE reads EVERY
  loader's rows (ascending node id) into a §4.1 format-2 composite state
  and APPLY writes `loaders[i]` back to the i-th loader — the composite
  bullets above (2026-07-20); a format-1 state through `All` still applies
  its one config to every loader. (The original lowest-node-id capture is
  gone — it is what the composite fix replaced.)
- A read-only `status` line exists for debugging but is HIDDEN by default;
  the node property `Show status` (boolean, default false, in the node's
  right-click Properties) reveals it. Fail-soft states (§ below) must
  surface through toasts/disabled widgets even while status is hidden.
- **Capture** reads the target's lora rows — value shape `{on, lora,
  strength, strengthTwo}` (rgthree) — into a §4 set (`strengthTwo` ⇒
  `strength_clip`; absent ⇒ `null`).
- **Apply** rewrites the target's rows to match the set exactly: row count,
  ORDER, on/off, strengths, then dirties the canvas. Loras missing on this
  machine stay in the row (rgthree shows its own missing-lora state) — the
  user sees the truth rather than a silently shrunken set.
- Feature detection, not version pinning: if the target's widgets don't
  look like PLL rows (no `.value.lora`), the controller disables itself
  with a visible message instead of corrupting widgets. nd-super-nodes'
  `{enabled, strengthClip}` aliases are read (not written) for capture.
- If rgthree isn't installed the node still loads and says so — pointing
  at `LoraLibraryApplySet` as the no-dependency alternative (ethos: the
  ComfyUI-only floor is §6.2; the controller is the upgrade for rgthree
  users).


**`# name` group creation was reading a stale field (v0.90.0, owner report
2026-09-02: "doesn't seem to work, or at least not reliably").** Three
earlier fixes (v0.67.2 field-clearing, v0.72.1 announcement, v0.80.1 loud
save failure) all addressed what happened AFTER
`isGroupNameInput(this._w.name.value)` read the field; none questioned
the read itself. Verified against comfyui_frontend_package 1.48.7's own
sourcemaps: **the Vue renderer was never at fault** -- PrimeVue's
`InputText` writes `widget.value` on every keystroke via the native `input`
event, no debounce. The gap is LEGACY CANVAS rendering, where
`TextWidget.onClick()` opens `LGraphCanvas.prototype.prompt()`: a floating
`<input>` dialog disconnected from the widget that commits ONLY on Enter or
its own OK button. Clicking this file's own `New State` DOM button is
neither -- the dialog's outside-click check tests `e.target === canvas`, so
a click on a real `<button>` neither commits nor discards; it just leaves
the dialog open with the typed text unread and `widget.value` stale. Enter
first and it worked; click straight through and it silently made a STATE
instead of a group. `_flushPendingNameEdit()` (a wrapper over the shared `flushPendingNameEdit` in `group_helpers.js`) now reads that dialog's live
DOM value and commits it (value + callback + dirty, this file's established
idiom) before both `_onCaptureClick()`'s branch and `_onUpdateClick()`'s
rename read, fail-soft if the frontend's internals ever change shape.

**This is also the root of the long-reported Notebook/Controller group
asymmetry.** The Notebook's name field is a pack-OWNED DOM `<input>`, live
on both renderers; the Controller's is a real litegraph widget because
§6.3's hidden `set` widget needs the slot beside it. They differ by widget
KIND, not by oversight -- fix the renderer gap, never "unify" them by
changing the widget kind.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03; §7.10).** Target
discovery (`findTargetCandidates`), the `All loaders (N)` set, capture/apply,
the composite loader-slot mapping and Push receivers already walked the whole
workflow since v0.64.0 (`api.walkLiveNodes(app.graph)`, path ids). v1.2.0 closes
two gaps. (1) The graph add/remove watch was an install-once flag; it now uses
the shared stored-and-re-verified pattern (`api.watchGraphHooks` /
`api.watchAllGraphs`, key `__epsCtrlNodeWatch`) and is re-verified from every
refresh pass, `onAdded`, the heartbeat and the shared sets poller's tick (the
only periodic point under Nodes 2.0, which has no heartbeat), re-scheduling one
refresh when it had to put a hook back. (2) A loader inside a subgraph
definition that several SubgraphNodes instantiate is ONE node reported once
per instance path; listing it per path double-counted `All loaders (N)`,
defeated the "exactly one loader → auto-select" rule and shifted every later
loader's composite slot index. Candidates are now one per node (first instance
path), while a stored `#7:2`-style label naming a later instance still
resolves by path / node identity. `comparePathIds` is the shared
`api.comparePathIds`.

## §6.4 `EPSSwitcher` (display: "EPS Image Switcher") — image toggle + fan-out

**v0.100.4 — paste with links keeps every row; Properties no longer
throws.** (1) Ctrl+Shift+V of a wired switcher came back with only
`<prefix>_1` wired. On 1.52.7 the copy half (`_serializeItems`) calls
`node.clone()`, which configures a snapshot with every input link nulled
and serializes it in the SAME tick; the configure wrap's post-restore
converge ran synchronously in `finally`, so it collapsed the snapshot to
`[<prefix>_1]` (dropping row labels with the removed inputs) before the
clipboard was written, and the paste's `connect()` calls, which go by slot
INDEX, found nothing to land on. The post-configure pass now goes through
the live path's deferred `scheduleConverge`; the runner skips a node that
is not in a graph (the never-added clipboard clone) and a node whose
`configure()` restarted, and the pass is idempotent. Paste with links now
keeps every wire, the spare, `toggles` and labels (high/low pairs too);
plain Ctrl+V and Clone give a tidy one-spare node with `toggles` kept.
This supersedes §7's note that the post-restore reconverge runs
synchronously: it still runs only AFTER the restore lands, one macrotask
later. (2) `LGraphNode.setProperty` (right-click → Properties, the
properties panel's Assign) scans every widget's `options.property` with
no guard on `options`; the header custom widget had none, so the property
applied and then the dialog threw (no `afterChange`, no repaint). The
header now carries `options: { serialize: false }`, the prompt-side twin
of its `serialize: false`, so neither payload changes. §6.11's Distributor
header had the identical gap and the identical fix. Pinned by
`tests/test_switcher_js.py`'s clipboard/paste/clone/setProperty probes.

**v0.100.3 — a row's `false` is STICKY to its row number (owner report
2026-10-27: "5 models connected but only model 1 turned on, I still get 2
videos", and every video's embedded workflow showed rows 1 AND 5 on).**
`pruneToggles` used to drop the key of every slot that was UNWIRED at the
moment a converge ran, so a freshly (re)wired socket always started
enabled. Converge runs after every link change (deferred one macrotask) and
after every `configure()`, and a row is unwired for the whole of any
gesture that lifts its wire: picking the wire up and dropping it back
(litegraph disconnects on pick-up, so the converge fires mid-drag), parking
it on the canvas, deleting and re-adding the loader. The row the user had
switched off came back ON, the queued `toggles` lacked its `false`, and the
backend ran it. Rig-reproduced on 1.52.7 with real mouse drags; on that
frontend the drawn boxes, the widget, `graphToPrompt()`'s `toggles` and the
workflow copy were always the same value, so the box DID read ON at queue
time, just unnoticed. Now only keys that cannot name a row at all (not
`<prefix>_N` shaped) are pruned; a real row's `false` is cleared only by a
click on that row or the header. Safe because every reader already ignores
an unwired slot's key (backend `execute`, `_switcher_is_statically_all_off`,
`allRowsState`/the header count), so a sticky key on a spare changes nothing
until something is wired in, and then the row is DRAWN off with its box
right there. The rule this replaces ("a re-wired slot starts enabled") is
therefore withdrawn: the failure it guarded against is visible, while the
one it caused was an extra run nobody asked for. Already-saved workflows and
videos that lost the key can't be repaired (the absence carries no intent)
and load with that row ON, honestly drawn. The Distributor's
visibility-driven clear (§6.11) is a different mechanism and is unchanged.
Pinned by `tests/test_switcher_js.py`'s attach probe (lift, drop back,
pairs, configure gap, in-place swap, foreign keys).

**v0.68.1 audit round (backend, high/low pairs):** `check_lazy_status`
requests a row's `_low` only when that row's HIGH is itself wanted
(connected, toggled on, not in the lazy skip set) — a high fed by a
statically-all-off sibling switcher is skipped, and requesting its low
alone ran the low's upstream for nothing and then hit a misleading
"0 high model(s) with 1 low model(s)" pairing error; `execute` skips a
row whose high arrived empty instead of pairing it.

**v0.68.1 audit round:** the graph-wide checkbox-column walk (§6.4 v0.62.0,
`sharedColumnX`) is memoized per canvas frame per graph
(`graphColumnBounds`, WeakMap keyed by graph, stamped with
`LGraphCanvas.frame`, which steps once per `draw()` — same-frame by
construction, never stale across frames); draw passes parse `toggles`
ONCE (`isEnabledIn` over a parsed map; it was ~3 `JSON.parse` per row per
frame). The at-load width floor now goes through `node.setSize` (the
`Array.isArray(node.size)` guard was dead — see §7.2).

Display name renamed from "EPS Switcher" in v0.49.2 (owner ask 2026-08-03:
every sibling switcher carries a qualifier). Display-only — class id
frozen (§8), saved workflows untouched, old saved nodes keep their saved
titles (§6.8's identical caveat).

Roadmap: `research/roadmap-eps-switcher.md` (M1 = this section). NON-lora node;
lives in the sibling `eps_image/` module, category "EPSNodes". Class id
`EPSSwitcher` frozen once shipped (§8). Genuinely novel per research
(`research-eps-nodes.md`): every existing switch picks ONE input; nothing fuses
per-input toggle + toggle-all header + N-enabled→N-runs fan-out.

- **Inputs:** growing optional `image_1`, `image_2`, … (IMAGE) — a fresh empty
  socket appears when the last is connected; connected slots never renumber;
  trailing empties collapse to exactly one spare (the monorepo's proven
  pattern: backend `_FlexibleOptionalImageInputs` dict-subclass à la
  `cprb/nodes_save.py`'s `_FlexibleOptionalVideoInputs`; frontend
  `converge`/`onConnectionsChange` à la `cprb/web/cprb/nodes.js`, guarding
  `configure()`'s hardcoded `isConnected=true` restore). Do NOT use core
  `io.Autogrow` (unverified on the rig's 1.45.21).
- **Per-input toggle + header:** each `image_N` row carries an on/off toggle;
  a header "all on / all off" tri-state toggle like rgthree's Power Lora
  Loader (borrow the pattern, MIT — write fresh, no rgthree runtime dep).
  Toggle state is a serialized node property/widget (survives reload).
- **Renamable rows** (owner ask 2026-07-20): double-clicking an `image_N`
  row renames its DISPLAYED label only — set `input.label` (litegraph draws
  `label || name`); `input.name` stays the frozen `image_N` (it is the
  backend kwargs/serialization contract, and `toggles` keys stay names).
  Labels persist with the workflow (the serialized inputs array carries
  `label`; verify `configure()` restores it). The per-row toggle box measures
  the DISPLAYED label so a long label never collides with its hit-region —
  but every drawn box then uses the **LONGEST row's** required x, so the
  boxes form ONE ALIGNED COLUMN instead of a per-row stagger (owner ask
  2026-08-09: "keep the checkboxes aligned with each other … aligned with
  the checkbox furthest to the right, not randomly spaced based on the
  string length"; §6.11's Distributor already did this on its output side
  from the same ask on 2026-07-27). Aligning is safe rather than a
  compromise: the max is ≥ every row's own clearance requirement.
  **That column is shared by EVERY switcher in the same graph (v0.62.0,
  owner follow-up 2026-08-14: "for ALL of the EPS switchers … a straight
  horizontal column based on where the furthest checkbox is").** Per-node
  alignment alone still left a stack ragged, because each node picked its
  own longest label (rig-measured: four 270px-wide switchers at x =
  95/144/186/92). Each node takes the MAX requirement across the switchers
  in `node.graph` — same graph only, so subgraphs and other tabs stay
  independent — computed from labels + wiring alone (NO ctx, no draw pass),
  because litegraph only draws visible nodes and a publish-as-you-draw
  scheme would omit every switcher scrolled out of view. Purity is what
  lets all of them agree within one frame, with no stored state to go
  stale and no redraw nudge. Two clamps, in priority order: the column
  never passes the SMALLEST output-label ceiling among the switchers that
  actually draw boxes (a per-node ceiling would go ragged again the moment
  clamping binds — measured 200/207/214), and it never drops below a
  node's OWN clearance, since a box inside litegraph's input hit region
  starts a link-drag instead of toggling. A node whose labels are too long
  for its width therefore still overhangs its right edge (widen it) — an
  unclickable box would be the worse failure. A switcher with no wired
  rows neither raises the column nor constrains the ceiling. The
  `Toggle All` header box is a full-width WIDGET row, deliberately
  left-anchored and never string-dependent, so it is outside this column.
  Renaming to an empty string resets the label back to the socket name.
- **WAN high/low pairs — MODEL switcher only (v0.66.0, owner ask
  2026-08-14: "models like WAN that have more than one model (high and
  low version) … two diffusion models … just two [stages] … call them
  high and low … an option that gets turned on in properties and is for
  all models in that node").** The `High/low pairs` node property
  (boolean, right-click → Properties, default off) gives EVERY row a
  `model_N_low` partner socket directly under its `model_N` (the high),
  and reveals the `models_low` TAIL output — index-aligned with `models`
  BY CONSTRUCTION, so the pairing can never be maintained by hand. One
  checkbox per row governs the pair; a toggled-off row lazy-skips BOTH
  upstreams. Per-slot rules in `execute` (backend always declares both
  outputs; §8 tail-append): equal lengths pair 1:1, a single low
  broadcasts across a list-producing high, any other disagreement FAILS
  the queue naming the slot (a silent clamp is exactly the wrong
  high+low pairing WAN must never get), and a row with no low wired
  contributes per-element `ExecutionBlocker`s so only `models_low`'s
  consumers skip (Resolution's §6.5 precedent). Frontend: lows never
  match `inputRe` (no checkbox/rename/column entry of their own);
  socket inserts/moves fix litegraph's positional `target_slot` on every
  later input (removeInput has built-in fixup, insertion has none);
  reloads re-seat each low under its high; the `models_low` output is a
  true tail add/remove with the wired-refusal toast; property-off with a
  wired low reverts + toasts. CLIP/VAE stay single-output — the owner's
  spec is models only (WAN shares CLIP/VAE).
- **Masks — `pass_masks` (v0.103.0; owner ask 2026-10-31: "an option that is off by
  default to also pass along the mask with every image. the mask and
  image should always be passed together").** The WAN lows' row-partner
  mechanism, generalized: `nodes_switcher.py`'s `_RowPartner` spec is
  what `_make_switcher_ns` reads for both (the model switcher's spec
  reproduces v0.66.0 byte for byte), and `switcher.js`'s
  `SWITCHER_CLASSES[...].pair` drives one converge/re-seat/refusal path
  for both. Three things differ for masks. (1) The gate is a VISIBLE
  BOOLEAN `pass_masks` widget in `optional` (default False, not lazy, no
  `label_on`/`label_off` — they truncate in Nodes 2.0 on 1.52.7; appended
  after `toggles`, so an old save's `["{}"]` restores to off; declared
  `boolean` in `EPS_STATE_WIDGETS`) — a widget, not a Properties entry,
  because Properties are unreachable in Nodes 2.0. (2) On, every
  `image_N` row gets a lazy `mask_N` (MASK, accepted through
  `_FlexibleOptionalImageInputs`'s extra spec, grown by the frontend
  directly below its image, spare included) and the tail `masks` output
  (`RETURN_TYPES ("IMAGE", "MASK")`, §8 tail append) carries one mask per
  enabled image in slot order — index-aligned with `images` BY
  CONSTRUCTION: equal lengths pair, a single mask broadcasts across a
  list-producing image, any other disagreement fails the queue naming the
  row and socket; an unwired (or empty) mask on an enabled row contributes
  `image.new_zeros(image.shape[:3])` (BHW from BHWC — ComfyUI's own "no
  mask", what LoadImage emits without an alpha; no torch import), so there
  is never a gap, and a wired mask is never resized or altered.
  `check_lazy_status` requests `mask_N` only when `pass_masks` is on AND
  `image_N` is wanted, so a toggled-off row runs neither upstream. A
  `mask_N` wired with no `image_N` contributes nothing and is logged once
  per execution (a mask never travels alone). (3) Off, `images` is exactly
  what it always was, `masks` is a single `ExecutionBlocker`, a wired
  `mask_N` is ignored, and NO zero mask is allocated (a long video batch
  would waste gigabytes on masks nobody consumes). All-off/none-wired
  blocks both outputs. Frontend: the widget's `callback` is CHAINED (a
  click, and a Universal State Apply's `widget.callback?.(v, canvas,
  node)`, both land there) and runs the same reconverge as the property
  hook; a wired mask socket or a wired `masks` output refuses the flip
  (widget reverts + toast, re-asserted next tick for the Vue renderer) —
  and the refusal now runs BEFORE any socket is removed, for both classes.
  Because litegraph's `configure()` fires `onPropertyChanged` for a
  restored property but no callback for a restored `widgets_values`
  entry, the widget-gated partner is re-seated SYNCHRONOUSLY in the
  configure wrap's `finally`: paste-with-links connects by slot INDEX right
  after `configure()` returns, and the def-first slot merge would
  otherwise park `mask_1` behind `toggles`/`pass_masks` where the wire
  lands on the wrong socket. A `masks` wire must go THROUGH §6.10's Run
  Multiplier (its `mask` input), never around it (its `image` output is
  longer than this node's list). Pinned by
  `tests/test_switcher.py::TestPassMasks`, `tests/test_switcher_js.py`'s
  mask probe, and §6.10's mask tests in both layers.
- **Output:** single `IMAGE` declared `OUTPUT_IS_LIST` — emits the ENABLED
  images in slot order; downstream runs once per enabled image (N enabled →
  N runs) via core list execution. A list-producing upstream (e.g. EPS
  Image Grid, itself `OUTPUT_IS_LIST`) merges element-wise into that count
  instead of counting as one image — the node also declares
  `INPUT_IS_LIST = True` so core merges correctly instead of silently
  re-running EPSSwitcher once per upstream element with every OTHER input
  broadcast-repeated (the shipped bug this fixed 2026-07-22: a disabled
  Image Grid input still forced the downstream branch to run once per grid
  element, duplicating the one enabled image). Disabled inputs are omitted
  from the list AND their upstreams never execute: every `image_N` is
  `lazy`, and `check_lazy_status` only requests enabled, connected slots,
  so a toggled-off branch is skipped before it runs, not filtered out
  after (supersedes the M1 "their upstreams still execute" limitation and
  closes the M3 lazy-skip backlog item). KNOWN CORE SEMANTIC (execution.py
  `_async_map_node_over_list`, list-input blocker scan): if any ENABLED
  input's resolved list contains an `ExecutionBlocker` element — e.g. an
  enabled EPS Image Grid that is EMPTY with nothing wired into it — core
  blocks the ENTIRE switcher before it runs, silently skipping the whole
  branch (queue still succeeds). Toggle an empty grid off (its branch then
  never even executes) or collect into it first.
- **A slot fed by a provably-empty SIBLING switcher is never requested**
  (2026-07-26 owner report: "if one of them has all of the inputs unchecked
  the entire workflow won't run. Even if it's earlier in the workflow than
  the second one" — reproduced exactly). Because of the core semantic
  above, an all-off switcher's blocker vetoed a DOWNSTREAM switcher that had
  its own perfectly good enabled image. The fix lives on the CONSUMER and
  works through laziness: `check_lazy_status` reads the graph (hidden
  `PROMPT`/`UNIQUE_ID` inputs) and, for any `image_N` whose upstream is an
  `EPSSwitcher` that provably emits nothing — every wired `image_N` of it
  `false` in its own literal `toggles`, or nothing wired at all — does NOT
  request that slot. The upstream then never runs, so no blocker is ever
  created and this node's other enabled inputs are untouched. Unknowable
  cases (a `toggles` arriving as a LINK, a non-switcher upstream, an
  uninspectable graph) request as before. **Limitation:** only a DIRECT
  upstream switcher is detected — a blocker arriving through an intermediate
  node still blocks, as does an ordinary consumer like `ImageBatch` that
  genuinely needs every input.
- **NEVER make an output depend on the graph** (learned the hard way,
  2026-07-26): the first attempt at the above had the all-off switcher emit
  a bare `[]` when it could see that all its consumers tolerate one.
  Unsound — a node's cache key is built from its INPUTS only, and
  `IsChangedCache` even calls `get_input_data` with `dynprompt=None` ("We
  only want constants in IS_CHANGED"), so a graph-derived decision can never
  participate in it. Proven live: the cached `[]` from a graph where it was
  safe got replayed into one where it wasn't, and `SaveImage` died with an
  `IndexError` in `slice_dict`. Graph inspection may only influence which
  inputs a node REQUESTS (laziness), never what it RETURNS.
- **All-off / none-connected is a VALID state** (owner decision 2026-07-20,
  supersedes the v0.14.0 queue-time error — "there will be times when a user
  might want to turn them all off"): queueing with every input toggled off,
  or nothing wired at all, must SUCCEED, with the downstream image branch
  simply not running that queue. No error, no silent crash. Mechanism: when
  zero images are enabled, return `[ExecutionBlocker(None)]` (lazy
  `from comfy_execution.graph import ExecutionBlocker`) as the list — a bare
  empty list only propagates safely while every downstream list input comes
  from this node (a node mixing our list with a non-empty co-input hits
  repeat-last on an empty list → IndexError), while an ExecutionBlocker makes
  core skip dependent nodes silently (rgthree / Impact precedent). VERIFIED
  LIVE 2026-07-20 (shipped v0.16.0): all-off and none-connected queues
  succeed (`status_str: success`, no `execution_error`) with zero downstream
  executions — including when the blocked list feeds a node that mixes it
  with a non-empty co-input (ImageBlend test). The bare-empty-list
  alternative was traced in core execution.py and REJECTED: sole-input
  empty list calls the downstream function with zero kwargs
  (`max_len_input == 0`), and mixed with a non-empty co-input it
  IndexErrors in `slice_dict`'s `v[-1]`. `ExecutionBlocker(None)`'s null
  message is what keeps the skip silent (`execution_block_cb` only errors
  on a non-None message).
  **Consumers that can run without it treat an all-off switcher as UNWIRED
  (v0.108.0, owner report 2026-11-05: "if all of the toggles are off it
  should look like nothing is connected; currently downstream nodes still
  expect an image and fail").** The blocker above skips ANY consumer, so an
  all-off image switcher wired into the Run Multiplier's optional `image`
  skipped the whole multiplier, text sweep included -- where an unwired
  image would have run it text-only ("nothing runs" from the owner's
  chair). The output must stay a blocker (a graph-dependent output is
  unsound under core's input-only cache key -- the rejected `[]`
  experiment above); the fix is the consumer-side lazy skip this section
  already uses switcher-to-switcher, generalized by input NAME:
  `nodes_switcher.inputs_fed_by_an_all_off_switcher(prompt, unique_id,
  names)` + `wired_input_names(...)`. The Run Multiplier's six
  switcher-feedable inputs (`model`, `model_low`, `clip`, `vae`, `image`,
  `mask`), EPS Resolution's `image`/`image_2..8` and EPS Image Grid's
  `image` are `lazy` now, each with a `check_lazy_status` that requests
  every wired one EXCEPT a slot whose upstream is statically all-off -- so
  that switcher never runs and the consumer runs exactly as with the socket
  empty (text-only sweep; the size-calculator path; the grid's nothing-wired
  path). `_switcher_is_statically_all_off` also recognizes
  `EPSCheckpointSwitcher` with an empty literal `selection` (§6.12), so an
  empty checkpoint pick skips the multiplier's model/clip/vae the same way.
  The decision reads only the upstream's own prompt entry, which is part of
  the consumer's cache signature -- a toggle flip re-runs it. Core consumers
  (and EPS Bypass / Distributor, deliberate pass-throughs where "nothing"
  would travel on as `None` into arbitrary required inputs) keep the silent
  skip. Rig, both ComfyUI v0.36.0 and current master: all-off -> Multiplier
  ran the text axis; all-off -> Resolution emitted the typed size; all-off
  -> PreviewImage still skipped silently. The frontend mirrors it: the
  run-count estimator counts an all-off switcher feeding those inputs as an
  absent axis (not a zero-collapse) and never paints the §6.10 dead-output
  error for an all-off-fed member (that output's consumers count as
  known-zero: per-run blockers skip them), and the switcher's output wires
  draw dimmed while every row is off so it also LOOKS unplugged: every link
  on its outputs (the `masks` / `models_low` tails included) in §6.6's dim
  grey `rgba(128,128,128,0.25)` through the shared `owned_link_colour.js`
  hook, owner tag `EPSSwitcher:all-off`; nothing is unplugged, each link's
  exact prior colour returns the moment one row is switched back on;
  re-derived on a row click, toggle-all, the `toggles` widget callback, every
  connection change, `onConfigure` and removal; never while `toggles`
  arrives over a wire (not statically knowable). The Checkpoint Switcher
  dims the same way for an empty selection (owner tag
  `EPSCheckpointSwitcher:empty-selection`, §6.12). Known gaps, erring
  toward NOT dimming: a row wired to a dead-end reroute still counts as
  wired on the canvas, and a switcher fed only by another all-off switcher
  is not dimmed (it needs cross-node triggers).
  **Core consumers with an OPTIONAL input: the wire is UNPLUGGED (v0.110.0,
  owner report 2026-11-06: an all-off image switcher into Text Encode Qwen
  Image's optional `image` -- "the connector goes gray but the workflow
  still doesn't run; bypass the switcher and it runs").** A core node
  cannot lazy-skip, and a blocker on its optional input skips it (and
  everything after it); the only thing that makes it run "as if nothing
  were connected" is the link not being in the prompt -- EPS Bypass's
  mechanism (§6.18), reused by import (`number_controller.js`'s
  `reconnectRememberedTargets` / `normalizeRememberedLinks`, `bypass.js`'s
  `inputVerdict` / `sameTarget`). When at least one row is wired and every
  wired row is toggled off (`toggles` not itself wired), `switcher.js`'s
  `syncAllOff` unplugs, on every output (the `masks` / `models_low` tails
  included), each link whose target input is optional by `inputVerdict`
  (definition `optional`, hollow-circle shape, or widget-backed) on any
  node OTHER than the classes that handle an all-off upstream themselves --
  `EPSCrossSweep`, `EPSResolution`, `EPSImageGrid`, `EPSCheckpointSwitcher`,
  every switcher -- and the pass-throughs `EPSBypass` / `EPSDistributor`
  (which would forward "nothing" as `None` into arbitrary required inputs).
  Required inputs, unclassifiable inputs, legacy Reroute nodes and the
  exempt classes keep their wire (dimmed) and the blocker; there is no
  refusal -- a switcher may always go all-off. The unplugged targets are
  remembered in `node.properties["EPSSwitcher.unplugged"]` (a JSON string:
  `{"owner": <id>, "outputs": {"<output name>": [{"node", "input"}, ...]}}`
  -- properties, not a widget, so no §8 positional hazard and outside the
  §6.16 registry; keyed by output NAME because a tail output can go and
  come back; deleted when empty; a pasted copy's new id makes inherited
  memory stale and it is cleared; and a node `configure`d as a COPY drops
  its memory outright, see "A copy owns no memory" below). The moment the node is no longer all-off
  (a row on, Toggle All, a state Apply, a row re-wired) the memory is
  replayed through `reconnectRememberedTargets` -- per item fail-soft: a
  vanished node, a renamed input, a socket now taken is skipped -- and
  cleared. The pass is LEVEL-triggered (`reconcileUnplug` re-derives from
  `toggles` + wiring + memory): it runs on toggle changes, on an input-side
  wiring change, and on a deferred settled pass after EVERY `configure`
  (load, undo, redo, tab switch, paste) -- the load-time tidy is deliberate:
  a workflow saved before this version with optional targets still wired must
  run, and is marked modified on load; the pass waits out a half-restored
  `toggles` and `app.configuringGraph`. A link landing on an OUTPUT while already all-off
  stays, dimmed, until the next reconcile (a toggle, an input-side wiring
  change, or the settled pass after a load / undo / redo / tab switch / paste),
  which unplugs and remembers it like any other target; it comes back when a
  row is toggled on. Nothing wired at all: no unplug,
  no replug, memory kept. The whole pass runs under a
  `node.__epsSwitcherRewiring` re-entrancy flag (its own disconnect/connect
  calls fire `onConnectionsChange`). A `masks` / `models_low` tail removed
  while its wires are unplugged cannot replug them (dropped silently).
- **Backend:** a real (non-virtual) node; `INPUT_TYPES` uses the flexible
  optional dict, which also carries the `toggles` STRING bridge (in `optional`,
  NOT `required` — a required input absent from a hand-built `/prompt` is
  rejected before the node runs, breaking the no-frontend API path;
  `execute`'s default covers omission). `INPUT_IS_LIST = True`: every input
  — `toggles` included — arrives wrapped in a list; `execute` unwraps
  `toggles` and, for each present-and-enabled `image_N` in ascending N,
  extends the output with that slot's list elements (one level of
  flattening, so a list-producing upstream merges element-wise) — a slot is
  enabled unless `toggles` records it as the literal boolean `false`
  (matching the frontend's `!== false`). Every `image_N`, including
  dynamically-grown ones, also carries `lazy: True`; `check_lazy_status`
  returns only enabled, connected slot names, so a toggled-off branch's
  upstream is never requested and never runs. `toggles` itself stays
  non-lazy — `check_lazy_status` needs it immediately to decide.
  `RETURN_TYPES=("IMAGE",)`, `OUTPUT_IS_LIST=(True,)`. No ComfyUI imports at
  module scope (torch only if needed, lazy). `set_context` optional (not
  needed for M1).
- **Docs caveat:** a scalar seed downstream repeats identically across the N
  fanned runs — surface this in the node description (per-image variation
  needs an explicit seed list).

## §6.4b `EPSModelSwitcher` / `EPSClipSwitcher` / `EPSVaeSwitcher` (v0.44.0) / `EPSAudioSwitcher` (v1.8.0) / `EPSLatentSwitcher` (v0.109.0)

Five sibling classes of §6.4's `EPSSwitcher` (three since v0.44.0, `EPSAudioSwitcher` added in v1.8.0, `EPSLatentSwitcher` in v0.109.0), built by the SAME factory
(`nodes_switcher.py`'s `_make_switcher_ns`) and attached by the SAME frontend
(`switcher.js`'s `SWITCHER_CLASSES` registry): every §6.4 contract — growing
`<prefix>_N` optional inputs resolved BY NAME through the flexible-dict
`INPUT_TYPES` proxy, the hidden `toggles` JSON bridge (`{"<prefix>_N":
false}`, absent = enabled, only literal `false` disables), per-slot `lazy`
inputs whose toggled-off upstream branch never executes,
`INPUT_IS_LIST`/`OUTPUT_IS_LIST` one-level flatten, and the all-off/none-
connected `[ExecutionBlocker(None)]` success path — applies verbatim, with
only the prefix and IO type substituted:

| class | display | inputs | type | output |
| --- | --- | --- | --- | --- |
| `EPSModelSwitcher` | EPS Model Switcher | `model_N` | MODEL | `models` (+ `models_low` TAIL output via the `High/low pairs` property, v0.66.0 — §6.4's bullet) |
| `EPSClipSwitcher` | EPS CLIP Switcher | `clip_N` | CLIP | `clips` |
| `EPSVaeSwitcher` | EPS VAE Switcher | `vae_N` | VAE | `vaes` |
| `EPSAudioSwitcher` | EPS Audio Switcher | `audio_N` | AUDIO | `audios` (v1.8.0, owner ask 2026-10-25; registered in `switcher.js` `SWITCHER_CLASSES` with the header noun "audio clips", and in `cross_sweep.js` `SWITCHER_PREFIXES` so the run-count estimator counts its enabled rows) |
| `EPSLatentSwitcher` | EPS Latent Switcher | `latent_N` | LATENT | `latents` (v0.109.0, owner ask 2026-11-06 — a LATENT is the `{"samples": tensor, ...}` dict; selected and returned by reference like a MODEL, never read or copied; no row partner) |

- **`EPSSwitcher` itself is untouched** — same class id, `image_N` names,
  behavior byte-identical (its pre-refactor class attributes and
  `INPUT_TYPES()` output were diffed against the factory's, not just
  test-equivalent; `tests/test_switcher.py` passes unmodified). §8's freeze
  holds: the factory is an internal reorganization, not a contract change.
- **The empty-sibling consumer skip (§6.4) is cross-type.** The
  statically-all-off recognition now keys off a class-id → slot-pattern
  registry (`_SWITCHER_SLOT_PATTERNS`) covering all six classes, each
  scanned with the UPSTREAM's own prefix — so e.g. a `vae_N` slot fed by an
  all-off `EPSModelSwitcher` is still skipped, pinned by a cross-class test.
- **Pass-through safety**: these nodes only select and return; they never
  mutate. That matters because ComfyUI caches node outputs BY REFERENCE
  (verified against execution/caching source, 2026-08-01) — a MODEL/CLIP/VAE
  handed downstream is the upstream loader's own cached object. Anything
  that needs to modify one must follow that type's own clone convention
  (MODEL/CLIP `.clone()`; VAE has none) — never this node's concern.
- **The zip trap still applies ACROSS switchers** (§6.9's founding bug): two
  switchers wired into one sampler pair index-by-index (3 models × 2 VAEs =
  3 runs, not 6). One switcher = one axis; crossing axes needs §6.10 (§6.9
  is a tombstone).
  README documents this loudly for users.
- Live-verified on the rig (2026-08-01): typed socket growth per class,
  litegraph refusing MODEL→IMAGE while accepting MODEL→KSampler,
  save/reload keeping wired sockets + one spare + prefixed toggles, and —
  with a REAL `CheckpointLoaderSimple` wired upstream of a toggled-off
  `model_1` pointing at a deliberately-invalid placeholder file — a
  successful queue, proving the lazy skip (the loader would have raised).

## §6.5 `EPSResolution` (display: "EPS Resolution") — M1 core

**M6 — typed ratio, `3:4`/`4:3`, rotate, button rows (2026-10-05, owner
asks).** *"I should be able to type in a ratio not just use presets. 3:4 and
4:3 should be added as presets. Next to the copy from image button there
should be a 'rotate' button that swaps the width and height values. Save and
Delete should be next to each other not stacked."*

- **Presets.** `RATIO_OPTIONS` is now `none, 1:1, 5:4, 4:5, 4:3, 3:4, 16:9,
  9:16`. The values are plain strings stored BY VALUE, so the two new
  entries and the new order (16:9 before 9:16) disturb no saved workflow.
- **Typed ratio — the dropdown stays.** The `ratio` widget is still a COMBO
  (presets one click away) and gains a last entry, `custom…`. Picking it
  opens a box (`app.extensionManager.dialog.prompt` when the frontend has it,
  else `canvas.prompt` — at the click when the renderer gave us the event,
  centred otherwise — else `window.prompt`, else a self-owned DOM dialog; one
  helper, `promptText`, also serves the preset-name box) prefilled with the
  current value. `custom…` is a COMMAND, never a value: both renderers write
  the picked value onto the widget BEFORE calling its callback, so the
  callback's first act is to put the widget back (`node._epsRatioCommitted`,
  the last real ratio). Accepted: `W:H` with positive numbers, decimals
  allowed (`21:9`, `2.39:1`, `1.85:1`), `:` `x` `X` `×` or `/` between them,
  spaces around, `none`; stored canonically (`21x9` → `21:9`, `2.390 : 1.0` →
  `2.39:1`). Each number is 1–6 integer digits and optionally 1–6 decimals
  (keeps a typo from becoming a billion-pixel request and `String(number)`
  free of exponent forms in both languages). Invalid input toasts and keeps
  the previous ratio; Cancel keeps it too. The widget's `options.values` is a
  FUNCTION — presets, then the current value when it is a custom ratio, then
  `custom…` — assigned IN PLACE (Nodes 2.0 keeps a reference to the original
  options object), reading `widget.value` at call time so Nodes 2.0's select
  re-reads it when the value changes: a typed ratio is never flagged by the
  select's "not in my list" ring, and a hand-edited `banana` still is.
- **Backend.** `parse_ratio` accepts decimals (floats; whole numbers still
  come back as ints, so every old ratio does the identical integer
  arithmetic) and the separators above; `conform_to_ratio` is unchanged
  arithmetic. `EPSResolution.VALIDATE_INPUTS(cls, ratio)` is the ratio's
  whole validation (`ratio_problem`): naming `ratio` turns core's own "value
  not in list" check OFF for it (`execution.py` `validate_inputs`: the combo
  check runs only `if x not in validate_function_inputs and not
  validate_has_kwargs`) — and a typed ratio is by design not in the list, so
  core's check could not be kept. `none` or anything `parse_ratio` reads
  passes; everything else is refused with a message naming the value and the
  presets. A LINKED ratio arrives as `None` (no value yet) and passes;
  `resolve()` stays fail-soft (an unreadable ratio is "no lock", never a
  failed run). Only `ratio` is named and there is no `**kwargs`, so core's
  min/max checks on the other inputs are untouched. The node does not use
  `INPUT_IS_LIST` (values arrive as scalars; a one-element list is tolerated
  anyway).
- **Universal State.** `ratio` is declared `{"kind": "string", "pattern":
  RATIO_STATE_PATTERN, "max_len": 32}` — see §6.16 for why not `choice` — so a
  state with a typed ratio captures AND applies; garbage is refused by
  name on save and dropped per-widget on Apply. Presets/ratio are not part
  of the stored size presets (the five fields only, M3), so nothing there
  round-trips a ratio.
- **`rotate`.** A button in the SAME row as `copy from image` (copy left,
  rotate right). It swaps `width` and `height`; a locked ratio flips with
  them (`16:9`↔`9:16`, `2.39:1`→`1:2.39`; `1:1` and `none` unchanged). It is
  a manual edit — it goes through `writeSize`, the path `copy from image`
  and the pad use, so the active size preset un-selects itself and the pad
  repaints. The ratio is flipped FIRST with a bare assignment (the ratio
  widget's own callback would re-derive height from width before the swapped
  pair is written); the swap runs under `withMultipleOfSnapSuppressed` (both
  values were already snapped, a re-snap could only change a number the user
  did not ask to change); under a lock the swapped pair is CONFORMED to the
  flipped lock with width anchored, like every write, because that is what
  the backend computes at run time (`1000 x 418` at `2.39:1` rotates to
  `418 x 999` at `1:2.39`, not an exact `418 x 1000`; with evenly dividing
  numbers such as 1024 x 576 it is an exact swap). Width == height with
  nothing to flip toasts instead of doing nothing silently.
- **The lock no longer walks away from what was typed (found on the way).**
  The lock's width/height wraps re-derived the OTHER axis whenever either
  field's callback fired, and a derived write is itself a write that fires a
  callback — one typed edit bounced between the fields and settled where both
  directions agreed. v1.5.0, `16:9`, type width `1000` → `1001 x 563`; a
  typed `2.39:1` at 1024 wide → `1023 x 428`. `withRatioDerivedWrite` marks
  writes that are consequences (the derived axis, a ratio pick's height, the
  pre-conformed pair `writeSize`/a preset apply write) so the wraps do not
  re-derive from them; a real edit still anchors on the field touched.
  Removing that accidental drift exposed a quiet 1 px mismatch it had been
  masking: JavaScript's `Math.round` takes an exact `.5` UP while Python's
  `round()` takes the EVEN neighbour (`1000 x 9/16 = 562.5` → 563 vs 562, and
  `800 / 64 = 12.5` → 832 vs 768). The panel first followed Python (half to
  even, 2026-10-05); since 2026-11-13 BOTH sides round half UP
  (`round_half_up` / `roundHalfUp` in `conform_to_ratio`/`conformToRatio` and
  `_round_to_multiple`/`roundToMultipleOf`), the rule an artist expects — the
  shared case table (`tests/ratio_cases.py`) pins both readers to each other,
  ties included.
- **Button rows.** `Save | Delete` and `copy from image | rotate` are each ONE
  DOM widget of equal-width HTML buttons, built by the shared
  `addButtonRow` (`web/eps_image/button_row.js`) — four stacked litegraph
  buttons became two rows. The helper owns what a native button widget got for
  free: BOTH serialize flags (`options.serialize` gates the API prompt,
  `widget.serialize` the workflow file — a past regression shipped phantom
  `"Save"`/`"Delete"` inputs with only one), `hideInPanel`, a fixed height in
  both renderers (classic: `computeSize` + `computedHeight` +
  `getMin/MaxHeight` + the element's CSS height; Nodes 2.0: an explicit CSS
  height, `flex: 0 0 auto`, and `computeLayoutSize` SHADOWED to `undefined`
  so the grid row is `min-content`, not an expanding `auto`), `click` (not
  `pointerdown`, which Nodes 2.0's `WidgetDOM` stops) carrying the real
  `MouseEvent` (Save hands it to `canvas.prompt`), one undo step per click
  (an HTML button's `mouseup` fires BEFORE its `click`, so the helper asks the
  active workflow's ChangeTracker to capture after the handler), and a hide
  that writes `widget.hidden`, `options.hidden` (in place) AND the element's
  `display` (Nodes 2.0 1.52.7 observes neither flag after the first render).
  `Delete`'s disabled state is still `updateDeleteEnabled`'s, now on the
  `<button>`; the `Presets` property hides/shows the whole Save | Delete row.
  Names: `eps_resolution_copy_row`, `eps_resolution_preset_row` (unique on the
  node; Nodes 2.0 1.53+ renames duplicates).
- **Saved bytes unchanged.** The copy | rotate row keeps `copy from image`'s
  non-tail position above the size fields and the chained `onSerialize`
  hole-compaction (see the `copy from image` bullet below). Four
  `serialize:false` widgets became two, which changes how many holes the RAW
  `widgets_values` has but not one byte that survives compaction:
  `tests/test_resolution_rows_js.py` runs the real `attach()` against a
  litegraph serialize/configure model and compares against v1.5.0's widget
  layout both ways (older workflows load here, workflows saved here load on
  the older build), for a fresh node and for workflows saved before `ratio` /
  `presets` existed.

**`scale_multiplier` (v0.101.0, owner spec 2026-10-29).** A FLOAT widget,
default `0.0` (= off), `-2.0..4.0` (the negative half since v1.14.0, below),
`step 0.1`, `round 0.01` (core's own
`KSampler.cfg` pairing: the frontend derives a one-decimal display
precision from `step`, so arrows step 0.1 → 0.2 → 0.3 and never show
`0.30000000000000004` — `useFloatWidget.ts`'s `onFloatValueChange`
re-rounds every commit — while the finer `round` lets a user who raised
`Comfy.FloatRoundingPrecision` keep `1.25`). Appended LAST in `INPUT_TYPES`
after `ratio` (§8 tail law). **Tail-shift check:** every widget
`resolution.js` adds itself (the preset combo, the `Save | Delete` and
`copy from image | rotate` row widgets, the pad) is `serialize:false` on
BOTH flags and so never occupies a `widgets_values` slot — the §6.2
`pinned_state` hazard (a backend tail shifting a frontend-appended
SERIALIZED widget) does not apply; no migration.
`tests/test_resolution_rows_js.py` proves it with the real `attach()`: the
saved array is v1.5.0's seven bytes plus this one trailing value, an older
save loads with the multiplier at 0, and a save from here loads on the
older build with the eighth value simply unread. An old save is one entry short and the widget stays `0.0`,
which is also `resolve()`'s default for a `/prompt` that omits the field.
Declared in `EPS_STATE_WIDGETS` as `{"kind": "float", "min": -2.0, "max":
4.0}`.

**Negative values divide (v1.14.0, owner ask 2026-11-02: "should be able to
go down to -2.0 not just up to 2.0").** `-N` means the factor `1/N` (`-2`
halves, the mirror of `2` doubling); `0` stays off. The conversion happens
once, at the edge: `coerce_scale_multiplier` (backend) and
`parseScaleMultiplier` (resolution.js) return the FACTOR, so everything
below them — the scaling, the greying rule, the 16384 guard — works in
factors unchanged, and "multiplier > 0" in the rules below means "the
factor". The readout formats the RAW value (`formatScaleMultiplier(-2)` →
`÷2`, never `0.5x`). The Run Multiplier's estimator (`cross_sweep.js`
`resolutionScaleModeActive`) treats any finite non-zero value as on. A value
between `-1` and `0` is legal and divides by less than one (`-0.5` → ×2);
nothing clamps it. An older state's `0..4` value still applies.

Two meanings, by whether an image is wired:

- **Image wired to `image` or any `image_N`, multiplier > 0** — each wired
  image comes out at ITS OWN size × multiplier, each side
  `round_half_up`, floored at 1 px (the product is rounded to six decimals
  first so a binary-noise tie like `0.3 × 1005 = 301.49999999999994` still
  reads as the `301.5 → 302` the user typed), a plain stretch resize with
  the node's `interpolation` (aspect is preserved by construction).
  `width`/`height`/`multiple_of`/`ratio`/`resize_method`/`presets` are
  IGNORED — ticked presets do NOT fan out (one run; `resolve()` drops the
  names before the store is consulted, so a preset missing elsewhere
  cannot fail a run that ignores presets), and the §6.10 estimator
  (`cross_sweep.js` `resolutionScaleModeActive`) counts 1 for exactly this
  condition. Single mode: `resized_image` = the scaled image,
  `width`/`height` = the scaled size, `original_*` = the image's size,
  `image` passthrough as today. Multi mode: each `resized_N` scales from
  its own size (different-sized inputs STAY different sizes — the owner's
  explicit choice), `width`/`height` = the FIRST wired image's scaled size,
  passthrough + originals block as today. Any scaled side past
  `WIDTH_MAX`/`HEIGHT_MAX` (16384) fails the run with a `ValueError` naming
  the source size, the multiplier and the result — never a silent clamp.
- **No image wired, any multiplier** — a BEHAVIOUR CHANGE:
  `original_width`/`original_height` now report the node's OWN size as set
  — after the ratio lock, NOT `multiple_of`-rounded, a `0` axis staying
  `0` (they were a literal `0` before v0.101.0); with presets ticked, each
  preset's own width/height are that run's originals. Multiplier 0:
  `width`/`height` exactly as before (typed size, `multiple_of`-rounded).
  Multiplier > 0: `round_half_up(original × multiplier)` THEN
  `multiple_of` — `1000 × 1000` at `1.5` with `multiple_of` 64 is `1472 ×
  1472`, originals `1000 × 1000`. Presets still fan out here, each run
  scaling its own preset's size. The same 16384 guard applies (a pure
  size source emitting 40000 silently is the same hazard). All fields
  stay editable.

**Frontend greying (`resolution.js`, section "v0.101.0: scale
multiplier").** `scaleMultiplierDisabledState(multiplier, imageWired)` is
the pure, exported decision: `scaleActive` = multiplier > 0 AND an image
wired (`anyImageInputWired` over `image`/`image_2..8`, the backend's own
condition); `sizeControls` (= `scaleActive`) disables `width`, `height`,
`multiple_of`, `ratio`, `resize_method`, the preset combo + Save + Delete,
and the pad; `copyFromImage` is disabled when NO image is wired at all
(whatever the multiplier — it used to be clickable with a toast) OR when
`scaleActive`; the wired-but-not-loaded and mixed-sizes toasts are
unchanged. On this line the decision also names M6's two controls:
`rotate` is disabled exactly when `scaleActive` (it stays live with
nothing wired — the typed size still drives then) and `rotateSize` refuses
even a programmatic call; `customRatio` names the `custom…` FLOW — the
ratio combo is already in `sizeControls`, and `openCustomRatioBox` puts
the widget back and opens no box in scale mode. Both are HTML `<button>`s
in `addButtonRow` rows, so `.disabled` greys them natively in both
renderers. `interpolation` and the multiplier stay live. ONLY
`widget.disabled` flips — never a value, never a callback — so greying can
never un-select a preset, re-conform a ratio or re-snap a multiple, and
setting the multiplier back to 0 restores everything. Re-applied on the
multiplier's own callback, every connect/disconnect (synchronously, plus
the deferred image-input converge), `onConfigure` (load, paste, the tab
switch that rebuilds every node), a Universal/State Controller apply
(`subscribeWidgetsChangedExternally`) and once at attach. Save/Delete's
in-flight gate is respected and their own selection gate is composed with
the scale gate in the one place each is derived. **Renderers (verified
against the rig's 1.52.7 sourcemaps):** classic canvas —
`LGraphNode.updateComputedDisabled()` folds `widget.disabled` into
`computedDisabled` on every draw, `getWidgetOnPos()` skips such widgets
(unclickable), arrows/outline are skipped and the value text is blanked
(core's own linked-input look); Vue nodes — the `disabled` setter writes
the reactive `widgetValueStore` entry, `useProcessedWidgets` folds it into
`options.disabled`, which `ScrubableNumberInput`/`WidgetSelectDefault`/
`Button` honour. The pad is a DOM widget that `WidgetDOM.vue` never greys,
so it carries its own `eps-res-grid-inert` class (opacity + `pointer-events:
none`) plus a pointerdown guard — identical in both renderers.

**Readout.** Line 1 in scale mode says what will come out: `out 3840 x
2160 (2x)` + the output's aspect/MP with an image; `out mixed sizes (2x
each)` when the §6.5 incoming-size walk finds several differing sources
(never a guess); `out ? (2x of input)` while the wired image is still
decoding; `2048 x 2048 (2x of 1024 x 1024)` with no image (`multiple_of`
applied like the backend). The megapixels are dropped rather than drawn
over a long tag. The `in` line is unchanged. `getScaleReadoutLine` is pure
and tested; `roundHalfUp`/`scaleSide` mirror the backend's helpers by
hand with one shared case table (`tests/test_resolution.py` ↔
`tests/test_resolution_scale_multiplier_js.py`).

**Ratio lock write rules (v1.50.0 = main v0.110.29, review findings
2026-12-19).** Derived writes already ran under `withRatioDerivedWrite` here
(2026-10-05). Added: `sizeAfterLockedEdit` gives both boxes after an edit --
a width edit keeps the width; a height edit derives the width, then the
height again from that width, because `_resolve_one` is stateless and anchors
on the width whenever both are set. `resnapSize` (a `multiple_of` change)
snaps the width first and derives the height from the snapped width.
Invariant, tested against `_resolve_one`: the boxes show a size the backend
returns unchanged.

**M4 — ratio lock (v0.87.0, owner ask 2026-08-28).** A VISIBLE `ratio`
combo — `none` (default), `1:1`, `5:4`, `4:5`, `9:16`, `16:9` (M6 above adds
`4:3`, `3:4` and a typed `custom…`) — appended
LAST in `INPUT_TYPES` (after the hidden `presets`; §8's tail law, so every
saved workflow's positional `widgets_values` is undisturbed). ONE uniform
rule: whenever width or height changes for ANY reason, a locked ratio
derives the other. A typed edit anchors on the field just touched; the
grid drag, `copy from image`, a selected preset and picking the ratio
itself all anchor on WIDTH. `multiple_of` snaps only the DERIVED
dimension, after the ratio math — up to `multiple_of/2` px of drift, named
in the tooltip rather than hidden. Presets and `copy from image` are
CONFORMED to an active lock rather than applied as-is, and the panel says
so naming both the requested and applied size. Orthogonal to presets by
construction (reuses v0.67.1's `state.applying` guard): locking never
clears a preset, picking a preset never clears the lock.
`nodes_resolution.py`'s `parse_ratio`/`conform_to_ratio` are the contract
for API callers who never load the panel (`"none"` default keeps every old
payload byte-identical); `resolution.js` mirrors the rule as a separate
implementation, and the two agree bit for bit: both round `.5` ties
half-UP (`round_half_up` / `Math.round`). Until 2026-11-13 the Python
side used banker's `round()`, a divergence once documented as "≤1 px" —
but the `multiple_of` snap amplified it (1000 wide at 16:9 previewed 563
and produced 562; 800 at a multiple of 64 previewed 832 and produced 768),
so a differential test now runs the same cases through both
(`tests/test_resolution_parity_js.py`).

**Pass-through incoming-size walk (v0.87.0, owner report 2026-08-28: "if
an image is plugged into a switcher, and then into a resolution node, the
app can't tell what the resolution is").** NOT the v0.67.1 fix, which was
§6.10's run-COUNTING through switchers/Resolution — a different mechanism
that sounds identical. `readIncomingImageSize` was deliberately ONE HOP
("a wrong number here would be worse than no number"), so a Switcher
between the loader and this node hid the size. It now walks a bounded
(8-hop, cycle-guarded) path through KNOWN pass-through classes only —
`EPSSwitcher` (its ENABLED, wired `image_N` slots), `EPSDistributor`, core
`Reroute` and `Reroute (rgthree)` — and treats every other class as a
wall. `summarizeIncomingSizes` is the pure decision: zero sources →
`none` (unchanged); all agreeing → `single` (unchanged readout);
disagreeing → `mixed`, reported honestly (`in mixed: 1024x1024,
832x1216`), with `copy from image` REFUSING rather than picking one. The
original caution is upheld, not discarded.


**v0.68.1 audit round (backend):** in MULTI-image mode the shared target is
the BOX — a 0 axis derived from the FIRST wired image's aspect,
`multiple_of` applied — probed with `stretch`, and each image is then
resized with the real method INTO that box; `width`/`height` report the
box. `keep aspect (fit)` used to take the first image's FITTED size as
everyone's box (1024×1024 box, a 2:1 `image` + a 1:1 `image_2` made
`resized_2` 512×512, and the result flipped with wiring order).

**v0.68.1 audit round:** `renderGrid` coalesces to one `requestAnimationFrame`
paint per node (`paintGrid`; a drag tick used to do three layout reads +
three redraws), the source-size probe arms only while `image` is actually
linked, and the pad's title names the readout BELOW it. `OUTPUT_TOOLTIPS`
covers all 14 outputs (`resized_2..9` + the blocker notes).

Roadmap: `research/roadmap-eps-resolution.md` (M1 = this section; grid=M2,
NAS presets=M3, list multi-image=M4 — all since shipped, see below). NON-lora node in `eps_image/`,
category "EPSNodes". Class id `EPSResolution` frozen once shipped (§8). Owner
framing: an elegant, IMAGE-first (not latent) all-in-one resolution node — M1
is the functional core WITHOUT the grid.

- **HEIGHT-FIRST widgets (v0.61.0, owner ask 2026-08-10: "swap the position
  of width and height in the list" — his pick from the offered scope:
  WIDGETS ONLY; output slots stay width-first, §8-frozen, so no existing
  wire crosses over).** `INPUT_TYPES`' required order is now `height,
  width, …` — but `widgets_values` restores POSITIONALLY, so an old save's
  `[width, height, …]` array would land transposed. MIGRATION SHIM
  (`resolution.js`): every node stamps
  `properties.eps_res_widget_layout = 2` at attach, and the chained
  `onConfigure` decides FROM THE INCOMING FILE — `info.properties`
  missing the stamp ⇒ pre-swap save ⇒ swap the two restored VALUES
  by widget NAME after the original configure runs. The decision reads
  the file, never `node.properties` (attach pre-stamps every node,
  including ones about to be configured — deciding off node state would
  skip every migration). API prompts are name-resolved and unaffected.
- **`copy from image` button (v0.63.0, owner ask 2026-08-14: "a button …
  that sets the width/height to the width/height of the input image with
  one click … above the width box … should say copy from image").** A
  button widget ABOVE the size fields (above both, so the height/width
  pair the ask above put in order stays together). The size comes from the
  SAME live `readIncomingImageSize` the source line uses — button and line
  can never disagree — written through the SAME `writeSize` every drag
  goes through. With `multiple_of` set the fields snap to it at once, like a
  typed size (717 × 1600 at 64 shows 704 × 1600), so the boxes always show
  the size that runs; with it off the pixels are exact. Never silent (§6.3): nothing wired vs wired-but-not-
  yet-decoded are DIFFERENT toasts, because they need different fixes.
  **This is the ONE sanctioned exception to §8's tail-only rule for
  frontend widgets, and only because the hole it opens is closed again.**
  litegraph SERIALIZES `widgets_values` by ARRAY INDEX, skipping
  `serialize:false` widgets and leaving a HOLE, but CONFIGURES with a
  COMPACTED counter that skips them again — rig-proven 2026-08-14: a
  leading skipped widget turned `[333, 777, …]` into `[null, 333, 777, …]`
  and shifted every value on the next load. A chained `onSerialize`
  compacts the hole back out (`i in values` distinguishes a hole from a
  genuinely stored `null`), so the saved array is byte-identical to a
  button-less build's: old workflows load here AND workflows saved here
  still load on an older build — no migration shim, no downgrade hazard.
  Any future non-tail frontend widget MUST carry this compaction.
  BOTH serialize flags are required and they are NOT interchangeable:
  `options.serialize` gates the API PROMPT (`utils/executionUtil.ts` says
  so in as many words), `widget.serialize` gates the workflow FILE
  (`LGraphNode.ts`). The same rig round caught the preset `Save`/`Delete`
  buttons setting only the latter and therefore shipping phantom
  `"Save"`/`"Delete"` inputs in every queued prompt (fixed v0.63.0).
  **2026-10-05:** the button is now the left half of a `copy from image |
  rotate` ROW widget (`addButtonRow`, M6 above), which carries both flags and
  this compaction for the pair; the click handler is `copyFromImage`.
- **MULTI-IMAGE mode (v0.61.0, owner ask 2026-08-10: "plug in multiple
  images so you can resize more than one image to the same size at the
  same time … multiple image inputs and multiple image outputs").**
  Growing `image_N` optional inputs (N = 2..8; the first input keeps its
  frozen name `image`), accepted by-name via a LOCAL non-lazy variant of
  §6.4's flexible-optional dict (Resolution has no `check_lazy_status`,
  so the switcher factory's `lazy: True` synthesis must NOT be reused),
  grown by the frontend with §6.4's converge pattern. Outputs gain a
  TAIL-APPENDED fixed ceiling `resized_2 … resized_9` (8 × IMAGE,
  `OUTPUT_IS_LIST` like every other output — outputs are positional, so
  the ceiling is fixed: 9 images total since v0.110.19, 8 before; the
  §6.11 Distributor precedent. **One number, `MAX_IMAGES`**, in
  `nodes_resolution.py`, mirrored by `resolution.js`'s `MAX_IMAGES` and
  `cross_sweep.js`'s `isResolutionImageInput`, pinned together by
  `tests/test_resolution.py`. Raising it only appends `resized_N` at the
  tail, so every saved wire keeps its slot and an older workflow loads
  unchanged; a workflow that USES `image_9` needs v0.110.19 or newer),
  frontend-revealed to the highest wired `image_N` (true tail
  add/remove, link-guarded). The revealed set is always CONTIGUOUS
  (`resized_2..k`): the trim removes only an unwired tail and stops at
  the first wired output from the top (that output and everything below
  it stay, even above the highest wired `image_N`), because
  `removeOutput` renumbers every later link's `origin_slot` and a hole
  would re-point a consumer at the wrong backend slot; growing appends
  in order. Saved output NAMES are the record of intent, read from the
  workflow at load: litegraph restores saved outputs by index onto the
  canonical list (and ComfyUI normalizes the saved names before any
  node's `onConfigure` runs), so a pre-fix save whose slot 7 was
  `resized_4` would load with that wire on the canonical `resized_3`.
  The extension's `beforeConfigureGraph(graphData)` hook therefore reads
  the RAW workflow JSON (root and subgraph definitions, settled links and
  the separately saved `floatingLinks`), and for each wired `resized_N`
  entry whose saved index differs from the name's index in the node
  definition records `{linkId → intendedName}` — keyed by LINK id, never
  node id, because the frontend de-duplicates node ids after the hook;
  the deferred converge — after grow/trim — walks the node's own outputs
  and moves each recorded link (settled or floating) onto the output of the saved name (a name that does not exist leaves
  the link in place with a console warning). Semantics: every wired image is resized
  with the SAME settings — `resized_image` carries `image`'s result,
  `resized_k` carries `image_k`'s; an unwired `image_k` whose
  `resized_k` output exists emits a per-run `[ExecutionBlocker(None)]`
  (§6.9's alignment pattern). IN MULTI MODE (any `image_N` wired) the
  single-image-only outputs — `image` passthrough, `original_width`,
  `original_height` — emit blockers (owner: "disable the original
  width/height"; with N inputs there is no one original), and a `0`
  width/height derives from the FIRST wired image's aspect, applied to
  ALL (same target for everyone — the ask's whole point). That shared
  target is derived ONCE (0-axis derivation, ratio lock, then
  `multiple_of` rounding) and every image is resized into that exact
  box with no second ratio pass, so each stretch/crop/pad result's
  dimensions equal the reported `width`/`height`. Preset
  fan-out composes: each output stays one list element per selected
  preset.
- **`Show original size` is now COSMETIC suppression (v0.61.0), not real
  removeOutput.** The pair sits at slots 4-5 with the new `resized_N`
  outputs BEHIND it — removing a non-tail output decrements every later
  link's `origin_slot`, exactly the §6.5 hazard the file header
  documents, so the real-removal mechanism became structurally unsafe
  the moment outputs existed behind the pair. It now uses the
  passthrough output's draw-suppression mechanism (hidden dot, space not
  reclaimed — the accepted trade). Old saves that serialized WITHOUT the
  pair (hidden-by-removal) get it re-APPENDED at its canonical slots
  4-5 on attach — append-only, never a reorder, so existing links'
  indices are untouched.
- **Inputs:** `image` (IMAGE, optional — the first image; `image_2..image_9`
  grow by name in MULTI-IMAGE mode, v0.61.0 bullet above), widgets `width`
  (INT) and `height` (INT) (easy-to-edit target size;
  `0` on an axis = derive it from the other axis + the input image's aspect),
  plus the thin-resize controls: `resize_method` (COMBO: `stretch`,
  `keep aspect (fit)`, `crop to fill`, `pad`), `interpolation` (COMBO:
  `nearest`, `bilinear`, `bicubic`, `area`, `lanczos`), `multiple_of` (INT,
  default 0 = off).
- **Outputs (in this order):** `image` (passthrough, untouched),
  `resized_image` (the input resized to target per the controls; if no image
  is wired this is `None` — the node is then a pure size source), `width`
  (INT), `height` (INT), `original_width` (INT), `original_height` (INT). The
  passthrough + original-size outputs are the novel bit (Resolution Master
  re-emits neither). `width`/`height` report the ACTUAL dimensions of
  `resized_image` (so for `keep aspect (fit)` they are the fitted size, not the
  requested box — the fit is smaller); with no image wired they report the
  requested target (`multiple_of`-rounded), so the node still drives downstream
  size consumers standalone.
- **Hideable outputs:** implemented as two per-node **right-click Properties**
  (`Show passthrough image`, `Show original size` — both default **OFF** per
  owner ask 2026-07-20 after validating the mechanism: a fresh node shows only
  `resized_image`/`width`/`height`, and the Properties reveal the passthrough
  and original-size outputs when wanted; `attach()` applies the hidden state
  to fresh nodes, while a reloaded workflow's saved property values win via
  `configure()`), NOT a global settings group — output visibility is inherently per-node, and the JS
  file that would own a settings registration is the shared entry, not this
  node's module. NOTE: litegraph has no output-slot `hidden` flag (only widget
  INPUT slots have one), so BOTH hides are cosmetic draw-suppression of the
  output's dot/label (since v0.61.0 — see the `Show original size` bullet
  above). `Show original size` ORIGINALLY `removeOutput`/`addOutput`ed the
  trailing `original_width`/`original_height` pair — safe only while they
  were the TAIL of `RETURN_TYPES` (removing a non-tail output repoints later
  wires, since ComfyUI resolves a link's source by positional index against
  the fixed backend tuple), which `resized_2..9` landing behind them ended;
  `Show passthrough image` was always cosmetic for the leading `image`
  output (removing it for real would corrupt the links of
  `resized_image`/`width`/`height` after it). Both refuse to hide an output
  that is currently wired (revert + toast) rather than leave a dangling wire.
  "Wired" means what the frontend itself means by it — `LGraphCanvas`'s
  `hasRelevantOutputLinks` unions `output.links` (settled) with
  `output._floatingLinks` (a link still mid-drag), and the check here does the
  same (fixed v0.34.0; it was `.links`-only before, which let a mid-drag link
  read as unconnected — so `Show original size` could `removeOutput` the
  socket out from under it). §6.11 carries the identical function; the two are
  kept in lockstep, with one headless case list each.
- **Resize impl:** mirror core `ImageScale` semantics via
  `comfy.utils.common_upscale` (lazy `import comfy.utils`/`torch` inside the
  function, never at module scope) — thin, common-case; documented "pipe the
  width/height outputs into KJNodes' resize for anything fancier" (ethos).
  `stretch` = plain resize to WxH; `crop to fill` = `common_upscale` crop
  `"center"` (scale-to-cover + center-crop); `keep aspect (fit)` = the largest
  aspect-correct size that fits within WxH; `pad` = fit then center on a black
  (`0.0`) canvas at WxH. When `multiple_of` > 0, `stretch`/`crop`/`pad` round
  the box to the NEAREST multiple, but `keep aspect (fit)` FLOORS the fitted
  axes to the multiple so the result can never exceed the box (containment).
- **Backend-first:** M1 needs almost no custom frontend (standard widgets +
  the per-node Property toggles for hideable outputs). The canvas GRID is M2 —
  a separate, higher-risk build (dual LiteGraph/Vue rendering backends). Ship
  M1 first.
- **M2 — the size grid** (owner go 2026-07-20): an interactive 2D size pad
  INSIDE the node — the "simple, image-first" grid (anti-Resolution-Master),
  per `research/roadmap-eps-resolution.md` M2.
  - **Mechanism: a DOM widget** (a `<canvas>` element via `addDOMWidget`),
    NOT a litegraph `draw()`/`mouse()` custom widget: DOM widgets render
    under BOTH frontend backends (LiteGraph canvas and Vue nodes) with one
    implementation — the pack's proven Notebook / premiere-buttons pattern —
    which sidesteps exactly the dual-backend risk the roadmap flags for a
    canvas widget. Size it with the premiere lesson (widget
    `computeSize` + `computedHeight` + explicit element height) so it can
    never collapse to a sliver. **The pad is a FULL-WIDTH square whose size is
    driven by node WIDTH (fix 2026-07-21, supersedes the "drag taller to grow"
    model — owner reported it "grows, but awkwardly"):**
    - **No horizontal letterbox.** The square spans the node's full content
      width, locked to the left and right edges — there is NEVER empty space
      beside it. (The old centered-square-with-side-margins is gone.)
    - **Height follows width.** The pad's height == its width (a true square),
      so the DOM widget's `computeSize`/`computedHeight` report a height equal
      to the current content width; the NODE's min height is therefore
      *determined by its width*. The user resizes by dragging the node WIDER
      (bigger square, node auto-grows taller to fit) — not by dragging it
      taller.
    - **Freely shrinkable (owner bug 2026-07-21 — "once dragged taller you
      can't reduce the height").** Because height is width-derived, there is no
      independent tall state to get stuck in: narrowing the node shrinks the
      square and the node's height with it. Do NOT reintroduce any
      grow-never-shrink / `getMaxHeight → Infinity` floor-only logic — that was
      the cause of the stuck-tall bug. Round-trips through save/reload at the
      saved width.
    - **Readout is ONE line (owner asks 2026-07-21).** All at the same small
      font size (the pixel-dimension line was too large): `W x H` (left,
      strong) then the reduced aspect (e.g. `3:2`) immediately BESIDE it (muted
      — owner: "the ratio should be next to the pixel dimensions, not below
      them"), and `N.N MP` right-aligned on that same line. No second line;
      `TEXT_STRIP_H` shrank to match (which also shortens the node slightly).
    - **Crosshair stops AT the dot (owner ask 2026-07-21).** The target
      crosshair is drawn only from the origin edges (top + left; origin =
      smallest size, since `mapX`/`mapY` grow right/down) TO the dot — never
      past it. The segments that used to continue to the right of the dot and
      below it are hidden: those are sizes LARGER than the chosen W/H, outside
      the image rectangle the user is defining. What remains traces the right +
      bottom edges of that rectangle, meeting at the dot (its far corner).
  - **Interaction:** drag anywhere on the pad to set the target — x maps to
    `width`, y to `height`, over a 64..`Grid max` range (node property,
    default **2048** — owner ask 2026-07-20). Dragging SNAPS to `multiple_of`
    when > 0, else to 64. **Modifiers (owner ask 2026-07-20, supersedes the
    v0.15.0 "Shift = free drag"): hold Shift to constrain to a 1:1 square
    (width == height as you drag); hold Ctrl/Cmd to constrain to the aspect
    ratio the box had when THIS drag started (e.g. a 16:9 box grows/shrinks
    staying 16:9).** Snapping still applies under both modifiers. Two-way
    sync: the grid writes the `width`/`height` INT widgets (value + callback)
    and editing the numbers moves the dot. The grid never writes `0` — the
    0=derive mode stays a typed-field feature; a `0` axis renders as "auto"
    on the pad.
  - **Square cells (owner bug 2026-07-20):** the pad must map both axes at
    the SAME pixels-per-unit so a square target (e.g. 1000×1000) plots as a
    square on the true 45° diagonal and the gridline cells are square — not
    rectangles. v0.15.0 mapped x over the full (wide) width and y over the
    (short) height independently, distorting squares. Uniform scale is now
    automatic since the plot region is itself the full-width square (plotW ==
    plotH == content width): one pixels-per-unit for both axes, so the drag
    space is visually true to the numbers.
  - **Display:** current-target dot + crosshair, live `W x H` label, reduced
    aspect (e.g. 3:2) + megapixels, subtle gridlines (every 512) and a faint
    1:1 diagonal. Dark, minimal, readable on both Comfy themes.
  - **`Show grid` node property** (default on) hides it for users who only
    want the typed fields. No backend change in M2.
  - **Incoming-image line (2026-07-29, owner ask — "show the width/height/
    ratio of the incoming image (if the input is hooked up) at the bottom of
    the panel in addition to the info for the grid. Display in a similar
    format"):** a SECOND readout line under the target one, muted and
    prefixed `in`, in the identical shape — dims, reduced aspect, megapixels
    right-aligned. `getSourceReadoutLine` reuses the target line's own
    `formatAspect`/`formatMegapixels`, so the two can never drift into
    different formats (pinned by a test comparing both for equal dims).
    - **Where the number comes from:** the upstream node's already-displayed
      image element, one hop via `getInputNode` →
      `imgs[imageIndex ?? 0].naturalWidth/Height`. That is the SOURCE
      resolution (not the on-canvas thumbnail), and it is live BEFORE any
      Run — which is the point, since choosing a target size is what you do
      first. Deliberately shallow: one hop is the real wiring, and a wrong
      number would be worse than none. (Historical: since v0.87.0 the walk
      climbs through switchers/Distributors/Reroutes, and since v1.2.0 every
      hop crosses subgraph boundaries through `api.resolveSourcesAt` instead
      of `getInputNode`, which stops at a SubgraphNode — see the "Nested
      subgraphs" paragraph at the end of this section; `getInputNode` remains
      only as the fallback for a host with no live root.)
    - **Nothing to show ⇒ nothing drawn, and the strip stays ONE line.**
      `hasSourceLine` gates the draw AND both height functions
      (`computeGridWidgetHeight`/`computeGridElementHeight` gained a
      defaulted `withSourceLine`, so every pre-existing geometry test still
      passes untouched and an unconnected node is pixel-identical to before).
      Height and draw asking the same question is what keeps line 2 from
      rendering into clipped space — the exact failure mode §6.5's own
      "second line is cut off" fix already burned once.
    - **Two timing hazards, both closed:** `onConnectionsChange` (wrapped,
      never replaced) flips the line as the input is wired/unwired; and
      because a freshly-wired upstream is usually still DECODING then
      (`naturalWidth` reads 0), a self-cancelling probe re-checks for up to
      3s and repaints the moment a size resolves. The probe is the only
      timer this widget owns and is cleared on node removal.
      NOTE `node.imgs` is populated by core's `updatePreviews` during a
      DRAW, so this is invisible to state-only probes in a headless pane —
      verified live instead: connect grew the node 510 → 525 and painted
      `in 768 x 768 1:1 0.59 MP` on its own baseline; disconnect returned it
      to 510.
- **M3 — server-side size presets, backend half (v0.47.0).** Named bundles
  of the five fields in ONE JSON file, `resolution_presets.json`, directly
  inside `context.library_dir()` (no subdirectory — one file, unlike
  `sets/`): `{"format": 1, "presets": {"<name>": {width, height,
  resize_method, interpolation, multiple_of}}}`. Same shared folder as the
  Notebook's file and LoRA sets, so a preset travels across the owner's
  machines identically (`eps_image/resolution_presets_store.py` — which
  deliberately imports `lora_library.context`'s
  `LibraryContext`/`_atomic_write_text`; its docstring records why that is
  the sanctioned exception to eps_image's usual self-containment). Atomic
  same-dir writes; a malformed file or entry degrades per-entry with a
  WARNING, never crashes; §3.5's `base_mtime` conflict convention verbatim
  (`check_conflict`/`ConflictError`, current mtime echoed in the 409 body).
  Save and delete each hold §3.5's per-path lock across load -> check ->
  write (2026-11-03), so two overlapping saves can't drop a preset.
  - **Routes** (`eps_image/routes_resolution_presets.py`, registered
    defensively from `__init__.py` with the shared `_context`):
    `GET /eps_resolution/presets` → `{presets, mtime}`;
    `POST /eps_resolution/presets/save` `{name, values{5}, base_mtime?}`;
    `POST /eps_resolution/presets/delete` `{name, base_mtime?}`. The ROUTE
    layer owns range/enum validation against `nodes_resolution`'s own
    widget constants (`WIDTH_MIN/MAX` etc. — extracted so the two can never
    drift); the STORE owns shape/type only. There is deliberately NO
    loopback gate anywhere in the module: no client-supplied path exists,
    and the file lives inside `library_dir`, which §2 already grants
    non-loopback callers read AND write — that grant is exactly what makes
    presets editable from the Mac against the PC/Linux box. Do not add one.
  - **Node semantics:** a hidden `presets` STRING widget (JSON array of
    preset NAMES in selection order, default `"[]"`; `options.hidden` in
    INPUT_TYPES is the §7.5 Vue-mode hide flag). All outputs (six at the
    time; 13 since v0.61.0's `resized_2..8`, 14 since v0.110.19's `resized_9`) became
    `OUTPUT_IS_LIST` — an empty/absent/malformed selection wraps the
    UNCHANGED M1 computation in length-1 lists (downstream-indistinguishable
    from scalars; the Notebook's long-standing precedent), and K selected
    names resolve against the store AT EXECUTE TIME (server-authoritative,
    like Notebook entries) into K-length index-aligned lists (one per
    output) — one full
    resize of the SAME wired image per preset, the node's own five widget
    fields ignored entirely — which is exactly why, since v0.67.1, a MANUAL
    edit of any of those five fields CLEARS the selection on the frontend
    (owner report 2026-08-18: a hand-typed width was silently overridden at
    run time by the still-selected preset; the combo resets to `(none)`,
    the hidden widget to `"[]"`, so the fields you see are the fields that
    run; `applyPresetValues`'s own field writes are guarded by
    `state.applying` so a pick never clears itself). A selected name absent from the store raises,
    naming the preset(s) and the file — a rename/delete on another machine
    must fail the queue loudly, never silently substitute. `IS_CHANGED`
    folds the presets file's mtime+size into the cache key ONLY when a
    selection exists (a constant otherwise, so no-preset nodes cache exactly
    as before) — the Notebook's own cross-machine staleness fix. Context via
    `set_context` (mirrors `nodes_notebook`; `__init__.py`'s generic
    `hasattr(_module, "set_context")` loop wires it).
- **M3 — the preset UI, frontend half (v0.48.0, `web/eps_image/
  resolution.js`).** A real `combo` widget `preset` plus `Save`/`Delete`
  BUTTON widgets — standard widget types, so Vue nodes render all three
  natively (unlike the M2 pad's canvas-drawn readout). Inserted AFTER all
  six backend widgets, immediately above the M2 pad, deliberately NOT
  above `width` even though the owner's brief asked for that literally:
  `widgets_values` serialize/restore is POSITIONAL (and hole-asymmetric
  for `serialize:false` widgets — serialize skips at the RAW index leaving
  a null hole, restore reads DENSELY), so any leading widget corrupts
  every pre-existing workflow's width/height on reload, and a SERIALIZED
  leading widget additionally breaks files on version DOWNGRADE (an older
  pack build restoring a new file reads the combo's string into `width`)
  — fatal for the owner's update-machines-at-different-times reality. The
  tail is the one provably safe region; the file's "M3: size presets"
  header carries the full LGraphNode.ts citation trail, and image_grid.js
  ("Clear button") + controller.js document the same constraint
  independently. All three widgets are `serialize:false` both ways
  (top-level flag for widgets_values, `options.serialize` for the API
  prompt), so a saved file keeps exactly the six dense backend values:
  old files restore via the early-exit, new files stay downgrade-safe.
  - **Combo contract:** `.value` is always a REAL token — a `(none)`
    sentinel, the sole selected NAME (kept even when no longer in the
    fetched store), or a multi sentinel — never an ad-hoc display string,
    because Vue cross-checks value ∈ options.values and draws an invalid
    ring otherwise; `options.values` is a live FUNCTION folding the
    current value in. Labels via `getOptionLabel`: `(none)`, the name
    (suffixed ` (missing)` when absent from the store), or `N presets`.
    A plain pick applies that preset's five values onto the visible
    widgets (a courtesy preview — the BACKEND ignores those fields and
    resolves from the store) and selects it; `(none)` clears — and so
    does editing any of the five fields by hand (v0.67.1), `copy from
    image` and a grid drag included.
    SHIFT/Ctrl/Cmd+click opens a checkbox-style stay-open ContextMenu
    (each row's callback returns `true` — the verified `close_parent`
    mechanism) for multi-select; canvas-only, since Vue's combobox never
    calls `widget.onClick` (a documented §7.5-class renderer gap, not an
    oversight). Selection is normalized to FETCHED order on every write
    (checkpoint_switcher's convention); still-selected names missing from
    the store are KEPT (appended, prior relative order) so the backend can
    fail the queue loudly.
  - **Save/Delete (one row since 2026-10-05, M6 above):** the two are
    real HTML buttons side by side in ONE DOM widget
    (`eps_resolution_preset_row`, `addButtonRow`); the click hands us the
    real `MouseEvent` where a native widget callback under Nodes 2.0 hands
    none. The prompt chain below now lives in `promptText` (the custom-ratio
    box shares it; only the ratio box opts in to
    `app.extensionManager.dialog.prompt` — Save keeps its event-positioned
    `canvas.prompt`). In-flight relabelling is the button's `textContent`.
    Save prompts through a THREE-STEP chain that can
    never be a silent no-op (owner report 2026-08-09, "clicking save …
    doesn't seem to do anything", reproduced on the rig):
    `LGraphCanvas.prompt` **with the event litegraph hands the button
    callback** `(value, canvas, node, pos, event)` — passing `null` there
    made it throw, since it reads `LGraphCanvas.active_canvas` and
    positions off the event, and this file was the pack's only call site
    doing so (contrast §6.4/§6.11's, which pass theirs) — then a
    `window.prompt` fallback **inside its own try** (it throws outright
    where dialogs are unsupported or a user has suppressed them), then a
    self-owned DOM dialog (`.eps-res-prompt-overlay`, keydown
    `stopPropagation`, Enter/Escape) as the backstop. It is prefilled
    with the active preset's name when EXACTLY one is selected (that is
    the definition of "active") — i.e. update-in-place — blank otherwise;
    the saved preset becomes the sole selection. Delete is enabled only at
    exactly one selected; no confirm dialog (re-saving recreates). A 409
    on either → warn toast + refetch, deliberately NOT the Notebook's
    Reload/Overwrite dialog — a five-field record has no partial-merge
    story. Every selection write funnels through ONE path
    (`commitSelection`: normalize → widget.value + callback → combo/
    Delete re-render).
  - **`Presets` node property** (boolean, default true): false hides all
    three widgets (the combo and the Save | Delete row; every hide flag each,
    §7.5, `options` mutated in place since 2026-10-05) and force-clears the
    selection to `"[]"` so the backend provably runs classic mode; the
    reconcile also enforces that invariant on restore of a saved
    `Presets: false` file.
  - **Restore-safety:** an `onConfigure`-chained reconcile re-derives
    selection from the hidden widget's CURRENT value (checkpoint_switcher
    `reloadFromWidget` pattern), so whichever of {initial fetch,
    configure} lands LAST renders correctly — verified on the rig with a
    600 ms latency wrap (§7.5's test condition): mid-flight the sole name
    already labels ` (missing)`, and the store's answer relabels or
    confirms it.
- **M4 (multi-image) — SHIPPED v0.61.0** as the MULTI-IMAGE mode bullet
  above (`image_2..8` inputs → `resized_2..8` tail outputs; `image_9` / `resized_9` added v0.110.19); the earlier
  "Deferred (M4) … do NOT build it yet" note no longer applies.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03, §7.10).** The incoming-size
walk crosses subgraph boundaries. Every hop goes through `api.js`'s
`resolveSourcesAt` (the entry node via `resolveInputSources`, each later hop
from the exact place the previous one was found), so an image arriving out of a
subgraph's output, in through a subgraph input from outside, or through
several levels of nesting is found like a flat wire. The first hop returns an
array: a Resolution inside a subgraph definition that several SubgraphNodes
instantiate has one source per instance, and those feed the same collect →
summarize machinery as a switcher's slots, so disagreeing instances read
`mixed` and agreeing ones `single`. Later hops stay on their own instance lane
(re-resolving the shared node OBJECT would fan out to every instance's outer
source and make a clear answer read `mixed`). A boundary crossing does not
spend the 8-hop pass-through budget, and the cycle guard keys path ids, not
node ids. A dangling subgraph input or output reads `none`; `copy from image`'s
"wired" check means a real source resolves. Hosts or nodes the resolvers cannot
locate (no live root, a unit-test fake) fall back to `getInputNode`.

## §6.6 `EPSImageGrid` (display: "EPS Image Grid") — accumulate + fan out

**A list wired into `image` arrives as ONE run (INPUT_IS_LIST).**
A switcher outputs one element per enabled row, so a switcher with images
B and C enabled hands the grid the list `[B, C]`. The node declares
`INPUT_IS_LIST = True`: core calls `run()` once with every input
list-wrapped (widgets as one-element lists, undone by name with `_unwrap`)
and `image` as the list of arriving batches. Those are "the frames arriving
this run", in order: Collect / Collect only append every one (the `ui`
refs list all of them); Emit sends the buffer then all of them; Emit All
stacks the buffer then all of them into ONE batch (buffer `[A]` + `[B, C]`
→ one `[A, B, C]`). Without `INPUT_IS_LIST` core mapped `run()` per element,
so Emit All emitted one batch per element and the downstream ran twice. The
lazy placeholder `(None,)` and a missing image both mean "nothing arrived".
`OUTPUT_IS_LIST` is unchanged, as is `IS_CHANGED` (it unwraps `mode` /
`grid_uuid`). The §6.10 estimator already counts Emit All as exactly 1.
**Trade-off (independent review, 2026-11-13; owner to confirm):** like every
`INPUT_IS_LIST` node, the grid is skipped by core for a run whose incoming
list contains an `ExecutionBlocker` ELEMENT (core blocks before `run()`);
with per-element mapping each valid element was collected and only the
blocked ones skipped. Such mixed lists come only from a mapped upstream
node that blocks SOME of its elements — the pack's own all-off switcher is
lazy-skipped statically (above) and a Distributor's off slot blocks every
element either way. Kept as is: one batch and one downstream run for the
common switcher case outweighs the rare mixed list; reverting would bring
back the duplicated Emit All.
**Skipped-run alert (owner decision 2: one-run kept, but never silent).**
Python cannot report a skip it never runs for, so the frontend detects it by
absence. `run()` sends `eps-image-grid-ran` `{node, prompt_id}` first thing
in every mode (`_announce_ran`; prompt id from core's
`get_executing_context()`, `None` in tests). `image_grid.js`
(`createSkippedRunTracker`, pure `skippedGridIds`) tracks per `prompt_id`
`{grids, announced, ran}`:
- `grids` (execution id -> title) is read from the prompt THAT WAS QUEUED,
  never from the open graph: a chained `api.queuePrompt` (installed once,
  result returned untouched, our failures only logged) feeds the queued
  `output` (`class_type === EPSImageGrid`, ids may be subgraph-scoped
  "3:2") and `workflow` (titles) to `gridsOfQueuedPrompt` once the response
  gives the `prompt_id`. A prompt this tab did not queue has no record and
  is never alerted on.
- `announced` is every id seen with `progress_state` `state: 'running'`
  (core's `start_progress`, sent just before `executing` and before the
  blocker check in `process_inputs`). Not `executing`: the frontend
  re-dispatches that as only a display-node id string with no prompt id.
- `ran` is the `eps-image-grid-ran` events.
The decision is made only at `execution_success` (`image` is lazy: a grid is
announced, upstream is evaluated, and it is announced again before it runs):
each id in `grids` that was announced and never ran gets ONE `warn` toast
(its queued title) and one log line. Cached grids are never announced
(`execution_cached`). The queue response and the websocket race, so the
verdict is given by whichever of the two arrives LAST: a prompt that
succeeds before its response resolved is held as `finished` and `queued()`
decides. A prompt with no grid is never tracked. A waiting prompt that is
cancelled gets no event of its own from core, so a `status` event with
`exec_info.queue_remaining === 0` drops every entry that never started.
`execution_error` / `execution_interrupted` discard the
prompt silently. Missing history is never evidence: websocket
`reconnecting`/`reconnected` discard every tracked prompt, and an
`execution_start` for another prompt discards earlier entries that had
announcements (the server runs one prompt at a time, so their end was
missed) while keeping prompts that are only queued. By-design blocked feeds
(a grid in Collect only wired into another grid) toast too; an all-off
switcher does not, because the grid does not request that lazy slot and runs.

**"Emit All" — a fourth `mode` value (v0.104.0, owner ask: "sends out all
of the images at once vs one at a time").** Appended last in `MODES`, the
same pure addition as Collect only below. `run()` reads what an unfocused
Emit would send (the buffer, then the wired frames) and stacks it with
`store.stack_frames` into ONE `[B,H,W,C]` tensor: every output is a length-1 list,
so core maps the rest of the workflow once. This is the one place the buffer
IS stacked; `read_all_as_tensors` still returns separate frames.
  - **Mixed sizes** follow core Batch Images (`batch_images`,
    `comfy_extras/nodes_post_processing.py`): the first frame sets the size,
    others go through `comfy.utils.common_upscale(..., "bilinear", "center")`,
    and alpha pads to the widest channel count. Because that changes pixels,
    a resize logs a warning and sends the `eps-image-grid-batch-resized`
    websocket event, which `image_grid.js` shows as a warn toast naming the
    count and the size.
  - **`focus` is ignored**, and the "emitting only it" hint stays off. All
    means all; Emit remains the way to send one frame.
  - **Empty buffer, nothing wired:** the silent `ExecutionBlocker` triple,
    the same as Emit.
  - **Caching:** side-effect-free, so it shares Emit's `buffer_token`
    `IS_CHANGED`; `mode` is in the cache key, so the two never collide.
  - **§6.10 estimator:** exactly 1 with no floor, whatever the buffer holds.
    The exception is a client echo of an empty buffer with no `image` wired,
    which is `{count: 0, atLeast: true}` like Emit's. A Run Multiplier counts
    the batch as one image, so 1 batch × N texts = N runs.

**"Collect only" — a third `mode` value (v0.98.0, owner ask: "let me
collect without running the rest of the workflow every time").** `MODES`
gains `"Collect only"` BETWEEN `"Collect"` and `"Emit"`
(`nodes_image_grid.py`) — a pure ADDITION to the combo's option list, so
every already-saved workflow's `"Collect"`/`"Emit"` value still means
exactly what it always did (litegraph restores a combo by VALUE, never by
index). `run()` appends to the buffer EXACTLY like `Collect` (same
`ui.images` delta so the on-node thumbnail grid still updates; same
always-changed `IS_CHANGED` sentinel, since appending is still a side
effect) but always returns the silent `ExecutionBlocker` triple on all
three outputs — wired or not, buffer empty or not — so everything
downstream is skipped with no error, and, unlike plain `Collect`, with no
"nothing wired" warning either (skipping downstream IS the point of this
mode). The §6.10 estimator treats it exactly like a statically-all-off
switcher or an empty-selection Checkpoint Switcher: `{count: 0, atLeast:
false}` — the same NUMBER plain `Collect` already reported, but for a
stronger reason (`Collect` is a policy floor that may still pass a real
frame; `Collect only` genuinely never emits, regardless of wiring).
  Frontend: while a grid sits in Collect only, `image_grid.js` draws its
three output links (image/width/height) DIM — `rgba(128,128,128,0.25)`,
the EPS Number Controller's "this row is off" look, but WITHOUT
disconnecting anything (an IMAGE input has no fallback value the way a
Number Controller's target does). Checked directly against this rig's
bundled frontend source maps: `link.color` is NOT serialized by this
ComfyUI frontend — `LLink.asSerialisable`/the deprecated array
`serialize()` copy only `{id, origin_id, origin_slot, target_id,
target_slot, type, parentId}`, and every load/undo/redo/tab-switch rebuilds
links from scratch via `LLink.createFromArray`/`create`, which read that
same fixed field set — so it is purely an in-memory, this-session
annotation. `reconcileLinkDimming` re-derives it (never assumes it) from
the mode widget's callback, the `onConfigure` wrap (load/undo/redo/tab-
switch/a pasted node's own restore), and `onConnectionsChange` (a link
freshly landing on, or leaving, a dimmed output), and restores each link's
EXACT prior colour (usually `undefined`) the moment the mode leaves
Collect only, the link disconnects, or the node is removed
(`installLinkDimCleanup`'s `onRemoved` chain). Applies identically under
Vue nodes ("New node design") — checked live against the bundled frontend:
links are always drawn by the classic canvas renderer
(`LGraphCanvas.drawConnections`/`renderLink`, which has no Vue-nodes
awareness at all); only a node's BODY/widgets render through the separate
Vue overlay (`LGraphNode.vue`, which contains no link-drawing code of its
own).
  **Correction (v0.102.0, rig 2026-10-29): the dim was never visible on
frontend 1.52.7.** Its `_renderAllLinkSegments` calls `renderLink(...,
color = null, ...)` for a plain link, and `litegraphLinkAdapter.ts` then
colours a null by `link.type` alone, so `link.color` is read only for a
REROUTE (`reroute._colour`). The checks above read `link.color` back, not
pixels. `web/eps_image/owned_link_colour.js` now wraps
`LGraphCanvas.prototype.renderLink` ONCE (idempotent, feature-detected,
never throws): when core passes no colour for a link carrying
`__epsLinkColorOwner` with a `link.color` set, that colour is passed
instead. Explicit colours (the white event flash) and every unclaimed
link go through untouched. One shared module rather than a by-hand copy,
because two copies would double-wrap; it has no imports, so the tests'
served layouts copy just that file. Installed lazily by
`reconcileLinkDimming` (here and in save_image.js, §6.14) before its first
dim. The `v1` branch's broadcast_draw.js wraps the same method; the two
compose in either order. Pixel-checked on the rig in both renderers.
Pins: `tests/test_owned_link_colour_js.py`.
  A grid feeding `EPSDistributor`'s `image` input (§6.11) shares that exact
same `LLink` object with distributor.js's own adopted-type colouring
(mechanism 4 there) — resolved by a small, explicit, mirrored convention:
a link `image_grid.js` is dimming carries a transient
`link.__epsLinkColorOwner` tag that distributor.js's `syncSlotTypes` checks
and skips over (still updating that slot's `.type`/`.label` as usual —
only the disputed link's `.color` is left alone), and a node that owns
dynamic link colouring of its own may expose a duck-typed
`node.__epsResyncLinkColors()` (distributor.js does, in its own `attach()`)
that `image_grid.js` calls once, directly, right after releasing a link —
never a subscription or a poll, so there is no repaint ping-pong between
the two files. The tag is a claim in both directions: a link ANOTHER owner
has already tagged is never recoloured, re-tagged or tracked by
`image_grid.js` either (since 2026-11-15; `switcher.js`, `save_image.js` and
`checkpoint_switcher.js` always skipped it). `number_controller.js` is the only other file that writes
`link.color` in this pack, and it only ever colours links leaving its OWN
outputs (it has no input sockets of its own to share a link with a Grid's
output), so no equivalent conflict exists there.
  **Rig-verified (lead, 2026-09-18).** A real queue of LoadImage → Grid
(`Collect only`) → PreviewImage finished `success`. The buffer grew by one,
and the PreviewImage never executed. There were no node errors and no toast.
  - **Emit restores.** The same graph in `Emit` restored the wire to its
    default colour, and the PreviewImage ran.
  - **Save and reload.** The saved JSON carried no link colour. Reloading a
    workflow saved in `Collect only` re-derived the dim.
  - **Grid → Distributor.** The link stayed dim through repeated repaints and
    Distributor `onConnectionsChange` calls (no ping-pong). Leaving
    `Collect only` returned it to the Distributor's adopted IMAGE colour
    (`#64B5F6`).

  The owner still has to eyeball the dim colour and Vue nodes mode.

**A single frame is never focused (v1.52.0).** ComfyUI enlarges a lone
image by itself (`imageIndex = 0`), so with one buffered frame the enlarged
view says nothing about what the user chose. `focus` stays empty until the
buffer holds at least two frames; before, the first collected frame stayed
focused as more arrived and Emit sent only that one.

**A tab switch could silently un-focus a frame (§7.9, tab-switch sweep
2026-08-31, rig-verified with injected LAN latency — does not reproduce on a
fast local machine).** `writeFocusWidget`'s draw-time poll
(`syncFocusFromView`, chained onto `onDrawBackground`) reads
`node.imageIndex`, which is `null` for two different reasons a repaint
landing right after a rebuild cannot tell apart: a GENUINE unfocus (Clear, a
bulk add, a tile delete — all of which only ever happen after the buffer has
settled) versus simply "not restored yet" (`configure()` has already put the
real persisted value into the `focus` widget, but `node.images`/`imageIndex`
won't exist until the async `refreshFromBuffer` → `restoreFocusedView` chain
finishes). A draw landing in that window used to write `''` into `focus`
FIRST, wiping the persisted value out from under the restore that was still
coming — the next save then serialized an empty `focus`, permanently losing
"this frame is focused" even though the user never touched anything, and the
enlarged view (and Emit's single-frame narrowing, §6.6/§6.10) reverted to the
whole buffer. Fixed with a per-instance settle flag: `markBufferSettled`/
`node.__epsGridBufferSettled`, set the first time `setNodeImagesFromRefs`
(either branch) or `clearNodePreview` actually runs for this node instance. A
CLEARING write to `focus` (`value === ''`) is now held back until the buffer
has settled at least once; a non-empty write (a real focus, from the user or
from a successful restore) is never held back. Rig A/B under ~600ms injected
latency: without the guard the saved focus is wiped and the enlarged view is
lost; with it, preserved — the window this races in is sub-millisecond on
loopback, which is why it was invisible until latency was added on purpose
(§7.5's LAN-latency lesson, restated for this different race in §7.9).

**Undo and tab switch still un-focused the grid (v0.105.0, owner report
2026-11-02: "the image grid keeps forgetting its state … it sends 20 images
instead of one").** Three independent causes, each reproduced on the rig
before fixing, all in `image_grid.js`:

1. **The focus was never its own undo step.** Core's change tracker captures
   graph state at mouse-up (`changeTracker.ts`: `processMouseUp`, window
   `mouseup`, a keydown rAF), but core sets `node.imageIndex` for a tile
   click INSIDE the next draw, and the poll writes `focus` the draw after —
   so no capture ever saw the focus by itself, and the NEXT canvas action's
   capture bundled "focus + that action" into one step. Undo that action and
   the grid un-focused with it. Rig: after a focus, `activeState` still held
   `focus = ''`; the following move's undo entry carried `''`; Ctrl+Z
   restored the move AND the empty focus. Fix: `writeFocusWidget` ends with
   `captureUndoStep()` (`changeTracker.captureCanvasState()`, 1.52.7; falls
   back to the deprecated `checkState()`; a no-op inside core's own
   mid-load/mid-undo/transaction guards). Focus, un-focus and the ←/→ arrows
   are each one step now, like any combo click — Ctrl+Z right after
   focusing un-focuses, Ctrl+Y re-focuses, and undoing a LATER action leaves
   the focus alone.
2. **Core's preserved preview store re-rendered the node from underneath
   the restore.** `ChangeTracker.store()/restore()` snapshot `nodeOutputs`
   across a tab switch, and `undo()` loads with `clean = false`, so the
   store entry this file wrote (`syncCoreOutputStore`) outlives the node
   object. On the first draw of the rebuilt node core's `updatePreviews`
   found `node.images !== store.images`, took `node.images` for itself and
   started `showPreview()` — N full-res `/view` loads whose `onLoaded`
   (`useNodeImage.ts`) does `node.imageIndex = null; node.imgs = elements`
   unconditionally, whenever the slowest load lands. On a LAN that is AFTER
   `/list` has settled and `restoreFocusedView` has re-applied the focus:
   rig, 600 ms injected image latency — focused after `/list`, un-focused
   and the widget cleared one draw after core's load landed.
3. **The settle guard accepted core's array as a settle.** The guard above
   read `Array.isArray(node.images)` as "settled", and core's path (2)
   produces exactly that: with `/list` slow instead (800 ms injected), core's
   images landed first, nulled `imageIndex`, and the next draw wrote `''`
   through the guard before `/list` could restore — same loss, other order.

Fix for (2) and (3): `adoptPreservedOutputs`, run first in the outermost
`onDrawBackground` wrap (`installFocusWidgetSync`, installed last of the draw
wraps in `attach()` for exactly that reason), before `syncFocusFromView` and
before core's prototype hook. For a node this file has not settled yet whose
root-graph store entry holds refs, it calls `setNodeImagesFromRefs` with
those refs (so `node.images` and the store share one identity again and
core's check is equal on every draw — its load never starts) and then
`restoreFocusedView`. The grid, or the enlarged frame, is therefore on screen
in the first frame after an undo or a switch (thumbnails from the browser
cache), and the `/list` that follows stays authoritative (an undo past a
Clear, a frame added elsewhere). The clearing-write guard now reads ONLY
`__epsGridBufferSettled` — settled by this file — as the backstop. Vue nodes
never call `onDrawBackground`, so none of this runs there (the Nodes 2.0
roadmap already lists Image Grid). Rig after the fix, same injected
latencies, both orders plus a real tab switch: `focus` kept, `imageIndex`
restored on the first draw, `node.imgs` all this file's thumbs throughout
(core never loaded anything), and `activeState` carried the focus the draw it
was written.

**Emit cross-prompt-caches now (v0.80.0).** `IS_CHANGED` split by mode:
Collect keeps the NaN always-changed sentinel (its append is a side effect
the cache must never skip), but Emit — side-effect-free by design — returns
`store.buffer_token(grid_uuid)` (manifest `mtime_ns:size`; coarse
`no-buffer`/`no-manifest` degrades). A re-queue over an UNCHANGED buffer
skips the whole decode (measured ~16 ms/frame — 3.2 s per queue at 200
frames) plus everything downstream; any append/delete/Clear rewrites the
manifest and re-runs. Distinct from §6.6's older `buffer_generation` (ms,
thumbnail cache-busting only): this one gates EXECUTION, hence ns.


**Focus narrows Emit (v0.77.0, owner ask 2026-08-23: "if you have a single
image in focus (double click to make it large) the widget should only
output that one image").** A hidden `focus` STRING widget — TAIL-appended
after `grid_uuid` (§8's tail-only law; older saves' shorter positional
`widgets_values` still line up) — carries the focused frame's own on-disk
FILENAME (stable: `_next_frame_filename` never reuses one, unlike an index
which shifts under deletes). Emit + non-empty focus → exactly that one
frame on every output (image/width/height length-1, the wired live image
dropped too — focus means "only this one"); a focus that no longer
resolves logs a warning and degrades to the full unfocused Emit; Collect
ignores it. New store helper `read_frame_as_tensor(grid_uuid, filename)`
(single-frame decode through the same `frame_path` gate the /frame route
trusts; `None`, never raises). Frontend keeps the widget in lockstep with
litegraph's `imageIndex` view state both ways: `syncFocusFromView` on a
chained `onDrawBackground` (draw-driven — the same poll the full-res swap
already rides; NOTE for probes: no rAF in a backgrounded pane means no
draws, a probe artifact, not a bug) and `restoreFocusedView` from
`refreshFromBuffer` for the restore path; the "emitting only it" hint
mutates the `mode` widget's `.label` (never `.name`). The §6.10 estimator
counts a focused Emit grid as exactly 1 (no `≥` floor).


**v0.69.0 perf round (owner: "big performance issues" on large buffers):**
(1) thumbnail URLs are keyed per FRAME (`ref.mtime`, `cacheKeyForRef`) —
the buffer-wide `generation` moved on every append, so each Collect run
re-downloaded + re-encoded every UNCHANGED frame; `generation` is now only
the fallback for keyless refs (core's `ui.images` in the `executed`
merge), which adopt their key in place from the forced `/list`
(`adoptFrameKeys`, same `node.images` array) with no reload; a changed
mtime under a reused name (Clear + re-add) rebuilds that image only;
`setNodeImagesFromRefs` reuses unchanged `Image` elements. (2) `node.imgs`
are 256 px thumbnails from `GET /eps_image_grid/frame?preview=` (core's
`renderPreview` `drawImage`s every `node.imgs[i]` per repaint); core's
single view never scales UP, so `installFocusedFullResSwap` (an
`onDrawBackground` wrap) swaps a LOADED full-res `Image` into
`node.imgs[imageIndex]` in place while focused and restores the thumb on
unfocus. Vue mode unaffected (never reads `node.imgs`). (3) ONE `/list`
per finished run: `warnIfEmptyAfterRun` reads `node.images` after the
forced reconcile (`scheduleRefresh` resolves `true` when applied) instead
of fetching; the `installExecutedMerge` forced `/list` is gone (core sends
`executed` before `finish_progress`, `execution.py`). (4) The three
buttons pass `{serialize:false}` in the options bag too — `graphToPrompt`
checks only `options.serialize`, so prompts carried phantom `"Clear"/"Add
images…"/"Add folder…": null` inputs (the §6.5 Save/Delete precedent).
Pinned in `tests/test_image_grid_js.py`, `test_routes_image_grid.py`,
`test_image_grid_store.py`.

**Collect-mode dead-wire warning (v0.51.1 shipped this as a HARD queue
error; v0.52.0 demoted it to NON-BLOCKING at the owner's direction — a
Collect grid with nothing wired is often parked behind a deliberately
toggled-off switcher row, and failing the queue broke those workflows):**
when Collect has no image wired AND the prompt shows a consumer of this
node (the `prompt`/`unique_id` hidden pair, §6.4's idiom held in lockstep
via `nodes_cross_sweep`'s canonical `_consumed_output_slots`), the
documented silent blockers still go out — downstream of THIS node skips,
the rest of the workflow runs — and the browser gets a warn toast via the
`eps-image-grid-collect-skip` websocket event (`PromptServer.send_sync`;
`image_grid.js` listens in `init()`), naming the fix: "buffer holds N;
switch mode to Emit" or "wire an image in". Fires only when the grid
actually EXECUTES into a consumer, so a branch disabled by a switcher's
laziness stays fully silent. Collect-with-input (the tee), unconsumed
blockers, Emit's empty-buffer skip (a normal transient state), and
promptless direct callers are all byte-identical to before. NOTE the
multiplier's §6.10 consumed-but-unwired guard REMAINS a hard error —
there the dead wire is the node's own configuration, never a parked
branch.

Roadmap/research: `research/roadmap-eps-image-grid.md`, `research-eps-image-grid.md`.
NON-lora node in `eps_image/`, category "EPSNodes". Class id `EPSImageGrid`
frozen once shipped (§8). Owner decisions locked 2026-07-20 (see roadmap):
Collect/Emit toggle; copy/paste = OS clipboard + ComfyUI clipspace + Ctrl+V
add; single batch-aware IMAGE input; disk-backed, survive-restart, NO cap.

- **Inputs:** `image` (IMAGE, optional — a Run with it wired-and-present in
  Collect mode appends; batch-aware: a `[B,H,W,C]` input adds all B frames).
- **Widgets:** `mode` (COMBO `Collect`/`Emit`, default `Collect`);
  `grid_uuid` (STRING, HIDDEN — the per-node identity mirrored from
  `node.properties.uuid`, the `EPSSwitcher.toggles` serialized-hidden-widget
  trick, so the backend can key the buffer; frontend generates + dedupes it).
- **Outputs (flow-through tee / fan-out, 2026-07-22):** `image`, `width`
  (INT), `height` (INT); `RETURN_NAMES=("image","width","height")`,
  `OUTPUT_IS_LIST=(True,True,True)`. Whatever's wired to `image` ALWAYS
  flows straight through. **Collect** mode's downstream result is ONLY this
  Run's just-recorded frame(s) — a tee, not a fan-out of the whole buffer.
  **Emit** mode's downstream result is the WHOLE buffer (chronological)
  with whatever's currently wired appended at the end (10 buffered + 1
  wired → 11 runs). Each image is a `[1,H,W,C]` batch-of-one (NEVER
  stacked — buffered images may differ in size); width/height pair 1:1
  with the emitted list in both modes.
  **Empty buffer emits `[ExecutionBlocker(None)]` for each output, NOT bare
  `[]`:** a bare empty list `IndexError`s in execution.py's `slice_dict`
  (`v[-1]`) the moment it feeds a downstream node that also has any ordinary
  widget input (nearly every node), crashing the run; the blocker makes core
  silently skip the downstream branch (the same fix `EPSSwitcher` uses for
  all-off). Verified live 2026-07-20.
- **Execution model:** `OUTPUT_NODE = True` (so it runs even with nothing
  wired downstream — collect phase; NOTE this also means the node executes
  every queue even when a downstream lazy consumer like EPS Image Switcher has
  its branch toggled off) + `IS_CHANGED` returning `float("nan")` → exactly
  one execution (= at most one append of the batch) per queued prompt;
  `Emit` simply skips the append. **2026-07-22:** `ui.images` now reports
  ONLY the refs a Run actually appended — omitted entirely when nothing was
  (Collect with nothing wired, or an invalid `grid_uuid`), and `Emit` never
  reports `"ui"` at all (previously every Run reported the whole buffer,
  which polluted ComfyUI's generated-output panel with the same images on
  every single Run — the owner-reported "10 new + the 10 original images,
  every run"). **The thumbnail grid is therefore no longer free from
  core** — `image_grid.js` keeps it in sync itself, refreshing from
  `GET /eps_image_grid/list` on this node's own execution-complete signal
  (a `progress_state` "finished" transition, chosen because core sends NO
  `executed` event at all for a run whose result carries no `ui` —
  execution.py gates both the event and the cache on non-empty ui).
- **The display sync must own BOTH sides of core's identity check
  (root-caused + fixed 2026-07-27; the owner's longest-lingering report:
  "a new image becomes the focus and there is no way back to the full
  grid").** Frontend 1.45.21 wires every node's `onDrawBackground` to
  `updatePreviews` (litegraphService.ts), which re-renders the node's
  images FROM `app.nodeOutputs[locator]` whenever `node.images !==
  store.images` — an ARRAY-IDENTITY comparison — and core's `executed`
  handler REPLACES that store entry with just the run's reported refs
  (which, per the 2026-07-22 decision above, is deliberately only the
  newly-appended ones). So any fix that wrote only `node.imgs`/`node.images`
  lost by construction: repaired, then re-clobbered on the very next
  repaint, forever — which is why three earlier rounds of imperative
  refreshes and a timer "bet" (an 800ms second refresh, now deleted) never
  stuck. Reproduced live in one call before fixing (one simulated repaint
  flipped a 3-image grid to the store's single new ref). The fix:
  `setNodeImagesFromRefs` writes `app.nodeOutputs[String(node.id)] =
  {images: refs}` with the SAME array instance it puts on `node.images`
  (`syncCoreOutputStore` — root-graph nodes only; a subgraph locator is
  `<uuid>:<id>` and guessing it could hit an unrelated root node), and an
  `onExecuted` wrapper (`installExecutedMerge`) merges the run's refs into
  the full list SYNCHRONOUSLY in the same tick core clobbers the store
  (core calls `onExecuted` right AFTER its store write — app.ts order,
  verified — and no repaint can interleave a synchronous tick). New refs →
  the whole grid shows with the new image in it (`imageIndex = null`); a
  cached re-send (same refs) → store healed with the EXISTING array
  identity, so a user's deliberately focused cell survives batch re-queues.
  A FORCED `/list` reconcile follows (`scheduleRefresh(node,
  {force:true})`, which never rides an in-flight pre-event fetch and never
  settle-skips — both were real stale-view holes); display correctness
  never depends on it. Pinned headless in `tests/test_image_grid_js.py`
  (including core's identity check replayed verbatim, and that
  `node.images = refs` is never a defensive copy — a clone would resurrect
  the bug with every other test green) and verified live: three real
  queued Collect runs showed 1 → 2 → 3 images with repaints in between.
- **Buffer store (disk, survives restart):** under ComfyUI's OUTPUT dir so
  core's `/view` serves the thumbnails AND it survives restart —
  `<comfy output>/eps_image_grid/<grid_uuid>/NNNN.png` + a `manifest.json`
  (order/metadata), atomic writes (`_atomic_write_text` pattern). NOT temp
  (`cleanup_temp()` wipes it). No cap (owner decision); Clear wipes the dir.
  PNG-on-disk; decode to tensors lazily at emit.
- **Identity/dedup:** `grid_uuid` generated (`crypto.randomUUID()`) into
  `node.properties.uuid` + the hidden widget on first create; on copy/paste
  and cross-workflow load a collision check (`loadedGraphNode` + deferred
  `nodeCreated`) against live siblings mints a fresh uuid (litegraph only
  self-heals its numeric `id`). Regex-validate the uuid before any fs use.
- **Display reflects the buffer on LOAD, not only after a Run** (fix
  2026-07-20, owner-reported): `node.imgs` is not serialized, so a reloaded /
  pasted / undone node would otherwise show an EMPTY grid until the next Run
  even though the buffer is intact on disk. The frontend must FETCH the
  buffer and populate `node.imgs` on `attach`, `loadedGraphNode`, AND
  `onConfigure` (the last covers undo, which re-applies node state without
  re-running attach) — via a new `GET /eps_image_grid/list?uuid=` route
  returning `{refs: list_refs(uuid)}`. So the persistent grid is visible
  immediately, and undo/reload never appear to "lose" images (they were
  always safe on disk). (On frontend 1.45.21, undo/redo go through
  `loadGraphData` = a full node rebuild that re-fires `nodeCreated`/`attach`
  AND `loadedGraphNode`, so those two already cover undo; `onConfigure` is
  the belt-and-suspenders third site. All three firing is redundant by
  design. KNOWN churn: because that rebuild re-runs the collision dedup on
  transient historical states, an undo/redo sequence can mint fresh uuids +
  clone buffers for those transients, leaving orphan `eps_image_grid/<uuid>/`
  dirs — harmless, correctness always settles right, and folded into the M3
  orphaned-buffer-cleanup backlog.)
- **Copy carries the images, independently** (fix 2026-07-20, owner-reported
  "images didn't travel to a copy"): when the dedup mints a fresh uuid
  because of a live-sibling COLLISION (a genuine in-graph duplicate), the
  source buffer is CLONED into the new uuid's dir (`POST
  /eps_image_grid/clone {from, to}` → `store.clone_buffer`), so the duplicate
  carries its own copy of the images and the two nodes stay independent.
  (First-create — an empty/invalid uuid — mints fresh with NO clone. A
  cross-tab paste with no live sibling keeps the uuid and thus shares the
  same on-disk buffer as its source — the images still "travel"/show via the
  load-fetch above; true cross-tab buffer independence is a later
  refinement, noted not blocking.)
- **Identity is STABLE; refresh is CHEAP (fix 2026-07-21, owner-reported
  regressions from v0.19.1).** v0.19.1's remint+clone was too aggressive:
  undo/reload go through a full `loadGraphData`/`configure` rebuild that
  re-runs the dedup on TRANSIENT historical states, so a node could be
  reminted onto a freshly-cloned PARTIAL buffer — the owner saw a 13-image
  grid drop to 4, and thumbnails vanish. Rules now:
  - **Never remint/clone during a graph load/undo/configure pass** — saved
    uuids are authoritative there; a node that already holds a valid uuid
    keeps it untouched. Reminting+cloning happens ONLY for a genuine
    interactive duplicate (a real clipboard/Ctrl-C-V paste of a node whose
    original is a live sibling), detected out of any configure/load pass.
    A node's populated buffer is never silently repointed or overwritten.
  - **Refresh must be debounced/cheap**: fetch `/list` and repopulate at
    most once per load-settle, not 3× per node and not on every
    `onConfigure` fire during undo churn (that is the slow-redraw the owner
    hit). After any refresh or a paste-add, set `imageIndex = null` so the
    node shows the GRID, not a single image (the owner's "paste shows one
    image, no way back to the grid" bug), and repaint without a full tab
    round-trip.
  - The backend buffer is verified lossless at 13+ images across restart +
    repeated emit; any apparent loss is a frontend identity/refresh bug, not
    the store — fix it there, never by touching the manifest.
- **Clear:** a frontend Clear button → `POST /eps_image_grid/clear {uuid}`
  (on `PromptServer.instance.routes`, never raw `app.add_routes`).
- **Copy/paste (M2):** copy a selected grid cell to the OS clipboard
  (`canvas→toBlob('image/png')→ClipboardItem`, the shipped `copyImage`
  pattern) AND to ComfyUI clipspace (populate `node.images`/`imgs`); Ctrl+V
  on the selected node uploads the pasted image (`POST /upload/image`) and
  appends it (`POST /eps_image_grid/add`). The `filename` must be ONE plain
  path component (no separator, drive or UNC prefix, `.`/`..` or NUL, judged
  with both `ntpath` and `posixpath` on every OS) and the `subfolder` a
  relative path, and the resolved FULL path must sit under
  `folder_paths.get_directory_by_type(type)` — a 2026-11-13 audit found that
  on Windows a drive-qualified `filename` replaced the validated directory,
  so a LAN caller could copy any image on the host into a readable buffer.
- **Identity hardening (2026-07-24, owner bug "a copied grid ran with the
  original's buffer"):** (1) the `grid_uuid` widget carries a
  `serializeValue()` returning `currentUuid(node)` (properties-first) — the
  /prompt build and workflow saves both prefer `serializeValue`, so a stale
  widget value can never make a RUN diverge from what the node displays;
  (2) a debounced **settled-collision sweep** runs after the graph goes
  quiet — two live grids still sharing a uuid at settle time is a genuine
  PERSISTED duplicate (e.g. an undo snapshot captured between a paste and
  its deferred remint), and the higher-id node gets the normal mint+clone
  (lowest-id keeps the identity; clones copy the buffer, never a loss).
  Transient rebuild collisions still remain untouched (the v0.19.2 rule).
- **Empty-grid visibility (2026-07-24):** a run of an ENABLED grid with an
  EMPTY buffer and nothing wired in raises a warning toast naming the node
  — that state emits an ExecutionBlocker and silently skips every
  downstream branch (§6.4 list semantics), which owners read as "my
  workflow won't run". Post-run refresh also fires a second, DELAYED
  refresh (~800ms) so core's async `executed` imgs-replace can't win the
  race and strand the node showing only the newest image.
- **Clipspace paste appends too (2026-07-22, owner bug "second paste
  overwrites the first"):** core's own "Paste (Clipspace)" right-click item
  is wrapped (`installClipspacePasteOverride`, per-instance guard) so it
  ALSO appends the pasted image(s) to the durable buffer via the same
  add-route pipeline as Ctrl+V, then refreshes to show the FULL buffer —
  core's `ComfyApp.pasteFromClipspace` only does a bare `node.imgs = [img]`
  replace (never touching our routes), which is why the second paste
  appeared to discard the first. Ref-reuse: an image whose src is already a
  ComfyUI `/view?...` URL is appended by `{filename,subfolder,type}` ref
  with NO re-upload; anything else falls back to fetch + `/upload/image`.
  Fails soft if a future frontend renames the menu label.
- **Bulk add (2026-07-29, owner ask — `docs/plan/ROADMAP-image-grid-bulk-add.md`;
  "it's really hard to add many images to comfy," typical batch 20–100,
  ordering filename-numeric-aware):**
  - **"Add images…" button** (after Clear): a detached
    `<input type="file" multiple accept="image/png,image/jpeg,image/webp">`;
    `widget.serialize = false` on the INSTANCE (§6.3's flag nuance); no
    `canvasOnly`, and the callback uses only closure state (Nodes 2.0 strips
    `pos`/`event`/`value`). `input.value` resets in `onchange` so re-picking
    the same files fires again.
  - **Numeric-aware sort before ingest** (`sortFilesForIngest`, pure,
    exported): `Intl.Collator(undefined, {numeric: true, sensitivity:
    'base'})` on `file.name` — `img2` before `img10` — applied by BOTH the
    picker and the Finder-files drop branch (FileList order is
    spec-unspecified; Windows hoists the last-clicked file first). Ctrl+V
    paste batches are not sorted (typically 1–2 files, clipboard order is
    meaningful).
  - **One shared batch runner** (`runAddBatch`) behind the picker, the drop
    path, and clipspace-'all': display refresh HOISTED out of the per-file
    loop (every `BATCH_REFRESH_INTERVAL`=10 files + once at the end — the
    old per-file refresh rebuilt an `Image()` per ref in the whole buffer
    per file, ≈5,050 full-res fetches for 100 files); progress + cancel on
    the button itself (`label` mutated to `Cancel (n/total)` — paint-only,
    `name` stays the lookup key — restored in a `finally`); a real
    `AbortController` (verified: `api.fetchApi` spreads its options bag
    into `fetch`, so `signal` passes through) plus a cooperative flag; ONE
    aggregate toast (added/skipped/failed); a busy-guard refusing a second
    concurrent batch per node (the manifest read-modify-write was unlocked
    when this shipped; the store now locks it, "Concurrency" below, so the
    guard only keeps one panel's batch in order); and the batch's
    `grid_uuid` captured ONCE
    up front (the uuid-remint race, roadmap risk #1).
  - **Uploads always send a BARE BASENAME** (owner bug 2026-07-29, "Adding
    a folder fails", reproduced live): a `webkitdirectory` pick names every
    File after its place in the tree, and `FormData.append(name, file)`
    transmits that whole string as the multipart filename. Core's
    `/upload/image` then builds `filepath = join(upload_dir,
    normpath(subfolder), filename)` while only ever `makedirs`-ing the
    SUBFOLDER part (`server.py` ~400-420) — so the directory implied by the
    FILENAME never exists and the write dies with `FileNotFoundError:
    ...\Input\Eric\IMG_1865.PNG`, a 500. `basenameForUpload` strips BOTH
    separators (a Windows client against a POSIX server, and the reverse,
    are both normal here) and `append`'s third argument overrides the
    transmitted name. Same-basename collisions across different subfolders
    are fine — core auto-suffixes `name (1).ext`. Verified on the rig: a
    path-carrying name 500s without the override and 200s with it.
  - **Button order: the two ADD buttons, then Clear** (owner ask
    2026-07-29). Destructive action last, the same reasoning §6.3's
    controller stack already follows. Paint order only — all three carry
    `serialize = false`, so `widgets_values` and every saved workflow are
    untouched by the move.
  - **Silent-skip detection:** `/add` fails SOFT (HTTP 200, buffer
    unchanged) on an unreadable source — pinned in
    `tests/test_routes_image_grid.py` — so the runner counts a response
    whose `images.length` didn't grow as `skipped`, seeding the baseline
    from the displayed buffer length (0 for a fresh/empty display).
  - **The `v=<generation>` cache token, replacing `rand=`:** buffer frames
    are append-only while a buffer lives, BUT `clear()` is an `rmtree` and
    `_next_frame_filename` restarts from the highest EXISTING frame — so
    after Clear, `0001.png` is REUSED with different pixels (pinned in
    `tests/test_image_grid_store.py`). Fully-stable URLs would show stale
    cached frames after Clear; per-render `rand=` defeated the cache on
    every repaint. `store.buffer_generation(uuid)` (manifest mtime, ms) now
    rides every `/add` and `/list` response as `generation`; the frontend
    threads the last-seen value per node into every URL as `v=` — stable
    within a generation, fresh across anything that can reuse a name.
  - **Compressed thumbnails without degrading Copy:**
    `imageUrlForRef(ref, {preview, epoch})` appends `preview=webp;80`
    (core's `/view?preview=` re-encodes the FULL-resolution frame — `Image.open` + `img.save(webp)`, NO resize — so since v0.69.0 display thumbnails come from `GET /eps_image_grid/frame?preview=` instead; `imageUrlForRef(…, {preview:true})` survives only as the one-shot degrade target) for DISPLAY only.
    Pixel-consuming paths (Copy image, clipspace) derive a FULL-RES URL
    from the REF (`node.images[index]`, index-aligned with `imgs`), never
    from an on-screen `.src` — a preview `.src` would otherwise silently
    put degraded webp pixels on the clipboard. Param order is fixed
    (identity → preview → v) so `refFromImageSrc` parses either shape.
- **Delete one tile (2026-07-29, owner ask — "you get a duplicate image and
  then the grid is useless and you have to start fresh"; this un-deferred
  the bulk-add roadmap's M5 on its own stated revisit condition):**
  right-click a hovered/focused tile → **Delete this image**, on the same
  `getExtraMenuOptions` surface as Copy image (its own wrap function, the
  one-wrap-per-feature pattern). The ref is derived from
  `node.images[idx]` (never `.src`) and captured at menu-BUILD time, so
  the frame named is provably the one deleted even if the buffer refreshes
  while the menu is open. Backend: `POST /eps_image_grid/remove`
  `{uuid, filename}` → the whole remaining buffer + `generation`, same
  soft-fail conventions as `/add` (`store.remove_frame`: unknown filename
  = no-op; the frame FILE is deleted best-effort but the MANIFEST is the
  truth; numbering stays one-past-highest-EXISTING so a deleted middle
  name is never reused). No confirm dialog, deliberately: frames are this
  store's OWN re-encoded PNGs — deleting one never touches the user's
  original upload under `input/` (verified end-to-end in the store before
  shipping). Refused with a toast while a bulk batch is running (added
  when the manifest read-modify-write was unlocked; the store now locks
  it, "Concurrency" below). A focused-tile delete returns
  to grid view via `setNodeImagesFromRefs`' existing changed-content path.
- **PIL `SyntaxError` is part of the soft-fail catch (2026-07-29):**
  `PngImagePlugin` raises a PLAIN `SyntaxError` — not an
  OSError/ValueError subclass — on a truncated/corrupt PNG, which let a
  corrupt upload 500 the `/add` route despite `append_uploaded_image`'s
  "never raises" contract (found live, pinned by a corrupt-PNG test). Both
  that catch and `read_all_as_tensors`' per-frame skip now include it.
- **Drop-to-add (2026-07-22, owner ask):** dropping onto the node adds to
  the buffer and pre-empts core's "load workflow from dropped image"
  (core's own drop handler early-returns when a node's `onDragDrop`
  resolves truthy). Handles, in order: real OS files (Finder/Explorer →
  upload + add), the assets-panel drag payload
  (`application/x-comfy-asset-info` JSON — a server-side ref, added with NO
  upload; the panel never carries real File objects), and a same-origin
  `text/uri-list` fallback. Non-image drops return false so core's normal
  behavior (e.g. workflow load) still applies.
- **Mac / insecure-context fixes (owner reports 2026-07-21, both fail ONLY on
  his Mac; ComfyUI runs on his Windows PC and the Mac views it over
  `http://<pc-ip>` — plain http, so `window.isSecureContext === false`
  there):**
  - **"Copy Image" missing on the Mac (only "Copy (Clipspace)" shows).** Core's
    OS-clipboard copy uses `navigator.clipboard.write([ClipboardItem])`, which
    is `[SecureContext]`-gated — `ClipboardItem` is `undefined` on insecure
    origins, so core omits its own menu item; "Copy (Clipspace)" survives
    because it never touches the Clipboard API. This is a BROWSER security
    boundary, not fixable — you cannot put a binary image on the OS clipboard
    from insecure http. The node adds its OWN "Copy image" item that does the
    real OS copy when a secure context exists, and otherwise DEGRADES: copies
    the image's `/view` URL as text (`execCommand('copy')`, no secure-context
    requirement) + opens it in a new tab (for the browser's native Copy Image)
    + a toast explaining. "Copy (Clipspace)" stays the identical-everywhere
    path. The wrap of `getExtraMenuOptions` is per-instance (guard flag), the
    same idiom as `installPasteFiles`.
  - **Undo "clears" the grid on the Mac (fine on the PC).** `setNodeImagesFromRefs`
    sets each `Image.src` and every caller repaints ONCE, immediately —
    before the `/view` images finish loading over the LAN. Litegraph only
    repaints a layer whose dirty flag is set, so an image that arrives after
    that one repaint never shows until something else dirties the canvas. Fix
    = litegraph's own `loadImage()` idiom: each image's `onload` calls
    `setDirtyCanvas(true, true)`, so the slowest image still gets a final
    correct paint. Correct for any client; only a slow/remote one shows the bug.
- **Milestones:** M1 = collect/emit + buffer + fan-out + free grid + Clear +
  identity/dedup; M2 = copy/paste (both targets) + Ctrl+V add; M3 = buffer
  management (per-image remove — SHIPPED as "Delete one tile" above,
  2026-07-29; count, reorder, batch-count guard still open). No cap in
  v1. No module-scope torch/ComfyUI import (lazy inside functions).

**Nested subgraphs (v1.2.0, owner ask 2026-10-03, §7.10).** Every cross-node
read the grid does walks the whole workflow, subgraphs included. The
uuid-collision check and the settled-collision sweep see a grid pasted into,
out of, or between subgraphs; the sweep ranks duplicates by execution path id
(`comparePathIds`: `3` < `3:2` < `10`; a root id outranks a nested one with
the same head) and a nested duplicate's log line names its path. One subgraph
definition instantiated by several SubgraphNodes shows the same grid object
under several path ids; that is one grid with one buffer, never its own
sibling. The post-run refresh keys `progress_state` by the flattened path id
(`"3:2"`), and its finished-run memory is per node and per path, so two
instances of a definition cannot mask each other; a node refreshes once per
event. The focus-clobber store fix writes
`app.nodeOutputs["<subgraph uuid>:<node id>"]` for a grid inside a subgraph
(core's `NodeLocatorId`, proven from the 1.52.7 source), and still leaves the
store alone when the key cannot be proven. In Collect only, the dim follows each
output wire across a subgraph boundary into the continuation link in the other
graph's table (tracked by link OBJECT — link ids repeat across graphs), with
the same exact restore and ownership tag; a link inside a definition shared by
several instances is left undimmed (one object carrying a different feed per
instance — a missed cosmetic dim, never a false one), and a wire added inside
a subgraph later is picked up on the next trigger. Clear and drop repaint
through the node's own graph, since core detaches the root canvas while a
subgraph is on screen.

**Concurrency: one lock per grid (v0.107.0; 2026-09-13 release review #2).** Every store
mutator holds a per-grid `threading.RLock` across its whole read-manifest -> allocate-name ->
write -> commit-manifest sequence: `append_batch`, `append_uploaded_image`, `remove_frame`,
`clear` and `clone_buffer`. The lock is keyed on the buffer directory after `realpath` and
`normcase`.

Before this, two writers to the same grid could both read the same manifest and both
allocate `0001.png`. One image vanished while both callers reported success. The frontend
serialised only its OWN `/add` calls, so a workflow run collecting while the browser pasted,
removed, cleared or cloned into the same grid still raced.

- **Lock type.** A `threading` lock, never `asyncio.Lock`, because `append_batch` runs on the
  prompt-executor thread and the routes run on `to_thread` workers; neither is on the loop.
- **Clone.** `clone_buffer` locks source and destination in sorted-key order, so opposite
  clones cannot deadlock, and a grid cloned onto itself takes one lock. It must hold the
  destination lock because it REPLACES the destination manifest.
- **Readers stay lock-free.** `os.replace` makes each manifest swap atomic. Thumbnails are
  idempotent derived files.
- **Different grids never wait on each other.**
- **The mtime display cache has its own small lock.** A lock-free get-then-`move_to_end`
  could raise `KeyError` when a write on another thread invalidated the same uuid between
  the two calls.

Cross-PROCESS writers (two servers sharing one output dir) are out of scope: grid buffers
live in each server's own output directory.

## §6.7 `EPSFrameSaver` (display: "EPS Frame Saver") — video frame picker

**Typing a frame number could be overwritten out from under the user (§7.9,
tab-switch sweep 2026-08-31).** The visible frame `<input>` was written
unconditionally by every repaint path (`commitFrame`/`refreshFrameUi`) —
including ones with no idea a live edit is in progress: a probe landing
mid-edit (`clampFrameToProbeBounds`), a `loadedmetadata`/gating resync, or
worst of all ongoing playback (`syncFrameFromPlayback`, which calls this many
times a SECOND while a video plays). A user who clicked into the box and
started typing a jump-to frame would see their own keystrokes overwritten
within a fraction of a second. `setFrameInputElValue` is the fix: skip the
DOM write while `state.frameInputEl` is `document.activeElement`, mirroring
notebook.js's `restoreDraftIntoEditor` guard (§7.9) exactly. The user's OWN
commit (`commitFrameInputValue`, reached from the 'change' listener and from
the Enter-key handler while the field is STILL focused, before its own
`blur()`) is deliberately exempt from this same guard — it isn't a competing
repaint, it IS the edit landing, so it force-writes the clamped/normalized
result (e.g. a typed `9999` clamped down to the last frame) back onto the
field immediately rather than waiting for a blur that hasn't happened yet.

**v0.68.1 audit round:** `fullResync` is change-guarded — `sourceKeyOf`
(wire kind/ref, trimmed path, remote verdict) must differ before the
`<video>` is reloaded and the file re-probed (it used to reload + probe on
EVERY connection event, output rewires included, every configure, attach
and gating flip — K links = K+4 probes per workflow load); `configure()`'s
per-link replay is skipped via `state.restoring`; `applyGating` reloads only
when the verdict changes the picture; a deliberate Browse/paste pick still
reloads (the §7.2 re-pick rule). Backend: `IS_CHANGED` = the file's
mtime+size+frame (the node had none — with an unchanged path core served
run 1's frame forever after the file was re-rendered; NaN when a `video`
tensor is wired); `/eps_frame_saver/probe` runs `probe()` in a worker
thread (its worst tier decodes the whole file and blocked every other
route) and both routes check the loopback gate BEFORE resolving or
stat'ing a caller-supplied path.

Owner ask 2026-07-21 ("a load-video node; pick a frame by play/pause/step/
type; output that frame + w/h; see total frames"). Research:
`research/` feasibility scan 2026-07-21. NON-lora node in `eps_image/`,
category "EPSNodes". Class id `EPSFrameSaver` frozen once shipped (§8).
Owner decisions locked: **PATH source (Browse a file, NEVER copy to input)**;
single-frame output (NOT a list); "close-enough preview, EXACT on output".

- **Inputs/widgets:** `video_path` STRING (the video file, chosen via a
  Browse dialog reusing the pack's `fs/list` fs-browse standard with a VIDEO
  ext allowlist — `.mp4,.mov,.webm,.mkv,.avi,...`); `frame` INT (the selected
  frame index, default 0, driven by the player + serialized so it round-trips
  and reaches `execute()`). Host-only Browse (hidden on a remote browser, like
  the notebook/premiere pickers). No IMAGE input.
- **Optional `video` INPUT (v0.60.0, owner ask 2026-08-09: "if there is
  already a video in a workflow a user wants to extract a frame from, they
  can easily").** An optional `VIDEO`-typed input socket — additive and
  §8-safe exactly like v0.46.0's `vae` (inputs resolve by NAME). WIRED
  WINS: when connected, `video_path` is ignored entirely (an explicit wire
  beats a stale widget) and the no-video error names both options.
  Extraction opens the `VideoInput`'s own `get_stream_source()` — a path
  or a file-like, both exactly what `av.open` takes, so a file-backed
  `VideoFromFile` costs nothing extra and an in-memory video decodes from
  its buffer — honors `get_active_trim_window()` when the object has one
  (frame N of a trimmed video counts from the trim start and clamps inside
  the window, so a `VideoSlice` output frames as the user sees it), and
  falls back to `save_to()` into a temp file for foreign "VIDEO" objects
  lacking that API (deleted in `finally`; logged); an object with neither
  method fails with a ValueError naming its type. IMAGE-batch "videos" are
  deliberately NOT accepted — core's `ImageFromBatch` already picks a
  frame from a batch; this input is for genuine VIDEO objects, which
  nothing in core frame-picks interactively.
- **The player when `video` is wired:** an upstream core `LoadVideo`
  (followed through reroutes) is statically knowable from its `file`
  widget, so the scrubber works EXACTLY as for a browsed path via the
  routes' `input_ref` mode below — including from a REMOTE browser (the
  file is in ComfyUI's input dir, which core's own `/view` already exposes
  to every viewer, so §2's arbitrary-file-read rationale does not apply
  to this mode). Any OTHER wired source (a generated/derived video —
  unknowable before the graph runs) degrades honestly: the overlay says
  the video arrives from the wire at run time, the frame FIELD stays live
  (a typed frame number still selects; extraction clamps past-the-end per
  the existing rule), and the path bar names the upstream node.
  Unwiring returns to path mode; both the wire state and gating re-derive
  through the same `fullResync` every restore hook already uses.
- **Routes `input_ref` mode (v0.60.0):** `probe`/`stream` both accept
  `?input_ref=<annotated input filename>` as an alternative to `?path=`,
  resolved via `folder_paths.get_annotated_filepath` after
  `exists_annotated_filepath` — the EXACT validation core's `LoadVideo`
  applies to the same value — with the extension allowlist still
  enforced. `input_ref` mode is deliberately NOT loopback-gated (the
  `/view` exposure-equivalence above); `path` mode keeps its
  unconditional loopback gate, unchanged. Missing `folder_paths` (a
  non-ComfyUI process) ⇒ 400, not a crash; both params at once ⇒ 400.
  **Containment (2026-11-13 audit):** `get_annotated_filepath` is a plain
  `os.path.join`, so an ABSOLUTE `input_ref` replaced the input folder
  outright and, this mode being LAN-reachable, let a peer stream any video
  on the host; the resolved path must now sit inside core's input, output
  or temp directory (the same fence core's `/view` applies) ⇒ else 400.
- **Outputs:** `image` (IMAGE, a single `[1,H,W,C]` float32 0..1),
  `width` (INT), `height` (INT). **NO `OUTPUT_IS_LIST`** — plain single
  outputs (matches `PremiereShotFrame`). Multi-frame = a future sibling node.
- **Backend extract:** lazy `import av`/`torch` inside the function (av is a
  hard ComfyUI dep, but keep the module import-clean per pack convention);
  MIRROR the sibling `comfyui-premiere-bridge/cprb/frame_extract.py` recipe
  (Eric's own MIT: `frame_index/fps → target_seconds`, `container.seek`
  keyframe + decode-forward to the first frame at/after target, keep the last
  frame if the stream ends; `frame.to_ndarray('rgb24')`/255 → `[1,H,W,C]`).
  A missing/unreadable path → clean `ValueError` naming the path, never a raw
  ffmpeg traceback. width/height from `stream.width/height`.
- **Probe route** `GET /eps_frame_saver/probe?path=` → `{fps, frame_count,
  width, height, duration}` — loopback-only + path-validated (the pack's
  `is_local` gate + ext allowlist, NOT VHS's permissive default). Frame count
  via the trustworthy cascade (mirror ComfyUI core `video_types.py`:
  `stream.frames>0` → `duration*rate` estimate → decode-count last resort);
  fps via `stream.average_rate`. The frontend calls this on path-set to drive
  the counter + frame-input bounds.
- **Stream route** `GET /eps_frame_saver/stream?path=` → `web.FileResponse(
  path)` (aiohttp gives Range/206 seek support for free → smooth `<video>`
  scrubbing on browser-native codecs), loopback-only + path-validated. This
  is the `<video>` element's `src`. Exotic codecs the browser can't decode →
  the player degrades to backend-extracted still-frame scrubbing (a frame
  route or reuse the probe/extract path); the OUTPUT extraction is exact
  regardless. Both routes on `PromptServer.instance.routes`.
- **Frontend player** (DOM widget, notebook/premiere fill-height + fixed-bar
  sizing patterns): a `<video>` for smooth play/pause/loop preview + a control
  strip — in order: jump-to-start, step −5, step −1, play/pause (kept in the
  MIDDLE so the strip reads symmetrically and the long-shipped control never
  moves), step +1, step +5, a bounded `frame` number input, and a live
  "Frame X / N" counter. The four step buttons **press-and-hold to
  auto-repeat** (~400ms before the first repeat, then ~90ms per step) so a
  held button scrubs the timeline; jump-to-start is idempotent and
  deliberately has no repeat. Every trigger — click, press, repeat tick —
  goes through the SAME clamp as a single click, and a repeat that reaches
  frame 0 or the last frame stops rather than spinning. The repeat is torn
  down on pointerup/pointercancel/pointerleave, window blur (Cmd/Alt-Tab
  away mid-hold), and `onRemoved`. Six buttons plus the field and counter set
  this node's width floor (`MIN_NODE_WIDTH`, §7.2's no-hard-coded-px rule);
  the counter is the element that gives way when the node is at that floor.
  **The video's size is a badge on the preview (v0.110.26, owner ask:
  "right now you have to generate an image first to calculate the size").**
  The probe that feeds the counter already carries the stream's `width` /
  `height`, the same numbers the outputs return; they used to be visible
  only in the counter's hover title, and the counter is the element that
  shrinks away. `videoSizeLabel(probe)` (pure, `W × H` or `''`) is shown
  in `.epsfs-size`, absolutely positioned in the preview's corner so it
  changes no widget height and no width floor, and stays readable over the
  overlay (a codec the browser cannot play still has a probed size).
  `setProbe(state, probe)` is the ONE write of `state.probe` and sets the
  badge with it, so a new path or a failed probe can never leave an old size
  on screen. An opaque wired source has no probe, so no badge.
  **A wired Load Video's `file` widget is watched (v0.110.26, adversarial
  review of the badge).** The source tuple includes the upstream `file`
  value, but nothing re-derived it when that widget changed with no wire
  moving, so preview, counter and size described the old file while Run
  used the new one. `resolveWiredVideo(node, fileWidgets)` now also hands back
  every upstream Load Video `file` widget its nested walk read (for one with
  no file yet, too; kept out of the answer and of `sourceKeyOf`), and
  `fullResync` gives each to `watchUpstreamFile`: the
  widget's `callback` is chained ONCE (`chainHook`, so Load Video's own
  callback and its return value are untouched) and re-runs `fullResync` for
  every Frame Saver registered on it. The source-key compare makes an
  unchanged pick free; a watcher whose node is gone, or is no longer fed by
  that widget, drops out at the next change
  (`tests/test_frame_saver_wired_source_js.py`).
  All of it driven by
  `currentTime = frame/fps` against the PROBED fps/frame_count (the LNL /
  core / cprb split: preview approximate, run-time extraction authoritative).
  Selecting/stepping writes the `frame` INT widget. Clean-room — do NOT copy
  GPL VHS/LNL code (this pack is MIT); reimplement the pattern.
- **Paste a video PATH onto the node (owner ask 2026-07-21; he chose
  file-path paste over file-upload, keeping the no-copy design):** a
  per-instance, capture-phase `document` `paste` listener that fires only when
  THIS Frame Saver is the SOLE selected node and no text field is focused
  (so the Browse dialog's own path input and the frame box keep native paste).
  It reads `event.clipboardData.getData('text')` — the paste EVENT, never
  `navigator.clipboard.readText()`, so it works in the same insecure context
  (Mac-over-`http://<pc-ip>`) that gates the Image Grid's Copy (§6.6). The text
  is cleaned to an absolute path (first non-empty line; one pair of wrapping
  `"`/`'` stripped — Explorer "Copy as path"/shells; `file://` decoded to a
  plain/UNC path; length-capped) and, if path-shaped, routed through the SAME
  `chooseVideoPath()` the Browse picker uses (writes `video_path` →
  probe → `<video>` → counter). Non-path text is left un-consumed (workflow-JSON
  paste still reaches core); a clearly non-video extension is rejected with a
  toast WITHOUT clobbering the loaded path (the probe stays the real
  validator); a remote viewer sets the path like a workflow-loaded one (Browse
  is hidden, the host-only overlay shows, Run still extracts). Capture-phase
  registration is what lets an accepted path pre-empt core's own bubble-phase
  paste handler. Verified live: pasting a clip path loaded it (counter "Frame 0
  / 16", `<video>` src set); a `.txt` path was rejected, clip unchanged.
- **Deferred:** multi-frame (sibling node), transcode-for-exotic-codecs,
  in/out range. VFR sources: the frame↔time arithmetic is approximate for the
  counter (shared limitation of all prior art); output still lands on a real
  frame. No module-scope torch/av/ComfyUI import.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03, §7.10).** The `video` wire is
followed across subgraph boundaries. A core LoadVideo inside a subgraph, one
outside feeding a subgraph input the saver reads, and reroutes straddling the
boundary all resolve to `input_ref` and preview. A non-LoadVideo source across
a boundary is `opaque`, titled with its subgraph trail (`Subgraph name › Node
title`). When instances of a shared definition are fed different videos the
answer is `opaque` ("(several sources)"); agreeing instances resolve as one. A
LoadVideo whose `file` socket is fed from its subgraph's input (a promoted
widget) is `opaque`, because the host holds the live value. The 32-hop guard and
`(reroute loop)` are unchanged.

### §6.8 `LoraLibrarySweep` (display: "EPS LoRA Iterator") — strength iterator

**v0.68.1 audit round:** one lora file load per file per `sweep()` —
`_apply_stack` takes an optional per-call `lora_cache` (path → state
dict) and the Iterator passes one dict across its whole plan; it used to
`load_torch_file` every row of every plan entry (N loras × S steps × N
rows = N²·S loads for a plan that needs N). Callers that pass no cache
keep the one-shot behavior (Apply Set / Picker apply once anyway).

Display name renamed from "EPS LoRA Sweep" in v0.48.4 (owner ask
2026-08-02: the two sweep-named nodes do different jobs — this one
GENERATES a strength iteration). Display-only: the class id is frozen
(§8), saved workflows are untouched, and a node saved under the old name
keeps showing its saved title (litegraph restores `info.title` verbatim —
the §6.12-family lesson).

Roadmap: `research/roadmap-eps-lora-sweep.md` (M1 = this section). Lives in
`lora_library/` (a lora-family feature, unlike the `eps_image/` non-lora
nodes just above), category "EPSNodes". Class id `LoraLibrarySweep` frozen
once shipped (§8). Genuinely uncovered per research (`r1-market.md`): no
MIT-clean node anywhere combines a real min/max/increment range sweep with
per-activated-lora fan-out and filename-safe labeling in one place.

**ONE node, not a producer+applier pair** (roadmap "Architecture decision:
ONE node", 2026-07-22): it applies internally, reusing
`LoraLibraryApplySet._apply_stack` (§6.2) rather than emitting swept stacks
for a separate standalone `LORA_STACK` applier — the owner's use case never
needs a stack outside sweeping, so a second node would only be one more
thing to wire with no benefit; see the roadmap for the full tradeoff.

- **Inputs:** `model` (MODEL, required) + `lora_stack` (LORA_STACK, required
  — wire in any producer's output, most commonly EPS Apply LoRA Set's own
  `lora_stack`; "activated" = however many rows the wired stack already
  contains, since a producer like EPS Apply LoRA Set already excludes its own
  disabled rows), plus `clip` (CLIP, **OPTIONAL** — owner ask 2026-07-22).
  `model` is required because a lora *tester* needs a model to patch (no
  pure-stack-source mode). `clip` is NOT required: many models neither
  require nor ship a text-encoder CLIP, so an unwired `clip` means each step
  patches the MODEL only — `_apply_stack` → `comfy.sd.load_lora_for_models`
  already tolerates `clip=None` (patches only the wired side, exactly core's
  `LoraLoaderModelOnly`; the lora's clip-side weights, if any, are skipped),
  and the `clip` OUTPUT then passes through `None`. (Original M1 made both
  required, lumping `clip` in with `model`; there was never a clip-specific
  reason — corrected to optional.)
- **Widgets:** `min` / `max` (FLOAT, default 0.0/1.0, range −10.0..10.0,
  step 0.05), `increment` (FLOAT, default 0.1, range 0.01..10.0, step
  0.01), `mode` (COMBO: `Each lora independently` default / `All
  together`).
- **Outputs:** `RETURN_TYPES=("MODEL","CLIP","STRING")`,
  `RETURN_NAMES=("model","clip","label")`, all three declared
  `OUTPUT_IS_LIST=(True,True,True)` — the node produces the WHOLE list up
  front (not a per-widget list-conversion trick); downstream (KSampler →
  VAEDecode → SaveImage, none of which declare `INPUT_IS_LIST`) then fans
  out via ComfyUI's own list execution, running once per planned step —
  the same Prompt-Notebook/`EPSSwitcher` fan-out mechanic (§6.1/§6.4), not
  the "wire a list into a widget" pattern.
- **Step math (fencepost/precision — `build_sweep_plan`'s `_step_values`
  helper):** `n = max(1, round((max-min)/increment) + 1)` when
  `increment > 0` and `max >= min`, else a degenerate single step at `min`
  (covers a non-positive increment, `max < min`, and `min == max` alike —
  the last reaches the same single-value result through the ordinary
  formula, since `max >= min` already holds when they're equal). Both ends
  are INCLUSIVE: `0.0 → 1.0 @ 0.1` is **11** steps, not 10. `max` is a
  documented CEILING target, not a hard clamp, when the range doesn't
  divide evenly — the step count rounds to the NEAREST fit. Every value is
  computed FRESH from its index (`min + i*increment`, then rounded to
  `increment`'s own decimal precision), never accumulated — accumulating
  `+= increment` across many steps compounds binary-float error
  (`0.30000000000000004`-style dirt); computing fresh plus a trailing
  `round()` keeps every fencepost value exact for any sanely-dialed-in
  increment.
- **Mode "Each lora independently" (default):** for every row in
  `lora_stack`, sweep THAT row's strength across every step while every
  OTHER row holds its own configured `strength_model`/`strength_clip`
  unchanged. `n_loras × n_steps` runs total. A row whose stored
  `strength_model`/`strength_clip` differ is swept on BOTH sides to the
  same value (locked default — one knob, one mental model, matching what
  the label then shows; revisit only on feedback).
- **Mode "All together":** every row in `lora_stack` moves to the SAME
  swept value at once, one run per step. `n_steps` runs total, independent
  of how many loras are in the stack (including zero — see the empty-stack
  note below).
- **Label** (`_sweep_label`): `<lora>_<value>` naming ONLY the lora being
  swept and its value — e.g. `my_great_lora_0.5`. In "Each lora
  independently" that's the swept row's stem; in "All together" it's the lone
  lora's stem (1-lora stack) or `all` (≥2 loras, e.g. `all_0.5`). The value
  is formatted to a CONSTANT number of decimals (the increment's own
  precision, `_decimal_places`) so a sweep's filenames line up and sort
  (`my_great_lora_0.0` … `my_great_lora_1.0` for a 0.1 sweep), not the ragged
  `_0`/`_0.5`/`_1` a `%g` format gives at round-number endpoints.
  Deliberately NOT `nodes_sets._loras_text(swept_stack)` (owner ask
  2026-07-22): that dumps the WHOLE stack — every HELD lora too, space-joined
  (`detailer_0.3 grain_0.8`) — which buries the one value under test among
  constants; right for EPS Apply LoRA Set's static `loras_text` (§6.2), wrong for
  a per-run sweep filename. Filename-safe; wire straight into a `SaveImage`
  `filename_prefix`.
- **Empty-stack passthrough:** an empty `lora_stack` in "Each lora
  independently" mode has zero rows to iterate, so the plan would otherwise
  contain literally ZERO entries — not merely uninteresting: an empty
  `OUTPUT_IS_LIST` list actively crashes ComfyUI's own list fan-out
  (`execution.py`'s `slice_dict` indexes the LAST element of each list
  input; an empty list has none) the moment this node's output feeds any
  downstream node that also has an ordinary, non-list input — the exact
  lesson already learned for `EPSSwitcher`'s all-off case and
  `EPSImageGrid`'s empty buffer (§6.4/§6.6). THERE the fix is an
  `ExecutionBlocker` (deliberately skip downstream); HERE a base-model
  passthrough is more useful than a block — nothing about the inputs is
  wrong, there's just nothing to sweep — so the node instead emits a
  SINGLE sentinel run: unpatched `model`/`clip` and the label `(no loras to
  sweep)`. (An empty stack in "All together" mode does NOT hit this guard
  — it still emits `n_steps` passthrough-shaped runs, since there is
  always at least one step value regardless of the stack; each just carries
  an empty label.)
- **Weight patching:** `m, c = LoraLibraryApplySet._apply_stack(context,
  model, clip, swept_stack)` per planned step — the exact staticmethod §6.2
  uses, proven to match ComfyUI's own `LoraLoader` to zero floating-point
  diff by `tests/test_nodes_sets_weight_math.py`; this node never
  reimplements weight patching. `_apply_stack` clones a fresh patcher per
  call, so the N produced models/clips are fully independent of each other
  — and cheaply so: a `ModelPatcher` is a patch-list over a shared base,
  not a weight copy, so actual weight materialization stays lazy until
  sample time. Producing N patched models up front is not N times the
  VRAM.
- **No context configured** (node probed before `__init__.py`'s
  `set_context` loop has run): a single passthrough run — unpatched
  `model`/`clip`, label `(no context configured)` — mirroring
  `LoraLibraryApplySet.apply`'s own no-context posture (§6.2), logged as a
  warning.
- **Caching:** no `IS_CHANGED` override. Unlike EPS Apply LoRA Set, this node
  reads no file off disk — `lora_stack` is an ordinary hashed INPUT (the
  upstream producer re-executes on its own file change, not this node), so
  ComfyUI's default input-hash caching over the three widgets plus the
  three wired inputs is already correct. No `VALIDATE_INPUTS` either:
  `mode`'s COMBO is static (two hardcoded options), not a dynamic
  set-of-names list like EPS Apply LoRA Set's `set`.
- **Caveats (surfaced in the node's `DESCRIPTION`):** a scalar seed wired
  downstream repeats IDENTICALLY across every fanned run — the core
  list-zip mechanic (§6.4's same caveat) — which is exactly right for a
  clean strength A/B, not a bug; wire an explicit per-run seed list instead
  for per-run variation. Changing ANY widget here (even just `mode`)
  re-renders the WHOLE sweep on the next queue — caching is all-or-nothing
  per node, never per swept step. `min`/`max` apply UNCLAMPED (−10..10) —
  deliberate over/under-strength testing is allowed.

### §6.9 `EPSCrossProduct` — REMOVED in v0.50.0 (tombstone)

**Deleted outright at the owner's explicit direction, 2026-08-03** ("Delete
the old cross product node. I will remove from old workflows - I would
rather replace with the new one") — a deliberate, owner-authorized §8
exception, the pack's first. The node's every-image-×-every-text cross
lives on verbatim as §6.10's `pair_mode: multiply` (image-major order,
names aligned per TEXT, short name lists padded with `""` — pinned by the
inline golden-parity test in `tests/test_cross_sweep.py`). Workflows still
containing an `EPSCrossProduct` node show ComfyUI's missing-node error
until it is replaced with an EPS Run Multiplier. Rules that survive the
deletion:

- The class id `EPSCrossProduct` is RETIRED, not freed — it must NEVER be
  reused for a different node (a stale saved workflow loading against a
  same-named future node would silently mis-execute).
- History: born 2026-07-23 from the owner's zip-trap report (core list
  execution zips index-by-index and repeats the shorter list's last
  element — `execution.py` `slice_dict`); grew the crossed `names` output
  2026-07-23b. See git history for the removed module
  (`eps_image/nodes_cross.py`) and its tests.

### §6.10 `EPSCrossSweep` (display: "EPS Run Multiplier") — sweep × pairs, organized

**Lazy sweep members (v0.108.0).** `model`, `model_low`, `clip`, `vae`,
`image` and `mask` carry `lazy: True`; `check_lazy_status` requests every
wired one except a slot fed by a statically all-off switcher (§6.4's
consumer-side rule, `nodes_switcher.inputs_fed_by_an_all_off_switcher`), which
is then simply absent -- the unwired path (text-only pairs when it is the
image). `text`, `name`, `label` and `base_folder` stay eager.

**The readout grew a little taller on every tab switch, forever (§7.9,
tab-switch sweep 2026-08-31, reproduced live on the rig).** A Run Multiplier
showing a WRAPPED (grown) readout got measurably taller on every round-trip
through another workflow tab, never shrinking back. Root cause:
`sizeToContent`'s resize math is a DELTA against `state.textHeight`'s
PREVIOUS value — correct within one node's lifetime, since the only thing
that changed the readout's own contribution to `node.size` since the last
pass is the pass itself — but `attach()` builds a brand-new `state` on every
rebuild (§7.9), reseeded to the plain `READOUT_HEIGHT` default regardless of
what `node.size` a restore just repainted. The first pass after a rebuild
therefore diffed the CURRENT (correctly wrapped) message against that fresh
default instead of against what `node.size` already accounted for, double
counting the readout's own height on top of a size that already included it
— exactly the §7.9 "fresh default read as ground truth" shape, just
compounding a node's LAYOUT instead of destroying prompt data. Fixed with
`state.heightBaselined` (seeded `false` in `attach()`'s state literal): the
first size-changing pass for a given `state` only ever GROWS to the
`computeSize()` floor (`node.size[1]` left unmodified, just maxed against the
floor) — never subtracts or adds a delta it has no way to know is accurate —
and only a LATER pass, once `state.textHeight` reflects a change this
function itself made, resumes the ordinary delta-based grow/shrink.

**`run_info` output (v0.70.0, provenance M2):** a ninth, TAIL-APPENDED
output (§8) — one JSON per run, index-aligned with every other output:
`{"format": 1, "token", "node" (this node's execution id), "run", "total",
"steps", "pairs"}` — and since v0.72.0 (M3) `"name"` (this run's pair name;
`null` when `name` is unwired), `"text"` (this run's text) and `"label"`
(this run's sweep label; `null` when `label` is unwired) — EPS Save Image
uses name/text to narrow a multi-select Prompt Notebook to THIS run's entry. Wire it into §6.14 EPS Save Image's `run_info` and
every saved file carries a workflow pre-soloed to its run. It has no
backing input, so it is never a dead output; the estimator ignores it.

**v0.68.1 audit round:** the estimator's graph watch is re-verified on every
recompute (§7.5: core's subgraph enter/exit restores `graph.onNodeAdded/
onNodeRemoved` and silently dropped the one-shot wrapper) and a multiplier
inside a subgraph arms its OWN graph from the deferred first recompute;
triggers are onDrawForeground (canvas), onConnectionsChange, the THREE
widget callbacks (`pair_mode`, `sweep_mode`, `solo_run`) and the graph
watch; `estimateRuns` also returns `solo/soloOf/soloOfAtLeast`. Backend:
the `model_low` output is a per-run ExecutionBlocker whenever `model_low`
is unwired — it emitted bare `None` in the most common wiring (the four
classic sweep inputs all wired, only `model_low` unwired: the run_blocker
was never built), the exact crash-a-consumer shape §6.9 forbids — and the
v0.51.0 consumed-but-unwired guard now covers slot 7 (`model_low`) too.

**Run tokens + `solo_run` (v0.67.0, provenance M1 — roadmap
`docs/plan/ROADMAP-run-provenance.md`, owner goal: "drop a single image
from a set onto comfyui and recreate just that image"):** every
`save_prefix` FILE component now ends with a run TOKEN built from pure
1-based indices (owner's pinned choice over readable names — short,
collision-free, drift-immune): sweep fragment `m{N}` — plus `_v{M}`
ONLY when vae is an independent axis (`sweep_mode: multiply` with >1
vaes; in aligned mode vae FOLLOWS the model axis, so `m{N}` alone
already pins it) — then the pair fragment: `p{N}` (paired), `i{N}_t{N}`
(pair multiply), `t{N}` (text-only). No sweep wired = pair fragment
alone. Filenames become e.g. `lora_0.5/Portrait_m2_p1_00001_.png` — a
file separated from its folders still names its exact run. **Token
composition is CONTRACT, not cosmetics** (M2 resolves tokens back to
baked workflows); it is pinned byte-exact in both test layers. The new
`solo_run` STRING widget (tail-appended after `sweep_mode`, §8) re-runs
exactly ONE member: paste a token, queue, get that file again — all
outputs collapse to length 1. A token matching NOTHING raises a
ValueError naming the set size and a real example token (a typo must
never burn a queue as a silent 0-run success) — but the EMPTY-set
blocker path still outranks it (a zero-run setup returns blockers
before the solo check, same as always). The §6.10 estimator mirrors
all of this: a solo'd node's `total` IS 1 (so a chained downstream
multiplier counts 1, matching what run() truly emits), the readout
shows `Solo <token> — 1 of N runs` — deliberately warn-painted even
when valid, because solo is a mode you can forget you left on — and a
provably-bad token (grammar or bounds, only when every count is exact;
`≥` floors skip validation rather than risk a lying fail paint) gets
the early error paint. `solo_run` joined the widget-callback recompute
triggers (a token paste changes the count with no rewire).

**Multiply by default + hidden mode combos (v0.66.1, owner: "make both
pair and sweep modes multiply by default. Also hide those two options
and make a setting in properties to make them visible. There are rare
occasions when you would want them to be anything but multiply."):**
`pair_mode` and `sweep_mode` both default to `multiply` — INPUT_TYPES
default, `run()`'s python fallback, AND the §6.10 estimator's
missing-value read all agree. **Accepted compat cost, explicit:** a
workflow saved BEFORE a mode widget existed now loads as multiply, not
paired/aligned (a save carrying an explicit value is untouched —
positional restore wins; every bundled example carries explicit
values). The aligned-only same-origin guard means an old
one-checkpoint-switcher wiring now fails LOUDLY with the actionable
"use sweep_mode aligned" message rather than mispairing. The two combos
are HIDDEN by default (both §7.5 flags — canvas `widget.hidden`, Vue
`options.hidden`; the widgets stay in `node.widgets`, so §8's
positional `widgets_values` contract is untouched), revealed by the
`Show mode options` node property.

**`model_low` (v0.66.0, WAN pairing):** an optional input + tail output
WELDED to the model axis — it is a MEMBER of the aligned
model/clip/label group (never an axis of its own), so run counts are
untouched: equal length pairs 1:1 by the same index, length 1
broadcasts, a wired-but-empty list collapses the node, and a
disagreement fails the queue naming `model_low` through the existing
v0.49.1 error. In `sweep_mode: multiply` the pair stays welded while
`vae` crosses against it (each vae runs the SAME high+low pair), and
the multiply-mode same-origin guard covers it. The `model_low` output
column indexes exactly like `model`'s; unwired it emits the standard
per-run blocker. The §6.10 run-count readout mirrors all of this —
`model_low` participates in zero-collapse/agreement and never changes
the number (rig-verified: 2 models + 2 lows reads "2 sweep steps").

**`mask` (§6.4 masks round):** an optional `MASK` input WELDED to `image`
(model_low's posture on the pair side) plus a TAIL-APPENDED `mask` output
at slot 9, after `run_info` (`RETURN_TYPES` ends `"STRING", "MASK"`,
`OUTPUT_IS_LIST` is ten `True`s). Why it exists: this node's `image`
output is LONGER than the Switcher's list (images × texts × steps), so a
`masks` wire run AROUND it would be zipped against the wrong images by
core's repeat-last rule — the mask has to ride through here with its
image. Never an axis, never a run-count change: each run's `mask` is the
mask of that run's IMAGE, by the pair row's image index, in `pair_mode`
multiply AND paired, through every sweep crossing and the `solo_run`
filter. Lengths: equal to `image` pairs by index, length 1 broadcasts,
anything else (a wired-but-empty mask included) raises a `ValueError`
naming both counts; `mask` wired with `image` unwired (text-only) is the
same loud error. The v0.51.0 consumed-but-unwired guard covers slot 9;
slot 8 (`run_info`) has no backing input and is never dead. Unwired,
`mask` emits the per-run blocker — `mask_wired` joined the `run_blocker`
construction condition, the exact gap the model_low audit found. The
whole-node blocker path is `RETURN_NAMES`-derived and needed no change.
The §6.10 estimator counts `mask` like `name` (a consumed member:
zero/blocked/atLeast/error propagate, it never enters the pair math),
paints "mask and image disagree: image=N vs mask=M" when both counts are
exact and M is neither 1 nor N, paints "mask is wired but image is not",
reads an Image Switcher's slot 1 (`masks`) as known-blocked while its
`pass_masks` is off (the backend's one-blocker output) and as slot 0's
count otherwise, and covers slot 9 in the chained dead-output map.
Pinned by `tests/test_cross_sweep.py::TestMaskWeldedToImage` and the
mask cases in `tests/test_cross_sweep_js.py`.

Display name renamed from "EPS Cross Sweep" in v0.48.4 (owner ask
2026-08-02; his "EPS Node Multiplier" adjusted to "Run Multiplier" since
it multiplies RUNS, not nodes). Display-only — same class-id/saved-title
caveats as §6.8's note. The class id still contains "Sweep", so
node-search for "sweep" keeps finding both nodes.

NON-lora node in `eps_image/`, category "EPSNodes". Class id `EPSCrossSweep`
frozen once shipped (§8). Owner ask 2026-07-23b: run an EPS LoRA Iterator
across ALL of §6.9's image/text pairs — sweep(11 steps) × pairs(8) must be
88 runs, but wiring both into one sampler ZIPS them (§6.9's core
semantics), yielding 11. This node crosses the two GROUPS while keeping
each internally aligned — a model is only meaningful with ITS clip and
label, so two chained Cross Products cannot express it.

- **Inputs:** only `text` is required (v0.49.0). The sweep group —
  `model` + `clip` + `label` (+ `vae`) — is OPTIONAL, each member
  independently (the same validation-only REQUIRED→OPTIONAL loosening
  `image` went through in v0.46.0; links/prompt inputs resolve by name,
  so saved workflows are untouched): `steps` = min over the WIRED sweep
  lists only, each UNWIRED member's OUTPUT emits one blocker per run, an
  unwired `label` falls back to `step_NN` folders. NO sweep member wired
  = one "null step": the node is then a pure pair multiplier (§6.9's
  job) and `save_prefix` drops the sweep-label level. Pair side: `image`
  optional (unwired = text-only mode) + a `pair_mode` widget (v0.49.0,
  values `paired`/`multiply`, default `paired` until v0.66.1 — `multiply`
  since, see the head of this section — APPENDED after
  `base_folder`, never before: widgets_values restores positionally).
  `paired` = the original contract: image/text arrive index-ALIGNED
  (min-clamped, warned), `name` aligns per PAIR — Cross Product's
  outputs wire in unchanged. `multiply` = §6.9 absorbed: every image ×
  every text, IMAGE-MAJOR in Cross Product's exact emission order,
  `name` aligned per TEXT (Notebook wired straight in). Also optional:
  `name` and the `base_folder` STRING widget (may be empty; `/` allowed
  for nesting). `INPUT_IS_LIST = True` (§6.9's rationale). Sweep-side
  lengths (v0.49.1, owner bug 2026-08-03 — a stale 2-long `label` wire
  silently clamped a 4-model sweep to 2 steps behind a console-only
  warning): length 1 BROADCASTS across the steps (one constant VAE/label
  for the whole sweep is the legitimate common case), and wired lengths
  >1 must AGREE EXACTLY or the QUEUE FAILS — the error names ONLY the
  disagreeing inputs, notes the length-1 ones as broadcasting fine
  (v0.57.0 polish: `clip=1` listed as a suspect distracted from the real
  `model=4` vs `vae=2`), and, when vae is a party to the disagreement,
  points at `sweep_mode: multiply` — a disagreement between fanned sweep
  lists is always a miswire, never something to clamp. Pair-side
  mismatches (paired mode) still warn and use the min. Either side empty
  → the §6.4 `[ExecutionBlocker(None)]` pattern on every output
  (`RETURN_NAMES`-derived: model/clip/image/text/save_prefix/label/vae/
  model_low/run_info/mask). `mask` (optional, MASK) is welded to `image`
  — see the `mask` paragraph at the head of this section.
- **`sweep_mode` (v0.57.0, owner ask 2026-08-09 — "You actually want 4
  models × 2 VAEs (8 runs); each slot corresponding to the same slot is
  not what I'm looking for", straight from hitting the v0.49.1 error with
  a 4-model Model Switcher + 2-VAE VAE Switcher).** A combo appended
  AFTER `pair_mode` (the tail-append law): `aligned` (the DEFAULT until
  v0.66.1 — byte-identical to every workflow saved before it existed;
  `multiply` is the default since, see the head of this section) keeps the
  one-axis zip above; `multiply` splits the sweep side into TWO axes —
  `model`/`clip`/`label` stay one aligned axis (an Iterator's or
  Checkpoint Switcher's members belong together, their >1 lengths must
  still agree among THEMSELVES), and `vae` is an independent axis crossed
  against it. steps = model-axis steps × vaes, MODEL-MAJOR (each model
  loads once and runs every vae before the next model — cache-friendly).
  `save_prefix`'s sweep level becomes `<label>_vaeNN` per combination
  (the vae axis has no label input; it tags by position). A length-1 or
  unwired vae makes `multiply` behave exactly like `aligned`. GUARD: in
  multiply mode a >1 vae wired from the SAME node as any model-axis
  member is a hard error — those lists are index-aligned by construction
  (one entry per checkpoint), and crossing them would pair step i's
  model with step j's vae; the check reads the prompt's own link origins
  and degrades to no-op when the prompt is unreadable, exactly like the
  v0.51.0 guard. Deliberately NOT auto-detected from mismatched lengths:
  equal-length independent axes (2 models × 2 vaes) are indistinguishable
  from an aligned pair, so the semantics are always an explicit choice.
- **Run-count visibility (v0.59.0, owner ask 2026-08-09: "show the number
  of runs it is going to make ... before potentially running something
  that may go overnight and be wrong"). Two layers, estimate + truth:**
  - **On-node readout (`web/eps_image/cross_sweep.js`, pre-queue
    ESTIMATE):** a display-only DOM line (no widget, `serialize: false` —
    nothing enters the workflow file, §8-safe) showing `Runs: N — S sweep
    step(s) × P pair(s)`. **A COMPACT STANDALONE `addDOMWidget` must size
    itself through `computeSize` + `computedHeight` + an explicit
    `element.style.height`** — `getMinHeight`/`getMaxHeight` alone are
    ignored for this shape and the row collapses to ~7px with the text
    clipped (owner report 2026-08-09: "cropped … about 1/3 the space it
    needs"; the same cprb v0.5.0 root cause. The §7.2 notebook/picker
    panels never hit it because they are FILL widgets riding the node's
    spare height). Recomputed from the GRAPH:
    the multiplier's own `pair_mode`/`sweep_mode` widgets plus an
    upstream traversal that knows this pack's fan-out nodes by
    `comfyClass` — the four §6.4/§6.4b switchers (enabled-and-wired
    toggle count), §6.12 Checkpoint Switcher (`selection` length), §6.1
    Notebook (`entry` line count), §6.6 Image Grid (Emit ⇒ its buffer
    count, Collect ⇒ 0, v0.98.0 Collect only ⇒ 0 too — a true known-blocked
    branch, not just a policy floor), §6.8 LoRA Iterator (step math from its own
    widgets; a `per_lora`-style dependence on stack length follows the
    stack wire — §6.13 Picker selection is countable, a §6.2 set file is
    not), §6.5 Resolution (v0.67.1, owner report: "an image grid run
    through a resolution node … the multiplier can't count the images" —
    no INPUT_IS_LIST, so it is MAPPED over its longest list input ×
    max(1, selected presets); a Grid, or a Grid through a switcher, now
    counts through it, and an image-typed output with no backing image
    wired is the known-zero blocker family), a chained §6.10 multiplier
    (recursive, cycle-guarded), and reroutes (followed). A short allow-list of core single-output loaders
    counts as 1. **ANY other class counts too, since v0.68.0 (owner ask
    2026-08-21: "multiple models through a ComfyUI-Krea2T-Enhancer … only
    shows 1")** — `init()` fetches the pack's `GET /eps/list_flags` once
    (`eps_image/routes_list_flags.py`: every loaded class's
    `INPUT_IS_LIST`/`OUTPUT_IS_LIST` — core's `/object_info` exposes only
    the latter, and that missing bit is what separates a mapped node from a
    flattener), the adapter injects them per node, and the estimator
    applies `execution.py`'s own rule: INPUT_IS_LIST false + plain output
    ⇒ MAPPED over its longest list input (exact); INPUT_IS_LIST true +
    plain output ⇒ flattener, exactly 1; OUTPUT_IS_LIST on the consumed
    slot ⇒ unknowable length, `≥`. A late answer recomputes every graph
    (root + subgraphs). Flags absent (route unanswered) ⇒ the old posture:
    it contributes 1 and the readout downgrades to `≥ N`, naming which
    input is unknowable — never false confidence. An aligned-mode length disagreement or a
    multiply-mode same-origin vae paints the line as the ERROR it will
    become at queue time, BEFORE the queue: the owner's v0.57.0 mismatch
    would have been visible on the node. Refresh follows the §6.3
    controller idiom (throttled redraw-driven recompute; a change inside the
    500 ms interval is counted at its end, never dropped) — no polling
    timers of its own, no window listeners (§7.5).
  - **Execution toast (`eps-run-multiplier-count`, the TRUTH):** `run()`
    logs and `send_sync`s `{node, steps, pairs, total}` the moment it
    executes — topologically the first seconds of a queue, long before
    samplers — and the frontend toasts "EPS Run Multiplier: N runs (S
    sweep step(s) × P pair(s))", so even a `≥`-estimated setup states its
    real number while cancelling is still cheap. Same degrade posture as
    §6.6's grid toast (no live server ⇒ log line only); the blocker path
    (nothing to run) announces nothing — it already has its own log.
- **Consumed-but-unwired outputs FAIL the queue (v0.51.0, owner report
  2026-08-03: a txt2img graph consuming the `image` output with no image
  input wired "completes immediately, nothing generated").** The node
  takes the `prompt`/`unique_id` hidden pair (§6.4's exact idiom) and
  scans the prompt for consumers of its own slots; any consumed output
  whose backing input is unwired (model/clip/image/label/vae/model_low/
  mask) raises ONE error naming each such output with per-output guidance
  (image's names the Empty-Latent txt2img path). Unwired AND unconsumed
  outputs keep the silent per-run blockers — they poison nobody. Direct
  callers/tests that pass no prompt get the pre-v0.51.0 behavior
  unchanged.
- **Outputs (all `OUTPUT_IS_LIST`, length steps×pairs):** `model`, `clip`,
  `image`, `text`, `save_prefix`, `label`, then the tail-appended `vae`
  (v0.46.0), `model_low` (v0.66.0), `run_info` (v0.70.0) and `mask` — **STRENGTH-MAJOR** (owner
  decision 2026-07-23b: outer loop = sweep step, so each strength's
  results land together; 11 steps × 8 pairs = 88, and the run count
  multiplies again per lora in the sweep's independent mode — surface the
  math in the DESCRIPTION, the owner manages scale on his side).
- **`save_prefix`** = the organization ask: per-run
  `<base_folder>/<sweep label>/<pair name>` ready for
  `SaveImage.filename_prefix` (core treats `/` as output subfolders) →
  one folder per strength, files named by pair. Components are sanitized
  (path separators/Windows-reserved/control chars → `_`, `..` segments
  dropped, whitespace collapsed); empty pair name falls back to a stable
  `pair_NN`, empty label to `step_NN`.
- A fixed seed repeats across all runs (desired: strength and pair are the
  only moving variables). No `IS_CHANGED` (pure function of inputs). No
  torch/ComfyUI import at module scope (elements are opaque).

- **v0.46.0 — the sweep group gains `vae`, and pairs can be text-only.**
  Both additive and §8-safe:
  - `vae` (optional input, index-aligned with model/clip/label — wire from
    §6.12's Checkpoint Switcher) rides each STEP; the new `vae` output is
    TAIL-APPENDED to `RETURN_TYPES` (outputs are positional; inserting
    mid-tuple would repoint saved workflows' wires). Unwired, the vae
    OUTPUT emits one silent `ExecutionBlocker` per run — only its own
    consumers skip; there is no sensible fallback VAE. Wired-but-empty
    clamps `steps` to 0 → the whole-node blocker path, like an empty model
    list. Length disagreements warn and clamp, naming vae in the message.
  - `image` moved REQUIRED → OPTIONAL (validation loosens only). Unwired =
    text-only mode: `pairs = len(texts)` and the `image` output emits a
    per-run blocker — this is what makes Checkpoint Switcher × a
    multi-select Notebook compose for txt2img with no input images
    anywhere. `save_prefix` still shapes as `<base>/<label>/<name|pair_NN>`,
    so a checkpoint sweep lands one folder per checkpoint.
  - Per-run blockers (not one blocker list, not None, not `[]`) keep every
    output the same length — index alignment is this node's whole contract,
    and §6.9 documents why `[]` and `None` both crash consumers.


**A stale `solo_run` against a narrowed set (v0.90.0, owner report
2026-09-02: "drop in an image that was created using the eps nodes, and has
a 'solo run' in the run multiplier ... loads properly but the first run
fails. You have to delete the solo run value ... first before running").**
Two of this pack's OWN provenance features collided. M1 bakes the original
run's token into `solo_run`; §6.14 EPS Save Image's M3 pinning ALSO narrows
a multi-select Notebook down to the single entry that produced the image.
The dropped workflow therefore recomputes its axes from that narrowed
Notebook and can collapse to exactly ONE run, whose fresh token (`t1`)
looks nothing like the baked one (`m3_p2-i1-t5`) -- so the match failed
every time, not intermittently. A token matching nothing no longer
unconditionally raises: when the UN-SOLOED set (steps x pairs, solo
ignored) is exactly one run, that run executes, logged at INFO because this
is the expected, benign shape for a dropped pre-soloed image. A set of two
or more runs matching nothing still raises exactly as before -- that guard
exists so a typo can never burn a queue as a silent 0-run success, and it
is untouched. Fixed on the MATCHING side rather than the baking side
deliberately: only that repairs images already saved.

*Narrowed, but still two or more runs (v1.52.0).* With several models or
images the pinned Notebook collapses only the TEXT axis, so `m2_i1_t3` was
refused against `m1_i1_t1` / `m2_i1_t1`. `_names_run` ignores the number of
an axis that is one long; every longer axis must be named and must match, and
an axis the set does not have at all is refused. In `paired` mode the same
drop leaves ONE pair, and `p2` now runs image 2 (and mask 2) with the prompt
that is left, where it used to run image 1; a number beyond the images is
refused. The estimator in
`cross_sweep.js` applies the same rule.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03: "make sure all of the
nodes that can control other nodes also looks into nested nodes"; §7.10).** The
run-count readout used to snapshot ONE graph, so a wire out of a SubgraphNode
output (or in from a subgraph's input node) pointed at an id that was not in it
and counted as an unknown `≥` source. `snapshotFromGraph` now snapshots the
whole workflow: root nodes keep their plain ids and every node under a
SubgraphNode is keyed by its execution PATH id (`"3:2"`, the same id the API
prompt and the backend's `_consumed_output_slots` scan use), once per instance.
Each input link is resolved through the boundaries (`api.resolveLinkSources`)
to the real source's path id, pass-through included. An unconnected subgraph
input or output reads as an unwired input, exactly what the prompt flattening
drops, and a SubgraphNode never appears as an unknown-class source. The live
readout estimates from the ROOT graph, so a multiplier inside a subgraph sees
sources outside and vice versa. A multiplier inside a definition that several
SubgraphNodes share runs once per instance with possibly different upstreams:
identical readouts are shown as is; a failing copy shows its error and names
the copy; otherwise the line is the largest count as a `≥` floor with a note
that this subgraph is used N times with different counts (`Runs: ≥ 5 — this
subgraph is used 2 times with different counts (3, 5)`). The graph watch
(`api.watchAllGraphs`, key `__epsRcNodeWatch`, stored and re-verified, never
one-shot) now sits on EVERY graph, and any add/remove/after-change recomputes
EVERY multiplier readout in the workflow in one coalesced pass per tick on the
root, sharing one snapshot. A pass-through subgraph (a subgraph input wired
straight to its output) is estimated as the wire it is, but 1.52.7's own
prompt flattening cannot resolve a subgraph output fed straight from its
input, so the real queue may still fail there. A promoted `solo_run`/mode
widget on a SubgraphNode keeps its value in the frontend's widget store; the
estimator reads the inner node's own widget.

#### §6.10 Broadcast (v1) — real wires from the multiplier into matching empty inputs

Owner ask 2026-10-03: *"This node broadcasts values across a workflow so you
don't have to manually hook up nodes over and over again ... build into the
nodes we have, specifically as an option for the EPS Run Multiplier."* Plan:
`research/roadmap-eps-broadcast.md` (§1-§4 are the spec; the decisions below
were made after it and override it). Inspiration, and the lessons taken, are
in `research/eps-broadcast/use-everywhere-research.md` §10 (ideas only, no
code).

**Owner decisions (2026-10-03), in force:**

- **Real wires, not virtual links.** Every connection is an ordinary link made
  with core `node.connect` (and, inside a subgraph, core
  `SubgraphInput.connect`). Execution, save, undo, the run-count readout,
  Bypass, Image Grid Collect-only, the Distributor and Save Image's baked
  workflow need no changes, and a workflow opened without EPS simply has
  wires.
- **`text`, `image`, `label`** connect only to inputs with exactly the same
  NAME and TYPE, behind ONE ComfyUI setting that is OFF by default (below).
- **Negative-prompt guard: ON.** A `text` input whose node's output feeds
  (directly) an input named `negative` is never fed. It is enforced
  CONTINUOUSLY (v1.3.0 rig finding): the planner can only see a `negative`
  link that exists, and Keep wired feeds a freshly added encoder before the
  user wires it -- so every real pass also runs `negativeFedTextKeys` over the
  RECORDED `text` entries and `enforceNegativeGuard` withdraws any whose
  target now feeds `negative`, adds their keys to `skip` and toasts. Not its
  own undo step: it rides the user's own edit, so one Ctrl+Z restores both.
- **WAN pairs:** `model_low` goes to the MODEL input of a node whose TITLE
  contains "low" (case-insensitive); `model` then skips those; none found =
  skip with a reason, never a guess. "low" must be a WORD (v1.3.0 review):
  any non-letter is a boundary, so "KSampler (low noise)", "low_noise" and
  "sampler-low" match while "Flow Match", "Slow" and "Lowpass" do not -- a
  plain substring test caught every "Flow ..." node.
- **`save_prefix`** goes to any STRING input named exactly `filename_prefix`;
  **`run_info`** to any STRING input named exactly `run_info` (neither is
  behind the setting; widget-backed or optional is fine for both).
- **Nested reach (overrides the plan's "one graph only"):** targets inside
  subgraphs, at any depth below the multiplier's graph.

**Layering (a fix lands in the right file; pins in `tests/`):**

| File | Role | Test file |
|---|---|---|
| `web/eps_image/broadcast_plan.js` | PURE planner + record normalise/reconcile + link-index builder. Imports nothing. | `tests/test_broadcast_plan_js.py` |
| `web/eps_image/broadcast_graph.js` | LIVE: snapshot adapter (incl. group membership), apply, remove, withdraw/restore, reconcile, undo wrapper, link-index + link-owner API. Imports `inputVerdict` from `bypass.js` (never copied) and `walkGraphs`/`walkLiveNodes`/`nodesOfGraph` from `lora_library/api.js` (unchanged). | `tests/test_broadcast_graph_js.py` |
| `web/eps_image/broadcast_draw.js` | LINK-level drawing (tucked wires): the `renderLink` wrapper, the reveal rules, the stub, the selection repaint, the session "show all" switch. Imports only `broadcastLinkOwner(s)` from `broadcast_graph.js`. The ONLY file that draws. | `tests/test_broadcast_draw_js.py` |
| `web/eps_image/broadcast_ui.js` | DOM: the row, the ⋯ popover (outputs, Keep wired, Wires, Reach), the preview dialog + pure helpers. | `tests/test_broadcast_js.py` |
| `web/eps_image/broadcast.js` | Node glue: row mount, node + canvas menus, setting, Keep-wired watch, look/scope setters, Use Everywhere veto. | `tests/test_broadcast_js.py` |
| `web/eps_image/cross_sweep.js` | Calls `broadcast.attach(node, state)` / `broadcast.ensureWatch(node)`; sizes the readout box with `state.extraHeight`. | `tests/test_cross_sweep_js.py` |
| `web/eps_image.js` | Registers `settings`, `getNodeMenuItems`, `getCanvasMenuItems`, `beforeRegisterNodeDef` (legacy node-menu fallback), `init()`, `setup()`, `afterConfigureGraph()`. | `tests/test_broadcast_js.py` |

Tests that load `cross_sweep.js` need the whole reachable module set;
`tests/served_layout.py` copies it (`CROSS_SWEEP_MODULES`).

**Where it lives in the UI -- NOT a widget.** A compact `📡 Broadcast` row
(`[Wire now]`, `[⋯]`) is appended INSIDE the existing run-count readout's DOM
element. No widget is added, so §8's positional `widgets_values` contract and
the downgrade hazard are untouched. The readout's `addDOMWidget` options now
carry `hideInPanel: true` (Nodes 2.0's Properties panel lists every widget
without it). The row's height is `state.extraHeight` (24px; `0` when no row is
mounted) and `cross_sweep.js`'s `sizeToContent`/`computeSize`/element height
add it, so nothing is cropped. The `[⋯]` popover and the preview dialog are
portaled to `document.body`, positioned with `getBoundingClientRect`, dismissed
on Esc / an outside pointerdown, and while open a capture-phase `document`
`keydown` listener swallows every key (bare keys otherwise fire ComfyUI's
global shortcuts from non-text elements; Esc closes). Scroll regions carry
`data-capture-wheel="true"`. Nothing depends on right-click > Properties, and
nothing in the row, popover or dialog is drawn on the canvas -- the only canvas
drawing is the LINK-level hook described under "Tucked wires" below (its own
file, so the pin tests can keep every other broadcast file free of drawing).
The ⋯ popover also carries two `<select>` choices, **Wires** (Tucked / Dim /
Normal) and **Reach** (Whole workflow / Only my group): plain DOM, stored in
`look` / `scope`, each one undo step.

**Menu.** `getNodeMenuItems(node)` (extension hook, closures over the node, no
event/position): `Broadcast: wire now…`, `Broadcast: remove broadcast wires`,
`Broadcast: keep wired` (`✓` suffix when on). On frontends without the hook
(`app.collectNodeMenuItems` absent) a `getExtraMenuOptions` fallback is
installed per node type from `beforeRegisterNodeDef` -- the Photoshop pack's
`cpsb/menu.js` pattern; the modern frontend invokes BOTH, so exactly one is ever
active. The CANVAS menu works the same way: the extension hook
`getCanvasMenuItems(canvas)` returns the one item `Broadcast: show all wires`
(`✓` suffix while on; session-only, see "Tucked wires"), offered only while the
workflow has broadcast wires or the switch is already on; frontends without
`app.collectCanvasMenuItems` get a `LGraphCanvas.prototype.getCanvasMenuOptions`
wrapper instead (installed from `init()` / `setup()`, idempotent, gated on the
same absence so a modern frontend never shows it twice).

**`mask` (`v1` 1.11.0, port of v0.103.0).** The Run Multiplier's new `mask`
output (slot 9) is in `BROADCAST_OUTPUTS` with `image`'s exact rules: exact
name + type, behind the same setting, live only while the `mask` input is
wired -- a mask is welded to its image here too, so it never broadcasts on
different terms.

**The setting.** `EPSNodes.BroadcastSameNameInputs` (boolean, default `false`),
category `EPSNodes › Run Multiplier › Broadcast`, name *"Run Multiplier
broadcast: also connect text, image, mask and label to inputs with the same name"*,
registered through the extension's `settings` array (`web/eps_image.js`),
id naming as `EPSNodes.HealModelPaths` (`path_heal.js`). Read fresh on every
plan (`readSettings()`); a missing store reads `false`; only a real `true`
enables it. It changes only what is PROPOSED -- the wires are ordinary wires.
Saved per ComfyUI user, so it is a per-machine switch.

**Records -- `node.properties['Broadcast']`.** Stamped ONLY on the multiplier
(Use Everywhere stamps every node: research §10 lesson 12). Absent until the
feature is used; an all-default config (no wires, no skips, no toggles, `keep`
off, `look` tucked, `scope` graph) REMOVES the property, so a multiplier that
never used broadcast saves byte-identically. Versioned; an unknown NEWER
`v` reads as empty rather than being guessed at.

```json
{
  "v": 1,
  "outputs": { "vae": false },          // per-output toggles; absent = ON (default)
  "keep": false,                        // Keep wired
  "scope": "graph",                     // Reach: graph (whole workflow, default) | group (only my group)
  "look": "tucked",                     // wire drawing: tucked (default) | dim | normal
  "skip": ["model|11|model"],           // "leave alone" keys
  "wired": [
    {
      "key": "model|def:5f1c...|new",   // proposal key (below)
      "out": "model",                   // output name
      "kind": "via-new-subgraph-input", // direct | via-existing-subgraph-input | via-new-subgraph-input
      "to": "3", "input": "model_1",    // landing pathId + input (display / reconcile)
      "links": [                        // every link this entry made, in creation order
        { "g": "root",   "n": "3", "i": "model_1", "o": { "m": "model" } },
        { "g": "5f1c...", "n": "5", "i": "model",   "o": { "s": "<subgraph input uuid>" } }
      ],
      "made": [ { "g": "5f1c...", "id": "<subgraph input uuid>", "name": "model_1", "type": "MODEL" } ],
      "withdrawn": true                 // only while live-output tracking has paused the outer wires
    }
  ]
}
```

- `g` = graph key: `"root"`, or a subgraph DEFINITION's uuid (so a record
  survives deleting/adding instances).
- `n` / `i` = target node id (within graph `g`) and input NAME.
- `o` = origin: `{"m": <output name>}` = the multiplier (leaves its output
  slot, which is `RETURN_NAMES.index(name)`), or `{"s": <definition input
  uuid>}` = an inner link from a subgraph's own input panel (origin id `-10`).
- Link IDS are never stored (they are not stable); a record is VERIFIED against
  the live graph (`verifyLinkRecord`): the link must exist, come from the
  recorded origin, and land on the recorded input.
- **Proposal keys** (also the `skip` entries): `out|<pathId>|<inputName>` for a
  direct wire or an existing-subgraph-input landing; `out|def:<definitionId>|new`
  for a new-subgraph-input proposal (keyed by the DEFINITION).
- **Reconcile** (`reconcileConfig`) runs on the first pass after a load / paste /
  undo / tab switch with `manual: false`: a record whose wire no longer comes
  from this multiplier is DROPPED quietly. In session (`manual: true`) a wire
  the USER removed or replaced becomes "leave alone" instead; a deleted target
  node drops the record (nothing to leave alone); a `withdrawn` entry is kept
  while its targets exist; `made` records pointing at a definition input that
  no longer exists are dropped. A pasted multiplier's records name the
  ORIGINAL's targets, whose wires come from the original -- they fail
  verification and are dropped.

**Planner -- `planBroadcast(snapshot, multiplierPathId, config, settings)`.** Pure
over a plain snapshot of the root graph + every subgraph DEFINITION (header of
`broadcast_plan.js` documents the shape; `broadcast_graph.js`'s
`snapshotFromRoot` builds it, folding `inputVerdict().why` into each input).
Returns `{multiplier, proposals, skips, conflicts, outputs, scope, error}`
(`scope` = `{mode: 'graph'|'group', inGroup, groups: [{key, title}]}`).

- **Outputs table** (`BROADCAST_OUTPUTS`, pinned against the backend's
  `RETURN_NAMES`/`RETURN_TYPES` positionally -- a saved link records the output
  INDEX): model 0, clip 1, image 2, text 3, save_prefix 4, label 5, vae 6,
  model_low 7, run_info 8.
- **Rules:** fill only EMPTY inputs; type-matched outputs go only to REQUIRED,
  non-widget inputs of exactly that type (`inputVerdict`: `required`; `optional`,
  `shape` -> skipped as optional; `unknown` -> skipped, never guessed); exact-name
  outputs match NAME and TYPE and may be widget-backed/optional; never the
  multiplier or an ANCESTOR (a BFS over the FLATTENED links, across subgraph
  boundaries both ways: an origin that is a SubgraphNode is entered through its
  definition's output panel, an origin that is the definition's input panel
  climbs out through the instance's input); only LIVE outputs (an output is live
  when its backing input is wired -- model/clip/image/label/vae/model_low -- and
  text/save_prefix/run_info are always live); two multipliers that could feed
  the same input -> neither (`conflicts`); never another multiplier's inputs;
  muted/bypassed nodes ARE linked (cheap and harmless; Use Everywhere's default).
  A multiplier does not claim an input for an output that is switched off or not
  live, so one output toggle resolves a conflict. **Reach** (below) narrows what
  a multiplier claims the same way: a multiplier only claims targets in its own
  scope, so the conflict check respects it.
- **Skip codes** (`SKIP_CODES`, stable strings): `output-off`, `setting-off`,
  `output-dead`, `already-wired`, `loop`, `optional`, `unknown-required`,
  `other-multiplier`, `negative-guard`, `wan-low`, `wan-ambiguous`,
  `wan-unresolved`, `left-alone` (carries the full `proposal` so the dialog can
  offer it again), `subgraph-shared`, `subgraph-mixed`, `subgraph-too-deep`,
  `double-claim`, `no-group`, `scope-partial` (both Reach, below). Rules that make an input "not a candidate at all" (wrong
  type/name, a widget when a socket was required, a `*` input) stay SILENT so
  the preview only lists what the user could reasonably have expected.
- **Proposal** -- `{key, output, outputIndex, kind, targetPathId, inputName,
  targetTitle, targetClass, reaches[], reachKeys[], instances[], definition,
  definitions[], newInputName, reuse, steps[]}`. `reaches` = the final inner
  targets (each with `pathId`, `pathIds` -- one per flattened instance --,
  `title`, `input`); `reachKeys` = `pathId|input` for every flattened target
  (the conflict rule's currency).
- **Steps** (the applier's whole vocabulary): `{op:'add-input', graph, name,
  valueType, ref}` and `{op:'link', graph, from, to:{node, input}}` where `from`
  is `{m: output}` (the multiplier), `{ref}` (an input added earlier in THIS
  proposal) or `{sub: uuid}` (an existing definition input, reuse). Steps are in
  dependency order: an input exists before anything links from it.

**Nested delivery (owner requirement 2026-10-03).**

- **Tier 1 (preferred, no definition change)** -- `via-existing-subgraph-input`:
  an EMPTY input on a SubgraphNode instance whose definition input already feeds
  inner targets (followed through further existing chains). ONE wire, from the
  multiplier into the instance's input. Fails closed (`subgraph-mixed`) when
  that input also feeds anything broadcast must not fill.
- **Tier 2 (definition change)** -- `via-new-subgraph-input`: add an input of
  the output's type to the definition (named after the output, `_1`/`_2`... when
  the name is taken -- a user input is never touched), link it to every valid
  inner target, wire EVERY instance. **Fail closed:** only when EVERY instance of
  that definition in the whole workflow lives in ONE graph, and that graph is the
  multiplier's own graph or a definition that is itself being fed. Otherwise
  `subgraph-shared` ("subgraph used elsewhere -- wire by hand"). Recurses for
  deeper nesting: each level chains through its SubgraphNode instance (the new
  input of the parent definition feeds the child instance's new input). One
  proposal per (definition, output); all-or-nothing for that definition. Mixed
  routes (an existing input at one level feeding a NEW input deeper) are
  deliberately not planned.
- **Reuse:** when a previous broadcast already made an input on that definition
  for that output (recorded in `made` and still present) new inner targets are
  linked from IT instead of adding `model_1`, `model_2`...
- Limits: nesting depth `MAX_NEST_DEPTH` (8), flattened contexts `MAX_CONTEXTS`
  (256), instances per definition `MAX_ENTRIES` (64), other multipliers
  considered for conflicts `MAX_OTHER_MULTIPLIERS` (16).
- Not planned (documented limit): a multiplier that lives INSIDE a subgraph
  definition used more than once is planned and loop-checked for the instance it
  was clicked from.

**Apply (`applyProposals`).** One undo step for the whole batch. Each proposal
is applied step by step; every `link` step re-checks the target input is STILL
EMPTY (core `connect` would silently REPLACE an occupied input -- the user's wire
always wins) and VERIFIES the made link (origin and landing); a veto
(`onConnectInput`), a type refusal, a foreign node that redirected the slot, or
a taken subgraph-input name rolls THAT proposal back completely (links
disconnected, added inputs removed) and reports it; the rest still apply. A
subgraph input is removed only after its inner links are severed one by one:
core `SubgraphSlot.disconnect()` iterates `linkIds` while each removal splices
it (skipping every other link). Node ids are compared as STRINGS (1.52.7's
`NodeId` is a branded string; the subgraph input node is `'-10'`; older
frontends used the number). The own-change guard `isApplying()` is up for the
whole batch: the graph watch and the connection hooks ignore our own connects
and disconnects, which is what keeps them from reading as a manual unplug.

**Undo -- what the 1.52.7 change tracker really does (UNCONFIRMED on the rig).**
`scripts/changeTracker.ts` is SNAPSHOT based: `captureCanvasState()` serialises
the whole root graph and pushes the previous state when they differ; undo is
`app.loadGraphData(previousState)`. It runs on mouseup / keyup / `promptQueued` /
canvas pointer-up, and NOT from `node.connect`: `LGraph.beforeChange()/
afterChange()` only call the optional `canvas.onBeforeChange/onAfterChange`
hooks, which core never assigns, so a programmatic batch would be captured at
the NEXT user event and folded into whatever that was. The transaction the
canvas itself uses is `canvas.emitBeforeChange()/emitAfterChange()`, which
dispatch `litegraph:canvas`; the tracker's document listener turns them into
`changeCount++` / `--changeCount || captureCanvasState()` (capture is suppressed
while `changeCount > 0`). `runAsOneUndoStep` therefore does: commit pending
state (`app.extensionManager.workflow.activeWorkflow.changeTracker.
captureCanvasState()`), open a transaction, run, close it (ONE capture); it
falls back to explicit captures before/after when the transaction API is absent.
The records (`node.properties.Broadcast`) and subgraph DEFINITIONS are part of
the serialised state, so one Ctrl+Z reverts wires, added subgraph inputs and
records together -- and after the reload nothing re-wires (below).

**Keep wired (S3).** Per multiplier, default OFF. The graph watch installs
`onNodeAdded` / `onNodeRemoved` / `onAfterChange` wrappers on EVERY graph
(`walkGraphs`; subgraph events fire on the subgraph, never the root) as
STORED-AND-RE-VERIFIED hooks (core restores `graph.onNodeAdded/onNodeRemoved` on
every subgraph enter/exit and drops a later wrapper -- cross_sweep.js v0.68.1;
never a one-shot flag), re-verified from `cross_sweep.js`'s recompute and each
pass. Plus ONE capture-phase `document` listener for `litegraph:canvas`
`after-change` (a user's link edit goes through the canvas pointer handlers;
`onAfterChange` does not fire for disconnects -- rig-probed 2026-08-14). Every
trigger coalesces into ONE pass after a 150 ms debounce; no polling. A pass:
(1) reconciles (first pass after a rebuild = load semantics, only BASELINES: it
records which nodes exist and wires nothing; later passes mark a wire the user
removed/replaced as "leave alone" and toast it); (2) live-output tracking:
unwiring the multiplier's `vae` input withdraws its vae wires (outer wires only,
marked `withdrawn`, toast), rewiring restores them (never stomping an input wired
by hand -- that record is dropped); (3) plans and applies only proposals whose
landing is a node that did NOT exist at the previous pass, and only `direct` or
`via-existing-subgraph-input` ones -- a `via-new-subgraph-input` proposal is
REPORTED (toast "N target(s) inside a subgraph") and never automatic. A pass
never runs while `app.configuringGraph`, nor while the module is mutating the
graph. A conflict on a fresh node is toasted once. This is why undo / reload /
tab switch / paste never fight the user: they recreate nodes, the first pass
baselines.

**Link index -- the seam for the rendering stage.** Exported from
`broadcast_graph.js` (and re-exported by `broadcast.js`):

- `broadcastLinkIndex(rootGraph) -> Map<graphKey, Set<linkId>>` -- graphKey is
  `"root"` or the subgraph definition's uuid; covers the multiplier's outer links
  in its graph AND the inner links created inside definitions; only links that
  still VERIFY against their record are included, so a user's own wire onto the
  same input is never mislabelled. Cached per root graph.
- `isBroadcastLink(graph, linkId)` -- O(1) once cached; safe per link per frame.
- `bumpBroadcastEpoch()` -- invalidates the cache (when it is called: below).
  Within one loaded workflow link ids are monotonic (never reused), so a stale
  entry for a REMOVED link is benign; across a workflow LOAD they restart, which
  is why `afterConfigureGraph` bumps too.
- `broadcastLinkOwners(rootGraph) -> Map<graphKey, Map<linkId, {ownerId,
  ownerGraph, look, linkGraph}>>` and `broadcastLinkOwner(graph, linkId)` (the
  tucked-wires stage): the OWNER view of the same index. `ownerId` is the
  multiplier's node id in ITS graph `ownerGraph` (node ids are unique per graph
  only, so `ownerGraph === linkGraph` is the test for "the multiplier is in the
  graph being drawn"), `look` is that multiplier's `look`. The records are
  shared objects (never mutate them) and a lookup allocates nothing. Both views
  come from ONE build, cached per root graph until `bumpBroadcastEpoch()`.
  A workflow in which no multiplier has recorded wires short-circuits to a
  shared empty index after one node walk, WITHOUT taking a snapshot.
- The epoch is bumped by every apply / remove / withdraw / restore / reconcile,
  on a multiplier's `onConfigure` / `onRemoved`, on every graph `onNodeRemoved`,
  on every `look` change (the cached owner record carries the look), and from
  the extension's `afterConfigureGraph` hook -- ComfyUI re-configures the SAME
  root graph for a new workflow while link ids restart at 1, so a workflow with
  no multiplier would otherwise keep the previous workflow's cache and a stale
  "link 7 is a broadcast wire" would tuck an innocent wire.
- The buildable pure forms are `buildLinkOwners(snapshot)` and
  `buildLinkIndex(snapshot)` (`broadcast_plan.js`).

**Tucked wires (the rendering stage; owner ask 2026-10-03 "get rid of the
spaghetti", plan `research/roadmap-eps-broadcast.md` §1a and M3).** Real wires,
drawn only when they help. All of it is in `web/eps_image/broadcast_draw.js`.

- *Why it is Nodes 2.0-safe.* Nodes 2.0 replaces how NODES are drawn; links are
  still drawn by the classic canvas in BOTH renderers (`LGraphCanvas.
  drawConnections` -> `_renderAllLinkSegments` -> `renderLink`; the Vue
  `LinkOverlayCanvas` is only the drag-preview layer -- frontend-contract §1,
  §2.4). The one thing hooked is therefore the LINK-level
  `LGraphCanvas.prototype.renderLink`: no `onDrawForeground`, no node mouse hook,
  no per-node DOM listener, no right-click > Properties. `renderLink(ctx, a, b,
  link, skip_border, flow, color, start_dir, end_dir, {startControl, endControl,
  reroute, num_sublines, disabled})` is identical in frontends 1.52.7, 1.53.10 and
  1.54.12 (source-checked) and has had the same first four parameters since
  litegraph.js; the hook reads `link` (and `b`, `flow`, `end_dir`, `reroute` for
  the stub).
- *The three looks* (`look`, per multiplier, stored in the records, default
  `tucked`, chosen in the ⋯ popover under **Wires**):
  - `tucked` -- the wire is NOT drawn (every segment of it, including the
    segments through reroutes and the "event flash" overlay). At its INPUT end
    -- point `b`, the input-side point core already computed, so no slot-position
    API is needed -- a stub of 18 graph px (`STUB_LENGTH`) runs back along
    `end_dir` (LEFT for an ordinary input; CENTER/NONE/unknown behave as LEFT,
    exactly as core's `end_dir || LEFT`) in the link's colour, with a small 📡
    at its end. Zoomed far out (`canvas.low_quality`) the glyph becomes a dot.
    The stub is drawn once, on the final non-flow call, and is decoration only.
  - `dim` -- drawn normally with `ctx.globalAlpha` scaled by `0.25`
    (`DIM_ALPHA`) around the original call and restored in a `finally`; no stub.
  - `normal` -- the hook is out of the way entirely.
  - `link.color` is NEVER written (it is not serialized, and Distributor, Image
    Grid and Bypass own it through `LINK_COLOR_OWNER_KEY` /
    `LINK_COLOR_RESYNC_HOOK`); the stub only READS it, falling back to
    `LGraphCanvas.link_type_colors[link.type]` then `default_link_color`.
- *Reveal* -- a tucked or dim wire is drawn exactly like any other wire when
  (a) its owning multiplier is selected AND lives in the graph being drawn,
  (b) its TARGET node is selected, or (c) the session-only **Show all broadcast
  wires** switch is on (canvas right-click, never saved: a fresh page tucks
  again). Selection is `canvas.selected_nodes` (id -> node). Verified in the
  1.52.7 source that Vue-mode selection is mirrored there: the Vue node handlers
  (`useNodeEventHandlers.ts`) call `canvas.select(node)` / `deselect(node)` /
  `deselectAll()`, and `select`/`deselect` write `selected_nodes[item.id]`. One
  gap found in the same read: selecting a GROUP with "select group children" on
  marks the child NODES `selected = true` (and adds them to `selectedItems`)
  without writing them into `selected_nodes`, so the per-node `selected` flag is
  read as well (`getNodeById(id).selected === true`, O(1)).
  Inside a subgraph the multiplier is not in the graph being drawn, so only (b)
  and (c) apply there, and a same-numbered inner node never reads as "the
  multiplier is selected". The outer wire into a SubgraphNode is revealed by the
  multiplier or by the instance.
- *Repaint on selection, without polling.* The wires are drawn on the BACKGROUND
  canvas and a node click only marks the foreground dirty (`processSelect` ->
  `setDirty(true)`), so a revealed wire would not appear until something else
  repainted. `onSelectionChange` alone is NOT enough on 1.52.7's Vue mode
  (source-reading, rig-UNCONFIRMED): `handleNodeSelect` calls `deselectAll()`
  then `select(node)`; `deselectAll()` returns early -- no `onSelectionChange` --
  when nothing was selected, and `select()`/`deselect()` never fire it (the Vue
  handlers call the Pinia store's `updateSelectedItems()` instead, which an
  extension cannot reach). So `installSelectionRepaint` wraps the three canvas
  methods that mutate the selection -- `select`, `deselect`, `deselectAll` --
  (feature-detected per method, idempotent, the original runs FIRST and its
  result is returned unchanged), and `installSelectionCallback` chains
  `canvas.onSelectionChange` (re-verified on every pass) for frontends without
  those names. Both only call `setDirty(true, true)` -- two flags; the draw
  happens on the next frame, after the whole click has settled -- and only when
  the workflow has broadcast wires and "show all" is off.
- *Hit-testing stays sane.* The canvas hit-tests a link through
  `canvas.renderedPaths` (every link `_renderAllLinkSegments` visited, drawn or
  not) using `link._pos` (the centre marker: opens the link menu, starts a
  drag) and `link.path` (the `isPointInStroke` fallback of shift/alt-click).
  Skipping the draw would leave both stale -- and a link never drawn since load
  still has the constructor's `_pos = [0, 0]`, a click target at graph (0, 0).
  So a tucked wire's `_pos` is set to NaN in place (every `isInRectangle`
  against NaN is false, and the array stays a valid `Point`, unlike
  `undefined`) and its `path` cleared -- on the SEGMENT core would have written
  (`extras.reroute ?? link`); the next real draw rewrites both. 1.52.7 builds
  its link renderer with `LitegraphLinkAdapter(false)`, so the layout store holds
  no link layouts that could go stale. The stub is never added to
  `renderedPaths`, so normal links' hit-testing is untouched. (Known edge: a
  reroute SHARED between a tucked wire and an ordinary wire is drawn once, by
  whichever link core visits first; if that is the tucked one, that reroute
  segment is skipped.)
- *Per link per frame is O(1).* Two Map lookups against the cached index
  (`broadcastLinkOwner`) and a property lookup on `selected_nodes`; no walk, no
  polling, no timer, no per-frame allocation on the non-broadcast path. A
  workflow without recorded wires pays a shared empty index.
- *Fail safe.* The hook installs once (`installRenderLinkHook`: a flag on our
  wrapper plus a WeakSet of prototypes, so another extension wrapping on top
  never makes it stack) and only when `renderLink` exists and is a function --
  a frontend that renames it simply shows the wires. Everything of ours inside
  the wrapper is caught, warned about ONCE per cause, and falls through to the
  original call (an unknown `look` also draws the wire); core's own drawing
  errors are not swallowed (the dim path restores the alpha in a `finally`).
  Drag-preview calls (`link === null`) and any link without an owner record
  pass straight through. A look change bumps the epoch (the cached owner record
  carries it), so it applies on the next frame.
- *Future native route (hook point only, deliberately NOT implemented).* Core's
  own hidden-link badges (frontend >= 1.55.9) do natively what tucked does.
  They are not in this repo's rig (1.52.7) nor in 1.53.10 / 1.54.12.
  `nativeHiddenLinksAvailable()` in `broadcast_draw.js` (returns `false`) is the
  one commented hook: when a frontend with the feature is on the bench, detect
  it there; `installRenderLinkHook` then stands down, and the multiplier sets
  core's hidden flag from its records instead of wrapping `renderLink`.

**Reach (group scope; plan M3).** The ⋯ popover's **Reach** choice, stored as
`scope`: `graph` (the whole workflow, the default and exactly the v1.3.0
behaviour) or `group`.

- With `group` a multiplier only claims targets inside a group (`LGraphGroup`)
  that contains the multiplier, in the multiplier's OWN graph (a multiplier
  inside a subgraph definition uses that definition's groups). Overlapping or
  nested groups: the target need only share ANY group with the multiplier. A
  target in a subgraph is decided by the SubgraphNode INSTANCE's membership in
  the multiplier's graph (the instance leads there; the definition's own groups
  are never consulted for it). A definition used both inside and outside the
  group cannot be fed (the new input is wired on every instance): skip
  `scope-partial`. A per-instance Tier-1 landing is decided by its own instance.
- *Membership is geometry, computed by the adapter* (`snapshotFromRoot`; the
  planner is pure and reads `node.groups` / `graph.groups` from the snapshot):
  the node's `boundingRect` CENTRE inside the group's `_bounding` -- core's own
  `containsCentre`/`isInRect` rule (left/top inclusive, right/bottom exclusive),
  with `pos`/`size` fallbacks for a fork without those fields. It does NOT call
  `LGraphGroup.recomputeInsideNodes()` or read `group._children`: that method
  re-sorts `graph._groups` as a side effect and refreshes its cache only when a
  group is selected or dragged, so a stale `_children` would miss a node dropped
  in by hand. The geometry is always current and is what the user sees. A group
  with an unusable rectangle is ignored; a node with no geometry is in no group.
  Group keys are array indexes (`g0`, `g1`..): ids are `-1` until added and are
  unique per graph only.
- *Quiet by design.* Targets outside the group are not candidates at all: the
  preview does not list them. The preview shows one line instead ("Reach: only
  my group (“A”) — inputs outside it are not considered."). A multiplier in NO
  group with `group` scope plans nothing and reports skip `no-group` ("not
  inside a group", shown as a note; setting Reach to `group` on such a multiplier
  also toasts). A WAN low-noise sampler outside the group still counts as
  "seen" (no "title one sampler low" complaint).
- *Two multipliers.* Each claims only targets in its own scope, so two
  multipliers in two different groups both wire (no conflict); the same group, or
  one whole-workflow multiplier beside a group-scoped one, still conflicts on the
  overlap -- neither wires it.
- *What Reach does not do.* Changing Reach never removes a wire that already
  exists ("Remove broadcast wires" does), and moving a node into or out of a
  group triggers nothing (Keep wired only wires NEW nodes); Wire now previews
  what the current geometry would add.

**Use Everywhere good citizen (plan M4).** `node.reject_ue_connection(input)` --
UE's documented per-node veto hook (research §3.5) -- returns true for the
multiplier's optional sweep inputs `model`, `clip`, `vae`, `label`, `model_low`.
Without it a UE broadcaster silently feeds an image x text multiplier's empty
`model` input at queue time, turning the sweep side on; the readout cannot see it
because UE's wires exist only during the queue. Our wires are real, so UE sees
them as connected and leaves those inputs alone.

**Compatibility.** Opt-in: nothing wires on load, paste, undo or a tab switch.
Old workflows load and save byte-identically (no property until used).
Workflows saved with broadcast load on older EPS as ordinary wires plus an
unused property; the subgraph inputs it added are ordinary subgraph inputs. The
tucked-wires stage adds NO new serialised widget and no new property: `look` and
`scope` were already in the record (`look: 'tucked'` and `scope: 'graph'` are the
defaults, so nothing changes for a workflow that never touched them -- a
multiplier with broadcast wires now simply DRAWS them tucked, which is purely
visual). An older EPS reads a saved `scope: 'group'` as `'graph'` (it only knew
the one value) and shows the wires normally. No version bump in this stage.

**UNCONFIRMED (needs the live rig -- nothing here could be proven from source
or the fake litegraph in the tests):** that `app.extensionManager.workflow.
activeWorkflow.changeTracker` is reachable and that one `Ctrl+Z` really reverts
the whole batch including a definition change; that `Subgraph.addInput` +
`SubgraphInput.connect` from an extension behave as in the source (instances grow
the input, the inner link renders and executes -- `graphToPrompt` flattening a
link into a NEW promoted-widget input especially); that linking a wire into a
promoted-widget instance input executes with the wire's value; that removing a
definition input from an extension leaves no stale instance slot; that a manual
disconnect always emits `litegraph:canvas` `after-change` (the debounced pass
otherwise catches it on the next event); the row's layout and the popover/dialog
positioning in BOTH renderers; and `app.rootGraph` being the object `walkGraphs`
walks on a tab switch.

Also UNCONFIRMED for the tucked-wires stage (source-derived, fake-litegraph
tested): that `LGraphCanvas.prototype.renderLink` really is the function
`_renderAllLinkSegments` calls in BOTH classic and Nodes 2.0 mode on 1.52.7 (and
1.53.10 / 1.54.12); that a tucked wire disappears and its 📡 stub looks right at
every zoom (the glyph/dot switch at `low_quality`) on each OS; that clicking a
node in Vue mode reaches the wrapped `select`/`deselect`/`deselectAll` and the
revealed wire paints on that very click; that a tucked wire is not clickable
at its old midpoint (centre marker) and shift/alt-click on its old path does
nothing; that the canvas right-click menu shows `Broadcast: show all wires` in
both renderers; that `afterConfigureGraph` fires on undo/redo and tab switches;
and that group membership (`boundingRect` centre in `_bounding`) matches what
the user sees in Nodes 2.0, where node geometry is synced from the layout store.

### §6.11 `EPSDistributor` (display: "EPS Distributor") — one in, N gated out

**A manual resize was discarded on the next tab switch (§7.9, tab-switch
sweep 2026-08-31, reproduced live on the rig: drag a Distributor taller,
switch to another open workflow tab and back — the node silently shrinks to
its natural height).** `applyVisibleOutputCount` is the LAST thing
`attach()`'s `onConfigure` wrap runs on EVERY restore (tab switch, undo/redo,
a plain workflow reload) — including the overwhelmingly common case where
`Outputs` didn't change at all — and it used to call `resyncSize(node)`
unconditionally every time. `resyncSize`'s height write is ABSOLUTE, not a
`Math.max` the way its own width write is, so a manually-dragged-taller node
snapped back to its computed height the instant the SAME graph reloaded,
discarding a resize that has nothing to do with this node's output count.
Fixed by gating the call on an actual count change (`if (desired !==
currentCount) resyncSize(node)`) — keeping the ORIGINAL intent (shrink back
when outputs are genuinely removed; `resyncSize`'s own docstring: "arrange()
on its own only grows") while a same-count restore pass now leaves whatever
height the user last set alone, exactly like the width floor already does.

**v0.68.1 audit round:** draw passes parse `toggles` once (`isSlotEnabled`
over a parsed map); the at-load width floor goes through `node.setSize`
(§7.2); `DESCRIPTION` interpolates `MAX_OUTPUTS` instead of hand-typing
"sixteen".

NON-lora node in `eps_image/`, category "EPSNodes". Class id `EPSDistributor`
frozen once shipped (§8). **§6.4's Switcher pointed backwards**: Switcher is
many toggleable INPUTS gathered into one output (N enabled inputs → N
downstream RUNS); this is ONE input tee'd onto many toggleable OUTPUTS, each
socket independently carrying either the image or a silent block, all in a
SINGLE run. Wire one picture to an upscale branch, a restyle branch and a
save branch, then flip any branch off from this one node — no rewiring, no
hand-bypassing groups. Roadmap: `research/roadmap-eps-distributor.md`.

- **Any value, one type per node (v0.75.0; owner: "do one type per node,
  just do text for now").** Server side the tee is type-agnostic: `image`
  is declared `*` (name UNCHANGED — inputs restore by name, §8) and
  `RETURN_TYPES = ("*",) * MAX_OUTPUTS`; `distribute` already identity-passes
  any Python object and `ExecutionBlocker` is type-agnostic, and core's
  `comfy_execution/validation.py::validate_node_input` accepts `*` on either
  side. The FRONTEND narrows (`distributor.js`): `ALLOWED_TYPES = ['IMAGE',
  'STRING']` (the "for now" list — extend there, then the pin in
  `tests/test_distributor_js.py` and this entry), vetoed through litegraph's
  `onConnectInput`/`onConnectOutput` hooks (which `LGraphNode.connectSlots`
  consults right after `isValidConnection`) with a toast naming the refused
  type; and **type adoption**: after every connect/disconnect (the same
  deferred pass `wireOutputGrowth` already runs, plus `onConfigure` and
  `attach`) `syncSlotTypes` resolves the concrete type from the input link
  (origin output type, falling back to the saved `link.type` while the origin
  node is still being restored) and then every output link (target input
  type), writes it onto the `image` input's `.type` (+ a SHORT `.label`:
  `any`/`image`/`text` — row 0 is shared with `out_1`'s toggle box at the
  200 px floor, so the label map must stay short) and onto every visible
  `out_N`'s `.type` (never `.name` — positional/toggles contract; a user
  rename lives in `.label`), and colours the links via
  `LGraphCanvas.link_type_colors[type]` — core `rerouteNode.ts`'s exact
  precedent. Once adopted, litegraph's own `isValidConnection` rejects a
  mismatched second wire, so "one type per node" needs no further code; a
  fully disconnected node falls back to `*`. A mixed set (only reachable via
  API/hand-edited JSON) keeps the INPUT side's type and warns once — wires
  are never disconnected on load. A revealed spare socket is added with the
  currently adopted type. Why the allowlist is frontend-only: the server
  contract has no reason to forbid a type the tee can carry, and an API
  caller that tees something else gets exactly what they asked for.
- **Input (required):** `image` (`*` since v0.75.0 — was IMAGE-only,
  matching Switcher; the frontend allowlist above is what "IMAGE or STRING"
  means in practice). **Optional:** a `toggles` STRING widget
  (JSON `{"out_N": false}`), visually hidden by the frontend. `optional`,
  NOT `required`, and NOT ComfyUI's `hidden` section (which is reserved for
  server-supplied `PROMPT`/`UNIQUE_ID`): core's prompt validation rejects a
  hand-built `/prompt` that omits any REQUIRED input BEFORE the node runs,
  which would break the no-frontend API path — so `optional` plus
  `distribute`'s own default is what keeps that path working.
- **Outputs:** fixed `RETURN_TYPES = ("*",) * MAX_OUTPUTS` (16; `IMAGE` before v0.75.0),
  `RETURN_NAMES = out_1 … out_16`, both DERIVED from `MAX_OUTPUTS` so they
  cannot drift in length. The frontend hides the trailing unused sockets down
  to the user's chosen count (§6.5 EPS Resolution's `removeOutput`/
  `addOutputs` tail pattern — **TRAILING only, never a middle socket**, so
  existing wire indices never shift).
- **The outputs GROW as you wire, and the ceiling is real** (owner ask
  2026-07-29: "EPS Distributor should have more than three outputs. Just like
  EPS Image Switcher the number of nodes needs to be able to grow"). Wiring the last
  visible output reveals the next one, so there is always exactly one spare
  socket below the highest wired one — §6.4's `convergeImageInputs` feel, and a
  structural port of its `wireImageInputGrowth` hook pair. Two differences,
  both forced by outputs not being the mirror image of inputs:
  - **Bounded, not unbounded.** §6.4's `image_N` inputs can grow forever
    because ComfyUI resolves inputs **BY NAME** through `INPUT_TYPES`' dict-like
    proxy, so a socket the class never declared still binds. Outputs resolve
    **POSITIONALLY**: a link serializes as `[origin_id, origin_slot]` and core
    indexes that straight into `RETURN_TYPES`, read ONCE at registration. So
    every socket must be declared up front and `MAX_OUTPUTS` is a hard ceiling,
    raised 8 → 16 with this feature. Raising it is **append-only and therefore
    safe for saved workflows** (every existing `origin_slot` still points at
    the same output); **LOWERING it would silently repoint live links, so it
    must never happen** — the same freeze §8 applies to class ids.
  - **Converges back to `Outputs`** (since v0.89.0). The visible count is
    derived on every pass as `max(Outputs, highest wired + 1)`, so unplugging
    takes the grown sockets away again, down to the last output the user has
    renamed or switched off: that stays, since its name and off state live on
    it. Only a hand-lowered `Outputs` removes one of those. `Outputs` is only ever written by the
    user: growth never stores a count, and the refuse-if-wired clamp below
    writes the property only when the user edits it by hand (v1.52.0; it
    used to fire on ordinary wiring too, storing 4 as soon as `out_4` was
    wired). `MAX_OUTPUTS` is declared in BOTH `nodes_distributor.py` (the real
    sockets) and `distributor.js` (how far growth may reveal); a test imports
    the backend constant and asserts the frontend matches, because too low caps
    growth below sockets that exist and too high serializes an `origin_slot`
    core cannot resolve.
  - **Two hooks, for the two litegraph facts §6.4's header already documents.**
    `configure()`'s restore loop dispatches `onConnectionsChange(OUTPUT, …,
    true, …)` once per restored link from INSIDE its own
    `this.outputs.entries()` iteration, so growing there would splice under a
    live iterator — a `restoring` flag blanks the hook for exactly that call,
    and the existing `onConfigure` wrap re-applies the count once
    `node.outputs` is stable. And the LIVE path defers to the next macrotask
    (`disconnectOutput` dispatches the callback BEFORE returning, so a
    synchronous mutation would splice the array while litegraph still holds a
    slot index into it), coalescing a drag's event burst into one pass. That
    pass also short-circuits when growth changes nothing, since it would
    otherwise re-derive the node height on every single wire.
- **Toggle semantics — identical to §6.4's**, own local
  `_parse_toggles`/`DEFAULT_TOGGLES` (adapted, deliberately not imported:
  a malformed value must log as "EPS Distributor", never misattribute to the
  sibling, and `_unwrap_toggles` has no counterpart here since there is no
  `INPUT_IS_LIST`; `nodes_cross.py` set the same own-your-helpers precedent).
  A slot is ENABLED unless its key is present and **explicitly boolean
  `false`** — absent, `null`, `0`, `""` all mean enabled (the "ComfyUI-only
  must work" floor: a hand-edited workflow or an API caller that never heard
  of this widget still gets every output). Keys outside `out_1..out_16` are
  ignored. Malformed or non-object JSON → every output enabled + a logged
  warning, never an exception.
- **`distribute`** returns a fixed-length `MAX_OUTPUTS`-tuple every time: the
  SAME image object (no copy) per enabled slot, else a fresh
  `ExecutionBlocker(None)`. **All-off is VALID** — all blockers, no error,
  queue succeeds — mirroring
  §6.4's all-off decision, just distributed per-slot. An unwired disabled
  slot is inspected by nothing, hence harmless.
- **Why a per-slot blocker is possible at all** (the load-bearing mechanism,
  verified against the rig's own ComfyUI v0.28.0 before any code was
  written): `get_output_from_returns` rewrites a return into "every output
  blocked" ONLY when the WHOLE return value IS an `ExecutionBlocker`
  (`execution.py:394-395`). Ours is always a tuple, never a bare blocker, so
  that expansion never fires and the mixed tuple passes through untouched
  (`:396`). Each blocker then does its job at the CONSUMER: core's
  `process_inputs` blocks a downstream node the moment ANY resolved input is
  a blocker. So a disabled `out_N` skips only the branch wired to it, while
  a sibling branch on an enabled slot sees the real image and runs in the
  very same pass.
- **Deliberately NOT declared** (each would be actively wrong here):
  `OUTPUT_IS_LIST` — the values are one-per-SOCKET for parallel branches, not
  lists for a further fan-out; `INPUT_IS_LIST` — nothing fans in; and
  `IS_CHANGED` — both inputs are ordinary tracked inputs already covered by
  default input-hash caching, with no other state to go stale. This node
  also stays inside §6.4's hard rule: it never inspects the graph, so it
  cannot violate "graph inspection may change what a node REQUESTS, never
  what it RETURNS."
- **`image` IS lazy, and the request decision is WIRING-AWARE (2026-07-27b,
  after the owner's real workflow caught the toggles-only rule):** the first
  fix skipped the upstream only when every one of the fixed slots read
  disabled in `toggles` — but a workflow restored from disk replays a saved
  `toggles` that names only the VISIBLE slots (litegraph's `configure()`
  restores `widgets_values` last, clobbering any attach-time prune), so
  out_4..out_16 read enabled and his KSampler still ran, feeding sockets
  that don't exist on the node. Reproduced on the real restore path.
  `check_lazy_status` now carries hidden `prompt`/`unique_id` (§6.4's
  Switcher precedent) and requests `image` only when some ENABLED slot has
  a CONSUMER (`_wired_slots` scans the prompt for links `[unique_id, n]`);
  an unreadable graph degrades to the old any-enabled rule, never the
  reverse. Still §6.4-clean: the graph feeds only the REQUEST;
  `distribute`'s RETURN stays a pure function of `toggles` + `image`, with
  one addition — `image is None` (only reachable after a decline) returns
  blockers for EVERY slot, so a `None` can never ride the tuple, and
  `prompt` in the input signature means any rewiring re-executes rather
  than replaying that cached state into a newly-wired consumer. The
  frontend half (re-prune from `onConfigure`, which fires after
  `widgets_values` restore for both workflow-load and paste) is now just
  state hygiene, not correctness.
- **`image` IS lazy, for the all-off case only** — superseded by the entry
  above, kept for the original question's record (owner question 2026-07-27:
  "if this is at the end of a workflow, and all of the checkboxes are off,
  should the workflow run up to this point?"). Measured on the rig before
  answering: it DID still run — a non-lazy input is resolved before the node
  executes, so an entire upstream chain did its work only to have every
  output blocked and nothing consume any of it. `check_lazy_status` now
  returns `[]` when every slot is off and `["image"]` otherwise, which is a
  real branch skip (an upstream that is never REQUESTED is never added to the
  execution graph — `comfy_execution/graph.py`'s `TopologicalSort.add_node`
  `is_lazy` branch), and makes this node consistent with §6.4's Switcher,
  whose all-off case already skipped its upstream. Still inside the §6.4
  rule: the decision reads only `toggles`, an ordinary tracked input in the
  cache key, never the graph — and what the node RETURNS on that path is
  all blockers whether or not `image` was resolved, so declining it cannot
  change the result, only the work done to reach it.
  - **The frontend has to record hidden slots as `false` for this to fire.**
    The backend has a fixed `MAX_OUTPUTS` slots and treats an absent key as
    enabled (the no-frontend floor), but the node only shows `Outputs` of them
    — so with the default 3 visible and all three switched off, out_4 upward
    still read as enabled and the upstream still ran. `pruneToggles` therefore
    writes `false` for every hidden slot (they cannot be wired to anything —
    they are genuinely removed from `node.outputs`), and clears the entry for
    any slot a count INCREASE just revealed, so a revealed socket always
    starts enabled. Verified end to end on the rig with the exact string the
    UI produces.
- No torch/ComfyUI import at module scope (`ExecutionBlocker` is imported
  lazily, only on the at-least-one-disabled path).
- **The toggle geometry, and why it is simpler than §6.4's** (verified against
  frontend 1.45.21's own extracted TS, not assumed). Clicks on the output side
  DO reach `node.onMouseDown` — but `_processNodeClick` runs its outputs loop
  first and `return`s on
  `isInRectangle(x, y, socketX-15, socketY-10, 30, 20)`, starting a wire drag
  instead. So the hard rule is: **a toggle box's right edge must be strictly
  left of `socketX − 15`.** Three consequences:
  - The output hit box is a FIXED 30×20 regardless of label text, unlike the
    input side's conditionally label-aware region — so §6.4's
    `20 + name.length*7` heuristic must NOT be ported here. The box uses a
    fixed `ROW_GAP` (92, reused from §6.4's validated `ROW_MIN_X`) measured
    leftward from the socket, which keeps the geometry a PURE function and
    clears the boundary by ~77px.
  - The drawn label reaches further left than that hit box: `NodeSlot.draw()`
    renders an output's name at `pos[0] - 10` with `textAlign = 'right'`, so
    the text grows leftward from there. `ROW_GAP` clears that too for the
    default 5-6 character `out_N` names (a RENAME makes them unbounded, which
    the next entry covers).
  - **No row-0 collision with the `image` input.** `out_1` shares row 0 with
    it, but a normal slot's mousedown `boundingRect` is only
    `NODE_SLOT_HEIGHT` (20px) wide — `LGraphNode._measureSlot` sets
    `boundingRect[2] = slot.isWidgetInputSlot ? BaseWidget.margin :
    LiteGraph.NODE_SLOT_HEIGHT` — NOT the wider `20 + name.length*7` that
    `getNodeInputOnPos` uses for hover/link-drop only. At the 200px width
    floor the toggle sits at x≈87–99 against an input region of x≈0–20.
  `tests/test_distributor_js.py` pins the `right edge < socketX − 15`
  INEQUALITY (not the margin) across probe widths, so `ROW_GAP` can change
  without the guarantee silently lapsing.
- **Outputs are renamable** (owner ask 2026-07-27), the output-side twin of
  §6.4's row rename: double-click an output — either its socket
  (`onOutputDblClick`) or anywhere else in the row (`onDblClick`, which is
  where our toggle box lives, the two being mutually exclusive per click) —
  and set a display label. `output.name` is never touched, so a rename can
  never repoint a wire or move a `toggles` key; empty resets to `out_N`.
  Because a label is drawn LEFTWARD from the socket, `toggleBoxRect` takes
  the label's reach and pushes the box further left when needed — the fixed
  `ROW_GAP` is a floor, not an addition, and the hard `socketX − 15`
  inequality is pinned at label lengths up to 120 characters.
- **Lowering the visible count never destroys a wire.** §6.5's rule
  ("never leave a dangling wire") generalized from a boolean to a range: the
  request is clamped back UP to the highest WIRED slot rather than reverted to
  its previous value, so everything provably-unwired above it still hides, and
  the user gets a toast naming the socket. "Wired" checks BOTH `output.links`
  and `output._floatingLinks`, mirroring `LGraphCanvas`'s
  `hasRelevantOutputLinks`, because a missed link would be silently REMOVED —
  the same check (and the same function, verbatim) as §6.5's, which was
  `.links`-only until v0.34.0; the two are kept in lockstep.
- **Live-verified on the rig 2026-07-27, 5/5** (LoadImage → Distributor →
  three SaveImage branches): all-on saves 3; `out_2` off saves exactly the
  other 2; two off saves exactly 1; ALL off reports `success` with nothing
  saved; `{"out_2": null}` stays enabled.
- **§6.10 estimator.** A consumed output toggled off (`toggles` `{"out_N":
  false}`; the key is the fixed `out_N` whatever the socket is renamed to)
  carries an `ExecutionBlocker`, which blocks its consumer outright, so
  `sourceCount` returns the known-blocked `{count: 0, atLeast: false}` for it
  (a multiplier fed by it reads 0 runs); an enabled slot falls through to the
  generic mapped-node rule. Unlike an all-off switcher this is NOT a lazy skip:
  the Distributor still runs and the multiplier's lazy input receives the
  blocker, so the multiplier is skipped whole, matching the 0.


**`Outputs` is a FLOOR, not a record (v0.89.0, owner: "if you remove items
from the output, the slots don't go away. This is inconsistent with other
nodes").** Auto-grow used to WRITE the grown count back into the property,
which made growth permanent and indistinguishable from a number the user
typed -- so unwiring dropped `highestWiredSlot` while the property still
remembered the old total, and the node never shrank. The visible count is now
DERIVED live: `clamp(max(Outputs, highestWiredSlot + 1), MIN, MAX)`. Only the
wired-floor refusal (never hide a wired socket) still writes the property;
the auto-grow spare never does. Unwiring therefore shrinks the node on its
own with no separate shrink path, matching §6.17 Number Controller's fully
derived row count -- which is the consistency the owner meant. A user who
types `Outputs = 8` still always gets at least 8.

**Migration.** Workflows saved before this carry the old grown number baked
in, so `healMigratedOutputsProperty` runs on restore: a stored value greater
than the default AND `<= highestWiredSlot + 1` is consistent with having been
auto-grown, and resets to the default so it can float again; anything larger
exceeds what auto-grow could have produced and is kept as deliberate. The
ambiguous case is safe -- a user who really set 10 with 9 wired still derives
`max(3, 10) == 10`, visibly identical either way. Known gap, documented in the
function: with NOTHING wired at restore there is no evidence to tell a
grown-then-abandoned value from a deliberate one, so it is kept.

## §6.12 `EPSCheckpointSwitcher` (display: "EPS Checkpoint Switcher") — tick N checkpoints, run N times

**Empty selection reads as all-off (v0.108.0).** `nodes_switcher.
_switcher_is_statically_all_off` recognizes this class by its literal
`selection` (a JSON array with no string entry), so the Run Multiplier's lazy
`model`/`clip`/`vae` skip an empty Checkpoint Switcher exactly as they skip an
all-off Model Switcher (§6.4), and the panel dims every output link while
nothing is ticked (owner tag `EPSCheckpointSwitcher:empty-selection`, same
mechanics as §6.4's dim). A wired `selection` is not statically knowable.

**Bulk-load VRAM parking (v0.80.0 sweep-performance round).** With ≥2
ticked checkpoints, `execute` ends by best-effort moving every loaded
component's weights to its own `offload_device`
(`_offload_after_bulk_load`; MODEL is the patcher itself, CLIP/VAE wrap
theirs as `.patcher`). Why: `comfy.sd.load_state_dict_guess_config` picks
each load's INITIAL device from free-VRAM-at-that-instant
(`model_management.unet_inital_load_device`), so early checkpoints of a
bulk load can land straight on the GPU — and since a plain load never
registers in `current_loaded_models`, core's `free_memory` can NEVER evict
them: they squat on VRAM for the whole queue (worst case forcing lowvram
sampling). Every move is individually guarded (never raises, logs debug,
skips odd shapes); one ticked checkpoint is untouched. Also documented by
the same round's research: core holds CPU RAM ≈ N × checkpoint size for
the whole queue (our list keeps the patchers alive; core's RAM-pressure
eviction is structurally blind to live ModelPatcher entries) — inherent to
the list design, roadmap `docs/plan/ROADMAP-sweep-performance.md`.


- **Separator-insensitive names (v0.71.0, §7.6; owner report 2026-08-22).**
  `selection` stores the SAVING machine's `folder_paths` spelling;
  `execute` and `VALIDATE_INPUTS` resolve each name through one rule —
  exact listed match, else the single listed file equal after `\`→`/` on
  both sides (index built once per call); a normalized collision (two
  listed files differing only by separator, legal on Linux) is no match +
  a warning naming both; an unresolved name keeps the missing→skipped
  path. No case folding, no trimming. The panel
  (`resolveSelectionSpelling`, via `path_heal.js`'s `healComboValue`) keys
  rows by LOCAL spelling so foreign-spelled ticks display correctly
  regardless of the setting, and with `EPSNodes.HealModelPaths` on
  rewrites the stored strings to the local spelling at reconcile (direct
  widget write, no callback, order preserved); off leaves them alone.
  Rig-verified 2026-08-22 (Windows spelling accepted by `/prompt`, the
  LOCAL path reaches the loader).

The grouped answer to "try the same prompt across several models" (owner ask
2026-08-01). Tick checkpoint FILES in a panel; ONE queue emits four
index-aligned `OUTPUT_IS_LIST` lists — `model`/`clip`/`vae`/`label` (label =
filename stem) — one element per ticked checkpoint, in a stable order, so
core list fan-out runs everything downstream once per checkpoint with that
checkpoint's OWN model+CLIP+VAE travelling together. Three per-type
switchers (§6.4b) cannot express this: separately-wired axes zip (§6.9), and
model/CLIP/VAE from one checkpoint must never drift out of alignment.

- **State is one `selection` STRING widget** (optional, default `"[]"`,
  Vue-hidden per §7.5): a JSON ARRAY of checkpoint filenames exactly as
  `folder_paths.get_filename_list("checkpoints")` spells them, order =
  emission order. ONE widget, deliberately — a per-row grown-widget design
  was rejected because `widgets_values` restores POSITIONALLY, so a variable
  widget count mis-restores saved workflows; a single JSON value is
  restore-proof. Empty/omitted = nothing ticked (no sockets to default-
  enable, unlike §6.4's toggles) → the §6.4 all-off convention: four
  `[ExecutionBlocker(None)]` outputs, queue succeeds, downstream skips.
- **Loading = core's own.** Per name: `folder_paths.get_full_path_or_raise`
  + `comfy.sd.load_checkpoint_guess_config(..., output_vae=True,
  output_clip=True, embedding_directory=...)`, `out[:3]` — read off
  `CheckpointLoaderSimple` (nodes.py ~:609), not guessed; the actual call
  lives in one seam (`_load_checkpoint`) that tests monkeypatch. A selected
  file that has vanished from disk is SKIPPED with a warning (one stale tick
  must not sink the sweep); every-file-missing → the blocker path; any other
  load failure (corrupt file) propagates like the core loader's would.
  Repeat queues don't re-load: ComfyUI caches node OUTPUTS by input hash, so
  an unchanged `selection` never re-runs execute at all.
- **`VALIDATE_INPUTS`** fails the QUEUE, naming the files, only when EVERY
  ticked name is unknown (owner decision 2026-12-22, v1.53.0; it refused on
  the first unknown name before). With some left, `execute` skips the missing
  ones. `IS_CHANGED` = the files the names resolve to right now, so a file put
  back on disk joins the next run; it also sends `eps-checkpoint-switcher-missing`
  `{missing: [names]}` to the queueing client (a warning toast), because core
  calls it on every run and `execute` only when nothing is cached (with
  `--cache-none` core never calls it, and only the log line remains). A listed
  link whose target is gone counts as missing.
  Degrades to True whenever `folder_paths` is unavailable (bare import).
- **Route** `GET /eps_ckpt/checkpoints` → `{"checkpoints": [...]}` feeds the
  panel; no loopback gate (same list `/object_info` already exposes to every
  viewer). Registered defensively like the grid/frame-saver routes.
- **Panel** (`web/eps_image/checkpoint_switcher.js`): an `addDOMWidget`
  checkbox list — filter (substring, keydown-stopPropagation'd),
  folder-grouped rows, count line, ⚠ rows for selected-but-missing files
  (still untickable-off, never silently dropped from the JSON), empty/error
  +Retry states, ~320px width floor. Writes `selection` re-sorted to the
  SERVER list's order (click order is not emission order), missing names
  appended after. Restore-safe via the §7.2 `wireConfigureReload` pattern:
  `onConfigure` chained, and both it and the fetch reconcile through one
  shared reload so whichever finishes last wins. No window-level listeners
  at all (§7.5 trivially satisfied).
- **Memory note** (docs duty, not code): N ticked checkpoints load N models
  in one queue; ComfyUI's model management offloads between runs, but users
  should start small — README says so.
- Live-verified on the rig (2026-08-01, placeholder checkpoint files):
  object_info shape; route list; panel render/group/count; tick/untick
  writing server-ordered JSON; save→reload restoring ticks; ⚠ missing row;
  filter; empty-selection queue succeeding through a real `VAEDecode`
  consumer (blocker path); queue-time rejection naming an unknown file.
  Real model loading needs real checkpoints — checklist item for the owner's
  machines.

## §6.13 `EPSLoraPicker` (display: "EPS LoRA Picker") — folder-scoped browse, favorites, recents → stack

**"Live sync" round (v0.97.0, owner asks: drag to reorder the Selected
loras; link a loader instead of a one-shot Send button).**
1. **Drag-to-reorder the Selected list.** Each Selected row grows a ≡
   handle to the left of its on/off checkbox; dragging it reorders
   `selection.loras` — the order loras apply and are emitted in
   (`nodes_picker.py`'s `build`), and what gets saved. Wired exactly like
   the M3 favorites drag (pointerdown + `setPointerCapture` +
   `stopPropagation` on the HANDLE only, so the checkbox/strength/remove
   controls and the canvas itself are never touched by a drag start; the
   dragged element is never reparented, only the others move around it)
   and retargeted at the Selected list/its own row-order array. The pure
   reorder math is `moveSelectedRow(rows, fromIndex, toIndex)`, exported
   and unit-tested directly. The drop commits through the same
   `writeSelectionWidget` funnel every other selection edit already uses,
   so undo behaves identically; dragging near the top/bottom edge
   auto-scrolls the list (a plain per-pointermove nudge, no timer to
   leak). Works in both the classic canvas renderer and Vue nodes mode —
   the same pointer-capture shape the M3 favorites drag already needed
   for both.
2. **The M2/M4 "Send to loader" row is now "Link to."** Choosing a
   loader in the combo is an explicit, PERSISTED link
   (`PROP_LINKED_LOADER`, `'Linked loader'` — the `PROP_SELECTED_SPLIT`/
   `PROP_BROWSE_PATH` property convention: `addProperty` every attach, a
   saved value wins later via configure's property loop), not a
   transient click target — the combo's first option is "Not linked."
   The single-candidate auto-adopt M2/M4 shipped is GONE for good: only
   an explicit combo pick, or a link restored from the workflow, may ever
   populate it (§6.3 "never guess," taken further). Once linked, EVERY
   change to the selection — add, remove, on/off, strength, the new drag
   reorder, and an EXTERNAL write from the Lora Loader State Controller
   or the Universal State Controller — pushes to the loader
   automatically, debounced 150 ms so a burst of rapid edits (typing or
   dragging a strength) collapses into one write; restoring state
   (workflow load, undo/redo, the tab-switch rebuild, a background feed
   refresh) never syncs on its own. Linking a picker with an EMPTY
   selection never touches the target's existing rows — but once at
   least one write has landed, clearing the selection back to zero
   mirrors an empty list through, same as any other change. No toast per
   sync: the status span carries it (`Synced N lora(s) → <loader title>
   #<pathId>`), with a toast only on a FAILURE TRANSITION (not every
   repeated change while a link stays broken) or when DaSiWa's loud lossy
   row set changes. A deleted target keeps its remembered link (an undo
   restores it) and the status re-probes fresh on every repaint so it
   stops looking stale the instant the graph heals. Reuses
   `SEND_ADAPTERS`/`probeSendTarget`/`resolveSendTarget`/
   `findSendCandidates` and both bridges unchanged — no per-family write
   logic duplicated.
3. **Lead review, then rig-verified on a real rgthree Power Lora Loader
   (2026-09-17).** Three fixes on top of the agent's build:
   - A deleted target gets its own message (`linkedTargetGoneMessage`,
     fail code `target-gone`). It names the loader and says undo brings it
     back. The generic "no loader in graph" text read as if the link had
     never been made.
   - The status re-probes BEFORE trusting the last successful sync, so it
     no longer says "Synced" after the loader is deleted.
   - A link RESTORED from the saved workflow counts as already synced
     (`linkedSyncedOnce`). Otherwise emptying the picker after a reload
     left the loader holding a stale row.

   Verified live on the rig:
   - No auto-link with one loader in the graph.
   - Linking copies at once; linking an empty picker leaves the loader's
     rows alone.
   - Strength edits sync once after the pause; toggles and removals sync.
   - A real mouse drag reorders both the picker and the loader.
   - Reopening a workflow writes nothing (a row hand-edited into the saved
     loader survived), and the restored link keeps syncing, down to empty.
   - Unlinking stops writes.
   - A deleted loader shows the clear status, with one toast across
     repeated edits.

**Two tab-switch fixes (§7.9, sweep 2026-08-31/09-01): the drill-down folder
now survives a rebuild, and a mid-typed strength value is flushed instead of
lost.**
1. **The drilled-down folder position is now a node PROPERTY.**
   `drillPathAfterReload` already kept the drill-down sticky within an
   already-live panel's OWN session (a background feed refresh, the
   controller's apply) — but `state.path` itself starts at `[]` on every
   fresh `createState()`, and a tab switch/undo/redo recreates the node
   (§7.9), so that stickiness had nothing to compare against after a
   rebuild: the panel silently reset to the scope root. `PROP_BROWSE_PATH`
   (`'Browse folder'`) carries `[scope, ...path]`, written back
   (`syncBrowsePathProperty`) from every site that changes `state.path`
   (`setScope`, both breadcrumb click handlers, a folder-row click,
   `reloadFromWidget`'s own reconcile). Restore is the §7.9 two-phase
   pattern, because the property (best-effort read in `createState`, or a
   later `onPropertyChanged`) and the CONFIRMED scope
   (`state.selection.scope`, the widget's own independent restore race) can
   land in either order: `resolvePendingPathSeed(pending, currentScope)` is
   the pure decision core — `'keep'` while the scope hasn't been confirmed
   yet (never discarded on a mismatch alone, since "not yet" and "genuinely
   a different workflow" look identical from here), `'discard'` for nothing
   pending, or the path to adopt once the scope agrees — and
   `tryApplyPendingPathSeed` applies the verdict from BOTH
   `reloadFromWidget` (covers the property landing first) and the
   `PROP_BROWSE_PATH` `onPropertyChanged` handler (covers the widget landing
   first), idempotent either order.
2. **A strength edit in progress at teardown is now flushed, not
   discarded.** `commitActiveStrengthEdit`'s existing guard (review
   2026-08-09: `replaceChildren()` destroys a focused input without firing
   change OR blur) only runs from this module's own `render()` — but a tab
   switch/undo-redo/workflow reload tears the DOM widget down WITHOUT ever
   calling back into `render()` (§7.9), so that guard never got a chance to
   fire for the involuntary-teardown case, and a strength value the user was
   mid-typing (never yet blurred/changed) vanished along with the input that
   held it — the notebook.js textarea bug (§7.9) again, for a number field.
   `wireNodeCleanup` closes the gap: chained onto `node.onRemoved` (never
   replaced, `wireConfigureReload`'s own posture), it calls
   `commitActiveStrengthEdit(state)` on teardown — the same
   `document.activeElement`-scoped flush §7.9 requires, just triggered from
   the one path this module previously had no hook into.

**Split divider + Send at the bottom (v0.78.0, owner asks 2026-08-23).**
`.eps-lp-split-divider` sits between the Selected list (top) and the
browser (below); root order is now selected-header → selected-list →
divider → browser → send → status (the Send row is purely repositioned —
same `renderSend` internals). Pointer-captured drag (the `wireFavoriteDrag`
shape: capture on pointerdown, all four listeners retargeted at the divider
and removed via one `detach()`; a synthetic pointer that cannot be captured
warns and aborts — probe artifact, not a bug). Dragging while
`Auto-grow with selection` is ON flips it OFF first (`ensureFixedForDrag` —
the corner-drag "hand on the height" rule; no toast, the divider tooltip
explains). The fraction persists as `node.properties['Selected split']`
(clamped 0.15–0.85 until v0.100.1, now 0.05–0.95; default 0.5) — a PROPERTY, not a widget (§8-safe),
restored through litegraph's own configure loop and re-applied by
`applySplit`, which under auto-grow clears the inline override back to the
base CSS so a dragged fraction never leaks into grow mode; a
`ResizeObserver` on the root re-applies on node resizes. Pure helpers
`clampSplitFraction`/`splitHeights` (floors scale down proportionally on
degenerate totals, never negative)/`splitFractionFromNode` are the
headless test surface.

**Divider tracks the pointer (v0.100.1, owner report 2026-10-27: "it
doesn't follow the drag of the mouse, and there is a limit … so the top
section is always very small").** Two defects, both rig-reproduced:
(1) *Squeeze:* fixed-mode `.eps-lp-selected-list` was `flex: 0 1 auto` and
`.eps-lp-browser` `flex: 1 1 auto`, so on overflow the two shrank in
proportion to their flex BASES — and the browser's basis was its whole
list (60 loras ≈ 1300px). A 229px split rendered at 69px (the 2-row
min-height), and a drag moved the divider a fraction of the pointer.
Fix: `setSelectedListHeight` pins the list with inline `flex-shrink: 0`
(+ basis/max-height), and the browser's basis is now `0` so it takes the
remainder. (2) *Zoom:* the drag divided SCREEN px (`clientY`) by a LAYOUT-px
total, so the divider moved 1/zoom × the pointer (1.67× at 0.6). Fix:
`panelScale(rect.height, offsetHeight)` reads the live CSS-transform zoom
(classic overlay and the Nodes 2.0 TransformPane alike) and
`dragSplitFraction(startTopPx, Δy, scale, total)` works in layout px from
the list's RENDERED height at drag start (no first-move jump when a floor
had overridden the fraction). `ensureFixedForDrag` now seeds
`Selected split` from the on-screen height before flipping auto-grow off,
so a press never jumps either; `applySplit` honours an in-flight drag's
live fraction if a repaint lands mid-drag. Range widened to 0.05–0.95 —
the pixel floors (2 rows top, 80px = breadcrumb + search + a row bottom)
are the real stops now. Divider 8 → 12px with a centred grip.

**Same bug, Notebook pane splitter (v0.100.2).** The shared-panel-code
sweep after v0.100.1 (every `clientX/Y` delta in `web/`) found one sibling:
notebook.js `wireSplitter` added screen-px pointer travel to the left pane's
screen-px `getBoundingClientRect().width` and wrote the sum as a layout-px
`flex-basis` — a jump on the first move and 1/zoom tracking after it. Now
`startWidth = offsetWidth` (layout) and the pure `splitterLeftWidth(start,
Δx, panelScale(…), root.offsetWidth)` divides the travel by the zoom (same
[80, root − 160] clamp). `panelScale` is a hand copy of picker.js's — keep
them in step. Every other drag in `web/` compares like with like (client
coords against rects, or a threshold on raw travel) and needs no change.
Rule for new code: a pointer delta is SCREEN px; divide it by
`panelScale(rect, offset)` before adding it to any layout size.


**Height policy (v0.73.0, owner report 2026-08-22: "it should not change
the overall height of the node once a user sets it … the top section
should scroll in those instances and split the height with the bottom
section").** A boolean node property **`Auto-grow with selection`**
(default `true`, serialized with the node) decides who owns the height.
ON = the v0.61.1 behavior: the Selected list sizes to content and
`syncSelectedGrowth` grows/shrinks the NODE per row. OFF = the user owns
it: the node never moves on a selection change (a controller apply
included), the Selected list scrolls inside a `max-height: 50%` share
(`.eps-lp-fixed` root class) and the browser takes the rest, and
`getMinHeight` floors at header + `FIXED_SELECTED_ROWS` (2) rows + browser
minimum so the node can actually be shrunk. The flip to OFF is AUTOMATIC
on a manual corner drag: `installManualResizeWatch` chains `onResize` and
counts a resize as the user's exactly when litegraph's canvas drag is the
caller (`app.canvas.resizing_node === node` — set for the whole gesture by
LGraphCanvas's resize `onDragStart`, cleared in its `finally`; every
`onDrag` goes through `node.setSize` → `onResize`) AND the call is not one
of ours (`state.programmaticResize`, raised by `programmaticSetSize` around
every setSize this file issues) — so core's post-load floor, `configure`'s
size restore and other extensions' `setSize` are never mistaken for the
user's hand. Properties turns it back ON (`onPropertyChanged` chained; an
OFF→ON flip lifts the node to the full-list floor once, then growth
resumes); a toast names the way back the moment it flips off. Vue-nodes
mode: the Vue resize handle never sets `resizing_node`, so there the
switch is the Properties toggle only (§7.5's known-degraded renderer) —
never a heuristic that could misread a load as a drag. Rig-verified:
grows on add (338→416), a simulated corner drag flips the property and
holds the height through a full-library apply (376→376) with the Selected
list scrolling, flipping the property back lifts to the floor (520).

**v0.68.1 audit round:** (1) the `GET picker` feed fetch is SHARED across
every picker node — one in-flight promise + a 3 s TTL (`fetchFeed`); every
mutation success stale-marks it through `invalidateInFlightLoad`, each
node keeps its own `loadToken` (a tab switch re-created N pickers and
fired N identical fetches); server-side the previews sweep (one stat per
lora) runs in a worker thread and is reused for 20 s while the lora list
is byte-identical; (2) search is debounced 120 ms and the flat search
view caps at 200 rows plus an "…N more — keep typing" row; (3) one Add =
one browser repaint (owned by `recordRecent`, response repaint
change-gated by `sameFileOrder`), the first-click highlight is a class
toggle (`setHighlightedFile`), the Send-row candidate walk is memoized per
synchronous run; `scheduleSendRowRefresh` coalesces on the root graph and
walks the whole workflow; (4) the send-adapter registry surface is
`{label, probe, write}` — the per-family `find` key was dead since v0.64.0
and is gone; the bridges' root-only `findPllNodes`/`findDasiwaNodes` were
marked unused then and removed 2026-11-15, with `probePll`'s unreachable
"nothing picked" leg (a null node now probes as `wrong-type`, as
`probeDasiwa` always did).

The answer to the owner's three LoRA-navigation pains (research round
2026-08-09, roadmap `docs/plan/ROADMAP-lora-picker.md`): the flat lora list,
no per-workflow "one folder + its subfolders" scope, and no favorites or
recently-used anywhere in the ecosystem. Category `EPSNodes/LoRA`. Module
`lora_library/nodes_picker.py`; panel `web/lora_library/picker.js`; store
`lora_library/lora_picker_store.py`; routes
`lora_library/routes_lora_picker.py` (§5 table). Deliberately NOT a
loader rebuild: it emits the same outputs §6.2 does and reuses §6.2's own
apply/text helpers, so it drops in anywhere Apply LoRA Set does.

- **State is one `selection` STRING widget** (optional, default `""`,
  Vue-hidden per §7.5 — the §6.12 restore-proof single-JSON-widget
  pattern, same rationale verbatim): `{"scope": "<folder path, forward
  slashes, \"\" = whole library>", "loras": [{"file", "on", "strength",
  "strength_clip"?}]}`, `loras` order = stack order, unique by `file`.
  `scope` is the PER-WORKFLOW folder restriction — it serializes with the
  workflow and is pure view state: execution ignores it, and it is
  EXCLUDED from `IS_CHANGED` (re-scoping a browse must not re-run the
  graph). Unparseable/wrong-shaped `selection` ⇒ logged warning + treated
  as empty — never fail the queue on view state.
- **The favorites/recents store** is ONE JSON file `lora_picker.json`
  directly inside `library_dir` (the §6.5-presets placement rationale:
  exactly one file, shared cross-machine like the notebook/sets/presets):
  `{"format": 1, "favorites": [names], "recents": [{"file","ts"}]}` —
  names stored forward-slash normalized (a set written on Windows must
  match on POSIX, the §4 separator rule), favorites in insertion order,
  recents newest-first capped at 30, dedup-by-file on both. Mirrors
  `resolution_presets_store.py`'s error family + degrade posture
  verbatim: reads degrade (missing/malformed/unreachable ⇒ warned empty),
  writes raise `PickerStoreError` ⇒ 400 naming the unreachable folder;
  §3.5 `ConflictError` supported via optional `base_mtime` — but the
  favorite/recent ROUTES deliberately never send one: a star click or a
  recents stamp must not 409; the read-modify-write race between two
  machines inside the same second is accepted and self-heals on the next
  write. (Within one server the store's per-path lock serializes them,
  §3.5.)
- **Node execution**: parse `selection`; for each `on` row resolve the
  file via `sets_store.resolve_lora` (the §4 separator-insensitive,
  rgthree-lenient match — a selection saved on the PC must resolve on the
  Linux box); unresolvable ⇒ warn + skip, never fail the run (§6.2's
  missing-lora posture). Outputs `(model, clip, lora_stack,
  trigger_words, loras_text)` — §6.2's exact shape: `model`/`clip`
  optional passthrough patched via `LoraLibraryApplySet._apply_stack`
  (reused, not copied); `lora_stack` = `[(resolved, strength,
  strength_clip)]` with `strength_clip` defaulting to `strength`;
  `loras_text` via §6.2's `_loras_text`. `trigger_words` = each enabled,
  resolved row's SIDECAR text file (`<lora path with extension replaced
  by .txt>` — the ecosystem's activation-text convention), read UTF-8
  best-effort, stripped, capped 4096 chars/file, non-empty ones joined
  `", "` — no sidecar anywhere ⇒ `""`. Empty/all-off selection ⇒
  passthrough + empty stack + empty strings — NOT a blocker: the picker
  is a source, not a gate (§6.4's all-off convention is for gates).
  `IS_CHANGED` = canonical dump of the parsed rows PLUS each row's
  sidecar-txt mtime (edited trigger words re-run; `scope` excluded);
  `VALIDATE_INPUTS` ⇒ True (§6.2's dynamic-combo rationale).
- **Panel** (`web/lora_library/picker.js`, §6.12's panel conventions:
  `addDOMWidget`, hidden `selection`, restore-safe via the §7.2
  `wireConfigureReload` shared-reload pattern, keydown
  `stopPropagation`, no window-level listeners, ~360px width floor).
  *(Layout amended in v0.61.1 — see the **Layout round** note further
  down this bullet: the scope chip row is gone, search sits under the
  breadcrumb. The original layout, as first shipped, follows.)*
  Top→bottom: **scope chip** (`Whole library`, or `📁 <scope>` + ✕
  clear); **Selected (N)** rows — on-toggle, basename (full path in
  `title`), strength number input (−10..10, step 0.05), ✕ remove —
  rendered FROM THE WIDGET ALONE so a failed server fetch can never blank
  the user's saved selection (the v0.52.1 lesson as a design rule;
  rows the server list can't confirm show ⚠, §6.12's convention);
  **browser** — breadcrumb (scope root ⇒ current folder), then at the
  root listing only: `★ Favorites (n)` / `🕘 Recent (n)` pseudo-folders
  (always ALL favorites/recents, unfiltered by scope), then folders
  (name, lora count, a `Scope` pin that sets `selection.scope`), then
  loras (★/☆ star toggle → `POST picker/favorite`, optimistic +
  revert-on-failure; `＋ Add`); **status line** with §7.2-style error
  state + Retry. The folder TREE is derived client-side from the §5
  `GET picker` list (forward-slash split — no tree route; matches how
  rgthree's own chooser gets nested paths). Drill-down position is
  transient; only `scope` persists — and since v0.67.2 it is STICKY
  across anything that keeps the scope (owner report 2026-08-20: "pick a
  folder, the node goes back to the root library after a few seconds" —
  the background feed fetch landing after the instant cached paint ran
  the same wholesale reset as a workflow restore). `reloadFromWidget`
  now keeps the path through `drillPathAfterReload` (trimmed to the
  deepest folder the fresh list still contains) and resets it only when
  the SCOPE changed; view + search reset on that same condition.
  **Layout round (owner ask 2026-08-14, v0.61.1)** amends the panel:
  (1) the standalone scope chip row is GONE — the breadcrumb root carries
  the scope identity + tooltip, and clear-scope is a ✕ at the crumbs
  row's right edge (scoped only); (2) the search field sits UNDER the
  breadcrumb, and its corpus is the current browse FOLDER (scope +
  drill-down; whole library only at the library root) — matching and
  labels are folder-relative, the placeholder names the folder;
  (3) the standing lora total left the status line for the
  `library_loras` node property (right-click → Properties; refreshed on
  every feed load, per-machine) + the root crumb's tooltip — the status
  bar COLLAPSES entirely once loaded cleanly (it still appears for
  Loading/error+Retry); (4) the Selected list never crops or scrolls:
  it sizes to content and `syncSelectedGrowth` grows/shrinks the NODE by
  the row-count delta (`SELECTED_ROW_PX`), with `getMinHeight` carrying
  the same per-row term so a manual resize can't crop it either;
  **Click-to-load (v0.64.0, owner ask 2026-08-14, pinned choice):** the
  first click on a browser lora row HIGHLIGHTS it
  (`.eps-lp-row-active`); clicking the same row again loads it — exactly
  ＋ Add. Buttons/inputs inside the row keep their own jobs (one
  `closest('button, input')` guard on the row, not stopPropagation in
  every child); ghosts stay click-inert. A just-added lora becomes the
  highlighted row, and added rows always land with `on: true` (both
  directions pinned: `addLora` writes it, and a restored row missing
  `on` defaults to true).
  **Controlled from outside (v0.64.0):** the picker is a §6.3 target
  family — the controller captures/applies its `selection`, and
  `node.__epsLpReload` (published at attach) is the seam an external
  write pokes to repaint the panel. The Send row's own candidates are
  nested-aware too (one `walkLiveNodes` walk matched on the adapter
  registry's comfyClass keys; combo values are PATH ids).
  (5) the Send row leads with a `Send to` label whose tooltip — and the
  no-target message — say the row is OPTIONAL, because the picker
  applies its loras itself via model/clip (the owner's own "no loader in
  graph" confusion, made unrepeatable). Add appends `{file, on: true,
  strength: 1}` (duplicate Add scrolls to the existing row instead) and
  fires `POST picker/recent` — recents record at SELECTION time, the
  roadmap's decided M1 recording point. A favorite naming a lora NOT
  installed on this machine renders dimmed `⚠ not installed here`,
  star-only — visible, never silently dropped (§6.12's ⚠ rule).
- **M2 — SHIPPED v0.55.0 (2026-08-09)**: a "Send to loader" row —
  target combo of every `Power Lora Loader (rgthree)` in the graph
  (ascending id, §6.3's exact type string) + Send button writing the
  selection's rows (`on` preserved, `strengthTwo` only in the target's
  dual mode) through `web/lora_library/pll_bridge.js` — a minimal,
  self-contained copy of §6.3's probe-first + grow/shrink/assign
  technique (`addNewLoraWidget`/`removeWidget`/whole-object `.value`
  assignment). `controller.js` is deliberately NOT touched or imported:
  it is owner-validated code, and the duplication is the cheaper risk.
  Probe failures BLOCK Send (styled, message in title + status span,
  §6.3's own message vocabulary) but leave the click live — a disabled
  button could never run the click-time re-probe, so a graph fixed after
  render would have no recovery path; the click re-checks fresh and
  either proceeds or toasts that same message. Target rules (review
  2026-08-09): the combo carries a "Pick a loader…" placeholder so "no
  choice" is representable; a chosen loader that has been DELETED keeps
  the placeholder selected — never a silent fall-through to the first
  loader, which Send would then destructively overwrite (§6.3 "never
  guess"); a lone candidate is auto-adopted only when NO choice was ever
  made (render and click alike, so a PLL added after the last render
  still makes a plain Send work); options rebuild in place on every
  combo open; switching targets re-probes; an empty selection is refused
  at click time (an empty send would shrink the target to zero rows).
  Client-side only — the research round proved PLL cannot be fed
  through the graph.
- **M4 — Send-to-loader TARGET REGISTRY (owner ask 2026-08-09: DaSiWa
  without bloat)**: the Send row's candidates come from a comfyClass-keyed
  adapter registry — the ecosystem's one proven multi-target pattern
  (Lora-Manager's NODE_EXTRACTORS dict) — with two entries: the §6.3-style
  rgthree adapter (`pll_bridge.js`, unchanged) and
  `web/lora_library/dasiwa_bridge.js` for `DaSiWa_LTX2LoraLoader`
  ("DaSiWa Advanced LoRA Loader", GPL-3 — driven with DATA only, no code
  copied; an attribution comment records the schema's provenance). The
  DaSiWa adapter's write is single-widget JSON, not widget surgery: map
  picker rows to `{on, lora, str, vs, as}` where `str` = the MODEL
  strength clamped to DaSiWa's own ±5 range, then set BOTH
  `node.properties.stack_data` (the node's live source of truth — its
  canvas UI mirrors properties → widget on every draw) and the
  `stack_data` widget value to the same JSON string, leave `model_type`
  untouched, grow `node.size[1]` to fit their row math, redraw. LOSSY
  EDGES ARE LOUD, NEVER SILENT (owner decisions 2026-08-09): a row whose
  `strength_clip` differs from `strength` sends the model strength and
  the success toast names the flattened row(s); a strength outside ±5
  clamps and is likewise named. Re-sending PRESERVES an existing DaSiWa
  row's `vs`/`as` multipliers when the same `lora` is already present —
  matched SEPARATOR-INSENSITIVELY per §4, the written `lora` keeping the
  picker's spelling (review 2026-08-09 contract fix: DaSiWa's own UI
  stores `folder_paths`' NATIVE spellings — backslashes on Windows —
  while picker rows are forward-slash, so the originally-specified
  raw-string compare silently reset tuning on exactly the machine it
  mattered most) — tuning done in DaSiWa's own UI must survive a
  re-send; new rows get 1.0/1.0. Probe: type + `stack_data` widget
  present + (existing value parses as a JSON array or is empty/absent);
  drift disables with a shape-drift message in the §6.3 vocabulary
  style. The no-target-in-graph message becomes family-agnostic (names
  both supported loaders); single-candidate auto-adopt means a single
  candidate ACROSS both families; every §6.3/M2 never-guess rule is
  unchanged. Stack-wire loaders (Efficiency/Easy-Use/Comfyroll) need no
  adapter — the picker's `lora_stack` output feeds them by plain wire;
  the README says so rather than the registry growing entries that a
  wire already serves.
- **M3 — SHIPPED v0.56.0 (2026-08-09)**: search field above the
  browser (§7.2 search semantics: AND of whitespace words, view-only,
  Escape clears, matches against full relative path); sidecar preview
  thumbnails on lora rows (`GET /lora_library/picker/preview?file=` —
  resolves the NAME through `folder_paths` then serves a sibling
  `<stem>.png/.jpg/.jpeg/.webp` or `<stem>.preview.<ext>`; 404 when
  none; no client paths ⇒ remote-safe, no loopback gate); trigger-word
  copy action on rows that have a sidecar (`GET
  /lora_library/picker/info?file=` on demand); Clear-recents button in
  the Recent view (`POST picker/clear_recents`); favorites drag-reorder
  (`POST /lora_library/picker/favorites_order {"files"}` — full-list
  replace, unknown names ignored, missing-from-list favorites appended
  at the end so two machines' concurrent edits can't drop stars).

**Nested subgraphs (v1.2.0, owner ask 2026-10-03; §7.10).** The "Link to"
dropdown (every supported loader — Power Lora Loader, DaSiWa — in the WHOLE
workflow, subgraphs included), live sync and the controller's Push all resolve
through path ids (`#3:2`), as since v0.64.0; the stored `Linked loader`
property is the path id. v1.2.0 replaces the once-per-graph hook flag
(`__epsLpNodeWatch`) that repaints the Send row on loader add/remove with the
shared stored-and-re-verified watch (`api.watchAllGraphs`), re-verified on every
Send-row paint, because core drops a graph's hooks on every subgraph enter/exit
and Nodes 2.0 toggle (§7.10). The bridges' `findPllNodes` / `findDasiwaNodes`
(unused by the picker, kept for their test pins) now walk the whole workflow in
path-id order instead of `app.graph._nodes` only. A loader inside a subgraph
definition shared by several SubgraphNodes shows once per instance path; linking
either path syncs the one shared node.

## §6.14 `EPSSaveImage` (display: "EPS Save Image") — Save Image with provenance baked in

**In-place bake + undo (v0.80.0).** `save()` now uses
`bake_provenance_inplace` + `undo_bakes` — mutate the shared hidden
`extra_pnginfo`/`prompt` objects, serialize, restore in a `finally` —
instead of two per-save `deepcopy`s (measured 72–95% of the bake: ~40 ms of
55 ms per save at a 2 MB workflow, ~12 s across a 300-save sweep). Every
`_bake_widget` write is recorded `(container, key, old|_UNSET)` and
reversed newest-first, so the objects come out byte-identical even on an
exception mid-save; the copying `bake_provenance` keeps its never-mutates
contract for every other caller (tests pin both).


NON-lora node in `eps_image/`, category "EPSNodes", class id `EPSSaveImage`
frozen once shipped (§8). Provenance roadmap M2 (`docs/plan/ROADMAP-run-
provenance.md`; owner goal 2026-08-18: "drop a single image from a set
onto comfyui and recreate just that image"). Shipped v0.70.0.

- **Signature = core `SaveImage`** — `images` (IMAGE), `filename_prefix`
  (STRING, default `EPS`), hidden `prompt`/`extra_pnginfo`; `OUTPUT_NODE`,
  one `images` passthrough output, `ui.images` results, counter naming via
  `folder_paths.get_save_image_path`. With `run_info` UNWIRED it IS Save
  Image: the standard `prompt` + `workflow` chunks, nothing baked — a
  drop-in replacement.
- **Preview only (v1.1.0, owner request 2026-10-03: "modify the save node
  so it has a preview toggle and can operate like a preview-only node without
  needing to swap nodes").** A BOOLEAN widget **`preview_only`** (default
  `false` = every bullet above, unchanged; deliberately NO `label_on`/
  `label_off`: with labels Nodes 2.0 draws a two-segment control whose 69 px
  halves truncated "preview only" at the default node width (rig, 2026-10-03),
  so it is a plain on/off switch named `preview_only` in both renderers; no
  frontend code). On, the node IS core's `PreviewImage` (its `__init__`,
  read from the rig's `nodes.py`): the file is written under
  `folder_paths.get_temp_directory()` (ComfyUI empties it at startup),
  `ui.images` entries say `"type": "temp"` (so the frontend's `/view` reads
  the temp dir), `"_temp_" + five random lowercase letters` is appended to the
  prefix, and PNG `compress_level` is **1** (Save: 4). The five letters are
  drawn once per node INSTANCE like core — ComfyUI keeps one instance per node
  id, so every run of a node shares them and the counter keeps counting. The
  pass-through `images` output is returned in both modes.
  **Deliberately NOT forked in preview mode:** `filename_prefix` stays the BASE
  (`shoot/Portrait_m2_i1_t3` → subfolder `shoot` in the temp dir, file
  `Portrait_m2_i1_t3_temp_abcde_00001_.png` — subfolders and the run token
  survive, and the §6.14 filename fallback's `TOKEN_AT_END_RE` skips one
  optional `_temp_[a-z]{5}` before the counter so the token is still read),
  and the provenance bake, the M3 pins and the PNG metadata (`prompt`,
  `workflow`, `eps_run`; still honouring `--disable-metadata`) all run
  exactly as in save mode — core `PreviewImage` embeds metadata too, and a
  dropped preview must recreate its run just like a saved file. The in-place
  bake + undo contract holds in both modes.
  **Compatibility (§8, tail-append law).** `preview_only` is the LAST widget
  — `widgets_values` = `[filename_prefix, preview_only]`; `run_info` is a
  forceInput socket and holds no slot — and is declared in `optional`, like
  every tail widget this pack has added: a hand-built API `/prompt` that
  predates it still validates (a missing REQUIRED input is a hard error) and
  `save()` defaults it to `false`. An old workflow `["EPS"]` loads with
  preview off; a new `["EPS", true]` loads on an older EPS build, whose
  frontend ignores the trailing extra value. `parse_preview_only` tolerates a
  1-element list (the `_unwrap` idiom — the boolean may arrive wrapped), a
  bool, a number and `"true"/"1"/"yes"/"on"`; absent or anything else means
  SAVE (the failure that loses nothing). `save()` asks for the temp directory
  only in preview mode and the output directory only in save mode.
  **§6.16 state registry:** `preview_only` is declared as kind `boolean`
  (the kind added for §6.18's `enabled`), so one saved Universal State can
  flip every EPS Save Image between saving and previewing (a "draft" state and
  a "final" state).
- **Formats (v1.5.0, owner request 2026-10-04: "There is an advanced image save node
  that has options for format, bit depth, and color space. Can those be added
  to the eps save image.").** The node he means is core ComfyUI's
  `SaveImageAdvanced` ("Save Image (Advanced)", `comfy_extras/nodes_images.py`).
  Its choices arrive as four more TAIL widgets, all in `optional`, appended
  after `preview_only` (§8: `widgets_values` restores positionally, so they
  are only ever appended):

  | # | widget | type | default | notes |
  |---|--------|------|---------|-------|
  | 2 | `format` | COMBO `png`, `exr`, `avif` | `png` | visible |
  | 3 | `bit_depth` | COMBO `auto`, `8-bit`, `10-bit`, `16-bit`, `32-bit float` | `auto` | `advanced` |
  | 4 | `input_color_space` | COMBO `sRGB`, `linear`, `HDR (HLG)`, `HDR PQ` | `sRGB` | `advanced` |
  | 5 | `avif_crf` | INT 1–63 | `18` | `advanced`; AVIF only, ignored otherwise |

  So `widgets_values` = `[filename_prefix, preview_only, format, bit_depth,
  input_color_space, avif_crf]`; `["EPS"]` and `["EPS", false]` (older saves)
  load with the four defaults; a new array loads on an older EPS build, whose
  frontend ignores the trailing values. `advanced: true` rides through V1
  `INPUT_TYPES` into the widget's options: the Nodes 2.0 renderer
  (`useProcessedWidgets.isWidgetVisible`) tucks those widgets behind "Show
  advanced inputs", and the right-side panel lists them under "Advanced
  inputs". As far as the shipping 1.52.7 bundle shows, the classic canvas
  renderer reads `widget.advanced` (never set from `options.advanced` for a
  server-defined widget), so there they simply stay visible — **UNCONFIRMED
  on the rig**; core's own Save Image (Advanced) travels the same path.

  **The matrix** (core's own, with `auto` accepted everywhere). `auto` means
  png 8-bit, exr 32-bit float, and for avif core's own auto (8-bit YUV420 for
  sRGB, 10-bit YUV420 for either HDR space — it is handed through to core
  untouched). `input_color_space` says how the INPUT tensor is to be READ; it
  never converts a PNG's pixels (core's `ImageColorSpace` node does that).

  | format | bit_depth | input_color_space |
  |--------|-----------|-------------------|
  | `png` | `8-bit`, `16-bit` | `sRGB` |
  | `exr` | `32-bit float` | `sRGB`, `linear`, `HDR (HLG)` |
  | `avif` | `8-bit`, `10-bit` | `sRGB`, `HDR (HLG)`, `HDR PQ` |

  **Delegation, never a copy.** `png` + (`auto`|`8-bit`) + `sRGB` — the
  DEFAULTS — keep the exact PIL path above, byte for byte (checked against the
  v1.4.0 module on real tensors: identical files). Every other combination
  calls core's own helpers, imported LAZILY at call time (`importlib` on
  `comfy_extras.nodes_images`; nothing at module scope) and detected BY NAME
  (`callable(getattr(...))`): 16-bit PNG → `_encode_image(image, "png",
  "16-bit", "sRGB")` then `inject_png_metadata`; EXR → `_encode_image(image,
  "exr", "32-bit float", cs)` then `inject_exr_metadata(bytes, prompt, extra,
  cs)`; AVIF → `_save_avif(image.unsqueeze(0), path, depth, cs, crf,
  metadata=…)` (still images only: a batch of one frame per file, core's
  own `images.unsqueeze(1)` shape). Argument mapping: our `HDR (HLG)` is core's
  `HDR`; our AVIF `8-bit`/`10-bit` are core's `8-bit YUV420`/`10-bit YUV420`;
  `auto` stays `auto` for AVIF. ComfyUI is GPL-3 and this pack is MIT:
  calling it at runtime is fine, copying it is not — there is no encoder in
  this repo, only routing, naming and validation (tests pin the routing with a
  FAKE `comfy_extras.nodes_images`). Core registers its built-in extras under
  their FILE-PATH module name, so the first non-default save imports a second,
  ordinary copy of the module under `comfy_extras.nodes_images` (no
  registration happens at import; **UNCONFIRMED on the rig** — look for
  surprises in the log).

  **Compatibility with older ComfyUI.** Core gained the helpers at different
  times: `_encode_image` / `inject_png_metadata` / `inject_exr_metadata` by
  v0.28.0 (PNG 16-bit, EXR), `_save_avif` in v0.35.0 (2026-08-26, core PR
  #15891). A format whose helper is missing is REFUSED, never substituted:
  `EPS Save Image: can't save avif -- your ComfyUI doesn't have this encoder
  yet; update ComfyUI or pick png 8-bit (AVIF needs ComfyUI 0.35 or newer).
  (missing: _save_avif)`. For AVIF a second, narrower probe also refuses at
  queue time when PyAV has no `libsvtav1` encoder or no `avif` muxer — only on
  a DEFINITE absence (`UnknownCodecError`, a `ValueError`); an `av` that can't
  be imported or a probe API it doesn't recognise counts as "unknown", never
  "missing". An alpha image saved as AVIF is core's own refusal (no alpha in
  SVT-AV1), re-raised as `EPS Save Image: couldn't save avif (…): …` with a
  half-written file removed.

  **Queue-time validation (`VALIDATE_INPUTS`).** An overnight batch must be
  refused at once, not on its first save. The classmethod takes `format`,
  `bit_depth`, `input_color_space`, `preview_only` and returns a string (core
  turns a non-`True` return into `custom_validation_failed`) listing the valid
  choices FOR THAT FORMAT, e.g. `bit_depth '8-bit' isn't available for exr --
  valid for exr: auto, 32-bit float.`, or the missing-encoder text above. How
  core's `execution.py` `validate_inputs` treats it (read from the rig and
  exercised against the real function): (1) an input NAMED in the signature
  loses core's own min/max/combo-membership check — so `plan_for` does the
  membership check itself, including values a hand-built prompt invented — and
  `avif_crf` is deliberately NOT named, so core still enforces 1–63 on it; no
  `**kwargs`, which would switch the checks off for every input; (2) only
  inputs PRESENT in the prompt are passed, hence the signature defaults for an
  old API prompt; (3) a LINKED input arrives as `None` (its value does not
  exist yet): `format` linked → can't tell, `save()` decides; the other two →
  their always-valid default; (4) this node has no `INPUT_IS_LIST`, so values
  arrive as plain scalars (a 1-element list is still tolerated); (5) core
  appends one error per NAMED input that is present, all with the same text —
  four lines for one mistake, the only per-node shape V1 validation has;
  (6) `preview_only` is named so a PREVIEW skips the check. A courtesy layer:
  an unexpected failure inside returns `True` and `save()` raises the real
  error. `save()` is the enforcement (a wired value, a hand-built prompt): it
  resolves the plan FIRST — before the bake, any `folder_paths` call or any
  file — and raises `FormatError` (a `ValueError`); a wired `avif_crf` outside
  1–63 or not a whole number is refused the same way (AVIF only; ignored for
  png/exr).

  **`preview_only` wins.** A preview is always core `PreviewImage`'s plain
  8-bit PNG in the temp folder, whatever `format`, `bit_depth`, `input_color_space`
  or `avif_crf` say — they are not even read, no core encoder is needed, and an
  invalid combination does not stop a preview from queueing.

  **Provenance in every format.** The SAME baked objects the PNG path writes —
  the prompt, every `extra_pnginfo` key (the workflow with `solo_run` and the
  pins baked), and with `run_info` wired the `eps_run` record — are handed to
  core's metadata helpers (as fresh dicts: the record never leaks into the
  shared hidden objects; core JSON-encodes each value exactly as the PIL path
  does, so the texts are identical). The v0.80.0 bake + `undo_bakes` `finally`
  still wraps the whole loop, so the shared objects come out byte-identical
  even when a core helper raises. `--disable-metadata` is honoured exactly as
  core does: no inject helper is called (so no EXR `chromaticities` either) and
  AVIF gets no metadata dict. Where it lands:

  | format | where | how a user gets it back |
  |--------|-------|-------------------------|
  | `png` 16-bit | `tEXt` chunks `prompt`, `workflow`, `eps_run` (core inserts them right after `IHDR`) | drop the image: ComfyUI's own loader |
  | `avif` | one Exif item: ASCII tags `prompt:{…}` (0x0110), then `workflow:{…}`, `eps_run:{…}` (0x010F, 0x010E, …); core rewrites the `avis` brand to `avif` | drop the image: the frontend's AVIF reader (`scripts/metadata/avif.ts`) reads the `prompt` and `workflow` keys (`eps_run` is ignored, harmless) — verified by running that reader, extracted from the 1.52.7 sources, on a real file |
  | `exr` | string header attributes `prompt`, `workflow`, `eps_run`, plus `chromaticities` (Rec.709 for sRGB/linear, Rec.2020 for HDR (HLG)) | **cannot be dropped**: frontend 1.52.7 has no EXR metadata reader (`getWorkflowDataFromFile` returns nothing for it). The provenance IS in the header for tools that read it |

  **Files.** Names keep EPS's `{name}_{counter:05}_.{ext}` with `ext` =
  `png`/`exr`/`avif`. `folder_paths.get_save_image_path`'s counter reads the
  digits before the first `.` and requires the prefix to end in `_`, so it is
  extension-blind: one counter runs across the three formats (checked with the
  real function on 24 mixed files: next counter 25). `ui.images` points at the
  saved file with `type: "output"`; frontend 1.52.7 previews an `.exr` through
  its HDR viewer (`utils/hdrFormatUtil.ts`), so no companion PNG is written.
  Frontend: `tokenFromFileName` strips the extension generically, so the
  run-token fallback reads `.avif`/`.exr` names; `applyFilenameSolo` accepts
  `image/*` types, which covers `image/avif`, and since 2026-10-04 ignores a
  `.exr` outright — an EXR can never have loaded a workflow, so soloing the
  CURRENT canvas from its name would be a guess.

  **§6.16 state registry:** `format`, `bit_depth`, `input_color_space` are kind
  `choice` and `avif_crf` is kind `int` (min 1, max 63) — a "draft" state can
  preview while a "final" state saves an EXR.
- **`run_info` (STRING, optional, forceInput)** — the Run Multiplier's new
  tail output (§6.10 v0.70.0): one JSON per run, index-aligned with
  `save_prefix`; core maps this node per run so each file gets ITS run's
  info. Shape: `{"format": 1, "token", "node" (the multiplier's execution
  id — `"5"` at the root, `"5:3"` inside a subgraph), "run", "total",
  "steps", "pairs"}`.
- **Baking (`bake_solo`)**: the multiplier node is found in the `workflow`
  chunk by path id (`find_node_in_workflow`: root `nodes`, then
  `definitions.subgraphs[uuid].nodes` per `:` segment — a subgraph instance
  node's `type` is its definition's uuid; editing the DEFINITION soloes
  every instance, the right answer for "recreate this one image") and its
  `widgets_values[solo_run index]` is set to the token — the index is
  DERIVED from `EPSCrossSweep.INPUT_TYPES` (`solo_widget_index`, every
  non-forceInput widget in declaration order = 3 today), a short saved
  array is padded with the widget defaults first; the `prompt` chunk's
  `inputs.solo_run` is set too; an `eps_run` text chunk carries the
  run_info verbatim plus `"baked": true|false`. Both chunk dicts are
  DEEP-COPIED — the queue's shared `extra_pnginfo` is never mutated (every
  mapped run bakes its own). A multiplier missing from both chunks logs a
  warning and saves the standard chunks (`baked: false`), never fails the
  queue. No torch/PIL/ComfyUI import at module scope.
- **Drop-to-recreate**: ComfyUI's own loader does everything for a baked
  file — the `workflow` chunk loads with `solo_run` already set, the
  readout shows `Solo <token> — 1 of N runs`, queue → that one image.
- **Filename fallback (`web/eps_image/save_image.js`, owner question
  2026-08-21 "will that new node work on existing images?")** — for files
  that predate M2 but carry the M1 token in their name (every
  `save_prefix`-named file since v0.67.0): `init()` wraps `app.handleFile`
  ONCE (§7.5: chained, never replaced); after the frontend has loaded an
  IMAGE file's workflow, `tokenFromFileName` reads the trailing
  `<token>_NNNNN_` grammar (`m{N}` (+`_v{M}`) then `p{N}` | `i{N}_t{N}` |
  `t{N}`; since v1.1.0 with an optional `_temp_xxxxx` between the token and
  the counter — a file made with `preview_only` on) and `decideFilenameSolo` picks: `baked` (a multiplier already
  carries that token — leave it), `apply` (exactly one multiplier with an
  empty `solo_run` — set it via value + callback so the readout recomputes,
  toast), `ambiguous` (several unsoloed — toast the token to paste by hand,
  never a guess), `none`. Pre-v0.67.0 files have no per-run identity and
  load the full workflow as before. PNG metadata must survive (a re-encode,
  strip or JPEG conversion loses the chunks; the filename path needs the
  name intact).
- **Full pinning (M3, v0.72.0).** With `run_info` wired, BEFORE baking,
  `capture_pins` walks the hidden PROMPT for every `LoraLibraryNotebook` /
  `LoraLibraryApplySet` node and builds pins FROM THE STORES (lazy
  `lora_library` import inside `save`, the same helpers the nodes' run
  paths use): Notebook → `resolve_selection(file, entry)` → `[{name,
  text}]`; if exactly one entry's `name` == run_info.name OR `text` ==
  run_info.text, only that entry is pinned (this run's), else the whole
  selection (a notebook wired elsewhere, e.g. a negative prompt); Apply Set
  → `load_set(slug)` → the normalized dict (`None`/missing/unloadable
  skipped). A node whose pin widget is already non-empty is left alone
  (re-saving a recreated run keeps its original capture); any store error
  skips that node with a warning — pinning never fails the queue.
  `bake_provenance(workflow, prompt, run_info, pins)` then sets each
  pinned node's `widgets_values[widget_index(cls, widget)]` in the
  workflow chunk (index DERIVED from INPUT_TYPES; short arrays padded with
  defaults; root and `5:3` subgraph path ids via `find_node_in_workflow`)
  and `inputs[<widget>]` in the prompt chunk, alongside the solo bake; the
  `eps_run` chunk adds `"pinned": ["5", "7:2"]`. Deep copies as before.
  Pins: `tests/test_m3_pinning.py`.
- **Bake BOTH widget-value fields.** Newer frontends save `widgets_values`
  and also `widgets_values_named`, an object keyed by widget name (1.40.10
  writes only the array; 1.52.7 writes both and restores the array; 1.62.4
  writes both and, with `Comfy.Workflow.NamedValuesRestore` on, its default,
  restores from the named one alone: a name it lacks does not fall back to
  the array).
  So any code that edits a SAVED node's `widgets_values` writes the same value
  to `widgets_values_named[<widget name>]` when the node has that object, and
  never adds the object when it is absent (older frontends). `_bake_widget`
  does this for the solo and the pins, at the root and in subgraph
  definitions, with its own undo entry. Pins: `tests/test_save_image.py`
  (`TestNamedWidgetValues`).
- **`image_output` (v0.102.0; BOOLEAN, optional, default `true`; owner ask
  2026-10-29: "a toggle to disable the image output ... it shouldn't cause
  everything after that to fail and break the workflow, just not to
  run").** The node's own TAIL widget, appended after the format tail:
  on this branch `widgets_values` is `[filename_prefix, preview_only,
  format, bit_depth, input_color_space, avif_crf, image_output]` (main's is
  `[filename_prefix, image_output]`; `run_info` is forceInput and holds no
  slot; §8 positional restore, so it could only ever be appended). It works
  the same in save and preview modes: the files (or temp previews) are
  written, then the output is blocked. In
  `optional` so a hand-built /prompt that predates it still validates;
  `parse_image_output` reads an absent value as on — only an explicit
  `False`, or the string `"false"` in any case, 1-element-list-wrapped or
  not, is off. No `label_on`/`label_off`: under Nodes 2.0 on frontend
  1.52.7 a labelled BOOLEAN draws as a truncated two-segment control, and a
  plain switch next to the name reads right in both renderers. **Off:** the
  files are STILL written and `ui.images` is STILL returned (the on-node
  preview is unchanged); only the result becomes `(ExecutionBlocker(None),)`,
  imported lazily inside `save` (test-pinned, no module-scope comfy import).
  Verified against core (`execution.py`, rig ComfyUI v0.36.0):
  `get_output_from_returns` collects a dict return's `ui` independently of
  its `result`, and `execute` sends the `executed` message whenever
  `output_ui` is non-empty, so the preview still lands; `process_inputs`
  skips any node handed a blocker on ANY input, `execution_block_cb` stays
  silent for a `None` message, and the skipped node's own result becomes a
  blocker tuple, so the skip propagates downstream with no
  `execution_error` and the queue ends in `execution_success`; a sweep
  maps `save` once per run and `merge_result_data` keeps one entry per
  call, so each run blocks only its own slice. The same mechanism as §6.6
  Collect only and §6.18's off-path fallback. State registry:
  `image_output: {"kind": "boolean"}`.
- **Frontend half (`save_image.js` `attach`, registered in `eps_image.js`'s
  `nodeCreated`).** (1) While off, every link on the `images` output is
  dimmed to §6.6's grey: `reconcileLinkDimming` is a BY-HAND copy of
  image_grid.js's (owner tag `EPSSaveImage:image-output-off` under the
  `__epsLinkColorOwner` key that image_grid.js, distributor.js and
  bypass.js all honour; the target's `__epsResyncLinkColors` called once on
  release; a WeakMap stash of the exact prior colour; a per-node tracked
  Set; state always DERIVED, never stored — `link.color` is not
  serialized). Re-derived from the widget callback (chained), an
  `onConfigure` wrap, an `onConnectionsChange` wrap, and `onRemoved`
  (force undim); change-gated repaint; a link another owner has claimed is
  left alone. NOT dimmed while the widget's own input socket is wired (a
  Number Controller BOOLEAN row): the value is only known at run time.
  The grey is DRAWN through §6.6's shared `owned_link_colour.js`
  `renderLink` hook (frontend 1.52.7 ignores `link.color` on a plain link).
  (2) **Cross-branch restore guard** (`v1` 1.10.0), in the same
  `onConfigure` wrap AFTER `LGraphNode.configure` has assigned
  `widgets_values` positionally. main serializes `[filename_prefix,
  image_output]`, so a main save opened on this branch would land
  `image_output`'s value (`true` unless switched off) in `preview_only`: the
  node would preview instead of saving, with nothing on screen to say why.
  `mainLayoutRestore(values)`: exactly two values → main's layout →
  `{previewOnly: false, imageOutput: values[1] !== false}`, written via
  value + callback; anything else → `null` (one value is a pre-v1.1 save,
  six or seven are this branch's own, and positional restore is already
  right). The one casualty is a two-value save from this branch's own
  v1.1.0 (`preview_only` only, before the format widgets — one day in
  2026-10): it loads with preview off, so it saves rather than previews and
  never loses an image. main carries the mirror guard
  (`imageOutputFromSavedValues`) for a v1 save opened there.
- **Pins**: `tests/test_save_image.py` (parse, derived index, path-id
  lookup through definitions, baking both chunks, a real PNG round trip
  reading the chunks back, plain-save parity, missing multiplier →
  `baked: false`), `tests/test_save_image_js.py` (token grammar, verdicts,
  the chained `handleFile` wrap). v1.1.0 preview: the temp-dir / `type:
  "temp"` / prefix-suffix / compress-level / list-wrapped-boolean / metadata +
  bake cases in `tests/test_save_image.py`, the positional-compatibility cases
  (`["EPS"]` → off, `["EPS", true]` on an older build, short-array padding)
  there too, the pins-still-bake case in `tests/test_m3_pinning.py`, the
  `_temp_xxxxx` token cases in `tests/test_save_image_js.py`, and the
  `boolean` declaration in `tests/test_state_registry.py` +
  `tests/test_universal_states_store.py`. 2026-10-04 formats:
  `tests/test_save_image_formats.py` (the whole matrix, routing and argument
  mapping against a FAKE `comfy_extras.nodes_images`, queue-time validation,
  missing helpers and the PyAV probe, provenance reaching every format,
  `preview_only` winning, positional compatibility), the byte-for-byte default
  PNG against a restated v1.4.0 write there too, the `.avif`/`.exr` token and
  `.exr`-guard cases in `tests/test_save_image_js.py` (+
  `tests/nested_save_image_probe.mjs`), and the four widgets' state kinds in
  `tests/test_state_registry.py` + `tests/test_universal_states_store.py`.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03; §7.10).** The Python side
was already depth-correct and is now pinned by `tests/test_nested_subgraphs.py`:
`capture_pins` walks the flattened PROMPT (a Prompt Notebook / Apply LoRA Set
inside a subgraph is `"3:2"`, two levels down `"3:5:4"`), and `_bake_widget`
writes through `find_node_in_workflow`, which resolves a path id segment by
segment through `definitions.subgraphs` (a SubgraphNode's `type` is the
definition's `id`; ids that collide with a root id are kept apart by the full
path; a missing definition degrades to "not found", never a wrong node). The
multiplier named by `run_info.node` (its execution id) is therefore soloed in
BOTH the workflow definition and the prompt chunk at any depth, and the
in-place bake + `undo_bakes` restores definition nodes byte-for-byte. A
definition instantiated twice appears once in the workflow JSON and under two
prompt ids; both ids bake the identical pin. Frontend: the filename-token
drop fallback (`applyFilenameSolo`) walks the whole workflow
(`walkLiveNodes`) and counts DISTINCT multiplier nodes — one multiplier inside
a definition shared by several SubgraphNodes is one multiplier (it was counted
per instance path, turning a clean "apply" into a false "ambiguous"). 2026-10-29 `image_output`: the cases in
  `tests/test_save_image.py` (default on, off = files + `ui.images`
  unchanged + a 1-tuple silent blocker, parse rule, index 6, registry kind,
  no module-scope `comfy_execution` import) and `tests/test_save_image_js.py`
  (the cross-branch guard's verdicts, the dimming reconcile, `attach` end to
  end).

## §6.15 `EPSPromptBuilder` (display: "EPS Prompt Builder") — compose from the Notebook

**Content-derived `IS_CHANGED` (v0.80.0, §6.1's rationale verbatim).**
`_blocks_token`: zero blocks → the constant `"no-blocks"` (no file, no
context — mirrors `_resolve_blocks`'s shortcut); otherwise sha1 of resolved
path + each BLOCK's name and current text. Editing entries no block
references no longer invalidates sweeps built on this node. Reads through
`nodes_notebook._load_notebook_cached` (one shared parse memo since
2026-11-15; before that, its own identical copy).


New in v0.76.0 (owner spec 2026-08-23, four design choices confirmed the same
day: notebook DROPDOWN as the file source; blocks are LIVE references;
one-output-per-incoming fan-out; separator WIDGET defaulting to `\n`
(owner ask 2026-09-09, was `", "`)).
`lora_library/nodes_prompt_builder.py` + `web/lora_library/prompt_builder.js`;
category "EPSNodes"; class id frozen once shipped (§8).

- **Purpose.** The §6.1 Notebook stays the single EDITING surface; this node
  COMPOSES from it. Left pane mirrors one notebook file's entries (same
  names, same order, search over titles+bodies via `include_text=1`);
  right pane is an ordered list of BLOCKS added by double-click, reordered
  by drag, removed by ✕ (list-only removal — never touches the file).
- **Backend contract.** `RETURN_TYPES ("STRING","STRING")` = `text`/`name`,
  `OUTPUT_IS_LIST (True, True)`, `INPUT_IS_LIST True` (it gathers an
  upstream multi-select notebook's list; widgets unwrap via local helpers,
  own-your-helpers precedent). Widgets in order: `file` (hidden — §6.1
  semantics, resolved through the same context path as the notebook),
  `blocks` (hidden, JSON array of entry NAMES in order; malformed → `[]` +
  warning), `separator` (visible; `\n`/`\t`/`\\` escapes decoded; empty
  allowed). Optional link inputs `text`/`name` (forceInput).
- **Combine.** Per incoming text `t`: `[t if non-blank] + [block texts in
  order]` joined by the decoded separator — piped-in text always FIRST.
  Names pair with texts (pairwise when equal length, broadcast when single,
  else "") and the output name joins the non-empty incoming name + block
  names with `+`. Output length = len(incoming texts), or 1 when `text` is
  unwired; unwired + zero blocks → `([""], [""])`, valid.
- **Live references + `IS_CHANGED`.** A block stores the entry NAME and its
  text is re-read at execution; `IS_CHANGED` is the notebook's file token
  (mtime:size, "missing" fallback) so an on-disk edit — from either machine
  — re-executes. Any block name missing from the file raises a ValueError
  naming EVERY missing name and the file (§6.10 solo's loud posture: a
  stale block must never silently produce a wrong prompt). The panel
  pre-warns with a red "missing" badge on such blocks.
- **Fan-out and the §6.10 estimator.** One combined output per incoming
  text keeps the sweep axis: `cross_sweep.js`'s `sourceCount` has an
  `EPSPromptBuilder` branch — count = the `text` input's upstream count
  (error/zero propagate; cycle-guarded), or exactly 1 when unwired. This
  branch must come before the generic list-flags rule: the node declares
  `INPUT_IS_LIST`, which the generic rule would read as a flattener.
- **Panel (§7 laws apply).** A DOM widget (no canvas drawing — Vue-safe)
  built on §6.1's scaffolding: reuses `notebook.js`'s exported
  `notebookCacheGet/Set`/`isUnchangedResponse` + `GET /lora_library/notebook
  ?file=…&include_text=1&known_mtime=…` (instant paint from the session
  cache, ~5 s change-gated poll — never repaint on an unchanged tick). The
  notebook DROPDOWN lists every §6.1 node on the canvas including
  subgraphs (api.js walkers, ':'-joined path ids), labeled title + file
  basename, de-duplicated by file; exactly one notebook auto-selects;
  selecting writes this node's `file` widget. `file`/`blocks` are hidden
  BOTH ways (§7.5: options.hidden for Vue + widget.hidden for canvas).
  All state lives in the two widgets — nothing in localStorage.


**No duplicate blocks (v0.89.0, owner ask).** `appendBlock()` is the single
choke point for adding to `blocks` and refuses a name already present;
`parseBlocks()` dedupes on read too, and `adoptBlocksWidget()` writes the
deduped list back to the widget (v1.52.0), because the run reads the widget:
a pre-fix value with a repeat used to show once and run twice. The left pane marks an
already-added row (dimmed + an `added` badge) and never attaches its
double-click handler, so the gesture and the data guard agree rather than one
silently overruling the other.

**The left pane groups by category (v0.89.0, owner: "The left column should
have the same groups as the notebook it is mirroring").** No backend work was
needed -- `markdown_store.list_entries()` already returns `category` on every
entry and the panel's existing GET carries it; the builder simply ignored it.
`groupEntriesByCategory()` reduces the entries into contiguous FILE-order runs
(never re-sorted); each named group gets a collapsible header with a count,
and the leading un-headed region stays header-less exactly as notebook.js
renders it. Collapse persists in a `Collapsed sections` node PROPERTY -- the
SAME name and the same pure helpers (`parseCollapsedGroups` from `group_helpers.js`,
`toggleCollapsedSection`/`isSectionCollapsed`, imported from notebook.js
rather than reimplemented), because the owner has repeatedly reported groups
behaving inconsistently between nodes. Search filters BEFORE grouping, so an
emptied category's header disappears with it, and a collapsed group's matches
still show while a search is active (a match hidden behind a stale collapse
reads as "search is broken").

**Nested subgraphs (v1.2.0, owner ask 2026-10-03; §7.10).** The Notebook
dropdown is built from `walkLiveNodes(app.graph)` — rooted at the whole
workflow, never `node.graph`, so a builder inside a subgraph still sees every
Notebook and a builder at the root sees the ones inside subgraphs. Mirroring is
by FILE, so a nested Notebook needs no id, but its option label now leads with
its containing subgraph(s): `Looks › Prompts — loras.md` (`api.describePath`'s
trail; a root Notebook's label is unchanged), so two same-titled Notebooks in
different subgraphs read apart. Its mirrored `drafts` ride the same walk.

## §6.16 `EPSUniversalStateController` (display: "EPS Universal State Controller") — states for every EPS node

New in v0.83.0 (owner spec 2026-08-26; four choices confirmed same day: the
14 core node classes; cross-workflow apply with a diff [M3]; side-by-side
with §6.2's lora controller, untouched; scope checkboxes per controller
node, per workflow). `web/lora_library/universal_controller.js` — a
FRONTEND-ONLY node on §6.2's architecture (`lusc-*` twin of `llsc-*`),
backend §4.3 + `routes_universal_states.py`. Roadmap:
`docs/plan/ROADMAP-universal-state.md` (M3 cross-workflow diff, M4 risky
opt-ins, on the owner's word).

- **The state registry (M0, the architecture decision).** Every
  state-bearing node class declares `EPS_STATE_WIDGETS` next to its own
  parser — a PURE declarative dict `{format, widgets: {name: {kind,
  ...}}, excluded: {name: reason}}` with a CLOSED kind set (string / int /
  float / choice / lines / boolean / json_array / json_object+key_pattern).
  `boolean` is the newest (v0.99.0, for §6.18's `enabled`; second user
  v1.1.0, §6.14's `preview_only`): a real `true`/
  `false` only, validated identically in `universal_states_store._check_kind`
  and the frontend's `validateStateValue` (a `1`, `0` or `"false"` is
  rejected in both -- a stored `"false"` string would apply as ON). Adding a
  kind means moving `_check_kind`, `validateStateValue` and
  `tests/test_state_registry.py`'s `_CLOSED_KINDS` together.
  **`string` + `pattern` (2026-10-05, not a new kind — the closed set did
  not grow).** `string` may carry an anchored regex the whole value must
  match: `universal_states_store._check_kind` runs it through
  `re.fullmatch`, `validateStateValue` through a `RegExp`, and both read
  the SAME pattern string out of the descriptor (a pattern that is not a
  valid regex fails the value, never throws). First user: §6.5's `ratio`,
  which was a `choice` until this change. A `choice` is checked on Apply
  against the LIVE widget's own options, and a ratio the owner TYPES
  (`2.39:1`) is by design not one of the dropdown's presets — so a state
  that captured one saved fine and was then refused as "value not in
  options". The pattern (`nodes_resolution.RATIO_STATE_PATTERN`: `none` or
  a canonical `W:H` with positive numbers) is the real rule; every value
  the old `choice` could store still matches it, so states saved before the
  change apply unchanged. `tests/test_state_registry.py` checks that a
  `pattern` compiles and sits on a `string`; the Python and JavaScript
  readers run one shared table through the same pattern string.
  `GET /eps/state_registry` collects them (routes_list_flags' memo shape).
  Consumers validate through the registry instead of hand-parsing hidden
  JSON bridges; `tests/test_state_registry.py`'s completeness check forces
  every widget-bearing input to be declared or excluded-with-reason.
  EPSImageGrid/EPSFrameSaver declare empty widgets + all-excluded (owner
  scope decision); `grid_uuid`'s reason is the §6.6 buffer-corruption
  hazard. Existing ad-hoc consumers (§6.10 estimator's six parsers, §6.14
  `_pinnable_class`) migrate opportunistically, not big-bang.
- **Two pages.** States = §6.2's list twin (groups via the §4.2-style
  sidecar; `# name` creates optimistically+loud per v0.81.0; collapse
  counts + armed two-click ✕; search; per-workflow `Collapsed groups`
  property; v0.82.0 optimistic save/delete with an in-flight-slug poller
  guard). Group ASSIGNMENT is a dropdown, not §6.2's pointer drag (scope
  trim, documented in the file header). Included nodes = every
  registry-listed node on canvas (api.js walkers, subgraphs included)
  grouped by class with tri-state class masters; the `'Included nodes'`
  property stores ONLY exclusions (`{"nodes": {id: false}, "classes":
  {class: false}}`, `normalizeExclusions` drops anything else) so new
  nodes default to included.
- **Capture** walks included nodes, reads declared widgets, PARSES
  JSON-kind strings (`captureWidgetValue` — the v0.83.0 rig catch: the
  raw string fed to the dict-shaped validator silently dropped every
  toggles/selection/blocks/presets widget), validates per kind, stores
  structurally; the toast names per-class counts.
- **Apply (M1 = exact id+class match)** validates every value again —
  `choice` against the LIVE widget's own options — writes via
  `widget.value` then `widget.callback?.()`, ONE `setDirtyCanvas` at the
  end (`widgetWriteValue` re-serializes JSON kinds), and ALWAYS ends with
  the diff toast: "Applied N of M · X not found · Y skipped (excluded
  here)". A 0-of-M apply is a warn toast, never silence. A save/delete
  response carries no `layout` key and must never touch the panel's layout
  (the agent-caught clobber guard, test-pinned).

**v0.84.0 fixes (owner report 2026-08-28).** (1) *"Applying any of the sets
won't change anything"* — apply DID write correctly (verified: notebook
`entry` "Film Grain"→"Detailer", resolution width 222→111) but the DOM-panel
nodes hold their own render state and never re-read a programmatically
written widget, so the visible UI stayed stale. New shared notification in
`api.js`: `announceWidgetsChangedExternally(entries)` /
`subscribeWidgetsChangedExternally(handler)` — coalesced to one dispatch per
tick and suppressed while `app.configuringGraph` is set (no stray resync
during a graph load), each subscriber try/caught so one panel can't block
another. Every DOM panel re-syncs through its OWN existing entry point
(Notebook `resyncAfterExternalWrite`→`restoreSelectionFromWidget`/cache-first
`loadActiveEditor`, Picker `reloadFromWidget`, Builder `renderRightPane`,
Checkpoint Switcher `reloadFromWidget`, Resolution `reconcilePresetsUi`);
canvas-drawn nodes (Switchers/Distributor) redraw from the widget every frame
and keep the existing `setDirtyCanvas` alone. The controller fires it ONCE
after the apply loop, naming only nodes it actually wrote.
(2) *"Saving over a set creates a new set"* — the panel shipped with a single
Save button and no update path (proved on disk: `aaa.json` + `aaa-2.json`,
both `"name": "AAA"`). Now §6.2's exact split: **New State · Save State ·
Apply State · Delete State**, where Save State re-captures and POSTs the
SELECTED state's own slug (the backend already overwrote when handed one —
`_unique_slug` only runs for `slug is None`), optimistic with rollback, and
an edited name field renames in place rather than forking (§6.2's 2026-07-22
rule).

**M3 cross-machine matching (v0.86.0, owner report 2026-08-28: "applying a
universal state on two computers even when using the same nodes with the
same names … Applied 1 of 4 · 3 not found").** M1 matched on the stored
pathId alone, which only agrees when both machines opened the SAME workflow
file — rebuild the graph anywhere and every id shifts, so a state saved on
one box matched almost nothing on the other. `resolveMatches` now runs
three claiming passes (each live node claimed at most once, so two entries
can never collide on one node):
`id` (stored pathId, class confirmed — exact) → `title` (same class AND
title, only when exactly ONE unclaimed live node qualifies; ambiguous
titles deliberately fall through rather than guess) → `class` (same class,
paired state-order against discovery-order — right for the ordinary
one-node-per-class graph, a positional guess when there are several).
`summarizeApply` names the non-exact counts ("Applied 4 of 4 (3 by name)")
so a guess is visible rather than discovered in the output, and
`liveIndex` carries `title`/`order` for the passes to work with.
Exclusions now key off the MATCHED live pathId, never the foreign id the
state was saved with — the Included-nodes property is about this canvas.
Also: double-clicking a state row applies it (owner ask, same round), the
click having already selected it.

**An open group rename now survives a tab switch here too (§7.9, tab-switch
sweep 2026-08-31/09-01) — `PROP_RENAME_DRAFT`, ported from §6.3's
`controller.js` fix** (now the one shared `PROP_RENAME_DRAFT`/`parseRenameDraft` in `group_helpers.js`; same property name, same `[category, text]`
shape, same fail-soft `parseRenameDraft`, same 2-phase
`onPropertyChanged`/`_pendingRenameDraft`/`_restorePendingRenameDraft`
restore — see §6.3 for the full write-up). This file had cloned the §6.2/§6.3
blueprint BEFORE that fix landed there and never picked it up, so it carried
its own, worse, attempt at the same problem: `onRemoved()` used to FLUSH the
open rename by calling `_commitCategoryRename()` at teardown, as if a tab
switch were the user pressing Enter — the §7.9 "second-half" failure mode
(silently committing an edit the user never confirmed, off a network round
trip fired mid-teardown), not merely losing one. `onRemoved()` now just
discards the local DOM/JS handle, exactly like `controller.js`'s own.

**Nested subgraphs (v1.2.0, owner ask 2026-10-03; §7.10).** Discovery
(`discoverStateNodes`, now exported with `buildLiveIndex`) is
`api.walkLiveNodes(app.graph)` filtered by the registry, so state-bearing nodes
inside subgraphs are captured and applied. A state stores the execution-shaped
PATH id (`"3:2"`), exact-id matching compares it as a string, and the Included
nodes exclusions key by the LIVE path id. Cross-machine matching (id → unique
class+title → class order) works unchanged for nested nodes: if the subgraph
node itself was renumbered (`3` → `8`) the stored `"3:2"` finds its node by
title; the nested-vs-root ambiguity of two same-titled nodes falls to the class
order pass, which `summarizeApply` already reports as a positional guess. The
Nodes page shows `#3:2` and its tooltip names the container (`Looks › Size`).
A node inside a definition shared by several SubgraphNodes is listed once per
instance path (the same live node: capture records identical widgets under
each, apply writes idempotently); the duplicates are deliberately not collapsed
because a state saved elsewhere may name either path.

## §6.17 `EPSNumberController` (display: "EPS Value Controller") — every hand-typed value in one place

**Renamed and extended in v1.49.0 (owner ask 2026-12-08: "can we change the
EPS Number controller to also accept strings").** The display name was "EPS
Number Controller"; the class id, both file names (`nodes_number_controller.py`,
`number_controller.js`), the `values` widget and the `num_N` socket names are
FROZEN (§8) and unchanged, so every saved workflow opens as before. The old
name is a `SEARCH_ALIASES` entry. Older sections of this document still say
"Number Controller" where they describe history. Text rows, decided by the
owner as multiple choice the same day:

- **Wire contract.** A row's `value` is a JSON number OR a JSON string; `type`
  is `"INT"`, `"FLOAT"`, `"STRING"` or `"*"`. `"STRING"` is written for a row
  wired into a `STRING` socket AND for one wired into a dropdown (`COMBO`,
  or the options array an older frontend used as the type): the backend only
  needs "return a `str`". An older EPSNodes build reading a `"STRING"` row
  treats the tag as unknown and the string value as broken data: that row
  reads `0` with a warning.
- **Backend.** `"STRING"` + string → the string verbatim, except `{Row Name}` (below). `"STRING"` + number
  → its text, best effort (the frontend never writes this). `"INT"`/`"FLOAT"`
  + string → the number it spells, else `0` and a warning. Untyped + string →
  the string. A broken `"STRING"` row degrades to `""`, not `0`.
- **Kinds.** INT and FLOAT are the `number` kind, STRING and COMBO the `text`
  kind, BOOLEAN the `boolean` kind. A row is one kind: `wireTypeVeto` refuses a second wire of the other
  kind (`wouldMixKinds`, read from the row's LIVE links).
- **Typing** (`valueFromTyping`): a text row stores exactly what was typed; a
  number row waits for a complete number (unchanged); an unwired row stores a
  number when the text is one, `0` when emptied, the text itself otherwise.
  `typingTypeFor` picks the rule: the stored tag when concrete, else NUMBER
  for a row wired into a number-only union (`INT,FLOAT`, stored as `*`), and
  TEXT for an unticked row holding text (so `007` survives until the tick).
- **One socket type per wired row.** A wired output is narrowed to the
  adopted type (`STRING` or `COMBO`, as `INT` or `FLOAT` before), so litegraph
  refuses a second wire of another type before the veto hook runs. A text row
  feeds text inputs OR dropdowns, not both.
- **Conversion at adoption** (`valueForAdoptedType`, in `reconcileNode`): a
  number becomes `String(number)` when the row adopts `STRING`; text that
  reads as a number becomes that number when the row adopts INT/FLOAT. This
  is the one place `reconcileNode` writes `value`; converting here is what
  lets the backend send a text row's string verbatim, so the box always shows
  what is sent. Text that is an on/off word (`parseBooleanInput`) becomes `1`/`0`
  when the row adopts BOOLEAN. An unwired row holding text that is NOT a
  number is refused by a number socket, and text that is not an on/off answer
  by a BOOLEAN one, in `wireTypeVeto` (`textCannotFeed`). The backend reads
  leftover text on a BOOLEAN row as `False` with a warning.
- **A blank row takes over the input's own text.** On the live connection
  pass only (`reconcileNode(state, { liveConnect: true })`), a row holding the
  blank `0` (named or not: name-then-wire is the usual order) that was just wired into a text socket stores that input's current
  widget value (`targetTextValue`), so wiring alone never changes what the
  workflow does. Never on restore or on a Universal State Apply: there a
  stored `0` becomes `"0"`.
- **ComfyUI does not validate a wired dropdown value** (verified on core
  v0.36.0: `validate_inputs` checks list membership only for literal widget
  values, and `"*"` passes `validate_node_input` against anything). A wrong
  value either fails inside the consuming node at run time with that node's
  own error (a checkpoint name) or silently runs as another option (KSampler
  with an unknown `sampler_name`/`scheduler`, rig-verified 2026-12-22).
  `rowProblem` is therefore the only early warning: the value box gets
  `epsnc-row-value-bad`, a tooltip naming the input and some options, and one
  toast per distinct problem on blur. The same marker reports text sitting on
  a number row (reachable by a Universal State Apply or a hand edit), which
  the backend sends as `0`.
- **Several values in one row (owner ask 2026-12-28).** A wired number row
  whose string `value` is a comma list of finite numbers, or a wired dropdown
  row whose string has a comma, is a LIST row; plain text and BOOLEAN rows
  never are. The
  owner chose, as multiple choice: separate queue jobs over an
  `OUTPUT_IS_LIST` fan-out, numbers and dropdowns only, and `{Row Name}` for
  naming files. A list-valued row stores the typed string under its usual tag
  (`"type": "FLOAT", "value": "2.0, 4.0"`); an option that contains a comma is
  recognised from the dropdown's list and kept whole.
  - `web/eps_image/value_runs.js` wraps `api.queuePrompt` (from
    `number_controller.js`'s `init()`, after EPS Image Grid's wrapper, so the
    grid tracks every job) and submits one prompt per combination, lowest
    `num_N` changing fastest. A row counts only if a node in the prompt reads it
    (for a partial run: a node the run's targets need). Instances of one
    subgraph share one saved node and so vary together. A prompt with no list
    row is passed on as the same object.
  - **Cache rule.** Core's cache key covers every widget of every ancestor, so
    a shared node whose `values` changed per job would re-run everything it
    feeds. In the API prompt each varying row (and each text row naming one) is
    served by a copy of the node with id `<id>_num_N`, and the original keeps
    only the steady rows, byte-identical in every job. The workflow never
    contains the copies.
  - Each job's embedded workflow has that run's single values, written to BOTH
    `widgets_values` and `widgets_values_named`: frontend 1.62.4 saves both and
    loads the named one (rig-verified).
  - Backend: a list that arrives un-split (an API script) sends its first
    number with a warning; an un-split dropdown list cannot be recognised there
    and is sent verbatim.
- **`{Row Name}` in a text row** (`_fill_placeholders`, backend): replaced,
  any case, by `str()` of what that row's output sends, by `off` when the row
  is unticked; the first of two same-named rows answers, an unnamed row answers
  to `num_N`, filled-in text is not searched again, and braces naming no row
  are left alone. `value_runs.js` mirrors only the MATCH, to know which text
  rows vary.
- **Layout.** The name box and the value box each take half of the row's free
  width (owner ask 2026-12-08), and a text row's value is left-aligned.

The sections below are the node's history and still say "Number Controller".

New in v0.88.0. Owner ask, verbatim: *"It could have any number of outputs.
Each output would have a field attached to it where a user could type in a
number. This would allow all numerical values for a workflow to be saved in
one place, and for those values to all be controlled at the same time with
our universal state controller."* Backend `eps_image/nodes_number_controller.py`,
frontend `web/eps_image/number_controller.js`. Class id `EPSNumberController`
(FROZEN, §8), category `EPSNodes`.

Shape decisions the owner made when asked, so nobody re-litigates them: rows
are untyped until wired and then ADOPT INT or FLOAT from the socket (and, since
2026-10-25, BOOLEAN — see "BOOLEAN rows" below); every row carries a NAME; a
row is otherwise a plain number box — he explicitly declined min/max,
seed-style randomize, and step/scrub.

- **Contract.** `RETURN_TYPES = ("*",) * 16`, `RETURN_NAMES = num_1..num_16`.
  Sixteen is a CEILING, not a preference: outputs restore POSITIONALLY (§8), so
  the count is frozen at registration. Raising it later is safe (new slots
  append); LOWERING it would orphan wires in every saved workflow. One hidden
  required STRING widget `values` holds everything as a JSON object keyed
  `num_N` → `{name, value, type, enabled?, owner?, links?}` where `type` is `"INT"`,
  `"FLOAT"`, `"BOOLEAN"` (2026-10-25) or `"*"` (unwired) (`links` items are
  `{node, input}`; `node: -20` names the owning subgraph's own output node,
  v1.2.0).
  `RETURN_NAMES` is
  class-level and therefore generic — the FRONTEND sets each socket's `.label`
  from the row's own name.
- **`links` memory is owner-stamped (§6.18 / §6.4 convention).** A row's
  `links` (the consumers an unticked row unplugged) live in `values`, which a
  paste copies verbatim; `owner` is the writing node's id, and
  `ownedRememberedLinks` ignores memory whose `owner` differs from this node's
  id (compared as strings) — otherwise ticking the pasted copy ON would wire it
  into the ORIGINAL's consumers and the original would later find them taken
  and forget its memory. Migration: memory with no `owner` (saved before the
  stamp) is adopted by the first node that reads it, and `reconcileNode`
  (every sync pass) re-writes it with that node's id; `owner` is written only
  alongside non-empty `links` and cleared with them. The backend never reads
  either field.
- **Per-slot type adoption**, unlike §6.11 Distributor's one-type-for-the-whole-node
  (it tees a single input; this node has no input, so each row is independent).
  Wire row 1 to `steps` and row 2 to `cfg` and they become INT and FLOAT
  separately; unwiring reverts that row alone to `*`.
- **The allowlist must ACTIVELY REFUSE.** Rig-verified 2026-09-01: litegraph
  lets a `"*"` output connect to ANY input — `*`→MODEL, IMAGE, STRING and COMBO
  all succeeded with no error, each link silently adopting the target's type. A
  passive allowlist used only for labelling would therefore let a user wire a
  number into a MODEL socket and meet a baffling failure at run time. The
  frontend vetoes the connection outright.
- **No "convert widget to input" step exists.** Also rig-verified: KSampler's
  `seed`/`steps`/`cfg`/`denoise` are already real entries in `node.inputs` with
  `isWidget: true` and concrete INT/FLOAT types. The target input's `.type` (==
  the created link's `.type`) is the adoption source.
- **Coercion — the node's whole reason to exist on the backend.** ComfyUI's INT
  sockets genuinely misbehave when fed a float. Per slot: `"INT"` rounds HALF
  AWAY FROM ZERO (2.5→3, −2.5→−3) — deliberately NOT Python's `round()`, whose
  banker's rounding answers 2 for 2.5 and reads as a plain bug to an artist.
  This path is reachable in ordinary use: a row holds whatever was typed while
  it was still unwired, so wiring it to an INT socket afterwards genuinely
  arrives with a fraction. `"FLOAT"` → `float()`. `"BOOLEAN"` → `value != 0`,
  a real Python `bool` (table below). `"*"`/absent/any other tag → whichever
  Python type round-trips exactly. JS's `Math.round` differs on negatives, so
  the frontend mirrors this as `Math.sign(v) * Math.round(Math.abs(v))` for
  DISPLAY only — the stored value stays exactly as typed.

  | `type` | `value` | socket receives |
  |---|---|---|
  | `"INT"` | `2.5` / `-2.5` / `30.0` | `3` / `-3` / `30` (`int`) |
  | `"FLOAT"` | `7` | `7.0` (`float`) |
  | `"BOOLEAN"` | `0`, `0.0`, `-0.0` | `False` |
  | `"BOOLEAN"` | `1`, `-1`, `2.5`, `0.4`, `1e308` | `True` |
  | `"BOOLEAN"` | `NaN`, `±Infinity`, missing/`null`/string/JSON-bool, an integer too big for a float (e.g. `10**400`) | `False` + one logged warning |
  | `"*"`, absent, unknown tag | `1` / `0` / `2.5` | `1` / `0` / `2.5` (`int` / `int` / `float`) |

  A broken entry that is not even an object has no readable `type` and reads
  the long-standing `0`; a broken BOOLEAN row reads `False` (a damaged toggle
  never switches a feature ON).
- **Per-row enable checkbox** (owner ask, 2026-09-01: *"a checkbox that can be
  turned off to allow the thing it is connected to to use it's original
  value"*). Rig-verified mechanism: ComfyUI has NO execution pass-through and an
  `ExecutionBlocker` would kill the branch, so the only lever is the WIRE.
  Unchecking remembers each target as `{node id, input name}` (by NAME —
  inputs restore by name, §8) and calls `disconnectInput`; the target's own
  widget value was never overwritten by the link, so removing it is what
  restores it. Proof from `graphToPrompt`: row off → `steps: 99` (the
  KSampler's own literal); row on → `steps: ["1", 0]` (a link). Rechecking
  replays the remembered list through the same veto-checked `connect()` a
  manual drag uses, failing soft per item and forgetting the memory after one
  attempt so a later manual unplug can't self-reconnect. A wire dragged onto a
  disabled row re-enables it.
- **Universal State reaches the wiring, not just the checkbox.** `enabled`/`links`
  live in the same `values` JSON, so §6.16 captures the on/off pattern for free —
  and an applied state is reconciled against the live graph on every sync pass,
  so `enabled:false` actually DETACHES a still-wired socket rather than only
  repainting a tick.
- **Growth.** Visible rows = `max(highest wired slot, highest slot carrying a
  name/value/explicit-off) + 1`, clamped 1..16 — a fresh node shows one blank
  row, there is always one spare to type into, and the count never shrinks below
  a wired or disabled slot.
- **Deliberately NOT declared:** `IS_CHANGED` (an ordinary widget, already in
  core's prompt-hash cache key), `INPUT_IS_LIST`/`OUTPUT_IS_LIST` (16 independent
  scalars, no fan-out), `ExecutionBlocker` (nothing is gated — every slot always
  carries a number). Degrades, never raises: malformed `values` → logged once,
  every slot 0; an absent `num_N` → silent 0 (the steady state for unused rows,
  mirroring §6.11's absent-key default); a broken entry → that slot warns and
  reads 0 without touching its neighbours.
- **§6.16 registry:** `values` declared `json_object`, `key_pattern "^num_\d+$"`.
  Nothing validates INSIDE a row — not `universal_states_store._check_kind`, not
  the frontend's `validateStateValue` — so a BOOLEAN row (or a tag from some
  future build) round-trips through a saved state untouched. Pinned by tests.

**BOOLEAN rows (2026-10-25; owner ask, verbatim: *"For the number controller
node it would be useful if one of the options was a boolean. A user would need
to input a 0 or 1 but it could hook into boolean inputs that accept true or
false."*).** A row wired into a BOOLEAN socket — a toggle WIDGET's socket or an
optional BOOLEAN input; both are ordinary `node.inputs` entries with
`.type === "BOOLEAN"`, exactly as `steps` is `INT` — adopts `BOOLEAN` through the
same `collectSlotLinkTypes` → `resolveAdoptedType` → `jsonTypeFor` chain INT and
FLOAT use; the backend then emits a real `bool`. No new widget and no new output
type: the kind lives in the existing `values` JSON, so `widgets_values` is
positionally identical to every older save and `RETURN_TYPES` stays `*` (core
accepts `*` on either side of a link, which is what lets a `*` output feed a
BOOLEAN socket at all). Decisions, so nobody re-litigates them:

- **A row is ONE kind.** INT and FLOAT are one kind ("number") and keep the
  rule that always existed: first concrete type wins and a mismatch is only
  warned about. BOOLEAN is a different kind and is **refused in both directions**
  — a BOOLEAN row cannot be wired into an INT/FLOAT socket and a number row
  cannot be wired into a BOOLEAN socket — by `wireTypeVeto`
  (`node.onConnectOutput`), the same quiet toast-and-`false` path as a
  non-number target ("EPS Number Controller: a row is one kind -- this one
  already feeds … so it can't also feed …. Use another row."). A union socket
  (`INT,BOOLEAN`) that accepts the row's own kind is allowed. The veto reads the
  row's LIVE links, not `output.type` (which only narrows after the deferred
  reconcile), so a re-tick that replugs several remembered targets back to back
  is guarded in the window where the output still reads `*`; it also runs on the
  `SubgraphOutput.connect` path, so a nested wire cannot smuggle a second kind
  in. Wiring that never went through the veto (a hand-edited or scripted
  workflow) keeps today's behaviour: first concrete type wins, nothing is
  disconnected, one console warning, now with a plain-words hint.
- **Typing is 0 or 1.** In a BOOLEAN row the box accepts `0`/`1`, and as
  conveniences `true`/`false`, `on`/`off`, `yes`/`no` (case-insensitive), all
  normalised to 1/0; any other COMPLETE number snaps to 1 if non-zero and 0 if
  zero (`2.5`, `-1`, `0.4` → 1; `0.0` → 0 — not rounded, because the backend
  sends `True` for any non-zero number). Anything else (`maybe`, a half-typed
  `tr`, `-`, empty) is ignored and the previous value is kept — the existing
  incomplete-input path — and the box reverts on blur. The parser is chosen from
  the row's STORED type, so an unwired row (type `*`) is still a plain number
  box: words only work once the row is wired.
- **Adoption snaps the DISPLAY, not the stored number** (INT's rule): an untyped
  row holding `2.5` wired to a BOOLEAN socket shows `1` while `values` still
  stores `2.5`, so unwiring (or rewiring to a FLOAT) gets `2.5` back. Only a
  value TYPED into a BOOLEAN row is stored snapped (0/1).
- **Display.** Type badge `BOOL` (the badge is 36px wide; `BOOLEAN` does not
  fit); badge tooltip *"Wired as an on/off switch (BOOLEAN) -- 1 = true, 0 =
  false."* The value stays a plain `1`/`0` number box with a small `true`/`false`
  word beside it (green when true, grey when false), NOT `1 (true)` inside the
  box: text inside the box would have to be parsed back or selected around
  before retyping, `0 (false)` does not fit the 64px box, and the pack's
  "just a plain number box" ethos is kept. The word sits LEFT of the box so the
  value box and the badge keep their columns in every row; only the flexible
  name field gives up ~35px, and only on BOOLEAN rows (the word is
  `display: none` everywhere else, so INT/FLOAT/untyped rows lay out exactly as
  before). The word is a DOM `<span>` — no canvas drawing, no mouse hooks —
  so it is identical under Nodes 2.0.
- **Everything else is unchanged:** unplug/replug on untick, the 16-output
  positional ceiling, names, nested-subgraph handling (a SubgraphNode input
  declared BOOLEAN adopts BOOLEAN), link colour (the code colours each link by
  `LGraphCanvas.link_type_colors[type]`, so a BOOLEAN row's links take the
  BOOLEAN colour wherever the active palette defines one and litegraph's
  default link colour where it does not, like any type without an entry), and
  the Universal State `values` kind. Shared code: EPS Bypass imports the
  unplug/replug helpers from `number_controller.js` (none touched) and
  `resolveAdoptedType` from `distributor.js`, not from here; Distributor keeps
  its own `ALLOWED_TYPES`. Neither node's behaviour moved.
- **Compatibility.** Old workflows (INT/FLOAT/`*` rows) behave exactly as
  before. A workflow saved with a BOOLEAN row and opened on an OLDER EPS build:
  its backend falls into the unrecognised-tag path (the row is treated as
  untyped), so the socket receives `1`/`0` as a plain `int` (a stored `2.5`,
  which the panel only displays as `1`, arrives as the float `2.5`) instead of
  `True`/`False` — identical for any consumer that tests truthiness, different
  for one that tests `is True`. Its FRONTEND shows the row as `any`, refuses NEW
  wires into BOOLEAN sockets, and rewrites the tag to `*` the next time it
  syncs; nothing is lost, because the type is always re-derived from the live
  wiring when the workflow is opened on a current build.


**The panel FILLS the node's available height (v0.89.0, owner: "Increasing the
height of the Number Controller node doesn't increase the height of the
scrollable area, it just adds unusable grey space to the bottom of the
node").** `attachDomWidget` reported the same value from `getMinHeight` AND
`getMaxHeight` -- resolution.js's "exact height" shape, wrong for a scrollable
list -- so litegraph's `_arrangeWidgets` had no slack to hand the widget no
matter how tall the node was dragged. Now fill-style, notebook.js's and
picker.js's shape: `getMinHeight` only (the natural height for the current row
count, a floor it can never collapse below), no `getMaxHeight` (an unset max
means "take all remaining space"). Rig-verified: every +300px on the node is
+300px of scrollable list, at every size. `growNodeToFitRows` is the only
thing that still writes `node.size`, change-gated on the row count actually
moving and always via `Math.max`, never an absolute overwrite -- so a manual
drag survives a later row add, a keystroke, or a rebuild (§7.9). Its growth
baseline resets before any WHOLESALE `values` replacement (a `configure()`
restore or a Universal State apply), guarding picker.js's 2026-08-14
compounding-growth bug. Separately fixed: the reported height now accounts for
the pack's documented `computedHeight - 2*margin` DOM-widget gotcha, which it
had been undercounting by `2*margin`.


**Group creation was undiscoverable, and the `# name` shortcut carried
controller.js's own stale-read bug (v0.91.0, owner report 2026-09-07:
"there is a group drop down, but it's unclear to me how to create a group
or generally how that works").** He had found the only visible group
control -- a `Group:` `<select>` that was DISABLED until a state was
selected and, with no groups yet, held the single entry `(ungrouped)`. A
dead one-item menu, and the one route that did create groups was broken on
his renderer, so the feature was effectively unreachable. Two fixes:

1. `_flushPendingNameEdit()`, §6.3 `controller.js`'s v0.90.0 fix (it was
   hand-ported here; since M4 both call the one shared
   `flushPendingNameEdit` in `group_helpers.js`). Same cause, verified there against the frontend's
   own sourcemaps: the classic canvas renderer's floating prompt dialog
   commits to `widget.value` only on Enter or its OK button, so typing
   `# Portraits` and clicking New State straight after silently made a
   STATE. Called before `_onCaptureClick()`'s branch AND before
   `_onUpdateClick()`'s rename read.
2. The `Group:` select gains a persistent `＋ New group…` entry, always
   choosable -- with or without a selected state -- which opens an inline
   editor shaped like the group-rename one. On a valid unique name it
   creates the group and, if a state is selected, moves it in, in ONE save.
   Both entry points share `_addGroupToLayout()`; the creation logic is not
   forked. Every exit restores the select to its real value, so it can
   never sit stuck on the `＋` row.

The `# name` route is unchanged -- this ADDS a discoverable door to the
same system rather than replacing the sibling node's convention. Every
outcome toasts (created, created-and-moved, duplicate, empty, layout not
loaded, save failed); Escape is the one deliberate silent exit.


**Unchecking the blank spare row grew the list, one row per click (v0.91.1,
owner report 2026-09-08).** `slotCarriesContent()` was answering TWO
different questions with one predicate: "keep this entry in `values`" (which
must fold in a disabled row, so an off-state survives a reload) and "does a
spare row need to exist below this one" (which must not). Its very first
line, `if (entry.enabled === false) return true`, meant the blank spare at
the bottom became content the instant it was unchecked -- the grow rule
appended a FRESH blank spare beneath it, unchecking THAT appended another,
and `values` filled with junk `{name:'', value:0, enabled:false}` entries.
Reproduced on the rig: one row became five in four clicks. Split into
`slotIsOccupied()` (a non-empty name or a non-zero value -- deliberately
BLIND to the off-flag) which drives `computeVisibleRowCount()`, leaving
`slotCarriesContent()` unchanged for persistence. A blank row IS the spare,
ticked or not, so it never earns another one; a row the user actually filled
in still holds its slot when switched off, and a wired one still detaches
and reconnects. A test pins that the two predicates disagree about a
disabled blank entry -- if they ever agree again, this bug is back.


**`installMinWidth()` was dead in four of its nine copies (v0.91.2,
ROADMAP-shared-panel-code M0).** `node.size` is a PROXY over a typed array
-- rig-confirmed `node.size.constructor.name === "bound Float64Array"`, so
`Array.isArray(node.size)` is ALWAYS false. The initial width lift guarded
by it therefore never ran: a node restored or pasted narrower than its
minimum stayed narrow, and only the `onResize` wrap protected LATER
resizes. A v0.68.1 fix replaced that guard with a `setSize()`-aware lift in
five copies (`picker`, `checkpoint_switcher`, `frame_saver`,
`number_controller`, `distributor`) and never reached the other four --
`notebook`, `controller`, `universal_controller`, `prompt_builder`, i.e.
the four biggest panels -- where it shipped broken until a 2026-09-08
duplication census found it. NOT found by a user; found by going looking.
(Since 2026-11-13 there is ONE copy, `web/lora_library/panel_helpers.js`,
with the direct-write fallback for a node without `setSize` and one guard
flag, `__epsMinWidthInstalled`; every panel imports it by its bare name.)

This is the pack's hand-duplication convention leaking a fix for the third
time (see also `_flushPendingNameEdit`, fixed in `controller.js` for v0.90.0
and re-reported against `universal_controller.js` for v0.91.0). (`group_helpers.js` now holds that one; `docs/plan/ROADMAP-shared-panel-code.md`
tracks what is still duplicated.) Until its milestones land, **grep `web/` for a
helper's name before you finish fixing it** -- that grep is the only thing
standing between a fix and its siblings.


**M5 — the width/height FIELDS follow `multiple_of` too (v0.91.3, owner
report 2026-09-08: "EPS Resolution can have multiple_of set but it doesn't
seem to respect it on the front end ... if it's set to 4, and I click the
arrows I'd expect the number to jump by 4").** `multiple_of` was already
honoured by M2's grid drag and by the backend's execution-time rounding --
but not by the two widgets the owner actually types into. Now:

- **Arrows/drag step by it.** The widget's step tracks `multiple_of` via
  `options.step2`, mirrored into the legacy `options.step` (`step2 * 10`)
  for older frontend builds. Verified against the installed
  `comfyui_frontend_package`'s own sourcemaps, not guessed:
  `getWidgetStep()` is `options.step2 || (options.step || 10) * 0.1`, read
  LIVE off the widget on every interaction by both renderers, so mutating
  it from JS takes effect immediately. `multiple_of` off restores the
  declared native step.
- **A typed value snaps on COMMIT, never mid-keystroke.** Implemented by
  wrapping `widget.callback`, which the Vue number input only fires on
  blur/Enter/buttons/drag -- there is no `@input` handler, so this is
  commit-only *by construction* and needs no `document.activeElement`
  guard (unlike frame_saver.js's own DOM input, §6.7).
- **Changing `multiple_of` re-snaps the current width/height**, as does
  loading a file whose saved size doesn't satisfy its own `multiple_of`.
  The panel must never show a number the backend will not actually run --
  the same principle as §6.17's INT rounding display.

**Ratio + `multiple_of` when they conflict: `multiple_of` wins, the ratio
bends, and the result is STABLE.** M4's `conformToRatio` derives and snaps
the OTHER axis; the new wrap snaps the anchor the user typed. Both land on
a multiple. Rig-verified: 16:9 with `multiple_of` 16 yields 1920x1088
(exact 16:9 would be 1080, which is not a multiple of 16) -- about 14px of
ratio drift, within M4's already-documented `multiple_of`/2 bound -- and
re-committing the same width does NOT drift further. `copy from image`
remains the one deliberate exception, written byte-exact ("copy means
copy") under an explicit snap-suppression guard.


**One shared search module (v0.92.0 — the FIRST milestone of
`docs/plan/ROADMAP-shared-panel-code.md` to land as a real extraction; owner
decision 2026-09-08: "use Notebook as the model and make them all follow
that paradigm").** Search had drifted four ways: `notebook.js` and
`picker.js` implemented the same multi-word AND algorithm independently,
`universal_controller.js` did a single substring, and `controller.js` had
no search at all. There is now ONE implementation —
`web/lora_library/search.js`, three pure functions (`searchWords`,
`searchHaystack`, `entryMatchesSearch`), no DOM, no node/graph, no imports
of its own — which all four panels import UNDER THOSE BARE NAMES.

That last detail is the migration technique this roadmap depends on and is
worth stating: the JS suites assert on literal source text, so importing a
helper under its existing name leaves every CALL SITE string untouched and
confines the churn to the declaration pins. Only those were rewritten, plus
the Node-execution fixtures in seven test files that copy panels into a
served layout and therefore must now copy `search.js` too — miss one and it
is `ERR_MODULE_NOT_FOUND`, not a subtle failure.

Per panel: `notebook.js`/`picker.js` were pure de-duplication (behaviour
byte-identical; the Notebook KEEPS `buildSearchCorpus`, which lowercases
each entry once per load rather than once per keystroke — load-bearing for
large markdown bodies, and picker's haystack is a bare path so it needs no
cache). `universal_controller.js` CHANGED from substring to multi-word AND,
so word order no longer matters. `controller.js` gained a search box for
the first time, mirroring its sibling's placement, Escape-clears, and
transient (never serialized, §7.9) query.

Both controllers honour the established rule that a query forces every
matching group OPEN regardless of the persisted collapsed set — the render
read is gated, the property is untouched — because a match hidden inside a
collapsed group reads as "search is broken". `controller.js` additionally
leaves `dragRows` empty while searching, the Notebook's own convention, so
a drag-reorder against a partial view cannot reorder the underlying file.


**Chaining inputs (v0.93.0, owner ask 2026-09-09: "The prompt notebook node
should also be able to accept text and name as inputs. That way they can be
chained together with other nodes or a builder node could come before the
notebook node").** Two optional `forceInput`-only STRING inputs, `text` and
`name`, mirroring §6.15 EPSPromptBuilder's own. Owner-chosen semantics:
COMBINE (cross product), incoming text FIRST. For each incoming text, for
each selected/pinned entry, one output -- `separator.join([incoming, entry])`
for text, `"+".join([incoming_name, entry_name])` for name (names always
join with `+`, never `separator`). Order is INCOMING-MAJOR, which is the
owner's own description: *"the first item in the first prompt notebook ...
added sequentially to the selected items in the second notebook, then the
second item ... and so on."*

**The single rule covers both cases he described.** A Builder, or any plain
STRING source, is ONE incoming prompt -- the Builder concatenates its own
blocks before anything leaves it -- so `1 x 3 = 3` and the Notebook runs
exactly as often as it would have. Two notebooks chained is `2 x 3 = 6`.
Multiplication only appears when the upstream genuinely holds several
prompts.

- **New TAIL widget `separator`** (default `\n` since 2026-09-09 -- the
  owner's ask, "should be \n not a comma"; a plain STRING widget cannot
  hold a real newline, so the widget carries the two-character ESCAPE and
  `_decode_separator` converts it. Only the DEFAULT moved: `widgets_values`
  carries the VALUE, so any workflow that already saved `", "` keeps it.)
  (visible, Builder escape
  decoding), appended AFTER `pinned`/`drafts`. Verified: `pinned` stays
  index 2 and `drafts` index 3, so no saved workflow shifts (§8). This is
  the hazard that makes adding a widget here non-trivial.
- **`INPUT_IS_LIST = True` is now declared**, which changes how EVERY widget
  on this node arrives, not only the new links -- `file`, `entry`, `pinned`,
  `drafts` and `separator` all come list-wrapped and are undone by
  `_unwrap_scalar`/`_as_list`. The class docstring previously asserted the
  opposite and was rewritten.
- **Unwired is byte-identical to before**; `text is not None` separates
  UNWIRED (one pass, no incoming part) from wired-but-empty (zero outputs).
- **The run-count estimator multiplies.** `cross_sweep.js`'s
  `LoraLibraryNotebook` branch now walks the `text` link and returns
  `inner.count * lines`, with a NEW cycle guard because that branch never
  recursed before. Contrast the EPSPromptBuilder branch directly below it,
  which PASSES its axis through rather than multiplying -- the two nodes
  take the same input and do different arithmetic, so neither branch may be
  copied from the other. Rig-verified: 2x3 reads "Runs: 6", unwired and
  Builder-fed both read "Runs: 3".


**Clipspace copy is full-res from EITHER view (v0.94.0, owner report
2026-09-09: "if you copy from the grid you get a different image size than
if you copy from the 1 up view ... you should get the same (largest
possible) size image").** The grid deliberately renders 256px thumbnails
(`thumbUrlForRef`) and swaps the full-res image in only for the FOCUSED
tile -- a real performance win, kept. But core's `ComfyApp.copyToClipspace`
copies `node.imgs[i].src` verbatim, so a grid-view copy carried a thumbnail
and a 1-up copy carried the original. Rig-measured on a 1536x864 frame: the
grid displays 256x144, and the grid-view copy used to hand you exactly that.

Fixed by wrapping the STATIC `ComfyApp.copyToClipspace` once at module
scope, guarded, chained-never-replaced -- the same posture `save_image.js`
uses for its one-time `app.handleFile` wrap. For an EPSImageGrid node every
tile's `.src` points at its full-res URL for the exact duration of the
original call and is restored in a `finally`; every other node type passes
straight through. `imageIndex`/selection is never touched, so only the
SIZE changes. Both views now yield 1536x864.

**Wrap the FUNCTION, never the menu entry.** The obvious hook is the "Copy
(Clipspace)" context-menu item, but that label is localized -- the frontend
bundle ships `コピー (Clipspace)`, `کپی (Clipspace)` and more -- so matching
on its text would silently do nothing for a non-English user AND would
cover only that one route in. This is a general rule for hooking core UI,
not a detail of this fix.

**This is the documented exception to the file's own "thumbnails only,
never the full-res fetch" rule**: clipspace is a PIXEL-CONSUMING path, so
it gets the real image. Do not "optimise" it back to a thumb.


**Upload a video from the VIEWER's own disk (v0.95.0, owner report
2026-09-10: Frame Saver "only lets you select a frame from a host machine,
and not from a machine that is connected to it (like one of my macs) ...
This makes the component mostly unusable for me").** He drives ComfyUI on a
Windows PC / Linux box from a Mac over the LAN, and the video lives on the
Mac. Browse lists the SERVER's disk, is correctly host-only, and stays so;
paste-a-path only takes server paths. So a remote viewer had no way in.

- **An `Upload…` button, shown on local AND remote viewers**, opens the
  browser's own file picker -- the VIEWER's disk -- and sends the file
  through core's `POST /upload/image` (no file-type restriction despite the
  name) into the input root, exactly where core's Load Video looks.
  Drag-and-drop onto the node takes the same path. Progress uses
  `XMLHttpRequest` (fetch has no upload-progress event) with Cancel.
- **`video_path` then holds the annotated ref** `folder_paths` resolves
  (`clip.mp4 [input]`) -- no new widget, so §8 order is untouched. An
  uploaded ref rides the SAME ungated `input_ref` preview/probe/stream path a
  wired Load Video always used (`effectiveSource()` generalised it off
  `state.wired`); a wire still wins. Execution (`run`/`IS_CHANGED`) resolves
  it through `routes_frame_saver._resolve_input_ref` -- the routes' own
  resolver, never a second one. Rig-verified end to end: an upload from
  outside ComfyUI's folders executed and decoded at the clip's real 320x180.
- **Path vs ref: "absolute in EITHER platform's syntax" is a path.** The
  upload round claimed client and server "can never disagree"; they could.
  `looksAbsolutePath` (JS) treats `C:\...`, `C:/...` and `\\server\...`
  as absolute on every OS, but `Path(...).is_absolute()` answers in the
  LOCAL platform's syntax, so on the owner's Linux box a PC-saved path was
  "not absolute" and got misrouted into input-ref resolution, failing with a
  misleading "invalid input_ref". The backend now also consults
  `lora_library.context.is_foreign_absolute` (the pack's 2026-08-28 answer to
  exactly this). Rig-confirmed the old check misrouted all three Windows
  shapes, and that a `C:\...` path now fails as "could not open video file".
- **The upload ceiling is READ, not guessed.** ComfyUI rejects uploads over
  `--max-upload-size` (default 100 MB) with HTTP 413 -- a few minutes of
  1080p exceeds it. The server REPORTS its live value: `GET /features` ->
  `max_upload_size` (bytes), from `comfy_api/feature_flags.py`, where CLI
  flags are filtered so they can never override a core key -- so it always
  equals the running flag (rig: 104857600). `fetchServerUploadLimitBytes()`
  caches the promise, never rejects, falls back to 100 MB on an older server,
  and does NOT cache a failed read. A pre-upload warning names the real
  figure; the 413 message is the ground truth. The busy slot is claimed
  BEFORE that await, or a double click in the gap starts two uploads.
- **Raising it on ComfyUI Desktop:** Settings -> Server-Config -> Network ->
  "Maximum Upload Size", then restart (the limit is read once, at
  `web.Application(client_max_size=...)`). Deliberately NOT Desktop's
  free-text "Server launch" box: in Comfy-Org/ComfyUI #8690 flags typed there
  were split into single characters and Desktop would not start. Both
  messages say so.

**Nested subgraphs (v1.2.0, §7.10; owner ask 2026-10-03).** A row wired into a
SubgraphNode input behaves like any other wire and adopts that input's declared
INT/FLOAT/BOOLEAN. A row inside a subgraph wired to the subgraph's own output (link
`target_id` -20) used to be skipped by the checkbox, leaving a row marked OFF
while the wire still carried the number. The shared unplug helpers
(`collectOutputTargets` / `disconnectAllTargets` / `reconnectRememberedTargets`,
also used by EPS Bypass) now remember it as `{"node": -20, "input": <subgraph
output name>}` in the row's `links` memory, unplug it with
`SubgraphOutput.disconnect()`, and replug with `SubgraphOutput.connect` (skipped
if the slot has since been claimed; the type veto still applies, each item
fails soft on its own). A graph that is not a real Subgraph degrades to the old
behaviour (the link is neither remembered nor touched). A row wired only to a
subgraph output stays untyped (`*`) and renders as a plain int-or-float number.
The Number Controller has no required-input guard: its checkbox contract relies
on the wire going to a widget-backed or promoted INT/FLOAT/BOOLEAN input.

## §6.18 `EPSBypass` (display: "EPS Bypass", v0.99.0) — switch a wire off, and what it feeds sees nothing

New in v0.99.0. Owner ask, verbatim: *"A node you can plug something into
(like audio), switch it off, and it looks to the downstream node like
nothing is connected."* Muting the source node had been tried and did not do
it. Backend `eps_image/nodes_bypass.py`, frontend `web/eps_image/bypass.js`.
Class id `EPSBypass` (FROZEN, §8), category `EPSNodes/Utilities`.

- **Why it UNPLUGS instead of blocking (decided; do not redesign).** The
  obvious backend answer is an `ExecutionBlocker` on the off path, and it is
  wrong. Core's per-node dispatch (`execution.py`'s `process_inputs`) walks
  EVERY resolved input of a node and skips the node outright the moment ANY
  one is an `ExecutionBlocker` — required or optional, no distinction. A
  blocked AUDIO branch into a video node's optional `audio` input would skip
  the whole video node (and everything after it) instead of producing a
  silent video. The only thing that makes a consumer run "as if nothing were
  connected" is the link genuinely not existing in the submitted prompt, so
  the FRONTEND removes it. That is legal exactly when the consumer's input is
  OPTIONAL: an unconnected REQUIRED input fails validation with "Required
  input is missing". Hence the required-input guard below.
- **Contract.** `RETURN_TYPES = ("*",)`, `RETURN_NAMES = ("output",)`; one
  OPTIONAL wildcard socket `value` (the `"*"` technique of §6.11 — core's
  `validate_node_input` accepts `*` on either side of a link; the frontend
  adopts the concrete type); no list flags, no lazy input, no `IS_CHANGED`.
  Two widgets, in this order (a persistence contract, §8 — `widgets_values`
  restores positionally, so hidden state goes last):

  | # | Widget | Kind | Notes |
  | --- | --- | --- | --- |
  | 1 | `enabled` | BOOLEAN, default `true` | visible; `label_on` "on", `label_off` "off — sends nothing" (the toggle's own text in both renderers) |
  | 2 | `links` | STRING, default `"{}"`, `hidden: true` | the frontend's private wire memory; the backend never reads it |

  `value` is a socket and occupies no `widgets_values` slot. Input names are
  frozen (inputs restore by name).
- **Backend behaviour.** Enabled: `(value,)` — the very same object, no copy.
  An unwired input arrives as `None` and is passed through as `None`: that
  is what an optional consumer's own default already is, so a muted or
  absent upstream still reads as "nothing" to it (a blocker there would skip
  the consumer, the failure this node exists to avoid). Disabled but somehow
  EXECUTED: the silent `ExecutionBlocker(None)`, never the value — **the
  refused-unplug fallback path, not the normal one.** With the wire gone the
  node has no consumer and is never run. It runs only when a wire is still
  attached while the toggle says off (an API caller that never loaded the
  frontend, a BOOLEAN wired into `enabled`, a hand-edited workflow, a
  frontend that could not unplug), and there "off always means off": a
  blocker skips the consumer rather than leaking the value through an off
  switch; `None` for the message keeps it silent (a string would surface as
  an error). Any falsy `enabled` other than an absent one is off.
- **Toggle OFF (frontend).** Guard first, then remember, then unplug:
  `collectOutputTargets` → `links` widget → `disconnectAllTargets`
  (`target.disconnectInput(slot)` per link — the rig-verified call of §6.17).
  **Toggle ON:** `reconnectRememberedTargets` — `node.connect(...)`, the same
  validated path a manual drag uses — then the memory is forgotten.
  All-or-nothing: if a wire survives the unplug, everything is put back and
  the toggle returns to ON with a toast. Switching off with nothing wired
  does nothing and leaves any existing memory alone.
- **Shared code is IMPORTED, not copied** (`docs/plan/ROADMAP-shared-panel-code.md`:
  this pack's duplicated-helper fixes have missed siblings three times).
  `bypass.js` imports number_controller.js's `collectOutputTargets`,
  `disconnectAllTargets`, `reconnectRememberedTargets`,
  `normalizeRememberedLinks`, `hideValuesWidget`,
  `isOutputConnected`, `installMinWidth` (from `lora_library/panel_helpers.js`
  since 2026-11-13), and distributor.js's `resolveAdoptedType`,
  `LINK_COLOR_OWNER_KEY`, `LINK_COLOR_RESYNC_HOOK` — all under their existing
  bare names (those files gained `export` and a comment naming `bypass.js`;
  no behaviour changed). Only the trivial `nodeClassOf`/`findWidget`/
  `linkById`/`toast` lookups are local copies. A change to any imported name
  is a change to both nodes: grep `web/`, run `tests/test_bypass_js.py`.
- **The required-input guard — refuse wholesale, never partially.** Before
  anything is disconnected every live output link is classified
  (`inputVerdict`), in this order:
  1. a **widget-backed** input (`slot.widget`) is SAFE even though its
     definition says `required` — unplugging returns the widget's own value,
     which is always serialised (the mechanism §6.17's checkbox rests on;
     e.g. a KSampler's `cfg`);
  2. the target class's definition (`constructor.nodeData`, the frontend's
     copy of `/object_info`): V1 `input.optional` / `input.required` by name,
     then V2 `inputs[name].isOptional` (absent = required);
  3. the slot's **hollow-circle shape** (`RenderShape.HollowCircle`, 7 — what
     the frontend stamps on optional inputs) for a dynamic socket the
     definition does not list (a Switcher's `image_N`);
  4. anything else is `unknown` and treated as REQUIRED: an unplugged
     required input fails the run, an unnecessary refusal only costs a
     message.

  A link the memory could not record (its target node is gone, a subgraph
  output at `target_id` -20 in a graph that is NOT a real Subgraph — v1.2.0
  handles the real case, see "Nested subgraphs" below — or an input with no
  name — the legacy Reroute NODE's) is `unrestorable`: `disconnectAllTargets` severs every link, so an
  unrecorded one would be lost for good. If ANY link is unsafe, NOTHING is
  unplugged, the toggle snaps back ON (set directly, never through its own
  callback, and asserted again next tick so it wins even when the Vue
  renderer writes its model after the callback), and a long-lived warn
  toast names up to three offending inputs by node title, id and input name
  and says why (`refusalMessage`; e.g. *Can't switch off: Save Audio #5
  (audio) is a required input, so unplugging it would fail the run with
  "Required input is missing". It stays on.*).

  **Partial case, decided: a mix of optional and required targets refuses
  wholesale.** Unplugging only the optional ones would leave the node
  reading OFF with a wire still attached; the backend fallback would then
  block that remaining consumer — a silently skipped node, exactly what this
  feature exists to prevent. It is also one sentence to explain. The user's
  fix is to feed the required node some other way.
- **The memory** is `{"owner": <this node's id>, "links": [{"node": id,
  "input": name}, ...]}` (an empty memory is `"{}"`, so a switched-on node
  leaves no residue in its saved workflow). Targets are keyed `{node id,
  input NAME}` — inputs restore by name (§8); a wire into the owning
  subgraph's own output node is `{node: -20, input: <subgraph output name>}`
  (v1.2.0, "Nested subgraphs" below). **`owner` exists for
  copy/paste:** a pasted OFF Bypass carries the original's memory, whose
  targets are the ORIGINAL consumers with their inputs free, so switching
  the copy on would wire it into them. A pasted node has a new id, so memory
  whose `owner` is not the node's own id (or is missing) is stale and
  ignored (`parseMemory`).

- **A copy owns no memory (shared rule, §6.4 / §6.18 / Number Controller).**
  The owner id alone cannot tell "my memory" from a copy pasted into ANOTHER
  workflow whose new node happens to get the original's id while an unrelated
  node there has a target's id: node ids are only unique per graph, and the
  replug would draw a wire nobody drew. So the memory belongs to ONE node and
  a copy is another node: `configuredAsCopy(info)` (number_controller.js)
  recognises a `configure()` without a real saved id -- a paste
  (`_deserializeItems`: `graph.add` first, THEN `configure` with
  `info.id = -1`) or `clone()` (Ctrl+C / Alt-drag, `data.id = undefined`,
  possibly never joining a graph) -- and each memory's `onConfigure` wrap
  drops what it remembers right there (switcher: the property; Bypass: the
  `links` widget; Number Controller: every row's `owner` + `links`), before
  any settle, so the dropped state is also what serialises. A workflow load,
  undo/redo, tab switch, Save As, Duplicate (the last two give the workflow a
  NEW id but keep every node id) and convert-to-subgraph configure each node
  with its saved id and keep the memory.

  **Inside a subgraph the stamp carries the subgraph's UUID too (`graph`).**
  `configuredAsCopy` cannot see a pasted SUBGRAPH: frontend 1.52.7's
  `_deserializeItems` (LGraphCanvas.ts) gives every pasted definition a new
  UUID (`subgraphInfo.id = createUuidv4()`), runs
  `remapClipboardSubgraphNodeIds` (renumbers the interior ids that collide
  with the destination workflow, never touching widget values or
  properties), then `createSubgraph(info)` + `subgraph.configure(info)`
  configure each interior node with its (remapped) REAL id -- so `owner`
  still matches while a remembered target id can now name an unrelated
  interior node. A definition's UUID, in contrast, survives a workflow load,
  undo, tab switch, Save As and Duplicate (`saveAs` / `duplicateWorkflow`
  change only the ROOT `state.id`), and changes exactly when the definition
  is copied. So a node in a subgraph writes `{"owner": id, "graph": <UUID>,
  ...}` (`memoryStamp`, number_controller.js) and `isForeignStamp` refuses a
  memory whose `graph` differs from the subgraph the node is now in; the
  same `onConfigure` wrap that drops a copy's memory also drops that
  foreign memory (and re-stamps a still-valid one), before any settle. The
  ROOT graph writes no `graph` and never compares one: its id changes on
  Save As / Duplicate while the memory stays valid, and a root paste is
  `configuredAsCopy`'s case. Memory with no `graph` -- saved before this
  stamp existed, or written in the root graph and then converted into a
  subgraph (convert-to-subgraph keeps node ids and the target moves with it)
  -- is accepted ONCE by a node configured inside a subgraph and stamped for
  it right there; the one gap is such an unstamped memory pasted inside a
  subgraph before it was ever re-opened, which is accepted like any older
  memory. Unpacking a subgraph gives each node a new id, so the `owner`
  check drops its memory. Not covered: a memory whose target sits in another
  graph (e.g. outside a subgraph the node was converted into) and whose id is
  later reused by a new node there: the replug then connects to that node if
  it has an empty input of the same name.
- **Multi-target and stale-target rules.** Every link off the output is
  remembered and restored (fan-out). Replug is ONE attempt and then the
  memory is forgotten (§6.17's reasoning: otherwise a later manual unplug
  would silently reconnect). Each remembered item fails soft: a node no
  longer on the graph, an input no longer present by that name, a type the
  socket now refuses, or a socket another wire has since claimed — **never
  stomped** — is skipped without an exception, and a toast says how many
  came back ("Reconnected 1 of 2 wires…"). A NEW wire dragged out of an OFF
  node is unambiguous intent: it switches the node back ON and forgets the
  memory (§6.17's `autoReenableNewlyWiredRows`), run only from the live
  connection hook — never from the reconcile pass, where "stored off, still
  wired" is indistinguishable from a state Apply that has not caught up — and
  only for a connection event that fires OUTSIDE a whole-graph load
  (`app.configuringGraph` is read at EVENT time; by the time the deferred
  pass runs a synchronous load has already finished).
- **§6.16 state registry.** `EPS_STATE_WIDGETS` declares `enabled` as kind
  `boolean` (new with this node, §6.16) and EXCLUDES `links` with a reason:
  a captured state that carried the memory could overwrite the live memory —
  typically with an empty list, if captured while ON — while the node is
  off, leaving nothing to reconnect on the next switch-on.
  **An Apply reaches the wiring, not just the toggle.** The controller's
  write loop does `widget.value = v; widget.callback?.(v, canvas, node)` per
  node and then `announceWidgetsChangedExternally`. The toggle's callback is
  wrapped (chained, never replaced), so the write itself runs the same
  `onEnabledChanged` a click does; the announce subscription
  (`__epsBypassReload`) is an idempotent second pass that also serves a
  writer which sets the value WITHOUT the callback (stored OFF + still wired
  → guard + unplug; stored ON + unwired + memory → replug; else a repaint).
  Applying OFF onto a required target is refused and reverted like a click —
  the controller's summary still counts that node as written, and the toast
  says why.
- **The re-render law (§7.9).** The two widgets are the only durable stores;
  nothing is cached JS-side. `settle` (adopted type, labels, link colours) is
  read-only with respect to every widget and idempotent, so a tab switch /
  undo / redo / reload re-derives everything from the saved widgets and the
  saved links (`onConfigure` settles once immediately and once more after the
  whole graph is configured, when a peer's inputs are restored).
  **Loading never rewires**: an OFF node that loads wired, or an ON node that
  loads unwired with a memory, is left exactly as it is — only a user action,
  a state Apply, or a wire dragged on changes the graph (the backend
  fallback keeps "off" meaning off meanwhile).
- **Type adoption** is §6.11's (one type per node, the input link first, then
  the output links) minus the allowlist: any type may be carried. Both sockets
  take the adopted `.type` and a `.label` of the type itself (`AUDIO`,
  `IMAGE`) or `any`; once concrete, litegraph's own `isValidConnection`
  refuses a mismatched later connection, so no veto hook is installed. Links
  are recoloured to the adopted type honouring the v0.98.0 owner-tag
  convention (`LINK_COLOR_OWNER_KEY`/`LINK_COLOR_RESYNC_HOOK`, imported from
  distributor.js, which re-exports the key from `owned_link_colour.js`), so a Grid in Collect-only mode feeding this node keeps its
  dimmed wire.
- **"Off" is visible on the node, with nothing drawn on the canvas:** the
  toggle's own text (`label_off`) reads "off — sends nothing" and the output
  socket's label says the same. Nothing is hand-drawn, so §7.5's
  `VUE_AFFECTED_CLASSES` gate does NOT apply and the node is not listed there.
- **Known limits, stated rather than discovered.** Switching off
  garbage-collects the wire's NATIVE link reroutes (core's `disconnectInput`
  default), so switching on reconnects straight. A legacy Reroute NODE
  downstream refuses (above); a wire into a subgraph's own output no longer
  does (v1.2.0, "Nested subgraphs" below). A BOOLEAN wired into `enabled`
  bypasses the callback entirely, so there is no unplug: the backend
  fallback blocks the consumer. Muting or bypassing the Bypass node itself
  is core's own mechanism and omits it from the prompt.
- **Tests:** `tests/test_bypass.py` (passthrough, blocker fallback, wildcard
  typing, widget order, registration, registry entry) and
  `tests/test_bypass_js.py` (the real `attach()` driven against a fake
  litegraph graph: round trip, fan-out, every guard verdict, refusal + Vue
  ordering, rollback, stale/claimed targets, rebuild, load-never-rewires,
  pasted copy, Universal State apply routes, auto re-enable, adoption,
  colour ownership, plus source pins for the shared-import and
  read-only-settle rules); the `boolean` kind in `tests/test_state_registry.py`,
  `tests/test_universal_states_store.py`, `tests/test_universal_controller_js.py`.
  Not covered by tests, verified on the rig: a real litegraph `connect`, the
  Vue renderer, a real `/object_info`, and `graphToPrompt` omitting the input
  (acceptance: LoadAudio → EPS Bypass → CreateVideo → SaveVideo with the
  Bypass OFF must still run CreateVideo and save a silent video).

**Rig-verified (lead, 2026-09-28, ComfyUI 0.36.0, frontend 1.52.7).**
- **Acceptance.** LoadAudio → EPS Bypass → CreateVideo → SaveVideo, with
  `ffprobe` on the saved files:
  - ON: the video has h264 video and aac audio;
  - OFF: CreateVideo still ran and saved h264 video with NO audio stream, and
    the queued prompt carried no `audio` key;
  - ON again: the wire returned to the same socket.
- **Guard.** A second consumer, PreviewAudio (required `audio`), refused the
  switch-off wholesale. The toggle snapped back ON and both wires stayed, with
  the toast naming "Preview Audio #6 (audio)".
- **Save and reload while OFF.** Stayed off, nothing rewired, and the memory
  survived; switching ON after the reload reconnected.
- **Real Universal State Controller.** A state captured OFF and applied while
  ON unplugged the wire. A state captured ON and applied while OFF replugged it.
- **Muting, for comparison.** Muting a LoadAudio wired DIRECTLY into
  CreateVideo also yields a silent video on this frontend: the muted node and
  the `audio` key are both omitted from the prompt. Muting falls short when
  there is a node between the source and the optional input, when the source
  also feeds other consumers, or when the state has to live in a Universal
  State. Those are the cases this node is for.

- **Nested subgraphs (v1.2.0, §7.10; owner ask 2026-10-03: "Make sure all of
  the nodes that can control other nodes also looks into nested nodes").** Two
  wires cross a subgraph boundary and both work. (a) A wire INTO a SubgraphNode
  input is unplugged like any other, but the guard no longer judges the
  SubgraphNode by its own (absent) `nodeData`: it follows the wire to every
  real inner consumer (`api.resolveLinkTargets`, through further SubgraphNodes
  and subgraph-output pass-throughs) and applies the per-input rules above. A
  PROMOTED widget on that SubgraphNode input is safe (its value takes over when
  the outer wire goes; core's `ExecutableNodeDTO.resolveInput` reads
  `input.widgetId`), and so is a subgraph input nobody reads. (b) THIS node
  inside a subgraph, output wired to the subgraph's own output (link
  `target_id` -20), is remembered as `{"node": -20, "input": <subgraph output
  name>}` (the name, not the index or label), unplugged with
  `SubgraphOutput.disconnect()` and replugged with
  `SubgraphOutput.connect(output, node)`, skipping a slot that now holds
  another link (core's `connect` would replace it). The guard classifies the
  consumers OUTSIDE, one set per SubgraphNode instance of the definition
  (`api.locationsOfNode`); an unused definition has none. The refusal stays
  all-or-nothing, and nested consumers are named `Subgraph name › Node title
  (input)`. Both connection hooks also match an output event by this node's own
  output INDEX, because a subgraph output's `disconnect()` reports the
  SubgraphOutput as the slot. A -20 wire in a graph that is not a real Subgraph
  still refuses as unrestorable.

## §6.19 `EPSSplatPlacement` (display: "EPS Splat Placement", v0.100.0) — make Render Splat match the 3D preview

**Owner report (2026-10-02).** Save Splat → Get Splat → core Render Splat,
with Save Splat's `camera_info` feeding Render Splat, worked, but the splat
"is very small in the center of the image ... almost a dot".

**Cause (frontend 1.52.7 sources, confirmed on the rig).**
- `SplatModelAdapter.capabilities` sets `fitToViewer: true` and
  `fitTargetSize: 20`.
- `SceneModelManager.fitToViewer` (the viewer's Fit to viewer button) and the
  gizmo transform the MODEL group: it is scaled to a 20-unit box and
  re-centred, then the camera is reframed on the enlarged model.
- `load3dSerialize.snapshotLoad3dState` reports both halves at Run time:
  `camera_info`, and `model_3d_info` (the group's position, quaternion and
  scale).
- Core Render Splat reads only the camera, so it draws the raw-sized splat
  through a camera framed for a model ~20× larger.
- On the rig, Fit to viewer took the test splat to scale 15.29 at position
  (-37.05, 11.02, 1.95); Render Splat alone drew it as a 15×15 px speck at
  512².

**The node.** Required input `splat` (`SPLAT`), optional `model_3d_info`
(`LOAD3D_MODEL_INFO`), one `SPLAT` output; CATEGORY `EPSNodes/Utilities`.
Backend only, with no frontend file and no widgets. torch is imported lazily
(module import stays torch-free, which a test pins).

**Coordinates.**
- The viewer places the splat as world = T + R S (F p), with F =
  diag(1, -1, -1). `SplatModelAdapter` turns the splat 180° about X
  (`splatMesh.quaternion.set(1,0,0,0)`) because splat files are 3DGS Y-down,
  and the group transform is `model_3d_info`.
- Render Splat reads world w as splat point F w (`_camera_basis`).
- So the splat Render Splat needs is p' = F T + (F R F) S p. As a
  quaternion, F R F is just (w, x, -y, -z).
- Uniform scale multiplies the gaussian scales and composes the quaternions.
  Non-uniform scale transforms each covariance by A = (F R F) S and
  re-decomposes it, the same method as core Transform Splat.
- Core Transform Splat could not be reused: it takes no `model_3d_info`, and
  it applies scale AFTER rotation (diag(D) R), while the viewer applies it
  before (R S).
- SH colour is not rotated, the same choice as core Transform Splat.

**Passthrough.** An unwired, empty or identity `model_3d_info` returns the
same splat object. A list takes its first model (a splat viewer holds one).
Garbled fields fall back to the identity component, and a zero quaternion is
the identity.

**Verified on the rig (2026-10-02, ComfyUI 0.36.0, frontend 1.52.7).**
- Setup: Load 3D with an off-origin, axis-coloured test splat, Fit to viewer
  invoked, and Load 3D's own captured image as the browser ground truth.
- Render Splat after this node matched the viewer: per-axis colour masks had
  IoU 0.919 / 0.911 / 0.849, and centroids within 4 px of 512.
- Render Splat without it: IoU 0.002 (the dot).
- What remains is the two renderers differing (Spark in the browser, EWA on
  the server), not placement.

**Tests** (`tests/test_splat_placement.py`) check positions and covariances
against an independent statement of the viewer model above, for uniform,
the rig's real fit, and non-uniform. With the F flip removed, all three cases
fail.

## §6.20 `EPSGroupBypass` (display: "EPS Group Bypass", v1.14.0) — switch a whole group, from a boolean wire

**Owner ask (2026-11-02):** "Is there a group bypass switch that takes an
input like a boolean? One that I could control from the EPS Number node?"
Agreed shape: an on/off switch, a group dropdown, a `mute` SWITCH (owner:
"Make mute a switch not a dropdown since it's a boolean"), and the switch's
own socket as the optional boolean input.

**Why frontend-only (decided).** Core fixes every node's mode BEFORE a run:
`graphToPrompt` leaves muted nodes out and wires bypassed ones through. A
value computed during a run cannot bypass anything in the same run, so the
node reads the value on the CANVAS and sets modes there. The backend class
(`eps_image/nodes_group_bypass.py`) has `RETURN_TYPES = ()` and no
`OUTPUT_NODE`, so `validate_prompt` (which walks from output nodes only)
never validates or executes it — which is also why the `group` combo may hold
labels the backend's one-entry list `["(none)"]` never heard of. It still
appears in the submitted prompt; a rig run with it present succeeded.

**Widgets (§8 positional, do not reorder):** `enabled` (BOOLEAN, default
true, `label_on "on"`/`label_off "off"`), `mute` (BOOLEAN, default false),
`group` (COMBO, default `(none)`), then hidden `group_id` (STRING, optional,
`"hidden": True`, default `""`). Every widget has its own socket on the
installed frontend; wiring the `enabled` (or `mute`) socket is the boolean
input.

**Targeting.** `group_id` holds the target group's litegraph `id` (string);
`group` is its display label. Options come from a FUNCTION over the node's
own graph's groups (`graph.groups`), `["(none)", ...labels]`; a title
shared by several groups, an empty title, or a title of `(none)` is shown as
`Title [#id]` so every label is unique (`groupOptions`). Resolution
(`findTargetGroup`): by id first, else by label (a save without an id; the
id is then recorded). A rename updates the label on the next poll.

**Reading a driven switch** (`readSwitch`): the socket's real source via
`api.js` `resolveInputSources`, through legacy Reroute nodes
(`resolveSourcesAt`, ≤16 hops) and subgraph boundaries. An
`EPSNumberController` source reads `values[num_N].value` for the linked
output's name (`numberControllerRowValue`, non-zero = true — the backend's
`value != 0`); any other source reads its `value` widget (or its only
widget). `coerceBoolean` accepts booleans, finite numbers, and
`true/false/on/off/yes/no`. Several sources (a shared subgraph definition)
must agree. Unreadable → `null`: the label says
`enabled ← ? (not readable before the run)` and the group is left alone.
A readable driven value is mirrored into the widget's `value` and its label
becomes `enabled ← on|off` (`widget.label`, display only); the linked
widget is greyed by core in both renderers.

**Wanted mode** (`wantedMode`): enabled → ALWAYS (0) regardless of `mute`;
off → NEVER (2) with mute, else BYPASS (4); an unreadable `enabled`, or an
unreadable `mute` while off, → `null` (no change).

**Applying — transitions only.** One shared 200 ms `setInterval`
(`refreshAll`, also called straight after a click) computes the key
`groupId|mode` per node. `state.last` undefined (fresh attach, and reset by
every `onConfigure` — load, paste, undo, tab switch) ADOPTS the current key
without writing: saved modes are already right, and the driver may not have
restored its value when this node's `onConfigure` runs. Otherwise, only
when the key changes: if the old group still exists and was not ALWAYS, its
members go back to ALWAYS first; then every member of the target group
(`group.recomputeInsideNodes()` then `group.nodes` — core's centre-inside
rule) is set to the wanted mode with `node.mode = x` (core's own
`toggleSelectedNodesMode` write), EXCEPT this node and every source node
driving it. A change that touched any node dirties the canvas and requests an
undo capture (`button_row.js` `captureUndoState`) — rig: one Comfy.Undo puts
back both the Number Controller value and the modes. Skipped while
`app.configuringGraph`. Never re-asserts: a member set by hand keeps its
mode until the next transition; a node dragged into the group while off is
not switched until then (stated limit, rgthree's Fast Groups Bypasser
behaves the same).

**§6.16 state registry:** `enabled` and `mute` as kind `boolean`; `group`
and `group_id` EXCLUDED (retargeting is layout, and an id only means
something in the workflow it was picked in). An Apply writes the widget and
the poll performs the transition.

**Tests:** `tests/test_group_bypass.py` (backend declaration; the real
module under Node against a hand-built graph: adopt-without-writing,
bypass/mute/on, never-reassert, Number Controller driving, unreadable
driver, retarget-while-off, rename and label-only saves, pure helpers).
Rig-verified 2026-11-02 on frontend 1.52.7, classic and Nodes 2.0: real
Number Controller row adopting BOOLEAN on the socket, typing 1/0 in its box,
the mute switch moving off from NEVER to BYPASS, save/reload, group rename,
`Comfy.Undo`, and a queued run with the node present.

## §7 Frontend surfaces

**§7.2 amendment — load-failure is an explicit, value-preserving ERROR
STATE (v0.52.1, owner report 2026-08-03: "the notebook node will reset to
default values ... It should never reset unless the user resets it").**
A failed `GET /notebook` (403 for an unshared/unmounted path from a
remote browser, or any network/server failure) used to abandon the panel
in its EMPTY pre-load state — blank path bar, empty list, the saved path
visible nowhere (the `file` widget is hidden in both renderers) — which
presents exactly as "reset to defaults"; worse, `state.file` stayed
`null`, so every later write posted `file: null`, which the server
resolved to the DEFAULT notebook (writes landed in the wrong file,
`setSelection` overwrote the saved entry selection, and a workflow save
persisted the loss). Now: the catch sets `state.loadError = {file,
message}` and `state.file` = the ATTEMPTED path; the file panel keeps
showing that path; the list shows a could-not-load message; the status
line carries a **Retry** button; and every MUTATING action (`+ New`,
Save, Delete, rename, move — entry and category alike) refuses through
one `writesBlocked()` gate while the error stands. Widgets are never
touched, so saved values survive by construction. Backend
belt-and-suspenders: every mutating `/notebook*` route 400s on an
empty/absent `file` instead of inheriting `resolve_notebook_file("")`'s
default substitution (reads keep it — a fresh node listing the default
library file is legitimate). Retry paths: the Retry button, reconfigure
(`onConfigure` reloads when `loadError` is set even if the widget value
didn't change), and re-picking the same file. Defense-in-depth: the §7.2
remote read-only revert now EXEMPTS a value arriving via a live link on
the `file` widget-input (workflow-authored host state, fired through
`applyToGraph` at queue time — reverting it swapped in the stale
baseline), while raw remote hand edits still revert.

**§7.2 amendment — shared server-folder picker (v0.74.1):**
`pickServerFolder({title, startDir, isLocal, confirmLabel, confirmPrompt,
confirmFinalLabel}) → Promise<string|null>` (exported from notebook.js) —
the Notebook's Browse… picker refactored onto a shared `openPickerDialog`
core; folder mode dims `.md` files, confirms the LISTED folder (disabled at
Top Level / after a failed listing), optional in-dialog second step; one
picker at a time across callers (`activePickerSession`); `closeBrowsePicker`
removes the overlay / fires the cancel hook only for the OWNING session (a
Notebook teardown never pulls a controller's open picker down). The
Notebook's own file-picking flow is byte-for-byte unchanged. Settings.js
exports `setLibraryDir(path)` (one POST site, mirrors the setting).

**§7.2 amendment — Notebook instant paint + controller states line
(v0.74.0):** the Notebook status row gains a `.llnb-status-cached` mark
("cached — refreshing…", `:empty`-hidden) shown only between a cached paint
and its refresh; the cached paint and the fresh fetch share
`applyNotebookPayload()` so they cannot drift; an `unchanged` answer
touches neither list nor selection. The State Controller's states-location
line (§6.3) is the file panel's sibling at the foot of the controller's
list pane — same `flex: 0 0 auto` discipline as the pin bar, its 30 px in
`getMinHeight`.

**§7.2 amendment — M3 pin badge rows (v0.72.0):** the Notebook's badge is a
`flex: 0 0 auto` row inside its FILL widget; `getMinHeight` grows by 26 px
while pinned and the node is lifted once on pin / given back on unpin
(never below `computeSize()`); the Apply Set badge is a compact standalone
DOM widget sized the §6.10 readout way (`computeSize` + `computedHeight` +
explicit element height; reported height = text + 2·margin), zero-height
and `display:none` until pinned.

**§7.2 amendment — width floor (v0.68.1):** `LGraphNode.size` is a Proxy
over a typed-array view on frontend ≥1.48 — never an Array — so every
module's `Array.isArray(node.size)` guard was dead and the "lift the
current width on load" floor never fired (only the onResize wrap floored
live drags). The lift now goes through `node.setSize([floor, node.size[1]])`,
which runs litegraph's `_sizeUpdated` (the Vue layout mirror) and the
onResize wrap. Whole-workflow loads are also floored by core's post-load
`node.setSize(max(saved, computed))`.

**§7.5 amendment — chaining a hook is ONE helper (chain, never replace):**
a node, graph or widget hook (`onConfigure`, `onRemoved`, `onPropertyChanged`,
`onConnectionsChange`, `onDrawForeground`, `getExtraMenuOptions`, a widget
`callback`, the graph's `onNodeAdded`/`onNodeRemoved`, ...) is never assigned
by hand. `chainHook(target, hook, ours, { warn, label, order, onOriginalThrow,
veto })` in `web/lora_library/panel_helpers.js` captures whatever is on
`target[hook]` at install time and installs a wrapper that runs it and `ours`
with the SAME `this` and arguments and returns THE ORIGINAL'S result. `ours`
throwing never breaks the node and never stops the original: it is caught and
reported as `warn(`${label} failed`, error)`. The rest is explicit:
`order: 'before'` runs ours first (cleanups that need the node intact);
`onOriginalThrow` is `'propagate'` (default: the original's error escapes,
ours is skipped), `'still-run'` (ours runs, then the original's error is
rethrown) or `'log'` (the error is reported as `original <hook> threw`, ours
runs, the result is undefined); `veto: true` (with `order: 'before'`) lets
ours answer for the hook instead of the original (`onConnectInput` /
`onConnectOutput` return `false` to refuse a link; any non-`undefined` answer
short-circuits, and a throwing veto fails OPEN to the original). Install-once
guards stay at the call site (independent chains on one hook are normal), and
the §7.5 amendment below still applies: a graph hook's installed wrapper must
be re-verified, and `chainHook` is what installs it. A site that cannot take
this shape (it must read an argument BEFORE the original runs, it replaces the
hook on purpose, it answers `false` rather than `undefined` with no original)
stays hand-written and is listed with its reason in `HAND_CHAIN_ALLOW` in
`tests/test_chain_hook_js.py`, which fails on any other hand-assigned hook.

**§7.5 amendment — graph-level hooks are not ours to keep (v0.68.1):**
`useGraphNodeManager`'s cleanup and `installErrorClearingHooks`'s disposer
restore `graph.onNodeAdded/onNodeRemoved` to the values captured at THEIR
install on every subgraph enter/exit, dropping any later wrapper — a
one-shot "installed" flag goes deaf after one round trip. Store the
installed wrapper per hook, re-verify `graph[hook] === stored` from a
draw-free trigger and re-wrap the current value when not; install where
`node.graph` is the real (sub)graph (it is null at `nodeCreated`).
`onAfterChange` is not restored. Per-frame memo rule: `LGraphCanvas.frame`
steps once per `draw()`, so a cache keyed on it is same-frame by
construction.

**§7.2 amendment — the search field (v0.53.0, owner ask 2026-08-08:
"a search field at the top of the left row that matches search words with
words either in the title or body of the prompt").** A text input above
the entry list filters as you type: case-insensitive, every
whitespace-separated word must appear somewhere in the entry's NAME or
BODY (AND across words — the Checkpoint Switcher filter's semantics).
The corpus is the `include_text=1` list payload, refreshed by the panel's
own reload cycle, so search can never lag the list (unsaved editor typing
is searchable after Save, by design). Filtering is a pure VIEW: selection,
widgets, and the file are untouched; a selected-but-filtered-out entry
stays selected. While a query is active, collapse state is ignored (a
match hidden inside a collapsed category reads as "search is broken") and
rows are NOT registered as drag sources/targets — drag-reorder against a
partial view would reorder the file in ways the view can't show. Escape
clears the query in place; every keystroke stops propagation (canvas
hotkeys). Zero matches renders a "No prompts match" row.

- **§7.1 Extension entry** `web/lora_library.js`: exactly one
  `app.registerExtension` call named `lora_library.LoraLibrary`; every
  sub-feature module is wrapped so one failure never blocks the others
  (cpsb pattern). About-panel badge links the GitHub repo and shows the
  frontend version.
- **§7.2 Notebook widget**: two panes inside the node via `addDOMWidget` —
  left: scrolling entry list (click = select → loads text right; shows
  category grouping when present) + `＋ New` / `🗑 Delete`; right: plain
  `<textarea>` + `Save` (disabled until dirty) + a muted status line
  (conflicts per §3.5 surface here with Reload / Overwrite). The node is
  resizable; the widget fills available height. Selection writes the
  `entry` STRING widget so serialization needs no custom code.
  - **The panel MUST re-read the file after `configure()`** (2026-07-27,
    owner: "Every time I load a workflow on my Linux machine I have to
    re-select the location of my Notebook .md file… and it doesn't take
    until after recreate node > reset widget values"). Reproduced on the
    real `app.loadGraphData` path. `attach()` fires `reloadNow()` at once,
    but litegraph restores `widgets_values` LAST — after construction and
    `add` — so the panel loaded the BACKEND DEFAULT file's entries, and
    `configure()` then wrote the saved path into the widget *without*
    firing its callback (it assigns `widget.value` directly). `state.file`
    (displayed) and `fileWidget.value` (what a Run reads) then disagreed
    permanently: the node ran the right file while showing the wrong one.
    `wireConfigureReload` wraps `onConfigure` — the one hook that fires
    after the restore, for whole-workflow load AND paste — and reloads when
    they differ. It also re-syncs `lastKnownFileValue`, the baseline the
    remote read-only guard reverts to, which was captured at attach time
    and would otherwise let a remote browser rewrite a loaded workflow's
    saved path back to the default.
  - **An equal-value re-pick must still reload.** `setFileWidgetValue`
    early-returned whenever the chosen path equalled the widget's current
    value — and after a load it always did, so re-picking the same file in
    Browse… was a dead click and the only escape was recreating the node.
    The early return now fires only when the panel is ALSO showing that
    file (`state.file === value`); otherwise it reloads. This is the same
    restore-path lesson as §6.11's Distributor bug, one week apart: **a
    fresh in-session node is not the same code path as one restored from
    disk, and only the latter is what users actually have.**
  - **Every DOM-widget node also has a WIDTH floor** (2026-07-26, owner
    report from Linux: "the container [can be] smaller than the content …
    text boxes or columns break out"). Height was always clamped
    (`getMinHeight`); width never was, so a node could be dragged — or
    restored from a saved workflow — narrower than its layout can render.
    macOS/Windows default UI fonts are narrow enough to hide it; Linux's
    are not. Each module installs an additive `onResize` clamp
    (`installMinWidth`, guard-flagged, wraps-and-calls-through) that also
    lifts the CURRENT width so an already-too-narrow saved workflow opens
    correct: Notebook 320, Lora Loader State Controller 300, Frame Saver
    260. It only ever GROWS a node to the floor.
  - **No hard-coded pixel column widths.** Any column whose width was
    measured against one platform's font (the controller's button column
    was `flex: 0 0 104px`; Frame Saver's frame field `width: 56px`) is
    content-sized with that number as a `min-width` FLOOR instead, so a
    wider font expands the column rather than ellipsising its labels.
  - Multi-select: ctrl/cmd+click toggles an entry in/out of the selection;
    shift+click selects the visible range; plain click collapses to a
    single selection. All selected rows highlight; the EDITOR always shows
    the most recently clicked entry (the "active" one) — editing/saving
    touches only it. The `entry` widget holds the §6.1 newline-joined list.
  - New-below (owner ask 2026-07-19): `＋ New` inserts the new entry
    directly below the ACTIVE entry (via the §5 entry route's `after`),
    in that entry's category — not at end-of-file. With nothing selected it
    appends as before.
  - **Renaming — TWO paths, both required** (owner ask 2026-07-29: "my
    expectation is i can either double click a name to rename in place, or if
    I change the name at the top of the notebook the item becomes savable and
    I can save with the new name"). Entries AND category headers support both:
    - **In place:** double-click the row (counted by `createDoubleTap` in
      `group_helpers.js` as each tap completes: the list re-renders on
      pointerup, so the browser never fires `dblclick` on these rows; the LoRA
      State Controller's group headers work the same way). An input replaces the row's label,
      pre-selected; Enter commits, Esc cancels, clicking away commits.
    - **Editor header:** a NAME field at the top of the right pane always
      shows the active item's name. Editing it dirties the SAME Save button
      the body does, and Save sends the new name as `rename_to` in the very
      same request as the body/description write.
    Both go through the §5 entry/category routes' `rename_to`, refuse
    duplicates client-side first (server authoritative), and surface a §3.5
    conflict through the standard Reload/Overwrite UI.
    **The in-place path is rename-ONLY:** those routes always rewrite the
    body, so it re-sends the target's CURRENT ON-DISK text (fetched at commit
    time), never the textarea's. That matters twice over — the row being
    renamed need not be the one loaded in the editor, and even when it is,
    unsaved body edits must not be committed by what the user asked to be a
    rename.
    **History (don't repeat it):** v0.10.0 shipped an inline rename, it was
    reported not working, and v0.12.0 REMOVED it in favour of the name field
    rather than root-causing it — so the request arrived a second time nine
    days later, and this doc kept a stale bullet promising the removed
    feature the whole time. The original's fatal flaw was that its editor
    lived only in the DOM: any `renderList()` under it (poll refresh, late
    fetch, collapse toggle, drag) restored the plain label and silently
    discarded the typed text. The live text now lives in
    `state.inlineRename.value` and `renderList()` re-establishes the editor
    after every rebuild, so a re-render is invisible to the user.
  - **Share this folder with remote browsers** (owner report 2026-07-29): a
    checkbox on its own row under the file-panel path, shown ONLY when (a) the
    viewer is LOCAL and (b) the current file sits outside everything remote
    callers can already reach — i.e. exactly when a second machine would get
    the §2 403. Ticking it POSTs the file's PARENT folder to the loopback-only
    `POST /lora_library/remote_dirs`; the toggle then self-hides, because the
    condition that summoned it no longer holds. Local-only is not cosmetic:
    see §2 for why a remote caller must not be able to extend that list. A
    remote viewer instead gets the §2 error text, which now NAMES the folder
    and says to go turn this on from the host machine — the old message
    stopped at "not allowed", which is a dead end for the one case that
    legitimately hits it.
  - Delete removes EVERY selected entry (owner amendment 2026-07-18c): the
    confirm label shows the count when >1 ("Are you sure? (3)"); deletion
    is sequential client-side over the §5 delete route, refreshing
    `base_mtime` from each response; a mid-sequence conflict stops the run
    and surfaces the standard §3.5 conflict UI.
  - Categories in the UI (owner ask 2026-07-19): `＋ New` with a name
    STARTING WITH `#` creates a category instead of an entry (the `#` and
    surrounding whitespace are stripped from the stored name). Category
    headers are CLICKABLE and do TWO things at once: (1) toggle
    collapse/expand of that category's entries in the left list (owner ask
    "single tap category name to collapse category"; collapse state is
    UI-only, per-browser, not written to the file), and (2) make the
    category active so the editor pane shows its §3.1 description.
    **One exception to (1), added 2026-07-29:** the tap that first SELECTS a
    header only ever EXPANDS, never collapses. Selecting is the only way to
    get a category's name into the editor, so folding collapse into that same
    tap meant "click the category you want to rename" also hid every entry
    inside it — the rename worked, but it read as the entries having been
    deleted (found on the rig while chasing the rename report). Taps on an
    ALREADY-ACTIVE header toggle collapse exactly as before, so the
    single-tap-collapse ask is intact. The toggle must therefore keep running
    BEFORE `selectCategory()` at both call sites, since it reads
    `activeCategory`'s PREVIOUS value. Save
    writes the description (and rename via the header name field) through
    the §5 category route — the editor is contextual (entry active ⇒ body;
    category active ⇒ description; the mode hint says which). Category
    selection is UI-only: it never touches the `entry` widget, the entry
    selection set, or the node's outputs. Empty categories render from the
    §5 `categories` list.

    **Delete is contextual too (owner report 2026-08-25, "you can't delete
    section headers")** — the ONE exception to "category selection is
    UI-only", because the entry-only rule left an emptied heading nothing
    could remove (§3.4's "categories are the user's prose" keeps it after
    its last entry is deleted). With a header active, `🗑 Delete` deletes
    THAT HEADER through §5 `/delete_category` and ignores the entry
    selection entirely; the entries are NOT deleted, they merge into the
    section above (§3.4 Delete category). Same two-click confirm as an
    entry delete, but the armed status line names the destination and the
    count before the second click ("Delete the "X" heading? Nothing is
    deleted with it — its 3 entries move into "Y"."), and the result line
    repeats them from the response's own `merged_into`/`entries_moved`.
    Deleting the header leaves category mode: the editor drops back to
    whatever entry was selected underneath, and the header's collapse key
    is dropped from `Collapsed sections` so a later category reusing that
    name doesn't come back collapsed.
  - Multi-select drag into a category (owner ask 2026-07-19): when 2+
    entries are selected, dragging any one of them moves the WHOLE
    selection to the drop target, in selection order (one §5 `/move` per
    entry, or a batch — implementer's choice, but base_mtime is refreshed
    between each so the run doesn't self-conflict).
  - Drag a category header to move the whole category and its entries
    (§3.4 Move category, §5 `/move_category`), with the same insertion
    marker as entry drag.
  - File panel (owner amendment 2026-07-18c, reworked 2026-07-19): the
    panel IS the file control — the raw `file` STRING widget is HIDDEN
    (kept only as the serialized value the node reads; §6.1) and the panel
    replaces it. It shows the RESOLVED absolute path FULL-WIDTH (owner ask:
    "make this full width so it doesn't need to be trimmed"); front-trim
    (keeping the filename) only when the path genuinely overflows the bar,
    full path in tooltip. `Browse…` (picker over §5 `fs/list`, now with
    drive/UNC navigation and a type-a-path input — §5) and `Open folder`
    (§5 `open_folder`). When §5 config reports `is_local: false`, both
    buttons hide, the path becomes read-only, AND the host-machine notice
    ("the host controls which file this node reads") shows on ITS OWN line
    only then (owner ask: separate line, only when needed) — never inline,
    never on load when local.
  - Browse picker: a "type or paste a path" input (accepts any absolute
    path incl. UNC `\\server\share`, applied on Enter/Go), a `..` row that
    climbs to the drive list at a drive root (via §5 `dir="ROOTS"`), and
    the drive list itself — so a NAS/other-drive target is always
    reachable (the 2026-07-19 "couldn't leave C:\" fix).
  - Drag-reorder: rows drag within the list with a visible insertion
    marker; dropping emits one §5 `/notebook/move` (before = the row below
    the marker, or `category` append when dropped at a category's end/on
    its header). §3.5 conflicts surface exactly like Save conflicts.
- **§7.3 Settings**: an "EPSNodes" settings section shows backend +
  frontend versions (mismatch ⇒ "pulled but not restarted" hint, cpsb
  pattern) and the `library_dir`. Local browser: editable → `POST /config`.
  **Remote browser (`is_local:false`): the field is genuinely READ-ONLY**
  (owner report 2026-07-19: the prior revert-on-edit fired an error toast
  on EVERY keystroke). Implement read-only robustly for a ComfyUI text
  setting — if the settings API exposes no disabled state, do NOT let
  `onChange` POST or toast at all when remote; silently restore the
  server value with zero user-facing noise. A single calm caption ("The
  library folder is set on the machine ComfyUI runs on.") shown once, not
  per keystroke.
  - **Server-can't-see-the-folder surfacing (owner report 2026-07-19, the
    "NAS .md not found" case).** The settings section reads §5 config's
    `library_dir_exists`/`library_dir_note`: when the SERVER can't resolve
    the configured folder, show a persistent WARNING line with the note
    (e.g. "The server machine can't reach this folder — it looks like a
    macOS path but ComfyUI is running on Windows" or "…can't reach this
    folder right now; is the NAS mounted on the server?"). This turns the
    silent "file not found" at node-run time into an at-a-glance Settings
    warning. The notebook node's own file-not-found error ALSO names the
    RESOLVED ABSOLUTE path it tried (§6.1) so the mismatch is obvious.
- **§7.4 Combo freshness**: after any set CRUD the frontend refreshes every
  `LoraLibraryApplySet` node's `set` combo options in place (no page
  reload). Server-side `VALIDATE_INPUTS` already accepts values the combo
  hasn't seen yet.
  - **`app.refreshComboInNodes()` CLOBBERS a dynamic `values` function**
    (owner report 2026-08-09, "the sets ... aren't updated when the main
    list is updated"; root-caused live on the rig). It overwrites
    `widget.options.values` with a plain frozen ARRAY, so after ANY such
    refresh — ours or one the frontend fires for its own reasons — the
    combo could never see a newly created set again, in EITHER renderer.
    `sets.js` therefore WRAPS that method once and re-installs its values
    function afterwards; the function is durable state, not one-shot
    wiring. **The CRUD event no longer calls `refreshComboInNodes()` (v0.68.1, owner
report "saving a state is slow / non-responsive").** On the installed
frontend (1.48.7) that call is `reloadNodeDefs()`: GET `/object_info`
(every pack's `INPUT_TYPES` re-run server-side), `registerNodeDef` for
EVERY node type, every combo of every node rewritten, the Vue node-def
store rebuilt, two toasts — on the main thread right after Save. Its
premise (that the Vue renderer builds its selects from the node
DEFINITIONS) is false there: the Vue select evaluates
`widget.options.values()` when it opens (`WidgetSelect` `handleOpenChange`
→ `refreshOptions` → `resolveRawValues`), i.e. sets.js's own function and
module cache — the same path canvas uses. The event therefore only forces
the module cache (`refreshSetsCache(true)`), which now honors `force`
while a fetch is in flight (waits for it and runs exactly one more instead
of returning early with the stale list). The wrap around
`refreshComboInNodes` stays for the frontend's own "R" refresh. The
`mirrors loader` combo also carries an identity `options.getOptionLabel`
and a PURE `values`: ComboWidget's per-draw `_displayValue` otherwise
evaluates `values()` — a whole-workflow walk — on every frame; the
vanished-loader fallback to "(any)" runs from a chained `onNodeRemoved`
watch (`healMirrorsTags`) plus one deferred pass per `nodeCreated`, never
from a draw.
  - **A combo can only display a value that is one of its options.** The
    values function therefore always INCLUDES the widget's current value
    (`valuesIncluding`), and `controller.js`'s Push seeds the slug into a
    frozen array before setting it — otherwise pushing a set the list
    hasn't caught up with (another machine's copy of a shared library, or
    a just-created state) rendered blank and read as "the push did
    nothing" (same owner report, second half). Listing it is honest:
    `VALIDATE_INPUTS` accepts it and it is exactly what will execute.

- **§7.5 Vue nodes ("New node design") compatibility** (owner report
  2026-07-29: "in general i feel like there is an uptick in issues using my
  mac to connect to the linux machine with these nodes" — root-caused on the
  rig by flipping `Comfy.VueNodes.Enabled` and watching the pack degrade).
  With that setting on, the frontend renders nodes as Vue DOM instead of
  running litegraph's canvas pipeline, and THREE things follow:
  - **Hand-drawn controls disappear.** Everything this pack paints in
    `onDrawForeground`/`onMouseDown` — Switcher/Distributor per-row toggles,
    Resolution's readout lines, the Distributor's double-click rename — is
    simply not drawn and not clickable. No error anywhere; the features are
    just gone, which reads as "these nodes are broken."
  - **`widget.hidden` is ignored, so plumbing widgets LEAK.** The Vue
    renderer decides visibility from the input spec's OPTIONS
    (`options.hidden` — `useProcessedWidgets.ts`, verified in the rig
    frontend's source maps) and snapshots widget options at creation, so the
    attach-time `widget.hidden = true` this pack uses for canvas does
    nothing there, and a late `options.hidden` mutation does nothing either.
    `toggles`, `grid_uuid`, `video_path`/`frame`, and the Notebook's `file`
    all rendered as raw editable text fields. **Fix: the flag ships FROM THE
    BACKEND** — every internal plumbing input carries `"hidden": True` in
    its `INPUT_TYPES` options (pinned against the real dicts in
    `tests/test_vue_nodes_compat.py`); the frontend hide-sites also mirror
    `options.hidden` for their frontend-created widgets. Canvas ignores the
    key right back, so it is purely additive.
  - **Two browsers on ONE server can disagree.** The frontend nags each
    browser separately to try the new design, and a long-lived tab keeps
    whatever mode it loaded with — so "works on the Linux machine, broken
    from the Mac" can be nothing but the two browsers' render modes. This is
    the first thing to check for any works-here-not-there report.
  - **Window-level gesture listeners must be CAPTURE-phase.** The Vue node
    wrapper stops pointer events from BUBBLING out of the node's DOM, so a
    plain `window.addEventListener('pointerup', …)` never fires there — and
    every gesture that COMMITS in such a listener silently dies: the
    Notebook's row clicks stopped selecting, drags stopped dropping,
    double-click pairs never completed, while element-level listeners
    (typing, buttons) kept working. Capture-phase listeners descend from the
    window before any bubble-path `stopPropagation` can intervene, so they
    fire identically in both renderers; the matching `removeEventListener`
    must pass the same flag or it silently fails to detach. Pinned across
    `notebook.js`/`resolution.js` in `tests/test_vue_nodes_compat.py`.
  - **LAN latency is a first-class test condition** (2026-07-30, the owner's
    "rename does not save from my mac" report — reproduced on the rig only
    after injecting 600ms into every `/lora_library/*` fetch). Two races in
    the Notebook's editor were invisible on loopback (~1ms windows) and wide
    open across machines: a LATE `loadEntryText` resolution overwrote a
    mid-typing name field and hard-reset dirty (fix: `populateEditor` never
    overwrites a focused, user-edited field; baselines still update and
    `refreshDirty` re-derives), and the save path re-baselined
    `lastSavedName` from the LIVE field at RESPONSE time, silently absorbing
    anything typed during the round trip (fix: the baseline is what was
    SENT). Disk-truth parts of a save response (`entries`, `mtime`) fold in
    even when the selection moved on mid-flight, and a rename remaps the
    selection either way. When a frontend race won't reproduce, add latency
    before concluding it doesn't exist.
  Until the pack ships Vue-native widgets (roadmap), `web/eps_image.js`
  detects the mode once per session (`warnIfVueNodesMode`) and toasts the
  honest state of things, naming the setting to turn off. The EPS Image Grid
  Add buttons additionally probe `navigator.userActivation` at click time
  and toast when a click arrives outside its user-activation window — the
  one client-side step of the add pipeline that can refuse in total silence
  (the rest of that pipeline, and every `/eps_image_grid/*` +
  `/upload/image` route, verified working for a genuine non-loopback caller
  on the rig).

**Free-form `file` values are NOT covered by §7.6 (v0.84.0).**
`path_heal.js` matches COMBO values against
`folder_paths.get_filename_list`; a Notebook / Prompt Builder `file` (or a
Frame Saver `video_path`) is free-form with no options list to match
against. Their cross-OS fix is server-side in `context.py` (§2's
foreign-absolute healing) — unconditional and non-rewriting, a different
mechanism for a different shape of value.

**§7.6 Cross-OS model-path healing on load (`web/lora_library/path_heal.js`,
v0.71.0, owner report 2026-08-22: workflows shared between the Windows PC
and the Linux box break because model paths carry the other OS's slash
and every model has to be re-picked).** Combo values carry the saving
OS's separator; on the other machine they are not in the option list
(painted missing, "value not in list" at queue). On `loadedGraphNode`
(core's post-configure `forEachNode` in `app.ts`, subgraphs included,
AFTER widget values restore — core's own combo fix-up only resets `null`
values, or everything for the DEFAULT graph, so a real workflow's
out-of-list value reaches the hook) every combo whose options contain a
separator is passed through `healComboValue`: a string value not in the
options is replaced by the ONE option equal after `\`↔`/` normalization +
trim; zero or several DISTINCT matches → untouched; exact-present
untouched; case never folded. `widget.value` is written directly — NO
callback (a restore-time correction, not a user edit); `setDirtyCanvas`
once per node; every heal console-logged. Counts from all nodes feed a
`setTimeout(0)` coalescer → ONE toast per load ("EPSNodes: healed N model
path(s) for this machine"). A `nodeCreated`-chained `onConfigure` wrap
covers paste (on a whole load it merely fires first; same tally, same
single toast). Gated by the boolean setting `EPSNodes.HealModelPaths`
(Settings → EPSNodes → Workflows → "Heal model paths across operating
systems on load", default ON, read through `app.extensionManager.setting
.get` on every call; an unreachable store ⇒ ON). Never throws out of a
hook; no window listeners. Function-valued `options.values` are evaluated
`values(widget, node)` (ComboWidget's own call). The Checkpoint Switcher's
`selection` (a STRING, not a combo) reconciles through the same matcher
(§6.12). It never invents files: the model must exist on the other
machine under the same relative name. Pins: `tests/test_path_heal_js.py`.

## §7.7 The while-running round (v0.82.0, 2026-08-26)

Owner: "Saving and pushing a state … can take 10-20 seconds when a complex
workflow is running … check for opportunities across all plugins." Premise
(measured): the server process is GIL-busy mid-run and the owner's library
sits on a slow gvfs NAS, so ANY awaited round trip can take seconds — the
cure is (a) never gate a paint on the network, (b) never do filesystem/CPU
work on the aiohttp event loop, (c) never re-fetch what the panel already
holds. One audited round, seven fix passes, per-surface details live in
dated 2026-08-26 comments at each site:

- **Controller (§6.2):** Save/Update/Push now paint-first like v0.81.0's
  Delete — optimistic row with a provisional slug (`_saveInFlightSlugs`
  guards `_applySetsResponse` against poller clobber), the read-back toast's
  round trip folded into the POST response, Push's widget broadcast stays
  synchronous (a queued run reads it) while the loader-slot sync follows the
  toast.
- **Notebook (§6.1):** entry clicks serve from `entryTextByName` (zero
  requests — the include_text payload already had the text); include_text
  now also carries `category_descriptions`; inline rename builds its POST
  from cache (one request, not GET+POST); drags splice + repaint before the
  POST; multi-move/delete send ONE batched request (`names: [...]` on §5's
  /move and /delete — single-name responses byte-identical, batch =
  all-or-nothing by construction); writes pass `{timeoutMs: 30000}` through
  api.js's new OPT-IN timeout (default path byte-identical) and a timeout
  reloads to show what landed instead of wedging `state.busy`.
- **Sets store (§4):** save/delete SPLICE the listing cache (identical
  `_listing_sort_key` proves order parity vs a fresh scan) and warm the
  per-file caches from the dict just written — an in-process save costs
  zero re-parses; `load_set` gained the `(mtime_ns,size)` cache; pin-drift
  checks share one 5 s-TTL fetch per slug; the Builder's poll is
  single-flight, cross-node-shared, hidden-tab-aware, and defers right-pane
  re-render during a block drag.
- **Picker (§6.13):** Add/star patch the DOM in place (no full rebuild, no
  thumbnail re-requests); warm-cache double render content-gated
  (`feedContentEqual`); folder rows capped at 200 with show-more (the
  search cap's twin); 📋 has an in-flight guard; /picker, /preview and
  /info moved their resolve/stat chains off-loop (re-check preserved).
- **eps_image routes:** every image-grid route off-loop; `with_frame_mtimes`
  cached by buffer generation; /eps_ckpt/checkpoints off-loop with a shared
  frontend fetch promise (the `listFlagsPromise` shape); /eps/list_flags
  memoized for the process lifetime; frame-saver path resolution off-loop in
  probe AND stream (gate-first order kept) with a probe LRU keyed
  `(path, mtime_ns, size)`; resolution preset Save/Delete carry an in-flight
  guard so a double-click can't manufacture a 409.
- **Sibling repos:** comfyui-photoshop-bridge shipped the same round as its
  v0.5.74 (save/open/browse off-loop + cprb's 5 s fs-browse timeout);
  comfyui-premiere-bridge needed nothing (hardened 2026-08-08).

## §7.8 Import-time failure containment (v0.87.1)

Owner report 2026-08-28: "the nodes aren't loading into ComfyUI on the
linux machine — all of the nodes show up as errors as if the plugin
doesn't exist." `__init__.py` builds the `LibraryContext` and registers the
core library routes at MODULE SCOPE, and those two lines were the last
UNGUARDED ones in the file — every other registration has been wrapped
since the 2026-07-26 import-hazard audit. Any exception there (an unready
`PromptServer`, an unreachable library mount, a permissions error) aborted
the module import, so ComfyUI registered ZERO nodes and every node in
every saved workflow rendered red — a total failure indistinguishable from
"the pack isn't installed".

Both are now guarded, LOUDLY (the audit's other half — a masked failure
that looks like a working pack is worse than a noisy one): the log names
what broke AND what still works. `routes.register` additionally raises a
NAMED `RuntimeError` when `PromptServer.instance`/`.routes` is missing
instead of a bare `AttributeError` on `None`, because ComfyUI only
guarantees the server exists before custom-node import on its normal
launch path — a headless/embedded/API-only start, or a future startup
reorder, can invert it. Verified: with `PromptServer.instance = None`, all
17 backend nodes still register and only the panels degrade.

**CONFIRMED cause (v0.87.2, owner traceback 2026-08-28).** The startup
banner called `_context.library_dir()` — and that method CREATES the
folder (`_ensure_dir` → `mkdir(parents=True)`). With the library on a gvfs
SMB mount that is not mounted when ComfyUI starts, the mkdir raised
`FileNotFoundError` at module scope and hid all 18 nodes. **A log line was
taking the pack down.** It now uses `configured_library_dir()`, the pure
twin ("no mkdir, no stat, never raises") — a banner only ever needed to
NAME the folder. RULE: nothing at import time may create anything on a
network mount; the stores create it on first real use, where a failure has
somewhere sane to surface (and still raises loudly there — unchanged).
`_warn_on_duplicate_installs()` is guarded for the same reason: a
diagnostic must never be what breaks startup. NOTE: no startup script has
ever gated ComfyUI on the NAS being mounted — the pack is mount-AWARE (the
§5 Browse… picker lists only mounted shares; routes degrade with named
errors) but must never mount-DEPEND at import.

**The failure ladder is now**: context fails → nodes load, library-backed
nodes refuse at queue time with a named error; routes fail → nodes load
and run, panels are inert; a feature module fails → only that feature is
missing. Nothing can take the whole pack down but a syntax error.

## §7.9 Rebuild-survives-teardown state (2026-08-31/09-01 sweep)

Owner report 2026-08-28, first fixed in the Notebook (§6.1, v0.87.3): "tabbing
to another workflow and tabbing back erases any changes you've made. That
shouldn't happen. You should have to take an action like selecting another
prompt, or refreshing etc in order to reset back to the saved prompt. Just
switching between workflows shouldn't ever reset anything in our nodes." He
then asked whether other panels had the same problem, which is what this round
answered: every DOM-widget node in the pack, audited for the same bug class.
This section states the LAW the sweep found broken six different ways — the
per-node fixes live at §6.1/§6.3/§6.6/§6.7/§6.10/§6.11/§6.13/§6.16 — so the
next panel written against this pack starts from the rule instead of
rediscovering it panel by panel.

**The mechanism.** A tab switch — and, identically, undo/redo and a plain
workflow reload — TEARS DOWN every node's DOM widget and REBUILDS it from
scratch: `attach()`/`createState()` runs again, constructing a brand-new
`state` object seeded with fresh defaults. Anything that lives ONLY in that JS
closure or in the torn-down DOM — an unconfirmed textarea edit, an open
inline-rename `<input>`, a drilled-down folder path, whatever `document.
activeElement` was about to receive a keystroke — is not merely hidden by the
rebuild, it is DESTROYED: gone the instant the old `state` is garbage, with no
teardown hook that fires early enough to save it as a real commit (`onRemoved`
runs, but the DOM is already gone by then — see the `document.activeElement`
rule below for what that leaves as the only fix).

**The law: anything the user did that they'd expect to survive a tab switch
must live somewhere the rebuild does not touch.**
- If the BACKEND needs the value (`execute()` reads it, or a route does), it
  lives in a WIDGET.
- If it is pure VIEW state (an open pane, a drilled-down path, a mid-rename
  buffer, a manually-set height) it lives in a node PROPERTY — never a widget
  appended after the frozen tail: a property carries no §8 positional
  `widgets_values` hazard, where a widget would (a shorter old save's array
  doesn't reach it; a widget's INDEX is its identity).
- A plain JS field on `state` (or a `node.__eps*` flag) is for state a rebuild
  is ALLOWED to reset — a cache, a per-instance settle flag, a debounce timer.
  Nothing the user would call "my edit" belongs there alone.

**Every repaint must be idempotent and must read FROM that store — never write
to it as a side effect of drawing.** Two consequences fell out of this round:
- **Both orders of the restore race must be handled.** The property/widget
  restore (`configure()`, synchronous, litegraph's own) and the data this
  state needs to be VALID against (an async fetch — the Notebook's
  categories, the controller's layout, the Picker's folder tree) are two
  INDEPENDENT races; either can land first. The pattern this round settled on
  everywhere it applied (notebook.js's `populateEditor`/
  `restoreDraftIntoEditor` pair, controller.js's/universal_controller.js's
  `onPropertyChanged` → `_pendingRenameDraft` → `_restorePendingRenameDraft()`
  called again from every `_renderStateList()`, picker.js's
  `tryApplyPendingPathSeed`): stash the restored value as PENDING the moment
  it's known, and apply it — idempotently, from whichever side notices
  second — only once both halves agree it's safe.
- **Never overwrite a field where `document.activeElement` is that field.** A
  repaint racing a live edit (a probe result, a playback tick, a poll, a
  cached-then-fresh paint) must skip the DOM write while the user is
  mid-keystroke in it, and instead let the user's own commit (blur/Enter/
  change) land it. `frame_saver.js`'s `setFrameInputElValue` guard and
  `picker.js`'s `wireNodeCleanup` teardown flush (`commitActiveStrengthEdit`
  run from `onRemoved`, since a tab switch never reaches this module's own
  `render()`) both apply this rule; both mirror notebook.js's original
  `restoreDraftIntoEditor` guard.

**State may be cleared ONLY by a real user action — never as a side effect of
rendering.** The dangerous violation of this rule is not "a repaint shows
stale text" — it's the variant this round actually found, more than once, and
it's worth stating on its own because it is not hypothetical:

**The second-half variant: a dirty-check, a prune, or a size-recompute that
treats a freshly-REBUILT DEFAULT as ground truth, and destroys real,
ALREADY-PERSISTED state as collateral — not view state, but the thing that
was already safely saved.** The damage doesn't require overwriting the user's
typing; it only requires comparing something fresh against something old and
trusting the comparison. Three shapes this took:
- **notebook.js, v0.87.3 (the report that started this whole sweep).**
  `refreshDirty()`'s `textarea === lastSavedText` check, run right after a
  rebuild repainted the editor from the FILE (not yet from the draft), read
  as "nothing to save" and CLEARED the draft that was sitting, untouched, in
  the persisted `drafts` widget. Fixed on both sides of the restore race (see
  above); this round extended the same `drafts` widget to category
  descriptions (`categoryDraftKey`, a NUL-prefixed keyspace kept disjoint
  from entry names) and, separately, exempted category drafts from
  `pruneDraftsToSelection` — an unrelated ENTRY selection change has no
  business sweeping away an untouched CATEGORY draft sitting in the same
  object.
- **image_grid.js (this round).** A draw landing in the window between a
  rebuild and the async buffer refresh that restores it reads
  `node.imageIndex` as `null` for two different reasons a draw-time poll
  can't tell apart — "genuinely unfocused" and "not restored yet" — and the
  unguarded clearing write clobbered the PERSISTED `focus` widget with `''`
  before `restoreFocusedView` ever got to read it back. `markBufferSettled`/
  `__epsGridBufferSettled` is the fix (§6.6): a CLEARING write to `focus` is
  held back until the buffer has settled at least once; a non-empty write
  (a real focus) is never held back. v0.105.0 closed the two holes that
  remained (§6.6 "Undo and tab switch still un-focused the grid"): core's
  own preview store outlives the node across undo/tab switch and its late
  `onLoaded` nulls `imageIndex` after our restore — now pre-empted by
  `adoptPreservedOutputs` — and the guard no longer mistakes core's
  `node.images` array for a settle. Separately, a focus write is now its own
  undo step (`captureUndoStep`), so undoing a later action never drags the
  focus down with it.
- **universal_controller.js, before this round.** `onRemoved()` used to FLUSH
  an open, unconfirmed group rename by calling `_commitCategoryRename()` — as
  if a tab switch were the user pressing Enter. This is the variant taken to
  its worst: not merely destroying an edit, but SILENTLY COMMITTING one the
  user never confirmed, off a network round trip fired while the node is
  mid-teardown. controller.js's sibling fix (`PROP_RENAME_DRAFT`, §6.3) —
  persist the draft, reopen it after the rebuild, and NEVER auto-commit it on
  an involuntary teardown — is what universal_controller.js was brought onto
  here, superseding its own `onRemoved` flush.

Also non-destructive to user DATA, but the same "fresh default read as
ground truth" root cause, and worth pinning alongside the above: cross_sweep.js's
readout grew a little TALLER on every tab-switch round-trip, forever, because
its delta-based resize math diffed the current message against a
freshly-reseeded `state.textHeight` instead of whatever height a restore had
just painted (`state.heightBaselined`, §6.10 — the first pass for a new
`state` floors instead of trusting a delta it cannot know); distributor.js's
unconditional `resyncSize()` snapped a manually-dragged-taller node back to
its computed height on every restore, because it used to run unconditionally
instead of only on a genuine output-count change (§6.11).

**Latency is a first-class test condition for this bug class too (§7.5
already states this for the Notebook's editor races; this round confirms it
generalizes to a different race entirely).** The image_grid.js focus-clobber
above does not reproduce on a fast local machine — the window between the
rebuild and the async buffer refresh landing is sub-millisecond on loopback
and wide open across a NAS/LAN round trip. Reproduced live only after
injecting ~600ms into the refresh path, A/B'd with and without the fix: the
saved focus survives with it, is wiped without it. When a tab-switch race
won't reproduce, add latency before concluding it doesn't exist.

**Audited and confirmed ALREADY correct** (no source change needed;
pinned with new tests so a future edit can't regress it silently):
switcher.js — every per-row piece of durable state (the `toggles` widget, the
`High/low pairs` property, a renamed input's `.label`) already restores
through litegraph's own `configure()`, and this round pinned that the
post-restore reconverge (`convergeImageInputs`, via `pruneToggles`/
`convergePairInputs`/`convergePairOutput`) always runs AFTER that restore
lands — never against a mid-rebuild snapshot, which is the shape that would
let it silently disagree with (and overwrite) the real thing configure() just
restored.

## §7.10 Nested subgraphs — every node that controls or reads another node reaches into them (v1.2.0, owner ask 2026-10-03)

Owner, verbatim: "Make sure all of the nodes that can control other nodes also
looks into nested nodes." "Nested" means nodes inside **subgraphs**, at any
depth. This is the cross-cutting rule; each node's own section carries a short
"Nested subgraphs" note with its specifics.

**The model** (read from the frontend source — `lib/litegraph/src/subgraph/*`,
`LGraph.ts`, `utils/executionUtil.ts` — not guessed). A `SubgraphNode` carries
`.subgraph`, an LGraph with its OWN node list, link table and id space; its
`inputs[i]` / `outputs[j]` are index-aligned with `subgraph.inputs[i]` /
`.outputs[j]`. Inside the subgraph the boundary is two pseudo-nodes that are NOT
in `_nodes` / `getNodeById`: a link whose `origin_id` is **-10** leaves the
subgraph's input node and one whose `target_id` is **-20** enters its output
node; the wire the user sees OUTSIDE is a separate link in the PARENT graph's
own table. litegraph's `getInputNode` therefore stops dead at a boundary. The
API prompt is built from a flattened resolution of those links and keys nodes by
EXECUTION PATH id (`"3:2"` = node 2 inside SubgraphNode 3, `"3:5:2"` two levels
down); an input with no resolvable source is simply absent. Graph events fire
only on the graph they happen in (a subgraph's `onNodeAdded` never reaches the
root). One subgraph DEFINITION can be instantiated by several SubgraphNodes:
they share `.subgraph`, so the inner node OBJECTS are shared and appear under
several path ids — walking DOWN through a specific SubgraphNode is unambiguous,
walking UP out of a shared definition fans out per instance (so every resolver
returns an array, never one guess). Node ids are strings on newer frontends and
numbers on older ones; every comparison goes through `String()`.

**The shared helpers (`web/lora_library/api.js`, the one place the traversal
lives — import, never re-walk by hand).** `walkLiveNodes` / `walkGraphs` /
`findByPathId` (v0.64.0) enumerate the workflow with path ids. v1.2.0 adds the
boundary-crossing layer: `isSubgraphNode`, `graphLink`, `joinPath` /
`parentPrefixOf`, `locateByPathId`, `locationsOfNode` (one location per
instance), `rootGraphOf` / `liveRootOf` (the app's live root a node sits under,
or null so a caller can fall back to the native single-graph read),
`comparePathIds`, `describePath` (`Subgraph name › Node title`),
`resolveInputSources` / `resolveLinkSources` (the real UPSTREAM node(s), the
replacement for `getInputNode`), `resolveSourcesAt` (one hop of a MULTI-hop
upstream walk: after the first hop it resolves from the exact place the
previous hop was found — re-resolving a shared definition's node object would
fan out to every instance's upstream and read as a false "mixed"),
`resolveOutputTargets` / `resolveLinkTargets` (the real DOWNSTREAM consumer(s),
with the hops walked and a `stopAtSubgraphInput` option), the constants
`SUBGRAPH_INPUT_ID` (-10) / `SUBGRAPH_OUTPUT_ID` (-20), and the graph-hook
installer `watchGraphHooks` / `watchAllGraphs`.

**Graph watches are stored and re-verified, never one-shot.** Core's
`useGraphNodeManager` cleanup and `installErrorClearingHooks` disposer RESTORE
`graph.onNodeAdded` / `onNodeRemoved` to the values they captured at their own
install whenever the active graph changes (every subgraph enter/exit) and on a
Nodes 2.0 toggle, dropping any wrapper installed after them; a once-per-graph
boolean flag then refuses to re-wrap and the watcher goes deaf. The v0.68.1
Run Multiplier fix (store the wrapper per hook, re-verify on every pass, adopt a
surviving wrapper of ours) is now `api.watchGraphHooks`; every watcher — the
Lora Loader State Controller, the LoRA Picker's Send row, Apply LoRA Set's
`mirrors loader` heal, the Run Multiplier readout — uses it over EVERY graph
(`watchAllGraphs`), re-verified from its own refresh pass. Several features
watch the same hook, so each wrapper inherits the owner-key set of the wrapper
beneath it and a sibling's wrapper that still contains ours is adopted rather
than wrapped again (otherwise N features re-verifying each other would stack a
layer per pass, unbounded). `tests/test_nested_reach_guard.py` fails if any
module installs a graph hook by hand or enumerates a single graph's `_nodes`.

**Which nodes reach into subgraphs, and how ids are shown.**

| Node | Reaches | Shown as |
| --- | --- | --- |
| Lora Loader State Controller (§6.3) | loaders, pickers, Apply nodes at any depth: target combo, `All loaders` (one entry per node), capture/apply/Push, composite slot order | `<title> #3:2` |
| EPS Universal State Controller (§6.16) | every state-bearing node at any depth: capture, id→title→class match, exclusions | `#3:2` (tooltip `Subgraph › Node`) |
| EPS LoRA Picker (§6.13) | the `Link to` loader list, live sync, Push | `<title> #3:2` |
| EPS Apply LoRA Set (§6.2) | `mirrors loader` list and its removal heal | `<title> #3:2` |
| EPS Prompt Builder (§6.15) | Notebooks anywhere in the workflow | `Subgraph › Title — file.md` |
| EPS Save Image (§6.14) | Notebook / Apply Set / multiplier pins and solo, backend + drop fallback | execution ids `"3:5:2"` |
| EPS Run Multiplier (§6.10) | the run-count estimator walks sources through boundaries; watch on every graph | readout note for shared definitions |
| EPS Number Controller (§6.17) / EPS Bypass (§6.18) | unplug/replug of wires into a SubgraphNode input and out through a subgraph's output node (`{node: -20, input: <output name>}`); Bypass guard classifies the real inner/outer consumers | `Subgraph › Node (input)` in refusals |
| EPS Resolution (§6.5) / EPS Frame Saver (§6.7) | the upstream walk (size / wired video) crosses boundaries | `Subgraph › Node` as a video source title |
| EPS Image Grid (§6.6) | identity-collision detection, post-run refresh (`progress_state` path ids), core output-store key, Collect-only wire dimming across the boundary | path ids in logs |

Not applicable (reasoned in the audit): the four switchers' toggle-column
alignment (`switcher.js` `graphColumnBounds`) is per canvas by design — a
subgraph and its parent are never on screen together; the Distributor, the
Checkpoint Switcher and the Notebook read and write only their own widgets and
their own links (the Distributor's type adoption falls back to the link's
recorded type at a boundary); every backend prompt scan
(`_consumed_output_slots`, `_input_origin`, the Distributor's wired-slot scan,
the switchers' all-off sibling scan) compares the flattened execution id as a
string and is nested-aware by construction (pinned in
`tests/test_nested_subgraphs.py`).

**Known limits, stated rather than discovered.** A definition shared by several
SubgraphNodes is ONE set of widgets: pins, states and links address it under
every instance path (harmless duplicates, deliberately not collapsed — a state
saved elsewhere may name either path). A SubgraphNode's PROMOTED widget keeps
its value in the frontend's widget store, not on the inner node, so a state or
the estimator reads the inner node's own widget. Muted/bypassed nodes are not
modelled by the walks (as before). A subgraph input wired straight to its own
output is resolved by the helpers as the wire it is, but the frontend's own
prompt flattening cannot resolve it (`ExecutableNodeDTO._resolveSubgraphOutput`).

## §8 Versioning & stability

- Backend version: `lora_library/version.py` (source of truth); frontend:
  `web/lora_library/version.js`; package: `pyproject.toml`. Kept in
  lockstep by `scripts/bump_version.py`; **every push bumps at least the
  patch version and is tagged `vX.Y.Z`** (docs-only changes do not bump —
  version = code-sync signal).
- FROZEN once shipped: node class ids, route paths, the §3 grammar's
  meaning of existing files, and §4 `format: 1` field semantics. New
  capabilities add fields/routes; they do not repurpose old ones.

## §9 `EPSNodeAudit` (display: "EPS Node Audit") — what the other packs can reach

A third family (`eps_audit/`) alongside `lora_library/` and `eps_image/`,
and the only one that looks OUTWARD at the rest of the install.

**Why it exists.** Four third-party packs were audited by hand between
2026-08-15 and 08-28, and they did not contain four unrelated bugs — they
contained the SAME two mistakes repeated: a path resolver that falls back to
joining a caller-supplied string onto a base directory (an absolute string
then replaces that directory outright, and `..` escapes it), and an
unauthenticated route that forwards a caller-supplied URL — one of them
carrying an API key from the environment to whatever host the caller named.
One pack had inherited the first by being a fork of another. Idioms recur
because packs are forked, copy-pasted and written from the same examples, so
scanning for the idiom finds the next occurrence before anyone reads that
pack. Per-pack patches scale with the number of packs installed and must be
re-applied after every update; a control at the shared chokepoint does not.

**Observe only, and deliberately so.** Nothing in this family blocks,
patches, or rewrites another pack's behaviour. An inventory you can trust is
the prerequisite for any policy, and a guardrail that silently changed
another pack's behaviour would be harder to reason about than the packs
themselves. Note also what this is NOT: it runs in the same process at the
same privilege as the code it reports on, so it is a guardrail against
sloppy code, never a boundary against code written to defeat it. Real
isolation is an OS-level concern (separate user, container, namespace).

### Three lenses

- **Routes** — reads the live aiohttp table (`PromptServer.instance.app
  .router`) and attributes each handler to the pack that owns its source
  file. It READS the finished table rather than wrapping registration,
  because packs register at import time in directory order: a wrapper this
  pack installed would only ever see packs sorting after it.
- **Egress** — wraps `aiohttp.ClientSession._request`,
  `urllib.request.urlopen` and `requests.Session.request` to tally
  `(pack, scheme, host, method, count)`. Never payloads, never URL paths:
  the question is who a pack talks to, and the host answers it without the
  inventory becoming its own privacy problem. Load order does not matter
  here — the wrap is on the client library, not the caller — but it can only
  see calls made after it attached, so hooks install at pack load, never
  from a node run (an audit must not change the process it reports on). The
  pack named on a row is the innermost custom-node file on the call stack,
  found AFTER stepping over the wrappers' own frames (see "Egress attribution"
  below); a call with no pack frame anywhere on its stack is labelled
  `(not a custom node)`.
- **Source scan** — regex over installed `.py` for the recurring idioms
  (`scanner.RULES`). Test trees and hidden directories are skipped: ComfyUI
  does not import them, so they are not attack surface.

### Egress attribution: the wrapper is not the caller (2026-11-03)

**What was wrong.** The egress wrappers (`aiohttp`, `urllib`, `requests`)
sit inside this pack, and the attribution walk began its climb AT the wrapper
(`note(..., skip=1)` was off by one). The first frame it examined was
therefore always EPSNodes' own `observers.py`, which belongs to
`comfyui-epsnodes`, so every destination in the report was filed under
EPSNodes whichever pack actually made the request. Reproduced by compiling a
caller under `custom_nodes/other-pack/client.py`, invoking the real `urllib`
wrapper with the network stubbed, and reading the log: it said
`comfyui-epsnodes` contacted `example.com`.

**This was a correctness defect in the bookkeeping, not evidence that
anything was calling out maliciously.** The wrappers recorded the real
host, method and count of real calls; only the PACK COLUMN was wrong. Two
consequences are worth stating plainly: EPSNodes appeared to contact hosts it
never does, and every other pack appeared to make no outbound calls at all
-- the opposite of what an egress lens is for. A report saved from before the
fix has a trustworthy destination list and an untrustworthy pack column. The
counters live in memory and restart with the server, so re-running the audit
after updating gives a clean tally.

**Why it was not caught.** The single test of the real wrapper made its call
from inside EPSNodes (the test file is in this repo), where the wrong answer
and the right one are the same name.

**The fix skips the instrumentation EXPLICITLY, by file.**
`attribution.pack_of_frame(roots, skip_files=...)` first steps over every
leading frame whose code file is `attribution.py` itself or one of
`skip_files` (the egress hooks pass `observers.py`), then attributes the
first frame that remains. Deliberately not a frame COUNT, which is what broke;
and deliberately not "skip every EPSNodes frame", because a genuine request
made by this pack's own code (an `eps_image` route calling `urllib`) must
still be reported as EPSNodes. The stepped-over frames do not spend the
25-frame climb budget, the walk is still `sys._getframe` with no caching
layer, and the cost per outgoing call is unchanged to within a few frame
reads.

**What the label does and does not mean.** The walk takes the INNERMOST pack
frame anywhere within the climb, so core or library code that a pack called
into is the pack's doing, and is reported as that pack. `(not a custom node)`
therefore means "no pack frame was on the stack", which for a call that
ComfyUI core makes on its own is correct, and is also what a call looks like
when a library hands it to another thread. It is an inventory of who to ask
about a destination, not proof of which line of which file sent it.

**Pinned by** `TestEgressAttribution` and `TestPackOfFrameSkipFiles` in
`tests/test_eps_audit.py`. They run the REAL wrappers (only the network
entry point underneath is stubbed) from code compiled under the filename of
another pack, of ComfyUI core (`comfy/…`, `nodes.py`) and of EPSNodes
itself, and assert all three answers for all three clients. Against the old
`skip=1` code every other-pack and core case fails (it names the EPSNodes
folder), so the suite can no longer pass by coincidence.

### Two readers, one report (v0.90.0)

Most people who install a node pack are not programmers, and the original
report -- rule ids, file paths, line numbers -- was close to unreadable to
them (owner, 2026-09-02: "right now most people will not be able to parse
this info ... Green/yellow/red"). `verbose` (default OFF) now chooses
between two renderers over the SAME `build_report()` dict: OFF is
`report.render_summary()`, a plain-language read with a colour per pack and
one short paragraph per distinct idiom, translated out of jargon; ON is the
original `render_text()`, byte-for-byte unchanged (pinned by a test).
`report.RULE_COPY` is the translation table, keyed by rule id so it cannot
silently drift from `scanner.RULES`; an id the table does not recognise
falls through to a generic, honest phrase rather than printing the raw id.

**The colour is CURATED, not the raw severity** (`report.ATTENTION_OVERRIDE`).
Passing severity straight through produced ZERO green across the owner's
five installed packs -- three red, two yellow, including all three of this
project's own -- because the findings that dominate a normal install are
near-universal capabilities: starting another program (which is literally
what the Photoshop and Premiere bridges are FOR) and accepting a filename
over a route (any pack with HTTP routes). A scale that is never green
carries no information, and painting a real community pack red on first
run is precisely the false alarm the honesty rules exist to prevent. Red is
therefore reserved for the few shapes that are both uncommon and would
matter if real; the universal ones are still LISTED per pack, under "Also,
ordinary for a pack like this", where they inform without moving the
colour. A red verdict additionally prints a calibration note saying red
means "look at this one first", not "something is wrong" -- because on a
normal install red matches often turn out to be ordinary code that merely
resembles the pattern. Green means the scan flagged nothing, never that a
pack was checked and cleared.

### Findings are leads, not verdicts

The rules are heuristics with no dataflow behind them, tuned to over-report
rather than miss — correct code that validates its inputs still matches
(`EPS Frame Saver` in this pack does, and is fine). Every report carries
that caveat in its own footer rather than in documentation nobody re-reads.
Tuning that survived the first live run against the owner's real install:
`model.eval()` is not dynamic execution, joining names from `os.listdir`
back onto their own directory is not a traversal, and `startswith(os.pardir)`
is a string check rather than a containment check.

**The listing exemption is scoped to its loop (v0.95.1).** The listing is
routinely on the line ABOVE the join (`for name in os.listdir(root):` then
`os.path.join(root, name)`), which a one-line `exclude` cannot see, so
`path.unclamped_join` carries `skip_listing_vars` and `_ListingScopes`
tracks it. A first draft collected loop variables FILE-WIDE. Because `name`
is reused everywhere, any later join on the same identifier went silent,
including a request handler's parameter in a different function, which is
the exact shape this rule exists to find. It never shipped. The rules now:

- the skip holds only on the loop's indented body (a dedent ends it);
- any rebinding cancels it for the rest of the body. That covers
  assignment (plain, tuple, annotated or augmented), walrus, `as`, and a
  nested `for` over the same name;
- a nested `def` or `class` hides the loop variable entirely, and a line
  with a `lambda` gets no skip;
- a rebinding is applied AFTER its own line is judged, because Python
  evaluates the right-hand side first. `f = os.path.join(folder, f)` is the
  common safe idiom, and it stays quiet;
- two joins on one line are judged separately.

Where the shape is in doubt (a dedented continuation line, a keyword
argument that reads like an assignment), the skip is dropped. A spare
finding is the safe way for a scanner to be wrong. Validated against 25k
real files (10M lines): the scoped version silences 50 of the 77 joins the
file-wide draft did, never one the draft flagged, and every other rule's
findings are unchanged. Of the 27 it reports again, 14 were this scanner's
own test fixtures. 9 were joins over a DIFFERENT loop that merely reused a
listed name, which is the bug. The remaining 4 are one deliberate gap: a
comprehension written across lines, whose `for … in os.listdir(…)` clause
sits on its own line, opens no indented body. So a join on the next clause
line is still reported, as it was before the skip existed. Closing that
needs bracket counting across lines, and a string holding a bracket throws
the count off. A test pins the gap so it is not "fixed" by going file-wide
again.

### Surfaces

| Surface | Shape |
| --- | --- |
| Node `EPSNodeAudit` | widgets `scope` (everything / routes only / egress only / source scan only) + `include_this_pack` (default TRUE — a self-audit that skipped itself would be worth less); one STRING output `report`; `OUTPUT_NODE` so the text shows on the node. `IS_CHANGED` is content-derived (route count + outbound-call counter), never a timestamp. |
| `GET /eps/audit?scope=&include_this_pack=` | The same report as JSON. **Local-only** via `request_is_loopback` — unlike this pack's other read routes, this one hands out an inventory of the server's own attack surface, which is exactly what an attacker on the LAN would want. Scan runs off the event loop. |

The pack logs which egress hooks attached at startup and **warns loudly for
any that did not**: an interposition that quietly stops matching its target
is worse than none, because you keep believing you are covered. The report
repeats that as a `NOT WATCHING:` line.
