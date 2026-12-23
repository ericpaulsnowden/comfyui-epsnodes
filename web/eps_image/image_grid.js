/**
 * @file EPS Image Grid frontend (FORMAT.md §6.6). Exports the `init()`/
 * `attach(node)`/`loadedGraphNode(node)` hooks `web/eps_image.js` calls;
 * each no-ops for every node type other than `EPSImageGrid`.
 *
 * M1: identity/dedup for the hidden `grid_uuid` widget, and a `Clear`
 * button. ORIGINALLY (M1) the thumbnail grid was free from ComfyUI core —
 * the backend returned `{"ui": {"images": [...whole buffer...]}}` on every
 * Run, which core turned into `node.imgs` unconditionally (no different for
 * an `OUTPUT_NODE` than for `SaveImage`/`PreviewImage`) — because that
 * response always carried the COMPLETE current buffer, core's own ordinary
 * replace-per-run handling was all it took to make the grid look like it
 * was growing across separate Runs.
 *
 * **This stopped being true 2026-07-22** (see the dated section below,
 * "Execution-complete refresh") — the backend now reports only what THIS
 * Run actually appended (nothing at all for an Emit Run), so the grid is no
 * longer free: this file now owns keeping it in sync, via its own explicit
 * refresh triggered off this node's execution-complete signal.
 *
 * M2: copy OUT (OS clipboard + ComfyUI clipspace) and paste IN (Ctrl+V adds
 * to the buffer).
 *
 * ---- Copy OUT is entirely free from core — verified against the actual
 * installed frontend source, not assumed ----
 *
 * `docs/FORMAT.md` §6.6 describes wiring "Copy image (clipboard)" / "Copy
 * (Clipspace)" as right-click menu items. Reading the exact ComfyUI
 * checkout this pack is built against (`ComfyUI_frontend/src/services/
 * litegraphService.ts` `addNodeContextMenuHandler`, which every node class
 * gets via the SAME generic registration path custom node defs go through
 * -- not a core-only allowlist) shows `LGraphNode.prototype.
 * getExtraMenuOptions` already adds, for ANY node:
 *   - "Copy Image" (OS clipboard: canvas -> `toBlob('image/png')` ->
 *     `navigator.clipboard.write([ClipboardItem])`, feature-detected on
 *     `window.ClipboardItem` and gated on `this.imgs` + a selected/hovered
 *     image) -- the EXACT mechanism FORMAT.md §6.6 names.
 *   - "Copy (Clipspace)" (`ComfyApp.copyToClipspace`, `scripts/app.ts`) --
 *     UNCONDITIONAL, not even gated on `this.imgs`.
 *   - "Paste (Clipspace)" (`ComfyApp.pasteFromClipspace`) -- shown whenever
 *     `ComfyApp.clipspace != null` (something has been copied by ANY node).
 *   - "Open Image" / "Save Image" (same `this.imgs` gate as Copy Image).
 * The Vue "More Options" popover surfaces equivalent items independently
 * (`composables/graph/useImageMenuOptions.ts` `getImageMenuOptions`, wired
 * from `useMoreOptionsMenu.ts` for any `hasImageNode` selection). Both
 * surfaces key off `node.imgs` (which core already populates for us every
 * Run, M1) -- there is nothing to build here; the file's own job is to
 * click-and-confirm these actually render for `EPSImageGrid`, which
 * `imageIndex` (set by clicking a cell in the free grid pager) already
 * targets at the specific cell the user selected.
 *
 * **This stopped being entirely true 2026-09-09** (owner report: grid-view
 * "Copy (Clipspace)" and focused-view "Copy (Clipspace)" produced
 * different-size images for the same frame). Root cause: `node.imgs` is
 * 256px THUMBNAILS everywhere except the one focused tile (the M2 perf win
 * documented at `thumbUrlForRef` below), and `copyToClipspace` copies
 * `.src` VERBATIM. `installClipspaceCopyFullRes` (search below) wraps that
 * one static function to force every tile full-res for the duration of the
 * copy, then restores the thumbnails -- see its own block comment for the
 * full writeup. Still nothing needed for "Copy Image" (OS clipboard) or
 * "Paste (Clipspace)": both already read straight off `fullResImageUrl`
 * (this file's own menu item) or off whatever `copyToClipspace` just wrote.
 *
 * ---- Paste IN needs real code — `node.pasteFiles` ----
 *
 * There's no free equivalent for "add an image to this specific node's
 * durable buffer" (core's paste only ever replaces a node's in-memory
 * `imgs`/widget value, per `ComfyApp.pasteFromClipspace` above -- it never
 * calls any of our routes). FORMAT.md §6.6: "Ctrl+V on the selected node
 * uploads the pasted image (`POST /upload/image`) and appends it (`POST
 * /eps_image_grid/add`)". The real Ctrl+V dispatch (`composables/
 * usePaste.ts`'s global `document` "paste" listener) only routes pasted
 * image data to the SELECTED node when `isImageNode(node)` is true
 * (`utils/litegraphUtil.ts`: `previewMediaType === 'image' || (!video &&
 * imgs.length)`) -- otherwise it creates a brand-new `LoadImage` node
 * instead. Setting `node.previewMediaType = 'image'` in `attach()` (a
 * documented, typed node property other core code already sets this same
 * way for its own image-preview nodes, `composables/node/useNodeImage.ts`)
 * makes that true EVEN ON A STILL-EMPTY BUFFER (where `imgs.length` alone
 * would be falsy) -- the exact case that matters for "paste something
 * before you've ever Collected anything". Once routed, `usePaste.ts` calls
 * `node.pasteFiles?.(files)` (via `pasteItemsOnNode`); the SAME free
 * "Paste Image" menu item mentioned above (`useImageMenuOptions.ts`'s
 * `canPasteImage`, gated on `typeof node.pasteFiles === 'function'`) reads
 * the OS clipboard directly and calls the exact same function -- so
 * installing `pasteFiles` here (`installPasteFiles()` below) wires BOTH
 * the keyboard and the explicit menu path at once.
 *
 * `pasteFiles`/`useNodePaste`/`useNodeImageUpload` are themselves Vue
 * composables living in the app's own bundle (no stable import path for a
 * plain extension script), so the upload (`POST /upload/image`, core's
 * route) and the `/eps_image_grid/add` call are reimplemented directly
 * here rather than imported -- same shapes, verified against
 * `composables/node/useNodeImageUpload.ts`'s `uploadFile` for the request,
 * and `server.py`'s `image_upload` for the `{name,subfolder,type}`
 * response this hands straight to `/add`.
 *
 * ---- 0.28.1 / clipboard-API sensitivity ----
 *
 * Copy OUT (above) is core's own code, already feature-detected there
 * (`typeof window.ClipboardItem === 'undefined'` short-circuits `Copy
 * Image` to a no-op rather than throwing). Paste IN here uses the native
 * DOM `"paste"` event's `clipboardData` -- NOT `navigator.clipboard.read()`
 * -- so it needs no permission prompt and works the same across browsers
 * that support the clipboard event at all; the "Paste Image" MENU item
 * (free, core's) is the one path that does call `navigator.clipboard.read()`
 * and could differ across browsers/frontend versions. All of the above was
 * verified against this rig's installed `comfyui-frontend-package` 1.45.21
 * source, not the owner's actual ComfyUI 0.28.1 -- re-verify live if
 * anything here doesn't match.
 *
 * ---- Per-node identity + dedup (FORMAT.md §6.6) ----
 *
 * `grid_uuid` is a HIDDEN (`.hidden = true`, the same trick FORMAT.md §7.2
 * uses for the Prompt Notebook's `file` widget, and this pack's own
 * `nodes_switcher.py` `toggles` widget) but genuinely serialized STRING
 * widget — it has to reach the Python backend (which keys the on-disk
 * buffer by it), and `node.properties` alone never does that (properties
 * round-trip through save/reload but are never sent in a queued `/prompt`).
 * So this file keeps BOTH a `node.properties.uuid` copy (for our own
 * bookkeeping/dedup reads) and the widget's value (what execute() actually
 * sees) in lockstep.
 *
 * The dedup problem: litegraph only self-heals a node's own NUMERIC `.id`
 * on copy/paste and cross-workflow load — it happily restores an arbitrary
 * serialized property or widget value VERBATIM, uuid included. So a paste,
 * or opening a second saved workflow that already has a live node using the
 * same uuid, produces two nodes pointing at ONE buffer unless something
 * notices and re-mints one of them. Two hooks cover the two ways that
 * happens, confirmed against the exact ComfyUI checkout/`comfyui-frontend-
 * package` build this was built and verified against:
 *
 * 1. **`nodeCreated` (this file's `attach()`), deferred one tick** — the
 *    paste path. Litegraph creates the new node instance FIRST (firing
 *    `nodeCreated` synchronously, before any serialized data is applied),
 *    THEN calls `node.configure(clipboardData)` to restore the pasted
 *    node's widgets/properties — including the SAME `grid_uuid` the
 *    original has, which is the actual moment the collision is created.
 *    Checking synchronously inside `attach()` would only ever see the
 *    still-empty, just-constructed default; `setTimeout(fn, 0)` runs after
 *    that same-tick `configure()` call has already restored the real
 *    (possibly colliding) value, matching this pack's own already-verified
 *    finding for property restore timing (`eps_image/resolution.js`'s
 *    header: "`nodeCreated` ... always runs BEFORE `LGraphNode.configure()`
 *    for a saved workflow ... confirmed live and in `LGraphNode.ts`").
 *
 * 2. **`loadedGraphNode` (this file's `loadedGraphNode()`)** — the
 *    cross-workflow-load path (opening/dragging in a saved workflow).
 *    Verified directly against the installed `comfyui-frontend-package`'s
 *    bundled `dialogService-*.js`: after the WHOLE graph's own `configure()`
 *    call finishes (every node's widgets/properties already restored to
 *    their saved values), a SEPARATE traversal fires this hook once per
 *    node — `br(this.rootGraph, e => { ...; useExtensionService()
 *    .invokeExtensions("loadedGraphNode", e) })`. Since every sibling node
 *    is already fully configured by the time ANY node's `loadedGraphNode`
 *    fires, the collision check here runs synchronously against the whole
 *    graph, no deferral needed. This does NOT fire for a same-session paste
 *    (that never runs the whole-graph configure pass) — hence hook 1 above
 *    still being needed separately.
 *
 * Both funnel through the same idempotent `ensureUniqueUuid()`: a valid,
 * non-colliding uuid is left untouched; an empty/invalid one (first create)
 * or one that collides with a live sibling gets a fresh
 * `crypto.randomUUID()`, written to the widget's `.value` directly (that's
 * what actually persists/serializes -- confirmed live: a widget's
 * `.callback` is a NOTIFICATION hook, not a setter, so calling it alone
 * without also assigning `.value` leaves the old value in place) and then
 * ALSO through its `.callback`, if any, so anything else observing
 * widget-value changes sees it too. Since the 2026-07-20 fixes below,
 * `ensureUniqueUuid()` is `async`: the COLLISION branch (a genuine
 * live-sibling duplicate) additionally clones the OLD uuid's buffer into
 * the fresh one before returning; the first-create branch (empty/invalid
 * uuid, nothing to clone) still just mints and returns.
 *
 * ---- Bug fixes 2026-07-20: display-on-load + copy independence ----
 *
 * Two distinct owner reports, both rooted in the same fact: `node.imgs`
 * (what core's free thumbnail grid actually draws, M1) is populated ONLY by
 * a Run's `{"ui":{"images":[...]}}` response or the M2 paste-add path --
 * it is never serialized with the node, and NOTHING previously re-read the
 * on-disk buffer on load. So a reloaded, pasted, or undone node showed an
 * EMPTY grid until the next Run, even though the buffer was intact on disk
 * the whole time.
 *
 * 1. **"I copy-pasted the grid node from one workflow to a second workflow
 *    and the images didn't travel."** Two separate causes:
 *    - Display: opening a second workflow is exactly the `loadedGraphNode`
 *      path above -- it fixed the uuid but never told the canvas to show
 *      anything.
 *    - True in-graph duplicates (paste within the SAME graph, hook 1's
 *      collision branch): `ensureUniqueUuid()` minted a fresh uuid for the
 *      duplicate but never copied the source's buffer, so the fresh uuid
 *      pointed at a genuinely empty folder even after a display refresh.
 *      Fixed by cloning: `POST /eps_image_grid/clone {from: oldUuid, to:
 *      newUuid}` (`store.clone_buffer`) right after minting, so the
 *      duplicate gets its own independent copy of the images -- verified
 *      independent both ways (Clearing the original leaves the copy's
 *      images intact, and vice versa).
 * 2. **"I copied an image out of the grid into another node, then pressed
 *    undo a few times -- the grid cleared itself and the images never came
 *    back."** Undo/redo re-applies a node's PRIOR serialized state through
 *    `LGraphNode.configure()` directly -- it does NOT recreate the node
 *    instance, so `nodeCreated`/`attach()` never runs again. `node.imgs`
 *    was never part of that serialized state either way, so undo left
 *    whatever `node.imgs` happened to hold at that moment (frequently
 *    nothing) on screen -- looking exactly like the buffer itself had been
 *    wiped, when it was untouched on disk the entire time.
 *
 * The fix for both is the same primitive, `refreshFromBuffer(node)` (`GET
 * /eps_image_grid/list?uuid=` -> `setNodeImagesFromRefs`), called from
 * every place a node's uuid can become "the one to display" without a Run
 * ever happening: the deferred `nodeCreated` tail in `attach()` (after
 * `ensureUniqueUuid` settles, so it fetches the correct, possibly-just-
 * cloned uuid), `loadedGraphNode()` (after its own dedup call), and a
 * wrapped `onConfigure` (installed once per node, guarded by
 * `node.__epsGridConfigureWrapped` -- this is the undo fix, since
 * `onConfigure` is the one hook that fires on undo/redo without `attach()`
 * running first). Every one of these fails soft (a missing route on an
 * older backend, a network hiccup, or a not-yet-valid uuid all just leave
 * today's display untouched) -- this is pure ADDITIONAL visibility into a
 * buffer that was already safe, never a new way to lose data.
 *
 * ---- Identity is STABLE; refresh is CHEAP (fix 2026-07-21, owner-reported
 * regressions from the block above) ----
 *
 * The 2026-07-20 fix above was too aggressive. `loadGraphData` on this
 * frontend (`scripts/app.ts`) rebuilds the ENTIRE node list on every whole-
 * graph load -- initial open, undo/redo (`changeTracker.ts`'s `undo()`/
 * `redo()` both call `app.loadGraphData()`), and tab switch all go through
 * it (confirmed live against this rig's `comfyui-frontend-package` 1.45.21).
 * Each rebuild wipes `LGraph._nodes` and creates FRESH node object instances
 * for every serialized node, even ones whose data never changed. If a SECOND
 * rebuild starts before an EARLIER one's deferred `attach()` dedup check
 * (the `setTimeout(fn, 0)` below) has fired -- trivially reproduced live by
 * firing a few overlapping `app.loadGraphData()` calls without awaiting each
 * one, which is exactly what rapid repeated Ctrl+Z or fast tab-switching can
 * do -- a stale, about-to-be-discarded node instance and the fresh,
 * currently-displayed one briefly coexist in `app.graph._nodes` sharing the
 * SAME uuid. `ensureUniqueUuid()`'s collision check couldn't tell "a
 * genuine in-graph duplicate" apart from "the same logical node, mid-
 * rebuild, momentarily double-represented" -- so it fired the same
 * remint+clone either way, on nodes that were never actually duplicated.
 * Verified live: a single 13-image grid, reloaded a handful of times
 * without waiting for each to settle, logs multiple spurious "collided with
 * a live sibling" mints and clones -- harmless orphan buffers when the
 * CURRENT node happens to settle back onto the original uuid, but nothing
 * guaranteed that; the owner's report ("13 -> 4", thumbnails vanishing) is
 * this same race landing less kindly.
 *
 * The fix distinguishes the two cases with `app.configuringGraph`
 * (`scripts/app.ts`): a private counter incremented for the exact duration
 * of `LGraph.prototype.configure()`, which every whole-graph rebuild above
 * runs through. Confirmed LIVE against this rig's installed frontend by
 * instrumenting the pack's own registered extension hooks directly (not
 * just timing theory): our `nodeCreated` hook (`attach()` below) and a
 * wrapped `LGraphNode.prototype.configure` (what the `onConfigure` wrap
 * below observes) both read `app.configuringGraph === true` while a whole-
 * graph load/undo/redo/tab-switch is rebuilding nodes; a genuine paste/
 * clone (`LiteGraph.createNode()` + a LONE `node.configure()`, never
 * wrapped by the graph-level flag) reads `false` at both points.
 * `loadedGraphNode()` itself always observes `false` (it fires only AFTER
 * `rootGraph.configure()` has already returned) -- but it ONLY EVER fires
 * from within that same whole-graph rebuild in the first place (confirmed
 * live: never for a same-session paste), so its own invocation already IS
 * the "don't mint" signal, no flag needed there.
 *
 * `isGraphConfiguring()` below reads that flag; `attach()` captures it
 * SYNCHRONOUSLY at `nodeCreated` time (before deferring) rather than
 * re-reading it inside the deferred callback, because `LGraph.configure()`
 * is fully synchronous and reliably finishes -- flag back to `false` --
 * before any `setTimeout(fn, 0)` macrotask gets a turn. `ensureUniqueUuid()`
 * now takes an explicit `allowCollisionMint` flag: when false (this check
 * is running as part of a load/undo/configure pass), a valid uuid that
 * "collides" is left COMPLETELY untouched -- no remint, no clone, no
 * buffer-repointing side effect -- because the saved uuid is authoritative
 * there and the apparent collision is transient rebuild noise, never a real
 * duplicate. An actually invalid/empty uuid (a hand-edited or corrupted
 * workflow) still self-heals to a fresh one even during a load -- there is
 * no buffer to protect for a uuid that was never valid. `loadedGraphNode()`
 * always passes `allowCollisionMint: false` unconditionally, both because it
 * can't be true (see above) and as defense-in-depth if that ever changes.
 * Only a genuine interactive duplicate detected OUTSIDE any configure pass
 * (`attach()` when `isGraphConfiguring()` read false at creation time) still
 * mints + clones, preserving the 2026-07-20 "copy carries the images"
 * behavior for the case it actually describes.
 *
 * **0.28.1 risk:** `app.configuringGraph` is an internal flag (its own
 * comment in `scripts/app.ts` calls it exactly that) -- not documented
 * public extension API -- and its presence/behavior on the frontend build
 * ComfyUI 0.28.1 actually pins has NOT been independently verified (this rig
 * runs `comfyui-frontend-package` 1.45.21). `isGraphConfiguring()` reads it
 * via a plain property access and coerces with `Boolean(...)`, so a
 * frontend build where the property is simply absent degrades to `false`
 * (fails OPEN to the pre-2026-07-21 remint-on-collision behavior for that
 * one check) rather than throwing -- never worse than before 2026-07-21,
 * but re-verify live on 0.28.1 if this specific guard doesn't hold there.
 *
 * Separately, CHEAP: `refreshFromBuffer()` was being triggered up to THREE
 * times per node per load (the deferred `attach()` tail, `loadedGraphNode`,
 * and `onConfigure` each fire once for the very same settle) -- confirmed
 * live via the network log. `scheduleRefresh()` below is the single funnel
 * every call site now goes through: concurrent calls for the same node
 * coalesce onto one in-flight fetch, and a call arriving just after one
 * already settled is skipped outright (nothing changed in the meantime).
 * The `onConfigure` wrap additionally skips scheduling entirely while
 * `isGraphConfiguring()` is true, since `loadedGraphNode` is about to (or
 * just did) cover the exact same settle -- it still refreshes for a
 * standalone per-node `configure()` outside a load pass (a paste/clone
 * restore), the one case nothing else reaches. `setNodeImagesFromRefs()`
 * also no longer focuses the last image after a refresh or a paste-add --
 * it sets `imageIndex = null` (core's own "show the grid" sentinel) per
 * FORMAT.md §6.6, fixing the "paste shows one image, no way back to the
 * grid until you switch tabs" report; `setDirtyCanvas` still repaints
 * immediately, no tab round-trip required.
 *
 * ---- Mac-only fixes 2026-07-21: Copy Image (insecure context) +
 * late-image repaint ----
 *
 * Two more owner reports, both reproducible ONLY on Eric's Mac. Ground
 * truth for both: ComfyUI runs on Eric's Windows PC; the Mac reaches it
 * over the LAN at `http://<pc-ip>:8188` -- plain http, never `localhost` --
 * so `window.isSecureContext` is `false` there. Both machines load the
 * exact SAME frontend build (served by the PC), so a PC-vs-Mac difference
 * can only come from the browser/network, never from different code.
 * Neither fix below could be driven live from this session -- the shared
 * verification rig is localhost-only on a different frontend build, so it
 * cannot reproduce either bug by construction -- both need Eric's actual
 * Mac to confirm.
 *
 * 1. **"On the Mac I only see Copy (Clipspace), not Copy Image."**
 *    Mechanism confirmed against frontend SOURCE, not guessed (see
 *    `canUseOsClipboardImage`'s docstring below for exact file/line
 *    citations): core's "Copy Image" menu item feature-detects
 *    `window.ClipboardItem` and silently omits itself when that's
 *    `undefined` -- which the Clipboard API spec makes true for ANY
 *    insecure context, not just a broken/old browser. "Copy (Clipspace)"
 *    has no such gate (it never touches the Clipboard API, only internal
 *    `node.imgs` bookkeeping), so it alone survives -- exactly the split
 *    reported. This is a BROWSER security boundary, not a ComfyUI or pack
 *    bug, and it cannot be bypassed from here -- only gracefully degraded
 *    around. Fix: `installCopyImageMenuItem` below adds an
 *    EPSImageGrid-owned "Copy image" item (wrapping, never replacing, this
 *    node's `getExtraMenuOptions` -- the same per-instance idiom
 *    `installPasteFiles`/`installConfigureRefresh` already use) that does
 *    the real OS-clipboard copy when the APIs exist, and otherwise copies
 *    the image's URL as text (`document.execCommand('copy')`, which has no
 *    secure-context requirement) and opens the image in a new tab for a
 *    native browser-level "Copy Image" -- plus a toast that says plainly
 *    why a true OS image-copy isn't happening. "Copy (Clipspace)" remains
 *    the one path that's identical in every context.
 * 2. **"Undo still clears the grid preview on the Mac, works fine on the
 *    PC."** `setNodeImagesFromRefs` (backing every refresh/paste-add path
 *    above) sets each new `Image`'s `.src` and returns immediately --
 *    decoding is always async -- and every caller repaints exactly ONCE,
 *    right away. Confirmed in litegraph source: the render loop
 *    (`LGraphCanvas.ts`'s `startRendering`) calls `draw()` every animation
 *    frame unconditionally, but `draw()` itself only repaints a layer when
 *    its `dirty_canvas`/`dirty_bgcanvas` flag is set -- an image that
 *    finishes loading AFTER that one repaint call never appears until
 *    something ELSE marks the canvas dirty. On localhost (the PC) these
 *    `/view` fetches are done before that repaint even happens; over the
 *    Mac's LAN hop to the PC they routinely aren't -- reproducing exactly
 *    as "the grid cleared and never came back" (nothing else touches this
 *    node's canvas once an undo settles). The fix is litegraph's OWN
 *    established idiom for this exact problem -- `LGraphNode.prototype.
 *    loadImage()` already repaints from the image's own `load` event, not
 *    from the moment `.src` was set -- so `setNodeImagesFromRefs` now does
 *    the same for every image it creates. Whichever image is slowest to
 *    arrive is also the one that gets the canvas its final, correct paint.
 *    Correct and cheap for ANY client, not only a slow one, so it's
 *    included even though only Eric's Mac can fully confirm it firing
 *    fixes the report.
 *
 * ---- Execution-complete refresh (2026-07-22 owner fix: output-panel
 * pollution) -- the grid is no longer free ----
 *
 * Owner report: "If I run a grid with 10 images through an image editor, I
 * see 10 new images AND the 10 original images in the generated output
 * panel, every run." Root cause was `nodes_image_grid.py` reporting
 * `ui.images` = the WHOLE buffer on EVERY execution (the M1 "free grid"
 * design, file header above) -- core's own `/history`-output bookkeeping
 * (what the generated-images panel renders) faithfully recorded that whole
 * buffer again on every single Run, not just what was actually new.
 *
 * `nodes_image_grid.py`'s fix (see its own module docstring) narrows
 * `ui.images` to ONLY the refs a Run actually appended -- omitted entirely
 * when nothing was (Collect with nothing wired, or an invalid/not-yet-
 * minted `grid_uuid`), and NEVER present at all for an Emit Run. Confirmed
 * against this repo's `execution.py`: a return dict with no `"ui"` key
 * means `get_output_from_returns` never populates its `uis` list, so
 * `output_ui` stays `{}`, and `if len(output_ui) > 0` (the SAME condition
 * gating both the `ui_outputs[unique_id]` cache write and the
 * `server.send_sync("executed", ...)` call) is false -- NO `"executed"`
 * websocket event reaches the frontend for that Run at all, not even one
 * with an empty `images` list.
 *
 * That leaves nothing to keep `node.imgs` in sync for those Runs -- core's
 * own `"executed"` handling (`scripts/app.ts`'s `addApiUpdateHandlers`:
 * `nodeOutputStore.setNodeOutputsByExecutionId(executionId, detail.output,
 * {merge: detail.merge})`, feeding `composables/node/useNodeImage.ts`'s
 * reactive `showPreview()`, which does `node.imgs = elements` -- a full
 * REPLACE, never a merge, confirmed both by that assignment itself and by
 * `stores/nodeOutputStore.ts`'s `setOutputsByLocatorId` never actually
 * receiving a true `merge` flag from THIS backend: `zExecutedWsMessage
 * .merge` is a real, documented optional field on the message, but nothing
 * in this repo's Python backend ever sets it -- `execution.py`'s two
 * `send_sync("executed", ...)` call sites are the ONLY senders) simply
 * never fires for those Runs. Confirmed the other direction too: when it
 * DOES fire (Collect with something newly appended), `setOutputsByLocatorId`
 * REPLACES `app.nodeOutputs[locatorId]` with JUST those new refs (no
 * merge), so core's own handling would show ONLY the newest image(s), not
 * the whole buffer, if left alone -- confirming `node.imgs` needs this
 * file's OWN correction either way a Run's `ui` result can now look.
 *
 * Fix: `installExecutionRefreshListener()` below installs ONE module-scope
 * `api.addEventListener('progress_state', ...)`. Unlike `"executed"`,
 * `progress_state` is sent UNCONDITIONALLY on every successful node
 * completion -- `comfy_execution/progress.py`'s
 * `ProgressRegistry.finish_progress()`, called from BOTH of
 * `execution.py`'s `execute()` success paths (the cached-result early
 * return AND the normal fresh-execution tail) right before each returns
 * `ExecutionResult.SUCCESS`, with no dependency on `ui`/`output_ui`
 * whatsoever. Its payload shape (`apiSchema.ts`'s `zProgressStateWsMessage`:
 * `{prompt_id, nodes: {[nodeId]: {state: 'pending'|'running'|'finished'|
 * 'error', ...}}}`, matching `progress.py`'s `_send_progress_state` field
 * for field) reports every node that has started so far in the CURRENT
 * prompt, so the listener checks specifically for each live EPSImageGrid
 * node's OWN id transitioning into `'finished'` (the node's execution PATH
 * id since v1.2.0 -- "3:2" for a grid inside a subgraph, the bare id at the
 * root; see the v1.2.0 section below), then calls the existing
 * `scheduleRefresh()` (unchanged, M1/M2-era) -- the SAME "fetch `/list`,
 * repopulate `node.imgs` from the WHOLE buffer" primitive the 2026-07-20/21
 * load/undo fixes already use -- so the grid ends up correct (the full
 * buffer, always) regardless of what that Run's own `ui` result happened to
 * contain. `lastKnownProgressState` (a `WeakMap`) additionally skips a node
 * already known `'finished'` -- the registry resends every non-pending
 * node's state on EVERY change for the rest of that prompt (`progress.py`'s
 * `active_nodes` comprehension includes anything not `Pending`), so without
 * this a later, unrelated node finishing later in the same prompt would
 * re-trigger an extra (harmless, but pointless once outside
 * `scheduleRefresh`'s own settle window) `/list` fetch.
 *
 * Verified against this rig's installed `comfyui-frontend-package` 1.45.21:
 * `scripts/api.ts`'s socket message handler dispatches `progress_state` as
 * a plain `CustomEvent` with `detail` = the raw message payload verbatim
 * (`case 'progress_state': ... this.dispatchCustomEvent(msg.type,
 * msg.data)`) -- the exact event `stores/executionStore.ts`'s own
 * `handleProgressState` consumes for the app's built-in per-node progress
 * UI, so this listens to the same public signal core's own indicators use,
 * not an undocumented internal.
 *
 * ---- Clipspace paste appends, doesn't replace (2026-07-22 owner fix) ----
 *
 * Owner report: paste one image into an empty grid via clipspace, fine;
 * paste a SECOND one and it appears to overwrite the first ("there should
 * be some way to see both"). This is a DIFFERENT path from the M2 Ctrl+V
 * paste above -- confirmed against frontend source, not guessed.
 *
 * "Paste (Clipspace)" is a context-menu item added by core's OWN
 * `getExtraMenuOptions` (`services/litegraphService.ts`'s
 * `addNodeContextMenuHandler`, installed once on the node CLASS's
 * prototype at registration -- the exact method this file's OWN
 * `installCopyImageMenuItem` below already wraps per-instance), gated on
 * `ComfyApp.clipspace != null` (something has been copied by ANY node),
 * with callback `() => { ComfyApp.pasteFromClipspace(this) }`. Confirmed
 * this is the ONLY place in the installed frontend that adds a clipspace-
 * paste item at all -- the Vue "More Options" popover's own image menu
 * (`composables/graph/useImageMenuOptions.ts`'s `getImageMenuOptions`) has
 * no clipspace equivalent, only "Paste Image" (the OS-clipboard path,
 * `node.pasteFiles`, already covered by `installPasteFiles` above).
 *
 * `ComfyApp.pasteFromClipspace(node)` (`scripts/app.ts`), for the plain
 * "one image, default paste mode" case that reproduces the report, does
 * exactly this to `node.imgs`:
 * ```
 * const img = new Image()
 * img.src = ComfyApp.clipspace.imgs[ComfyApp.clipspace.selectedIndex].src
 * node.imgs = [img]          // <- REPLACE, never append
 * node.imageIndex = 0
 * ```
 * (`img_paste_mode: 'all'` -- reachable via the Clipspace dialog's own
 * paste-mode selector, `extensions/core/clipspace.ts` -- does the same
 * REPLACE with the whole clipspace set instead of one image; there is no
 * append branch either way.) This whole block is gated on `node.imgs`
 * being truthy -- an EMPTY array (`[]`, what `setNodeImagesFromRefs` leaves
 * an empty buffer showing) still satisfies that gate in plain JS, which is
 * exactly why the owner's FIRST paste onto a genuinely empty grid "works"
 * (`node.imgs` goes `[] -> [img1]`) and the SECOND one silently clobbers it
 * (`[img1] -> [img2]`) -- reproducing the report precisely. Crucially, none
 * of this touches ANY of our routes -- no upload, no `/eps_image_grid/add`
 * -- so even the first successful-LOOKING paste was never actually
 * durable; only the in-memory preview looked right.
 *
 * Fix: `installClipspacePasteOverride()` below WRAPS (never replaces)
 * `getExtraMenuOptions` -- the same idiom `installCopyImageMenuItem` uses
 * -- calling the original FIRST (so core's own "Paste (Clipspace)" item
 * still gets pushed into `options` exactly as before, and this file's own
 * "Copy image" item from `installCopyImageMenuItem` still gets added too,
 * regardless of install order), then finds that pushed item by its exact
 * label and wraps ITS `callback`: the original callback still runs FIRST
 * (so `node.imgs`/`node.images`/widgets update precisely as core intends --
 * this override is strictly additive, never a replacement of core's own
 * behavior), followed by `addClipspaceToBuffer()`, which re-derives the
 * actual image(s) from `ComfyApp.clipspace` (respecting `img_paste_mode`
 * the same way core's own callback does) and appends each to the durable
 * buffer via the SAME add-route pipeline (`addUploadToBuffer`) the Ctrl+V
 * path already uses -- preferring a cheap ref-reuse (`refFromImageSrc`:
 * parse `{filename, subfolder, type}` straight out of the pasted image's
 * own `/view?...` URL, since it already names a file the server has -- no
 * re-upload needed) and only re-uploading actual pixels when that URL
 * carries no `filename` param. Every successful add refreshes the node
 * from the FULL buffer (`setNodeImagesFromRefs`), so the grid always shows
 * everything ever pasted or collected, never just the latest clipspace
 * paste. A plain Ctrl+V is a completely separate code path (`usePaste.ts`
 * -> `node.pasteFiles`, the M2 section above) and is untouched by any of
 * this.
 *
 * ---- Drag onto the node wins over workflow-load (2026-07-22 owner fix)
 * ----
 *
 * Owner report: dragging an image from the app's left ASSETS PANEL onto the
 * grid node loads the workflow embedded in that image instead of adding it
 * to the grid.
 *
 * Confirmed against frontend source exactly how a canvas-level drop is
 * routed, and that a node-level hook fully pre-empts the workflow-load
 * fallback (`scripts/app.ts`'s `addDropHandler` -- NOT litegraph's own
 * built-in `onDropFile`; core's own comment there calls that one "buggy" --
 * fires once per file with the SAME file on a multi-file drop -- and
 * deliberately bypasses it):
 *   - a `dragover` listener on the canvas element hit-tests the node under
 *     the cursor (`this.canvas.graph?.getNodeOnPos(event.canvasX,
 *     event.canvasY)`) and calls `node.onDragOver(event)`; a truthy return
 *     remembers it as `this.dragOverNode` for the drop that follows.
 *   - the GLOBAL `document` `'drop'` listener calls
 *     `dragOverNode.onDragDrop(event)` FIRST and returns immediately if
 *     that resolves truthy: `if (await n?.onDragDrop?.(event)) return` --
 *     entirely skipping everything below it (`extractFilesFromDragEvent` +
 *     `this.handleFile(file, 'file_drop', ...)`, which is what loads a
 *     dropped image's embedded workflow). A drop this node claims therefore
 *     CANNOT also be interpreted as a workflow load -- winning is
 *     structural (an early `return`), not a race that could be lost.
 *
 * `installDragAndDrop()` below installs `node.onDragOver`/`node.onDragDrop`
 * mirroring `composables/node/useNodeDragAndDrop.ts` exactly (no stable
 * import path for a plain extension script -- the same constraint the M2
 * paste section above already documents; this is the SAME composable
 * `composables/node/useNodeImageUpload.ts` wires up for core's own upload-
 * capable nodes, e.g. LoadImage, so this node now accepts drops the same
 * way those do).
 *
 * What the assets panel's drag ACTUALLY carries -- verified, not assumed:
 * `platform/assets/components/MediaAssetCard.vue`'s `dragStart()` sets TWO
 * `dataTransfer` entries, never a real `File`:
 *   1. `dataTransfer.items.add(JSON.stringify({filename, subfolder, type}),
 *      MIME_ASSET_INFO)` (`MIME_ASSET_INFO = 'application/x-comfy-asset-
 *      info'`, `platform/assets/schemas/mediaAssetSchema.ts`) -- a
 *      `ResultItem`-shaped (`schemas/apiSchema.ts`'s `zResultItem`)
 *      reference to a file the server ALREADY has, when the asset's output
 *      metadata resolves one.
 *   2. `dataTransfer.items.add(url.toString(), 'text/uri-list')` --
 *      UNCONDITIONALLY (whenever the asset's `preview_url` parses), the
 *      asset's own preview URL.
 * Since a `DataTransferItem` added via `.items.add(string, type)` has
 * `kind: 'string'`, never `'file'`, `dataTransfer.files` is empty for this
 * drag -- but (2) means `isDraggingFiles` (installed as `onDragOver`,
 * mirroring `useNodeDragAndDrop.ts`'s own check for
 * `types.includes('text/uri-list')`) still returns `true`, so
 * `dragOverNode` DOES get set, and `onDragDrop` below finds (1) via
 * `getData(MIME_ASSET_INFO)` and adds it directly through the existing
 * add-route pipeline (`addResultItemToBuffer` -> `addUploadToBuffer`, no
 * upload step needed -- it already names a server-side file) with a full-
 * buffer refresh afterward. This is confirmed WORKING end to end from
 * source, not a suspected gap that needed a fallback -- see the final
 * report for the complete citation chain. Real OS files (Finder/Explorer)
 * carry genuine `File` objects and are checked FIRST, reusing
 * `addFilesToBuffer` (the SAME function the Ctrl+V/paste-file path already
 * uses) unchanged. A bare `text/uri-list` with no usable asset-info (some
 * other drag source) falls back to fetching that URL and adding it as a
 * file, same-origin only.
 *
 * ---- Clear button ----
 *
 * A plain `addWidget('button', ...)` (not a DOM widget — no layout beyond a
 * normal widget row is needed). `widget.serialize = false` is REQUIRED, not
 * cosmetic: `EPSImageGrid` is a real (non-virtual) backend node whose OTHER
 * widgets (`mode`, `grid_uuid`) restore from `widgets_values` positionally,
 * and this pack already found (`lora_library/controller.js`'s header
 * comment, "Two distinct ... serialize flags") that `widget.serialize`
 * (the top-level instance flag `LGraphNode.ts` checks when writing
 * `widgets_values`) — NOT `options.serialize` — is what actually keeps a
 * button out of a saved workflow's widget-value array; leaving it default
 * would insert an extra slot and risk desyncing that positional restore.
 *
 * ---- M1/M2 bulk add (docs/plan/ROADMAP-image-grid-bulk-add.md, owner ask:
 * "give the image grid an upload button ... multiselect") ----
 *
 * M1 adds "Add images…" right after Clear — a detached, lazily-created
 * `<input type="file" multiple>` (`ensureFileInput`), sorted before ingest
 * with a numeric-aware `Intl.Collator` (`sortFilesForIngest`, exported and
 * pure) so `img2` lands before `img10` regardless of the unspecified
 * `FileList`/OS-dialog order — applied at BOTH this picker and
 * `installDragAndDrop`'s Finder-files branch, which was unsorted before
 * this. No `canvasOnly` (renders nowhere under Nodes 2.0/Vue); the button
 * callback captures `node` in its closure rather than trusting its own
 * `(value, options, node, pos, event)` arguments, which are absent/
 * clobbered there too.
 *
 * M2 rewrites `addFilesToBuffer`'s loop (shared, via `runAddBatch`, with
 * `addClipspaceToBuffer`'s 'all' mode) to make a 20–100-image batch
 * pleasant instead of ~5,050 full-resolution image loads:
 *  - the display refresh moves OUT of the per-item loop to every 10th item
 *    and once at the end, reusing the last `/add` response's whole-buffer
 *    `images` rather than a fresh `/list` round trip;
 *  - `imageUrlForRef` drops the old per-render `rand=Math.random()`
 *    cache-buster (defeated the browser cache on every repaint) and gains
 *    `preview`/`epoch` options instead. `preview: true` requests a
 *    compressed `webp;80` thumbnail (core's own `/view?preview=` resize
 *    hint) for DISPLAY only; every pixel-consuming path (Copy image,
 *    clipspace add) derives a full-resolution url from a buffer REF
 *    directly rather than trusting a possibly-compressed `<img>.src` (see
 *    `fullResImageUrl`/`currentMenuSelection` — `addClipspaceImageToBuffer`
 *    was audited too and found already safe: its ref-reuse fast path never
 *    touches pixels at all). `epoch` replaces `rand=` as the cache key —
 *    checked against `image_grid_store.py` before removing `rand=`
 *    outright: `clear()` is a plain `rmtree` and the next append restarts
 *    numbering from `0001.png`, so a FULLY stable url would show a stale
 *    cached frame after Clear → re-add reuses a name. `epoch` is the
 *    server's own `generation` (manifest mtime, `buffer_generation`),
 *    threaded through `noteBufferGeneration`/`getBufferGeneration`
 *    (a per-node `WeakMap`) from every response that carries one
 *    (`/list`, `/add` today) and reset on Clear — stable across calls
 *    describing the same buffer contents, fresh the moment a Clear could
 *    have replaced what a filename points to;
 *  - the "Add images…" button doubles as the progress/Cancel control while
 *    a batch runs (`.label` mutated to `Cancel (n/total)`, restored in a
 *    `finally`) — cooperative cancel is a `state.cancelled` flag checked
 *    every iteration PLUS a real `AbortController` (confirmed against the
 *    installed frontend's `ComfyApi.prototype.fetchApi` source that it
 *    spreads its whole options bag straight into `fetch()`, so a `signal`
 *    passed through `api.fetchApi` reaches the browser unmodified);
 *  - one aggregate added/skipped/failed toast per batch
 *    (`notifyBatchResult`) instead of a `console.warn` per file; a
 *    same-response-length compared against the previous one is how a
 *    silent HTTP-200 soft-skip (an unreadable file, `append_uploaded_image`)
 *    gets counted instead of silently miscounted as "added";
 *  - `grid_uuid` is captured ONCE per batch (`currentUuid(node)`, before
 *    the loop) and threaded through every item, so a debounced collision
 *    remint mid-batch (the roadmap's risk #1) can't send the tail of a
 *    long batch into a different buffer than the head.
 *
 * M3 ("Add folder…", right after "Add images…") reuses every piece of the
 * above rather than a parallel implementation: a second detached
 * `<input webkitdirectory multiple>` (`ensureFolderInput`) yields every
 * descendant file with a real `webkitRelativePath`, which
 * `sortFilesForIngest` now sorts on when present (falling back to `.name`
 * otherwise -- provably a no-op change for M1's own callers, since
 * `webkitRelativePath` is falsy for anything not picked via
 * `webkitdirectory`) so `shots/2/img2.png` orders before
 * `shots/10/img1.png`. A directory input's `accept` is ignored by every
 * browser in practice, so filtering is `sortFilesForIngest`'s `isImageFile`
 * gate alone. Over `FOLDER_WARN_THRESHOLD` (200, exported) filtered images,
 * a synchronous `window.confirm` asks before starting at all (roadmap risk
 * #7: no buffer cap + Emit fan-out means one downstream run per buffered
 * image) -- the only dialog primitive available here. The result feeds the
 * SAME `addFilesToBuffer` → `runAddBatch` path M1/M2 already built;
 * `runAddBatch` gained a *buttonLabel* option (default "Add images…") so
 * the invoking button, not always the same one, shows progress/Cancel, and
 * the busy-guard (`getNodeFileState`'s single `state.batch` slot) already
 * covers both buttons for free -- a click on EITHER while a batch is
 * running cancels the one in-flight batch, never starts a second.
 *
 * M5, un-deferred (owner ask 2026-07-29: "right click and delete individual
 * images or tiles ... a duplicate image ... makes the grid useless and you
 * have to start fresh" -- the revisit condition this pack's own roadmap
 * named, "bulk add lands and the buffer becomes hard to curate", just got
 * met by the owner's own words). Deliberately narrow: one tile, right-
 * click, no drag-reorder, no multi-select. `installDeleteImageMenuItem`
 * chains onto the SAME `getExtraMenuOptions` surface
 * `installCopyImageMenuItem` established (same `currentMenuSelection`
 * resolution, so Delete appears exactly where Copy does), pushing right
 * after it. No confirm dialog -- verified against `image_grid_store.py`
 * first: every buffer frame is either a fresh tensor-encode or a PIL
 * RE-ENCODED COPY of the uploaded/referenced source, written to a
 * DIFFERENT path under the buffer dir; the source itself is never touched.
 * `POST /eps_image_grid/remove {uuid, filename}` returns the whole
 * remaining buffer (`{images, generation}`, same shape as `/add`), so
 * deleting reuses the exact same `noteBufferGeneration` +
 * `setNodeImagesFromRefs` refresh every other mutation here already goes
 * through -- including, for free, `setNodeImagesFromRefs`'s existing
 * "any content change resets `imageIndex` to `null`" behavior, which
 * already returns the view to the grid if the deleted tile was the
 * focused one (no new index math needed). Refuses while a bulk batch is
 * running (the SAME `state.batch` slot `runAddBatch`'s own busy-guard
 * checks) -- a delete's manifest rewrite racing a batch's own unlocked
 * read-modify-write is the identical atomicity hazard the busy-guard
 * already exists to prevent between two adds.
 *
 * ---- 2026-08-21 perf round: stable per-frame cache keys, real thumbnails,
 * one /list per run, no phantom prompt inputs (owner: "big performance
 * issues" on large buffers; read-only audit against the rig's core v0.31.1
 * + frontend 1.48.7) ----
 *
 * Four findings, four fixes, all display-side (the node's widgets/outputs
 * order, the buffer format and `ui.images` are untouched):
 *  1. **Every Collect run re-downloaded and re-encoded every UNCHANGED
 *     frame.** `imageUrlForRef` keyed each thumbnail URL on `generation` =
 *     the MANIFEST mtime, which moves on every append/remove/clone -- so N
 *     buffered frames got N brand-new URLs per run, and core's
 *     `/view?preview=` answered each with a FULL-resolution PIL
 *     `Image.open` + `img.save(webp)` (NO resize -- `server.py`). Fix:
 *     every ref-returning route (`/list`/`/add`/`/remove`/`/clone`) now
 *     carries a per-frame `mtime` (`image_grid_store.with_frame_mtimes`,
 *     int ms like `generation`), and `cacheKeyForRef` prefers it for `v=`
 *     -- a frame's URL changes only when THAT file is rewritten (a
 *     post-Clear re-add that reuses its name -- the exact case `generation`
 *     existed for -- still gets a fresh key). `generation` stays the
 *     fallback for refs without one (core's own `ui.images` in the
 *     `executed` merge; an older backend). `setNodeImagesFromRefs` REUSES
 *     an existing `Image` whose URL is unchanged instead of rebuilding every
 *     `<img>` when refs differ, and ADOPTS a newly-learned key in place
 *     (same `node.images` array -- the store identity, see
 *     `syncCoreOutputStore`) so a frame first shown keyless via the
 *     `executed` merge is never re-fetched when the forced `/list` brings
 *     its mtime. A changed mtime for a same-named frame (a Clear + re-add
 *     from another browser) is a content change and rebuilds that image.
 *  2. **Every repaint drew N full-resolution images.** Core's grid renderer
 *     (`useImagePreviewWidget.ts` `renderPreview`) `drawImage`s every
 *     `node.imgs[i]` per frame while the node is visible, and
 *     `/view?preview=` never resizes. Fix: the pack's own
 *     `GET /eps_image_grid/frame?uuid=&filename=&preview=webp;80&v=`
 *     (`thumbUrlForRef`) serves a DOWNSCALED (256 px long edge) disk-cached
 *     webp (`image_grid_store.thumbnail_path`, built off the event loop;
 *     `Cache-Control: immutable` because the URL carries the key). The
 *     `preview` toggle mirrors core's `/view` ON PURPOSE: core's own
 *     Open/Save/Copy Image menu items take `img.src`, DELETE `preview`, and
 *     re-fetch (`litegraphService.ts` `getExtraMenuOptions`) -- without
 *     `preview` the frame route hands back the full PNG, so all three keep
 *     working at full resolution. Core's single-image view never scales UP
 *     (`Math.min(scaleX, scaleY, 1)`), so a focused 256 px thumb would draw
 *     tiny: `installFocusedFullResSwap` wraps `onDrawBackground` (called
 *     every draw, BEFORE the preview widget paints -- `LGraphCanvas.ts`
 *     `drawNodeShape` vs `drawNodeWidgets`) and swaps a LOADED full-res
 *     `Image` into `node.imgs[imageIndex]` IN PLACE while a tile is
 *     focused, putting the thumb back the moment focus leaves (so
 *     `is_all_same_aspect_ratio`'s compact-mode decision sees a homogeneous
 *     grid again). A thumb that 404s (older backend; a frame PIL can't
 *     thumbnail) degrades ONCE via `onerror` to core's `/view?preview=`
 *     URL. `refFromImageSrc` parses the frame-route shape too, so clipspace
 *     ref-reuse keeps working off a thumb's `.src`.
 *  3. **Two `/list` fetches per finished run** -- `warnIfEmptyAfterRun`
 *     did its own GET beside the forced reconcile. It now reads
 *     `node.images` after that reconcile lands (`scheduleRefresh` resolves
 *     `true` when a `/list` was applied). And `installExecutedMerge` no
 *     longer schedules a forced `/list` of its own: core sends `executed`
 *     BEFORE `finish_progress` for the same node (`execution.py`), so the
 *     `progress_state` listener's forced reconcile always follows the merge
 *     -- the merge's copy was a guaranteed duplicate (`pendingForce`
 *     re-fetches rather than riding). One `/list` per finished run.
 *  4. **Phantom prompt inputs.** `graphToPrompt` (`executionUtil.ts`)
 *     skips a widget only on `options.serialize === false`; the three
 *     buttons set only the INSTANCE flag (the `widgets_values` one), so
 *     every queued prompt carried `"Clear": null, "Add images…": null,
 *     "Add folder…": null`. Both flags now (the `resolution.js`
 *     Save/Delete precedent, rig-caught 2026-08-14).
 *
 * ---- Focused Emit (owner ask 2026-08-23): "if you have a single image in
 * focus (double click to make it large) the widget should only output that
 * one image" ----
 *
 * Focus was previously view-only: `node.imageIndex` (double-click-enlarge, a
 * core litegraph behavior this file only ever READ, e.g.
 * `installFocusedFullResSwap` above) never reached the backend at all.
 * Making it real needed a new hidden TAIL-appended `focus` widget on the
 * backend side (`nodes_image_grid.py`'s `INPUT_TYPES`/`run()` -- a resolved
 * `focus` narrows an Emit run to EXACTLY that one buffered frame, dropping
 * both the rest of the buffer and whatever's currently wired; a stale one
 * -- the frame it names no longer exists -- degrades to the ordinary
 * unfocused Emit behavior with a logged warning, never a hard error) keyed
 * by that frame's own on-disk filename (`image_grid_store.py`'s
 * `_next_frame_filename`: never reused even across a delete, so it stays
 * STABLE while the frame exists, unlike an index, which shifts under one).
 *
 * This file's job is keeping that widget in lockstep with `node.imageIndex`
 * in BOTH directions, entirely through primitives this section reuses
 * rather than inventing:
 *  - **VIEW -> WIDGET**: `syncFocusFromView` (`currentFocusedFrameId` +
 *    `writeFocusWidget`), installed as a SECOND `onDrawBackground` wrap
 *    (`installFocusWidgetSync`) stacked onto the one
 *    `installFocusedFullResSwap` already owns -- there is no event to
 *    intercept the moment core's own click handling sets or clears
 *    `imageIndex`, so this polls it every draw the same way the full-res
 *    swap already does for the identical property. Covers focusing,
 *    unfocusing (however core's own UI does it -- double-click again,
 *    Escape, the close button), AND every existing path that already resets
 *    `imageIndex` to `null` on its own (Clear, a bulk add, deleting ANY
 *    tile) -- none of those write the widget themselves, so the draw-time
 *    poll is what actually clears it, no per-call-site special-casing
 *    needed anywhere else in this file.
 *  - **WIDGET -> VIEW**: `restoreFocusedView`, called from
 *    `refreshFromBuffer` (the "display-on-load" section below) right after
 *    `setNodeImagesFromRefs`. `focus` is a real serialized widget but
 *    `imageIndex` is pure view state litegraph never saves, so a workflow
 *    reopened with a frame focused would otherwise silently fall back to
 *    the grid view even though the backend still narrows emission
 *    correctly. Best-effort: an unresolvable persisted value (the frame was
 *    deleted elsewhere) just leaves the grid showing -- the hint below
 *    still names the narrowing.
 *  - **The hint**: this node draws no persistent count/readout to attach a
 *    badge to, so `updateFocusHint` reuses the file's OWN established
 *    "mutate a widget's `.label`, not its `.name`" idiom
 *    (`runAddBatch`'s `Cancel (n/total)`) on the `mode` widget, shown only
 *    when it would actually change what a Run does (Emit mode AND a
 *    resolved focus -- Collect ignores `focus` entirely).
 *
 * ---- v1.2.0 NESTED REACH (owner ask 2026-10-03: "make sure all of the
 * nodes that can control other nodes also looks into nested nodes";
 * FORMAT.md §7.10) ----
 *
 * Until v1.2.0 every read of OTHER nodes / execution state in this file
 * stopped at `app.graph._nodes` -- the ROOT graph. A grid inside a SUBGRAPH
 * therefore (1) was invisible to the uuid-collision check, so a copy
 * pasted next to / out of a root grid silently shared ONE server-side
 * buffer with it; (2) never refreshed after its run, because core keys
 * `progress_state` by the flattened EXECUTION path id ("3:2" = node 2
 * inside SubgraphNode 3), which a root-only `nodes[String(node.id)]` lookup
 * can never match; (3) never got the focus-clobber store fix
 * (`syncCoreOutputStore` refused every non-root grid); (4) painted its
 * Collect-only dim on the wires in ITS OWN graph only, so the visible wire
 * stopped dimming at the subgraph boundary; (5) repainted through
 * `app.graph` -- the root -- while the canvas was showing the subgraph.
 *
 * Each now walks the whole workflow through the shared helpers in
 * `../lora_library/api.js` (`walkLiveNodes`, `comparePathIds`,
 * `resolveOutputTargets`, `resolveInputSources`, ...), imported rather than
 * re-copied (the pack's shared-code rule). The facts those fixes lean on,
 * all read out of the ComfyUI 1.52.7 frontend source (never guessed):
 *  - One subgraph DEFINITION can be instantiated by several SubgraphNodes
 *    and then its inner node OBJECTS are shared: `walkLiveNodes` reports the
 *    same grid object under several path ids ("3:2" and "4:2"). That is ONE
 *    grid with ONE buffer, so identity checks skip `other === node` and
 *    dedupe by object, and per-instance state (the finished-run memory)
 *    keys on node + path id.
 *  - `app.nodeOutputs` is a plain record keyed by `NodeLocatorId`
 *    (`types/nodeIdentification.ts`): the bare node id at the root,
 *    `<immediate-containing-subgraph-uuid>:<node id>` inside a subgraph --
 *    identical for every instance of the definition. Written by the store's
 *    `setOutputsByLocatorId`, read by `updatePreviews` through
 *    `nodeToNodeLocatorId(node)`; see `syncCoreOutputStore`.
 *  - The wire the user sees across a subgraph boundary is TWO LLink objects,
 *    one in each graph's own link table (the inner one with an origin id of
 *    -10 or a target id of -20, the pseudo IO nodes), and the canvas draws
 *    each with its own `link.color` (`LGraphCanvas.drawConnections`, the
 *    `subgraph.inputNode` / `outputNode` loops).
 *  - While the canvas shows a subgraph, core DETACHES it from the root graph
 *    (`LGraph.attachCanvas` -> `canvas.graph?.detachCanvas`), so
 *    `app.graph.setDirtyCanvas` repaints nothing: repaint through the NODE's
 *    own graph (what `LGraphNode.setDirtyCanvas` does).
 * What only the live rig can confirm is called out at each site as
 * UNCONFIRMED (the real LGraph/LLink classes, a real run's execution ids,
 * the Pinia output store).
 */

