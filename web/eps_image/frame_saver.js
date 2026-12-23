/**
 * @file EPS Frame Saver frontend (FORMAT.md §6.7). Exports the `init()`/
 * `attach(node)`/`loadedGraphNode(node)` hooks `web/eps_image.js` calls; each
 * no-ops for every node type other than `EPSFrameSaver`.
 *
 * Clean-room implementation — this pack is MIT, so nothing here is derived
 * from GPL video-picker prior art (VHS/LNL); the player is built fresh from
 * this pack's OWN proven patterns:
 *
 * - **The Browse dialog** (`openPicker`/`loadPickerDir`/`renderPickerDialog`/
 *   `buildPickerFooter` below) is a trimmed port of `comfyui-premiere-bridge`'s
 *   `web/cprb/nodes.js` `openPicker()` family (itself ported from this pack's
 *   own `web/lora_library/notebook.js` `openBrowsePicker()`), reduced to the
 *   FILE-mode-only shape (no directory-choose mode — this node never picks a
 *   folder): a singleton overlay on `document.body` (never nested in the
 *   node's own DOM, so it isn't clipped by a small node), Escape/backdrop-
 *   click to close, a "type or paste a path" row for UNC/other-drive targets
 *   independent of the server's own drive enumeration, and the `ROOTS`
 *   sentinel's drive-list navigation. Reuses the pack's EXISTING
 *   `GET /lora_library/fs/list` (FORMAT.md §5/STANDARD-fs-browse.md) with
 *   `ext` narrowed to :data:`VIDEO_EXT_PARAM` — no new fs/list route.
 * - **Host-only gating** mirrors both files' identical `GET /lora_library/
 *   config` `is_local` cache/gate (`fetchConfig`/`getConfig`/`refreshGating`
 *   below) — Browse hides and a calm note appears on a remote browser,
 *   exactly like the Notebook/premiere file panels.
 * - **DOM-widget sizing** follows the two proven shapes documented in
 *   `web/lora_library/notebook.js`'s `attachDomWidget()` and
 *   `comfyui-premiere-bridge/web/cprb/nodes.js`'s `attachBarWidget()`:
 *     - **Fill** (the video area, `attachFillWidget` below): `getMinHeight`
 *       only, no `getMaxHeight` — litegraph's widget-arrange pass then gives
 *       this widget whatever height is left after the fixed-height bars
 *       above/below it.
 *     - **Fixed** (the path bar + control strip, `attachFixedWidget` below):
 *       ALL FOUR knobs — `getMinHeight`+`getMaxHeight` (the classic canvas
 *       renderer) AND `computeSize`+`computedHeight` (what cprb's
 *       `attachBarWidget()` found the Vue-node renderer treats as
 *       authoritative instead — "verified live 2026-07-19: the bar
 *       collapsed to ~7px and its buttons clipped past the node's bottom
 *       edge" when only the first two were set) AND the element's own CSS
 *       `height`/`min-height`. Three separate `addDOMWidget` calls (path bar
 *       / video / strip), not one mega-widget with internal flex children —
 *       litegraph arranges DOM widgets top-to-bottom exactly like ordinary
 *       widgets, handing each fixed one its declared height and the one
 *       flexible one everything left over, so three simple single-purpose
 *       widgets compose correctly without needing to fight the layout pass.
 * - **Post-`configure()` resync** follows `eps_image/image_grid.js`'s
 *   `attach()`: `nodeCreated` (this file's `attach()`) fires BEFORE
 *   `LGraphNode.configure()` restores a loaded workflow's real widget
 *   values (`eps_image/resolution.js`'s header: confirmed live and in
 *   `LGraphNode.ts`), so reading `video_path`/`frame` synchronously here
 *   would only ever see their just-constructed defaults. `attach()` below
 *   defers its initial resync one tick (`setTimeout(fn, 0)`, the same
 *   trick `image_grid.js`'s `attach()` uses for its own per-node restore
 *   race) so the current synchronous `configure()` call — if this IS a
 *   workflow load — finishes first. `loadedGraphNode()` (fired once per
 *   node after the WHOLE graph's `configure()` pass completes — the
 *   cross-workflow-load path) and a wrapped `node.onConfigure` (undo/redo,
 *   which re-applies serialized state via `configure()` directly without
 *   re-firing `nodeCreated`) are both belt-and-suspenders re-syncs onto the
 *   same idempotent `fullResync()` — redundant by design, matching
 *   `image_grid.js`'s explicit "all three firing is redundant by design"
 *   stance for the identical class of restore-timing bug. Redundant calls
 *   are CHEAP since v0.68.1: `fullResync` compares the source tuple
 *   (`sourceKeyOf`) against what the `<video>` already shows and only
 *   reloads + re-probes on a change; configure()'s per-link
 *   `onConnectionsChange` replay is skipped outright (`state.restoring`).
 *
 * **Two widgets, hidden.** `video_path` (STRING) and `frame` (INT) are the
 * node's real, server-declared, serialized widgets — FORMAT.md §6.7 requires
 * both to round-trip and reach `execute()` untouched by our JS. Both are
 * hidden (`.hidden = true`, the pack-wide "hidden serialized bridge" trick
 * already used for the Notebook's `file`, `EPSSwitcher`'s `toggles`, and
 * `EPSImageGrid`'s `grid_uuid`) and replaced visually by this file's own
 * controls: the path bar's Browse button and the paste-a-path handler both
 * write `video_path`; the control strip's step buttons/number input/playback
 * all write `frame`. Unlike `notebook.js`'s `file` widget, neither needs its
 * OWN wrapped `.callback` for external-change detection — the only writers
 * of `video_path` are this file's Browse picker and paste handler (both
 * funnel through `chooseVideoPath`, which calls `onPathChanged` directly, no
 * callback indirection needed) and a workflow load/undo (`configure()` never
 * invokes widget callbacks at all — it assigns `.value` directly — so a
 * wrapped callback would not even see that case; the three resync hooks
 * above are what actually cover it).
 *
 * **Preview vs. output ("close-enough preview, EXACT frame on output",
 * FORMAT.md §6.7's locked framing).** The `<video>` element gives smooth,
 * native play/pause/loop/seek for scrubbing, but it is ONLY ever a preview:
 * every frame/counter/seek computation here uses `currentTime = frame / fps`
 * against the PROBED `fps`/`frame_count` (`GET /eps_frame_saver/probe`),
 * never the browser's own (possibly VFR-approximate) notion of time. The
 * actual pixels ComfyUI receives always come from `eps_image/
 * frame_saver_video.py`'s `extract_frame` at execution time, independent of
 * whatever the preview happened to show. Two direct consequences below:
 *   - **Exotic codecs degrade gracefully, never hard-fail.** If the browser
 *     can't decode the container/codec, the `<video>` element's `error`
 *     event fires; `state.videoPlayable` flips to `false`, the overlay
 *     switches to a plain message, and playback/seeking are disabled — but
 *     the frame number input, step buttons, and counter stay FULLY
 *     functional (they only need the PROBED fps/frame_count, decoded
 *     server-side by PyAV, completely independent of what Chrome/whatever
 *     browser can render), and Run still extracts the exact frame
 *     regardless. Probing itself failing too (a file PyAV also can't read)
 *     is the one case output would also fail — surfaced as a status line on
 *     the path bar, never a client-side block on Run.
 *   - **Step buttons derive `currentTime` FROM the frame integer
 *     (`frame / fps`), never the reverse.** FORMAT.md §6.7 describes the
 *     step as "`currentTime ± 1/fps`" conceptually (each step moves the
 *     play head by one frame's duration) — implemented here as "increment
 *     the canonical integer frame by 1, then seek to its exact time" rather
 *     than repeatedly nudging `currentTime` by a float `1/fps`, which is
 *     mathematically the same step size but avoids compounding float error
 *     across many successive steps (`setFrame()`/`seekVideoToFrame()`
 *     below).
 *
 * **Playback vs. programmatic seeking don't fight each other.** While the
 * video is actually PLAYING, its own `timeupdate` events are the source of
 * truth for the frame counter (`syncFrameFromPlayback()`) — that path
 * deliberately never re-assigns `video.currentTime` (it was just READ from
 * there), only writes the `frame` widget + updates the number input/counter.
 * A user-driven change (step button, typed number, `configure()`/undo
 * restore) goes through `setFrame()`/`refreshFrameUi({seek:true})` instead,
 * which DOES seek the video to match. Mixing the two (seeking during
 * `timeupdate`) would fight native playback with a constant few-millisecond
 * correction every tick, from the target time never landing exactly back on
 * `currentTime` after a `round()`.
 *
 * **Paste a path onto the node (owner ask 2026-07-21).** Copy a video
 * file's path in Finder ("Copy as Pathname") or Explorer ("Copy as path"),
 * select this node, Ctrl/Cmd+V: the clipboard TEXT becomes `video_path`
 * through the exact same `chooseVideoPath()` a Browse pick uses — one load
 * path, so a pasted file probes, previews, and drives the "Frame X / N"
 * counter identically to a browsed one. Mechanics (implementation under
 * the "Paste a path" section below):
 *   - **DOM `paste` event + `event.clipboardData.getData('text')`, never
 *     `navigator.clipboard.readText()`**: the async Clipboard API is
 *     [SecureContext]-gated — on the owner's Mac viewing the PC over plain
 *     `http://<pc-ip>` it does not even EXIST — while the paste event's
 *     `clipboardData` works there. Same boundary `image_grid.js` documents
 *     for its Copy (FORMAT.md §6.6's Mac fixes) and already solves the
 *     same way for its own paste IN ("0.28.1 / clipboard-API sensitivity"
 *     in its header).
 *   - **Selection-gated, per-instance, cleaned up** (`image_grid.js`'s
 *     `installPasteFiles` idiom, adapted — that node gets selection gating
 *     free from core's `usePaste.ts` FILE routing; TEXT needs our own
 *     listener): each attached node registers one capture-phase `document`
 *     listener that no-ops unless THIS node is the SINGLE selected node
 *     (`app.canvas.selected_nodes`, failing CLOSED) and neither
 *     `event.target` nor `document.activeElement` is a text-entry surface
 *     — so pasting into the Browse dialog's own path input, the frame
 *     number input, or any other field/dialog is never hijacked.
 *     `wireNodeCleanup`'s `onRemoved` wrap removes the listener; no leaked
 *     document listeners.
 *   - **Consume only what is path-shaped.** The text is normalized first
 *     (`cleanPastedVideoPath`: first non-empty line — Finder multi-select
 *     copies one path per line — one pair of wrapping quotes stripped
 *     (Explorer's "Copy as path" double-quotes; shells single-quote), and
 *     `file://` URLs percent-decoded to plain paths incl. the `/C:/`
 *     drive and UNC-host forms). Text that does not clean up to
 *     `looksAbsolutePath` is left entirely alone — NOT consumed — so
 *     core's own paste pipeline (workflow JSON, node paste, ...) still
 *     sees it untouched. A path-shaped paste IS consumed (preventDefault +
 *     stopImmediatePropagation; the capture-phase registration is what
 *     lets that preempt core's earlier-registered bubble-phase `usePaste`
 *     listener): an allowlisted-extension or extensionless path routes to
 *     `chooseVideoPath()` — the probe route stays the REAL validator, its
 *     errors landing on the path bar exactly as for Browse — while a
 *     clearly non-video extension is refused EARLY (toast + path-bar
 *     status naming the allowlist) WITHOUT clobbering the currently-loaded
 *     path with a rejection the server (lockstep list) guarantees anyway.
 *   - **Remote viewers change nothing here**: the pasted path writes the
 *     widget exactly like a workflow-loaded path would, and
 *     `refreshVideoSource`'s existing `isLocal === false` short-circuit
 *     skips probe/stream and shows the host-only overlay — Run still
 *     works, since the SERVER is what reads the path at execute() time.
 *     The asymmetry with Browse (hidden when remote) is deliberate: Browse
 *     needs the server to LIST folders for you, paste needs nothing from
 *     the server until probe time — and the owner's usual viewer (Mac →
 *     PC over LAN) is exactly the remote case pasting must keep working
 *     in.
 * The cleanup/verdict helpers are pure and exported;
 * `tests/test_frame_saver_paste_js.py` drives them under Node (the
 * `test_resolution_grid_js.py` fixture pattern) and locks the JS ext
 * allowlist to `routes_frame_saver.py`'s tuple.
 *
 * **Upload a video from the VIEWER's own disk (owner report 2026-09-10:
 * "[EPS Frame Saver] only lets you select a frame from a host machine, and
 * not from a machine that is connected to it (like one of my macs) ...
 * this makes the component mostly unusable for me").** Browse/paste both
 * still require the machine ComfyUI runs on (Browse lists ITS disk; paste
 * writes a path only that machine can open) -- the owner drives ComfyUI on
 * a Windows PC/Linux box from a Mac over the LAN, so neither ever worked
 * for him. The "Upload…" button (`buildPathBar` below) opens an ordinary
 * `<input type="file">` -- the BROWSER's own native picker, browsing the
 * VIEWER's disk, not the server's -- and uploads the chosen file through
 * ComfyUI's OWN `POST /upload/image` (no file-type restriction despite the
 * name; core's own Load Video uploads through this exact route) straight
 * into ComfyUI's input folder, landing where core's Load Video would (so
 * the file also shows up in ITS dropdown -- least surprise). Reimplemented
 * locally (`uploadVideoFile`/`startUpload` below) rather than imported --
 * this file's own header already explains why `eps_image/*.js` siblings
 * duplicate this kind of helper by hand instead of reaching into
 * `image_grid.js`'s module (`runAddBatch`/`uploadImageFile`/
 * `ensureFileInput` are that file's own version of the same idea; this
 * file's shapes are single-file and video-flavored, not multi-file/image).
 *   - **`video_path` now holds one of TWO shapes**, disambiguated the exact
 *     same way the backend does (`nodes_frame_saver.py`'s
 *     `_resolve_execution_path`: `Path(value).is_absolute()`): an ABSOLUTE
 *     PATH (Browse/paste, unchanged -- pre-existing workflows keep working
 *     byte-identically) or an ANNOTATED INPUT REF -- `annotatedInputRef()`
 *     below builds the exact string `folder_paths.get_annotated_filepath`
 *     resolves, e.g. `clip.mp4 [input]` or `shots/clip.mp4 [input]` (core's
 *     own upload response's `subfolder`+`name`+`type`, bracket-annotated).
 *     No new widget -- still `video_path`, so FORMAT.md §8's positional
 *     widget order and every saved workflow are untouched.
 *   - **The scrubber/preview/probe path generalizes, never duplicates.**
 *     `effectiveSource()` below is what `resolveWiredVideo()`'s wired
 *     `{kind:'input_ref', ref}` shape used to be checked for directly, in
 *     `refreshVideoSource`/`currentOverlayMessage` -- it now ALSO
 *     recognizes an unwired, input-ref-SHAPED `video_path`
 *     (`isInputRefVideoPath`, the client-side twin of the backend's own
 *     absolute-path check) and returns the identical `{kind:'input_ref',
 *     ref}` shape for it, so an uploaded file rides the SAME ungated
 *     `?input_ref=` stream/probe routes a wired Load Video already used --
 *     no parallel preview implementation, and it scrubs from a remote
 *     browser exactly like the wired case always has. A wired `video`
 *     input still wins unconditionally (`effectiveSource` checks
 *     `state.wired` first, unchanged).
 *   - **Upload button visible local AND remote; Browse stays host-only.**
 *     This is the actual fix for the report: Browse needs the SERVER to
 *     list ITS OWN disk (never the point of the ask), but Upload only ever
 *     needs the BROWSER's native file picker plus one POST -- nothing
 *     about it requires the viewer to be on the host machine, so
 *     `applyGating()` below never touches `state.uploadBtn`.
 *   - **Progress needs `XMLHttpRequest`, not `fetch`.** `fetch()` has no
 *     upload-progress event at all; a multi-minute 1080p clip over the
 *     owner's LAN is slow enough that a percentage (and a Cancel) matters
 *     -- `uploadVideoFile()` below is an XHR wrapped in a Promise for
 *     exactly that reason, with `xhr.upload`'s `progress` event driving a
 *     path-bar status update the same way `image_grid.js`'s `runAddBatch`
 *     turns ITS button into `Cancel (n/total)` mid-batch.
 *   - **The 100 MB default ceiling fails LOUDLY, never silently.**
 *     ComfyUI's own `--max-upload-size` (`comfy/cli_args.py`, default 100)
 *     sets aiohttp's `client_max_size`; an over-limit upload gets a clean
 *     HTTP 413 the client can detect (`uploadVideoFile`'s `xhr.status`
 *     check) -- `oversizeUploadMessage()` below names the flag and the
 *     default explicitly. The CLIENT can never know the server's ACTUAL
 *     configured limit (only that ITS default is 100), so a file already
 *     over 100 MB gets a pre-upload WARNING (`sizeWarningMessage()`)
 *     rather than a hard block -- the owner may have already raised the
 *     limit, and refusing to even try would be wrong in that case.
 *   - **Drag-and-drop reuses the identical upload path.**
 *     `installVideoDragAndDrop()` below is a thin wrapper around the SAME
 *     `startUpload()` the button uses -- a dropped file gets identical
 *     progress/cancel/size-warning/413 handling, not a second
 *     implementation. This node never had `onDragOver`/`onDragDrop`
 *     before, so there is no prior behavior to chain onto or break.
 * Pure helpers (`isInputRefVideoPath`, `annotatedInputRef`,
 * `displayPathText`, `sizeWarningMessage`, `oversizeUploadMessage`) are
 * exported; `tests/test_frame_saver_upload_js.py` drives them under Node,
 * the same fixture pattern `test_frame_saver_paste_js.py` established.
 *
 * **Five-button transport + press-and-hold auto-repeat (owner ask
 * 2026-07-26: "+5/-5 and a jump-to-start button; holding -5/-1/+1/+5 should
 * keep moving you through the timeline instead of having to click
 * repeatedly").** `buildControlStrip()`'s strip now reads, left to right:
 * jump-to-start (`⏮`, `setFrame(state, 0)`, plain click ONLY -- no hold
 * wiring, since it's idempotent and a repeat would mean nothing), `−5`/`−1`/
 * `+1`/`+5` (the exact same `stepFrame()` the old −1/+1 always used, just a
 * different delta), play/pause, the frame number box, and the counter.
 *   - **Pointer Events, not mouse events** (`pointerdown`/`pointerup`/
 *     `pointercancel`/`pointerleave` + `setPointerCapture`), so a hold that
 *     drifts off the button, or releases outside it entirely, still stops
 *     cleanly. This pack already has proven precedent for exactly this
 *     shape: `comfyui-photoshop-bridge/web/cpsb/gallery.js`'s
 *     `attachHoldToCompare` (press-and-hold a thumbnail to reveal its
 *     original) captures the pointer on `pointerdown` and releases/cleans up
 *     on the SAME `pointerup`/`pointercancel`/`pointerleave` trio, wrapped in
 *     try/catch for partial Pointer Events support -- `attachStepButton()`
 *     below follows that idiom directly (including skipping
 *     `preventDefault()`, which gallery.js's press-reveal also never needed
 *     -- unlike `lora_library/notebook.js`'s pane-splitter DRAG, which does
 *     call it to suppress text-selection/scroll during a drag, a step button
 *     has no such default action worth suppressing, and doing so risked
 *     swallowing the browser's own focus-shift-commits-the-frame-box
 *     behavior when a user clicks a step button right after typing a frame
 *     number).
 *   - **Click vs. hold, one function, no double-stepping.** `pointerdown`
 *     performs the first step immediately (this IS "a click" for a mouse/
 *     touch/pen press) and arms a `HOLD_INITIAL_DELAY_MS` timer; if still
 *     held when it fires, a `HOLD_REPEAT_INTERVAL_MS` interval takes over.
 *     Browsers still also dispatch an ordinary `click` once a real pointer
 *     press-release completes (unrelated to anything this file asks for --
 *     just how `click` always works) -- but that event's `event.detail` is
 *     always >= 1 for a pointer-originated click and exactly 0 ONLY for a
 *     click synthesized by KEYBOARD activation (Enter/Space on a focused
 *     button -- the standard cross-browser tell for this, needing no
 *     browser-sniffing). The `click` listener acts ONLY when `detail === 0`,
 *     so a real pointer click is handled exactly once (by `pointerdown`) and
 *     a keyboard activation is handled exactly once (by `click`) -- the two
 *     paths can never both fire for the same press. Holding Enter/Space
 *     auto-repeats NATIVELY (the browser re-fires `click`/`keydown` on its
 *     own key-repeat cadence) straight through this same `detail === 0`
 *     branch, so keyboard users get the identical "hold to keep moving"
 *     behavior for free, with no separate keydown handler to keep in sync
 *     (and so nothing here can "double-step or break" that native repeat --
 *     there simply is no keydown listener on these buttons to conflict).
 *   - **Same clamp every path, and no runaway interval.** `stepFrame()` is
 *     the ONE function every trigger calls -- a plain click, the
 *     pointerdown's own first step, and every repeat tick alike -- and it
 *     clamps through the exact same `clampFrame()`/`setFrame()` every other
 *     frame change (typed number, probe-time reclamp) already used: no
 *     parallel clamp logic to drift out of sync. It returns `false` WITHOUT
 *     calling `setFrame` at all (so no redundant seek/commit) the instant a
 *     step would not actually move the frame -- already at 0 for a negative
 *     delta, already at the last frame for a positive one. The repeat
 *     interval checks that return value and stops ITSELF the first time a
 *     tick is a no-op, rather than continuing to poll a boundary it can
 *     never cross every `HOLD_REPEAT_INTERVAL_MS` for as long as the button
 *     stays held -- "never leave a runaway interval."
 *   - **Every stop path actually stops it.** `pointerup`/`pointercancel`/
 *     `pointerleave` (gallery.js's own three), losing the window (`blur` --
 *     a hold gesture never fires pointerup at all if e.g. Cmd/Alt-Tab swaps
 *     the app away mid-hold), and the node's `onRemoved` (undo-deleting the
 *     node mid-hold) all reach the same per-button `stopRepeat()` -- matching
 *     this file's existing cleanup discipline (`wireNodeCleanup`'s
 *     `onRemoved` wrap already tears down the picker's keydown listener and
 *     the paste listener the identical way; the `blur` listener and every
 *     button's `stopRepeat()` join that same wrap here).
 * **`MIN_NODE_WIDTH` raised alongside it** (2026-07-26) -- three buttons
 * became six (five transport buttons + play/pause), which needs a taller
 * floor than the v0.30.3 Linux-overflow fix originally set; see the
 * constant's own docstring for the arithmetic.
 *
 * Vanilla ES modules, no build step, matching the rest of this pack.
 */