import { api } from '../../../scripts/api.js'
import { app, ComfyApp } from '../../../scripts/app.js'
import {
  SUBGRAPH_INPUT_ID,
  SUBGRAPH_OUTPUT_ID,
  comparePathIds,
  graphLink,
  isSubgraphNode,
  loggerFor,
  pathIdsOfNode,
  resolveInputSources,
  resolveOutputTargets,
  rootGraphOf,
  showToast,
  walkLiveNodes
} from '../lora_library/api.js'
import { chainHook, findWidget, linkById, nodeClassOf } from '../lora_library/panel_helpers.js'
import { LINK_COLOR_OWNER_KEY, ensureOwnedLinkColourHook } from './owned_link_colour.js'

const CLASS_ID = 'EPSImageGrid'
const PREFIX = '[eps_image:image_grid]'
const { warn } = loggerFor(PREFIX)
const NODE_TITLE = 'EPS Image Grid' // FORMAT.md §6.6 display name -- toast summaries only.
const GRID_UUID_WIDGET_NAME = 'grid_uuid'
const CLEAR_BUTTON_LABEL = 'Clear'
const UUID_PROPERTY_NAME = 'uuid'
//: 2026-08-23 focused emit (owner ask) -- the hidden backend widget that
//: narrows an Emit run to one frame; see nodes_image_grid.py's INPUT_TYPES.
const FOCUS_WIDGET_NAME = 'focus'
const MODE_WIDGET_NAME = 'mode'
//: Mirrors the backend's own stable widget value (`nodes_image_grid.py`
//: `MODE_EMIT`) rather than importing it -- FORMAT.md §6.6 calls these mode
//: strings frozen, user-facing identifiers once shipped (same "mirror, don't
//: import" idiom `GRID_UUID_RE` below already uses for the backend's regex).
const MODE_EMIT_VALUE = 'Emit'
//: v0.98.0 -- same mirroring rationale, for `nodes_image_grid.py`'s
//: `MODE_COLLECT_ONLY`. Blocks every output downstream (an `ExecutionBlocker`
//: triple, run()'s own docstring) while still appending to the buffer --
//: the visual half of that (this file's job) is dimming the node's three
//: output links so they read like the EPS Number Controller's unticked-row
//: "disconnected" look, WITHOUT actually unplugging anything (an IMAGE
//: input has no fallback value the way a Number Controller's target does).
const MODE_COLLECT_ONLY_VALUE = 'Collect only'

//: Mirrors the backend's own validation (`image_grid_store.py`
//: `_GRID_UUID_RE`) rather than re-deriving a second, possibly-drifting
//: regex -- deliberately a little looser than canonical UUID4.
const GRID_UUID_RE = /^[0-9a-fA-F-]{8,64}$/

//: This node's three RETURN_NAMES (nodes_image_grid.py) -- every one of
//: them gets dimmed together while Collect only is active (the backend
//: blocks all three outputs at once; there is no per-output granularity).
const DIMMABLE_OUTPUT_NAMES = ['image', 'width', 'height']

//: A dim, unambiguously-"off" grey at low alpha -- zoomed and eyeballed
//: live against this rig's dark canvas theme next to every real
//: `LGraphCanvas.link_type_colors` entry IMAGE/INT links normally draw as
//: (see FORMAT.md §6.6 for the note); low enough alpha that it reads as
//: "not really there" rather than "a different colour link".
const DIM_LINK_COLOR = 'rgba(128,128,128,0.25)'

/**
 * v0.98.0 cross-file link-colour convention with `distributor.js`'s own
 * dynamic type-adoption colouring (its "mechanism 4"). Mirrored verbatim
 * there -- keep the two in lockstep if this ever changes. Both files can
 * write a shared `LLink`'s `.color`: this file dims a link it owns the
 * OUTPUT side of while its node is in Collect only; distributor.js
 * recolors a link it owns the INPUT (or an output) side of by adopted
 * type. A Grid feeding a Distributor's `image` input is the exact same
 * `LLink` object to both files.
 *
 * `LINK_COLOR_OWNER_KEY` -- a plain, TRANSIENT property this file stamps
 * onto an `LLink` instance while dimming it (confirmed NOT serialized into
 * a saved workflow -- see this file's `link.color` finding below), so any
 * OTHER module that owns dynamic link colouring (distributor.js's
 * `syncSlotTypes`) can check it and skip that ONE link's `.color` write
 * while this file has it claimed -- dim always wins over a fresh type
 * colour while Collect only is active.
 *
 * `LINK_COLOR_RESYNC_HOOK` -- an OPTIONAL, duck-typed, no-arg instance
 * method a node may expose if IT owns dynamic link colouring of its own
 * (distributor.js sets this in its own `attach()`). Called ONCE, directly,
 * on a link's TARGET node right after this file restores/releases that
 * link's colour, so a node like the Distributor gets one immediate chance
 * to reassert its OWN current colour if its adopted type moved WHILE this
 * file had the link dimmed -- the one race a literal stash-and-restore
 * can't close by itself. A single direct call, never a subscription or a
 * poll, so there is no repaint ping-pong between the two files.
 */
const LINK_COLOR_OWNER_GRID = 'EPSImageGrid:collect-only'
const LINK_COLOR_RESYNC_HOOK = '__epsResyncLinkColors'

/** Nodes we've already wired, guarding against a double `nodeCreated`. */
const attachedNodes = new WeakSet()

// ---------------------------------------------------------------------------
// Node / widget lookups (`nodeClassOf` / `findWidget` / `linkById` are
// imported from panel_helpers.js)
// ---------------------------------------------------------------------------

function getGridUuidWidget(node) {
  return findWidget(node, GRID_UUID_WIDGET_NAME) || null
}

/**
 * Hides the `grid_uuid` widget's on-canvas row (kept as the serialized
 * value only) -- FORMAT.md §7.2's `.hidden = true` trick, called once at
 * attach.
 */
function hideGridUuidWidget(node) {
  const widget = getGridUuidWidget(node)
  if (!widget) {
    warn(
      'EPSImageGrid node is missing its `grid_uuid` widget; identity will not persist'
    )
    return
  }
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
}

function getFocusWidget(node) {
  return findWidget(node, FOCUS_WIDGET_NAME) || null
}

/**
 * Hides the `focus` widget's on-canvas row -- the exact same BOTH-flags
 * reasoning as `hideGridUuidWidget` right above (the backend's own
 * `INPUT_TYPES` options dict already sets `options.hidden` -- the Vue-nodes
 * half; this sets the classic-canvas `widget.hidden` flag that renderer
 * ignores right back). Called once at attach, same as `hideGridUuidWidget`.
 */
function hideFocusWidget(node) {
  const widget = getFocusWidget(node)
  if (!widget) {
    warn(
      'EPSImageGrid node is missing its `focus` widget; focused-frame emission will not persist'
    )
    return
  }
  widget.hidden = true
  widget.options = { ...(widget.options || {}), hidden: true }
}

// ---------------------------------------------------------------------------
// Identity + dedup (FORMAT.md §6.6) -- see file header for the hook-ordering
// citations.
// ---------------------------------------------------------------------------

function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // Fallback for a context without `crypto.randomUUID` (very old browser,
  // or a non-HTTPS/non-localhost origin) -- FORMAT.md §6.6 names
  // `crypto.randomUUID()` specifically, but a same-shape fallback keeps the
  // node usable rather than throwing outright if it's ever unavailable.
  warn('crypto.randomUUID unavailable; using a fallback generator')
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/** The node's current uuid, property taking precedence over the widget
 * (they're kept in lockstep by `writeUuid`; property is checked first
 * purely because it's cheaper to read and just as authoritative). */
function currentUuid(node) {
  return node.properties?.[UUID_PROPERTY_NAME] || getGridUuidWidget(node)?.value || ''
}

/**
 * Writes *uuid* into BOTH `node.properties.uuid` and the `grid_uuid`
 * widget's real `.value` (FORMAT.md §6.6) -- confirmed live that a
 * widget's `.callback` alone does NOT set `.value` (it's a notification
 * hook litegraph's own input handling calls AFTER assigning `.value`
 * itself, never a substitute for the assignment) -- and then also fires
 * the widget's `.callback`, if any, so anything else that reacts to a
 * widget-value change (ComfyUI's own dirty-canvas bookkeeping, a future
 * feature) still sees it.
 */
function writeUuid(node, uuid) {
  node.properties = node.properties || {}
  node.properties[UUID_PROPERTY_NAME] = uuid
  const widget = getGridUuidWidget(node)
  if (!widget) return
  // `.value =` is what actually persists/serializes (confirmed live: a
  // widget's `.callback` is a NOTIFICATION hook, not a setter -- litegraph's
  // own text-input handling always assigns `.value` itself and calls
  // `.callback` afterward as a side effect, never the other way around).
  // Set the value directly, THEN best-effort notify any callback so other
  // code reacting to a value change still sees this one.
  widget.value = uuid
  if (typeof widget.callback === 'function') {
    widget.callback(uuid, app.canvas, node)
  }
}

/**
 * Every OTHER live `EPSImageGrid` node's current uuid, across the WHOLE
 * workflow -- subgraphs included (v1.2.0 nested reach, owner ask 2026-10-03,
 * FORMAT.md §7.10). This used to read `app.graph._nodes` (the root graph
 * only), so a grid pasted into a subgraph next to / out of a root grid (or
 * the reverse) was never seen as a collision and the two silently shared ONE
 * server-side buffer.
 *
 * `walkLiveNodes` reports a node once PER INSTANCE of its subgraph
 * definition (several SubgraphNodes can share one definition, and then the
 * inner node object is the very same object under "3:2" and "4:2"), so
 * `other === node` is what keeps a shared-definition grid from being its own
 * sibling -- and the returned set dedupes the rest by value anyway.
 */
function siblingUuids(node) {
  const uuids = new Set()
  for (const { node: other } of walkLiveNodes(app.graph)) {
    if (!other || other === node) continue
    if (nodeClassOf(other) !== CLASS_ID) continue
    const uuid = currentUuid(other)
    if (uuid) uuids.add(uuid)
  }
  return uuids
}

/**
 * `#7` for a root node, `#2 (path 3:2)` for one inside a subgraph -- the
 * log label a nested duplicate needs, since "#2" alone could name a node in
 * any graph. *pathId* is passed by callers that already walked it; otherwise
 * it is looked up (the LOWEST path id when a shared definition puts the node
 * under several). Never throws.
 */
function nodeLogLabel(node, pathId) {
  let path = pathId
  if (path == null) {
    try {
      path = pathIdsOfNode(app.graph, node).sort(comparePathIds)[0]
    } catch {
      path = null
    }
  }
  return path && path !== String(node.id) ? `#${node.id} (path ${path})` : `#${node.id}`
}

/**
 * Whether a whole-graph rebuild (initial load, workflow open, undo/redo, or
 * a workflow-tab switch -- all route through `app.loadGraphData()` ->
 * `LGraph.prototype.configure()` on this frontend) is CURRENTLY in progress
 * -- FORMAT.md §6.6 "Identity is STABLE" (2026-07-21). `app.configuringGraph`
 * (`scripts/app.ts`) is the exact flag core wraps that method with; confirmed
 * LIVE against this rig's installed frontend that it reads `true` at both
 * `nodeCreated` time and per-node `configure()` time during such a rebuild,
 * and `false` at the equivalent points for a genuine interactive paste/clone
 * (see the file header's dated section for the full writeup + how each call
 * site below uses this). Coerced with `Boolean(...)` so a frontend build
 * missing this internal, non-public property reads `false` rather than
 * throwing -- see the header's "0.28.1 risk" note.
 */
function isGraphConfiguring() {
  return Boolean(app.configuringGraph)
}

/**
 * Mint a fresh uuid on first create (empty/invalid); mint + clone on
 * collision with a live sibling ONLY when *allowCollisionMint* is true;
 * otherwise leave a valid uuid -- colliding or not -- completely untouched
 * (re-syncing property<->widget only if they've somehow drifted apart).
 * Idempotent and cheap to call repeatedly -- both call sites below
 * (deferred `nodeCreated`, and `loadedGraphNode`) may run for the same node.
 *
 * *allowCollisionMint* is the 2026-07-21 fix (FORMAT.md §6.6 "Identity is
 * STABLE"): a whole-graph rebuild (load/undo/redo/tab-switch) can make an
 * untouched node's OWN saved uuid look like it "collides" against a stale
 * sibling instance left over from an overlapping rebuild generation -- see
 * the file header's dated section for the live-reproduced mechanism. That
 * is never a genuine duplicate, so callers pass `false` for it whenever this
 * check is running as part of such a rebuild (`isGraphConfiguring()`, or --
 * for `loadedGraphNode`, which only ever fires from inside one -- always).
 * Only a real interactive duplicate, detected OUTSIDE any rebuild, passes
 * `true` and actually mints + clones.
 *
 * `async` since the 2026-07-20 "images didn't travel to a copy" fix: the
 * COLLISION+mint branch (a genuine live-sibling duplicate -- NOT first-
 * create, see FORMAT.md §6.6) captures the OLD uuid before overwriting,
 * mints the fresh one, then clones the old buffer into the new uuid
 * (`POST /eps_image_grid/clone`) before scheduling a refresh, so the
 * duplicate carries its own independent copy of the original's images
 * instead of starting empty. Callers that don't care about completion can
 * ignore the returned promise; both call sites below await it specifically
 * so their OWN follow-up refresh fetches the settled (possibly just-cloned)
 * uuid rather than racing it.
 */
async function ensureUniqueUuid(node, { allowCollisionMint }) {
  if (nodeClassOf(node) !== CLASS_ID) return
  // A node that never joined a graph is a litegraph `clone()` ghost (Ctrl+C /
  // Alt-drag: createNode -> nodeCreated -> attach, configure() copies the
  // original's uuid, then it is discarded). Minting + POST /clone for it
  // would copy the whole buffer on disk into an orphan directory.
  if (!node.graph) return

  const widget = getGridUuidWidget(node)
  const propertyUuid = node.properties?.[UUID_PROPERTY_NAME] || ''
  const widgetUuid = widget?.value || ''
  const current = propertyUuid || widgetUuid
  const valid = GRID_UUID_RE.test(current)
  const colliding = valid && siblingUuids(node).has(current)

  if (valid) {
    if (colliding && !allowCollisionMint) {
      // Never remint/clone during a load/undo/configure pass -- the saved
      // uuid is authoritative here, and an apparent collision against a
      // transient sibling from an overlapping rebuild is not a real
      // duplicate. Leave the node -- and its buffer pointer -- untouched.
      return
    }
    if (!colliding) {
      if (propertyUuid !== widgetUuid) {
        writeUuid(node, current) // re-sync, e.g. a hand-edited workflow set only one of the two
      }
      return
    }
    // valid && colliding && allowCollisionMint -- a genuine interactive
    // duplicate; fall through to mint + clone below.
  }

  const oldUuid = current
  const fresh = generateUuid()
  writeUuid(node, fresh)

  if (!valid) {
    // First create (empty/invalid uuid, e.g. a brand-new node, or a
    // hand-edited/corrupted workflow value) -- fresh uuid, no clone: there
    // is no source buffer to copy from, load pass or not.
    return
  }

  console.log(
    PREFIX,
    `node ${nodeLogLabel(node)}: grid_uuid collided with a live sibling -- minted a new one ` +
      '(each EPSImageGrid keeps its own buffer)'
  )
  try {
    await postClone(oldUuid, fresh)
  } catch (error) {
    warn(
      'clone-on-collision failed; the duplicate starts with an empty buffer',
      error
    )
  }
  // Forced: configure()'s own refresh already listed the NEW uuid while it was
  // still empty, and the settle window would swallow this one, leaving the
  // copy without tiles until a reload.
  await scheduleRefresh(node, { force: true })
}

// ---------------------------------------------------------------------------
// Clear button
// ---------------------------------------------------------------------------

async function postClear(grid_uuid) {
  const response = await api.fetchApi('/eps_image_grid/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uuid: grid_uuid })
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON body (proxy error page etc.) -- fall through to status check.
  }
  if (!response.ok) {
    const message = data && data.error ? data.error : `HTTP ${response.status}`
    throw new Error(message)
  }
  return data
}

/**
 * Repaints the canvas showing *node* -- through the NODE's own graph, not
 * `app.graph` (v1.2.0 nested reach, owner ask 2026-10-03). `app.graph` is
 * the ROOT graph, and while the user is looking INSIDE a subgraph core has
 * detached the canvas from the root (`LGraph.attachCanvas` ->
 * `canvas.graph?.detachCanvas`), so `app.graph.setDirtyCanvas` would repaint
 * nothing and a Clear / drop on a nested grid would not show until
 * something else dirtied the canvas. `node.graph` is the graph the canvas is
 * actually attached to (this is exactly what `LGraphNode.setDirtyCanvas`
 * does); for a root node it IS `app.graph`, so the flat case is unchanged.
 * Falls back to `app.graph` for a node with no graph (mid-teardown).
 */
function repaintNodeGraph(node) {
  const graph = node?.graph || app.graph
  graph?.setDirtyCanvas?.(true, true)
}

/** Drops the node's own displayed thumbnails immediately, ahead of the next
 * Run's `ui.images` (which would otherwise be the only thing that refreshes
 * the canvas) -- Clear should feel instant. `imageIndex = null` keeps a
 * stale index from pointing past the now-empty array (FORMAT.md §6.6). */
function clearNodePreview(node) {
  node.imgs = []
  node.images = undefined
  node.imageIndex = null
  markBufferSettled(node) // Clear is a real user action -- see writeFocusWidget's docstring.
  // M2 cache-token reset (see `imageUrlForRef`'s docstring): Clear can
  // reuse `NNNN.png` names on the next append, so a stale cached epoch
  // must not survive it -- back to the "unknown" default (`0`) until the
  // next response that carries a real `generation`.
  bufferGenerationByNode.delete(node)
  try {
    node.setSizeForImage?.()
  } catch {
    // Best-effort resize; a missing/erroring hook must not block the clear.
  }
  repaintNodeGraph(node)
}

async function onClearClicked(node) {
  const uuid = currentUuid(node)
  if (!GRID_UUID_RE.test(uuid)) {
    warn('Clear clicked with no valid grid_uuid yet; nothing to clear')
    return
  }
  try {
    await postClear(uuid)
  } catch (error) {
    warn('clear request failed', error)
    return
  }
  clearNodePreview(node)
}

function addClearButton(node) {
  if (findWidget(node, CLEAR_BUTTON_LABEL)) return
  // `options.serialize: false` keeps this button out of the API PROMPT
  // (`graphToPrompt`, `executionUtil.ts`, checks ONLY that flag) -- a
  // DIFFERENT flag from `widget.serialize` below, which keeps it out of the
  // workflow FILE's `widgets_values` (`LGraphNode.ts`). Both are needed:
  // with only the instance flag every queued prompt carried phantom
  // `"Clear": null` (+ the two Add buttons) inputs for this node -- the
  // exact `resolution.js` Save/Delete finding, rig-caught 2026-08-14.
  const widget = node.addWidget('button', CLEAR_BUTTON_LABEL, null, () => onClearClicked(node), {
    serialize: false
  })
  // See file header "Clear button" -- the top-level flag, for widgets_values.
  widget.serialize = false
  // Hover text for a frontend-added widget: `NodeTooltip.vue` prefers a
  // canvas widget's own `.tooltip` over the node def's, which is the only
  // route open here (the backend declares no input by this name).
  widget.tooltip =
    'Empty this node’s buffer and delete its collected image files. ' +
    'Cannot be undone; only this node’s buffer is touched.'
}

// ---------------------------------------------------------------------------
// M1/M3: "Add images..." + "Add folder..." buttons (roadmap-eps-image-
// grid.md M1/M3) -- two detached, lazily-created pickers (multiselect and
// `webkitdirectory`) sharing one busy-guard/cancel handler
// (`handleAddButtonClicked`). The heavy lifting (upload+add, batching,
// progress/cancel) lives in the M2 section below (`addFilesToBuffer`/
// `runAddBatch`); this section only owns the two buttons and the picker
// `<input>`s that feed them.
// ---------------------------------------------------------------------------

const ADD_IMAGES_BUTTON_LABEL = 'Add images…'
const ACCEPTED_IMAGE_TYPES = 'image/png,image/jpeg,image/webp'

//: node -> { input: HTMLInputElement|null, folderInput: HTMLInputElement|
//: null, batch: object|null } -- the lazily-created file-picker `<input>`
//: (M1) and its M3 `webkitdirectory` sibling, plus the in-flight batch's
//: cancel/progress bookkeeping (M2, `runAddBatch`) -- ONE batch slot for
//: BOTH inputs (roadmap M3: "one batch per node total, not per button"),
//: keyed by node so `onRemoved` can tear all three down in one place
//: without hunting the widget list.
const nodeFileState = new WeakMap()

function getNodeFileState(node) {
  let state = nodeFileState.get(node)
  if (!state) {
    state = { input: null, folderInput: null, batch: null }
    nodeFileState.set(node, state)
  }
  return state
}

/** Same image-shaped test `addFilesToBuffer` has always filtered with,
 * factored out so `sortFilesForIngest` below filters identically. */
function isImageFile(file) {
  return Boolean(file) && typeof file.type === 'string' && file.type.startsWith('image/')
}

/**
 * *file*'s sort key for `sortFilesForIngest` below: `webkitRelativePath`
 * when present -- a directory pick (M3, e.g. `shots/2/img2.png`), so files
 * sort by their FULL path, folder segments included -- else plain `.name`
 * (a regular multi-select or a Finder/Explorer drop). Safe to apply
 * unconditionally: `webkitRelativePath` is the empty string (falsy) on
 * every File not selected via a `webkitdirectory` input, on every browser
 * that defines the property at all, and simply `undefined` (also falsy)
 * on a plain test fixture or a browser that doesn't -- either way this
 * degrades to exactly `.name`, so M1's existing picker/drop callers are
 * unaffected in every case, not merely the common one.
 */
function ingestSortKey(file) {
  return file?.webkitRelativePath || file?.name || ''
}

/**
 * Numeric-aware, case-insensitive ingest order -- roadmap-eps-image-grid.md
 * M1 owner decision ("Ordering: Filename, numeric-aware, img2 before
 * img10"), extended for M3's folder picker to sort by full relative PATH
 * when one is available (`ingestSortKey` above), so `shots/2/img2.png`
 * sorts before `shots/10/img1.png` (the path segments themselves compare
 * numerically, same as a bare filename would) and files within one folder
 * still sort numerically among themselves. `FileList` order is NOT the
 * order files appear in the OS picker/Finder/folder dialog -- unspecified
 * by spec, and on Windows the last-CLICKED file (not the first) can land
 * first in the list -- so every bulk-ingest entry point (the file picker
 * below, `installDragAndDrop`'s Finder-files branch, and the M3 folder
 * picker) sorts through this before handing files to `addFilesToBuffer`,
 * which itself preserves whatever order it's given.
 *
 * Pure: *files* (an `Array`, or anything `Array.from`-able like a real
 * `FileList`) in, a NEW array out, never mutated. Filters to image-shaped
 * entries the SAME way `addFilesToBuffer` does (`isImageFile` above) --
 * non-images are dropped here rather than merely sorted-then-re-filtered
 * downstream, so `addFilesToBuffer`'s own defensive filter is always a
 * no-op for a caller that already sorted. This is ALSO the folder picker's
 * only image filter -- a directory input's `accept` attribute is ignored
 * by every browser in practice, so `ensureFolderInput` sets none and
 * relies entirely on this. Missing `.name`/`.webkitRelativePath` are
 * tolerated, never thrown: a nameless file sorts as if its key were `''`
 * (first); a typeless one is simply filtered out by `isImageFile`.
 * `Intl.Collator`'s `numeric: true` makes "img10" sort after "img2" (not
 * lexicographically, where "10" < "2"); `sensitivity: 'base'` makes the
 * order case-insensitive. `Array.prototype.sort` is spec-stable (ES2019+,
 * and this pack only ever runs on modern Chromium/Node), so two files
 * whose collated keys tie keep their original relative order.
 */
export function sortFilesForIngest(files) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return Array.from(files || [])
    .filter(isImageFile)
    .sort((a, b) => collator.compare(ingestSortKey(a), ingestSortKey(b)))
}

/**
 * Lazily creates *node*'s detached file-picker `<input>` (M1). Deliberately
 * never appended to the DOM -- a detached `<input type="file">`'s
 * `.click()` still opens the native OS picker in every evergreen browser,
 * so there is no layout to manage and nothing to `.remove()` on cleanup
 * beyond dropping the reference (`installFileInputCleanup` below).
 * `multiple` + an image-only `accept` narrows the OS dialog (still just a
 * hint -- the real gate is `isImageFile`, applied by `sortFilesForIngest`
 * and, defensively, by `addFilesToBuffer` itself). `value = ''` in
 * `onchange` is what lets picking the EXACT SAME file(s) again re-fire
 * `change` -- a browser only fires it when the input's value actually
 * differs from its last-committed one otherwise (roadmap M1).
 */
function ensureFileInput(node, state) {
  if (state.input) return state.input
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = ACCEPTED_IMAGE_TYPES
  input.style.display = 'none'
  input.onchange = () => {
    const files = Array.from(input.files || [])
    input.value = ''
    if (files.length) void addFilesToBuffer(node, sortFilesForIngest(files))
  }
  state.input = input
  return input
}

/**
 * Shared click handler for BOTH the "Add images..." and "Add folder..."
 * buttons -- Nodes 2.0 (verified in the roadmap's own research): NO
 * `canvasOnly` on either widget (a `canvasOnly` widget renders NOWHERE
 * under Vue nodes), and a button callback's own `(value, options, node,
 * pos, event)` arguments are absent/clobbered there too -- *node* is
 * captured in `addAddImagesButton`/`addAddFolderButton`'s closures below
 * instead of read from an argument, and nothing here reads any of them
 * either.
 *
 * A click WHILE a batch is already running for this node CANCELS it
 * instead of starting another -- roadmap M3: "one batch per node total,
 * not per button", so EITHER button cancels the one in-flight batch
 * regardless of which button started it (there is exactly one
 * `state.batch` slot per node, `getNodeFileState`). Otherwise runs
 * *openPicker* to start this button's own kind of pick. The button IS the
 * Cancel control while its label reads `Cancel (n/total)` (M2/M3, see
 * `runAddBatch`'s docstring for the full progress/cancel design) -- only
 * whichever button actually started the running batch shows that label
 * (`runAddBatch`'s *buttonLabel* option), but a click on the OTHER button
 * still cancels it rather than silently queuing or no-op'ing, since there
 * is only ever one batch to act on.
 */
function handleAddButtonClicked(node, openPicker) {
  const state = getNodeFileState(node)
  if (state.batch && !state.batch.done) {
    state.batch.cancelled = true
    try {
      state.batch.controller?.abort()
    } catch {
      // Best-effort -- the cooperative `cancelled` flag alone still stops
      // the loop at its next iteration even if abort() itself throws.
    }
    return
  }
  // Diagnosis instrumentation (owner report 2026-07-29: the Add buttons "don't
  // do anything" from his Mac against the Linux server, while the whole
  // pipeline -- callback, picker, upload, /eps_image_grid/add -- verified
  // clean on the rig in BOTH render modes, and the backend verified clean for
  // a genuine non-loopback caller). The one client step that can silently
  // no-op is `input.click()`: a browser refuses to open a file picker without
  // transient USER ACTIVATION, and it refuses in total silence (Chrome logs
  // one console line; Safari says nothing). If some dispatch path delivers
  // this callback outside the activation window, that is indistinguishable
  // from a dead button -- so measure it at the exact moment it matters and
  // SAY it, instead of leaving the next report as silent as this one.
  // `navigator.userActivation` is Chrome 105+/Safari 16.4+/Firefox 120+; on
  // anything older `active` stays null and nothing is claimed either way.
  let activation = null
  try {
    if (navigator.userActivation) activation = navigator.userActivation.isActive === true
  } catch {
    // Leave null -- diagnostics must never break the pick itself.
  }
  if (activation === false) {
    const message =
      'The browser refused the file picker: this click reached EPS Image Grid ' +
      'outside its "user activation" window, so input.click() is ignored. ' +
      'Please report this toast -- it pinpoints the bug.'
    warn(message, {
      isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : null,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null
    })
    try {
      app.extensionManager?.toast?.add?.({
        severity: 'warn',
        summary: 'Could not open the file picker',
        detail: message,
        life: 12000
      })
    } catch {
      // console.warn above already carries the message.
    }
    // Still try -- a null/failed probe must never block a working browser,
    // and even a refused click() costs nothing.
  }
  openPicker(state)
}

function onAddImagesClicked(node) {
  handleAddButtonClicked(node, (state) => ensureFileInput(node, state).click())
}

function onAddFolderClicked(node) {
  handleAddButtonClicked(node, (state) => ensureFolderInput(node, state).click())
}

function addAddImagesButton(node) {
  if (findWidget(node, ADD_IMAGES_BUTTON_LABEL)) return
  // Copies `addClearButton` above exactly: BOTH serialize flags -- the
  // options-bag one keeps it out of the API prompt, the instance one out
  // of `widgets_values` (see the citation there).
  const widget = node.addWidget(
    'button',
    ADD_IMAGES_BUTTON_LABEL,
    null,
    () => onAddImagesClicked(node),
    { serialize: false }
  )
  widget.serialize = false
  widget.tooltip =
    'Add image files straight to the buffer without running the workflow. ' +
    'Pick as many as you like; click again while it works to cancel.'
}

//: M3 ("Add folder..." -- roadmap risk #7, "Emit fan-out means 100
//: buffered images = 100 downstream runs. M3's folder picker makes
//: reaching that trivial -- the warn matters"). Exported so a caller
//: (or a test) can see the exact number this asks about before starting.
export const FOLDER_WARN_THRESHOLD = 200

const ADD_FOLDER_BUTTON_LABEL = 'Add folder…'

/**
 * Lazily creates *node*'s detached DIRECTORY-picker `<input>` (M3) --
 * `webkitdirectory` (the same non-standard-but-universally-supported
 * attribute VHS's own folder loader uses, roadmap market check) makes the
 * native dialog a folder chooser; picking one yields EVERY descendant file
 * (subfolders included) with a real `webkitRelativePath` on each
 * (`shots/2/img2.png`-shaped) -- `sortFilesForIngest` above already knows
 * to sort on that when present. No `accept` set here -- unlike the plain
 * file picker (`ensureFileInput`), a directory input's `accept` is IGNORED
 * by every browser in practice, so filtering is left entirely to
 * `sortFilesForIngest`'s own `isImageFile` gate rather than a hint that
 * would do nothing. `value = ''` in `onchange`, same reason as
 * `ensureFileInput`: lets re-picking the SAME folder re-fire `change`.
 */
function ensureFolderInput(node, state) {
  if (state.folderInput) return state.folderInput
  const input = document.createElement('input')
  input.type = 'file'
  input.webkitdirectory = true
  input.multiple = true
  input.style.display = 'none'
  input.onchange = () => {
    const files = Array.from(input.files || [])
    input.value = ''
    void startFolderBatch(node, files)
  }
  state.folderInput = input
  return input
}

/**
 * Filters+sorts *files* (every descendant a directory pick yields --
 * `sortFilesForIngest`, which is also the only image filter here, see
 * `ensureFolderInput`'s docstring) then guards the roadmap's documented
 * foot-gun before actually starting: FORMAT.md §6.6 says the buffer has
 * NO cap by design, and in Emit mode each buffered image becomes its own
 * downstream run -- so a folder with hundreds of images can silently
 * queue hundreds of runs. A filtered count over `FOLDER_WARN_THRESHOLD`
 * asks first, via a SYNCHRONOUS `window.confirm` -- the only dialog
 * primitive available here (this file has no dialog helper, and a toast
 * can't ask a question); confirm is plain DOM API, so it is unaffected by
 * Nodes 2.0/Vue. Proceeds UNGATED under the threshold, and unconditionally
 * once confirmed. A folder with nothing image-shaped after filtering is a
 * silent no-op, matching `addFilesToBuffer`'s own contract.
 */
async function startFolderBatch(node, files) {
  const sorted = sortFilesForIngest(files)
  if (!sorted.length) return
  if (sorted.length > FOLDER_WARN_THRESHOLD) {
    const proceed = window.confirm(
      `This folder has ${sorted.length} images. EPS Image Grid keeps every buffered ` +
        `image (no cap), and in Emit mode each one becomes its own downstream run -- ` +
        `adding all ${sorted.length} now means ${sorted.length} runs later.\n\n` +
        'Add them all anyway?'
    )
    if (!proceed) return
  }
  void addFilesToBuffer(node, sorted, { buttonLabel: ADD_FOLDER_BUTTON_LABEL })
}

function addAddFolderButton(node) {
  if (findWidget(node, ADD_FOLDER_BUTTON_LABEL)) return
  // Same widget conventions as `addAddImagesButton`/`addClearButton`
  // (both serialize flags -- see `addClearButton`).
  const widget = node.addWidget(
    'button',
    ADD_FOLDER_BUTTON_LABEL,
    null,
    () => onAddFolderClicked(node),
    { serialize: false }
  )
  widget.serialize = false
  widget.tooltip =
    'Add every image in a folder (and its subfolders) to the buffer, in ' +
    'name order. In Emit mode each buffered image becomes one downstream ' +
    'run, so large folders are confirmed first.'
}

/**
 * Tears down this node's lazily-created file/folder `<input>`s (drops the
 * references AND their `onchange` closures over *node*, so nothing keeps
 * the node reachable after removal) and cancels any in-flight batch.
 * Installed once per node instance (`__epsGridFileCleanupInstalled`),
 * mirroring `installConfigureRefresh`'s guard idiom; wraps (never
 * replaces) `onRemoved`, calling the original first.
 */
function installFileInputCleanup(node) {
  if (node.__epsGridFileCleanupInstalled) return
  node.__epsGridFileCleanupInstalled = true

  chainHook(
    node,
    'onRemoved',
    function () {
      const state = nodeFileState.get(node)
      if (state) {
        if (state.input) {
          state.input.onchange = null
          state.input = null
        }
        if (state.folderInput) {
          state.folderInput.onchange = null
          state.folderInput = null
        }
        if (state.batch) {
          state.batch.cancelled = true
          state.batch.controller?.abort()
        }
      }
    },
    { warn, label: 'file-input cleanup', order: 'before' }
  )
}

// ---------------------------------------------------------------------------
// M2: paste-to-add (Ctrl+V and the free "Paste Image" menu item both land
// on `node.pasteFiles`, installed below -- see file header for the hook
// citations).
// ---------------------------------------------------------------------------

const UPLOAD_ROUTE = '/upload/image'
const ADD_ROUTE = '/eps_image_grid/add'
//: 2026-08-21 perf round: the pack's own frame route (`routes_image_grid.py`
//: `GET /eps_image_grid/frame`) -- `preview=` -> a real, DOWNSCALED, disk-
//: cached webp thumbnail; no `preview` -> the full PNG frame. The same
//: `preview` toggle core's `/view` uses, ON PURPOSE: core's own Open/Save/
//: Copy Image menu items take `img.src`, DELETE `preview`, and re-fetch --
//: so they land on the full frame, exactly as they did against `/view`.
const FRAME_ROUTE = '/eps_image_grid/frame'
//: The `preview=` value both URL shapes carry -- core's `Comfy.PreviewFormat`
//: spelling. `/view` honors it as format;quality (no resize); the frame route
//: treats ANY `preview` value as "the thumbnail".
const PREVIEW_PARAM = 'webp;80'
//: Every buffer ref's `subfolder` is `eps_image_grid/<grid_uuid>`
//: (`image_grid_store.py`'s `_refs_for`) -- `uuidFromRef` peels the uuid
//: back out to address the frame route.
const REF_SUBFOLDER_PREFIX = 'eps_image_grid/'

/**
 * node -> the last server-reported `generation` (a cache token for the
 * buffer's CONTENTS -- `image_grid_store.py`'s `buffer_generation`,
 * manifest mtime in ms) seen for that node. M2 (roadmap "100 files ~=
 * 5,050 loads"): defaults to `0` (unknown yet, e.g. before the first
 * `/list`/`/add` response) via `getBufferGeneration` below rather than
 * `undefined`, so `imageUrlForRef`'s `v=` param is always present and the
 * URL shape never depends on whether a generation has been observed.
 */
const bufferGenerationByNode = new WeakMap()

function getBufferGeneration(node) {
  return bufferGenerationByNode.get(node) || 0
}

/**
 * Records *data*'s `generation` field for *node*, if present and numeric.
 * Called after every response that carries one (`/list`, `/add` today --
 * `/clear`/`/clone` may gain it later; this tolerates either). Absent/
 * non-numeric `generation` (an older backend, or a response shape that
 * never carries one) leaves the LAST-KNOWN value untouched -- never resets
 * to `0` -- so display URLs stay keyed off the most recent truth this node
 * has actually seen, not a fresh guess on every call.
 */
function noteBufferGeneration(node, data) {
  if (data && typeof data.generation === 'number') {
    bufferGenerationByNode.set(node, data.generation)
  }
}

/**
 * A core-style `/view` URL for one buffer ref (`{filename, subfolder,
 * type}`) -- same identity query-param shape already observed for every
 * OTHER thumbnail this node shows (core's own `ui.images` handling), plus
 * two independent, both-optional decorations appended AFTER those identity
 * params (in this fixed order) so `refFromImageSrc` can keep parsing just
 * `filename`/`subfolder`/`type` back out of either a plain or a decorated
 * URL:
 *
 *  - `preview: true` appends core's own `Comfy.PreviewFormat` resize hint
 *    (`preview=webp;80`, confirmed against this rig's `server.py` `/view`
 *    handler: `preview_info = query['preview'].split(';')` ->
 *    format/quality, format constrained to webp/jpeg) -- a COMPRESSED
 *    thumbnail, DISPLAY-only (`setNodeImagesFromRefs`). Never used for a
 *    pixel-consuming path (Copy image, clipspace add) -- those derive a
 *    full-res URL from a REF directly (`preview` omitted) instead of
 *    trusting an on-screen `<img>`'s `.src` -- see `fullResImageUrl`.
 *  - `epoch` becomes a `v=<epoch>` cache-token param, REPLACING the old
 *    per-render `rand=Math.random()` (M2, roadmap "100 files ~= 5,050
 *    full-resolution loads" -- `rand=` defeated the browser cache on
 *    EVERY repaint, not just every append). Buffer frames are append-only
 *    while a buffer lives (`image_grid_store.py`'s `_next_frame_filename`:
 *    "never reuses a name" -- true only WITHIN one generation), but
 *    `clear()` is a plain `rmtree` and the next append restarts numbering
 *    from `0001.png` -- verified in `image_grid_store.py` before removing
 *    `rand=` outright, since a fully stable URL would then show a STALE
 *    cached frame after Clear -> re-add reuses a name. `epoch` is the
 *    server's own `generation` (`image_grid_store.py`'s
 *    `buffer_generation`, manifest mtime): identical -- therefore
 *    cacheable -- for any two calls describing the SAME buffer contents;
 *    different the moment a Clear could have replaced what a given
 *    filename points to. Defaults to `0`; see `getBufferGeneration`.
 *    **2026-08-21:** `epoch` is now only the FALLBACK key -- a ref that
 *    carries its own per-frame `mtime` (every `/list`/`/add`/`/remove`/
 *    `/clone` response, `with_frame_mtimes`) is keyed on that instead
 *    (`cacheKeyForRef`), so an UNCHANGED frame keeps its URL across
 *    appends; the buffer-wide generation re-keyed all N frames per run.
 *
 * Exported for tests. DISPLAY thumbnails no longer come from here at all
 * -- `thumbUrlForRef` (the frame route) is the grid's image source;
 * `preview: true` here survives as the degrade target when a thumb 404s.
 */