import { api } from '../../../scripts/api.js'
import { app } from '../../../scripts/app.js'
import {
  SUBGRAPH_INPUT_ID,
  describePath,
  graphLink,
  isSubgraphNode,
  liveRootOf,
  loggerFor,
  resolveSourcesAt,
  showToast
} from '../lora_library/api.js'
import { chainHook, el, findWidget, installMinWidth, nodeClassOf } from '../lora_library/panel_helpers.js'

/** FORMAT.md §6.7 — frozen once shipped. */
const CLASS_ID = 'EPSFrameSaver'

/** The node's real, server-declared widget names (FORMAT.md §6.7). */
const PATH_WIDGET_NAME = 'video_path'
const FRAME_WIDGET_NAME = 'frame'

const PATH_BAR_WIDGET_NAME = 'epsfs_path_bar'
const PATH_BAR_WIDGET_TYPE = 'eps_frame_saver_path_bar'
const VIDEO_WIDGET_NAME = 'epsfs_video'
const VIDEO_WIDGET_TYPE = 'eps_frame_saver_video'
const STRIP_WIDGET_NAME = 'epsfs_strip'
const STRIP_WIDGET_TYPE = 'eps_frame_saver_strip'

/** Fixed heights for the two non-flexible bars (see file header's DOM-widget
 * sizing section) -- kept small and constant, like cprb's own `BAR_HEIGHT`. */
const PATH_BAR_HEIGHT = 32
const STRIP_HEIGHT = 36

/** Press-and-hold auto-repeat timing for the four frame-step buttons (owner
 * ask 2026-07-26: "holding down the -5/-1/+1/+5 should keep moving you
 * through the timeline instead of having to click repeatedly"). ~400ms
 * initial delay before the first repeat -- long enough that an ordinary
 * click never feels like it "double-moved" -- then a steady ~90ms cadence
 * (within the owner's requested 80-120ms band) fast enough to read as
 * scrubbing rather than a slideshow. One shared cadence for all four
 * buttons (not tuned per delta) -- see `attachStepButton()` / file header. */
const HOLD_INITIAL_DELAY_MS = 400
const HOLD_REPEAT_INTERVAL_MS = 90

/** Floor for the flexible video area -- enough to see a usable preview even
 * on a freshly-dropped, not-yet-resized node; grows to fill a taller node. */
const VIDEO_MIN_HEIGHT = 220

/** STANDARD-fs-browse.md's `fs/list` sentinel for "the top level" (mirrors
 * `lora_library/routes.py`'s `ROOTS`). */
const FS_ROOTS = 'ROOTS'

/** FORMAT.md §6.7's video ext allowlist, mirrored from `eps_image/
 * routes_frame_saver.py`'s `VIDEO_EXTENSIONS` -- JS has no way to import a
 * Python module, so this list is kept in lockstep by hand; a file the picker
 * lets you choose is always one the probe/stream routes will also accept.
 * Exported: paste-a-path's early extension check reuses it, and
 * `tests/test_frame_saver_paste_js.py` asserts it still equals the backend
 * tuple -- the hand-lockstep, now machine-checked. */
export const VIDEO_EXT_LIST = ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.ogv']
const VIDEO_EXT_PARAM = VIDEO_EXT_LIST.join(',')

//: ComfyUI's own generic upload route (`server.py`'s `image_upload` -- no
//: file-type restriction despite the name; core's own Load Video uploads
//: through this exact route). Reused rather than inventing a second
//: upload endpoint (owner report 2026-09-10, file header's "Upload a
//: video" section).
const UPLOAD_ROUTE = '/upload/image'

//: ComfyUI's own `--max-upload-size` DEFAULT in MB (`comfy/cli_args.py`) --
//: named in both the pre-upload size warning and the 413 toast below. The
//: owner's actual server may have RAISED this; the client has no way to
//: read the real configured value, so both messages say "default", never
//: assert the live ceiling as fact.
const DEFAULT_MAX_UPLOAD_MB = 100

/**
 * How the owner raises the ceiling: ComfyUI Desktop's settings field on his
 * Windows PC, and the plain flag on his Linux box. Deliberately the
 * DEDICATED Desktop field, not Desktop's free-text "Server launch" box --
 * flags typed there have been split into single characters and stopped
 * Desktop from starting (Comfy-Org/ComfyUI issue #8690). A restart is
 * required either way: ComfyUI reads the limit once, when it builds its web
 * app (`server.py`, `web.Application(client_max_size=...)`).
 */
const RAISE_LIMIT_HINT =
  'Raise it in ComfyUI Desktop under Settings → Server-Config → Network → ' +
  'Maximum Upload Size, or start ComfyUI with --max-upload-size <MB>, then ' +
  'restart ComfyUI.'

let serverUploadLimitPromise = null

/**
 * The ComfyUI server's REAL upload ceiling in bytes, or `null` when it can't
 * be read. ComfyUI reports it: `GET /features` carries `max_upload_size`
 * (bytes) from `comfy_api/feature_flags.py`, where CLI flags are filtered so
 * they can never override a core key -- so it always equals the running
 * `--max-upload-size` (rig-verified 2026-09-10: 104857600 = 100 MB). The
 * upload round shipped a warning claiming this "can't be checked from here";
 * it can. Owner relevance: on ComfyUI Desktop he raises the limit in a
 * settings field rather than at a prompt, so seeing the CURRENT figure is
 * how he knows the change took.
 *
 * Cached as a promise so concurrent callers share one request. Never
 * rejects: an older ComfyUI without the route, a network error, or a
 * missing/odd key resolves `null` and callers fall back to the 100 MB
 * default -- and a failed read is NOT cached, so the next upload retries.
 * @returns {Promise<number | null>}
 */
export function fetchServerUploadLimitBytes() {
  if (!serverUploadLimitPromise) {
    serverUploadLimitPromise = (async () => {
      try {
        const response = await api.fetchApi('/features')
        if (!response?.ok) return null
        const features = await response.json()
        const bytes = Number(features?.max_upload_size)
        return Number.isFinite(bytes) && bytes > 0 ? bytes : null
      } catch {
        return null
      }
    })().then((bytes) => {
      if (bytes === null) serverUploadLimitPromise = null // retry next upload
      return bytes
    })
  }
  return serverUploadLimitPromise
}

const STYLE_TAG_ID = 'eps-frame-saver-styles'
const PICKER_OVERLAY_ID = 'epsfs-picker-overlay'

const PREFIX = '[eps_image:frame_saver]'
const { warn } = loggerFor(PREFIX)

/** FORMAT.md §6.7 display name -- toast summaries only (`resolution.js`'s
 * identical `NODE_TITLE` convention). */
const NODE_TITLE = 'EPS Frame Saver'

/** node -> per-instance state, for every EPSFrameSaver we've attached to.
 * A WeakMap (not just a WeakSet) because `loadedGraphNode()` needs to look
 * the state BACK up by node, not just check "have we seen this before". */
const nodeStates = new WeakMap()

/** Best-effort toast via the shared `showToast` (lora_library/api.js) --
 * never throws; a missing toast
 * surface on some older/newer frontend build just degrades to silence,
 * this pack's usual fail-soft posture. */
function toast(node, severity, detail) {
  showToast(severity, node.title || NODE_TITLE, detail, { warn })
}

// ---------------------------------------------------------------------------
// Tiny DOM builder + fetch helpers -- this pack is vanilla JS with no
// templating engine and no shared per-request wrapper across `eps_image/`
// (unlike `lora_library/api.js`, which `web/lora_library/notebook.js` and
// `comfyui-premiere-bridge/web/cprb/nodes.js` both import); every existing
// `eps_image/*.js` file (image_grid.js, switcher.js, resolution.js) instead
// calls `api.fetchApi`/`api.apiURL` directly or via its own tiny local
// helper, so this file follows suit for FETCHING rather than reaching into
// a sibling family's module. (The one thing it DOES import from
// `lora_library/api.js` is the v1.2.0 boundary-crossing GRAPH resolvers
// `resolveWiredVideo` uses -- owner ask 2026-10-03, FORMAT.md §7.10 nested
// reach: a graph walk is exactly the kind of helper this pack kept
// hand-copying and then missing the sibling of, so it is shared on purpose.)
// ---------------------------------------------------------------------------

/**
 * GET a JSON route. Resolves to parsed JSON; rejects with an Error whose
 * message is the server's `error` field when the response is non-2xx.
 * @param {string} path
 * @param {Record<string, string>} [params]
 */
async function getJson(path, params) {
  const query = params ? `?${new URLSearchParams(params)}` : ''
  const response = await api.fetchApi(`${path}${query}`)
  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON body (proxy error page etc.) -- fall through to status check.
  }
  if (!response.ok) {
    const message = data && data.error ? data.error : `HTTP ${response.status}`
    const error = new Error(message)
    error.status = response.status
    throw error
  }
  return data
}

/**
 * *text* if it already fits in *maxChars*, else `'…' + the last
 * (maxChars - 1) characters` -- truncated from the FRONT so the tail
 * (usually the filename, the part that actually identifies the file) stays
 * visible. Ported from `notebook.js`/`cprb/nodes.js`'s identical
 * `frontTruncate()`, with a fixed character budget rather than their
 * `ResizeObserver`-driven pixel measurement -- a reasonable simplification
 * for this file's small, fixed-width bar (unlike the Notebook's full-width,
 * highly variable file panel).
 * @param {string} text
 * @param {number} [maxChars]
 */
function frontTruncate(text, maxChars = 60) {
  const value = String(text ?? '')
  if (value.length <= maxChars) return value
  return `…${value.slice(-(maxChars - 1))}`
}

// ---------------------------------------------------------------------------
// Node / widget lookups
// ---------------------------------------------------------------------------