export function imageUrlForRef(ref, { preview = false, epoch = 0 } = {}) {
  const params = new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder || '',
    type: ref.type || 'output'
  })
  if (preview) params.set('preview', PREVIEW_PARAM)
  params.set('v', String(cacheKeyForRef(ref, epoch)))
  return api.apiURL(`/view?${params.toString()}`)
}

/**
 * The per-frame mtime a ref carries (int ms -- `/list`/`/add`/`/remove`/
 * `/clone` responses since the 2026-08-21 perf round, `image_grid_store.
 * with_frame_mtimes`), or `0` when it has none: core's own `ui.images` refs
 * (the `executed` merge), an older backend, or a frame the server couldn't
 * stat. Pure.
 */
function refMtime(ref) {
  const value = ref && ref.mtime
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * The `v=` cache key for one ref: that FILE's own mtime when the ref
 * carries it, else the buffer-wide *epoch* (`generation`) exactly as
 * before. Per-frame first because a frame file's mtime moves only when THAT
 * file is (re)written -- a fresh append, or a post-Clear re-add reusing its
 * name -- while the generation moved on EVERY append and re-keyed all N
 * unchanged frames per run (the re-download + re-encode storm the owner
 * hit on large buffers). Pure.
 */
function cacheKeyForRef(ref, epoch) {
  return refMtime(ref) || epoch || 0
}

/**
 * The grid uuid a buffer ref belongs to, read back out of its `subfolder`
 * (`eps_image_grid/<uuid>`, `type: output` -- `image_grid_store.py`'s
 * `_refs_for`), or `null` for anything that isn't one of this store's own
 * refs (a foreign `ui.images` ref, a stale shape). The uuid is validated
 * with the same regex the backend applies, so the frame route only ever
 * sees an addressable id. Pure.
 */
function uuidFromRef(ref) {
  const subfolder = String((ref && ref.subfolder) || '')
  if (!subfolder.startsWith(REF_SUBFOLDER_PREFIX)) return null
  if (((ref && ref.type) || 'output') !== 'output') return null
  const uuid = subfolder.slice(REF_SUBFOLDER_PREFIX.length)
  return GRID_UUID_RE.test(uuid) ? uuid : null
}

/**
 * The DISPLAY url for one buffer ref (2026-08-21 perf round): the pack's
 * own frame route, `/eps_image_grid/frame?uuid=&filename=&preview=webp;80&
 * v=<key>` -- a genuinely DOWNSCALED, disk-cached webp thumbnail
 * (`image_grid_store.thumbnail_path`), served with a long `immutable`
 * cache lifetime because the `v=` key (`cacheKeyForRef`: the frame's own
 * mtime, else *epoch*) names one exact set of bytes. Param order is fixed
 * (uuid, filename, preview, v); `refFromImageSrc` parses this shape back
 * into a `{name, subfolder, type}` ref, and core's own Open/Save/Copy Image
 * items (which delete `preview` from `img.src` and re-fetch) land on the
 * same route's full-PNG branch. Falls back to `imageUrlForRef(ref,
 * {preview: true})` -- core's `/view` -- for a ref this store doesn't own
 * (`uuidFromRef` null), which is also what `createThumbImage`'s `onerror`
 * degrades to when the frame route answers 404. Exported for tests.
 */
export function thumbUrlForRef(ref, { epoch = 0 } = {}) {
  const uuid = uuidFromRef(ref)
  if (!uuid || !ref.filename) return imageUrlForRef(ref, { preview: true, epoch })
  const params = new URLSearchParams({ uuid, filename: ref.filename })
  params.set('preview', PREVIEW_PARAM)
  params.set('v', String(cacheKeyForRef(ref, epoch)))
  return api.apiURL(`${FRAME_ROUTE}?${params.toString()}`)
}

/**
 * Replaces the node's displayed thumbnails with *refs* (the whole buffer,
 * same shape the backend's `ui.images` always sends) and shows the GRID
 * (`imageIndex = null`, core's own "no single image focused" sentinel --
 * FORMAT.md §6.6 "Identity is STABLE; refresh is CHEAP", 2026-07-21).
 * Previously this focused the LAST image (`imgs.length - 1`), which was the
 * owner-reported "paste shows one image, no way back to the grid until you
 * switch tabs" regression -- a paste-add should surface the new thumbnail
 * IN the grid, not replace the grid view. Shared with the Clear path's
 * empty case, and with `refreshFromBuffer` below (the 2026-07-20 display-
 * on-load/undo fix) -- every caller hands it the SAME ref shape, so a
 * load-triggered refresh renders identically to a just-added image.
 *
 * Repaint-on-load (Mac-only fix 2026-07-21, see file header for the full
 * writeup): setting `.src` starts an async fetch+decode and returns
 * immediately -- every caller here repaints ONCE, right after this
 * function returns, long before any of these images can possibly have
 * finished loading over a slow/remote connection. Litegraph's own render
 * loop redraws every animation frame regardless (`LGraphCanvas.ts`'s
 * `startRendering`/`draw()`), but only actually REPAINTS a layer when its
 * `dirty_canvas`/`dirty_bgcanvas` flag is set -- confirmed in source, not
 * assumed -- so an image that finishes loading AFTER that one repaint
 * never appears until something ELSE marks the canvas dirty (switching
 * tabs, moving the node, undoing again...). On localhost this race is
 * invisible (images load fast enough to already be ready at that one
 * repaint); over the Mac's LAN link to the PC they routinely aren't, which
 * is the "undo clears the grid" report. Each image's own `onload` now
 * repaints individually -- the same idiom litegraph's own
 * `LGraphNode.prototype.loadImage()` helper already uses for exactly this
 * problem (`this.setDirtyCanvas(true)` from the image's own `load`
 * listener) -- so whichever image is slowest to arrive is also the one
 * that gets the canvas its final, correct paint, independent of how the
 * rest finished. Correct and cheap for ANY client, including a fast one
 * (an extra repaint of an already-correct canvas is a no-op visually);
 * `onerror` only logs -- a broken thumbnail must not repeatedly retrigger
 * anything.
 */
/**
 * Deduplicating merge of buffer refs: *existing* first (buffer order),
 * then any *incoming* not already present. Key is the full identity core
 * itself uses to build a /view URL (`type|subfolder|filename`).
 *
 * Returns `{refs, added}` -- and, deliberately, `refs` IS `existing` (same
 * array identity) when nothing was added, so callers can skip pointless
 * re-renders and, more importantly, keep the `node.images ===
 * store.images` identity equality intact (see `syncCoreOutputStore`).
 * Pure; exported for tests/test_image_grid_js.py.
 */
/**
 * The bare filename to transmit for *file* — never a path.
 *
 * A `webkitdirectory` pick names every File after its position in the tree
 * (`shots/2/IMG_1865.PNG` via `webkitRelativePath`, and `file.name` itself
 * carries the folder on the browsers Eric hit), which core's upload route
 * cannot write (see `uploadImageFile`). Strips BOTH separators — a Windows
 * client talking to a POSIX server (and the reverse) is this pack's normal
 * case, so trusting one separator would fix only half the users. Falls back
 * to a generic name rather than an empty one, since core 400s a blank
 * filename outright.
 *
 * Pure; exported for tests.
 */
export function basenameForUpload(file) {
  const raw = String(file?.name ?? '')
  const cut = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'))
  const base = (cut >= 0 ? raw.slice(cut + 1) : raw).trim()
  return base || 'image.png'
}

/** One ref's identity, the same triple core builds a /view URL from. */
function refKey(ref) {
  return `${ref?.type || 'output'}|${ref?.subfolder || ''}|${ref?.filename || ''}`
}

export function mergeBufferRefs(existing, incoming) {
  const base = Array.isArray(existing) ? existing : []
  const extra = Array.isArray(incoming) ? incoming : []
  const keyOf = refKey
  const seen = new Set(base.map(keyOf))
  const additions = []
  for (const ref of extra) {
    if (!ref || !ref.filename) continue
    const key = keyOf(ref)
    if (seen.has(key)) continue
    seen.add(key)
    additions.push(ref)
  }
  if (!additions.length) return { refs: base, added: 0 }
  return { refs: base.concat(additions), added: additions.length }
}

//: Core's own `UUID_PATTERN` (`types/nodeIdentification.ts`): a subgraph
//: locator is only valid when the subgraph id matches it.
const CORE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The key core files *node*'s outputs under in `app.nodeOutputs`, or null
 * when it cannot be proven (the caller then leaves the store alone, the
 * pre-v1.2.0 degrade).
 *
 * PROVEN from the 1.52.7 frontend source, both directions of the identity
 * check `syncCoreOutputStore` exists to satisfy:
 *  - READ -- `litegraphService.ts` `unsafeUpdatePreviews` does
 *    `nodeOutputStore.getNodeOutputs(this)` =
 *    `app.nodeOutputs[nodeToNodeLocatorId(node)]` (`nodeOutputStore.ts`), and
 *    `nodeToNodeLocatorId` (`workflowStore.ts`) is `isSubgraph(node.graph) ?
 *    createNodeLocatorId(node.graph.id, node.id) : createNodeLocatorId(null,
 *    node.id)`, with `isSubgraph = (g) => g?.isRootGraph === false`
 *    (`typeGuardUtil.ts`).
 *  - WRITE -- the `executed` handler (`app.ts`) stores a run's outputs through
 *    `setNodeOutputsByExecutionId` -> `executionIdToNodeLocatorId(rootGraph,
 *    "3:2")` (`graphTraversalUtil.ts`) = `createNodeLocatorId(<the graph
 *    `traverseSubgraphPath` reaches through SubgraphNode 3's `.subgraph`>.id,
 *    "2")`, i.e. the same `<immediate-containing-subgraph-uuid>:<id>`
 *    (`createNodeLocatorId`: `${subgraphUuid}:${nodeId}`, valid only for a
 *    UUID-shaped subgraph id and an id with no ':').
 * The key names the DEFINITION, so it is identical for every instance of a
 * shared definition -- one grid object, one key.
 *
 * Refuses (null): a graph that is neither `app.graph` nor a genuine Subgraph
 * of THIS workflow (`rootGraphOf(graph) === app.graph` -- the nested analogue
 * of the root `node.graph !== app.graph` stale-instance guard, so a node left
 * over from a replaced graph never writes), a non-UUID subgraph id, or an id
 * containing ':'. UNCONFIRMED until the rig runs a nested grid.
 */
function coreOutputLocator(node) {
  const graph = node?.graph
  if (!graph || !app.graph) return null
  if (graph === app.graph) return String(node.id)
  if (graph.isRootGraph !== false) return null
  if (rootGraphOf(graph) !== app.graph) return null
  const subgraphId = String(graph.id ?? '')
  const nodeId = String(node.id ?? '')
  if (!CORE_UUID_RE.test(subgraphId) || !nodeId || nodeId.includes(':')) return null
  return `${subgraphId}:${nodeId}`
}

/**
 * Makes core's own output store agree with the buffer -- THE root fix for
 * the owner's longest-lingering grid bug ("a new image becomes the focus
 * and there is no way back to the full grid", reported across several
 * rounds; root-caused and reproduced live 2026-07-27).
 *
 * Mechanism, verified in this rig's frontend 1.45.21 source, then
 * reproduced live in one call: `litegraphService.ts` wires EVERY node's
 * `onDrawBackground` to `updatePreviews`, which re-renders whenever
 * `node.images !== store.images` -- an ARRAY-IDENTITY comparison against
 * `app.nodeOutputs[locator].images` -- and re-renders FROM THE STORE
 * (`useNodeImage.ts` `showPreview()`: `node.imageIndex = null; node.imgs =
 * elements`). Core's `executed` handler REPLACES that store entry with
 * just the refs a Run reported (`ui.images` = only the newly-appended
 * ones, by design, for output-panel cleanliness). So after every append,
 * the store says "this node's images = [the new one]", our refresh says
 * otherwise on `node` itself -- and the very next repaint takes the
 * store's side. Every earlier fix here rewrote `node.imgs`/`node.images`
 * and lost by construction: repair-then-clobber, once per repaint,
 * forever. (The pane-based checks that "verified" those fixes never ran
 * real draws -- the browser pane's degenerate viewport -- which is exactly
 * how it kept shipping.)
 *
 * The fix writes the store THROUGH the same assignment shape the store's
 * own `setOutputsByLocatorId` uses (`app.nodeOutputs[locator] = outputs`),
 * with the SAME array instance that goes on `node.images` -- after which
 * `updatePreviews`' identity check is EQUAL, core stops re-rendering, and
 * any independent `showPreview()` that does run renders the full buffer
 * anyway. Both sides of the identity comparison are ours now.
 *
 * Locator (`coreOutputLocator` above): for a root-graph node core keys the
 * store by `String(node.id)` (`nodeToNodeLocatorId`); inside a SUBGRAPH the
 * locator is subgraph-scoped (`<uuid>:<id>`), and writing the plain id would
 * hit some unrelated root node's entry. Until v1.2.0 a non-root grid kept
 * the old imgs-only behavior (safe, just un-hardened -- the focus-clobber
 * bug above stayed live for it) rather than guessing keys; v1.2.0 (owner ask
 * 2026-10-03, FORMAT.md §7.10) writes the proven subgraph key instead.
 * Exported for tests.
 */
export function syncCoreOutputStore(node, refs) {
  try {
    if (!node || !app?.nodeOutputs) return
    const locator = coreOutputLocator(node)
    if (!locator) return
    if (refs && refs.length) {
      app.nodeOutputs[locator] = { images: refs }
    } else if (app.nodeOutputs[locator]) {
      // Empty buffer: remove the entry outright (mirrors the store's own
      // removal path) so a repaint can't resurrect stale refs.
      delete app.nodeOutputs[locator]
    }
  } catch (error) {
    warn('syncCoreOutputStore failed', error)
  }
}

export function setNodeImagesFromRefs(node, refs) {
  markBufferSettled(node) // see writeFocusWidget's docstring -- both branches count as a settle.
  if (!refs || !refs.length) {
    node.imgs = []
    node.images = undefined
    node.imageIndex = null
    syncCoreOutputStore(node, [])
    return
  }
  // Unchanged-content short-circuit (2026-07-27, same round as the
  // focus-clobber root fix): the forced post-run reconcile calls this on
  // EVERY finished execution, including runs that appended nothing -- and
  // unconditionally rebuilding meant resetting `imageIndex` (yanking a
  // user out of an image they'd enlarged, once per queued run) and
  // re-creating every <img> for no reason. When the list is
  // content-identical to what's already shown, only re-assert the store
  // identity (`node.images`' own array -- NOT the fresh `refs` -- so
  // `updatePreviews`' identity check stays equal) and leave the view,
  // enlarged or grid, exactly where the user put it. Only taken when
  // `node.imgs` is a matching real array -- a fresh/restored node (imgs
  // not yet built) must still fall through and build them.
  //
  // 2026-08-21: "content-identical" now also means no frame FILE changed
  // behind its name -- a ref whose per-frame `mtime` differs from the one
  // shown (a Clear + re-add from another browser reusing `0001.png`) is a
  // real content change and falls through to the rebuild; a ref that
  // merely LEARNED its mtime (first shown keyless via the `executed`
  // merge, now keyed by the forced `/list`) adopts the key in place,
  // without a reload -- `adoptFrameKeys`.
  const aligned =
    Array.isArray(node.images) &&
    Array.isArray(node.imgs) &&
    node.images.length === node.imgs.length
  if (
    aligned &&
    node.images.length === refs.length &&
    refs.every((ref, i) => refKey(ref) === refKey(node.images[i])) &&
    !refs.some((ref, i) => {
      const incoming = refMtime(ref)
      const shown = refMtime(node.images[i])
      return incoming && shown && incoming !== shown
    })
  ) {
    adoptFrameKeys(node, refs)
    syncCoreOutputStore(node, node.images)
    return
  }
  // Thumbnails only here (the frame route, `thumbUrlForRef`) -- never the
  // full-res fetch `imageUrlForRef`'s default gives. Pixel-consuming paths
  // (Copy image, clipspace add) derive their own full-res URL from a REF
  // instead of trusting this `.src` (see `fullResImageUrl`), and the
  // focused single-image view swaps the full frame in on its own
  // (`installFocusedFullResSwap`).
  //
  // 2026-08-21: an `Image` whose url is UNCHANGED is reused as-is (same
  // element, already decoded, no request) -- rebuilding every <img> for
  // every ref whenever the list differed meant N new loads per append even
  // with cacheable urls. Keyed by `refKey`; a reused element's `__epsRef`
  // is refreshed so the focus swap always sees the current ref.
  const epoch = getBufferGeneration(node)
  const reusable = new Map()
  if (aligned) {
    node.images.forEach((ref, i) => {
      const img = node.imgs[i]
      if (img) reusable.set(refKey(ref), img.__epsThumbOf || img)
    })
  }
  const imgs = refs.map((ref) => {
    const url = thumbUrlForRef(ref, { epoch })
    const previous = reusable.get(refKey(ref))
    if (previous && previous.__epsUrl === url) {
      previous.__epsRef = ref
      return previous
    }
    return createThumbImage(node, ref, url)
  })
  node.imgs = imgs
  // SAME array instance on both sides of updatePreviews' identity check --
  // load-bearing, see syncCoreOutputStore's docstring. Never clone here.
  node.images = refs
  node.imageIndex = null
  syncCoreOutputStore(node, refs)
}

/**
 * One thumbnail `<img>` for *ref* at *url* (`thumbUrlForRef`). Tagged with
 * the ref and url it was built from (`__epsRef`/`__epsUrl` -- what
 * `setNodeImagesFromRefs`' reuse and `adoptFrameKeys` key on, and what
 * `ensureFocusedFullRes` reads to fetch the full frame). `onerror`
 * degrades ONCE to core's `/view?preview=` for this frame -- an older
 * backend without the frame route, or a frame PIL couldn't thumbnail
 * (`thumbnail_path` -> 404) -- then warns if that fails too. Listeners
 * attached BEFORE `.src` (belt-and-suspenders -- image loads are always
 * async in every real browser, so ordering can't actually matter, but this
 * matches the safer convention).
 */
function createThumbImage(node, ref, url) {
  const img = new Image()
  img.__epsRef = ref
  img.__epsUrl = url
  img.onload = () => node.setDirtyCanvas(true, true)
  img.onerror = () => {
    if (!img.__epsDegraded) {
      img.__epsDegraded = true
      img.src = imageUrlForRef(ref, { preview: true, epoch: getBufferGeneration(node) })
      return
    }
    warn(`image failed to load: ${ref.filename}`)
  }
  img.src = url
  return img
}

/**
 * In-place key adoption for the unchanged-content short-circuit (2026-08-21):
 * for every position where the INCOMING ref carries a per-frame `mtime` the
 * SHOWN one lacks, swap the ref into `node.images[i]` (the SAME array --
 * its identity is the store identity, `syncCoreOutputStore`; only the
 * element changes) and re-tag the displayed thumbnail with the url it
 * would now be built from, WITHOUT touching `.src`. The bytes are the same
 * file either way -- a keyless ref only ever comes from core's `ui.images`
 * in the `executed` merge, and the forced `/list` that keys it follows
 * within the same run -- so the next rebuild reuses the element instead of
 * re-fetching a frame that was loaded moments ago. Never downgrades: a
 * shown ref that already has an mtime keeps it (a DIFFERENT mtime never
 * reaches here -- the caller treats that as a content change).
 */
function adoptFrameKeys(node, refs) {
  const epoch = getBufferGeneration(node)
  for (let i = 0; i < refs.length; i++) {
    const incoming = refs[i]
    if (!refMtime(incoming) || refMtime(node.images[i])) continue
    node.images[i] = incoming
    const img = node.imgs[i]
    const thumb = img && (img.__epsThumbOf || img)
    if (thumb && thumb.__epsUrl) {
      thumb.__epsRef = incoming
      thumb.__epsUrl = thumbUrlForRef(incoming, { epoch })
    }
  }
}

//: node -> `{index, thumb, full}` while a full-resolution `Image` stands in
//: for the thumbnail at `node.imgs[index]` (`ensureFocusedFullRes`).
const focusSwapByNode = new WeakMap()

/**
 * Keeps the FOCUSED tile full-resolution while every other cell stays a
 * thumbnail (2026-08-21 perf round; file header point 2). Core's single-
 * image view (`useImagePreviewWidget.ts` `renderPreview`, "Draw
 * individual") draws `node.imgs[imageIndex]` at `Math.min(dw / w, dh / h,
 * 1)` -- it never scales UP -- so a 256 px thumb focused in a 600 px node
 * would paint a postage stamp. Called from the `onDrawBackground` wrap
 * (`installFocusedFullResSwap`) on every draw, BEFORE the preview widget
 * paints that frame:
 *  - a focused tile whose element is one of our thumbs starts (once) a
 *    full-res load (`imageUrlForRef(ref)`, cached on the thumb as
 *    `__epsFull`) and keeps drawing the thumb until it has LOADED -- an
 *    unloaded `Image` has `naturalWidth === 0`, which core would draw as
 *    nothing -- then swaps the loaded element into `node.imgs[imageIndex]`
 *    IN PLACE (same `imgs` array; `node.images` -- the store identity -- is
 *    never touched);
 *  - the moment focus moves (another index, Escape/`x`, a rebuild that
 *    replaced `node.imgs`) the thumb goes back where the full stood, so the
 *    grid view is homogeneous again (`is_all_same_aspect_ratio`'s compact-
 *    mode decision compares `naturalWidth/naturalHeight` exactly; one
 *    full-res element among thumbs could flip it).
 * Re-focusing a tile whose full frame already loaded swaps instantly.
 * Idempotent and cheap: a handful of property reads per draw. Exported for
 * tests (a pure function of the node's own state plus the `Image` it
 * creates).
 */
export function ensureFocusedFullRes(node) {
  const imgs = node.imgs
  const index = node.imageIndex
  const swap = focusSwapByNode.get(node)
  if (swap && (index !== swap.index || !Array.isArray(imgs) || imgs[swap.index] !== swap.full)) {
    if (Array.isArray(imgs) && imgs[swap.index] === swap.full) imgs[swap.index] = swap.thumb
    focusSwapByNode.delete(node)
  }
  if (index == null || !Array.isArray(imgs)) return
  const current = imgs[index]
  if (!current || !current.__epsUrl || current.__epsThumbOf) return
  const ref = current.__epsRef
  if (!ref || !ref.filename) return
  let full = current.__epsFull
  if (!full) {
    full = new Image()
    full.__epsThumbOf = current
    full.onload = () => {
      full.__epsLoaded = true
      node.setDirtyCanvas?.(true, true) // the next draw performs the swap
    }
    full.onerror = () => {
      current.__epsFull = null // give up quietly; the thumb keeps drawing
    }
    full.src = imageUrlForRef(ref, { epoch: getBufferGeneration(node) })
    current.__epsFull = full
  }
  if (!full.__epsLoaded) return
  imgs[index] = full
  focusSwapByNode.set(node, { index, thumb: current, full })
}

/**
 * Wraps (never replaces) *node*'s `onDrawBackground` -- core's prototype
 * hook (`litegraphService.ts` `addDrawBackgroundHandler`, the
 * `updatePreviews` call) stays first-class; `ensureFocusedFullRes` runs
 * just before it. `LGraphCanvas.drawNodeShape` calls `onDrawBackground`
 * every draw, ahead of `drawNodeWidgets` (where the image preview widget
 * paints), so a swap takes effect in the same frame. Vue nodes (§7.5)
 * never call it -- and never read `node.imgs` either, so nothing is lost
 * there. Guarded per instance, mirroring the other `install*` wrappers.
 */
function installFocusedFullResSwap(node) {
  if (node.__epsGridFocusSwapInstalled) return
  node.__epsGridFocusSwapInstalled = true
  chainHook(
    node,
    'onDrawBackground',
    function () {
      ensureFocusedFullRes(this)
    },
    { warn, label: 'focused full-res swap', order: 'before' }
  )
}

// ---------------------------------------------------------------------------
// Focused Emit (owner ask 2026-08-23): "if you have a single image in focus
// (double click to make it large) the widget should only output that one
// image." Focus itself (`node.imageIndex`) is entirely core's own single-
// image-view click handling -- there is no hook to intercept the moment a
// double-click sets or clears it, so the same "poll a cheap pure function
// from a draw-time hook" idiom `ensureFocusedFullRes`/
// `installFocusedFullResSwap` right above already established for this
// EXACT property is reused here rather than inventing a second mechanism.
//
// `currentFocusedFrameId`/`syncFocusFromView` are the VIEW -> WIDGET
// direction (double-click focus/unfocus, Escape/the close button, and any
// content-changing refresh that already resets `imageIndex` to `null` on
// its own -- Clear, a bulk add, or deleting ANY tile, focused or not,
// `setNodeImagesFromRefs`'s existing unconditional behavior). The reverse
// direction, WIDGET -> VIEW (a workflow reopened with `focus` already
// serialized, restoring the enlarged view `imageIndex` itself never
// survives a save), is `restoreFocusedView` below, in the "display-on-load"
// section where it's actually called from (`refreshFromBuffer`).
// ---------------------------------------------------------------------------

/**
 * The identity (an on-disk frame filename, e.g. `"0007.png"`) of the frame
 * currently shown ENLARGED via `node.imageIndex` -- the SAME per-frame
 * identity the backend's `focus` widget is keyed by (`nodes_image_grid.py`'s
 * `run()`). `''` when nothing is focused (`node.imageIndex == null`) or the
 * index doesn't (yet) resolve against `node.images` (a transient mid-
 * rebuild state -- the next draw settles it). `node.images` is the SAME ref
 * array `node.imgs`' thumbnails were built from (`setNodeImagesFromRefs`,
 * both `refs.map(...)`-built together, same length/order by construction),
 * so this never needs to touch `node.imgs` itself. Pure; exported for tests.
 *
 * A buffer of ONE frame is never focused: core's `renderPreview` sets
 * `imageIndex = 0` by itself whenever there is a single image, so the index
 * says nothing about what the user wants. Recording it kept the first
 * collected frame focused after more arrived, and Emit then sent only that
 * one (seen live 2026-12-22, `Collect only` from an empty grid).
 */
export function currentFocusedFrameId(node) {
  const index = node.imageIndex
  if (index == null || !Array.isArray(node.images) || node.images.length < 2) return ''
  const ref = node.images[index]
  return ref && typeof ref.filename === 'string' ? ref.filename : ''
}

/**
 * Whether *node*'s buffer view has settled at least once since this JS
 * instance was (re)created -- `true` once `setNodeImagesFromRefs` (any
 * branch, including the empty one) or `clearNodePreview` has actually run
 * for it. `node.images` being a real array already implies this, but an
 * emptied buffer sets `node.images = undefined` right back (both call
 * sites), so a plain `Array.isArray` check alone can't tell "genuinely
 * empty, settled" apart from "not loaded yet" -- see `writeFocusWidget`'s
 * docstring for why that distinction is load-bearing. A per-instance flag
 * (not a WeakSet) matches this file's own `node.__eps*` idiom, and needs no
 * cleanup: a tab switch/undo/reload always hands every node a FRESH object
 * (file header, "Identity is STABLE"), so the flag naturally starts unset
 * again for it.
 */
function markBufferSettled(node) {
  node.__epsGridBufferSettled = true
}

/**
 * Writes *value* into the hidden `focus` widget's real `.value`, then fires
 * its `.callback`, if any -- the exact `writeUuid` idiom already established
 * above for `grid_uuid` (a widget's `.callback` is a NOTIFICATION hook, not
 * a setter, so `.value =` must happen first) -- so the graph dirties and the
 * lead's run-count estimator recomputes. No-op when *value* already matches
 * the widget's current one, so calling this every draw from
 * `syncFocusFromView` costs nothing once settled and never spams the
 * callback/dirty machinery for an unchanged view.
 *
 * A CLEARING write (*value* `''`) is additionally held back until *node*'s
 * buffer has settled at least once (`markBufferSettled`) -- the second
 * half of the tab-switch/undo/reload focus bug (rig-caught): a freshly
 * rebuilt node's `imageIndex` reads `null` for TWO different reasons that
 * this draw-time poll can't otherwise tell apart -- a genuine unfocus
 * (Clear, a bulk add, deleting a tile, all of which only ever happen AFTER
 * a settle) versus simply "not restored yet" (the widget's `.value`
 * already holds the persisted `focus` from `configure()`, but
 * `node.images`/`imageIndex` won't exist until the async
 * `refreshFromBuffer` -> `restoreFocusedView` finishes). A draw landing in
 * that window -- routine; `installFocusWidgetSync` polls every frame while
 * the refresh is a real network round trip -- would otherwise write `''`
 * here FIRST, wiping the persisted value out from under
 * `restoreFocusedView` before it ever runs; the very next save would then
 * serialize an empty `focus`, permanently losing "this frame is focused"
 * even though the user never touched anything. A non-empty write (the user
 * -- or a successful restore -- just focused a tile) is never held back;
 * that's always a real, intentional value.
 *
 * "Settled" means settled BY THIS FILE (`setNodeImagesFromRefs`,
 * `clearNodePreview`) -- never "`node.images` is an array". Until
 * 2026-11-02 an array there counted as a settle too, and that is exactly
 * what core's own preview path produces on an undo or a tab switch: the
 * output store survives both (`ChangeTracker.store()/restore()` snapshot
 * `nodeOutputs`; undo loads with `clean = false`), so core's
 * `updatePreviews` found `node.images !== store.images` on the first draw,
 * set `node.images` itself and started `showPreview()` -- whose `onLoaded`
 * callback nulls `imageIndex` (useNodeImage.ts, unconditional, after ALL
 * its full-res loads land). The next draw then saw an array + a null index,
 * passed this guard, and wiped the persisted focus before `/list` could
 * restore it (reproduced on the rig, both orders: images faster than
 * `/list` and `/list` faster than images). `adoptPreservedOutputs` now
 * keeps core's path from ever starting; this guard is the backstop.
 *
 * Every write here is a change the user (or a run) made to persisted
 * state, so it is also recorded as its own undo step (`captureUndoStep`)
 * -- without that, the next canvas action's capture bundled it in, and
 * undoing that action silently un-focused the grid (owner report
 * 2026-11-02; the tracker only captures at mouse-up, while the focus
 * itself is set by core one draw later and written here the draw after).
 */
function writeFocusWidget(node, value) {
  const widget = getFocusWidget(node)
  if (!widget || widget.value === value) return
  if (!value && !node.__epsGridBufferSettled) return
  widget.value = value
  if (typeof widget.callback === 'function') {
    widget.callback(value, app.canvas, node)
  }
  captureUndoStep()
}

/**
 * Records the graph's current state as its own undo step, if the frontend
 * exposes its change tracker (1.52.7: `captureCanvasState`; older builds:
 * `checkState`, which 1.52.7 still accepts but deprecation-warns once). A
 * no-op inside core's own guards -- mid-load, mid-undo/redo, inside a
 * `before-change`/`after-change` transaction -- exactly as a mouse-up
 * capture would be, so it can never corrupt the history it is keeping
 * honest. Never throws. Returns whether a capture was requested; exported
 * for tests.
 */
export function captureUndoStep() {
  try {
    const tracker = app.extensionManager?.workflow?.activeWorkflow?.changeTracker
    if (!tracker) return false
    if (typeof tracker.captureCanvasState === 'function') {
      tracker.captureCanvasState()
      return true
    }
    if (typeof tracker.checkState === 'function') {
      tracker.checkState()
      return true
    }
  } catch (error) {
    warn('undo-step capture failed', error)
  }
  return false
}

/**
 * The node-level "emission is narrowed" affordance the owner's ask calls
 * for. This node draws no persistent count/readout of its own to attach a
 * badge to, so this reuses the file's OWN established idiom for a transient
 * status string instead: mutating a widget's `.label` (the visible text,
 * distinct from its stable `.name` lookup key) while a state is active --
 * exactly `runAddBatch`'s `Cancel (n/total)` button-label mutation. Shown on
 * `mode` (always present, always visible, right next to the widget that
 * actually decides whether a Run reads it) only while it would truly change
 * what a Run does: Emit mode AND a resolved focus value -- Collect (and,
 * v0.98.0, Collect only -- `run()`'s class docstring: "Collect and Collect
 * only both ignore `focus` entirely") ignores `focus` entirely, so hinting
 * "narrowed" there would be misleading. The `=== MODE_EMIT_VALUE` check
 * below already excludes Collect only for free -- no separate clause
 * needed, and Emit All too (v0.104.0: it ignores `focus`, it means all of
 * them). Idempotent; safe to call every draw.
 */
function updateFocusHint(node, focusValue) {
  const modeWidget = findWidget(node, MODE_WIDGET_NAME)
  if (!modeWidget) return
  const narrowed = Boolean(focusValue) && modeWidget.value === MODE_EMIT_VALUE
  modeWidget.label = narrowed ? `${MODE_WIDGET_NAME} — 1 focused, emitting only it` : undefined
}

/**
 * Keeps the hidden `focus` widget -- the backend signal that narrows an
 * Emit run to exactly one frame -- in lockstep with the node's OWN view
 * state (`node.imageIndex`), and keeps the on-canvas hint (`updateFocusHint`)
 * matching it, every draw. See this section's own header comment for why a
 * draw-time poll is the right mechanism here (no interception point exists
 * for the moment `imageIndex` itself changes). Exported for tests.
 */
export function syncFocusFromView(node) {
  const value = currentFocusedFrameId(node)
  writeFocusWidget(node, value)
  updateFocusHint(node, value)
}

/**
 * Adopts core's PRESERVED output-store entry for a freshly rebuilt *node*
 * -- the refs this file itself put there (`syncCoreOutputStore`) before an
 * undo, a redo or a tab switch -- as if it were a `/list` result, BEFORE
 * core's own `updatePreviews` can render it (2026-11-02, owner report "the
 * image grid keeps forgetting its state" on undo and tab switch).
 *
 * Core keeps `app.nodeOutputs` across both: `ChangeTracker.store()`
 * snapshots it at `deactivate()` and `restore()` puts it back, and
 * `undo()` calls `loadGraphData(prevState, false, ...)` with `clean =
 * false`, so the entry is simply still there. Every node object is new
 * after either, though, so on the first draw `updatePreviews` finds
 * `node.images !== store.images`, assigns `node.images` itself and starts
 * `showPreview()`: N full-res `/view` loads, and then -- whenever the
 * slowest one lands, long after this file's `/list` has already settled
 * and restored the focused frame on a LAN -- `onLoaded` does
 * `node.imageIndex = null; node.imgs = elements` unconditionally
 * (useNodeImage.ts). That late null was then read by the draw-time poll as
 * a real unfocus and written into the `focus` widget. Reproduced on the
 * rig in both orders (see `writeFocusWidget`).
 *
 * Running ahead of core in the same `onDrawBackground` (this file's wrap
 * is outermost; core's hook is the prototype's) closes it at the source:
 * `setNodeImagesFromRefs` makes `node.images` and the store entry one
 * identity again, so core's identity check is equal on every draw and its
 * load never starts; `restoreFocusedView` then re-applies the persisted
 * `focus` against the very same refs. The thumbnails come back from the
 * browser cache (same `thumbUrlForRef` urls as before the switch), so the
 * grid -- or the enlarged frame -- is on screen in the first frame instead
 * of after a `/list` round trip. The `/list` that `onConfigure`/`attach`
 * schedule still runs and stays authoritative: an undo past a Clear, or a
 * frame added from another machine, is reconciled by it exactly as before
 * (`setNodeImagesFromRefs`' content check). Same locator rule as
 * `syncCoreOutputStore` -- root-graph nodes only; a subgraph grid keeps
 * core's rendering. Returns whether it adopted anything; exported for tests.
 *
 * Once settled it still guards that identity on every draw: core replaces
 * the whole output store with a COPY of its snapshot when the load ends
 * (`ChangeTracker.restore()`), which can land after the first draw. Same
 * frames in a new array is that copy, so ours is put back; different frames
 * are a real change and stay core's/`installExecutedMerge`'s business.
 */
export function adoptPreservedOutputs(node) {
  if (!node) return false
  if (!node.graph || !app?.graph || node.graph !== app.graph) return false
  const entry = app.nodeOutputs?.[String(node.id)]
  const refs = entry && Array.isArray(entry.images) ? entry.images : null
  if (!refs || !refs.length) return false
  if (node.__epsGridBufferSettled) {
    const shown = node.images
    if (
      refs !== shown &&
      Array.isArray(shown) &&
      shown.length === refs.length &&
      refs.every((ref, i) => refKey(ref) === refKey(shown[i]))
    ) {
      syncCoreOutputStore(node, shown)
    }
    return false
  }
  setNodeImagesFromRefs(node, refs)
  restoreFocusedView(node)
  return true
}

/**
 * Wraps (never replaces) *node*'s `onDrawBackground`, stacking onto
 * whatever `installFocusedFullResSwap` above already installed there --
 * both react to the same `imageIndex` property; each preserves and calls
 * its own captured `original`, the same chaining idiom
 * `installCopyImageMenuItem` uses for `getExtraMenuOptions`. Guarded per
 * instance, mirroring every other `install*` wrapper in this file.
 *
 * Installed LAST of the draw wraps in `attach()`, so it is the outermost
 * and runs first on every draw -- load-bearing for
 * `adoptPreservedOutputs`, which must beat core's `updatePreviews` (the
 * innermost, prototype-level hook) to the store-identity check, and must
 * precede `syncFocusFromView` in the same draw so the restored index is
 * what the poll reads. Vue nodes (§7.5) never call `onDrawBackground`, so
 * neither runs there.
 */
function installFocusWidgetSync(node) {
  if (node.__epsGridFocusWidgetSyncInstalled) return
  node.__epsGridFocusWidgetSyncInstalled = true
  chainHook(
    node,
    'onDrawBackground',
    function () {
      adoptPreservedOutputs(this)
      syncFocusFromView(this)
    },
    { warn, label: 'focus widget sync', order: 'before' }
  )
}

// ---------------------------------------------------------------------------
// v0.98.0 "Collect only" link dimming (owner ask: while collecting, make
// everything downstream of the grid visibly look disconnected, like the EPS
// Number Controller's unticked-row wire -- WITHOUT actually unplugging
// anything, since an IMAGE input has no fallback value the way a Number
// Controller's target does; nodes_image_grid.py's run() returns a silent
// `ExecutionBlocker` triple instead). See LINK_COLOR_OWNER_KEY/
// LINK_COLOR_RESYNC_HOOK above for the cross-file convention with
// distributor.js this section honors.
//
// **Does `link.color` survive a save?** No -- checked directly against this
// rig's bundled frontend (`comfyui_frontend_package`'s `LLink.ts`/
// `LGraph.ts` source maps). `LLink.prototype.asSerialisable()` (and the
// deprecated array `serialize()`) copy exactly `{id, origin_id, origin_slot,
// target_id, target_slot, type, parentId}` -- `color` is never one of them,
// on either the whole-graph or the per-node path. Symmetrically, EVERY link
// restore on load (`LGraph.prototype.configure`) rebuilds links via
// `LLink.createFromArray`/`LLink.create`, both of which only ever read
// those same fixed fields from the saved JSON -- so a link's `.color` is
// PURELY an in-memory, this-session-only annotation: a workflow saved while
// dimmed carries no colour information at all, and every fresh graph load
// hands every link a brand-new `LLink` instance whose `.color` starts
// `undefined` regardless of what the previous session's canvas showed. The
// practical upshot: nothing here can ever leave a PERMANENTLY grey link
// baked into a save -- the worst a stale dim could do is last until the
// next `reconcileLinkDimming` call, which the hooks below make immediate.
// -- and this is also WHY `dimStash` below needs no persistence of its own:
// a link that predates this JS module's own load, or that survives a tab
// switch/undo/redo/reload, is a BRAND NEW `LLink` object every time (the
// same rebuild `LLink.createFromArray`/`create` above performs), so there
// is never a "previous session's colour" to remember across one of those
// events -- only within one link object's own live-object lifetime
// (connect -> toggle Collect only on and off, or connect -> disconnect).
//
// **Vue nodes ("New node design").** Checked directly against this rig's
// bundled frontend: `components/graph/GraphCanvas.vue` always renders the
// classic `<canvas id="graph-canvas">` underneath, and only gates the Vue
// node-BODY overlay (`LGraphNode.vue`, widgets/title only -- it contains no
// link/wire/connection code of its own at all) behind
// `shouldRenderVueNodes`. `LGraphCanvas.ts`'s own link-drawing path
// (`drawConnections`/`renderLink`, which is what actually reads
// `link.color || LGraphCanvas.link_type_colors[link.type] || ...`) has no
// Vue-nodes awareness whatsoever -- wires are ALWAYS drawn by the classic
// canvas renderer, in both modes. So this section's dimming applies
// identically whether Vue nodes are on or off; nothing here is
// canvas-renderer-specific.

//: Per-link-instance stash of "the colour to restore when this file stops
//: dimming this link" -- keyed by the LLink OBJECT itself (its identity IS
//: its lifetime; see the serialization note above for why that's the only
//: span that ever matters). `{color}` wraps the value so `undefined` (by
//: far the common case -- "usually undefined", per the owner ask) is
//: distinguishable from "never stashed at all".
const dimStash = new WeakMap()

/** Every link id currently wired to one of *node*'s three dimmable outputs
 * (`DIMMABLE_OUTPUT_NAMES`) -- the "should be dimmed" candidate set while
 * Collect only is active. Tolerates a missing/malformed `.links` array the
 * same way every other slot-walk in this pack does. Exported for tests. */
export function outputLinkIds(node) {
  const ids = []
  for (const name of DIMMABLE_OUTPUT_NAMES) {
    const output = node.outputs?.find((o) => o && o.name === name)
    const links = output?.links
    if (Array.isArray(links)) {
      for (const id of links) {
        if (id !== null && id !== undefined) ids.push(id)
      }
    }
  }
  return ids
}

/**
 * Dims or restores *node*'s three output links to match its CURRENT `mode`
 * widget value -- ALWAYS DERIVED, never assumed (FORMAT.md §7.9's rebuild
 * law), so it is safe -- and required -- to call this from every place
 * that can change either the mode or the wiring: the `mode` widget's own
 * callback, the `onConfigure` wrap (covers load/undo/redo/tab-switch/a
 * pasted node's own restore -- every one of those goes through
 * `LGraphNode.configure()`, which fires `onConfigure` at the very end),
 * `onConnectionsChange` (a link freshly landing on -- or leaving -- an
 * output while already in Collect only), and `onRemoved` (`forceUndim`,
 * belt-and-suspenders -- see that installer's own docstring).
 *
 * Reconciles against `node.__epsGridDimmedLinkIds` (this file's own
 * tracking set, a plain per-instance `Set` -- a rebuild always hands this
 * node a fresh object per FORMAT.md §7.9, so it starts empty again exactly
 * when it should): anything tracked that is no longer in the CURRENT
 * "should be dimmed" set (mode left Collect only, the link was
 * disconnected, or `forceUndim`) is restored -- its stashed pre-dim colour
 * put back EXACTLY (`dimStash`, "usually `undefined`"), its
 * `LINK_COLOR_OWNER_KEY` tag cleared, and its TARGET node's
 * `LINK_COLOR_RESYNC_HOOK` invited to reassert its own colour if it has
 * one (see that constant's own docstring for why). Anything newly desired
 * that nobody owns is dimmed: its current colour stashed first, then
 * overwritten to `DIM_LINK_COLOR` and tagged as owned. A link another owner
 * has claimed is left alone -- not recoloured, not re-tagged, not tracked --
 * and retried on the next reconcile (switcher.js's / save_image.js's /
 * checkpoint_switcher.js's rule; until 2026-11-15 this file painted over it
 * and took the tag, so the other owner could never restore its colour).
 *
 * v1.2.0 (owner ask 2026-10-03, FORMAT.md §7.10): when one of those links
 * ends at a SubgraphNode input -- or this grid sits INSIDE a subgraph and its
 * link ends at the subgraph's output node -- the wire the user sees goes on
 * past the boundary as a SEPARATE link in the other graph's own table, so
 * the id-based tracking above (this node's own graph only) stopped dimming
 * at the boundary. `reconcileContinuationDimming` (below) extends the very
 * same dim / exact-restore / owner-tag / resync-hook semantics to those
 * continuation links, tracked by link OBJECT (link ids are only unique per
 * graph). Flat wiring never reaches it: the id-based passes above are
 * unchanged byte for byte.
 *
 * Change-gated (`setDirtyCanvas` only when something actually moved) and
 * wrapped by every caller in try/catch, matching this file's other
 * `install*`/sync helpers; never throws itself either way. Exported for
 * tests.
 */
export function reconcileLinkDimming(node, { forceUndim = false } = {}) {
  if (!node) return
  const modeWidget = findWidget(node, MODE_WIDGET_NAME)
  const shouldDim = !forceUndim && modeWidget?.value === MODE_COLLECT_ONLY_VALUE
  const graph = node.graph
  const tracked = node.__epsGridDimmedLinkIds || (node.__epsGridDimmedLinkIds = new Set())
  const desired = shouldDim ? new Set(outputLinkIds(node)) : new Set()
  let changed = false

  // Restore anything tracked that should no longer be dimmed.
  for (const id of tracked) {
    if (desired.has(id)) continue
    const link = linkById(graph, id)
    if (link && link[LINK_COLOR_OWNER_KEY] === LINK_COLOR_OWNER_GRID) {
      const stash = dimStash.get(link)
      link.color = stash ? stash.color : undefined
      delete link[LINK_COLOR_OWNER_KEY]
      dimStash.delete(link)
      changed = true
      try {
        const target = graph?.getNodeById?.(link.target_id)
        const resync = target?.[LINK_COLOR_RESYNC_HOOK]
        if (typeof resync === 'function') resync()
      } catch (error) {
        warn('link colour resync hook failed', error)
      }
    }
    tracked.delete(id)
  }

  // Frontend 1.52.7 ignores `link.color` on a plain link; this hook makes
  // it draw a link we've claimed in our colour (owned_link_colour.js).
  if (desired.size) ensureOwnedLinkColourHook()

  // Dim anything newly desired that nobody else owns.
  for (const id of desired) {
    const link = linkById(graph, id)
    if (!link) continue
    const owner = link[LINK_COLOR_OWNER_KEY]
    if (owner && owner !== LINK_COLOR_OWNER_GRID) continue
    if (!owner) {
      dimStash.set(link, { color: link.color })
      link.color = DIM_LINK_COLOR
      link[LINK_COLOR_OWNER_KEY] = LINK_COLOR_OWNER_GRID
      changed = true
    }
    tracked.add(id)
  }

  if (reconcileContinuationDimming(node, shouldDim)) changed = true

  if (changed) node.graph?.setDirtyCanvas?.(true, true)
}

/**
 * Whether *link* (a link in *graph*) hands its data across a subgraph
 * boundary: it enters the subgraph's OUTPUT pseudo-node (target id -20, a
 * grid sitting inside a subgraph) or lands on a SubgraphNode's input (a
 * grid feeding one from outside). Anything else is an ordinary same-graph
 * wire with nothing beyond it to dim.
 */
function linkCrossesBoundary(graph, link) {
  if (!link) return false
  if (String(link.target_id) === String(SUBGRAPH_OUTPUT_ID)) return true
  return isSubgraphNode(graph?.getNodeById?.(link.target_id))
}

/**
 * The links BEYOND a subgraph boundary that continue *node*'s dimmable
 * output wires, as `Map<LLink, {graph, targets: Set<node>}>` -- `graph` is
 * the link table the link lives in (so a later restore can check it is
 * still wired) and `targets` the real consuming node(s) at the end of the
 * chain (what the colour-resync hook is invited on, see
 * `LINK_COLOR_RESYNC_HOOK`). Empty for a flat grid.
 *
 * Built from `resolveOutputTargets` (shared, api.js): each result's `hops`
 * lists every `{graph, link}` the walk crossed, first = the grid's own link
 * (already handled by the id-based passes), the rest = the continuations.
 * Boundary hops are verified against the 1.52.7 source -- an inner link of a
 * subgraph is an ordinary LLink (origin id -10 / target id -20) that
 * `LGraphCanvas.drawConnections` draws with its own `link.color` -- so
 * painting it is the same write the flat dim already does.
 *
 * A link inside a subgraph DEFINITION that several SubgraphNode paths share
 * ("3:2" and "4:2" both run the same definition) is ONE link object seen
 * from every instance, carrying a DIFFERENT feed per instance; dimming it
 * for one instance's Collect-only grid would paint a live wire for the
 * others. Such links are left alone (a missed cosmetic dim, never a false
 * one). A wire added or changed INSIDE a subgraph later is picked up by the
 * next reconcile trigger (mode change, connection change, configure, load) --
 * deliberately no extra hooks or polling for a cosmetic. UNCONFIRMED until
 * the rig: that real subgraph IO links repaint with the new colour (read
 * from `drawConnections`, not yet seen on screen).
 */
function continuationLinksOf(node) {
  const found = new Map()
  const root = app.graph
  const graph = node.graph
  if (!root || !graph || !Array.isArray(node.outputs)) return found
  let pathCounts = null
  const isShared = (hopGraph) => {
    if (hopGraph === root) return false
    if (!pathCounts) {
      pathCounts = new Map()
      for (const { node: n } of walkLiveNodes(root)) {
        if (n.subgraph) pathCounts.set(n.subgraph, (pathCounts.get(n.subgraph) || 0) + 1)
      }
    }
    return (pathCounts.get(hopGraph) || 0) > 1
  }
  for (const name of DIMMABLE_OUTPUT_NAMES) {
    const slot = node.outputs.findIndex((o) => o && o.name === name)
    const ids = slot >= 0 ? node.outputs[slot].links : null
    if (!Array.isArray(ids)) continue
    // Only a slot with a boundary-crossing link pays for the resolve.
    if (!ids.some((id) => linkCrossesBoundary(graph, linkById(graph, id)))) continue
    for (const target of resolveOutputTargets(root, node, slot)) {
      for (const hop of target.hops.slice(1)) {
        if (!hop?.link || isShared(hop.graph)) continue
        let entry = found.get(hop.link)
        if (!entry) found.set(hop.link, (entry = { graph: hop.graph, targets: new Set() }))
        entry.targets.add(target.node)
      }
    }
  }
  return found
}

/**
 * The boundary-crossing half of `reconcileLinkDimming` (v1.2.0 nested reach,
 * owner ask 2026-10-03, FORMAT.md §7.10): dims the continuation links
 * `continuationLinksOf` finds while *shouldDim*, and restores every tracked
 * one that is no longer wanted -- with exactly the semantics of the id-based
 * passes: stash the prior colour in `dimStash` before the first dim, put it
 * back EXACTLY on restore, tag/untag `LINK_COLOR_OWNER_KEY` (so
 * distributor.js / bypass.js / number_controller.js keep skipping a link
 * while it is claimed), and give each consuming node's
 * `LINK_COLOR_RESYNC_HOOK` one direct call right after the restores.
 *
 * Tracked per node in `node.__epsGridDimmedNestedLinks` (`Map<LLink, {graph,
 * targets}>`): by link OBJECT, because link ids are only unique within one
 * graph's table, so the flat id `Set` could collide across graphs. A tracked
 * link that is no longer in its graph's table (disconnected meanwhile) is
 * just dropped, like the id-based path. Returns whether anything changed
 * (the caller owns the one repaint). A flat grid with nothing tracked
 * allocates nothing and returns at once.
 */
function reconcileContinuationDimming(node, shouldDim) {
  const tracked = node.__epsGridDimmedNestedLinks
  const desired = shouldDim ? continuationLinksOf(node) : null
  if (!tracked && (!desired || desired.size === 0)) return false
  const nested = tracked || (node.__epsGridDimmedNestedLinks = new Map())
  let changed = false

  const resyncTargets = new Set()
  for (const [link, entry] of nested) {
    if (desired?.has(link)) continue
    const stillWired = graphLink(entry.graph, link.id) === link
    if (stillWired && link[LINK_COLOR_OWNER_KEY] === LINK_COLOR_OWNER_GRID) {
      const stash = dimStash.get(link)
      link.color = stash ? stash.color : undefined
      delete link[LINK_COLOR_OWNER_KEY]
      dimStash.delete(link)
      changed = true
      for (const target of entry.targets) resyncTargets.add(target)
    }
    nested.delete(link)
  }
  // ONE direct resync call per consuming node, AFTER every link of this pass
  // is released: a chain through several subgraphs ends at the same node for
  // each of its continuation links, and a call between two restores would
  // let that node see the second link still claimed.
  for (const target of resyncTargets) {
    try {
      const resync = target?.[LINK_COLOR_RESYNC_HOOK]
      if (typeof resync === 'function') resync()
    } catch (error) {
      warn('link colour resync hook failed', error)
    }
  }

  if (desired) {
    for (const [link, entry] of desired) {
      if (link[LINK_COLOR_OWNER_KEY] !== LINK_COLOR_OWNER_GRID) {
        dimStash.set(link, { color: link.color })
        link.color = DIM_LINK_COLOR
        link[LINK_COLOR_OWNER_KEY] = LINK_COLOR_OWNER_GRID
        changed = true
      }
      nested.set(link, entry)
    }
  }
  return changed
}

/**
 * Chains *node*'s `mode` widget callback (never replaces it -- this file's
 * established `writeUuid`/`writeFocusWidget` idiom) so switching to or from
 * Collect only re-derives the dim immediately, the moment the user picks
 * it from the combo. Guarded on the WIDGET (not the node), matching
 * `installFocusWidgetSync`'s own per-hook guard shape.
 */
function installModeDimSync(node) {
  const widget = findWidget(node, MODE_WIDGET_NAME)
  if (!widget || widget.__epsGridDimSyncInstalled) return
  widget.__epsGridDimSyncInstalled = true
  chainHook(
    widget,
    'callback',
    function () {
      reconcileLinkDimming(node)
    },
    { warn, label: 'link dim sync (mode callback)' }
  )
}

/**
 * Chains *node*'s `onConnectionsChange` (never replaces) so a link freshly
 * landing on -- or leaving -- one of the three dimmable outputs while
 * already in Collect only is caught immediately, without waiting for the
 * next draw or mode change. Fires unconditionally on every connect/
 * disconnect on this node (input included) rather than filtering by slot
 * name/type: `reconcileLinkDimming` is cheap (three named outputs, its own
 * change-gated repaint) and fully idempotent, so there is no real cost to
 * paying for it on every call, unlike distributor.js's considerably more
 * expensive growth/type-adoption pass.
 */
function installLinkDimConnectionsSync(node) {
  if (node.__epsGridLinkDimConnectionsWrapped) return
  node.__epsGridLinkDimConnectionsWrapped = true
  chainHook(
    node,
    'onConnectionsChange',
    function () {
      reconcileLinkDimming(this)
    },
    { warn, label: 'link dim sync (onConnectionsChange)' }
  )
}

/**
 * Chains *node*'s `onRemoved` (never replaces) to restore every link this
 * file is still dimming before *node* is torn down. Belt-and-suspenders: an
 * ordinary node removal already disconnects (and so destroys) every
 * attached link on its own, so there is normally nothing left to restore by
 * the time this runs -- but a link this file failed to release for any
 * other reason must never outlive the node that dimmed it, carrying a
 * `LINK_COLOR_OWNER_GRID` tag nothing will ever clear again.
 *
 * v1.2.0: for the boundary CONTINUATION links (`reconcileContinuationDimming`)
 * this is not belt-and-suspenders but the only release -- they live in the
 * OTHER graph's table, so removing this node never disconnects them, and one
 * left tagged would stay grey forever. They are restored from the tracked
 * link-object map, which needs nothing from the node's (already torn-down)
 * wiring.
 */
function installLinkDimCleanup(node) {
  if (node.__epsGridLinkDimCleanupWrapped) return
  node.__epsGridLinkDimCleanupWrapped = true
  chainHook(
    node,
    'onRemoved',
    function () {
      reconcileLinkDimming(this, { forceUndim: true })
    },
    { warn, label: 'link dim cleanup (onRemoved)', order: 'before' }
  )
}

/**
 * `POST /upload/image` (core's own route) -- returns `{name, subfolder,
 * type}` on success, throws otherwise. Reimplemented directly (see file
 * header) rather than importing `useNodeImageUpload`'s `uploadFile`.
 *
 * *signal* (M2, optional): an `AbortController.signal` a batch (
 * `runAddBatch`) passes through so a Cancel click aborts an in-flight
 * upload rather than waiting for it to finish first. Confirmed against the
 * installed frontend's `ComfyApi.prototype.fetchApi` source that it spreads
 * its whole options bag straight into the real `fetch()` call (`fetch(this
 * .apiURL(route), {cache: 'no-cache', ...options, headers})`), so a
 * `{signal}` here reaches the browser unmodified -- not a guess.
 * `undefined` (every non-batch caller) is simply "no signal", identical to
 * omitting the option entirely.
 */
async function uploadImageFile(file, signal) {
  const formData = new FormData()
  // ALWAYS send an explicit BASENAME, never `file.name` implicitly (owner
  // bug 2026-07-29, "Adding a folder fails", reproduced on the rig): a
  // `webkitdirectory` pick gives every File a name carrying its folder
  // (`Eric/IMG_1865.PNG`), and `FormData.append(name, file)` sends that
  // whole string as the multipart filename. Core's `/upload/image` then
  // does `filepath = join(upload_dir, normpath(subfolder), filename)` while
  // only ever `makedirs`-ing the SUBFOLDER part (`server.py` ~400-420), so
  // the directory implied by the FILENAME never exists and the write dies
  // with `FileNotFoundError: ...\Input\Eric\IMG_1865.PNG` -- a 500, his
  // exact traceback. `append`'s third argument overrides the transmitted
  // filename, so one basename fixes every folder pick. Same-basename
  // collisions across different subfolders are fine: core auto-suffixes
  // `name (1).ext` (and short-circuits byte-identical re-uploads).
  formData.append('image', file, basenameForUpload(file))
  const response = await api.fetchApi(UPLOAD_ROUTE, { method: 'POST', body: formData, signal })
  if (!response.ok) {
    throw new Error(`upload failed (HTTP ${response.status})`)
  }
  return response.json()
}

/**
 * `POST /eps_image_grid/add` -- appends the just-uploaded file (its
 * `{name,subfolder,type}` from `uploadImageFile`) to *node*'s buffer.
 * Returns `{ok, uuid, images, generation}` on success, throws otherwise.
 *
 * *uuidOverride* (M2, optional -- roadmap risk #1 "uuid remint race"): a
 * batch (`runAddBatch` via `addFilesToBuffer`/`addClipspaceToBuffer`)
 * captures `currentUuid(node)` ONCE, before its loop starts, and passes it
 * here for every item so a debounced collision-sweep remint mid-batch
 * can't send the tail of a long batch into a DIFFERENT buffer than the
 * head. Falsy (every non-batch caller, e.g. a single Ctrl+V or asset-drop
 * add) falls back to reading `currentUuid(node)` fresh, exactly the old
 * behavior. *signal*: see `uploadImageFile`'s docstring.
 */
async function addUploadToBuffer(node, uploaded, uuidOverride, signal) {
  const uuid = uuidOverride || currentUuid(node)
  if (!GRID_UUID_RE.test(uuid)) {
    throw new Error('node has no valid grid_uuid yet')
  }
  const response = await api.fetchApi(ADD_ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uuid,
      filename: uploaded.name,
      subfolder: uploaded.subfolder || '',
      type: uploaded.type || 'input'
    }),
    signal
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON body -- fall through to the status check below.
  }
  if (!response.ok) {
    const message = data && data.error ? data.error : `HTTP ${response.status}`
    throw new Error(message)
  }
  return data
}

//: M2 (roadmap "make 20-100 images pleasant"): how often a batch refreshes
//: the displayed grid mid-flight -- every Kth item, plus always once at the
//: end. K=10 per the brief; tune here if 20-100-image batches ever want a
//: different cadence.
const BATCH_REFRESH_INTERVAL = 10

/**
 * Best-effort aggregate toast for ONE finished batch -- replaces the old
 * per-file `console.warn` (still there, but no longer the only signal) with
 * a single added/skipped/failed summary. Reuses `notifyClipboard`'s toast
 * idiom (same `app.extensionManager?.toast?.add?.()` call, same shape) but
 * NOT its per-node cooldown -- a batch summary is inherently one
 * deliberate event per batch, never spam.
 */
function notifyBatchResult(node, { noun, added, skipped, failed, cancelled }) {
  const total = added + skipped + failed
  if (!total) return
  const parts = [`added ${added}`]
  if (skipped) parts.push(`skipped ${skipped}`)
  if (failed) parts.push(`failed ${failed}`)
  const detail = `${cancelled ? 'Cancelled -- ' : ''}${parts.join(', ')} of ${total} ${noun}.`
  try {
    if (app.extensionManager?.toast?.add) {
      app.extensionManager.toast.add({
        severity: failed ? 'warn' : 'info',
        summary: node.title || NODE_TITLE,
        detail,
        life: 6000
      })
      return
    }
  } catch (error) {
    warn('batch toast failed', error)
  }
  console.info(PREFIX, detail)
}