/** Writes *value* through *widget*'s real setter + callback, so a
 * programmatic change (Browse's onChoose) behaves exactly like the user
 * having typed/picked it themselves. Ported from `notebook.js`/`cprb/
 * nodes.js`'s identical `setFileWidgetValue`/`setWidgetValue`. */
function writeWidgetValue(widget, node, value) {
  widget.value = value
  try {
    widget.callback?.(value)
  } catch (error) {
    warn(`${widget.name} widget callback threw`, error)
  }
  node.graph?.setDirtyCanvas(true, true)
}

function hideWidget(node, widget) {
  // BOTH flags, deliberately (2026-07-29, owner's "uptick in issues using my
  // mac" report): litegraph's canvas renderer hides on `widget.hidden`, but
  // the Vue-nodes renderer ("New node design") decides visibility from
  // `widget.options.hidden` (useProcessedWidgets.ts: `options.hidden ?? false`,
  // verified in this rig's frontend source maps) and IGNORES `widget.hidden`
  // -- so with only the canvas flag, this internal widget leaked into the Vue
  // node as a raw editable text field. Canvas mode ignores `options.hidden`
  // right back, so setting both is safe everywhere.
  widget.hidden = true
  widget.options = { ...(widget.options || {}), hidden: true }
  node.graph?.setDirtyCanvas(true, true)
}

// ---------------------------------------------------------------------------
// Styles -- one injected <style> tag, guarded so re-registration (hot
// reload, multiple nodes) never duplicates it. ComfyUI theme variables with
// literal fallbacks, matching every other DOM widget in this pack.
// ---------------------------------------------------------------------------

let stylesInjected = false

const CSS_TEXT = `
.epsfs-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 4px 6px;
  background: var(--comfy-menu-bg, #262626);
  border: 1px solid var(--border-color, #444);
  border-radius: 4px;
  font-family: inherit;
  font-size: 11px;
  color: var(--input-text, #ccc);
  overflow: hidden;
}
.epsfs-btn {
  flex: 0 0 auto;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  color: var(--input-text, #ccc);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.epsfs-btn:hover:not(:disabled) { background: var(--content-hover-bg, #2a2a2a); }
.epsfs-btn:disabled { opacity: 0.5; cursor: default; }
.epsfs-btn-small { padding: 2px 8px; }
.epsfs-btn-icon { min-width: 30px; text-align: center; font-weight: 600; }
.epsfs-path-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 10.5px;
  color: var(--descrip-text, #999);
}
.epsfs-host-note {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-style: italic;
  color: var(--descrip-text, #999);
}
.epsfs-host-note:empty { display: none; }
.epsfs-path-status {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: right;
  color: var(--descrip-text, #999);
}
.epsfs-path-status:empty { display: none; }
.epsfs-path-status-error { color: var(--error-text, #ff4444); }
.epsfs-videowrap {
  position: relative;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
  background: #000;
  border: 1px solid var(--border-color, #444);
  border-radius: 4px;
}
.epsfs-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  cursor: pointer;
}
.epsfs-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 12px;
  background: rgba(0, 0, 0, 0.55);
  color: var(--input-text, #ccc);
  font-size: 12px;
  font-style: italic;
  pointer-events: none;
}
.epsfs-size {
  position: absolute;
  top: 6px;
  right: 6px;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(0, 0, 0, 0.6);
  color: #eee;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.epsfs-size:empty { display: none; }
.epsfs-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 4px 6px;
  background: var(--comfy-menu-bg, #262626);
  border: 1px solid var(--border-color, #444);
  border-radius: 4px;
  font-family: inherit;
  font-size: 11px;
  color: var(--input-text, #ccc);
  overflow: hidden;
}
.epsfs-frame-input {
  /* 2026-07-26 (owner, Linux): a fixed 56px width sized against
     macOS/Windows metrics clipped its own digits under Linux's wider
     default fonts. Floor + shrink-to-fit instead of a hard width. */
  flex: 0 1 auto;
  width: auto;
  min-width: 56px;
  max-width: 100%;
  box-sizing: border-box;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  color: var(--input-text, #ccc);
  border-radius: 4px;
  padding: 3px 5px;
  font-size: 11px;
}
.epsfs-frame-input:disabled { opacity: 0.5; }
.epsfs-counter {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: right;
  color: var(--descrip-text, #999);
}
.epsfs-picker-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
  z-index: 10000;
}
.epsfs-picker {
  display: flex;
  flex-direction: column;
  width: min(480px, 90vw);
  max-height: min(520px, 80vh);
  background: var(--comfy-menu-bg, #262626);
  border: 1px solid var(--border-color, #444);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  overflow: hidden;
  font-family: inherit;
  font-size: 11px;
  color: var(--input-text, #ccc);
}
.epsfs-picker-pathbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-color, #444);
}
.epsfs-picker-path-input {
  flex: 1 1 auto;
  min-width: 0;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  color: var(--input-text, #ccc);
  border-radius: 4px;
  padding: 4px 6px;
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 10.5px;
}
.epsfs-picker-path-input:focus { outline: 1px solid var(--input-focus-border, #5c9dff); }
.epsfs-picker-content {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.epsfs-picker-header {
  flex: 0 0 auto;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-color, #444);
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--descrip-text, #999);
}
.epsfs-picker-list {
  flex: 1 1 auto;
  min-height: 120px;
  overflow-y: auto;
  padding: 4px;
}
.epsfs-picker-row {
  padding: 5px 8px;
  border-radius: 3px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.epsfs-picker-row:hover { background: var(--content-hover-bg, #2a2a2a); }
.epsfs-picker-status,
.epsfs-picker-empty {
  padding: 10px;
  color: var(--descrip-text, #999);
  font-style: italic;
}
.epsfs-picker-error { color: var(--error-text, #ff4444); font-style: normal; }
.epsfs-picker-footer {
  flex: 0 0 auto;
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding: 6px 8px;
  border-top: 1px solid var(--border-color, #444);
}
`

function injectStyles() {
  if (stylesInjected) return
  stylesInjected = true
  if (document.getElementById(STYLE_TAG_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_TAG_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}

// ---------------------------------------------------------------------------
// Remote gating (FORMAT.md §6.7 "Host-only Browse") -- `GET /lora_library/
// config` cached at MODULE scope (every attached EPSFrameSaver node shares
// one fetch) with a short TTL; concurrent callers de-dupe onto one in-flight
// promise. Ported from `notebook.js`/`cprb/nodes.js`'s identical
// `fetchConfig`/`getConfig`/`refreshGating`. Reusing lora_library's OWN
// `/config` route (rather than inventing a second one) matches this file
// reusing `/lora_library/fs/list` for Browse -- both are the pack's existing
// "am I local" + "browse the server filesystem" primitives, and FORMAT.md
// §6.7 explicitly says to reuse the fs/list standard rather than building a
// parallel one.
// ---------------------------------------------------------------------------

const CONFIG_CACHE_TTL_MS = 60000

let cachedConfig = null
let cachedConfigAt = 0
let cachedConfigPromise = null

function fetchConfig() {
  if (cachedConfigPromise) return cachedConfigPromise
  cachedConfigPromise = getJson('/lora_library/config')
    .then((data) => {
      cachedConfig = data
      cachedConfigAt = Date.now()
      return data
    })
    .finally(() => {
      cachedConfigPromise = null
    })
  return cachedConfigPromise
}

function getConfig() {
  if (cachedConfig && Date.now() - cachedConfigAt < CONFIG_CACHE_TTL_MS) {
    return Promise.resolve(cachedConfig)
  }
  return fetchConfig()
}

/**
 * Refreshes `state.isLocal` from (cached) `/lora_library/config` and applies
 * it (hides Browse + shows the host-machine note on a remote viewer). Never
 * throws: a failed fetch leaves `state.isLocal` whatever it already was
 * (`null`/unknown reads as local everywhere this is checked with
 * `=== false`) -- fails OPEN rather than disabling the node over a network
 * hiccup, this pack's usual posture.
 */
async function refreshGating(state) {
  let config
  try {
    config = await getConfig()
  } catch (error) {
    warn('could not load /lora_library/config; treating this node as local', error)
    return
  }
  state.isLocal = config?.is_local !== false
  applyGating(state)
}

function applyGating(state) {
  const remote = state.isLocal === false
  if (state.browseBtn) state.browseBtn.style.display = remote ? 'none' : ''
  if (state.hostNoteEl) {
    state.hostNoteEl.textContent = remote ? 'Host machine only' : ''
    state.hostNoteEl.title = remote
      ? 'Video preview and probing only work on the machine running ComfyUI; Run still works.'
      : ''
  }
  // Re-decide the preview now that isLocal is known -- v0.68.1: only when
  // the verdict actually changes what is shown (a local viewer's normal
  // config resolve used to reload the already-loaded <video> a second time).
  if (sourceKeyOf(state, state.path) !== state.sourceKey) refreshVideoSource(state)
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function createState(node, pathWidget, frameWidget) {
  return {
    node,
    pathWidget,
    frameWidget,
    path: '',
    // §6.7 v0.60.0 wired `video` input, re-derived by every fullResync():
    // null (unwired) | {kind:'input_ref', ref, title} (upstream LoadVideo,
    // statically knowable -> full scrubbing via the routes' input_ref mode)
    // | {kind:'opaque', title} (any other wired source -- arrives at run
    // time; the frame field stays live, the preview honestly says so).
    wired: null,
    // The Load Video `file` widgets the last resolveWiredVideo() read.
    wiredFileWidgets: [],
    // GET /eps_frame_saver/probe's last successful result, or null.
    probe: null,
    // Bumped on every path change; a probe response is discarded if this no
    // longer matches the token it was issued under (stale, superseded by a
    // later path change) -- same guard shape as notebook.js's loadToken.
    probeToken: 0,
    // v0.68.1 (2026-08-21): the source tuple the <video> currently shows --
    // `sourceKeyOf()` of {wired kind, wired ref, path, remote?} -- recorded
    // by refreshVideoSource() and compared by fullResync()/applyGating(), so
    // the restore hooks and the onConnectionsChange wrap (which fires for
    // OUTPUT rewires too) reload the element + re-probe only when something
    // the preview actually depends on moved. null = never loaded.
    sourceKey: null,
    // v0.68.1: true while litegraph's configure() is replaying this node's
    // saved links (one onConnectionsChange per input AND output link);
    // the wrap skips fullResync for those and the onConfigure wrap (fired
    // last, inside configure) does the single post-restore resync.
    restoring: false,
    // §2/§7.1-style locality verdict; null = not yet known (treated as
    // local -- see refreshGating's docstring).
    isLocal: null,
    // null = loading/unknown, true = the <video> can decode this file,
    // false = it fired an `error` event (exotic codec) -- see file header's
    // "Exotic codecs degrade gracefully" section.
    videoPlayable: null,
    // DOM refs, filled in by buildUi().
    videoEl: null,
    overlayEl: null,
    browseBtn: null,
    pathTextEl: null,
    hostNoteEl: null,
    pathStatusEl: null,
    jumpStartBtn: null,
    stepBack5Btn: null,
    stepBackBtn: null,
    stepFwdBtn: null,
    stepFwd5Btn: null,
    playPauseBtn: null,
    frameInputEl: null,
    counterEl: null,
    sizeEl: null,
    // stopRepeat() for each of the four hold-repeat buttons (−5/−1/+1/+5),
    // and the window `blur` listener that force-stops all of them -- both
    // filled in by buildControlStrip(), both torn down by wireNodeCleanup's
    // onRemoved wrap (file header's "press-and-hold" section).
    stepRepeaters: [],
    windowBlurHandler: null,
    // The Browse picker's window-level Escape-key listener while open (the
    // picker lives on document.body, not inside this widget's own DOM).
    pickerKeydownHandler: null,
    pickerPathInputEl: null,
    // Bumped on every picker navigation; a fs/list response issued under an
    // older value is dropped -- same guard shape as probeToken above.
    // Without it a slow listing landing after a fast typed-path navigation
    // both re-renders the stale directory AND overwrites the path the user
    // just typed (renderPickerDialog rewrites pickerPathInputEl from
    // data.dir). 2026-08-08 audit.
    pickerNavToken: 0,
    // The per-instance document-level `paste` listener for this node's
    // whole lifetime (paste-a-path, file header) -- registered by
    // installPastePathHandler, removed by wireNodeCleanup's onRemoved wrap.
    pasteHandler: null,
    // Owner report 2026-09-10 ("Upload…"): DOM ref + bookkeeping for the
    // upload flow -- see file header's "Upload a video" section.
    uploadBtn: null,
    // Lazily created by ensureUploadInput(); detached (never appended to
    // the DOM), so there is nothing to remove on cleanup beyond dropping
    // the reference (mirrors image_grid.js's identical file-input idiom).
    uploadInputEl: null,
    // `{abort()}` while an upload is in-flight for this node, else `null`
    // -- the busy-guard AND what the Upload button's Cancel click targets
    // (startUpload).
    upload: null
  }
}

// ---------------------------------------------------------------------------
// DOM-widget attachment (see file header's "DOM-widget sizing" section for
// which of these two shapes each of the three widgets below uses, and why).
// ---------------------------------------------------------------------------

/** The narrowest this node may be. First set 2026-07-26 (owner report from
 * Linux: "it is possible for the container to be smaller than the content")
 * at 260 for a three-button strip; raised the SAME day when the owner's next
 * ask turned three buttons into six (jump-to-start, −5, −1, +1, +5, and
 * play/pause) -- 260 was sized for half as many and would clip the new ones.
 *
 * The three bars here clamp HEIGHT exhaustively (see the header's sizing
 * section) but nothing clamps WIDTH, so this constant is the one thing
 * standing between a narrow node and a strip that can't render its own
 * buttons. Derivation, CSS-exact terms first:
 *   - Every `.epsfs-btn.epsfs-btn-icon` has a guaranteed floor, not an
 *     estimate: that class sets no `box-sizing`, so its `min-width: 30px`
 *     applies to the CONTENT box alone, with `.epsfs-btn`'s `padding: 3px
 *     8px` (16px horizontal) and 1px border each side (2px) added on top --
 *     30 + 16 + 2 = 48px per button, regardless of how few characters it
 *     holds. True for all SIX buttons here: `⏮ − 5 − 1 + 1 + 5 ▶` are each
 *     1-2 characters, comfortably under the 30px content floor even on
 *     Linux's wider default fonts, so 48px is what actually renders, not a
 *     smaller number this padded up front. 6 x 48 = 288px.
 *   - `.epsfs-frame-input`'s `min-width: 56px` is already its TOTAL
 *     (border-box) floor -- 56px, unchanged from the three-button strip.
 *   - `.epsfs-strip`'s `gap: 6px` applies between all 8 flex children now
 *     (6 buttons + the frame field + the counter) = 7 gaps = 42px.
 *   - `.epsfs-strip` is border-box too: its `padding: 4px 6px` (12px
 *     horizontal) plus a 1px border each side (2px) = 14px is carved OUT of
 *     whatever width the node gives the widget, so it has to be ADDED to
 *     reach the required NODE width.
 *   - 288 + 56 + 42 + 14 = 400px of CSS-exact floors. `.epsfs-counter` has
 *     NO min-width (`min-width: 0`, `flex: 1 1 auto`) and is deliberately
 *     the one element allowed to shrink toward nothing at the floor (file
 *     header's layout note) -- so 400px is the width where the counter is
 *     squeezed to ~0, not a width that overflows.
 *   - The shipped 260 for the OLD three-button strip decomposes the
 *     identical way to 238px of CSS-exact floors (3x48 + 56 + 4x6 + 14),
 *     meaning 260 carried a ~22px allowance beyond bare survival -- for a
 *     visible sliver of counter, and for whatever litegraph node-chrome
 *     inset isn't visible in this file's own CSS (never independently
 *     measured; see this change's verification notes). Carrying a
 *     comparable allowance forward, and rounding up since this is a
 *     proportionally bigger jump (twice the buttons) than that ~22px was
 *     ever stress-tested against, lands on 440.
 * Enforced by `installMinWidth` (panel_helpers.js), which only ever GROWS a node. */
const MIN_NODE_WIDTH = 440

function attachFillWidget(node, name, type, element, minHeight) {
  installMinWidth(node, MIN_NODE_WIDTH) // 2026-07-26 Linux fix
  const domWidget = node.addDOMWidget(name, type, element, {
    hideOnZoom: true,
    serialize: false, // excludes from the API prompt (utils/executionUtil.ts)
    getMinHeight: () => minHeight
    // Deliberately no getMaxHeight: litegraph's widget-arrange pass then
    // gives this widget whatever height remains after the fixed-height bars
    // above/below it (notebook.js attachDomWidget()'s identical pattern).
  })
  // Nodes 2.0 sizes the row from the element, and everything inside the video
  // area is absolutely positioned: without this it was 2px tall.
  element.style.minHeight = `${minHeight}px`
  domWidget.serialize = false // excludes from the workflow JSON (a DIFFERENT flag -- see file header)
  domWidget.serializeValue = () => undefined
  return domWidget
}

function attachFixedWidget(node, name, type, element, height) {
  installMinWidth(node, MIN_NODE_WIDTH) // 2026-07-26 Linux fix
  const domWidget = node.addDOMWidget(name, type, element, {
    hideOnZoom: true,
    serialize: false,
    getMinHeight: () => height,
    getMaxHeight: () => height
  })
  // getMinHeight/getMaxHeight ALONE are ignored for a small standalone DOM
  // widget on the Vue-node renderer (cprb/nodes.js's attachBarWidget(): "the
  // bar collapsed to ~7px"). All four knobs together is the robust fix --
  // see file header.
  domWidget.computeSize = (width) => [width, height]
  domWidget.computedHeight = height
  element.style.height = `${height}px`
  element.style.minHeight = `${height}px`
  domWidget.serialize = false
  domWidget.serializeValue = () => undefined
  return domWidget
}

// ---------------------------------------------------------------------------
// UI construction
// ---------------------------------------------------------------------------

function buildPathBar(state) {
  state.browseBtn = el('button', {
    className: 'epsfs-btn',
    text: 'Browse…',
    attrs: { title: 'Pick a video file on the server (never copied into ComfyUI)' }
  })
  state.browseBtn.addEventListener('click', () => {
    if (state.browseBtn.disabled) return
    openPicker(state)
  })
  // Owner report 2026-09-10: visible on BOTH local and remote viewers,
  // UNLIKE Browse -- never gated by applyGating() (file header's "Upload a
  // video" section is the actual fix for the report). Doubles as Cancel
  // while an upload is in-flight (startUpload() mutates .textContent).
  state.uploadBtn = el('button', {
    className: 'epsfs-btn',
    text: 'Upload…',
    attrs: {
      title: "Upload a video from THIS computer/browser into ComfyUI's input folder"
    }
  })
  state.uploadBtn.addEventListener('click', () => {
    if (state.upload) {
      state.upload.abort()
      return
    }
    ensureUploadInput(state).click()
  })
  state.pathTextEl = el('div', { className: 'epsfs-path-text', text: '(no video selected)' })
  state.hostNoteEl = el('div', { className: 'epsfs-host-note' })
  state.pathStatusEl = el('div', { className: 'epsfs-path-status' })
  return el('div', { className: 'epsfs-bar' }, [
    state.browseBtn,
    state.uploadBtn,
    state.pathTextEl,
    state.hostNoteEl,
    state.pathStatusEl
  ])
}

function buildVideoArea(state) {
  state.videoEl = el('video', { className: 'epsfs-video' })
  state.videoEl.loop = true
  state.videoEl.muted = true
  state.videoEl.playsInline = true
  state.videoEl.preload = 'auto'
  state.videoEl.controls = false // this file owns the whole control surface -- see file header
  state.overlayEl = el('div', { className: 'epsfs-overlay', text: 'No video selected' })
  // After the overlay in the DOM, so the size stays readable on top of it
  // (a video the browser cannot play still has a probed size).
  state.sizeEl = el('div', { className: 'epsfs-size' })
  wireVideoEvents(state)
  return el('div', { className: 'epsfs-videowrap' }, [state.videoEl, state.overlayEl, state.sizeEl])
}

/**
 * The video's pixel size as shown on the preview: `1920 × 1080`, or '' while
 * it is not known (no video, a probe in flight or failed, a wired source
 * that only exists once the workflow runs). It is the probe's stream size,
 * the same numbers the `width` / `height` outputs carry, so nothing has to be
 * run to read it (owner ask 2026-12-06).
 * @param {{width?: number, height?: number}|null} probe @returns {string}
 */
export function videoSizeLabel(probe) {
  const width = Number(probe?.width)
  const height = Number(probe?.height)
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) return ''
  return `${width} \u00d7 ${height}`
}

/** The ONE write of `state.probe`, so the size badge can never be stale. */
function setProbe(state, probe) {
  state.probe = probe
  if (state.sizeEl) state.sizeEl.textContent = videoSizeLabel(probe)
}

function buildControlStrip(state) {
  state.jumpStartBtn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '⏮',
    attrs: { title: 'Jump to the first frame' }
  })
  state.stepBack5Btn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '−5',
    attrs: { title: 'Step back 5 frames (hold to keep stepping)' }
  })
  state.stepBackBtn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '−1',
    attrs: { title: 'Step back one frame (hold to keep stepping)' }
  })
  state.stepFwdBtn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '+1',
    attrs: { title: 'Step forward one frame (hold to keep stepping)' }
  })
  state.stepFwd5Btn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '+5',
    attrs: { title: 'Step forward 5 frames (hold to keep stepping)' }
  })
  state.playPauseBtn = el('button', {
    className: 'epsfs-btn epsfs-btn-icon',
    text: '▶',
    attrs: { title: 'Play preview' }
  })
  state.frameInputEl = el('input', {
    className: 'epsfs-frame-input',
    attrs: { type: 'number', min: '0', step: '1', title: 'Frame number' }
  })
  state.counterEl = el('div', { className: 'epsfs-counter', text: 'No video selected' })

  state.jumpStartBtn.addEventListener('click', () => {
    if (state.jumpStartBtn.disabled) return
    setFrame(state, 0) // idempotent -- no hold-repeat wired (file header)
  })
  // −5/−1/+1/+5 all share attachStepButton()'s click + press-and-hold-repeat
  // wiring (file header's "press-and-hold" section); collecting each
  // button's stopRepeat lets a window blur or node removal force any
  // in-flight hold to stop (below / wireNodeCleanup).
  state.stepRepeaters = [
    attachStepButton(state, state.stepBack5Btn, -5),
    attachStepButton(state, state.stepBackBtn, -1),
    attachStepButton(state, state.stepFwdBtn, 1),
    attachStepButton(state, state.stepFwd5Btn, 5)
  ]
  state.playPauseBtn.addEventListener('click', () => togglePlayPause(state))
  state.frameInputEl.addEventListener('change', () => commitFrameInputValue(state))
  state.frameInputEl.addEventListener('keydown', (event) => {
    event.stopPropagation() // don't let litegraph's global shortcuts eat this keystroke
    if (event.key === 'Enter') {
      event.preventDefault()
      commitFrameInputValue(state)
      state.frameInputEl.blur()
    }
  })

  // Losing the window mid-hold (Cmd/Alt-Tab away, a devtools focus steal,
  // ...) never fires pointerup/pointercancel/pointerleave on the button --
  // without this, the repeat interval would keep stepping a node the user
  // can no longer see or interact with. One listener covers all four
  // buttons; registered by installGlobalListeners (once the node is in a
  // graph) and removed by wireNodeCleanup's onRemoved wrap.
  state.windowBlurHandler = () => {
    for (const stop of state.stepRepeaters) stop()
  }

  // Order (owner ask 2026-07-26 + the conventional transport layout every
  // video tool uses): jump-to-start, then the two REVERSE steps, play/pause
  // in the MIDDLE, then the two FORWARD steps, then the frame field and the
  // counter. Play/pause deliberately keeps the position it has always had
  // (between -1 and +1) -- the owner asked to ADD buttons, not to move the
  // control he already reaches for, and centering it makes the strip read
  // symmetrically: big-step / small-step / play / small-step / big-step.
  return el('div', { className: 'epsfs-strip' }, [
    state.jumpStartBtn,
    state.stepBack5Btn,
    state.stepBackBtn,
    state.playPauseBtn,
    state.stepFwdBtn,
    state.stepFwd5Btn,
    state.frameInputEl,
    state.counterEl
  ])
}