/**
 * Runs *addOne(item, signal)* sequentially over *items* (never concurrent
 * -- our own atomic manifest writes are not safe against truly concurrent
 * appends from the same process, the same reasoning this file has always
 * used for a single-file batch). Shared by `addFilesToBuffer`'s file loop
 * AND `addClipspaceToBuffer`'s 'all' mode (M2 #8, "apply the same
 * batching/refresh discipline to both") so both get the identical M2
 * package instead of two drifting copies:
 *
 *  - the display refresh is HOISTED out of the per-item loop -- every
 *    `BATCH_REFRESH_INTERVAL`th item and unconditionally once more at the
 *    end, reusing the LAST successful response's whole-buffer `images`
 *    (never a fresh `/list` round trip mid-batch: the bug this whole
 *    rewrite exists for -- 100 files used to mean ~5,050 image loads,
 *    roadmap M2). A redundant final call when the loop already refreshed
 *    on the exact last item is cheap on purpose: `setNodeImagesFromRefs`'s
 *    own unchanged-content short-circuit makes a repeat of identical refs
 *    a no-op rebuild.
 *  - the INVOKING button (M3: *buttonLabel*, which of `ADD_IMAGES_BUTTON_
 *    LABEL`/`ADD_FOLDER_BUTTON_LABEL` started this particular batch --
 *    defaults to the "Add images..." button so `addFilesToBuffer`'s other
 *    callers, paste and drop, are unchanged; found by NAME, which never
 *    changes even while `.label` -- the PAINTED text -- does) mutates
 *    `.label` to `Cancel (n/total)` for the duration, restored to whatever
 *    it showed before in a `finally` regardless of how the batch ends.
 *    This reconciles the brief's two framings of the same mechanism --
 *    "show progress" and "the button becomes Cancel" -- as ONE label that
 *    does both: it names the count AND is the click target that aborts.
 *    The OTHER button stays at its idle label throughout (only the one
 *    that actually started the batch shows progress), but a click on
 *    EITHER still cancels -- see `handleAddButtonClicked`'s docstring.
 *  - cooperative cancel: *batchState.cancelled* is checked every
 *    iteration, AND an `AbortController` (its `.signal` handed to
 *    *addOne*) aborts whatever request is actually in flight -- so a
 *    cancel during a slow upload doesn't have to wait for that upload to
 *    finish first. An aborted request's rejection is NOT counted as a
 *    failure.
 *  - ONE aggregate toast at the end (`notifyBatchResult`), never one per
 *    item.
 *  - silent-skip detection: the backend fails SOFT (HTTP 200, buffer
 *    unchanged) on an unreadable file (`append_uploaded_image`'s
 *    docstring) -- *previousLength* starts from *node*'s OWN currently-
 *    displayed buffer length (cheap, synchronous, no extra round trip
 *    needed just to seed a baseline) and is compared against each
 *    response's `images.length`: unchanged == skipped, grew == added.
 *
 * Refuses to start a SECOND concurrent batch for the same node (returns
 * immediately, logging a warning) -- the button-click cancel path only
 * guards the button's own second click; a drop or paste arriving while a
 * picker-driven batch is still running must not run two loops appending to
 * the same manifest at once.
 *
 * *addOne* must resolve to `{images, generation?}` (the `/eps_image_grid/
 * add` response shape `addUploadToBuffer` already returns) or throw/reject
 * -- a per-item failure is caught here, counted, and does not stop the
 * rest of the batch (the long-standing "fails soft per item" contract).
 *
 * Returns `{added, skipped, failed, cancelled}`. Never throws.
 */
async function runAddBatch(
  node,
  items,
  addOne,
  { noun = 'images', buttonLabel = ADD_IMAGES_BUTTON_LABEL } = {}
) {
  const total = items.length
  if (!total) return { added: 0, skipped: 0, failed: 0, cancelled: false }

  const state = getNodeFileState(node)
  if (state.batch && !state.batch.done) {
    warn(
      'a batch is already in progress for this node; ignoring the new add request until it finishes'
    )
    return { added: 0, skipped: 0, failed: 0, cancelled: false }
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const batchState = { cancelled: false, controller, done: false }
  state.batch = batchState

  // M3: targets whichever button actually started this batch (defaults to
  // "Add images..." -- see the docstring above) -- NOT always
  // ADD_IMAGES_BUTTON_LABEL, so the folder picker's own button shows its
  // own progress instead of silently updating the other one.
  const buttonWidget = findWidget(node, buttonLabel)
  const idleLabel = (buttonWidget && buttonWidget.label) || buttonLabel

  let added = 0
  let skipped = 0
  let failed = 0
  let lastImages = null
  // Seed 0 when nothing is displayed yet: an EMPTY buffer displays
  // `images: undefined` (setNodeImagesFromRefs' empty branch), and 0 is its
  // true length -- so a silent skip on the very FIRST file of a fresh
  // buffer still counts as skipped, not added. (A restored-but-unfetched
  // non-empty buffer also lands here; its first add then can't be
  // distinguished from a skip either way, and counting it as added is the
  // better default -- identical behavior to the null-seed this replaces.)
  let previousLength = Array.isArray(node.images) ? node.images.length : 0

  try {
    for (let i = 0; i < total; i++) {
      if (batchState.cancelled) break

      if (buttonWidget) {
        buttonWidget.label = `Cancel (${i + 1}/${total})`
        node.setDirtyCanvas(true, true)
      }

      try {
        const result = await addOne(items[i], controller?.signal)
        noteBufferGeneration(node, result)
        const images = Array.isArray(result?.images) ? result.images : null
        if (images) {
          lastImages = images
          if (previousLength !== null && images.length === previousLength) {
            skipped++
          } else {
            added++
          }
          previousLength = images.length
        }
      } catch (error) {
        if (batchState.cancelled) break // an abort() surfaces as a rejection here -- not a real failure.
        failed++
        warn('batch add failed for one item', error)
      }

      if (lastImages && (i + 1) % BATCH_REFRESH_INTERVAL === 0) {
        setNodeImagesFromRefs(node, lastImages)
        node.setDirtyCanvas(true, true)
      }
    }
  } finally {
    if (lastImages) {
      setNodeImagesFromRefs(node, lastImages)
      node.setDirtyCanvas(true, true)
    }
    if (buttonWidget) {
      buttonWidget.label = idleLabel
      node.setDirtyCanvas(true, true)
    }
    batchState.done = true
    if (state.batch === batchState) state.batch = null
    notifyBatchResult(node, { noun, added, skipped, failed, cancelled: batchState.cancelled })
  }

  return { added, skipped, failed, cancelled: batchState.cancelled }
}

/**
 * Uploads and appends every image `File` in *files* to *node*'s buffer, in
 * the given order (sort happens at the CALL SITES that need it --
 * `ensureFileInput`'s picker and `installDragAndDrop`'s Finder-files
 * branch, via `sortFilesForIngest` -- not here, so a Ctrl+V/paste-file
 * batch, which is usually one or two images anyway, is unaffected). M2
 * rewrite (roadmap-eps-image-grid.md M2): the display refresh used to run
 * INSIDE this loop, once per file, rebuilding an `Image()` for every ref in
 * the WHOLE buffer on every single iteration (100 files ~= 5,050 loads) --
 * now hoisted into `runAddBatch`'s shared K-and-final cadence, which also
 * gives this path progress/cancel/aggregate-toast for free.
 *
 * The batch's `grid_uuid` is captured ONCE, before the loop starts
 * (roadmap risk #1, "uuid remint race") -- see `addUploadToBuffer`'s
 * docstring for why.
 *
 * A *files* list with nothing image-shaped is a silent no-op (`false`,
 * unchanged contract). Never throws -- per-file failures are caught and
 * counted by `runAddBatch`.
 *
 * *buttonLabel* (M3, optional): which button's `.label` `runAddBatch`
 * shows progress/Cancel on -- defaults to "Add images..." (unchanged for
 * this function's other callers, paste/drop/the image picker); the M3
 * folder picker (`startFolderBatch`) passes `ADD_FOLDER_BUTTON_LABEL` so
 * ITS OWN button reflects progress instead.
 */
export async function addFilesToBuffer(node, files, { buttonLabel = ADD_IMAGES_BUTTON_LABEL } = {}) {
  const imageFiles = Array.from(files || []).filter(isImageFile)
  if (!imageFiles.length) return false

  const uuid = currentUuid(node) // captured ONCE for the whole batch -- see docstring above.
  await runAddBatch(
    node,
    imageFiles,
    async (file, signal) => {
      const uploaded = await uploadImageFile(file, signal)
      return addUploadToBuffer(node, uploaded, uuid, signal)
    },
    { buttonLabel }
  )
  return true
}

/**
 * Installs `node.pasteFiles` (FORMAT.md §6.6). This is the exact hook
 * core's own paste pipeline calls -- both a real Ctrl+V while this node is
 * selected (via `usePaste.ts`, gated on `isImageNode(node)`; see
 * `previewMediaType` in `attach()` for why that's true even on an empty
 * buffer) and the free "Paste Image" menu item (`canPasteImage`, gated on
 * `typeof node.pasteFiles === 'function'`) land here. Never throws --
 * `addFilesToBuffer` already fails soft per file.
 */
function installPasteFiles(node) {
  node.pasteFiles = (files) => {
    void addFilesToBuffer(node, files)
    return true
  }
}

// ---------------------------------------------------------------------------
// Drag-and-drop onto the node (2026-07-22 owner fix: dropping an image from
// the assets panel loaded its embedded workflow instead of adding it to the
// grid) -- see file header "Drag onto the node wins over workflow-load" for
// the full writeup + citations.
// ---------------------------------------------------------------------------

//: Custom MIME type the assets panel's own drag-start sets
//: (`platform/assets/schemas/mediaAssetSchema.ts`'s `MIME_ASSET_INFO`,
//: confirmed set by `platform/assets/components/MediaAssetCard.vue`'s
//: `dragStart()` -- file header) -- a JSON-encoded `{filename, subfolder,
//: type}` (core's `ResultItem` shape) pointing at a file the server
//: ALREADY has (an output or input asset), not raw bytes.
const MIME_ASSET_INFO = 'application/x-comfy-asset-info'

/**
 * Whether *e* (a `dragover`/`dragenter` `DragEvent`) looks like it's
 * carrying something this node can accept -- mirrors
 * `composables/node/useNodeDragAndDrop.ts`'s own `isDraggingFiles` exactly
 * (no stable import path for a plain extension script, file header): a
 * real file item, OR a `text/uri-list` entry (which the assets panel
 * ALWAYS also sets alongside its own `MIME_ASSET_INFO` -- confirmed
 * against `MediaAssetCard.vue`'s `dragStart()`, file header). Installed
 * directly as `node.onDragOver`; `scripts/app.ts`'s own canvas-level
 * `dragover` listener calls this to decide whether to remember this node
 * as the active drop target for the `drop` event that follows.
 */
function isDraggingFiles(e) {
  if (!e?.dataTransfer?.items) return false
  const hasFileItem = Array.from(e.dataTransfer.items).some((item) => item.kind === 'file')
  return hasFileItem || Boolean(e.dataTransfer.types?.includes('text/uri-list'))
}

/**
 * Best-effort `{filename, subfolder, type}` parse of *raw* (the JSON
 * string `dataTransfer.getData(MIME_ASSET_INFO)` returns) -- `null` for
 * anything that isn't valid JSON or lacks a usable `filename`, so a drag
 * from anywhere else that happens to reuse this MIME type is never
 * mistaken for an asset reference.
 */
function parseAssetInfo(raw) {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.filename === 'string' && parsed.filename) return parsed
  } catch {
    // not JSON -- fall through to null
  }
  return null
}

/**
 * Adds a `{filename, subfolder, type}` asset reference (the assets-panel
 * drop payload -- already a file the server has) directly to *node*'s
 * buffer, no upload needed -- the same ref-reuse idiom
 * `addClipspaceImageToBuffer` below uses.
 */
async function addResultItemToBuffer(node, item) {
  const result = await addUploadToBuffer(node, {
    name: item.filename,
    subfolder: item.subfolder || '',
    type: item.type || 'input'
  })
  noteBufferGeneration(node, result)
  if (result && Array.isArray(result.images)) {
    setNodeImagesFromRefs(node, result.images)
  }
  repaintNodeGraph(node)
}

/**
 * Fallback for a `text/uri-list` drop with no usable `MIME_ASSET_INFO`
 * (some other same-origin drag source entirely): fetches the first URI in
 * the list and, if it's actually an image, uploads+adds it exactly like
 * any other dropped file. `false` for anything that doesn't resolve to a
 * same-origin, fetchable image -- callers treat that as "not ours to
 * handle" (falls through to core's own workflow-load handling).
 */
async function addUriListToBuffer(node, dataTransfer) {
  const raw = dataTransfer?.getData('text/uri-list') ?? ''
  const firstLine = raw
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'))
  if (!firstLine) return false

  let url
  try {
    url = new URL(firstLine, location.href)
  } catch {
    return false
  }
  if (url.origin !== location.origin) return false

  try {
    const response = await fetch(url)
    if (!response.ok) return false
    const blob = await response.blob()
    if (!blob.type.startsWith('image/')) return false
    const fileName =
      url.searchParams.get('filename') || firstLine.split('/').pop() || 'dropped-image'
    const file = new File([blob], fileName, { type: blob.type })
    return addFilesToBuffer(node, [file])
  } catch (error) {
    warn('uri-list drop failed', error)
    return false
  }
}

/**
 * Installs `node.onDragOver`/`node.onDragDrop` -- see file header for the
 * full writeup of why these two hooks (and not litegraph's own
 * `onDropFile`, which core's own comment calls "buggy") are what actually
 * gate a canvas-level drop, and exactly why a drop this node claims cannot
 * also fall through to core's workflow-load handling.
 *
 * Checks, in order: real OS files (`dataTransfer.files`, e.g. a drag from
 * Finder/Explorer) via the SAME `addFilesToBuffer` the Ctrl+V/paste-file
 * path already uses; then an assets-panel reference
 * (`MIME_ASSET_INFO` -> `addResultItemToBuffer`, no upload needed); then a
 * bare `text/uri-list` fallback (`addUriListToBuffer`). Returns `false`
 * (never handled) only when NONE of those resolve, letting core's own
 * fallback (workflow-load from a dropped file) run exactly as before for
 * anything genuinely unrelated to this node.
 */
function installDragAndDrop(node) {
  node.onDragOver = isDraggingFiles
  node.onDragDrop = async (e) => {
    const files = Array.from(e?.dataTransfer?.files || [])
    if (files.length) {
      // M1: numeric-aware order before ingest -- FileList order is
      // unspecified by spec, and Windows Explorer can hoist the
      // last-clicked file first; matches the "Add images..." picker path
      // (`ensureFileInput`), which sorts the same way.
      return addFilesToBuffer(node, sortFilesForIngest(files))
    }
    const asset = parseAssetInfo(e?.dataTransfer?.getData(MIME_ASSET_INFO))
    if (asset) {
      await addResultItemToBuffer(node, asset)
      return true
    }
    return addUriListToBuffer(node, e?.dataTransfer)
  }
}

// ---------------------------------------------------------------------------
// Copy image (Mac-only fix 2026-07-21): OS-clipboard image copy needs a
// secure context core doesn't have on Eric's Mac-over-LAN-http setup -- see
// file header for the full writeup.
// ---------------------------------------------------------------------------

/**
 * Whether the OS-clipboard image-copy path -- `navigator.clipboard.write([
 * new ClipboardItem(...)])`, the exact mechanism core's own "Copy Image"
 * menu item uses (`ComfyUI_frontend/src/services/litegraphService.ts`'s
 * `getCopyImageOption`, inside `addNodeContextMenuHandler`) -- is actually
 * usable in THIS browsing context. `Clipboard` and `ClipboardItem` are both
 * `[SecureContext]` in the platform spec: outside a secure context
 * (`https:`, or `localhost`/`127.0.0.1`/`file:`), `navigator.clipboard` and
 * `window.ClipboardItem` don't merely reject -- they don't EXIST
 * (`undefined`). Eric's Mac browses ComfyUI at `http://<pc-ip>:8188` (the
 * Windows PC's LAN address) -- plain http, not localhost -- so
 * `window.isSecureContext` is `false` there, `window.ClipboardItem` is
 * `undefined`, and core's own item disappears with NO replacement
 * (confirmed at the exact line: `if (typeof window.ClipboardItem ===
 * 'undefined') return []`, `litegraphService.ts` line 634). "Copy
 * (Clipspace)" keeps showing because it never touches the Clipboard API at
 * all (`ComfyApp.copyToClipspace`, `scripts/app.ts`, line ~723 of
 * `litegraphService.ts` for where it's added to the menu -- plain
 * `node.imgs`/`node.images` bookkeeping) -- exactly the split the owner
 * reported ("I only see Copy (Clipspace), not Copy Image").
 *
 * This is a BROWSER security boundary, not a ComfyUI or pack bug -- there
 * is no way to put a binary image on the OS clipboard from an insecure
 * origin, full stop. `installCopyImageMenuItem` below exists to degrade
 * GRACEFULLY when this reads false, never to bypass it.
 *
 * Verified against a `ComfyUI_frontend` git checkout at 1.48.3 (this
 * session's scratchpad) -- newer than both the rig's actually-installed
 * `comfyui-frontend-package` 1.45.21 and Eric's real ComfyUI 0.28.1-paired
 * build, so the exact line numbers above are NOT independently confirmed
 * on either of those; the underlying Clipboard-API secure-context gate is
 * a stable web-platform rule with no ComfyUI-version dependency, so it
 * should hold regardless -- re-verify live on 0.28.1 if this citation ever
 * looks wrong.
 */
function canUseOsClipboardImage() {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof window.ClipboardItem !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  )
}

/**
 * The exact image (and its buffer ref, if one lines up) core's OWN
 * "Open/Copy/Save Image" items would target -- mirrors
 * `litegraphService.ts`'s `getExtraMenuOptions` resolution order precisely
 * (a focused single image via `imageIndex`, else a merely-hovered one via
 * `overIndex` while the grid view is showing) so this node's OWN "Copy
 * image" item appears/targets in exactly the same circumstances core's
 * would. `ref` is `node.images[index]` -- the SAME index into the ref
 * array `setNodeImagesFromRefs` builds `node.imgs` from (both are
 * `refs.map(...)`-built together, same length, same order by
 * construction), so it always names the identical buffered frame `img`
 * shows, full quality regardless of what `img.src` itself happens to be
 * decorated with (M2, "compressed thumbnails without degrading Copy" --
 * see `fullResImageUrl`). `{img: null, ref: null}` when nothing resolves
 * (e.g. the grid view with nothing hovered) -- callers must not offer a
 * copy action with nothing to act on.
 */
function currentMenuSelection(node) {
  if (!node.imgs || !node.imgs.length) return { img: null, ref: null }
  let index = null
  if (node.imageIndex != null) index = node.imageIndex
  else if (node.overIndex != null) index = node.overIndex
  if (index == null) return { img: null, ref: null }
  const img = node.imgs[index] || null
  const ref = Array.isArray(node.images) ? node.images[index] || null : null
  return { img, ref }
}

/**
 * The full-RESOLUTION `/view` url for the (*img*, *ref*) pair
 * `currentMenuSelection` resolves -- what core's own Open/Copy/Save Image
 * items would target. M2 ("compressed thumbnails without degrading Copy"):
 * `node.imgs[i].src` may now be a COMPRESSED preview url
 * (`imageUrlForRef(ref, {preview: true, ...})`, the display path) --
 * reading pixels from it directly would silently degrade Copy image and
 * clipspace paste. Resolution order:
 *  1. *ref* (`node.images[index]`, index-aligned with `node.imgs` by
 *     construction) -- always full-res, since `preview` is omitted here.
 *  2. `refFromImageSrc(img.src)` -- a fallback for the (shouldn't-happen-
 *     by-the-invariant-above, but cheap to guard) case where `node.images`
 *     doesn't line up; re-derives a REF from *img*'s own url's identity
 *     params rather than trusting whatever decoration is on it.
 *  3. *img*'s own `.src`, verbatim -- absolute last resort, for a
 *     non-ComfyUI-native image (e.g. a stray `data:`/`blob:` url) that
 *     carries no `filename` param at all; degraded only in the sense that
 *     there is nothing else this function could possibly return.
 * Always carries a `v=` cache key (the ref's own frame mtime when it has
 * one, else the current buffer generation -- `cacheKeyForRef`) --
 * correctness matters even more here than for the display path (see
 * `imageUrlForRef`'s docstring).
 */
function fullResImageUrl(node, img, ref) {
  if (ref && ref.filename) {
    return imageUrlForRef(ref, { epoch: getBufferGeneration(node) })
  }
  const parsed = refFromImageSrc(img.src)
  if (parsed) {
    return imageUrlForRef(
      { filename: parsed.name, subfolder: parsed.subfolder, type: parsed.type },
      { epoch: getBufferGeneration(node) }
    )
  }
  return img.src
}

//: Per-node cooldown so a burst of clicks on the degraded path doesn't
//: stack several identical toasts.
const lastClipboardToastAt = new WeakMap()
const CLIPBOARD_TOAST_COOLDOWN_MS = 4000

/** Best-effort toast via this pack's established `app.extensionManager?.
 * toast?.add?.(...)` convention (`resolution.js`'s `toast()`,
 * `lora_library/controller.js`'s `_toast()`) -- never throws, falls back
 * to `console.info` if the toast surface is missing on some older/newer
 * frontend build. Debounced per node (*lastClipboardToastAt* above) so
 * this reads as one calm explanation, not per-click spam. */
function notifyClipboard(node, detail) {
  const now = Date.now()
  const last = lastClipboardToastAt.get(node) || 0
  if (now - last < CLIPBOARD_TOAST_COOLDOWN_MS) return
  lastClipboardToastAt.set(node, now)
  showToast('info', node.title || NODE_TITLE, detail, {
    life: 6000,
    warn,
    fallback: () => console.info(PREFIX, detail)
  })
}

/**
 * Legacy copy-as-TEXT for an insecure context, where
 * `navigator.clipboard.writeText` is EQUALLY unavailable (see
 * `canUseOsClipboardImage`'s docstring -- the whole `navigator.clipboard`
 * object is `[SecureContext]`, not just `.write`). A hidden, off-screen
 * `<textarea>` + `document.execCommand('copy')` has no secure-context
 * requirement -- it's the pre-Clipboard-API mechanism the modern API
 * replaced, still supported everywhere. Mirrors ComfyUI's OWN fallback for
 * this exact situation almost line for line (`ComfyUI_frontend/src/
 * composables/useCopyToClipboard.ts`'s `legacyCopy()`) -- not a workaround
 * invented for this pack, the same thing core reaches for when its own
 * primary clipboard path fails. Unlike that version, this one also catches
 * a THROWING `execCommand` (rather than letting it propagate) so a caller
 * can still fall through to the new-tab fallback below even if this one
 * fails outright, not just when it returns `false`.
 */
function copyTextViaExecCommand(text) {
  const textarea = document.createElement('textarea')
  textarea.setAttribute('readonly', '')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } catch (error) {
    return false
  } finally {
    textarea.remove()
  }
}

/**
 * OS-clipboard image copy -- the "normal path", only ever called after
 * `canUseOsClipboardImage()` has confirmed the APIs exist. Fetches *url*'s
 * own bytes (plain `fetch`, matching core's OWN `getCopyImageOption`
 * exactly -- `/view` is a CORE route, not one of this pack's own, so
 * there's no reason to route it through `api.fetchApi`) and hands them to
 * `navigator.clipboard.write` as a `ClipboardItem`. *url* is always the
 * FULL-RESOLUTION url (`fullResImageUrl`, M2) -- never a thumbnail's own
 * possibly-compressed `.src`. Still wrapped in try/catch by the caller --
 * a secure context guarantees the API's PRESENCE, not that the write will
 * succeed (the user can deny a clipboard permission prompt, etc).
 */
async function copyImageToOsClipboard(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`fetch failed (HTTP ${response.status})`)
  const blob = await response.blob()
  await navigator.clipboard.write([
    new ClipboardItem({ [blob.type || 'image/png']: blob })
  ])
}

/**
 * Insecure-context degradation (the Mac case). Cannot put a binary image
 * on the OS clipboard -- that's the browser's security boundary, not
 * fixable from here (see `canUseOsClipboardImage`'s docstring) -- so
 * instead this does the best available TWO things, independently,
 * best-effort:
 *   1. Copies *url* as TEXT (`copyTextViaExecCommand` above) -- at least
 *      something lands on the OS clipboard.
 *   2. Opens *url* in a new browser tab, where the BROWSER's OWN native
 *      "Copy Image" (no ComfyUI/secure-context dependency at all) is
 *      available on the image itself.
 * *url* is always the FULL-RESOLUTION url (`fullResImageUrl`, M2), same as
 * `copyImageToOsClipboard` above. Deliberately fully SYNCHRONOUS (no
 * `await` before `window.open`) so the call stays inside the same
 * user-gesture the menu click provides -- anything async first risks the
 * browser treating the tab-open as an unrequested popup and blocking it. A
 * toast always explains why this isn't a real OS image-copy -- never
 * pretend to fix what the browser forbids; "Copy (Clipspace)" remains the
 * one path that works identically in every context, because it never
 * touches the OS clipboard at all.
 */
function degradedCopyImage(node, url) {
  const textCopied = copyTextViaExecCommand(url)
  window.open(url, '_blank', 'noopener')
  notifyClipboard(
    node,
    (textCopied
      ? 'Copied the image link (opened it in a new tab too). '
      : 'Opened the image in a new tab. ') +
      'A real OS image-copy needs a secure context (https, or localhost) -- ' +
      'browsers block it over plain http on a LAN address. In the new tab, ' +
      'right-click the image and choose "Copy Image" for a true OS-' +
      'clipboard copy, or use "Copy (Clipspace)" to stay inside ComfyUI.'
  )
}

/**
 * Installs an EPSImageGrid-owned "Copy image" context-menu item, WRAPPING
 * (never replacing) whatever `getExtraMenuOptions` this node instance
 * already has -- core's own generic per-CLASS handler
 * (`litegraphService.ts`'s `addNodeContextMenuHandler`, installed on the
 * node CLASS's prototype during registration, before any instance exists),
 * so calling it here still runs core's own Open/Copy/Save/Bypass/Clipspace
 * items first, unchanged. Assigning `node.getExtraMenuOptions` creates an
 * OWN, instance-level property that shadows the inherited prototype method
 * for THIS node only (confirmed at the call site, `LGraphCanvas.ts`:
 * `node.getExtraMenuOptions?.(this, options)` -- a plain method call,
 * resolved per-instance) -- the identical "wrap, don't replace" idiom
 * `installPasteFiles`/`installConfigureRefresh` already use elsewhere in
 * this file, so no other node type or instance is ever affected.
 *
 * Always adds the item when there's an image to target (`currentMenuSelection`
 * above); the callback branches on `canUseOsClipboardImage()` at CLICK
 * time (not once at menu-build time) since a browser's secure-context
 * status cannot change between one right-click and the next, but checking
 * fresh costs nothing and avoids any risk of a stale cached read. See
 * `copyImageToOsClipboard`/`degradedCopyImage` above for the two branches.
 *
 * Guarded by `node.__epsGridCopyMenuInstalled` (a plain instance flag,
 * mirroring `installConfigureRefresh`'s `__epsGridConfigureWrapped`) so
 * this wrap can only ever be installed once per node instance -- avoids a
 * chain of stacked wrappers (each adding its own duplicate menu item) if
 * anything ever re-triggers node setup for the same live instance; `attach`
 * already guards against that via `attachedNodes`, this is belt-and-
 * suspenders for the one thing that would visibly regress if it happened.
 */
function installCopyImageMenuItem(node) {
  if (node.__epsGridCopyMenuInstalled) return
  node.__epsGridCopyMenuInstalled = true

  chainHook(
    node,
    'getExtraMenuOptions',
    function (canvas, options) {
      const { img, ref } = currentMenuSelection(node)
      if (img) {
        options.push({
          content: 'Copy image',
          callback: () => {
            const url = fullResImageUrl(node, img, ref)
            if (canUseOsClipboardImage()) {
              copyImageToOsClipboard(url).catch((error) => {
                warn('OS clipboard image copy failed', error)
                notifyClipboard(node, `Copy image failed: ${error?.message || error}`)
              })
            } else {
              degradedCopyImage(node, url)
            }
          }
        })
      }
    },
    { warn, label: 'copy-image menu item' }
  )
}

// ---------------------------------------------------------------------------
// Clipspace copy full-res parity (owner report 2026-09-09): "if you right
// click to copy clipspace from the image grid node, if you copy from the
// grid you get a different image size than if you copy from the 1 up view.
// No matter which view you copy from you should get the same (largest
// possible) size image."
//
// Root cause: `node.imgs` holds 256px disk-cached THUMBNAILS
// (`thumbUrlForRef`, the frame route -- file header's "Thumbnails only
// here" section) for every tile in grid view, and only the one FOCUSED tile
// gets swapped to a genuine full-resolution element
// (`ensureFocusedFullRes`/`installFocusedFullResSwap` above) -- every OTHER
// tile stays a thumbnail regardless of view. Core's `ComfyApp.
// copyToClipspace` (`scripts/app.ts`) copies `node.imgs[i].src` VERBATIM --
// a plain STRING -- into fresh `Image` objects for every `i`; it never
// decodes pixels. So a grid-view copy carried thumbnail urls for every tile
// straight into `ComfyApp.clipspace`, while a focused-view copy happened to
// carry one real full-res `.src` (whichever tile was enlarged) among
// otherwise-thumbnail siblings -- two different result sizes for the exact
// same underlying frame, purely a function of which view was showing when
// the user right-clicked.
//
// `copyToClipspace` is STATIC (confirmed live: `typeof ComfyApp.
// copyToClipspace === 'function'`, no per-instance override point --
// `window.comfyAPI.app.ComfyApp === app.constructor`), so there is no
// `getExtraMenuOptions`-style per-node hook the way `installCopyImageMenuItem`
// above uses for the OS-clipboard "Copy image" item. Wrapped ONCE at module
// scope instead (`installClipspaceCopyFullRes`, called from `init()` at the
// bottom of this file), guarded by `clipspaceCopyWrapped` below -- the same
// "wrap once, chain, never replace" idiom `save_image.js`'s `app.handleFile`
// wrap already uses (§7.5): the `installed`-style flag, a fail-soft
// try/catch around this file's OWN new logic, and calling through to
// *original* unconditionally.
//
// Wrapping the FUNCTION rather than the "Copy (Clipspace)" context-menu
// STRING is deliberate: that label is localized (the installed frontend
// bundle carries `コピー (Clipspace)`, `کپی (Clipspace)`, ...) -- matching
// text would silently stop working for any non-English user and would
// still miss every OTHER caller of the same function (the free "Paste
// (Clipspace)"/selection-toolbox routes all funnel through this one static
// method too). The static function itself is the one locale-independent
// seam every route into clipspace goes through.
//
// PIXEL-CONSUMING EXCEPTION: the file header's M2 section, and
// `thumbUrlForRef`'s own docstring, are explicit that the grid path "never"
// uses full-res urls for `node.imgs` -- this wrap is the documented
// exception, a genuinely pixel-consuming path (a clipspace copy is read
// back as real image bytes elsewhere -- editing, re-upload, a mask). The
// swap below only ever holds for the exact synchronous span
// `copyToClipspace` reads `.src` in, and is undone before this function
// returns; do not "optimise" it back to a thumbnail read.
// ---------------------------------------------------------------------------