function buildUi(state) {
  injectStyles()
  const pathBarEl = buildPathBar(state)
  const videoAreaEl = buildVideoArea(state)
  const stripEl = buildControlStrip(state)

  attachFixedWidget(state.node, PATH_BAR_WIDGET_NAME, PATH_BAR_WIDGET_TYPE, pathBarEl, PATH_BAR_HEIGHT)
  attachFillWidget(state.node, VIDEO_WIDGET_NAME, VIDEO_WIDGET_TYPE, videoAreaEl, VIDEO_MIN_HEIGHT)
  attachFixedWidget(state.node, STRIP_WIDGET_NAME, STRIP_WIDGET_TYPE, stripEl, STRIP_HEIGHT)
  for (const element of [pathBarEl, videoAreaEl, stripEl]) acceptDropsOver(state.node, element)
}

// ---------------------------------------------------------------------------
// Frame state -- the single source of truth is the (hidden) `frame` widget;
// every function below either WRITES it (setFrame/syncFrameFromPlayback, on
// a real change in intent) or just REFRESHES the visible UI from its CURRENT
// value (refreshFrameUi) -- see file header's "Playback vs. programmatic
// seeking" section for why the two write paths are kept separate.
// ---------------------------------------------------------------------------

function clampFrame(state, frame) {
  const n = Number.isFinite(frame) ? Math.trunc(frame) : 0
  const max = state.probe ? Math.max(0, state.probe.frame_count - 1) : Number.MAX_SAFE_INTEGER
  return Math.min(Math.max(n, 0), max)
}

function updateCounterLabel(state, frame) {
  if (!state.counterEl) return
  if (!state.path && !state.wired) {
    state.counterEl.textContent = 'No video selected'
    state.counterEl.title = ''
    return
  }
  const total = state.probe ? String(state.probe.frame_count) : '?'
  state.counterEl.textContent = `Frame ${frame} / ${total}`
  state.counterEl.title = state.probe
    ? `${state.probe.fps.toFixed(3)} fps · ${state.probe.duration.toFixed(2)}s · ${state.probe.width}×${state.probe.height}`
    : ''
}

/** Seeks the PREVIEW to *frame*'s exact time (`frame / fps`, against the
 * PROBED fps -- file header). No-ops when the video can't currently seek
 * (not yet probed, or the codec fallback is active) -- the frame widget/
 * counter/number-input stay correct regardless; only the visual seek is
 * skipped. */
function seekVideoToFrame(state, frame) {
  if (state.videoPlayable !== true || !state.probe) return
  const target = frame / state.probe.fps
  if (Number.isFinite(target)) {
    try {
      state.videoEl.currentTime = target
    } catch (error) {
      warn('video currentTime seek failed', error)
    }
  }
}

/**
 * Writes *frame* into the visible number input's DOM value -- skipped while
 * `frameInputEl` is `document.activeElement` (the user is mid-typing a
 * DIFFERENT frame number into it RIGHT NOW). Without this guard, a repaint
 * with no idea a live edit is in progress -- a probe landing mid-edit
 * (`clampFrameToProbeBounds`), a `loadedmetadata`/gating resync
 * (`refreshFrameUi`), or worst of all ongoing playback
 * (`syncFrameFromPlayback`, which calls this many times a SECOND) -- would
 * silently overwrite whatever the user just typed before they ever get to
 * commit it. Mirrors `notebook.js`'s `restoreDraftIntoEditor` guard and
 * `number_controller.js`'s per-field `document.activeElement` check -- the
 * same rule applied to this node's one typed field. The user's OWN commit
 * (`commitFrameInputValue`, via 'change' or Enter) always reaches this with
 * the field already blurred -- see the Enter-key handler below -- so a real
 * commit is never itself skipped by this guard.
 */
function setFrameInputElValue(state, frame) {
  if (state.frameInputEl && document.activeElement !== state.frameInputEl) {
    state.frameInputEl.value = String(frame)
  }
}

/**
 * Writes *frame* to the (hidden) `frame` widget -- unconditionally refreshes
 * the visible number input (guarded, see `setFrameInputElValue`) + counter,
 * but only touches the widget's own `.value`/`.callback`/canvas-dirty when
 * the value actually changed. `dirty: false` (used by the high-frequency
 * playback path, `syncFrameFromPlayback`) skips `setDirtyCanvas` -- nothing
 * CANVAS-visible depends on this hidden widget's value in real time, and
 * redrawing the whole LiteGraph canvas on every `timeupdate` tick while a
 * video plays would be needless overhead.
 */
function commitFrame(state, frame, { dirty = true } = {}) {
  if (state.frameWidget.value !== frame) {
    state.frameWidget.value = frame
    try {
      state.frameWidget.callback?.(frame)
    } catch (error) {
      warn('frame widget callback threw', error)
    }
    if (dirty) state.node.graph?.setDirtyCanvas(true, true)
  }
  setFrameInputElValue(state, frame)
  updateCounterLabel(state, frame)
}

/** User-driven frame change (step buttons, typed number, or a probe-time
 * clamp) -- clamps, commits, AND seeks the preview to match. */
function setFrame(state, frame) {
  const clamped = clampFrame(state, frame)
  commitFrame(state, clamped)
  seekVideoToFrame(state, clamped)
}

/** One frame-step in *delta*'s direction -- the −5/−1/+1/+5 buttons' shared
 * implementation (file header's "press-and-hold" section). Goes through the
 * exact same `clampFrame()`/`setFrame()` every other frame change already
 * uses (no parallel clamp logic), so a plain click, the first press of a
 * hold gesture, and every subsequent auto-repeat tick can never disagree
 * with each other -- or with the typed-number/probe-clamp paths -- about
 * where 0 or the last frame is. Returns `false` WITHOUT calling `setFrame`
 * at all (so no redundant commit/seek) when *delta*'s direction is already
 * exhausted -- frame 0 for a negative delta, the last frame for a positive
 * one -- so `attachStepButton()`'s repeat loop can stop ITSELF the instant
 * it reaches a clamp boundary instead of continuing to poll a no-op every
 * tick for as long as the button stays held. */
function stepFrame(state, delta) {
  const current = Number(state.frameWidget.value)
  const next = clampFrame(state, (Number.isFinite(current) ? current : 0) + delta)
  if (next === current) return false
  setFrame(state, next)
  return true
}

/** Playback-driven sync (`timeupdate` while playing) -- derives the frame
 * from the video's OWN current position and commits it, WITHOUT seeking
 * (the video is already there -- see file header). */
function syncFrameFromPlayback(state) {
  if (!state.probe || state.videoPlayable !== true) return
  const raw = Math.round(state.videoEl.currentTime * state.probe.fps)
  commitFrame(state, clampFrame(state, raw), { dirty: false })
}

/** Read-only refresh of the visible UI from the frame widget's CURRENT
 * value -- never writes the widget. Used for the initial/resync paths
 * (attach, post-configure, post-probe) where the value itself hasn't
 * changed, just what we know about its bounds/preview has. */
function refreshFrameUi(state, { seek = false } = {}) {
  const raw = Number(state.frameWidget.value)
  const frame = clampFrame(state, Number.isFinite(raw) ? Math.round(raw) : 0)
  setFrameInputElValue(state, frame)
  updateCounterLabel(state, frame)
  if (seek) seekVideoToFrame(state, frame)
}

/** Called once right after a probe resolves: if the currently-stored frame
 * is now out of range for THIS video (e.g. a workflow saved against a
 * longer clip, now pointed at a shorter one), clamp it for real -- keeping
 * an unreachable value serialized would be misleading, and `extract_frame`
 * would silently clamp it anyway at Run time (FORMAT.md §6.7). Otherwise
 * just refresh the display and seek the (now-known-playable-or-not)
 * preview to the still-valid current frame. */
function clampFrameToProbeBounds(state) {
  if (!state.probe) return
  const current = Number(state.frameWidget.value)
  const clamped = clampFrame(state, Number.isFinite(current) ? Math.round(current) : 0)
  if (clamped !== current) {
    setFrame(state, clamped)
  } else {
    refreshFrameUi(state, { seek: true })
  }
}

/**
 * The user's OWN commit of what they just typed (the 'change' listener, and
 * the Enter-key handler below -- the latter fires this WHILE the field is
 * still focused, before its own `blur()` call). `setFrame`'s normal write
 * path (`commitFrame` -> `setFrameInputElValue`) skips the DOM write while
 * `frameInputEl` is still `document.activeElement` -- correct for a
 * REPAINT racing a live edit, but this call is not a competing repaint, it
 * IS the edit landing, so the clamped/normalized result (e.g. a typed
 * `9999` clamped to the last frame) must echo back immediately regardless
 * of focus. Reads the now-authoritative value straight off the `frame`
 * widget `setFrame` just wrote, rather than recomputing the clamp here, so
 * this can never disagree with what actually got committed.
 */
function commitFrameInputValue(state) {
  const parsed = Number.parseInt(state.frameInputEl.value, 10)
  setFrame(state, Number.isFinite(parsed) ? parsed : 0)
  if (state.frameInputEl) state.frameInputEl.value = String(state.frameWidget.value)
}

// ---------------------------------------------------------------------------
// Press-and-hold auto-repeat for the −5/−1/+1/+5 buttons (owner ask
// 2026-07-26) -- see file header for the full citation/rationale. NOT wired
// onto jump-to-start (buildControlStrip) -- it's idempotent, so "repeat"
// wouldn't mean anything.
// ---------------------------------------------------------------------------

/**
 * Wires *button* so a plain press (a click, or a tap/press released before
 * the initial delay) performs exactly ONE `stepFrame(state, delta)`, and a
 * longer press auto-repeats it every `HOLD_REPEAT_INTERVAL_MS` once
 * `HOLD_INITIAL_DELAY_MS` has elapsed -- see file header for the full
 * click-vs-hold / Pointer Events rationale. Returns `stopRepeat` so the
 * caller can force a stop from outside the gesture itself (a window `blur`,
 * or the node's own `onRemoved`).
 * @param {object} state
 * @param {HTMLButtonElement} button
 * @param {number} delta
 * @returns {() => void} stopRepeat -- idempotent, safe to call any number of
 * times (including when nothing is in flight).
 */
function attachStepButton(state, button, delta) {
  let holdTimer = null
  let repeatInterval = null
  let activePointerId = null

  const stopRepeat = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer)
      holdTimer = null
    }
    if (repeatInterval !== null) {
      clearInterval(repeatInterval)
      repeatInterval = null
    }
    activePointerId = null
  }

  const repeatTick = () => {
    if (!stepFrame(state, delta)) stopRepeat() // clamp boundary reached -- see stepFrame's doc
  }

  button.addEventListener('pointerdown', (event) => {
    if (button.disabled) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    stopRepeat() // at most one gesture in flight per button
    activePointerId = event.pointerId
    try {
      button.setPointerCapture(event.pointerId)
    } catch {
      // Older/partial Pointer Events: degrade to press-and-release-in-place
      // (gallery.js's attachHoldToCompare's identical fallback).
    }
    stepFrame(state, delta) // the press itself -- the same single step a plain click gives
    holdTimer = setTimeout(() => {
      holdTimer = null
      repeatTick() // first repeat tick right at the delay boundary
      // repeatTick() may have already called stopRepeat() (the very first
      // tick landed on a clamp boundary -- e.g. holding −1 from frame 0) --
      // activePointerId is null in exactly that case (nothing else clears
      // it between here and the check), and NOT creating the interval at
      // all is what keeps this a true zero-extra-ticks stop rather than
      // one wasted tick that then cancels itself on ITS OWN next firing.
      if (activePointerId !== null) {
        repeatInterval = setInterval(repeatTick, HOLD_REPEAT_INTERVAL_MS)
      }
    }, HOLD_INITIAL_DELAY_MS)
  })

  const release = (event) => {
    if (activePointerId === null || event.pointerId !== activePointerId) return
    stopRepeat()
  }
  button.addEventListener('pointerup', release)
  button.addEventListener('pointercancel', release)
  button.addEventListener('pointerleave', release)

  // Keyboard activation only: Enter fires 'click' on every repeated keydown
  // while held, Space fires it once on release -- both arrive here as an
  // ordinary 'click' with `detail === 0` (the standard cross-browser tell
  // for a keyboard-synthesized click; a real pointer click's detail is >= 1
  // and was ALREADY stepped by pointerdown above -- acting on it again here
  // would double-step, which is exactly what this guard prevents).
  button.addEventListener('click', (event) => {
    if (button.disabled) return
    if (event.detail !== 0) return
    stepFrame(state, delta)
  })

  return stopRepeat
}

// ---------------------------------------------------------------------------
// Playback controls
// ---------------------------------------------------------------------------

function togglePlayPause(state) {
  if (!state.videoEl || state.videoPlayable !== true) return
  if (state.videoEl.paused) {
    state.videoEl.play().catch((error) => warn('video play() rejected', error))
  } else {
    state.videoEl.pause()
  }
}

function updatePlayPauseIcon(state) {
  if (!state.playPauseBtn) return
  const playing = Boolean(state.videoEl) && !state.videoEl.paused && !state.videoEl.ended
  state.playPauseBtn.textContent = playing ? '⏸' : '▶'
  state.playPauseBtn.title = playing ? 'Pause preview' : 'Play preview'
}

function wireVideoEvents(state) {
  const video = state.videoEl
  video.addEventListener('loadedmetadata', () => {
    state.videoPlayable = true
    updateOverlayUi(state)
    refreshFrameUi(state, { seek: true }) // land the preview on the stored frame, not frame 0
  })
  video.addEventListener('error', () => {
    // FORMAT.md §6.7's exotic-codec fallback -- see file header. Probe data
    // (if any) is left untouched: it came from PyAV server-side and is
    // independent of what THIS browser can decode.
    state.videoPlayable = false
    updateOverlayUi(state)
  })
  video.addEventListener('play', () => updatePlayPauseIcon(state))
  video.addEventListener('pause', () => updatePlayPauseIcon(state))
  video.addEventListener('timeupdate', () => {
    if (!video.paused) syncFrameFromPlayback(state)
  })
  video.addEventListener('click', () => togglePlayPause(state))
}

// ---------------------------------------------------------------------------
// Overlay / control-enablement (FORMAT.md §6.7's "fail soft throughout")
// ---------------------------------------------------------------------------

function currentOverlayMessage(state) {
  if (state.wired?.kind === 'opaque') {
    // §6.7 v0.60.0's honest degrade: the video only exists once the graph
    // runs, so the preview cannot show it -- but frame selection still
    // works by number, and extraction clamps past-the-end as always.
    return (
      `Video arrives from "${state.wired.title}" when the workflow runs — ` +
      'type a frame number below to pick the frame.'
    )
  }
  if (!state.path && !state.wired) {
    return (
      'No video selected — Browse or Upload a video file, or wire a video ' +
      'into the video input.'
    )
  }
  // v0.9x (owner report 2026-09-10): an uploaded/input-ref `video_path`
  // works remotely exactly like a wired input_ref always has -- only a
  // literal PATH (Browse/paste) needs the host machine.
  if (!state.wired && state.isLocal === false && !isInputRefVideoPath(state.path)) {
    return 'Preview + probing require the machine running ComfyUI — Run still works.'
  }
  if (state.videoPlayable === false) {
    return "Preview unavailable for this codec — Run still extracts the exact frame."
  }
  if (state.videoPlayable === null) return 'Loading preview…'
  return '' // playable -- overlay hidden, video shown.
}

function updateOverlayUi(state) {
  const message = currentOverlayMessage(state)
  if (state.overlayEl) {
    state.overlayEl.textContent = message
    state.overlayEl.style.display = message ? '' : 'none'
  }
  if (state.videoEl) {
    state.videoEl.style.visibility = message ? 'hidden' : 'visible'
  }
  updateControlsEnabled(state)
}

function updateControlsEnabled(state) {
  // A wired video counts as a source (§6.7 v0.60.0): with an input_ref
  // upstream everything works as for a path; with an OPAQUE upstream the
  // number-driven controls still work (no probe means no upper clamp --
  // extraction clamps past-the-end server-side regardless).
  const hasSource = Boolean(state.path) || Boolean(state.wired)
  // Jump/step/number-input stay enabled whenever a source is set,
  // REGARDLESS of preview playability -- they only need the PROBED
  // fps/frame_count (decoded server-side, independent of what this browser
  // can render), so they keep working even when the <video> preview itself
  // has degraded.
  if (state.frameInputEl) state.frameInputEl.disabled = !hasSource
  if (state.jumpStartBtn) state.jumpStartBtn.disabled = !hasSource
  if (state.stepBack5Btn) state.stepBack5Btn.disabled = !hasSource
  if (state.stepBackBtn) state.stepBackBtn.disabled = !hasSource
  if (state.stepFwdBtn) state.stepFwdBtn.disabled = !hasSource
  if (state.stepFwd5Btn) state.stepFwd5Btn.disabled = !hasSource
  // Play/pause is the one control that genuinely needs a playable preview.
  if (state.playPauseBtn) state.playPauseBtn.disabled = !hasSource || state.videoPlayable !== true
}

// ---------------------------------------------------------------------------
// Path changes -- Browse pick, workflow load/undo resync, or gating flip.
// ---------------------------------------------------------------------------

/**
 * *path* with a trailing ` [input]`/` [output]`/` [temp]` annotation
 * stripped, for DISPLAY only -- `annotatedInputRef()` (Upload button/
 * drag-drop) writes that bracket into the REAL `video_path` widget value
 * (unchanged -- still what serializes/resolves), so an uploaded file's
 * path bar reads `clip.mp4`, not the more mechanical `clip.mp4 [input]`.
 * @param {string} path
 */
export function displayPathText(path) {
  const value = typeof path === 'string' ? path : ''
  return value.replace(/ \[(?:input|output|temp)\]$/, '')
}

function updatePathBarText(state) {
  if (!state.pathTextEl) return
  if (state.wired) {
    // §6.7 v0.60.0: the wire wins, so the bar names the wire -- showing
    // the (ignored) browsed path here would misstate what will run.
    const label =
      state.wired.kind === 'input_ref'
        ? `⇐ wired: ${state.wired.ref} (${state.wired.title})`
        : `⇐ wired: ${state.wired.title}`
    state.pathTextEl.textContent = frontTruncate(label)
    state.pathTextEl.title = label
    return
  }
  const text = state.path ? displayPathText(state.path) : '(no video selected)'
  state.pathTextEl.textContent = frontTruncate(text)
  state.pathTextEl.title = state.path || ''
}

function setPathBarStatus(state, message, isError = false) {
  if (!state.pathStatusEl) return
  state.pathStatusEl.textContent = message || ''
  state.pathStatusEl.title = message || ''
  state.pathStatusEl.classList.toggle('epsfs-path-status-error', Boolean(isError))
}

/**
 * `GET /eps_frame_saver/probe` for *path*, guarded by `state.probeToken` so
 * a slow response from a since-superseded path can never clobber current
 * state (mirrors `notebook.js`'s identical `loadToken` guard).
 */
async function startProbe(state, params) {
  const token = state.probeToken
  setPathBarStatus(state, '')
  try {
    const data = await getJson('/eps_frame_saver/probe', params)
    if (token !== state.probeToken) return // superseded by a later path change
    setProbe(state, data)
    clampFrameToProbeBounds(state)
  } catch (error) {
    if (token !== state.probeToken) return
    setProbe(state, null)
    // Self-healing remote detection (2026-07-30, remote-regression audit):
    // `refreshGating` fails OPEN -- one failed /config fetch at attach time
    // leaves `isLocal` null (treated local) forever, and a remote viewer
    // then reaches this catch with the probe route's raw loopback-only 403,
    // which reads like a broken node rather than a documented boundary. The
    // 403 itself IS the ground truth that this viewer is remote, so adopt
    // it: flip the gating (which hides Browse, shows the host note, and
    // clears the video via refreshVideoSource's remote branch) and show the
    // same calm message the properly-gated path uses. PATH mode only:
    // input_ref probes are deliberately ungated (§6.7 v0.60.0), so a 403
    // there would be something else entirely -- fall through to the
    // generic error text instead of mis-flipping the gating.
    if (error?.status === 403 && params.path) {
      state.isLocal = false
      applyGating(state) // also re-runs refreshVideoSource's remote branch
      setPathBarStatus(
        state,
        'Video preview and probing run on the machine hosting ComfyUI -- ' +
          'open ComfyUI there to scrub this video. The saved frames still ' +
          'flow through the graph normally from here.'
      )
      return
    }
    setPathBarStatus(state, error.message || 'Could not probe this video.', true)
    refreshFrameUi(state)
  }
}

/**
 * Re-derives the preview (video `src` + probe fetch) from `state.path` +
 * `state.isLocal`. Called after every path change AND after gating
 * resolves/changes (`applyGating`) -- idempotent, safe to call redundantly.
 */
function refreshVideoSource(state) {
  state.sourceKey = sourceKeyOf(state, state.path) // v0.68.1 -- see createState
  state.videoPlayable = null
  setProbe(state, null)
  state.probeToken += 1

  // v0.9x (owner report 2026-09-10): `effectiveSource()` folds the wired
  // `video` input's own `input_ref`/`opaque` shapes together with an
  // UNWIRED `video_path` that is itself input-ref-shaped (an upload) --
  // see that function's own docstring and file header.
  const source = effectiveSource(state)
  if (source.kind === 'input_ref') {
    // Deliberately NOT gated on isLocal (an input-dir file is exposed to
    // every viewer by core's own /view already) -- true whether this ref
    // came from a wired Load Video or this file's own Upload button.
    const url = api.apiURL(`/eps_frame_saver/stream?input_ref=${encodeURIComponent(source.ref)}`)
    state.videoEl.src = url
    state.videoEl.load()
    startProbe(state, { input_ref: source.ref })
  } else if (source.kind === 'opaque') {
    // Wired to something other than a statically-knowable LoadVideo: the
    // video only exists at run time. No preview to try; the overlay says
    // so and the frame FIELD stays live.
    state.videoEl.removeAttribute('src')
    state.videoEl.load()
  } else if (source.kind === 'none' || (source.kind === 'path' && state.isLocal === false)) {
    // Empty, or a remote viewer with a literal PATH (the stream/probe
    // routes are loopback-only for path mode -- FORMAT.md §6.7 -- so don't
    // even try; avoids a confusing generic video `error` event standing in
    // for "this requires the host machine").
    state.videoEl.removeAttribute('src')
    state.videoEl.load()
  } else {
    const url = api.apiURL(`/eps_frame_saver/stream?path=${encodeURIComponent(source.path)}`)
    state.videoEl.src = url
    state.videoEl.load()
    startProbe(state, { path: source.path })
  }
  updateOverlayUi(state)
  refreshFrameUi(state)
}

function onPathChanged(state, rawPath) {
  state.path = String(rawPath || '').trim()
  updatePathBarText(state)
  setPathBarStatus(state, '')
  refreshVideoSource(state)
}

/**
 * v0.68.1 (2026-08-21): everything `refreshVideoSource` branches on, as one
 * comparable string -- the wire's kind + ref, the (trimmed) path, and the
 * remote verdict. Two equal keys mean the element would be handed the same
 * `src` (or the same no-src) and the same probe: nothing to reload.
 * @param {object} state @param {unknown} rawPath @returns {string}
 */
function sourceKeyOf(state, rawPath) {
  return JSON.stringify([
    state.wired?.kind ?? null,
    state.wired?.ref ?? null,
    String(rawPath || '').trim(),
    state.isLocal === false
  ])
}

/** The pre-v1.2.0 single-graph hop: the node wired into *node*'s input at
 * *slotIndex* through THIS graph's own link table (null for unwired / a
 * missing link / a missing origin). Stops dead at a subgraph boundary --
 * which is why it is only the fallback under `upstreamSources` now. */
function nativeUpstreamAt(node, slotIndex) {
  const link_id = node.inputs?.[slotIndex]?.link
  if (link_id == null) return null
  const link = node.graph?.links?.[link_id] ?? node.graph?.links?.get?.(link_id)
  if (!link) return null
  return node.graph?.getNodeById?.(link.origin_id) || null
}