/**
 * Runs *fn* with every `node.imgs[i].src` this node has a resolvable
 * full-res ref for temporarily pointed at `imageUrlForRef(node.images[i])`
 * -- the same resolution `fullResImageUrl`'s primary branch already uses --
 * then restores each touched `.src` to its EXACT previous string in a
 * `finally`, whether *fn* returns or throws. Returns whatever *fn* returns.
 *
 * Deliberately does not read or write `node.imageIndex` at all: it treats
 * every tile the same regardless of which one (if any) is focused, which is
 * exactly what makes a grid-view copy and a focused-view copy produce the
 * SAME full-res src for the same frame -- there is no "which view" branch
 * to keep in sync.
 *
 * Fail-soft per tile (FORMAT §7): `node.images` missing entirely (a node
 * mid-load with no ref buffer yet), a length mismatch against `node.imgs`,
 * a missing/refless entry, or `imageUrlForRef` itself throwing all just
 * skip THAT one tile -- it copies through whatever `.src` it already had --
 * never any of this file's own new logic escaping to abort the whole call.
 * A no-op skip (`fullSrc === img.src` -- e.g. a tile with no dedicated
 * full-res, or an already-full-res focused tile per `ensureFocusedFullRes`)
 * is never pushed to the restore list, so nothing is touched that didn't
 * need to be.
 *
 * Restoring to the EXACT previous string (never a "reset" default) is what
 * keeps this repaint-free: an `<img>` whose `src` is set back to a URL it
 * was already showing, fully loaded, fires no new `load`/`error` -- the
 * HTML img element's own update-the-image-data algorithm collapses
 * same-tick reassignments to only the LAST one queued and no-ops when that
 * one matches an already-complete current request (the same rule that
 * makes `img.src = img.src` a documented non-reload). Nothing here mutates
 * `node.images` or `node.imageIndex`, so none of this file's own
 * change-gated repaint checks (`setNodeImagesFromRefs`'s content diff,
 * `mergeBufferRefs`'s array identity) see this swap either -- there is
 * nothing here for them to react to. Exported for tests.
 */
export function withGridFullResSrcs(node, fn) {
  const imgs = node && node.imgs
  if (!Array.isArray(imgs) || !imgs.length) return fn()
  const images = node.images
  const restore = []
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i]
    if (!img) continue
    try {
      const ref = Array.isArray(images) ? images[i] : null
      if (!ref || !ref.filename) continue
      const fullSrc = imageUrlForRef(ref, { epoch: getBufferGeneration(node) })
      if (!fullSrc || fullSrc === img.src) continue
      restore.push({ img, src: img.src })
      img.src = fullSrc
    } catch (error) {
      warn('clipspace full-res swap skipped one tile', error)
    }
  }
  try {
    return fn()
  } finally {
    for (const { img, src } of restore) img.src = src
  }
}

let clipspaceCopyWrapped = false

/**
 * Wraps `ComfyApp.copyToClipspace(node, ...)` (static, core) ONCE per page
 * load: for an `EPSImageGrid` node, every tile is pointed at its full-res
 * url (`withGridFullResSrcs` above) for the exact duration of the original
 * call, so whichever index core selects as `selectedIndex` (the focused
 * tile's `imageIndex`, or its own grid-view default) lands in `ComfyApp.
 * clipspace` at full resolution regardless. `node.imageIndex` itself is
 * never read or written here -- core's own selection logic runs completely
 * unmodified, so a focused copy still selects that frame and a grid copy
 * still selects whatever core would have selected with or without this
 * wrap. Any node that isn't an `EPSImageGrid` passes straight through to
 * *original*, untouched -- no swap logic runs for it at all.
 *
 * Guarded by `clipspaceCopyWrapped` so this can only ever install once per
 * page load (mirrors `save_image.js`'s `installed` flag for `app.
 * handleFile` exactly -- §7.5, "chained, never replaced"). Fails soft: the
 * only new logic this adds (`withGridFullResSrcs`'s per-tile resolution) is
 * already self-guarding (see its own docstring), and a throwing *original*
 * still propagates normally to ITS caller -- exactly as it would without
 * this wrap -- only after `withGridFullResSrcs`'s `finally` has restored
 * every `.src` this call touched.
 */
function installClipspaceCopyFullRes() {
  if (clipspaceCopyWrapped) return
  clipspaceCopyWrapped = true
  const original = ComfyApp && ComfyApp.copyToClipspace
  if (typeof original !== 'function') return
  ComfyApp.copyToClipspace = function (node, ...rest) {
    if (nodeClassOf(node) !== CLASS_ID) return original.call(this, node, ...rest)
    return withGridFullResSrcs(node, () => original.call(this, node, ...rest))
  }
}

// ---------------------------------------------------------------------------
// Delete image (owner ask, un-defers roadmap M5 -- 2026-07-29: "right click
// and delete individual images or tiles ... a duplicate image ... makes the
// grid useless and you have to start fresh"). Scope is deliberately narrow:
// one tile, right-click, no drag-reorder, no multi-select.
// ---------------------------------------------------------------------------

const REMOVE_ROUTE = '/eps_image_grid/remove'
const DELETE_MENU_LABEL = 'Delete this image'

/**
 * `POST /eps_image_grid/remove {uuid, filename}` -- removes ONE frame from
 * *node*'s buffer by its own on-disk name (`ref.filename`, an `NNNN.png`,
 * unambiguous within a buffer). Returns `{ok, uuid, images, generation}` --
 * the WHOLE remaining buffer, same contract as `/add`/`/list`. Mirrors
 * `postClear`'s request/response handling exactly. Throws on a non-OK
 * response -- confirmed against the actual route (`routes_image_grid.py`):
 * an invalid uuid or a missing/non-string `filename` 400s, matching every
 * sibling route here. An unknown-but-well-formed `filename` is NOT an
 * error -- `remove_frame` soft-fails 200 with the buffer unchanged
 * (`image_grid_store.py`, the same soft-fail convention `append_uploaded_
 * image` already uses for a bad add).
 */
async function postRemove(grid_uuid, filename) {
  const response = await api.fetchApi(REMOVE_ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uuid: grid_uuid, filename })
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON body (proxy error page etc.) -- fall through to status check.
  }
  if (!response.ok) {
    const message = data && data.error ? data.error : `HTTP ${response.status}`
    throw new Error(message)
  }
  return data
}

/**
 * Deletes ONE buffered frame (*ref*, captured at menu-BUILD time --
 * `installDeleteImageMenuItem` below explains why) and refreshes the
 * display from the response's whole remaining buffer.
 *
 * **Verified against `image_grid_store.py` before shipping this with NO
 * confirm dialog**: every frame under `eps_image_grid/<uuid>/NNNN.png` is
 * either a fresh PNG encoded straight from an in-memory tensor batch
 * (`append_batch`, Collect mode -- there is no "original file" in that
 * path at all) or a PIL-RE-ENCODED COPY of whatever was uploaded/
 * referenced (`append_uploaded_image`: opens the source under `input`/
 * `output`/`temp`, re-encodes it, and writes the RESULT to a DIFFERENT
 * path under the buffer dir -- the source is read-only there and never
 * touched again). `remove_frame`'s own docstring states the same
 * conclusion independently ("Deleting a frame never touches the user's
 * original upload"). So `/remove` can only ever delete the buffer's own
 * disposable copy -- this is why Delete, like Clear, needs no confirm:
 * nothing irreplaceable is ever at risk.
 *
 * No `AbortController`/cancel here -- unlike `runAddBatch`'s multi-item
 * loops, this is a single, fast, non-batch request with nothing long-
 * running to cancel.
 *
 * A genuine failure (network/HTTP error -- NOT the soft-fail "unknown
 * filename" case, which resolves normally with an unchanged buffer)
 * surfaces as ONE toast naming the file; success is silent -- the tile
 * visibly vanishing from the grid IS the feedback, the same convention
 * every other add/refresh path in this file already follows.
 */
async function deleteBufferFrame(node, ref) {
  const uuid = currentUuid(node)
  if (!GRID_UUID_RE.test(uuid)) {
    warn('delete clicked with no valid grid_uuid yet; nothing to delete')
    return
  }
  try {
    const result = await postRemove(uuid, ref.filename)
    noteBufferGeneration(node, result)
    if (result && Array.isArray(result.images)) {
      setNodeImagesFromRefs(node, result.images)
      node.setDirtyCanvas(true, true)
    }
  } catch (error) {
    warn('delete failed', error)
    notifyClipboard(node, `Couldn't delete "${ref.filename}": ${error?.message || error}`)
  }
}

/**
 * Installs a "Delete this image" context-menu item -- WRAPS (never
 * replaces) `getExtraMenuOptions` AGAIN, the identical "wrap, don't
 * replace" idiom `installCopyImageMenuItem` just above already uses (and
 * `installClipspacePasteOverride` below chains onto in the same way),
 * called from `attach()` right after `installCopyImageMenuItem` so this
 * item is pushed immediately after "Copy image" -- adjacent, as asked.
 * Reuses the SAME `currentMenuSelection(node)` resolution (a focused
 * `imageIndex`, else a merely-hovered `overIndex` while the grid view
 * shows) that already solves "which tile is this menu about" for Copy, so
 * Delete appears/targets under the same circumstances Copy does -- gated
 * on `ref` specifically (not `img`, Copy's own gate) because Delete, per
 * the owner ask, has NO fallback path the way Copy's `fullResImageUrl`
 * does: it must have a real buffer ref to send to `/remove`, never a
 * `.src` parse, so there is nothing useful to offer without one.
 *
 * *ref* is captured HERE, at menu-BUILD time (when `getExtraMenuOptions`
 * runs, i.e. the moment of the right-click) -- not re-derived inside the
 * click callback -- so the frame the menu item is provably about is the
 * one actually deleted even in the unlikely case something else refreshes
 * the buffer while the (synchronous, litegraph-native) menu is briefly
 * open. Derived via `node.images[index]` -- NEVER by parsing an `<img>`'s
 * `.src` -- the same index-aligned-with-imgs derivation `fullResImageUrl`
 * uses for Copy (see `currentMenuSelection`'s own docstring for why that
 * alignment holds).
 *
 * Refuses while a bulk batch is running for this node (`state.batch &&
 * !state.batch.done` -- the SAME single per-node slot `runAddBatch`'s own
 * busy-guard already checks, `getNodeFileState`) rather than sending the
 * request: a delete's manifest read-modify-write racing a batch's own
 * unlocked read-modify-write (`append_uploaded_image`) is the identical
 * atomicity hazard `runAddBatch`'s busy-guard already exists to prevent
 * between two concurrent adds -- a toast explains rather than silently
 * doing nothing or corrupting the manifest.
 *
 * Guarded by `node.__epsGridDeleteMenuInstalled`, mirroring `installCopy
 * ImageMenuItem`'s own `__epsGridCopyMenuInstalled` guard.
 */
function installDeleteImageMenuItem(node) {
  if (node.__epsGridDeleteMenuInstalled) return
  node.__epsGridDeleteMenuInstalled = true

  chainHook(
    node,
    'getExtraMenuOptions',
    function (canvas, options) {
      const { ref } = currentMenuSelection(node)
      if (ref && ref.filename) {
        options.push({
          content: DELETE_MENU_LABEL,
          callback: () => {
            const state = getNodeFileState(node)
            if (state.batch && !state.batch.done) {
              notifyClipboard(
                node,
                'A batch is already adding images -- finish or cancel it first, then delete.'
              )
              return
            }
            void deleteBufferFrame(node, ref)
          }
        })
      }
    },
    { warn, label: 'delete menu item' }
  )
}

// ---------------------------------------------------------------------------
// Clipspace paste appends, doesn't replace (2026-07-22 owner fix: a second
// clipspace paste appeared to overwrite the first) -- see file header for
// the full writeup + citations.
// ---------------------------------------------------------------------------

//: Exact label core's own `getExtraMenuOptions` pushes for this item
//: (`services/litegraphService.ts`) -- matched literally rather than by
//: position, since this file's own `installCopyImageMenuItem` above (and
//: potentially other extensions) may have already added items before this
//: one runs.
const CLIPSPACE_PASTE_MENU_LABEL = 'Paste (Clipspace)'

/**
 * Extracts `{name, subfolder, type}` (the shape `addUploadToBuffer` expects
 * -- `uploaded.name`/`.subfolder`/`.type`) straight out of a
 * `/view?filename=...&subfolder=...&type=...` URL -- the SAME query-param
 * shape this file's own `imageUrlForRef` produces, and the one core's own
 * thumbnail/preview URLs already carry. `null` when *src* carries no
 * `filename` param (e.g. a `data:`/`blob:` URL) -- not a ComfyUI-native
 * file reference, so the caller must fall back to re-uploading the actual
 * pixels instead. Exported for tests, and reused by `fullResImageUrl` (M2)
 * as the fallback for deriving a full-res Copy-image url when no `ref`
 * lines up.
 */
export function refFromImageSrc(src) {
  try {
    const url = new URL(src)
    const filename = url.searchParams.get('filename')
    if (!filename) return null
    // The pack's own frame route (`thumbUrlForRef`, 2026-08-21): the uuid
    // param IS the subfolder -- rebuild the same `{name, subfolder, type}`
    // the `/view` shape below yields, so ref-reuse keeps working off a
    // thumbnail's `.src`.
    if (url.pathname.endsWith(FRAME_ROUTE)) {
      const uuid = url.searchParams.get('uuid') || ''
      if (!GRID_UUID_RE.test(uuid)) return null
      return { name: filename, subfolder: `${REF_SUBFOLDER_PREFIX}${uuid}`, type: 'output' }
    }
    return {
      name: filename,
      subfolder: url.searchParams.get('subfolder') || '',
      type: url.searchParams.get('type') || 'input'
    }
  } catch {
    return null
  }
}

/**
 * Adds ONE clipspace image element to *node*'s buffer. Tries the cheap
 * ref-reuse path first (`refFromImageSrc` above -- no re-upload needed,
 * straight to `POST /eps_image_grid/add`, since a ComfyUI-native `/view`
 * URL already names a file the server has), and only re-uploads actual
 * pixels (fetch -> Blob -> File -> `uploadImageFile`, mirroring the Ctrl+V
 * path) when *img*'s `.src` carries no `filename` param.
 *
 * M2 audit ("compressed thumbnails without degrading Copy"): this function
 * was flagged alongside the Copy-image path as a pixel-consuming reader of
 * `.src` -- audited, and it's safe as designed, not changed. The ref-reuse
 * branch never touches pixels at all (it appends a REFERENCE to a file the
 * server already has); the fetch-fallback branch only runs when *img.src*
 * carries no `filename` param at all, which never happens for one of this
 * node's OWN preview urls (`imageUrlForRef` always keeps `filename` -- the
 * `preview`/`v` decorations are strictly ADDITIONAL params). That fallback
 * exists for genuinely foreign clipspace content (e.g. `data:`/`blob:`
 * pixels from outside ComfyUI's own `/view`), which was never degraded by
 * this node's preview mechanism in the first place.
 *
 * *uuidOverride* and *signal*: threaded through from `runAddBatch` when
 * this runs as part of a batch (`addClipspaceToBuffer` below) -- see
 * `addUploadToBuffer`'s docstring.
 */
async function addClipspaceImageToBuffer(node, img, uuidOverride, signal) {
  const ref = refFromImageSrc(img.src)
  if (ref) return addUploadToBuffer(node, ref, uuidOverride, signal)

  const response = await fetch(img.src, { signal })
  if (!response.ok) throw new Error(`fetch failed (HTTP ${response.status})`)
  const blob = await response.blob()
  const ext = (blob.type.split('/')[1] || 'png').split('+')[0]
  const file = new File([blob], `clipspace-paste.${ext}`, { type: blob.type || 'image/png' })
  const uploaded = await uploadImageFile(file, signal)
  return addUploadToBuffer(node, uploaded, uuidOverride, signal)
}

/**
 * Appends whatever `ComfyApp.clipspace` currently holds to *node*'s buffer
 * -- respecting `img_paste_mode` (`'selected'`, the default: just the
 * currently-selected clipspace image; `'all'`: every image in it). M2 #8
 * ("apply the same batching/refresh discipline to addClipspaceToBuffer's
 * 'all' mode, it refreshes per item today"): now runs through the SAME
 * `runAddBatch` `addFilesToBuffer` uses, rather than a second, drifting
 * copy of the hoisted-refresh/progress/cancel/toast logic -- a
 * `'selected'`-mode single image is just a batch of one (refreshes once,
 * identical to the old per-item behavior for that case). uuid captured
 * ONCE for the same "remint race" reason `addFilesToBuffer` captures it.
 * Never throws -- fails soft per image via `runAddBatch`; a missing/empty
 * clipspace, or nothing left after filtering out src-less images, is a
 * silent no-op.
 */
async function addClipspaceToBuffer(node) {
  const clipspace = ComfyApp.clipspace
  const imgs = clipspace && clipspace.imgs
  if (!imgs || !imgs.length) return

  const selected = imgs[clipspace.selectedIndex] ? [imgs[clipspace.selectedIndex]] : []
  const targets = (clipspace.img_paste_mode === 'all' ? imgs : selected).filter(
    (img) => img && img.src
  )
  if (!targets.length) return

  const uuid = currentUuid(node) // captured ONCE -- see addUploadToBuffer's docstring.
  await runAddBatch(
    node,
    targets,
    (img, signal) => addClipspaceImageToBuffer(node, img, uuid, signal),
    { noun: 'clipspace images' }
  )
}

/**
 * Overrides core's own "Paste (Clipspace)" context-menu item so it ALSO
 * appends to this node's durable buffer (file header has the full root-
 * cause writeup: `ComfyApp.pasteFromClipspace` does a bare `node.imgs =
 * [img]` REPLACE, never an append, and never calls any of our routes).
 *
 * WRAPS (never replaces) `getExtraMenuOptions` -- the identical "wrap,
 * don't replace" idiom `installCopyImageMenuItem`/`installPasteFiles`
 * already use -- calling the original FIRST so core's own item still gets
 * pushed into `options` unchanged, THEN finds that pushed item by its
 * exact label and wraps ITS callback: the original callback still runs
 * first (so `node.imgs`/`node.images`/widgets update exactly as core
 * intends -- this override is strictly additive), followed by
 * `addClipspaceToBuffer` above, which re-fetches the FULL buffer
 * afterward so both (or all) images stay visible -- never losing whatever
 * was already buffered. A no-op (nothing to wrap) if `ComfyApp.clipspace`
 * is empty -- core's own `getExtraMenuOptions` never adds the item in that
 * case either, so `options.find` below simply finds nothing.
 */
function installClipspacePasteOverride(node) {
  if (node.__epsGridClipspaceOverrideInstalled) return
  node.__epsGridClipspaceOverrideInstalled = true

  chainHook(
    node,
    'getExtraMenuOptions',
    function (canvas, options) {
      const pasteItem = options.find((opt) => opt && opt.content === CLIPSPACE_PASTE_MENU_LABEL)
      if (pasteItem && typeof pasteItem.callback === 'function') {
        // Not chainHook: wraps a menu ITEM's callback (rebuilt on every menu
        // open), and the original is called unbound, as litegraph's menu does.
        const originalCallback = pasteItem.callback
        pasteItem.callback = (...args) => {
          const returned = originalCallback(...args)
          void addClipspaceToBuffer(node)
          return returned
        }
      }
    },
    { warn, label: 'clipspace paste override' }
  )
}

// ---------------------------------------------------------------------------
// Bug fixes 2026-07-20: buffer refresh (display-on-load/undo) + clone-on-
// collision (copy independence) -- see file header for the full writeup.
// ---------------------------------------------------------------------------

const LIST_ROUTE = '/eps_image_grid/list'
const CLONE_ROUTE = '/eps_image_grid/clone'

/**
 * Restores the enlarged single-image VIEW (`node.imageIndex`) from the
 * hidden `focus` widget's PERSISTED value, right after a load-triggered
 * buffer refresh (`refreshFromBuffer` below, this function's one caller).
 * `focus` is a real, serialized widget (unlike `imageIndex`, pure view
 * state litegraph never saves at all), so a workflow reopened with a frame
 * focused would otherwise silently fall back to showing the grid --
 * `setNodeImagesFromRefs` always resets `imageIndex` to `null` on the very
 * first rebuild after a reload, same as any other content-changing
 * refresh.
 *
 * Best-effort: when the persisted frame no longer resolves against the
 * freshly loaded buffer (deleted elsewhere, a stale cross-machine save)
 * this leaves the grid view showing -- `syncFocusFromView`'s own draw-time
 * hint (the `mode` widget's label) still reflects the persisted `focus`
 * value as soon as the next draw runs, so "emission is narrowed" stays
 * visible even without a tile to enlarge, matching the backend's own
 * degrade (`nodes_image_grid.py`'s `run()`: a stale focus warns and emits
 * the whole buffer instead, never crashes). Never overwrites a view the
 * node already has (`node.imageIndex != null` on entry) -- restoring is
 * only for "nothing has decided a view yet". Pure function of *node*'s own
 * state; exported for tests.
 */
export function restoreFocusedView(node) {
  if (node.imageIndex != null) return
  const widget = getFocusWidget(node)
  const focusValue = widget?.value || ''
  if (!focusValue) return
  const refs = Array.isArray(node.images) ? node.images : []
  const index = refs.findIndex((ref) => ref && ref.filename === focusValue)
  if (index < 0) return
  // One frame is never "focused" (currentFocusedFrameId's rule). Dropped here
  // too: Nodes 2.0 never runs the draw hook that would clear an old save's.
  if (refs.length < 2) writeFocusWidget(node, '')
  else node.imageIndex = index
}

/**
 * Fetches *node*'s whole on-disk buffer (`GET /eps_image_grid/list`) and
 * repopulates its displayed thumbnails to match -- FORMAT.md §6.6 "Display
 * reflects the buffer on LOAD, not only after a Run". Reuses
 * `setNodeImagesFromRefs` (the exact same "replace the node's thumbnails"
 * primitive the M2 paste-add path already uses), so a load-triggered
 * refresh renders identically to a just-added image; `restoreFocusedView`
 * (2026-08-23) then re-applies a persisted `focus` widget value to the
 * freshly loaded refs, in case this refresh is the very first one after a
 * reload.
 *
 * Called (via `scheduleRefresh` below, never directly) from every place a
 * node's uuid can become "the one to show" without a Run: the deferred
 * `nodeCreated` tail (`attach()`), `loadedGraphNode()`, and the
 * `onConfigure` wrap below (undo/redo, and a standalone paste/clone
 * restore). Fails soft in every direction on purpose -- a node whose uuid
 * isn't valid yet, a missing route (an older backend that hasn't picked up
 * this fix), a non-OK response, or a network error all just leave the
 * node's CURRENT display untouched rather than throwing; never rejects, so
 * callers may `await` it or fire-and-forget it interchangeably.
 */
async function refreshFromBuffer(node) {
  const uuid = currentUuid(node)
  if (!GRID_UUID_RE.test(uuid)) return false
  try {
    const response = await api.fetchApi(`${LIST_ROUTE}?uuid=${encodeURIComponent(uuid)}`)
    if (!response.ok) {
      warn(`refreshFromBuffer: HTTP ${response.status} for uuid ${uuid}`)
      return false
    }
    const data = await response.json()
    if (!data || data.ok !== true || !Array.isArray(data.refs)) return false
    noteBufferGeneration(node, data) // M2 cache-token -- see imageUrlForRef's docstring.
    setNodeImagesFromRefs(node, data.refs)
    restoreFocusedView(node)
    node.setDirtyCanvas(true, true)
    return true // 2026-08-21: `true` = a `/list` was APPLIED (warnIfEmptyAfterRun reads it)
  } catch (error) {
    warn('refreshFromBuffer failed', error)
    return false
  }
}

//: node -> {promise: Promise|null, settledAt: number} -- backs
//: `scheduleRefresh` immediately below (FORMAT.md §6.6 "refresh is CHEAP",
//: 2026-07-21).
const refreshState = new WeakMap()
//: How long a just-settled refresh is trusted as "still fresh" before a new
//: call is allowed to hit the network again -- long enough to swallow the
//: 2-3 refresh triggers one load/undo/paste settle fires in quick
//: succession, short enough that it's imperceptible as a delay.
const REFRESH_SETTLE_MS = 250

/**
 * The single funnel every call site now uses instead of calling
 * `refreshFromBuffer` directly -- coalesces the several refresh triggers
 * that can legitimately fire for the SAME node within one load/undo/paste
 * "settle" (the deferred `attach()` tail, `loadedGraphNode`, `onConfigure`)
 * down to AT MOST ONE real `/list` fetch, confirmed live to otherwise fire
 * up to 3x per node per load. A call while a fetch is already in flight for
 * *node* rides that SAME promise rather than starting a second one; a call
 * arriving shortly after one already settled is skipped outright (nothing
 * changed in the meantime, so there is nothing new to fetch). Never
 * rejects, same contract as `refreshFromBuffer` itself.
 */
function scheduleRefresh(node, opts) {
  // `force` (2026-07-27, part of the focus-clobber root fix): a caller that
  // KNOWS server state just changed (an append landed, a run finished) must
  // never be satisfied by a fetch that STARTED before its event -- riding an
  // in-flight promise, or being swallowed by the settle window, both leave
  // the pre-event buffer on screen with nothing scheduled to correct it.
  // Two stale-view holes, both hit in practice:
  //   1. in-flight ride: /list issued at T0, append lands at T1, trigger at
  //      T2 rides the T0 fetch -> renders the pre-append buffer;
  //   2. settle skip: append lands < REFRESH_SETTLE_MS after a refresh
  //      settled -> trigger returns without fetching at all.
  // Forced calls instead set `pendingForce`, and the run loop below keeps
  // fetching until no forced trigger arrived during the fetch -- every
  // forced caller is guaranteed a /list that STARTED after its call.
  // Passive callers (attach tail, loadedGraphNode, onConfigure) keep the
  // old coalescing: their state didn't change, dedupe is the whole point.
  const force = !!(opts && opts.force)
  let state = refreshState.get(node)
  if (state && state.promise) {
    if (force) state.pendingForce = true
    return state.promise
  }
  if (!force && state && Date.now() - state.settledAt < REFRESH_SETTLE_MS) {
    return Promise.resolve(false)
  }
  state = { promise: null, pendingForce: false, settledAt: 0 }
  refreshState.set(node, state)
  state.promise = (async () => {
    // Resolves to whether the LAST `/list` of this run was applied
    // (2026-08-21) -- a forced caller that rode the promise gets the answer
    // for the fetch that started after its own event, by the loop above.
    let refreshed = false
    try {
      do {
        state.pendingForce = false
        refreshed = await refreshFromBuffer(node)
      } while (state.pendingForce)
    } finally {
      state.promise = null
      state.settledAt = Date.now()
    }
    return refreshed
  })()
  return state.promise
}

/**
 * `POST /eps_image_grid/clone {from, to}` -- copies *fromUuid*'s buffer
 * into *toUuid*'s (FORMAT.md §6.6 "Copy carries the images,
 * independently"). Called only from `ensureUniqueUuid`'s collision branch.
 * Mirrors `postClear`'s request/response shape exactly. Throws on a non-OK
 * response; the caller decides how to degrade (see `ensureUniqueUuid`).
 */
async function postClone(fromUuid, toUuid) {
  const response = await api.fetchApi(CLONE_ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: fromUuid, to: toUuid })
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON body (proxy error page etc.) -- fall through to status check.
  }
  if (!response.ok) {
    const message = data && data.error ? data.error : `HTTP ${response.status}`
    throw new Error(message)
  }
  return data
}

/**
 * Wraps `onConfigure` so *node*'s display re-syncs to the on-disk buffer
 * every time litegraph re-applies its serialized state WITHOUT going
 * through `attach()` first -- concretely, undo/redo (FORMAT.md §6.6): it
 * re-applies a node's PRIOR widgets/properties via `LGraphNode.configure()`
 * directly, on the SAME existing node instance, so `nodeCreated`/`attach()`
 * never runs again and nothing else here would ever notice. `node.imgs`
 * isn't part of that serialized state either way, so without this, undo
 * left the canvas showing whatever `node.imgs` happened to be at that
 * instant (often nothing) even though the on-disk buffer was untouched.
 *
 * 2026-07-21: skips scheduling a refresh here entirely while
 * `isGraphConfiguring()` reads true -- confirmed live that this fires WHILE
 * a whole-graph load/undo/redo/tab-switch's `rootGraph.configure()` is still
 * running, i.e. BEFORE `loadedGraphNode()` runs for this same node and
 * schedules the very same refresh moments later anyway. That redundancy was
 * a third of the "3 fetches per node per load" cost (FORMAT.md §6.6
 * "refresh is CHEAP"). Still schedules when `onConfigure` fires OUTSIDE a
 * configure pass -- a standalone paste/clone's per-node restore -- since
 * nothing else covers that case.
 *
 * Guarded by `node.__epsGridConfigureWrapped` (a plain instance flag, NOT
 * the module-level `attachedNodes` WeakSet `attach()` itself uses) so this
 * specific wrap can only ever be installed once per node no matter how many
 * times something re-triggers node setup for the same live instance. Calls
 * the original `onConfigure` FIRST, unconditionally, then (maybe) refreshes
 * -- `scheduleRefresh`/`refreshFromBuffer` never reject (see their own
 * docstrings), so firing without an `await` here is safe; `onConfigure`
 * itself is a synchronous litegraph hook with no promise contract to honor.
 */
function installConfigureRefresh(node) {
  if (node.__epsGridConfigureWrapped) return
  node.__epsGridConfigureWrapped = true

  chainHook(
    node,
    'onConfigure',
    function (info) {
      if (!isGraphConfiguring()) {
        // Deferred one tick and skipped for a node still outside a graph: a
        // real load/paste/undo joins its graph by then (core runs
        // configure() BEFORE graph.add(), so `graph` is null right here),
        // a litegraph clone() ghost (Ctrl+C / Alt-drag) never does.
        const target = this
        setTimeout(() => {
          if (target.graph) void scheduleRefresh(target)
        }, 0)
      }
      // 2026-07-24: every configure pass (load, undo, redo, paste-restore)
      // re-arms the settled-collision sweep below -- the sweep only acts
      // AFTER the graph has been quiet, so transient rebuild states never
      // trigger it (the v0.19.2 lesson), but a PERSISTED duplicate does.
      scheduleSettledCollisionSweep()
      // v0.98.0: re-derive Collect-only link dimming from the JUST-RESTORED
      // `mode` widget value. Unlike scheduleRefresh above, this is cheap
      // and purely local (no network round trip), so -- unlike that call --
      // there is no reason to defer it past a mid-graph-configure pass:
      // every restored link starts undimmed regardless (`link.color` is
      // never serialized, reconcileLinkDimming's own docstring), so this is
      // what actually re-applies the dim after a load/undo/redo/tab-switch/
      // pasted-node restore.
      try {
        reconcileLinkDimming(this)
      } catch (error) {
        warn('link dim sync (onConfigure) failed', error)
      }
    },
    { warn, label: 'post-configure refresh', onOriginalThrow: 'still-run' }
  )
}

// ---------------------------------------------------------------------------
// Identity hardening (2026-07-24, owner report: "I copied a grid, cleared
// it, pasted two images -- running it output all of the images from the
// node I copied FROM"). Two independent guards:
//
// 1. `installUuidSerializeGuard` -- at serialization time (both the /prompt
//    build and workflow saves prefer `widget.serializeValue()` over the raw
//    `.value`; the same frontend fact the rgthree capture fix, v0.14.1,
//    established) the hidden `grid_uuid` widget now ALWAYS emits
//    `currentUuid(node)` -- `properties.uuid` first, the exact same
//    authoritative source every display/route path already uses. So even
//    if some paste/undo interleaving leaves the widget's `.value` carrying
//    the SOURCE node's uuid while `properties.uuid` holds this node's own,
//    the RUN and the SAVE can no longer diverge from what the node shows.
//
// 2. `scheduleSettledCollisionSweep` -- the load-pass rules deliberately
//    never remint during configure (saved uuids are authoritative there;
//    v0.19.2), which is correct for TRANSIENT rebuild states but leaves one
//    real gap: a PERSISTED duplicate -- e.g. an undo snapshot captured
//    between an interactive paste and its deferred remint, then restored --
//    shares its buffer with the original forever. The sweep runs only
//    after the graph has been QUIET for a while, so it can tell the two
//    apart: if two live grids STILL share a uuid at settle time, that is a
//    genuine persisted duplicate -- the lowest-id node keeps the identity,
//    every other gets the normal mint+clone (never a data loss: clones
//    copy the buffer). Since v1.2.0 the sweep covers the WHOLE workflow
//    (subgraphs included) and "lowest id" means the lowest execution PATH
//    id (`comparePathIds`) -- see `liveGridEntries`.
// ---------------------------------------------------------------------------