/**
 * `resolveWiredVideo`'s ONE hop primitive (v1.2.0 nested reach): the node(s)
 * really feeding *item*'s input at *slotIndex*, as `{node, graph?, pathId?}`
 * -- an ARRAY, because stepping out of a node inside a shared subgraph
 * definition fans out to one source per instance. *item* is the saver itself
 * (`{node}`, location unknown -> `api.resolveSourcesAt` locates it and
 * crosses every boundary) or a previous hop's result (carries the `graph` +
 * `pathId` it was found at, and is resolved FROM THAT PLACE: re-resolving the
 * node object would fan a reroute inside a shared definition out to every
 * instance's outer source and make a clear answer look ambiguous).
 *
 * Nothing resolved (no live root, a node that is not in it -- the unit-test
 * fakes -- or a resolver that threw) falls back to `nativeUpstreamAt`, the
 * exact read this function always made; a SubgraphNode that read returns is
 * never taken as a source when a root is live (that is a dangling subgraph
 * output the resolver just walked: it feeds nothing, and the prompt drops it).
 * Twin of resolution.js's `upstreamSources`.
 * @param {object|null} root @param {{node: object, graph?: object, pathId?: string}} item
 * @param {number} slotIndex
 */
function upstreamSources(root, item, slotIndex) {
  if (root) {
    try {
      // The shared lane-aware hop (api.js `resolveSourcesAt`).
      const resolved = resolveSourcesAt(root, item, slotIndex)
      if (resolved.length > 0) return resolved
    } catch (error) {
      warn('nested source resolution failed while reading the wired video', error)
    }
  }
  const native = nativeUpstreamAt(item.node, slotIndex)
  if (!native) return []
  if (root && isSubgraphNode(native)) return []
  return [{ node: native }]
}

/** The label a wired source shows in the path bar / overlay: the node's own
 * title, prefixed with the containing subgraph(s) ("Wrapper › Load Video")
 * when it lives inside one, so two same-titled nodes read apart. A root node
 * keeps its bare title -- byte-identical to before. */
function wiredTitle(root, source, ownTitle) {
  if (!root || !source.pathId || !source.pathId.includes(':')) return ownTitle
  const { trail } = describePath(root, source.pathId)
  return trail.length > 0 ? [...trail, ownTitle].join(' › ') : ownTitle
}

/** True when a LoadVideo's `file` socket is fed by its subgraph's INPUT node
 * -- the "promoted widget" shape. Core keeps a promoted widget's value in a
 * host-side store entry separate from the interior widget (SubgraphNode.ts
 * `_setWidget` registers a COPY), so the interior `file` widget's `.value`
 * is only the value it had when it was promoted -- reading it would preview
 * a file the run does not use. Not statically knowable here -> the caller
 * answers opaque, never a guess. */
function fileDrivenFromSubgraphInput(source) {
  if (!source.graph) return false
  const input = (source.node.inputs || []).find(
    (candidate) => candidate && (candidate.name === 'file' || candidate.widget?.name === 'file')
  )
  const link = graphLink(source.graph, input?.link)
  return !!link && String(link.origin_id) === String(SUBGRAPH_INPUT_ID)
}

/**
 * The verdict over every source the walk reached: one answer is itself;
 * several that AGREE (the same LoadVideo file reached through two instances
 * of a shared subgraph) are that answer; anything else is `opaque`, labelled
 * "(several sources)" -- instances that disagree cannot be previewed as one
 * video, and never guessing is the whole point of `opaque`. Empty -> null
 * (nothing really wired, e.g. a dangling subgraph boundary).
 */
function settleWiredAnswers(answers) {
  if (answers.length === 0) return null
  const [first] = answers
  const agree = answers.every(
    (answer) => answer.kind === first.kind && (answer.ref ?? null) === (first.ref ?? null)
  )
  if (!agree) return { kind: 'opaque', title: '(several sources)' }
  if (first.kind === 'input_ref') return first
  const sameTitle = answers.every((answer) => answer.title === first.title)
  return sameTitle ? first : { kind: 'opaque', title: '(several sources)' }
}

/**
 * §6.7 v0.60.0: what is wired into the node's `video` input, followed
 * through reroutes. An upstream core `LoadVideo` is statically knowable
 * from its `file` widget (the exact annotated value the routes' input_ref
 * mode resolves); anything else is a run-time video -- opaque here.
 *
 * v1.2.0 nested reach (owner ask 2026-10-03: "Make sure all of the nodes
 * that can control other nodes also looks into nested nodes"; FORMAT.md
 * §6.7 / §7.10): every hop -- the saver's own input AND each reroute -- is
 * boundary-aware (`upstreamSources`), so a LoadVideo INSIDE a subgraph, one
 * OUTSIDE feeding a subgraph input the saver reads, and a reroute pair
 * straddling the boundary all resolve like a flat wire instead of reading
 * "opaque" (the old `getNodeById(link.origin_id)` hop stopped at the
 * SubgraphNode / returned nothing at a subgraph input). Ambiguity (instances
 * of a shared definition fed different videos) is `opaque`, never a pick.
 * Exported for tests.
 * @param {object} node
 * @returns {null | {kind: string, ref?: string, title: string}}
 */
export function resolveWiredVideo(node, fileWidgets = []) {
  const slot = (node.inputs || []).findIndex((input) => input && input.name === 'video')
  if (slot === -1) return null
  const root = liveRootOf(node)
  let frontier = upstreamSources(root, { node }, slot)
  const answers = []
  for (let hops = 0; hops < 32 && frontier.length > 0; hops++) {
    const next = []
    const queued = new Set() // converging lanes reach one reroute once
    for (const source of frontier) {
      const upstream = source.node
      if (upstream.type === 'Reroute' || upstream.type === 'Reroute (rgthree)') {
        for (const hop of upstreamSources(root, source, 0)) {
          const key = hop.pathId ?? hop.node
          if (queued.has(key)) continue
          queued.add(key)
          next.push(hop)
        }
        continue
      }
      const upstreamClass = upstream.comfyClass ?? upstream.constructor?.comfyClass ?? upstream.type
      const title = wiredTitle(root, source, upstream.title || upstreamClass)
      if (upstreamClass === 'LoadVideo' && !fileDrivenFromSubgraphInput(source)) {
        const fileWidget = (upstream.widgets || []).find((w) => w && w.name === 'file')
        // Every Load Video `file` widget the walk reads is handed back (with
        // or without a file picked) so fullResync can watch it: picking
        // another file there changes OUR source too. Kept out of the answer
        // itself, which stays plain data.
        if (fileWidget) fileWidgets.push(fileWidget)
        const ref = typeof fileWidget?.value === 'string' ? fileWidget.value.trim() : ''
        if (ref) {
          answers.push({ kind: 'input_ref', ref, title })
          continue
        }
      }
      answers.push({ kind: 'opaque', title })
    }
    frontier = next
  }
  if (frontier.length > 0) return { kind: 'opaque', title: '(reroute loop)' }
  return settleWiredAnswers(answers)
}

/** Upstream Load Video `file` widget -> the Frame Saver nodes it feeds. */
const upstreamFileWatchers = new WeakMap()

/**
 * A wired Load Video is this node's source, and its `file` widget can change
 * without any wire moving. Before this, the preview, the frame count and the
 * size kept describing the OLD file while a Run used the new one (adversarial
 * review, 2026-12-06). The widget's callback is chained once; it re-runs the
 * same `fullResync` every other trigger uses, whose source-key compare makes
 * an unchanged pick free. A watcher whose node is gone, or that is no longer
 * fed by this widget, drops out on the next change.
 */
function watchUpstreamFile(fileWidget, node) {
  if (!fileWidget) return
  let watchers = upstreamFileWatchers.get(fileWidget)
  if (!watchers) {
    watchers = new Set()
    upstreamFileWatchers.set(fileWidget, watchers)
    chainHook(
      fileWidget,
      'callback',
      function () {
        for (const watcher of [...watchers]) {
          const state = nodeStates.get(watcher)
          if (!state) {
            watchers.delete(watcher)
            continue
          }
          fullResync(state)
          if (!state.wiredFileWidgets.includes(fileWidget)) watchers.delete(watcher)
        }
      },
      { warn, label: 'upstream Load Video file-change resync' }
    )
  }
  watchers.add(node)
}

/**
 * The ONE decision every preview/probe/overlay function branches on (owner
 * report 2026-09-10) -- unifies the wired `video` input (`resolveWiredVideo`
 * above, unchanged: a wire ALWAYS wins) with `video_path`'s own two
 * possible shapes (`isInputRefVideoPath`: an annotated input ref this
 * file's Upload button/drag-drop writes, or a literal filesystem path from
 * Browse/paste) into one shape. Before this, only a WIRED `input_ref`
 * reached the routes' ungated `?input_ref=` preview mode; this generalizes
 * that so an UPLOADED, unwired file gets the identical remote-friendly
 * scrub/preview/probe path -- the actual fix for "[EPS Frame Saver] only
 * lets you select a frame from a host machine."
 * @param {object} state
 * @returns {{kind:'input_ref', ref:string, title?:string}
 *   | {kind:'opaque', title:string}
 *   | {kind:'path', path:string}
 *   | {kind:'none'}}
 */
function effectiveSource(state) {
  if (state.wired) return state.wired // a wire ALWAYS wins -- unchanged
  if (!state.path) return { kind: 'none' }
  if (isInputRefVideoPath(state.path)) return { kind: 'input_ref', ref: state.path }
  return { kind: 'path', path: state.path }
}

/** Re-derives EVERYTHING from the widgets' CURRENT values AND the wire
 * state -- the single entry point all restore-timing hooks (and the
 * v0.60.0 onConnectionsChange wrap) call (see file header). */
function fullResync(state) {
  // v1: the nested walk can read several Load Videos (instances of a shared
  // subgraph), so it hands back every `file` widget it consulted.
  state.wiredFileWidgets = []
  state.wired = resolveWiredVideo(state.node, state.wiredFileWidgets)
  for (const fileWidget of state.wiredFileWidgets) watchUpstreamFile(fileWidget, state.node)
  // v0.68.1 (2026-08-21): compare the source tuple against what the <video>
  // already shows BEFORE touching it. This runs from attach, loadedGraphNode,
  // onConfigure AND every onConnectionsChange (output rewires included), and
  // each call used to reload the element and re-probe unconditionally. The
  // path bar still re-syncs every time (cheap, and the wire label may move);
  // a DELIBERATE pick still goes through onPathChanged/chooseVideoPath
  // unguarded, so re-picking the same file reloads (§7.2's re-pick lesson).
  if (sourceKeyOf(state, state.pathWidget.value) === state.sourceKey) {
    state.path = String(state.pathWidget.value || '').trim()
    updatePathBarText(state)
    return
  }
  onPathChanged(state, state.pathWidget.value)
}

// ---------------------------------------------------------------------------
// Browse picker (FORMAT.md §6.7's "Browse a file server-side") -- trimmed,
// file-mode-only port of `cprb/nodes.js`'s `openPicker` family; see file
// header for the full citation.
// ---------------------------------------------------------------------------

function closePicker(state) {
  document.getElementById(PICKER_OVERLAY_ID)?.remove()
  if (state.pickerKeydownHandler) {
    // Same capture flag as the registration in openPicker(), or this
    // silently fails to detach (same rule as the paste listener below).
    window.removeEventListener('keydown', state.pickerKeydownHandler, { capture: true })
    state.pickerKeydownHandler = null
  }
  state.pickerPathInputEl = null
}

/** Whether *value* is an absolute path in SOME supported OS shape -- the
 * picker's start-dir choice AND paste-a-path's "is this even a path" gate
 * (exported for the Node tests). Deliberately shallow: real validation is
 * the server's (`routes_frame_saver.py`'s `_validate_video_path`). */
export function looksAbsolutePath(value) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) return false
  if (trimmed.startsWith('/')) return true // POSIX
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true // Windows drive, e.g. C:\ or C:/
  if (trimmed.startsWith('\\\\')) return true // UNC, e.g. \\server\share
  return false
}

/**
 * Whether *path* (the widget's CURRENT `video_path` value) should be read
 * as an ANNOTATED INPUT REF -- what the Upload button (or drag-drop) below
 * writes, e.g. `clip.mp4 [input]` -- rather than a literal filesystem PATH
 * (Browse/paste, pre-upload behavior). Mirrors `nodes_frame_saver.py`'s OWN
 * disambiguation bit-for-bit (`_resolve_execution_path`:
 * `Path(value).is_absolute()`) so client and server can never land on
 * different verdicts for the same value: every `video_path` this pack has
 * ever WRITTEN is either empty, or an absolute path (Browse always lists
 * full paths; paste only accepts `looksAbsolutePath` text), so "not
 * absolute" is a safe, unambiguous signal for "this is one of ours,
 * annotated." See file header's "Upload a video" section.
 * @param {string} path
 */
export function isInputRefVideoPath(path) {
  return Boolean(path) && !looksAbsolutePath(path)
}

function dirnameOfServerPath(path) {
  const trimmed = typeof path === 'string' ? path.trim() : ''
  if (!trimmed) return null
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/'
  const idx = trimmed.lastIndexOf(sep)
  if (idx <= 0) return null
  return trimmed.slice(0, idx)
}

/**
 * @param {string} dir
 * @param {string} name
 * @param {string} [sep] - the server-reported `sep` (`fs/list`'s response
 * field) -- preferred when given, since it's authoritative for the machine
 * actually being browsed.
 */
function joinServerPath(dir, name, sep) {
  const separator = sep || (dir.includes('\\') && !dir.includes('/') ? '\\' : '/')
  return dir.endsWith(separator) ? `${dir}${name}` : `${dir}${separator}${name}`
}

function openPicker(state) {
  closePicker(state) // only one picker at a time, ever
  injectStyles()

  const backdrop = el('div', { className: 'epsfs-picker-backdrop', attrs: { id: PICKER_OVERLAY_ID } })
  const dialog = el('div', { className: 'epsfs-picker' })
  backdrop.append(dialog)
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closePicker(state)
  })
  dialog.addEventListener('mousedown', (event) => event.stopPropagation())
  document.body.append(backdrop)

  state.pickerKeydownHandler = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closePicker(state)
    }
  }
  // CAPTURE-phase, deliberately (FORMAT.md §7.5's window-level-listener
  // rule; same reasoning as installPastePathHandler below): the picker
  // path bar's own keydown handler stopPropagation()s every key, so a
  // bubble-phase listener never sees Escape while the input has focus --
  // the state the user is in right after typing a path. closePicker() must
  // remove with the same flag.
  window.addEventListener('keydown', state.pickerKeydownHandler, { capture: true })

  // The navigable area is its own child so the path bar built next (which
  // sits above it, for the picker's whole lifetime) is never wiped out by
  // loadPickerDir()'s replaceChildren() calls.
  const content = el('div', { className: 'epsfs-picker-content' })
  dialog.append(buildPickerPathBar(state, content), content)

  const startDir = looksAbsolutePath(state.path) ? dirnameOfServerPath(state.path) : null
  loadPickerDir(state, content, startDir)
}

function buildPickerPathBar(state, content) {
  const input = el('input', {
    className: 'epsfs-picker-path-input',
    attrs: {
      type: 'text',
      placeholder: String.raw`\\server\share or D:\clips`,
      spellcheck: 'false',
      autocomplete: 'off'
    }
  })
  const goBtn = el('button', {
    className: 'epsfs-btn epsfs-btn-small',
    text: 'Go',
    attrs: { title: 'Go to this path' }
  })

  const goToTypedPath = () => {
    const typed = input.value.trim()
    if (!typed) return
    loadPickerDir(state, content, typed)
  }
  goBtn.addEventListener('click', goToTypedPath)
  input.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.key !== 'Enter') return
    event.preventDefault()
    goToTypedPath()
  })

  state.pickerPathInputEl = input
  return el('div', { className: 'epsfs-picker-pathbar' }, [input, goBtn])
}