function installUuidSerializeGuard(node) {
  const widget = getGridUuidWidget(node)
  if (!widget || widget.__epsGridSerializeGuard) return
  widget.__epsGridSerializeGuard = true
  widget.serializeValue = () => currentUuid(node) || widget.value || ''
}

let settledSweepTimer = 0

/**
 * Whole-workflow list of the live EPSImageGrid nodes as `{node, pathId}`,
 * ONE entry per node OBJECT (v1.2.0 nested reach, owner ask 2026-10-03).
 * `walkLiveNodes` reports a node once per instance of its subgraph
 * definition; the same grid object under "3:2" and "4:2" is one grid with
 * one buffer, so it is deduped by identity and keeps its LOWEST path id
 * (`comparePathIds`) -- the id the "lowest id keeps the identity" ordering
 * below ranks it by.
 */
function liveGridEntries() {
  const lowest = new Map()
  for (const { node, pathId } of walkLiveNodes(app.graph)) {
    if (nodeClassOf(node) !== CLASS_ID) continue
    const known = lowest.get(node)
    if (known === undefined || comparePathIds(pathId, known) < 0) lowest.set(node, pathId)
  }
  return [...lowest].map(([node, pathId]) => ({ node, pathId }))
}

function scheduleSettledCollisionSweep() {
  clearTimeout(settledSweepTimer)
  settledSweepTimer = setTimeout(async () => {
    try {
      const byUuid = new Map()
      for (const entry of liveGridEntries()) {
        const uuid = currentUuid(entry.node)
        if (!GRID_UUID_RE.test(uuid)) continue
        if (!byUuid.has(uuid)) byUuid.set(uuid, [])
        byUuid.get(uuid).push(entry)
      }
      for (const [uuid, group] of byUuid) {
        if (group.length < 2) continue
        // "Lowest id" is the lowest execution PATH id since v1.2.0: a root
        // id sorts before a nested path with the same head ("3" < "3:2") and
        // nested ones compare per segment ("3:2" < "10"), so a grid inside a
        // subgraph is ranked like any other instead of falling off the end
        // of a root-only list.
        group.sort((a, b) => comparePathIds(a.pathId, b.pathId))
        for (const { node: duplicate, pathId } of group.slice(1)) {
          console.log(
            PREFIX,
            `settled duplicate: nodes share uuid ${uuid} after the graph went ` +
              `quiet -- reminting node ${nodeLogLabel(duplicate, pathId)} (buffer cloned, ` +
              'lowest-id node keeps the identity)'
          )
          // The collision re-check + mint + clone all live in
          // ensureUniqueUuid's own collision branch.
          await ensureUniqueUuid(duplicate, { allowCollisionMint: true })
        }
      }
    } catch (error) {
      warn('settled collision sweep failed', error)
    }
  }, 1500)
}

/**
 * Whether *node*'s `image` input is wired to something the run could really
 * have used -- the "live input -> flow-through ran" test `warnIfEmptyAfterRun`
 * below reads (v1.2.0 nested reach, owner ask 2026-10-03, FORMAT.md §7.10).
 *
 * A non-null `input.link` is the whole answer while the wire stays inside one
 * graph (unchanged). But a grid INSIDE a subgraph fed from the subgraph's
 * input node, or one fed from a SubgraphNode's output, carries a link to a
 * boundary pseudo-node (origin id -10) / a SubgraphNode whose far side may
 * be unconnected: core's prompt flattening then drops that input, the run
 * sees nothing wired, and the "empty buffer" warning is exactly what the
 * user needs -- yet the node's own link id is non-null, which used to
 * silence it. For those two shapes only, ask `resolveInputSources` whether a
 * REAL source exists on the far side. Advisory-only: a missing/stale link
 * object keeps the old "treat as wired" answer.
 */
function imageInputIsLive(node) {
  const inputs = node.inputs || []
  const slot = inputs.findIndex((input) => input.name === 'image')
  if (slot < 0 || inputs[slot].link == null) return false
  const link = graphLink(node.graph, inputs[slot].link)
  if (!link) return true
  const fromBoundary = String(link.origin_id) === String(SUBGRAPH_INPUT_ID)
  const fromSubgraph = !fromBoundary && isSubgraphNode(node.graph?.getNodeById?.(link.origin_id))
  if (!fromBoundary && !fromSubgraph) return true
  return resolveInputSources(app.graph, node, slot).length > 0
}

/**
 * 2026-07-24 (owner: "something seems broken where I can't get a full
 * workflow to run even when I have all of the items checked in the
 * switcher"): an ENABLED but EMPTY grid with nothing wired in emits an
 * ExecutionBlocker, and core then silently skips every downstream branch
 * it touches (FORMAT.md §6.4's documented list-input semantics) -- the
 * queue "succeeds" with nothing to show and no explanation. This makes
 * the silence visible: right after such a run, a warning toast names the
 * node. Advisory only -- every failure path here is swallowed.
 */
function warnIfEmptyAfterRun(node, refreshed) {
  try {
    // 2026-08-21: no `/list` of its own any more -- this runs right after
    // the forced post-run reconcile (`scheduleRefresh(node, {force: true})`
    // in `installExecutionRefreshListener`) and reads what that fetch put
    // on `node.images`. *refreshed* is that promise's result; anything but
    // a real applied list (network error, older backend) means there is no
    // fresh truth to warn from, so stay quiet rather than guess.
    if (refreshed !== true) return
    const uuid = currentUuid(node)
    if (!GRID_UUID_RE.test(uuid)) return
    if (imageInputIsLive(node)) return // live input -> flow-through ran
    if (Array.isArray(node.images) && node.images.length) return
    app.extensionManager?.toast?.add?.({
      severity: 'warn',
      summary: 'EPS Image Grid',
      detail:
        `"${node.title || 'EPS Image Grid'}" ran with an empty buffer and ` +
        'nothing wired in -- downstream nodes fed from it were skipped this ' +
        'run. Collect or paste something into it, or toggle its branch off.',
      life: 6000
    })
  } catch {
    // Advisory only -- never let the warning path break anything.
  }
}

// ---------------------------------------------------------------------------
// Execution-complete refresh (2026-07-22 owner fix: output-panel pollution)
// -- see file header for the full writeup + citations.
// ---------------------------------------------------------------------------

//: node -> Map<execution path id, the last `progress_state` state seen for
//: that path> ('running'/'finished'/etc, or absent before the first
//: sighting) -- so a refresh fires only on the TRANSITION into 'finished',
//: not on every LATER `progress_state` message that still happens to list
//: this node (the registry resends every non-pending node's state on every
//: change for the rest of that prompt, per `progress.py`'s
//: `_send_progress_state`). Keyed per PATH since v1.2.0 (owner ask
//: 2026-10-03, FORMAT.md §7.10): one subgraph definition instantiated by
//: several SubgraphNodes puts the SAME grid object under several execution
//: ids ("3:2", "4:2"), each with its own run state, and a single per-node
//: slot let one instance's 'running' overwrite another's 'finished' --
//: masking a real finish, or re-firing a settled one on the next event.
const lastKnownProgressState = new WeakMap()

//: Guards `installExecutionRefreshListener` so the module-scope
//: `api.addEventListener` below is only ever attached once, no matter how
//: many times `init()` runs (mirrors this file's other one-time-install
//: guards, e.g. `attachedNodes`).
let executionRefreshListenerInstalled = false

//: 2026-08-26 while-running round: nodes whose finished-run refresh was
//: deferred because the TAB was backgrounded (`document.hidden`) at the
//: moment they finished -- flushed once, for every queued node, the moment
//: the tab is visible again (`installVisibilityRefreshFlush` below). Same
//: coalesce-don't-drop idiom `scheduleRefresh`'s own `pendingForce` already
//: uses, just one level up: queued NODES instead of a queued fetch. A plain
//: `Set` (not a `WeakMap`/`WeakSet`) on purpose -- it must be enumerable to
//: flush, and it never holds anything for long: every entry is drained and
//: the set cleared the moment visibility returns, so this is not a
//: standing reference the way `lastKnownProgressState` is.
const pendingHiddenRefresh = new Set()

//: Guards the module-scope `visibilitychange` listener the same way
//: `executionRefreshListenerInstalled` guards the progress one.
let visibilityRefreshFlushInstalled = false

/**
 * Installs ONE module-scope `visibilitychange` listener that flushes
 * `pendingHiddenRefresh` the moment the tab stops being hidden -- the other
 * half of the 2026-08-26 visibility backoff below. Never drops a queued
 * node: every entry queued while backgrounded gets its forced refresh
 * exactly once, as soon as there's someone to see it.
 */
function installVisibilityRefreshFlush() {
  if (visibilityRefreshFlushInstalled) return
  visibilityRefreshFlushInstalled = true

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || pendingHiddenRefresh.size === 0) return
    const nodes = [...pendingHiddenRefresh]
    pendingHiddenRefresh.clear()
    for (const node of nodes) {
      void scheduleRefresh(node, { force: true }).then((refreshed) =>
        warnIfEmptyAfterRun(node, refreshed) // see its docstring (2026-07-24)
      )
    }
  })
}

/**
 * Installs ONE module-scope `api.addEventListener('progress_state', ...)`
 * listener (not one per node -- every live EPSImageGrid node is checked
 * against the same event) that refreshes a node from its on-disk buffer
 * the moment ITS OWN execution finishes -- regardless of whether that
 * Run's result carried a `"ui"` key at all. See file header for why
 * `progress_state`, not `"executed"`, is the signal used here.
 *
 * v1.2.0 nested reach (owner ask 2026-10-03, FORMAT.md §7.10): the `nodes`
 * map is keyed by the EXECUTION id (core's `executionStore.ts`
 * `applyProgressState` reads every key as a `NodeExecutionId`, the prompt's
 * flattened path), which for a grid inside a subgraph is the path id
 * "3:2" -- never the bare "2" -- so the lookup walks the WHOLE workflow
 * (`walkLiveNodes`) and keys `nodes[pathId]`. The old root-only loop never
 * visited a nested grid (and its bare id is not the key core uses for it:
 * "2" would name a ROOT node 2, not node 2 inside a subgraph), so a nested
 * grid never refreshed after its run. The transition memory is per
 * node + path (`lastKnownProgressState`); a node reached through several
 * path ids is refreshed at most ONCE per event however many of its instances
 * finished in it, and once more for each LATER event that carries a fresh
 * transition (each instance's run really did write the shared buffer).
 * UNCONFIRMED until the rig runs a nested grid: that a live run's
 * `progress_state` carries the "3:2" key for it (read from the frontend
 * source and the flattened prompt ids, not yet seen on the wire).
 */
function installExecutionRefreshListener() {
  if (executionRefreshListenerInstalled) return
  executionRefreshListenerInstalled = true
  installVisibilityRefreshFlush()

  api.addEventListener('progress_state', (event) => {
    const nodes = event?.detail?.nodes
    if (!nodes) return
    const finishedNodes = new Set()
    for (const { node, pathId } of walkLiveNodes(app.graph)) {
      if (nodeClassOf(node) !== CLASS_ID) continue
      const entry = nodes[pathId]
      const state = entry ? entry.state : undefined
      let byPath = lastKnownProgressState.get(node)
      if (!byPath) lastKnownProgressState.set(node, (byPath = new Map()))
      const previous = byPath.get(pathId)
      if (state !== undefined) byPath.set(pathId, state)
      if (state === 'finished' && previous !== 'finished') finishedNodes.add(node)
    }
    for (const node of finishedNodes) {
      // Forced: this event IS the news that server state changed, so it
      // must never ride a pre-event fetch or be settle-skipped (see
      // scheduleRefresh). The 800ms "second, delayed refresh" that used
      // to sit here -- a timer bet against core's async executed-render
      // -- is gone: it treated the symptom, could never win (the clobber
      // re-fired on EVERY repaint via updatePreviews' identity check),
      // and is superseded by the real fix, `syncCoreOutputStore` +
      // `installExecutedMerge` (their docstrings have the mechanism).
      // ONE `/list` per finished run (2026-08-21): the empty-buffer warning
      // reads the reconcile's result instead of fetching again.
      //
      // 2026-08-26: while the tab is BACKGROUNDED, queue this node
      // instead of firing -- no point spending a forced fetch (network +
      // a decode/redraw once applied) on a repaint nobody can see, and it
      // just adds load to a server that may already be GIL-busy mid-run.
      // `installVisibilityRefreshFlush` above fires it, for every queued
      // node, the moment the tab is visible again.
      if (document.hidden) {
        pendingHiddenRefresh.add(node)
      } else {
        void scheduleRefresh(node, { force: true }).then((refreshed) =>
          warnIfEmptyAfterRun(node, refreshed) // see its docstring (2026-07-24)
        )
      }
    }
  })
}

// ---------------------------------------------------------------------------
// Skipped-run alert (FORMAT.md §6.6): core never calls an INPUT_IS_LIST node
// whose incoming list holds an ExecutionBlocker, so Python cannot report that
// skip. The frontend detects it by ABSENCE: a grid core announced as running
// (`progress_state` state 'running', which carries the real node id AND the
// prompt id -- the plain `executing` message reaches the frontend as only a
// DISPLAY node id string, no prompt id) that never sent
// `eps-image-grid-ran`. Decided only at `execution_success`: the grid's
// `image` input is lazy, so a grid is announced, core evaluates upstream,
// and announces it AGAIN before it runs.
//
// Which ids are grids is read from the PROMPT THAT WAS QUEUED (our chained
// `api.queuePrompt`), never from whichever graph is open when an event
// arrives. Missing history is never evidence of a skip: a prompt this tab did
// not queue is ignored, and a websocket gap or a newer `execution_start`
// discards what was tracked. The queue response and the websocket events
// race: a fast prompt can finish before its response resolves, so a finished
// prompt whose grids are not known yet is held until they are.
// ---------------------------------------------------------------------------

/** Pure: ids of `grids` (Map id -> title) announced by core but never run. */
export function skippedGridIds(grids, announced, ran) {
  return [...grids.keys()].filter((id) => announced.has(id) && !ran.has(id))
}

/**
 * Pure: the grids of a queued prompt as a Map of execution id -> title.
 * `output` is the API prompt (`{ id: { class_type } }`, subgraph ids like
 * "3:2"); titles come from the saved `workflow` JSON (top-level nodes, or a
 * subgraph definition's nodes for "3:2"), else the default title.
 */
export function gridsOfQueuedPrompt(output, workflow) {
  const grids = new Map()
  for (const [id, node] of Object.entries(output || {})) {
    if (node?.class_type !== CLASS_ID) continue
    const parts = id.split(':')
    let nodes = workflow?.nodes
    let found = null
    for (let i = 0; i < parts.length; i++) {
      found = Array.isArray(nodes) ? nodes.find((n) => String(n?.id) === parts[i]) : null
      if (i < parts.length - 1) {
        nodes = workflow?.definitions?.subgraphs?.find((g) => g?.id === found?.type)?.nodes
      }
    }
    grids.set(id, found?.title || NODE_TITLE)
  }
  return grids
}

/**
 * The per-prompt bookkeeping, effects injected so it is testable without a
 * browser. State: prompt_id -> { grids: Map|null, announced, ran, finished }.
 * An entry leaves when its verdict is given (success with the grids known,
 * whichever of the two arrives last), at error/interrupt, on a websocket
 * gap, when a newer prompt starts, and -- for prompts still waiting -- when
 * the server reports an empty queue (a cancelled job gets no other event).
 * A prompt with no grid is never tracked. No timers.
 */
export function createSkippedRunTracker({ onSkipped }) {
  const prompts = new Map()
  const entry = (promptId) => {
    if (!prompts.has(promptId)) {
      prompts.set(promptId, { grids: null, announced: new Set(), ran: new Set(), finished: false })
    }
    return prompts.get(promptId)
  }
  const verdict = (promptId, e) => {
    prompts.delete(promptId)
    for (const id of skippedGridIds(e.grids, e.announced, e.ran)) onSkipped(id, e.grids.get(id))
  }
  return {
    /** The queue response: which ids of this prompt are grids. It can
     * arrive AFTER the prompt finished (see `success`). */
    queued(promptId, grids) {
      if (!promptId) return
      if (grids.size === 0) {
        prompts.delete(promptId)
        return
      }
      const e = entry(promptId)
      e.grids = grids
      if (e.finished) verdict(promptId, e)
    },
    /** `progress_state` detail: `{ prompt_id, nodes: { id: { state } } }`. */
    progressState(detail) {
      const promptId = detail?.prompt_id
      if (!promptId) return
      for (const [id, info] of Object.entries(detail.nodes || {})) {
        if (info?.state === 'running') entry(promptId).announced.add(String(id))
      }
    },
    /** `eps-image-grid-ran` detail: `{ node, prompt_id }`. A missing
     * prompt_id counts for every open prompt: the safe direction (no alert). */
    ran(detail) {
      const id = String(detail?.node)
      const promptId = detail?.prompt_id
      const targets = promptId ? [prompts.get(promptId)] : [...prompts.values()]
      for (const e of targets) e?.ran.add(id)
    },
    /** The server runs one prompt at a time: another entry that already
     * ran (announcements, or finished and still unidentified) started
     * earlier, and its end or its queue response is not coming. Entries
     * that were only queued are still waiting: kept. */
    started(detail) {
      for (const [id, e] of prompts) {
        if (id !== detail?.prompt_id && (e.announced.size > 0 || e.finished)) prompts.delete(id)
      }
    },
    /** `execution_success` detail: `{ prompt_id }`. With the grids not
     * known yet (the queue response has not resolved) the entry is held as
     * finished and `queued` gives the verdict. */
    success(detail) {
      const e = prompts.get(detail?.prompt_id)
      if (!e) return
      if (e.grids) verdict(detail.prompt_id, e)
      else e.finished = true
    },
    /** `status` detail: `{ exec_info: { queue_remaining } }`. Nothing
     * running and nothing pending: a prompt still waiting here was
     * cancelled (core sends no per-prompt event for that). */
    status(detail) {
      if (detail?.exec_info?.queue_remaining !== 0) return
      for (const [id, e] of prompts) {
        if (e.announced.size === 0 && !e.finished) prompts.delete(id)
      }
    },
    /** `execution_error` / `execution_interrupted`: core reports those. */
    discard(detail) {
      prompts.delete(detail?.prompt_id)
    },
    /** Websocket `reconnecting`/`reconnected`: messages were missed. */
    reset() {
      prompts.clear()
    },
    size: () => prompts.size
  }
}

let skippedRunAlertInstalled = false

function installSkippedRunAlert() {
  if (skippedRunAlertInstalled) return
  skippedRunAlertInstalled = true
  const tracker = createSkippedRunTracker({
    onSkipped: (id, title) => {
      const detail =
        'Skipped this run: something wired into it was blocked upstream, ' +
        'so nothing was collected or emitted.'
      warn(`${title} (${id}) ${detail}`)
      showToast('warn', title, detail, { life: 12000, warn })
    }
  })
  // Chain, never replace: other extensions wrap queuePrompt too. Our
  // bookkeeping runs after the original resolves and can never affect it.
  const originalQueuePrompt = api.queuePrompt
  api.queuePrompt = async function (number, data, ...rest) {
    const response = await originalQueuePrompt.call(this, number, data, ...rest)
    try {
      tracker.queued(response?.prompt_id, gridsOfQueuedPrompt(data?.output, data?.workflow))
    } catch (error) {
      warn('skipped-run bookkeeping failed', error)
    }
    return response
  }
  api.addEventListener('progress_state', (event) => tracker.progressState(event?.detail))
  api.addEventListener('eps-image-grid-ran', (event) => tracker.ran(event?.detail))
  api.addEventListener('execution_start', (event) => tracker.started(event?.detail))
  api.addEventListener('execution_success', (event) => tracker.success(event?.detail))
  api.addEventListener('execution_error', (event) => tracker.discard(event?.detail))
  api.addEventListener('execution_interrupted', (event) => tracker.discard(event?.detail))
  api.addEventListener('status', (event) => tracker.status(event?.detail))
  api.addEventListener('reconnecting', () => tracker.reset())
  api.addEventListener('reconnected', () => tracker.reset())
}

/**
 * Wraps `node.onExecuted` so a Run's reported refs are folded into the
 * full-buffer view SYNCHRONOUSLY, in the same tick core clobbers the store
 * -- the deterministic half of the focus-clobber root fix (the other half
 * is `syncCoreOutputStore`; its docstring has the whole mechanism).
 *
 * Order, confirmed in `app.ts`'s `'executed'` listener: core FIRST replaces
 * `app.nodeOutputs[locator]` with just this Run's refs, THEN calls
 * `node.onExecuted(output)` -- same tick, no repaint possible in between
 * (draws are rAF; JS is single-threaded). So by the time any repaint's
 * `updatePreviews` looks, the store already holds the merged full list
 * again, with `node.images`' own identity. No timers, no races, no bets.
 *
 * Two cases:
 *  - genuinely new refs (a Collect appended): show the whole grid with the
 *    new image IN it (`setNodeImagesFromRefs` -> `imageIndex = null`) --
 *    the owner-reported behavior ("a new image becomes the focus and there
 *    is no way back to the full grid") inverted to what he asked for.
 *  - nothing new (a CACHED node re-sends its old `ui` on every re-queue,
 *    both `execution.py` success paths do): only heal the store -- the
 *    user's current view, INCLUDING a deliberately focused cell
 *    (`imageIndex`), is left alone. A batch of queued runs must not yank
 *    the user back to the grid once per run while they're inspecting one
 *    image. `mergeBufferRefs` returning the SAME array identity for this
 *    case is what makes the heal invisible to `updatePreviews`.
 *
 * The forced `/list` that follows reconciles authoritatively (true buffer
 * order, appends from another machine, evictions) -- display correctness
 * never depends on it arriving, or arriving in order. Since 2026-08-21 it
 * is the `progress_state` listener's reconcile alone: core sends
 * `executed` BEFORE `finish_progress` for the same node (`execution.py`:
 * `send_sync("executed")` inside `execute()`, `finish_progress` right
 * after it returns), so that forced fetch always follows this merge -- a
 * second forced `scheduleRefresh` here was a guaranteed duplicate
 * (`pendingForce` re-fetches rather than riding). One `/list` per run.
 */
function installExecutedMerge(node) {
  chainHook(
    node,
    'onExecuted',
    function (output) {
      const incoming = output && Array.isArray(output.images) ? output.images : []
      const existing = Array.isArray(this.images) ? this.images : []
      const { refs, added } = mergeBufferRefs(existing, incoming)
      if (added > 0) setNodeImagesFromRefs(this, refs)
      else syncCoreOutputStore(this, refs)
    },
    { warn, label: 'onExecuted merge' }
  )
}

// ---------------------------------------------------------------------------
// Public entry points (called from web/eps_image.js)
// ---------------------------------------------------------------------------

/** EPSImageGrid is a real backend node (no frontend-only type registration
 * needed) -- everything PER-NODE here is done in attach(). Kept as an
 * export because eps_image.js calls it unconditionally -- also the one
 * place a module-scope (not per-node) listener belongs, since this runs
 * exactly once per extension load. */
export function init() {
  installExecutionRefreshListener()
  installSkippedRunAlert()
  installClipspaceCopyFullRes() // 2026-09-09 grid-vs-1-up clipspace copy size parity
  // v0.52.0 (owner direction 2026-08-03): the backend's Collect-with-
  // nothing-wired dead-wire detection is a NON-BLOCKING warning now, not a
  // queue error -- a Collect grid parked behind a toggled-off switcher row
  // is legitimate, so the run continues (downstream of the grid skips) and
  // this toast says why. Fires only when the grid actually executed into a
  // consumer, so a disabled branch stays silent.
  api.addEventListener('eps-image-grid-collect-skip', (event) => {
    const detail = event?.detail?.detail
    app.extensionManager?.toast?.add?.({
      severity: 'warn',
      summary: `${NODE_TITLE}: Collect mode has nothing to pass through`,
      detail: typeof detail === 'string' && detail ? detail : undefined,
      life: 12000
    })
  })
  // v0.104.0: Emit All had to change some pixels to fit one batch.
  api.addEventListener('eps-image-grid-batch-resized', (event) => {
    const detail = event?.detail?.detail
    app.extensionManager?.toast?.add?.({
      severity: 'warn',
      summary: `${NODE_TITLE}: Emit All resized some images`,
      detail: typeof detail === 'string' && detail ? detail : undefined,
      life: 12000
    })
  })
  // 2026-07-30 (remote-regression audit): on an insecure origin (plain http
  // to another machine -- the owner's primary mode) CORE's selection-toolbox
  // "Copy Image"/"Paste Image" items silently no-op: its
  // pasteClipboardImageToNode/copyImage bail on the missing
  // `navigator.clipboard` with only a console.warn, and that popover is
  // built from useImageMenuOptions -- it never consults getExtraMenuOptions,
  // so this pack's degraded right-click fallbacks can't reach it. Nothing
  // can be intercepted from here; the honest floor is naming the working
  // alternatives once, where a debugging user will look. (Ctrl+V paste uses
  // the DOM paste event's clipboardData, which has no secure-context
  // requirement, and this pack's right-click "Copy image" degrades with an
  // explanation -- both work everywhere.)
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    console.info(
      PREFIX,
      'Insecure origin (http, non-localhost): the selection-toolbox ' +
        'Copy/Paste Image items are disabled by the browser Clipboard API. ' +
        'Ctrl+V paste and right-click > "Copy image" still work.'
    )
  }
}

/** Per-node-instance attach; no-op unless *node* is an EPSImageGrid. */
export function attach(node) {
  try {
    if (!node) return
    if (nodeClassOf(node) !== CLASS_ID) return
    if (attachedNodes.has(node)) return
    attachedNodes.add(node)

    // Captured HERE, synchronously, at the exact moment litegraph creates
    // this node instance -- NOT re-read inside the deferred callback below.
    // `isGraphConfiguring()` correctly reads `true` during a whole-graph
    // load/undo/redo/tab-switch and `false` for a genuine interactive
    // paste/clone (confirmed live, see file header's 2026-07-21 section),
    // but `LGraph.configure()` -- the thing it wraps -- is fully
    // synchronous and reliably finishes (flag back to `false`) long before
    // any `setTimeout(fn, 0)` macrotask gets a turn, so re-reading it below
    // would always see `false` and defeat the whole guard.
    const allowCollisionMint = !isGraphConfiguring()

    hideGridUuidWidget(node)
    hideFocusWidget(node) // 2026-08-23 focused emit -- see its own docstring
    // Order is deliberate (owner ask 2026-07-29: "the clear button should be
    // below the two add buttons"): the two ADD actions first, then the
    // destructive one last -- the same put-Delete-last reasoning §6.3's
    // controller button stack already follows. Only affects paint order;
    // all three carry `serialize = false`, so `widgets_values` (and every
    // saved workflow) is untouched by the move.
    addAddImagesButton(node) // M1
    addAddFolderButton(node) // M3
    addClearButton(node)
    installFileInputCleanup(node) // tears down both pickers' <input>s + any in-flight batch on removal
    installPasteFiles(node)
    installDragAndDrop(node) // assets-panel/Finder drop-to-add -- see its own docstring
    installCopyImageMenuItem(node) // Mac-over-LAN-http Copy Image fix -- see its own docstring
    installDeleteImageMenuItem(node) // un-brick-my-grid delete -- see its own docstring
    installClipspacePasteOverride(node) // clipspace paste-to-add -- see its own docstring
    installConfigureRefresh(node) // undo/redo display fix -- see its own docstring
    // Makes `isImageNode(node)` (litegraphUtil.ts) true even before
    // anything has ever been collected, so a real Ctrl+V onto a
    // brand-new, still-empty node routes to `pasteFiles` above instead of
    // core creating a fresh LoadImage node (see file header's "Paste IN"
    // section for the exact check this satisfies).
    node.previewMediaType = 'image'
    installUuidSerializeGuard(node) // 2026-07-24 identity hardening -- see its block comment
    installExecutedMerge(node) // 2026-07-27 focus-clobber root fix -- see its docstring
    installFocusedFullResSwap(node) // 2026-08-21 thumbnails: focused tile stays full-res
    installFocusWidgetSync(node) // 2026-08-23 focused emit: keeps `focus` synced to imageIndex
    installModeDimSync(node) // v0.98.0 Collect only: dim/restore on the mode combo itself
    installLinkDimConnectionsSync(node) // v0.98.0: dim/restore a link the instant it (dis)connects
    installLinkDimCleanup(node) // v0.98.0: never leave a dimmed link behind when this node dies

    // Deferred one tick -- the paste-collision path. See file header
    // point 1 for exactly why this can't run synchronously here. Awaiting
    // ensureUniqueUuid before scheduling a refresh (rather than firing both
    // in parallel) matters specifically for the collision branch: it
    // fetches whichever uuid actually settles -- the fresh, possibly-just-
    // cloned one -- not whatever was on the node before dedup ran.
    setTimeout(async () => {
      // clone() ghost (never joined a graph): no dedup, no refresh -- see
      // ensureUniqueUuid. A real paste/load joins its graph before this runs.
      if (!node.graph) return
      try {
        await ensureUniqueUuid(node, { allowCollisionMint })
      } catch (error) {
        warn('deferred uuid dedup failed', error)
      } finally {
        installUuidSerializeGuard(node) // in case the widget appeared late
        scheduleSettledCollisionSweep() // 2026-07-24 -- persisted-duplicate net
        await scheduleRefresh(node)
      }
    }, 0)
  } catch (error) {
    warn('attach failed', error)
  }
}

/** Fires once per node, after a whole saved workflow has finished loading
 * (see file header point 2). No-op unless *node* is an EPSImageGrid.
 * Always passes `allowCollisionMint: false` -- this hook only ever fires
 * from within a whole-graph load pass (confirmed live: never for a
 * same-session paste), so collision-minting is never appropriate here; see
 * `ensureUniqueUuid`'s docstring. */
export function loadedGraphNode(node) {
  try {
    if (!node) return
    if (nodeClassOf(node) !== CLASS_ID) return
    installUuidSerializeGuard(node) // 2026-07-24 identity hardening
    // v1.2.0 nested reach: re-derive Collect-only link dimming now that the
    // WHOLE graph is configured. A grid INSIDE a subgraph is configured
    // (with its definition) BEFORE the root graph's nodes exist (LGraph.
    // configure builds the definitions first), so its own `onConfigure`
    // pass cannot see the SubgraphNode wire(s) its output continues
    // through; this hook fires per node, nested ones included, after
    // everything is in place. Cheap and local, like the onConfigure call.
    try {
      reconcileLinkDimming(node)
    } catch (error) {
      warn('link dim sync (loadedGraphNode) failed', error)
    }
    ensureUniqueUuid(node, { allowCollisionMint: false })
      .catch((error) => warn('loadedGraphNode dedup failed', error))
      .finally(() => {
        scheduleSettledCollisionSweep() // 2026-07-24 -- persisted-duplicate net
        return scheduleRefresh(node)
      })
  } catch (error) {
    warn('loadedGraphNode dedup failed', error)
  }
}