async function loadPickerDir(state, content, dir) {
  // A lapped response -- success OR failure -- must not render: the
  // navigation that superseded this one owns the dialog (and the path
  // input renderPickerDialog rewrites). See pickerNavToken's state
  // comment; same guard shape as startProbe's probeToken.
  const navToken = ++state.pickerNavToken
  content.replaceChildren(el('div', { className: 'epsfs-picker-status', text: 'Loading…' }))
  const params = { ext: VIDEO_EXT_PARAM }
  if (dir) params.dir = dir
  let data
  try {
    data = await getJson('/lora_library/fs/list', params)
  } catch (error) {
    if (navToken !== state.pickerNavToken) return // superseded by a later navigation
    content.replaceChildren(
      el('div', {
        className: 'epsfs-picker-header',
        text: frontTruncate(dir || 'Browse'),
        attrs: { title: dir || '' }
      }),
      el('div', {
        className: 'epsfs-picker-status epsfs-picker-error',
        text: `Could not list folder: ${error.message}`
      }),
      buildPickerFooter(state)
    )
    return
  }
  if (navToken !== state.pickerNavToken) return // superseded by a later navigation
  renderPickerDialog(state, content, data)
}

function renderPickerDialog(state, content, data) {
  if (state.pickerPathInputEl) {
    state.pickerPathInputEl.value = data.dir === FS_ROOTS ? '' : data.dir
  }

  const isRootsList = data.dir === FS_ROOTS
  const headerText = isRootsList ? 'Top Level' : data.dir
  const header = el('div', {
    className: 'epsfs-picker-header',
    text: frontTruncate(headerText),
    attrs: { title: headerText }
  })
  const list = el('div', { className: 'epsfs-picker-list' })

  if (data.parent !== null) {
    const upRow = el('div', { className: 'epsfs-picker-row', text: '.. (parent folder)' })
    upRow.addEventListener('click', () => loadPickerDir(state, content, data.parent))
    list.append(upRow)
  }
  for (const dirEntry of data.dirs || []) {
    const row = el('div', {
      className: 'epsfs-picker-row',
      text: isRootsList ? dirEntry.name : `${dirEntry.name}/`
    })
    const target = isRootsList ? dirEntry.path : joinServerPath(data.dir, dirEntry.name, data.sep)
    row.addEventListener('click', () => loadPickerDir(state, content, target))
    list.append(row)
  }
  for (const file of data.files || []) {
    const row = el('div', { className: 'epsfs-picker-row', text: file.name })
    row.addEventListener('click', () => {
      const path = joinServerPath(data.dir, file.name, data.sep)
      closePicker(state)
      chooseVideoPath(state, path)
    })
    list.append(row)
  }
  const hasFiles = (data.files || []).length > 0
  if (data.parent === null && !(data.dirs || []).length && !hasFiles) {
    list.append(el('div', { className: 'epsfs-picker-empty', text: 'No subfolders or video files here.' }))
  }

  content.replaceChildren(header, list, buildPickerFooter(state))
}

function buildPickerFooter(state) {
  const cancelBtn = el('button', { className: 'epsfs-btn epsfs-btn-small', text: 'Cancel' })
  cancelBtn.addEventListener('click', () => closePicker(state))
  return el('div', { className: 'epsfs-picker-footer' }, [cancelBtn])
}

/** Writes the chosen path through the real `video_path` widget (so it
 * serializes/reaches `execute()` exactly like typing it would), then runs
 * the same path-change flow every other trigger uses. */
function chooseVideoPath(state, path) {
  writeWidgetValue(state.pathWidget, state.node, path)
  onPathChanged(state, path)
}

// ---------------------------------------------------------------------------
// Upload a video from the VIEWER's own disk (owner report 2026-09-10) --
// see file header's "Upload a video" section for the full writeup.
// Reimplemented locally rather than imported from image_grid.js -- this
// file's own header already explains why eps_image/*.js siblings duplicate
// this kind of helper by hand.
// ---------------------------------------------------------------------------

/**
 * Lazily creates this node's detached video-file `<input>` (owner report
 * 2026-09-10) -- single-file, unlike `image_grid.js`'s multi-select
 * `ensureFileInput` (this node holds exactly one video). Never appended to
 * the DOM -- a detached `<input type="file">`'s `.click()` still opens the
 * native OS picker in every evergreen browser, so there is no layout to
 * manage and nothing to `.remove()` on cleanup beyond dropping the
 * reference. `accept` narrows the OS dialog to :data:`VIDEO_EXT_PARAM` (a
 * hint only -- the real gate is `isAllowedVideoFile`/the server's own
 * extension check, both reused from/by the paste-a-path pipeline and
 * `nodes_frame_saver.py`'s `_resolve_execution_path`). `value = ''` on
 * change lets re-picking the SAME file re-fire `change`.
 */
function ensureUploadInput(state) {
  if (state.uploadInputEl) return state.uploadInputEl
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = VIDEO_EXT_PARAM
  input.style.display = 'none'
  input.onchange = () => {
    const file = input.files && input.files[0]
    input.value = ''
    if (file) void startUpload(state, file)
  }
  state.uploadInputEl = input
  return input
}

/**
 * *uploaded* (core's `/upload/image` JSON response: `{name, subfolder,
 * type}`) -> the ANNOTATED form `folder_paths.get_annotated_filepath`
 * resolves, e.g. `clip.mp4 [input]` or `shots/clip.mp4 [input]` -- see file
 * header's "Upload a video" section. Written straight into `video_path`
 * (no new widget). `uploadVideoFile` below never SENDS a `subfolder` (so
 * the file lands in the input ROOT, where core's Load Video dropdown looks
 * -- least surprise), so `uploaded.subfolder` is normally empty; the
 * subfolder branch stays here defensively in case that ever changes.
 * @param {{name?: string, subfolder?: string, type?: string}} uploaded
 */
export function annotatedInputRef(uploaded) {
  const name = String(uploaded?.name || '')
  const subfolder = String(uploaded?.subfolder || '')
  const type = String(uploaded?.type || 'input')
  const withSubfolder = subfolder ? `${subfolder}/${name}` : name
  return `${withSubfolder} [${type}]`
}

/**
 * The pre-upload warning shown when *fileSizeBytes* exceeds the server's
 * upload ceiling. *limitBytes* is the REAL ceiling from
 * `fetchServerUploadLimitBytes()` when known -- then this states flatly that
 * the file will likely be refused and names the figure -- or `null`, when it
 * falls back to ComfyUI's DEFAULT (100 MB) and only says it MAY be. It never
 * blocks: the limit may have been raised since the page loaded, and an HTTP
 * 413 (see `oversizeUploadMessage`) is the ground truth.
 * @param {number} fileSizeBytes
 * @param {number | null} [limitBytes]
 */
export function sizeWarningMessage(fileSizeBytes, limitBytes = null) {
  const mb = (fileSizeBytes / (1024 * 1024)).toFixed(0)
  if (Number.isFinite(limitBytes) && limitBytes > 0) {
    return (
      `This video is ${mb} MB, but this ComfyUI server only accepts uploads up ` +
      `to ${Math.round(limitBytes / (1024 * 1024))} MB, so it will likely be ` +
      `refused. ${RAISE_LIMIT_HINT} Trying anyway…`
    )
  }
  return (
    `This file is ${mb} MB — ComfyUI's DEFAULT upload limit is ` +
    `${DEFAULT_MAX_UPLOAD_MB} MB, and this server did not report its own ` +
    `limit, so the upload may be rejected. ${RAISE_LIMIT_HINT} Trying anyway…`
  )
}

/**
 * The loud, instructive message for an HTTP 413 (or an unexplained network
 * failure on a file already over the ceiling -- some setups drop the
 * connection instead of completing a clean 413 for a large-enough overage).
 * Never a silent failure (owner report 2026-09-10: "this makes the
 * component mostly unusable"). Names the server's actual limit when
 * `fetchServerUploadLimitBytes()` could read it, the default otherwise, and
 * both ways to raise it.
 * @param {number | null} [limitBytes]
 */
export function oversizeUploadMessage(limitBytes = null) {
  const limit =
    Number.isFinite(limitBytes) && limitBytes > 0
      ? `this ComfyUI server's ${Math.round(limitBytes / (1024 * 1024))} MB upload limit`
      : `the ComfyUI server's upload limit (default ${DEFAULT_MAX_UPLOAD_MB} MB)`
  return `This video is larger than ${limit} and was refused. ${RAISE_LIMIT_HINT}`
}

/**
 * Uploads *file* to core's `/upload/image` via `XMLHttpRequest` -- NOT
 * `fetch`, which has no upload-progress event at all (file header).
 * *onProgress(fraction)* is called with 0..1 whenever the browser can
 * compute one (`event.lengthComputable`); never called otherwise. Returns
 * `{promise, abort}`: *promise* resolves to core's `{name, subfolder,
 * type}` response on HTTP 2xx, or rejects with an `Error` carrying
 * `.status` (a non-2xx response) or `.cancelled = true` (`abort()` was
 * called) -- mirrors `getJson()`'s `.status` convention above so callers
 * can branch on `error.status === 413`. No `subfolder`/`type` fields are
 * sent -- the upload always lands in the input ROOT (file header).
 * @param {File} file
 * @param {(fraction: number) => void} onProgress
 */
function uploadVideoFile(file, onProgress) {
  const xhr = new XMLHttpRequest()
  const promise = new Promise((resolve, reject) => {
    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return
      try {
        onProgress(event.loaded / event.total)
      } catch (error) {
        warn('upload progress callback threw', error)
      }
    })
    xhr.addEventListener('load', () => {
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // Non-JSON body -- fall through to the status check below.
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data || {})
        return
      }
      const message = (data && data.error) || `upload failed (HTTP ${xhr.status})`
      const error = new Error(message)
      error.status = xhr.status
      reject(error)
    })
    xhr.addEventListener('error', () => reject(new Error('upload failed (network error)')))
    xhr.addEventListener('abort', () => {
      const error = new Error('upload cancelled')
      error.cancelled = true
      reject(error)
    })
    xhr.open('POST', api.apiURL(UPLOAD_ROUTE))
    try {
      // Mirrors api.fetchApi()'s own Comfy-User header (multi-user
      // ComfyUI) -- XHR can't reuse fetchApi() itself (no upload-progress
      // event, file header), so this is the one header it adds that we
      // must add by hand for parity.
      xhr.setRequestHeader('Comfy-User', api.user || '')
    } catch (error) {
      warn('could not set Comfy-User header on upload', error)
    }
    const formData = new FormData()
    formData.append('image', file, file.name)
    xhr.send(formData)
  })
  return { promise, abort: () => xhr.abort() }
}

/**
 * The whole "Upload…" flow for *file* (owner report 2026-09-10) -- shared
 * by the Upload button's picker (`ensureUploadInput`) and drag-and-drop
 * (`installVideoDragAndDrop` below), so both get identical progress/
 * cancel/size-warning/413 handling from ONE implementation. Refuses to
 * start a SECOND concurrent upload for this node (mirrors `image_grid.js`'s
 * `runAddBatch` busy-guard) -- the Upload button itself doubles as Cancel
 * while one is running (`buildPathBar`'s click handler), so a user-visible
 * second click cancels rather than silently queuing; a passive trigger
 * (a drop landing mid-upload) just logs and no-ops instead.
 *
 * On success, routes the uploaded file's ANNOTATED ref
 * (`annotatedInputRef`) through the exact same `chooseVideoPath()` a
 * Browse pick or paste uses -- writes the REAL `video_path` widget (so it
 * serializes/reaches `execute()`, and survives a tab-switch/rebuild
 * exactly like a browsed path always has, FORMAT.md §7.9), then re-derives
 * the preview through `effectiveSource()`'s new input-ref branch.
 * @param {object} state
 * @param {File} file
 */
async function startUpload(state, file) {
  if (state.upload) {
    warn('an upload is already in progress for this node; ignoring the new file')
    return
  }

  // Claim the busy slot BEFORE the first await: reading the server's limit
  // is async, and without this a second click or drop landing in that gap
  // would pass the guard above and start a second upload. Replaced by the
  // real `{ abort }` once the XHR exists; a Cancel pressed before then only
  // clears it -- nothing is in flight yet -- and the check below bails.
  state.upload = {
    abort() {
      state.upload = null
    }
  }
  const reportedLimit = await fetchServerUploadLimitBytes()
  if (!state.upload) return // cancelled while the limit was being read
  const limitBytes = reportedLimit ?? DEFAULT_MAX_UPLOAD_MB * 1024 * 1024
  const oversizeAlready = file.size > limitBytes
  if (oversizeAlready) {
    const warning = sizeWarningMessage(file.size, reportedLimit)
    setPathBarStatus(state, warning, true)
    toast(state.node, 'warn', warning)
  }

  const { promise, abort } = uploadVideoFile(file, (fraction) => {
    setPathBarStatus(state, `Uploading ${file.name}… ${Math.round(fraction * 100)}%`)
  })
  state.upload = { abort }
  if (state.uploadBtn) state.uploadBtn.textContent = 'Cancel'
  if (!oversizeAlready) setPathBarStatus(state, `Uploading ${file.name}…`)

  try {
    const uploaded = await promise
    setPathBarStatus(state, '')
    chooseVideoPath(state, annotatedInputRef(uploaded))
    toast(state.node, 'info', `Uploaded ${file.name}.`)
  } catch (error) {
    if (error?.cancelled) {
      setPathBarStatus(state, 'Upload cancelled.')
    } else if (error?.status === 413 || (!error?.status && oversizeAlready)) {
      const message = oversizeUploadMessage(reportedLimit)
      setPathBarStatus(state, message, true)
      toast(state.node, 'error', message)
    } else {
      const message = error?.message || 'Upload failed.'
      setPathBarStatus(state, message, true)
      toast(state.node, 'error', message)
    }
  } finally {
    state.upload = null
    if (state.uploadBtn) state.uploadBtn.textContent = 'Upload…'
  }
}

/** Whether *e* (`dragover`/`dragenter`) carries an OS file worth
 * remembering this node as the drop target for -- mirrors `image_grid.js`'s
 * `isDraggingFiles`. Real filtering (video extension) happens in
 * `onDragDrop` once actual `File` objects are available -- a `DragEvent`'s
 * `items` don't reliably expose usable MIME types during dragover in every
 * browser. */
function isDraggingVideoFile(e) {
  return (
    Boolean(e?.dataTransfer?.items) &&
    Array.from(e.dataTransfer.items).some((item) => item.kind === 'file')
  )
}

/** *file*'s extension is in the allowlist (`pathExtension`, shared with the
 * paste-a-path pipeline below, so drag/paste/the server can never
 * disagree). */
function isAllowedVideoFile(file) {
  const ext = pathExtension(file?.name || '')
  return Boolean(ext) && VIDEO_EXT_LIST.includes(ext)
}

/**
 * Owner report 2026-09-10: dropping a video file from Finder/Explorer
 * straight onto the node uploads it -- the SAME `startUpload()` the button
 * uses (file header: "reuses step 2 cleanly"), not a second
 * implementation. Only the FIRST allowlisted file in the drop is used
 * (this node holds exactly one video); a drop with none returns `false` so
 * core's own drop handling (e.g. loading a dropped workflow JSON) still
 * runs. This node never had `onDragOver`/`onDragDrop` before, so there is
 * no prior behavior to chain onto -- unlike this file's `onRemoved`/
 * `onConfigure`/`onConnectionsChange` wraps elsewhere, which DO chain.
 */
/**
 * The panel's elements lie OVER the canvas, whose own `dragover` is where the
 * classic design learns which node a file is dropped on; a drop on them
 * reached core with no node and made a new Load Video. Naming the node as the
 * drop bubbles up is what Nodes 2.0's own node component does.
 */
function acceptDropsOver(node, element) {
  element.addEventListener('dragover', (event) => {
    if (isDraggingVideoFile(event)) event.preventDefault() // or no `drop` fires
  })
  element.addEventListener('drop', () => {
    app.dragOverNode = node
  })
}

function installVideoDragAndDrop(state) {
  const node = state.node
  node.onDragOver = isDraggingVideoFile
  node.onDragDrop = (e) => {
    const files = Array.from(e?.dataTransfer?.files || [])
    const file = files.find(isAllowedVideoFile)
    if (!file) return false
    void startUpload(state, file)
    return true
  }
}

// ---------------------------------------------------------------------------
// Paste a path (owner ask 2026-07-21) -- Ctrl/Cmd+V with this node solely
// selected sets `video_path` from the clipboard's TEXT, through the SAME
// `chooseVideoPath()` the Browse rows call. See the file header's "Paste a
// path onto the node" section for the secure-context/gating rationale; the
// text-cleanup + verdict helpers here are PURE and exported so
// `tests/test_frame_saver_paste_js.py` can drive them under Node.
// ---------------------------------------------------------------------------

/** Longest clipboard text still treated as a path candidate -- POSIX
 * PATH_MAX is 4096 and even Windows extended paths stay well under 32k;
 * anything longer is a pasted document, not a path. */
const MAX_PASTED_PATH_LENGTH = 4096

/** The first line of *text* with non-whitespace content, trimmed ('' when
 * there is none). Finder's "Copy as Pathname" with SEVERAL files selected
 * puts one path per line -- this node holds exactly one video, so the
 * first is taken and the rest are ignored. */
function firstNonEmptyLine(text) {
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    const trimmed = line.trim()
    if (trimmed) return trimmed
  }
  return ''
}

/**
 * *text* minus ONE pair of matching wrapping quotes (double or single),
 * trimmed. Windows Explorer's "Copy as path" wraps the path in double
 * quotes; shell-copied paths are often single-quoted. Exactly one pair,
 * never a loop -- a quote character INSIDE a filename must survive, and no
 * OS stacks wrappers.
 * @param {string} text
 */
export function stripWrappingQuotes(text) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).trim()
    }
  }
  return value
}

/**
 * A `file://` URL decoded to the plain filesystem path the SERVER can
 * open; any other *text* is returned unchanged. Copying from a browser's
 * address bar (or some file managers) yields `file:///...` with
 * percent-escapes -- the server's `Path()` needs the real characters.
 * Shapes handled (WHATWG `URL` does the parsing, so the Node tests
 * exercise the browser's own algorithm):
 *   - `file:///Users/e/My%20Videos/a.mp4` -> `/Users/e/My Videos/a.mp4`
 *   - `file:///C:/clips/a.mp4` -> `C:/clips/a.mp4` (drive form; forward
 *     slashes kept -- Python's `Path` accepts them on Windows)
 *   - `file://localhost/Users/e/a.mp4` -> `/Users/e/a.mp4`
 *   - `file://nas/share/a.mp4` -> `\\nas\share\a.mp4` (a real host maps
 *     to a UNC path, backslashed for Windows)
 * A malformed percent-escape keeps the raw pathname (decode fails soft);
 * an unparseable URL returns *text* unchanged -- it then simply fails
 * `looksAbsolutePath` and the paste is ignored.
 * @param {string} text
 */
export function fileUrlToPath(text) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!/^file:\/\//i.test(value)) return value
  let url
  try {
    url = new URL(value)
  } catch {
    return value
  }
  let pathname = url.pathname
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // Malformed %-sequence in a real filename -- keep the raw pathname.
  }
  const host = url.hostname
  if (host && host.toLowerCase() !== 'localhost') {
    return `\\\\${host}${pathname.replace(/\//g, '\\')}`
  }
  if (/^\/[A-Za-z]:/.test(pathname)) return pathname.slice(1)
  return pathname
}

/**
 * Clipboard text -> the path candidate it carries ('' when it holds none):
 * first non-empty line, one pair of wrapping quotes stripped, `file://`
 * decoded, trimmed. Judging the result (absolute? video?) is
 * `evaluatePastedText`'s job -- this only normalizes what the OS put on
 * the clipboard.
 * @param {string} text
 */
export function cleanPastedVideoPath(text) {
  return fileUrlToPath(stripWrappingQuotes(firstNonEmptyLine(text))).trim()
}

/**
 * *path*'s lowercased dot-extension ('' when it has none) -- mirrors
 * Python `Path.suffix`'s semantics (last dot of the LAST component; a
 * leading dot (`.hidden`) or trailing dot (`name.`) is NO extension) so
 * the early client check below and `routes_frame_saver.py`'s
 * `_validate_video_path` reach the same verdict on the same path.
 * @param {string} path
 */
export function pathExtension(path) {
  const value = typeof path === 'string' ? path : ''
  const segments = value.split(/[\\/]/)
  const base = segments[segments.length - 1] || ''
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx >= base.length - 1) return ''
  return base.slice(idx).toLowerCase()
}

/**
 * The paste handler's whole decision, as data (pure -- the Node tests
 * drive this exact function):
 *   - `{action: 'ignore', path: ''}` -- not path-shaped (empty, relative,
 *     prose, workflow JSON, over-long): do NOT consume the event, so
 *     core's own paste pipeline still sees it untouched.
 *   - `{action: 'reject', path, reason}` -- an absolute path whose
 *     extension the video allowlist (and therefore the server, kept in
 *     lockstep -- :data:`VIDEO_EXT_LIST`) is guaranteed to refuse:
 *     consume + surface *reason*, but leave the currently-loaded path
 *     UNTOUCHED rather than clobbering a working video with a
 *     guaranteed-to-fail one.
 *   - `{action: 'accept', path}` -- an absolute path with an allowlisted
 *     extension, or with NO extension at all (deliberately not judged
 *     client-side: the probe route stays the real validator, its error
 *     landing on the path bar exactly as for a Browse pick).
 * @param {string} text
 */
export function evaluatePastedText(text) {
  const path = cleanPastedVideoPath(text)
  if (!path || path.length > MAX_PASTED_PATH_LENGTH || !looksAbsolutePath(path)) {
    return { action: 'ignore', path: '' }
  }
  const ext = pathExtension(path)
  if (ext && !VIDEO_EXT_LIST.includes(ext)) {
    return {
      action: 'reject',
      path,
      reason: `Not a video file (${ext}) — allowed: ${VIDEO_EXT_LIST.join(', ')}`
    }
  }
  return { action: 'accept', path }
}

/**
 * True when *element* is a text-entry surface whose paste must be left
 * alone -- any `<input>`/`<textarea>`/`<select>` (conservatively including
 * non-text input types) or anything contenteditable. Duck-typed on
 * `tagName`/`isContentEditable` rather than instanceof so it stays pure
 * (Node-testable) and works across realms.
 * @param {object|null} element
 */
export function isTextEntryElement(element) {
  if (!element) return false
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return element.isContentEditable === true
}

/**
 * True when *node* is the ONLY node currently selected on the canvas --
 * `app.canvas.selected_nodes` is litegraph's live id->node selection map
 * (the same `app.canvas` access `resolution.js`/`switcher.js` already
 * use). With 2+ nodes selected the paste target would be ambiguous, so
 * nothing acts. Fails CLOSED (no canvas / unexpected shape reads as
 * not-selected): a paste that silently no-ops beats one that hijacks text
 * meant for something else.
 */
function isSoleSelectedNode(node) {
  const selected = app.canvas?.selected_nodes
  if (!selected || typeof selected !== 'object') return false
  const nodes = Object.values(selected)
  return nodes.length === 1 && nodes[0] === node
}

/**
 * The per-instance document `paste` listener (file header, "Paste a path
 * onto the node"). Reads `event.clipboardData` -- the DOM paste event's
 * payload, available on INSECURE contexts (the owner's Mac viewing the PC
 * over plain http) where `navigator.clipboard.readText()` simply does not
 * exist -- and only ever CONSUMES the event (preventDefault +
 * stopImmediatePropagation, which the capture-phase registration lets run
 * ahead of core's bubble-phase `usePaste` listener) once the text is
 * judged path-shaped for THIS solely-selected node with no text field
 * focused. Never throws -- a paste handler must not break the document's
 * dispatch (pack fail-soft posture).
 */
function onPastePathEvent(state, event) {
  try {
    if (!isSoleSelectedNode(state.node)) return
    if (isTextEntryElement(event.target) || isTextEntryElement(document.activeElement)) return
    const text = event.clipboardData ? event.clipboardData.getData('text') : ''
    const verdict = evaluatePastedText(text)
    if (verdict.action === 'ignore') return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (verdict.action === 'reject') {
      setPathBarStatus(state, verdict.reason, true)
      toast(state.node, 'warn', verdict.reason)
      return
    }
    // Same code path as a Browse pick -- writes the widget, probes,
    // (re)loads the <video>, updates the counter. A remote viewer gets
    // refreshVideoSource's existing isLocal short-circuit (host-only
    // overlay, no probe attempt -- Run still works, the SERVER reads it).
    chooseVideoPath(state, verdict.path)
  } catch (error) {
    warn('paste-a-path handler failed', error)
  }
}

/** Registers *state*'s document-level paste listener. Capture-phase on
 * purpose: core's `usePaste` listener is bubble-phase on this same
 * document and registered earlier (app boot precedes node attach), so
 * capture is the one registration that still lets a CONSUMED path-shaped
 * paste preempt it; an ignored paste propagates exactly as if this
 * listener didn't exist. */
function installPastePathHandler(state) {
  state.pasteHandler = (event) => onPastePathEvent(state, event)
  document.addEventListener('paste', state.pasteHandler, true)
}

/** Runs *fn* one tick later, and only if *node* is in a graph by then. Server
 * work started from attach()/onConfigure must not run for a litegraph
 * `clone()` ghost (Ctrl+C / Alt-drag), which never joins a graph. A one-tick
 * defer is needed because core runs node.configure() BEFORE graph.add(), so
 * `node.graph` is still null inside onConfigure for real nodes too. */
function afterTickIfInGraph(node, fn) {
  setTimeout(() => {
    if (node.graph) fn()
  }, 0)
}

/** Registers the window-blur and document-paste listeners, once, and only
 * for a node that is in a graph: a litegraph `clone()` ghost (Ctrl+C /
 * Alt-drag) runs attach() but never joins a graph and never gets onRemoved,
 * so listeners registered for it would leak for the page's life. Real nodes
 * reach this from the chained onAdded (nodeCreated precedes graph.add) or,
 * when already in a graph at attach(), directly. */
function installGlobalListeners(state) {
  if (state.globalListenersInstalled) return
  state.globalListenersInstalled = true
  window.addEventListener('blur', state.windowBlurHandler)
  installPastePathHandler(state)
}

function wireGlobalListenersOnAdded(state) {
  const node = state.node
  if (node.graph) {
    installGlobalListeners(state)
    return
  }
  chainHook(
    node,
    'onAdded',
    function () {
      installGlobalListeners(state)
    },
    { warn, label: 'global listener install', onOriginalThrow: 'log' }
  )
}

/** Removes the paste listener (same capture flag -- removal must match
 * registration). Called from wireNodeCleanup's onRemoved wrap, so a
 * deleted node never leaks a document-level listener. */
function removePastePathHandler(state) {
  if (!state.pasteHandler) return
  document.removeEventListener('paste', state.pasteHandler, true)
  state.pasteHandler = null
}

// ---------------------------------------------------------------------------
// Node lifecycle
// ---------------------------------------------------------------------------

function wireNodeCleanup(state) {
  const node = state.node
  chainHook(
    node,
    'onRemoved',
    function () {
      closePicker(state)
      removePastePathHandler(state)
      // Owner report 2026-09-10: a node deleted mid-upload must not leave
      // an XHR running that later calls back into (or toasts on behalf
      // of) a node that no longer exists.
      if (state.upload) {
        try {
          state.upload.abort()
        } catch (error) {
          warn('in-flight upload abort failed during teardown', error)
        }
        state.upload = null
      }
      // Force-stop any in-flight hold-repeat before tearing down the window
      // listener that would otherwise do it (file header's "press-and-hold"
      // section) -- a node deleted mid-hold must never leave a repeat
      // interval running against widgets that are about to be gone.
      for (const stop of state.stepRepeaters) stop()
      if (state.windowBlurHandler) {
        window.removeEventListener('blur', state.windowBlurHandler)
        state.windowBlurHandler = null
      }
      nodeStates.delete(node)
    },
    { warn, label: 'frame_saver teardown', onOriginalThrow: 'log' }
  )
}

/** Undo/redo re-applies a node's prior serialized state via
 * `LGraphNode.configure()` directly -- it does NOT recreate the node
 * instance, so `nodeCreated`/`attach()` never runs again for it (see file
 * header's citation of `eps_image/image_grid.js`'s identical finding for its
 * own uuid dedup). Wrapping `onConfigure` here is the belt-and-suspenders
 * third resync path alongside the deferred `attach()` call and
 * `loadedGraphNode()` below -- all three landing on the same idempotent
 * `fullResync()`. */
function wireConfigureResync(state) {
  const node = state.node
  // v0.68.1: configure() replays onConnectionsChange once per saved input
  // AND output link (LGraphNode.ts configure) -- flag the window so the
  // wrap in attach() skips those; onConfigure (configure's last act) then
  // runs the ONE resync. switcher.js wireImageInputGrowth's exact idiom.
  const originalConfigure = node.configure
  node.configure = function (...args) {
    state.restoring = true
    try {
      return originalConfigure.apply(this, args)
    } finally {
      state.restoring = false
    }
  }
  chainHook(
    node,
    'onConfigure',
    function () {
      afterTickIfInGraph(node, () => {
        try {
          fullResync(state)
        } catch (error) {
          warn('post-configure resync failed', error)
        }
      })
    },
    { warn, label: 'post-configure resync scheduling' }
  )
}

// ---------------------------------------------------------------------------
// Public entry points (called from web/eps_image.js)
// ---------------------------------------------------------------------------

/** EPSFrameSaver is a real backend node (no frontend-only type registration
 * needed) -- everything here is per-instance, done in attach(). Kept as an
 * export because eps_image.js calls it unconditionally. */
export function init() {}

/** Per-node-instance attach; no-op unless *node* is an EPSFrameSaver. */
export function attach(node) {
  try {
    if (!node) return
    if (nodeClassOf(node) !== CLASS_ID) return
    if (nodeStates.has(node)) return
    if (typeof node.addDOMWidget !== 'function') {
      warn('this ComfyUI frontend has no addDOMWidget; frame_saver player not attached')
      return
    }

    const pathWidget = findWidget(node, PATH_WIDGET_NAME)
    const frameWidget = findWidget(node, FRAME_WIDGET_NAME)
    if (!pathWidget || !frameWidget) {
      warn('EPSFrameSaver node is missing its video_path/frame widgets; player not attached')
      return
    }

    const state = createState(node, pathWidget, frameWidget)
    nodeStates.set(node, state)

    buildUi(state)
    hideWidget(node, pathWidget)
    hideWidget(node, frameWidget)
    wireNodeCleanup(state)
    wireConfigureResync(state)
    // §6.7 v0.60.0: (un)wiring the `video` input changes the whole source
    // story -- re-derive through the same fullResync every restore hook
    // uses. Chained through chainHook; fires in BOTH
    // renderers (a node hook, not a canvas one).
    chainHook(
      node,
      'onConnectionsChange',
      function () {
        // v0.68.1: not during configure()'s per-link replay -- see
        // wireConfigureResync; fullResync's own source-key compare makes
        // the live calls (including output-side rewires) reload-free.
        if (!state.restoring) fullResync(state)
      },
      { warn, label: 'wire-change resync', onOriginalThrow: 'log' }
    )
    // After wireNodeCleanup on purpose: the removal wrap exists before the
    // window/document listeners do, so there is no window where a torn-down
    // node could leak them.
    wireGlobalListenersOnAdded(state)
    // Owner report 2026-09-10: dropping a video file onto the node uploads
    // it -- the same startUpload() the Upload button uses (file header).
    installVideoDragAndDrop(state)
    // Warm the upload-limit cache so the first Upload/drop rarely waits
    // on it (never rejects; the result is unused here).
    // Deferred one tick and graph-gated (afterTickIfInGraph): a clone()
    // ghost must not touch the server.
    afterTickIfInGraph(node, () => {
      fetchServerUploadLimitBytes()
      refreshGating(state).catch((error) => warn('initial config load failed', error))
      // See file header's "Post-configure() resync" section for why the
      // initial resync can't run synchronously here.
      try {
        fullResync(state)
      } catch (error) {
        warn('deferred initial resync failed', error)
      }
    })
  } catch (error) {
    warn('attach failed', error)
  }
}

/** Fires once per node, AFTER a whole saved workflow has finished loading
 * (every node's widgets already restored) -- the cross-workflow-load resync
 * path; see file header. No-op unless *node* was actually attached. */
export function loadedGraphNode(node) {
  try {
    if (!node) return
    const state = nodeStates.get(node)
    if (!state) return
    fullResync(state)
  } catch (error) {
    warn('loadedGraphNode resync failed', error)
  }
}
