/**
 * @file EPS Resolution frontend (FORMAT.md §6.5). M1 = hideable outputs.
 * M2 adds the size-grid DOM widget and flips both hideable-output
 * properties' default to OFF. M3 (this round) adds server-side size
 * PRESETS -- a `preset` combo + Save/Delete buttons over the backend's
 * hidden `presets` JSON-array-of-names widget, built against the parallel
 * backend contract in `eps_image/nodes_resolution.py`/
 * `routes_resolution_presets.py`. See the "M3: size presets" section
 * (search for that heading) for the full design, including a verified,
 * deliberate divergence from the literal brief's widget ordering (a
 * correctness constraint, not a style choice) and the ContextMenu/Vue-mode
 * verification trail.
 *
 * 2026-10-05 round (owner asks): the `ratio` combo gained `custom…` (type
 * any ratio -- "M6: typed ratio" section), `rotate` joined `copy from image`
 * (swap width/height -- `rotateSize`), and the two button PAIRS are now
 * side-by-side rows (`Save | Delete`, `copy from image | rotate`) built by
 * the shared `addButtonRow` in `button_row.js` instead of four stacked
 * litegraph buttons.
 *
 * v0.101.0 adds the backend's `scale_multiplier` FLOAT widget's frontend
 * half -- greying the size controls while a wired image is being scaled
 * from its own size, and a readout that says what will come out. See the
 * "v0.101.0: scale multiplier" section for the design and the 1.52.7
 * `widget.disabled` verification trail for BOTH renderers. On this line it
 * also greys `rotate` and the `custom…` ratio box.
 *
 * ---- Hideable outputs: how, and why it's two different mechanisms ----
 *
 * FORMAT.md §6.5 says "Frontend does the hide (litegraph output `hidden`
 * flag)". VERIFIED against the frontend source checked out at
 * `.../scratchpad/ComfyUI_frontend` and its extracted litegraph types
 * (`LGraphNode.ts`, `LGraphCanvas.ts`): there is NO such flag. Widget
 * *inputs* have a real, load-bearing `.hidden` (filtered by
 * `isWidgetVisible()` in `computeSize()`/`_arrangeWidgets()`,
 * LGraphNode.ts ~3935-3946), but plain OUTPUT slots have no equivalent —
 * `drawSlots()` (LGraphNode.ts ~4107-4137) draws every entry of
 * `_concreteOutputs` unconditionally (the visibility gate there is only
 * about *widget-input* slots), and `computeSize()`'s row count
 * (`Math.max(inputs..., outputs.length, 1)`, ~1758-1761) counts every
 * output with no hidden-filter either. So a bare `.hidden = true` on an
 * output slot would do nothing.
 *
 * The only way to genuinely remove an output's row is `LGraphNode.
 * removeOutput(slot)` / `addOutput(name, type)` (LGraphNode.ts ~1622-1685) —
 * the same category of technique FORMAT.md §6.4 already sanctions for EPS
 * Switcher's growing INPUT sockets. But it comes with a sharp constraint for
 * a real (executing) node: ComfyUI's prompt serializer
 * (`ComfyUI_frontend/src/utils/executionUtil.ts` ~131-135) records a link's
 * source as a bare positional index — `[origin_id, origin_slot]` — with NO
 * name lookup, and that index is resolved against the BACKEND's fixed
 * `RETURN_TYPES` tuple order at execution time, which never changes.
 * `removeOutput()` itself decrements `origin_slot` on every link whose slot
 * comes AFTER the removed one (LGraphNode.ts ~1670-1685) to keep the
 * FRONTEND's array self-consistent — but the backend tuple doesn't shift to
 * match. So removing anything other than the true TAIL of `node.outputs`
 * would silently repoint any live wire on a LATER output (e.g. `width`,
 * `height`) at the wrong backend value. Concretely: `original_width` /
 * `original_height` (RETURN_NAMES' last two entries) sit at the tail, so
 * removing/restoring that pair (LIFO) is 100% safe — nothing ever sits after
 * them to desync. `image` (the passthrough) is RETURN_NAMES[0], with
 * `resized_image`/`width`/`height` always after it, so removing it for real
 * would corrupt any of THEIR existing links. There is no reordering trick
 * that fixes this (the backend order is frozen, FORMAT.md §6.5/§8).
 *
 * So: "Show original size" uses REAL removeOutput/addOutput (space is
 * genuinely reclaimed). "Show passthrough image" uses a purely COSMETIC,
 * data-model-untouched suppression instead — it monkeypatches just that one
 * slot's own `draw()` to a no-op for the duration of a single synchronous
 * `drawSlots()` call (LGraphNode.ts ~4107), then restores it immediately.
 * `node.outputs`/`_concreteOutputs` membership, order, and every index are
 * never touched, so there is zero risk to link correctness — the tradeoff is
 * that the passthrough's row stays reserved (a blank row) rather than the
 * node shrinking. Documented here rather than silently shipping a "hidden"
 * flag that does nothing.
 *
 * ---- Defaults flipped to OFF (2026-07-20, this round) ----
 *
 * Owner, after validating the mechanism above: "That works. Let's have those
 * off by default." A fresh node now shows only `resized_image`/`width`/
 * `height` (the passthrough's row 0 stays reserved-but-blank per the cosmetic
 * mechanism above; the original-size pair is genuinely absent).
 *
 * Reload semantics (why flipping the *seed* is safe): `addProperty()`
 * (LGraphNode.ts ~1624-1638) is a plain, unconditional `this.properties[name]
 * = default_value` — it never fires `onPropertyChanged`, so seeding `false`
 * here does nothing by itself; `attach()` below calls
 * `applyPassthroughVisibility`/`applyOriginalSizeVisibility` once, right
 * after seeding, to make a FRESH node's outputs actually match the new
 * default. A RELOADED node gets the exact same two calls first (harmless —
 * both functions are idempotent), because `nodeCreated` (this file's
 * `attach()`) always runs BEFORE `LGraphNode.configure()` for a saved
 * workflow — confirmed live and in `LGraphNode.ts` (`configure()`'s
 * properties loop: `for (const k in info.properties) { this.properties[k] =
 * info.properties[k]; this.onPropertyChanged?.(k, info.properties[k]) }`,
 * ~842-849). Since `attach()` already replaced `node.onPropertyChanged`
 * before `configure()` ever runs, that loop calls the SAME wrapped handler
 * below, with whatever the FILE says (`true` for a still-all-visible
 * v0.14.0 workflow, `false` for one saved after this change) — the saved
 * value always wins last. `configure()`'s generic per-key loop separately
 * clones `info.outputs` wholesale into `node.outputs` (arrays have no
 * `.configure()` method, so they fall to `LiteGraph.cloneObject`, ~862-870)
 * regardless of key order relative to `properties` — either order converges
 * on the file's true saved shape, because every step here is idempotent
 * (`outputIndexByName` checks before add/remove) and the wholesale outputs
 * clone is authoritative for link data no synthetic `addOutput()` call could
 * reconstruct (e.g. `links`). Verified live both directions — see the round
 * report.
 *
 * ---- M2: the size-grid DOM widget ----
 *
 * FORMAT.md §6.5 M2 mandates a DOM widget (`addDOMWidget`), not a litegraph
 * `draw()`/`mouse()` custom widget — the pack's proven `Prompt Notebook`
 * (`web/lora_library/notebook.js`) and premiere-bridge button-bar
 * (`comfyui-premiere-bridge/web/cprb/nodes.js`) pattern, which renders
 * correctly under BOTH the classic LiteGraph canvas AND the Vue-node
 * renderer with one implementation — sidestepping the dual-backend risk a
 * canvas custom-widget would carry.
 *
 * Sizing started from the premiere-bridge lesson (`nodes.js`'s
 * `BAR_HEIGHT`/`attachBarWidget`, verified live there 2026-07-19):
 * `getMinHeight`/`getMaxHeight` ALONE are ignored for a small standalone DOM
 * widget on at least one rendering path, collapsing it to a ~7px sliver. The
 * robust fix sets all of: `domWidget.computeSize`, `domWidget.computedHeight`,
 * AND the element's own `style.height`/`minHeight` — belt-and-suspenders, all
 * four (plus `getMinHeight`/`getMaxHeight` closures, kept for the
 * classic-canvas `computeLayoutSize()` path in `scripts/domWidget.ts`).
 *
 * ---- M2 sizing v3: FULL-WIDTH SQUARE, height follows width ----
 * ---- (2026-07-21, owner-reported; supersedes v0.19.3's fill-taller) ----
 *
 * v0.16.0 (M2's initial ship) used the lesson above to build a FIXED pad;
 * v0.19.3 made it fill whatever extra height a manual resize added ("drag
 * taller to grow"). Owner, on that model: "It grows, but awkwardly. There
 * should never be space to the right of the square, it should be locked to
 * the left/right side of the node. The min height of the node should be
 * determined by the width ... right now if you drag the node down and make
 * it taller vertically, you can't reduce the height." The stuck-tall bug
 * was v0.19.3's own grow-never-shrink machinery (`getMaxHeight → Infinity`,
 * a drag-height baseline, and a grow-only reload path) — all deleted.
 * FORMAT.md §6.5 M2 now specifies the replacement, implemented here:
 *
 * The pad is a true SQUARE spanning the node's full content width, locked
 * to the left/right edges (no centered plot region, no horizontal
 * letterbox), with the two readout lines directly below it. Its height is
 * therefore a pure function of node WIDTH:
 *
 *   widget height  (litegraph) = node.size[0] + TEXT_STRIP_H     (0 hidden)
 *   element height (CSS)       = (node.size[0] - 2*margin) + TEXT_STRIP_H
 *
 * The two differ by exactly the DOM widget's own 2*margin because the
 * frontend boxes the element at [node.width - margin*2, computedHeight -
 * margin*2] (DomWidgets.vue's overlay, verified in the frontend checkout) —
 * so reporting node-width-plus-strip as the WIDGET height is precisely what
 * makes the element box come out square-plus-strip. The element's own
 * inline height is set to the same answer for whichever path honors element
 * style directly (the ~7px-sliver finding above). All four sliver-proofing
 * knobs stay, all now reporting this ONE width-derived number:
 * `domWidget.computeSize` (a live closure over node.size[0] — litegraph
 * calls it argument-less from `_arrangeWidgets` and with the node's MIN
 * width from `computeSize()`, so it must not trust its argument),
 * `domWidget.computedHeight`, the element's inline height/minHeight
 * (`applyGridHeight()`), and `getMinHeight`/`getMaxHeight` — now BOTH the
 * exact derived height (min == max: the widget is precisely that tall;
 * with computeSize/computedHeight also maintained, this is not premiere's
 * collapse-implicated shape, where those two were left unset).
 *
 * Node-size enforcement — why the node cannot get stuck tall: every path
 * that changes node size funnels through `applyWidthDrivenNodeSize()`,
 * which ASSIGNS `node.size[1] = node.computeSize()[1]` — never max()es
 * against the current height, so there is no independent tall state to
 * preserve. Because the grid widget's computeSize closure reads
 * node.size[0] live, `node.computeSize()[1]` already IS "everything else +
 * the width-derived pad" — v0.19.3's pinned re-measure pass
 * (computeNaturalSize) is unnecessary and gone. The hooks: `node.onResize`
 * (LGraphCanvas's resize drag calls setSize() every drag frame, which fires
 * this — dragging taller snaps straight back, narrowing shrinks the square
 * and the node in the same frame), `onConfigure` (configure() restores the
 * saved size BEFORE calling onConfigure last, so a reloaded workflow keeps
 * its SAVED width and gets its height recomputed from it — a file saved
 * stuck-tall by v0.19.3 loads normalized), attach (fresh nodes), the
 * ResizeObserver (any path that resizes the element without litegraph
 * noticing, e.g. Vue-nodes layout; every write in the chain is
 * change-guarded so the observer converges instead of looping), and
 * `resyncSize()` (property toggles, unchanged semantics). Inside onResize
 * the assignment uses the `size` ACCESSOR (`node.size = [w, h]`), not
 * setSize(): setSize() is what invokes onResize, so calling it there would
 * recurse — the accessor performs the same _size write (plus the frontend's
 * layout-store mutation) without re-entering the callback.
 *
 * Why the assignment can't fight litegraph's own widget auto-grow (the one
 * place core grows a node for widgets, `_arrangeWidgets`'s tail: `if (y >
 * bodyHeight) setSize([w, y])`): computeSize()'s height carries +8
 * (widget-list tail pad) +6 (bottom margin) over the arrange loop's final y
 * for the same widget stack (verified in LGraphNode.ts: H = rows*SLOT_H +
 * Σ(h+4) + 14 vs y_end = slotsBottom + 2 + Σ(h+4) with slotsBottom =
 * (rows-0.3)*SLOT_H + 10, so H - y_end = 8). A node sitting at
 * computeSize()[1] always satisfies arrange, the grow branch stays
 * quiescent, and there is no setSize <-> onResize oscillation.
 *
 * The node's minimum WIDTH (LiteGraph.NODE_WIDTH * 1.5 with widgets ≈ 210)
 * is what floors the square now (~190px content) — GRID_MIN_H is gone; the
 * width IS the floor, per the spec ("min height ... determined by width").
 *
 * Pointer handling mirrors `notebook.js`'s `wireSplitter`/row-drag
 * (pointerdown → best-effort `setPointerCapture` in a try/catch →
 * window-level `pointermove`/`pointerup`/`pointercancel` listeners, torn
 * down on `pointerup`/`pointercancel` AND on node removal). That file's own
 * header explains why this is safe against the underlying graph canvas at
 * all: DOM widgets render as DOM SIBLINGS of `<canvas id="graph-canvas">`,
 * never nested inside it, so a pointerdown targeting our element structurally
 * cannot reach litegraph's capture-phase canvas listener (capture phase only
 * sees descendants). `stopPropagation()`/`preventDefault()` here are
 * defensive anyway (per the round brief) since bubble-phase listeners
 * further up the DOM tree are a separate question from that capture-phase
 * one, and behavior is explicitly a thing to re-verify on Eric's 0.28.1
 * frontend build, not just this rig's 1.45.21.
 *
 * Widget-value writes use the exact idiom `notebook.js`'s `syncEntryWidget()`
 * documents as mirroring ComfyUI's own `scripts/widgets.ts`
 * (`applyWidgetControl`): `widget.value = next; widget.callback?.(next)` —
 * this is what actually updates serialization (widgets serialize `.value`
 * directly) and notifies anything else listening via the widget's callback.
 * Plain `INT` widgets' restore path during `configure()` (`widget.value =
 * info.widgets_values[i++]`, LGraphNode.ts ~933) is a bare assignment with NO
 * callback — confirmed in `LGraphNode.ts` — so a reloaded workflow's
 * width/height never fires our wrapped callback either; `onConfigure` is
 * chained separately below specifically to repaint after a reload.
 */

import { app } from '../../../scripts/app.js'
import { api } from '../../../scripts/api.js'
import {
  isSubgraphNode,
  liveRootOf,
  loggerFor,
  resolveSourcesAt,
  showToast,
  subscribeWidgetsChangedExternally
} from '../lora_library/api.js'
import { chainHook } from '../lora_library/panel_helpers.js'
import { addButtonRow, captureUndoState } from './button_row.js'

const NODE_TYPE = 'EPSResolution'
const NODE_TITLE = 'EPS Resolution'
const PREFIX = '[eps_image/resolution]'
const { warn } = loggerFor(PREFIX)

const PROP_SHOW_PASSTHROUGH = 'Show passthrough image'
const PROP_SHOW_ORIGINAL_SIZE = 'Show original size'
const PROP_SHOW_GRID = 'Show grid'
const PROP_GRID_MAX = 'Grid max'
const PROP_PRESETS_ENABLED = 'Presets'

/** eps_image/nodes_resolution.py RETURN_NAMES — the one hideable leading
 * output, and the hideable trailing pair (order matters, see file header). */
const PASSTHROUGH_NAME = 'image'
const ORIGINAL_SIZE_NAMES = ['original_width', 'original_height']
const ORIGINAL_SIZE_TYPE = 'INT'

//: eps_image/nodes_resolution.py INPUT_TYPES' `ratio` combo (owner ask
//: 2026-08-28, M4 section below) -- a real, VISIBLE backend widget, unlike
//: `presets` above.
const RATIO_WIDGET_NAME = 'ratio'

//: The ratio dropdown's LAST entry (owner ask 2026-10-05, M6 section below).
//: A COMMAND, never a value: picking it opens a box to type a ratio in, and
//: the widget is put straight back to what it was. Pinned equal to
//: nodes_resolution.py's `RATIO_CUSTOM_OPTION` by tests/test_resolution.py.
export const RATIO_CUSTOM_OPTION = 'custom…'

//: The one-click presets, used ONLY when the widget's own option list can't
//: be read (a build that hands us no array). Normally the list is read off the
//: backend's `INPUT_TYPES` at attach time, so a new preset needs no frontend
//: change; tests/test_resolution.py pins this fallback equal to the backend's
//: `RATIO_OPTIONS` so the two can't drift.
const FALLBACK_RATIO_PRESETS = ['none', '1:1', '5:4', '4:5', '4:3', '3:4', '16:9', '9:16']

//: The two button rows (M6). DOM-widget names -- unique on the node, never
//: serialized -- and what each row's buttons are called inside it.
const COPY_ROW_WIDGET_NAME = 'eps_resolution_copy_row'
const PRESET_ROW_WIDGET_NAME = 'eps_resolution_preset_row'

// --------------------------------------------------------------- utilities

function outputIndexByName(node, name) {
  return (node.outputs || []).findIndex((output) => output?.name === name)
}

/**
 * Whether *output* currently carries a real link — checks BOTH `.links`
 * (settled connections) and `._floatingLinks` (a link mid-drag, not yet
 * dropped), mirroring `LGraphCanvas.ts`'s own `hasRelevantOutputLinks` (the
 * guard right above `_processNodeClick`'s outputs loop) in this rig's
 * installed comfyui_frontend_package 1.45.21:
 * `[...(output.links ?? []), ...[...(output._floatingLinks ?? new Set())]]`.
 * The `.links`-only version replaced here in v0.34.0 missed the mid-drag case,
 * which BOTH callers below treat as destructive: `applyOriginalSizeVisibility`
 * would `removeOutput()` a socket that still has a link on it, and
 * `applyPassthroughVisibility` would leave that link drawn to an invisible
 * (but still hit-testable) dot. Identical to distributor.js's function of the
 * same name — the two refusal paths are deliberately kept in lockstep.
 * Exported so tests/test_resolution_grid_js.py can drive it headlessly.
 */
export function isOutputConnected(output) {
  if (!output) return false
  if (Array.isArray(output.links) && output.links.length > 0) return true
  const floating = output._floatingLinks
  if (floating && typeof floating.size === 'number' && floating.size > 0) return true
  return false
}

function toast(node, severity, detail) {
  showToast(severity, node.title || NODE_TITLE, detail, { warn })
}

/** Recompute layout after an outputs-array change: grow the width to fit if
 * needed, and set the height ABSOLUTELY (arrange() on its own only grows).
 * The reset every property toggle in this file uses. With the M2 grid
 * attached, computeSize()[1] already contains the width-derived pad height
 * (the grid widget's computeSize closure reads node.size[0] — see file
 * header), so this is automatically the M2-correct answer too; setSize()
 * then fires the node's onResize hook, which re-normalizes against the
 * (possibly grown) width. The grid callee is hoisted, so the forward
 * reference from here is safe. */
function resyncSize(node) {
  const computed = node.computeSize()
  node.setSize([Math.max(node.size[0], computed[0]), computed[1]])
  node.setDirtyCanvas(true, true)
  if (node._epsGrid) applyGridHeight(node)
}

function widgetByName(node, name) {
  return node.widgets?.find((widget) => widget && widget.name === name)
}

// ------------------------------------------------- "Show original size"

/** COSMETIC since v0.61.0 (FORMAT.md §6.5): the pair sits at slots 4-5
 * with the multi-image `resized_N` outputs BEHIND it, so the old REAL
 * `removeOutput()` mechanism became structurally unsafe -- removing a
 * non-tail output decrements every later link's `origin_slot`, the exact
 * hazard the file header documents. Hiding now uses the passthrough
 * output's draw-suppression (shared `hiddenOutputNames`/`drawSlots`
 * patch); the pair keeps its slots, its space, and every wire index.
 * `ensureOriginalSizeOutputs` handles pre-v0.61.0 saves that serialized
 * WITHOUT the pair. Idempotent, as before. */
function applyOriginalSizeVisibility(node) {
  ensureOriginalSizeOutputs(node)
  const hide = node.properties?.[PROP_SHOW_ORIGINAL_SIZE] === false
  if (hide) {
    const wired = ORIGINAL_SIZE_NAMES.some((name) => {
      const idx = outputIndexByName(node, name)
      return idx !== -1 && isOutputConnected(node.outputs[idx])
    })
    if (wired) {
      // Never leave a wire drawn to an invisible dot -- same refusal as
      // the passthrough hide.
      node.properties[PROP_SHOW_ORIGINAL_SIZE] = true
      toast(node, 'warn', 'Unwire the original-size outputs before hiding them.')
    }
  }
  node.setDirtyCanvas(true, true) // cosmetic-only: no layout change needed
}

/** Re-APPEND the original-size pair when a pre-v0.61.0 save serialized the
 * node without it (the old hide really removed the sockets). Append-only
 * and canonical by construction: such saves have exactly the four leading
 * outputs, so the pair lands back at its declared slots 4-5, and existing
 * links' indices are untouched. */
function ensureOriginalSizeOutputs(node) {
  let appended = false
  for (const name of ORIGINAL_SIZE_NAMES) {
    if (outputIndexByName(node, name) === -1) {
      node.addOutput(name, ORIGINAL_SIZE_TYPE)
      appended = true
    }
  }
  if (appended) resyncSize(node)
}

// ------------------------------------------------- "Show passthrough image"

/** Cosmetic-only suppression of the `image` output's dot + label. Installed
 * once per node instance; reads the live property on every draw rather than
 * baking a decision in, so toggling the property redraws correctly with no
 * further wiring needed. */
/** Guard the cosmetic passthrough hide the same way applyOriginalSizeVisibility
 * guards its real removal: refuse to hide while the `image` output is wired.
 * The cosmetic patch only suppresses slot.draw -- LGraphCanvas.drawConnections
 * and getSlotInPosition ignore it, so a hidden-but-connected output would leave
 * a wire dangling to an invisible, still-hit-testable dot (looks broken). */
function applyPassthroughVisibility(node) {
  const hide = node.properties?.[PROP_SHOW_PASSTHROUGH] === false
  if (hide) {
    const idx = outputIndexByName(node, PASSTHROUGH_NAME)
    const out = idx !== -1 ? node.outputs[idx] : null
    if (isOutputConnected(out)) {
      node.properties[PROP_SHOW_PASSTHROUGH] = true // never leave a dangling wire
      toast(node, 'warn', 'Unwire the passthrough image output before hiding it.')
    }
  }
  node.setDirtyCanvas(true, true) // cosmetic-only: no layout change needed
}

/** Every output name currently cosmetically hidden -- the passthrough
 * (its original mechanism) and, since v0.61.0, the original-size pair
 * (whose hide converted from real removal to this same suppression --
 * see applyOriginalSizeVisibility). */
function hiddenOutputNames(node) {
  const names = []
  if (node.properties?.[PROP_SHOW_PASSTHROUGH] === false) names.push(PASSTHROUGH_NAME)
  if (node.properties?.[PROP_SHOW_ORIGINAL_SIZE] === false) names.push(...ORIGINAL_SIZE_NAMES)
  return names
}

function installPassthroughVisibility(node) {
  if (node._epsPassthroughPatched) return
  node._epsPassthroughPatched = true

  const originalDrawSlots = node.drawSlots
  if (typeof originalDrawSlots !== 'function') return // defensive: unrecognized litegraph build

  node.drawSlots = function (ctx, options) {
    const slots = []
    for (const name of hiddenOutputNames(this)) {
      const idx = outputIndexByName(this, name)
      const slot = idx !== -1 ? this._concreteOutputs?.[idx] : null
      if (slot && typeof slot.draw === 'function') slots.push(slot)
    }

    if (slots.length === 0) {
      originalDrawSlots.call(this, ctx, options)
      return
    }

    // Patch just these slots' own draw() for this single synchronous
    // call, then put each back exactly as found (own-property vs.
    // inherited — see file header: never leave an own `undefined`
    // shadowing the prototype's real draw()).
    const restores = slots.map((slot) => ({
      slot,
      hadOwnDraw: Object.prototype.hasOwnProperty.call(slot, 'draw'),
      original: slot.draw
    }))
    for (const { slot } of restores) slot.draw = () => {}
    try {
      originalDrawSlots.call(this, ctx, options)
    } finally {
      for (const { slot, hadOwnDraw, original } of restores) {
        if (hadOwnDraw) slot.draw = original
        else delete slot.draw
      }
    }
  }
}

// --------------------------------------------------------------- M2: the size grid
//
// A <canvas> DOM widget acting as a 2D size pad. x -> `width`, y -> `height`,
// linear over [GRID_MIN_SIZE, Grid max]. See file header for the sizing +
// pointer-event + widget-sync rationale; this section is the implementation.

const GRID_WIDGET_NAME = 'eps_resolution_grid'
const GRID_WIDGET_TYPE = 'eps_resolution_grid'

// No GRID_MIN_H anymore (owner fix 2026-07-21): the pad is a full-width
// square, so the node's minimum WIDTH is what floors it — see file header.
export const GRID_MIN_SIZE = 64 // pad's logical minimum on both axes
const GRID_MAX_DEFAULT = 2048 // node property seed; FORMAT.md §6.5 M2 (owner ask 2026-07-20: "make 2048 the
// default max size" — was 4096 in v0.15.0. NEW nodes only: attach() seeds this via addProperty(), which is a
// silent this.properties[name] = default assignment (see file header) never touching an EXISTING node's already-
// serialized property value — an old workflow's saved "Grid max" keeps whatever it was, by design, no migration.
const GRID_MAX_FLOOR = 256 // "Grid max" property clamp: sane lower bound
const GRID_MAX_CEILING = 16384 // matches width/height widgets' own INPUT_TYPES max
const SNAP_FALLBACK = 64 // used when `multiple_of` is 0 (off)
// Width/height's OWN declared step when `multiple_of` is off (0) --
// nodes_resolution.py's INPUT_TYPES `"step": 1` for both fields (M5,
// owner report 2026-09-08 below). NOT the same fallback as SNAP_FALLBACK
// above: that 64 is a sensible default GRID-LINE spacing for the size pad
// when no real constraint exists, unrelated to what the backend actually
// declared these widgets' own arrow/typed step to be. A literal constant,
// not read live off the widget, because by the time `multiple_of` goes
// back to 0 this file has already overwritten `options.step`/`step2`
// itself -- there is nothing left on the widget to "restore" a native
// value FROM.
const NATIVE_DIMENSION_STEP = 1
const GRIDLINE_STEP = 512
const DEFAULT_ANCHOR = 1024 // plotting anchor when BOTH axes are 0 (matches the backend's own INPUT_TYPES default)
const ACCENT_COLOR = 'rgb(66, 133, 244)' // house accent, lora_library/notebook.js's selection color

// Readout strip under the square: two lines of the SAME small size (owner
// bug 2026-07-21 — the dimension line was too large, and megapixels wrapped
// onto its own line). Line 1 = dims (left) + MP (right-aligned, same line);
// line 2 = reduced aspect, muted. Exported constants are consumed by
// tests/test_resolution_grid_js.py; the app entry uses only init()/attach().
export const TEXT_STRIP_H = 22 // total strip height, CSS px — ONE readout line
/** Extra strip height when the incoming-image line is also drawn (2026-07-29).
 * Added to TEXT_STRIP_H — never a second magic total — so the one-line
 * geometry every earlier fix settled stays exactly as it was. */
export const SOURCE_LINE_H = 15
/** The source line's baseline, below line 1's. */
const READOUT_LINE2_BASELINE = 15 + SOURCE_LINE_H
/** Muted prefix marking the second line as the INPUT, so the two lines can
 * never be confused for each other at a glance. */
const SOURCE_PREFIX = 'in'
const SOURCE_PREFIX_GAP = 6
export const READOUT_FONT_SIZE = 11 // px — the ONE size the whole readout shares
export const READOUT_FONT = `${READOUT_FONT_SIZE}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`
export const READOUT_FONT_STRONG = `600 ${READOUT_FONT}`
const READOUT_LINE1_BASELINE = 15 // px below the square's bottom edge
const READOUT_ASPECT_GAP = 8 // px between the dims and the aspect on the one line
const READOUT_INSET_X = 4 // text inset from the pad's flush left/right edges
const DOM_WIDGET_MARGIN_FALLBACK = 10 // BaseDOMWidgetImpl.DEFAULT_MARGIN (frontend scripts/domWidget.ts)

const GRID_STYLE_TAG_ID = 'eps-resolution-grid-style'
let gridStylesInjected = false

// DOM widgets are skipped by ComfyUI's own tooltip layer on purpose
// ("these use native browser tooltips" -- NodeTooltip.vue), so the pad
// documents itself with a plain `title`. Hoisted (v0.101.0) so the scale
// mode can swap it for GRID_INERT_TITLE and put it back exactly.
const GRID_TITLE =
  'Drag inside the pad to set the target size. The readout below the pad ' +
  'shows width x height, the aspect ratio, and the megapixel count. ' +
  'Drag the far edge of the node to make the pad bigger.'

// The Notebook's CSS (web/lora_library/notebook.js CSS_TEXT) is the house
// reference palette: dark panel bg / muted border / two text tones, all
// theme-CSS-variables-with-fallback so it reads on both Comfy themes.
const GRID_CSS_TEXT = `
.eps-res-grid-canvas {
  display: block;
  width: 100%;
  box-sizing: border-box;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  border-radius: 4px;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}
/* v0.101.0 scale mode: the pad is inert -- dimmed and untouchable -- in
   BOTH renderers via this one class, since neither WidgetDOM.vue (Vue) nor
   the classic overlay reliably greys a DOM widget for us (section
   "v0.101.0: scale multiplier"). pointer-events: none is the real gate;
   attachGridDrag's own pointerdown guard is the belt-and-suspenders. */
.eps-res-grid-canvas.eps-res-grid-inert {
  opacity: 0.5;
  pointer-events: none;
  cursor: default;
}
.eps-res-prompt-overlay {
  position: fixed; inset: 0; z-index: 10000;
  display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}
.eps-res-prompt {
  min-width: 260px; padding: 14px;
  background: var(--comfy-menu-bg, #262626);
  border: 1px solid var(--border-color, #444);
  border-radius: 6px;
  display: flex; flex-direction: column; gap: 10px;
  font-family: inherit; font-size: 12px;
  color: var(--input-text, #ccc);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
}
.eps-res-prompt-input {
  width: 100%; box-sizing: border-box; padding: 5px 6px;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  border-radius: 3px; color: var(--input-text, #ccc);
  font-family: inherit; font-size: 12px;
}
.eps-res-prompt-row { display: flex; gap: 8px; justify-content: flex-end; }
.eps-res-prompt-row button {
  padding: 4px 12px; cursor: pointer;
  background: var(--comfy-input-bg, #1e1e1e);
  border: 1px solid var(--border-color, #444);
  border-radius: 3px; color: var(--input-text, #ccc);
  font-family: inherit; font-size: 12px;
}
`

function injectGridStyles() {
  if (gridStylesInjected) return
  gridStylesInjected = true
  if (document.getElementById(GRID_STYLE_TAG_ID)) return
  const style = document.createElement('style')
  style.id = GRID_STYLE_TAG_ID
  style.textContent = GRID_CSS_TEXT
  document.head.appendChild(style)
}

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value))
}

function clamp01(value) {
  return clamp(value, 0, 1)
}

function gcdInt(a, b) {
  a = Math.round(Math.abs(a))
  b = Math.round(Math.abs(b))
  while (b) {
    const t = b
    b = a % b
    a = t
  }
  return a || 1
}

/** "3:2"-style reduced aspect ratio via gcd. Exported for tests. */
export function formatAspect(w, h) {
  const g = gcdInt(w, h)
  return `${Math.round(w / g)}:${Math.round(h / g)}`
}

/** "0.52 MP" / "2.1 MP" / "12 MP" — precision tapers as the number grows.
 * Exported for tests. */
export function formatMegapixels(w, h) {
  const mp = (w * h) / 1_000_000
  const decimals = mp >= 10 ? 0 : mp >= 1 ? 1 : 2
  return `${mp.toFixed(decimals)} MP`
}

/**
 * The readout strip's text (FORMAT.md §6.5 M2, owner fix 2026-07-21):
 * line 1 is `dims` on the left with `mp` RIGHT-ALIGNED on the SAME line
 * (megapixels never wrap onto their own line anymore); line 2 is `aspect`,
 * muted. Both lines render at the one READOUT_FONT_SIZE. Pure over
 * computeDisplayWH()'s result; exported for tests.
 */
export function getReadoutLines(disp) {
  const wLabel = disp.wAuto ? 'auto' : String(Math.round(disp.rawW))
  const hLabel = disp.hAuto ? 'auto' : String(Math.round(disp.rawH))
  return {
    dims: `${wLabel} x ${hLabel}`,
    mp: formatMegapixels(disp.dispW, disp.dispH),
    aspect: formatAspect(disp.dispW, disp.dispH)
  }
}

/**
 * The SOURCE line's text — the incoming image's own size, in the same
 * shape `getReadoutLines` produces for the target (owner ask 2026-07-29:
 * "show the width/height/ratio of the incoming image (if the input is
 * hooked up) at the bottom of the panel in addition to the info for the
 * grid. Display in a similar format").
 *
 * `null` when there is nothing trustworthy to show (no link, an upstream
 * that displays no image, an image element that hasn't finished decoding
 * yet so its natural size still reads 0) — the caller then draws no second
 * line and the strip stays one line tall, so an unconnected node looks
 * exactly as it did before this feature.
 *
 * Pure over plain numbers; exported for tests.
 */
export function getSourceReadoutLine(width, height) {
  const w = Math.round(Number(width) || 0)
  const h = Math.round(Number(height) || 0)
  if (!(w > 0 && h > 0)) return null
  return {
    dims: `${w} x ${h}`,
    mp: formatMegapixels(w, h),
    aspect: formatAspect(w, h)
  }
}

/** Index of this node's `image` input, or -1. Name-based, never positional:
 * §6.5's input ORDER is not frozen the way its output order is. */
function imageInputSlot(node) {
  const inputs = node?.inputs
  if (!Array.isArray(inputs)) return -1
  return inputs.findIndex((input) => input && input.name === 'image')
}

// ----------------------------------------------- pass-through incoming-size walk
//
// Owner report 2026-08-28: "If an image is plugged into a switcher, and
// then into a resolution node, the app can't tell what the resolution is."
// `readIncomingImageSize`'s own docstring already explained the caution
// that shaped its original one-hop design: "a wrong number here would be
// worse than no number." This section widens the walk WITHOUT abandoning
// that principle -- it only ever steps through classes it can positively
// identify as pure pass-throughs (`EPSSwitcher`, `EPSDistributor`, core
// `Reroute`/rgthree's `Reroute (rgthree)`); anything else, known or not, is
// a WALL whose own displayed image (if any) is read, never assumed to
// forward something else's.
//
// v1.2.0 NESTED REACH (owner ask 2026-10-03: "Make sure all of the nodes
// that can control other nodes also looks into nested nodes"; FORMAT.md
// §7.10 nested reach, §6.5). The walk used to climb with litegraph's own
// `getInputNode`, which stops dead at a subgraph boundary: it returns the
// SubgraphNode (not the real source) when the image comes OUT of a subgraph
// and null when it comes IN through a subgraph input node, so the source
// line and `copy from image` silently went blank across a boundary. Every
// hop now steps through `api.js`'s boundary-aware resolvers instead
// (`upstreamSources` below): a hop returns an ARRAY, because a node inside a
// subgraph DEFINITION that several SubgraphNodes instantiate has one real
// source PER INSTANCE -- those feed the very same collect -> summarize
// machinery as a switcher's several slots, so disagreeing instances read as
// an honest "mixed: ..." and agreeing ones as one size, never a guess.
// Cycle-guarded by PATH id ("3:2") for a located node, since inner node ids
// can collide with root ids in older builds.

//: Class ids/`.type` values this walk treats as pass-throughs. Verified
//: against THIS repo, not guessed: `eps_image/nodes_distributor.py` class
//: `EPSDistributor`, `eps_image/nodes_switcher.py`'s
//: `_make_switcher_ns(class_id="EPSSwitcher", prefix="image", ...)`
//: (root `__init__.py` registers both under these exact
//: NODE_CLASS_MAPPINGS keys, which is what `comfyClass` carries at
//: runtime), and core's Reroute node id -- `web/eps_image/cross_sweep.js`'s
//: own `REROUTE_CLASSES`/`frame_saver.js`'s `resolveWiredVideo` already
//: independently pin the same two reroute strings (own-your-helpers: this
//: is a fresh copy, not an import, per this pack's usual convention for
//: frontend/backend AND cross-file parity alike).
const REROUTE_TYPES = new Set(['Reroute', 'Reroute (rgthree)'])

//: Bounded walk depth (own ask: "Bounded depth (e.g. 8) and cycle-guarded")
//: -- generous for any real workflow, small enough that a malformed graph
//: (a cycle the id-based guard somehow missed, or a very long reroute
//: chain) can never make this walk expensive.
const MAX_INCOMING_WALK_DEPTH = 8

/** *node*'s classId the way the rest of this pack resolves one off a LIVE
 * litegraph node -- `comfyClass` first (real ComfyUI nodes), then
 * `constructor.comfyClass`, then the bare litegraph `.type` (what a plain
 * core Reroute carries, having no comfyClass of its own). Identical
 * fallback chain to `distributor.js`/`switcher.js`'s own `classIdOf`-shaped
 * helpers and `frame_saver.js`'s `resolveWiredVideo` -- own copy, not
 * shared. */
function classIdOf(node) {
  return node?.comfyClass || node?.constructor?.comfyClass || node?.type || null
}

/** The live upstream NODE wired into *node*'s input at *slotIndex*, via
 * litegraph's own `getInputNode` (the same API `readIncomingImageSize`
 * always used) -- `null` for an unwired slot, a missing/renamed API, or
 * any thrown error (fail-soft: an unreadable graph is a wall, never a
 * guess). Single-graph only: since v1.2.0 this is the FALLBACK under
 * `upstreamSources` (a host with no live `app.graph`, a node that is not in
 * it -- the unit tests' fakes -- or a resolver that finds nothing on an odd
 * host), never the primary read. */
function upstreamNodeAt(node, slotIndex) {
  if (slotIndex < 0 || typeof node?.getInputNode !== 'function') return null
  try {
    return node.getInputNode(slotIndex) || null
  } catch (error) {
    warn('getInputNode failed during the incoming-size walk', error)
    return null
  }
}

/**
 * The walk's ONE hop primitive (v1.2.0 nested reach): the node(s) really
 * feeding *item*'s input at *slotIndex*, as walk items `{node, graph?,
 * pathId?}` -- an ARRAY, because stepping out of a node inside a shared
 * subgraph definition fans out to one source per instance. *item* is either
 * the entry node (`{node}`, location unknown) or a previous hop's result
 * (which carries the `graph` + `pathId` it was found at).
 *
 *  - Resolved by the shared `api.resolveSourcesAt` (lora_library/api.js, the
 *    one copy of this logic -- it was a hand-kept twin of frame_saver.js's
 *    until the lead folded both into api.js). Entry (no `item.graph`):
 *    locates the node (one entry per instance) and crosses every boundary.
 *    A previous result (has `item.graph`): resolved FROM THAT EXACT PLACE,
 *    never by re-resolving the node object again. That matters: a shared
 *    definition's inner node is the same OBJECT under every instance's path,
 *    so re-resolving it would fan out to ALL instances' outer sources and
 *    make a Resolution fed through instance 1 appear to see instance 2's
 *    image too -- a false "mixed". Staying on the lane keeps each hop exact.
 *  - Nothing resolved (or no live root, or the resolver threw): the native
 *    `getInputNode` read, so a fake/odd host works exactly as before. A
 *    SubgraphNode that read returns is never taken as a wall when a root is
 *    live: that is the dangling-output case the resolver just walked (an
 *    unconnected subgraph output feeds nothing; the prompt drops it too).
 * @param {object|null} root @param {{node: object, graph?: object, pathId?: string}} item
 * @param {number} slotIndex
 * @returns {Array<{node: object, graph?: object, pathId?: string, slot?: number}>}
 */
function upstreamSources(root, item, slotIndex) {
  if (slotIndex < 0) return []
  if (root) {
    try {
      // The shared lane-aware hop (api.js `resolveSourcesAt`): the entry node
      // is located and resolved per instance, a previous hop's result is
      // resolved from the exact place it was found.
      const resolved = resolveSourcesAt(root, item, slotIndex)
      if (resolved.length > 0) return resolved
    } catch (error) {
      warn('nested source resolution failed during the incoming-size walk', error)
    }
  }
  const native = upstreamNodeAt(item.node, slotIndex)
  if (!native) return []
  if (root && isSubgraphNode(native)) return []
  return [{ node: native }]
}

/**
 * The `toggles` widget value as a plain object -- own copy of
 * `nodes_switcher.py`'s `_parse_toggles`/`cross_sweep.js`'s own
 * `parseToggles` degrade rule (mirrored, not imported, per the round
 * brief): malformed JSON, or JSON that isn't a plain object, degrades to
 * "no overrides recorded" (every wired slot enabled) -- never throws.
 */
function parseSwitcherToggles(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {
    // malformed -> every connected slot enabled, same as the backend.
  }
  return {}
}

/** Every ENABLED, WIRED `image_N` input slot of an `EPSSwitcher` node, as
 * upstream walk items -- nodes_switcher.py's exact enabled rule: a toggles
 * key is disabled ONLY when explicitly `false`; an absent key, a
 * malformed/non-object toggles value, or a non-boolean-false value all
 * mean enabled. Own copy of the rule `cross_sweep.js`'s `enabledSlotLinks`
 * implements for the run-count estimator's SERIALIZED-graph view -- this
 * one reads the LIVE litegraph node instead (`node.inputs` is an array of
 * `{name, link}` here, not the estimator's name-keyed map), so it is
 * re-derived rather than imported. *item* is the switcher's own walk item
 * (v1.2.0 nested reach: a switcher INSIDE a subgraph steps out of it
 * through the right SubgraphNode, and one slot can fan out to several items
 * across a shared definition's instances -- see `upstreamSources`). */
function switcherSlotUpstreams(root, item) {
  const node = item.node
  const toggles = parseSwitcherToggles(widgetByName(node, 'toggles')?.value)
  const inputs = Array.isArray(node?.inputs) ? node.inputs : []
  const upstreams = []
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]
    if (!input || !/^image_\d+$/.test(input.name || '')) continue
    if (input.link == null) continue
    if (toggles[input.name] === false) continue
    upstreams.push(...upstreamSources(root, item, i))
  }
  return upstreams
}

/** *item*'s single upstream at the named input (or slot 0 when *inputName*
 * is `null`, core Reroute's shape), as a (possibly empty) array of walk
 * items -- kept the same shape `switcherSlotUpstreams` returns so the walk
 * can treat every pass-through class uniformly. `EPSDistributor` has exactly
 * ONE real `image` input regardless of how many of ITS OWN outputs are
 * individually gated -- which of its outputs this walk arrived through
 * never matters, the source is the same either way. */
function singlePassThroughUpstream(root, item, inputName) {
  const inputs = Array.isArray(item.node?.inputs) ? item.node.inputs : []
  const slot =
    inputName == null ? 0 : inputs.findIndex((input) => input && input.name === inputName)
  if (slot < 0 || slot >= inputs.length) return []
  return upstreamSources(root, item, slot)
}

/** The live pixel size *node* itself is displaying -- generalizes the
 * original `readIncomingImageSize`'s `.imgs`/`imageIndex` read (same
 * fields, same "focused cell or first image" rule) so it can be applied to
 * ANY wall node the walk reaches, not only a directly-wired one. `null`
 * when there is nothing decoded yet to show. */
function ownDisplayedImageSize(node) {
  const imgs = node?.imgs
  if (!Array.isArray(imgs) || !imgs.length) return null
  const index =
    typeof node.imageIndex === 'number' && node.imageIndex >= 0 ? node.imageIndex : 0
  const img = imgs[index] || imgs[0]
  const w = Number(img?.naturalWidth) || 0
  const h = Number(img?.naturalHeight) || 0
  return w > 0 && h > 0 ? { width: w, height: h } : null
}

/**
 * Walks UP from *node*'s `image` input through pass-through classes only
 * (`EPSSwitcher` fans into its own enabled+wired slots; `EPSDistributor`
 * and both Reroute flavors follow their one input), collecting every
 * reachable WALL node's own live pixel size. Bounded to
 * `MAX_INCOMING_WALK_DEPTH` hops and cycle-guarded -- a revisited node
 * stops that branch rather than looping, so even a malformed graph (a
 * genuine cycle) terminates. An unknown class is always a wall: its own
 * `.imgs` is read, never assumed to forward anything.
 *
 * v1.2.0 nested reach (owner ask 2026-10-03, FORMAT.md §7.10): every hop
 * crosses subgraph boundaries (`upstreamSources`), so an image arriving out
 * of a subgraph's output, or in through a subgraph input from outside, or
 * through two levels of nesting, is found like a flat wire. A boundary
 * crossing happens INSIDE one hop and does not spend `MAX_INCOMING_WALK_DEPTH`
 * (only pass-through nodes do). The guard keys a located node by its PATH id
 * ("3:2" -- the same inner node can sit under several SubgraphNode
 * instances, and inner ids can collide with root ids in older builds) and an
 * un-located one by node id, as before. A wall INSIDE a subgraph reports its
 * own `imgs`, which is correct: that is the image it displays.
 *
 * Not pure (it reads the live graph), but exported so tests can drive it
 * against small fake node/graph fixtures the way `resolveWiredVideo`-style
 * helpers elsewhere in this pack are tested.
 * @param {object} node
 * @returns {Array<{width:number, height:number}>}
 */
export function collectIncomingImageSizes(node) {
  const slot = imageInputSlot(node)
  const root = liveRootOf(node)
  const start = upstreamSources(root, { node }, slot)
  if (start.length === 0) return []

  const sizes = []
  const seen = new Set()
  let frontier = start
  for (let depth = 0; depth < MAX_INCOMING_WALK_DEPTH && frontier.length > 0; depth++) {
    const next = []
    for (const candidate of frontier) {
      const target = candidate?.node
      const id = target?.id
      const key =
        candidate?.pathId != null ? `path:${candidate.pathId}` : id != null ? `id:${id}` : target
      if (seen.has(key)) continue
      seen.add(key)

      const classId = classIdOf(target)
      if (classId === 'EPSSwitcher') {
        next.push(...switcherSlotUpstreams(root, candidate))
      } else if (classId === 'EPSDistributor') {
        next.push(...singlePassThroughUpstream(root, candidate, 'image'))
      } else if (REROUTE_TYPES.has(target?.type) || REROUTE_TYPES.has(classId)) {
        next.push(...singlePassThroughUpstream(root, candidate, null))
      } else {
        const size = ownDisplayedImageSize(target)
        if (size) sizes.push(size)
      }
    }
    frontier = next
  }
  return sizes
}

/**
 * The walk's DECISION over a plain array of sizes -- pure, no graph
 * touched, so the mixed/single/none logic is unit-tested without a live
 * node. `'none'` for zero reachable sources (today's behavior, unchanged);
 * `'single'` when every reachable source agrees on one width×height
 * (reported exactly as today); `'mixed'` when they differ -- `sizes` lists
 * each DISTINCT width×height once, in first-seen order, for an honest
 * "mixed: …" readout rather than silently picking one ("a wrong number
 * here would be worse than no number", generalized to a wrong CHOICE
 * between several real numbers).
 * @param {Array<{width:number, height:number}>} sizes
 * @returns {{kind:'none'}
 *   | {kind:'single', width:number, height:number}
 *   | {kind:'mixed', sizes:Array<{width:number, height:number}>}}
 */
export function summarizeIncomingSizes(sizes) {
  const valid = (Array.isArray(sizes) ? sizes : []).filter(
    (s) => s && Number(s.width) > 0 && Number(s.height) > 0
  )
  if (valid.length === 0) return { kind: 'none' }
  const first = { width: Number(valid[0].width), height: Number(valid[0].height) }
  const allSame = valid.every(
    (s) => Number(s.width) === first.width && Number(s.height) === first.height
  )
  if (allSame) return { kind: 'single', width: first.width, height: first.height }
  const seen = new Set()
  const distinct = []
  for (const s of valid) {
    const width = Number(s.width)
    const height = Number(s.height)
    const key = `${width}x${height}`
    if (seen.has(key)) continue
    seen.add(key)
    distinct.push({ width, height })
  }
  return { kind: 'mixed', sizes: distinct }
}

/** `summarizeIncomingSizes(collectIncomingImageSizes(node))` -- the one
 * live-graph entry point every caller below (the readout, the probe, and
 * `copy from image`) shares, so they can never disagree about what is
 * currently reachable. */
function resolveIncomingImageSummary(node) {
  return summarizeIncomingSizes(collectIncomingImageSizes(node))
}

/**
 * The incoming image's natural pixel size -- `{width, height}` for a
 * SINGLE unambiguous reachable source, else `null` (zero reachable
 * sources, same as before this feature existed; and a MIXED result too --
 * "a wrong number here would be worse than no number" extends to picking
 * one of several disagreeing sources, which is exactly the "worse than no
 * number" case, not a wrong-but-plausible read). Kept as the plain
 * `{width,height}|null` shape for any caller that only wants a trustworthy
 * single answer; `resolveIncomingImageSummary`/`currentSourceLine` are
 * what the readout and `copy from image` use directly to also surface
 * "mixed" distinctly from "nothing yet".
 *
 * Historically ONE HOP only (`getInputNode` straight off the `image`
 * slot); since the 2026-08-28 owner report ("plugged into a switcher …
 * the app can't tell what the resolution is") it walks UP through
 * `collectIncomingImageSizes`'s pass-through classes first, and since
 * v1.2.0 (owner ask 2026-10-03, FORMAT.md §7.10 nested reach) every hop of
 * that walk also crosses subgraph boundaries. Everything remains
 * optional-chained/try-caught throughout that walk, so a missing graph, an
 * unlinked slot, a renamed API, or an upstream mid-load all still degrade to
 * `null` here exactly as before.
 */
function readIncomingImageSize(node) {
  const summary = resolveIncomingImageSummary(node)
  return summary.kind === 'single' ? { width: summary.width, height: summary.height } : null
}

/**
 * The SOURCE readout line's content for *summary* -- the ordinary
 * `getSourceReadoutLine` shape for `'single'`, a single combined `mixed`
 * STRING (owner ask: report the ambiguity honestly, e.g. "mixed: 1024x1024,
 * 832x1216" -- several differing sizes have no one aspect or megapixel
 * count to show, so those two fields are dropped for this case) for
 * `'mixed'`, and `null` for `'none'` (draw nothing, exactly today's
 * behavior for an unconnected/empty-upstream node). Pure over
 * `summarizeIncomingSizes`'s own result; exported for tests.
 * @param {{kind:string, width?:number, height?:number,
 *   sizes?:Array<{width:number, height:number}>}} summary
 * @returns {null | {mixed:string} | {dims:string, mp:string, aspect:string}}
 */
export function sourceLineForSummary(summary) {
  if (!summary) return null
  if (summary.kind === 'single') return getSourceReadoutLine(summary.width, summary.height)
  if (summary.kind === 'mixed' && Array.isArray(summary.sizes) && summary.sizes.length > 0) {
    const parts = summary.sizes.map((s) => `${Math.round(s.width)}x${Math.round(s.height)}`)
    return { mixed: `mixed: ${parts.join(', ')}` }
  }
  return null
}

/** `sourceLineForSummary(resolveIncomingImageSummary(node))` -- the ONE
 * shared computation `hasSourceLine` (height math) and `drawGrid` (the
 * actual draw) both call, so they can never disagree about whether/what
 * the second readout line shows (the same "ask the same question"
 * discipline that closed the original line-2-clipped bug class). */
function currentSourceLine(node) {
  return sourceLineForSummary(resolveIncomingImageSummary(node))
}

/** Whether the source line should be drawn right now (and therefore
 * whether the readout strip is two lines tall). One place, so the draw
 * code and every height calculation can never disagree. */
function hasSourceLine(node) {
  return currentSourceLine(node) !== null
}

//: How long to keep watching for a just-wired upstream image to finish
//: decoding, and how often. 250ms x 12 = 3s, which covers a NAS/LAN load
//: without leaving a timer running behind a node nobody is looking at.
const SOURCE_PROBE_INTERVAL_MS = 250
const SOURCE_PROBE_MAX_TRIES = 12

/**
 * Re-checks for an incoming image size shortly after a repaint that found
 * none, and repaints once it appears.
 *
 * The race this closes: setting an `<img>`'s `src` starts an async
 * fetch+decode, so a node wired to a fresh LoadImage reports
 * `naturalWidth === 0` for the first frames. Without this the source line
 * would stay hidden until some UNRELATED repaint happened to land after
 * the decode — the same slow-load shape as EPS Image Grid's own 2026-07-21
 * bug, and worse over a LAN.
 *
 * Self-cancelling: stops the moment a size resolves (the repaint it
 * triggers is the last one), after SOURCE_PROBE_MAX_TRIES, or if the node
 * is torn down. At most one probe per node — a repeat call while one is
 * already pending is a no-op, so the per-frame draw path can call this
 * unconditionally.
 */
function scheduleSourceProbe(node) {
  const state = node._epsGrid
  if (!state || state.sourceProbe) return
  // v0.68.1 (2026-08-21): only when the `image` input is actually wired --
  // an unwired node repainted (every drag tick, resize, configure) used to
  // arm this 12 x 250 ms poll each time, for a size that cannot appear.
  if (node.inputs?.[imageInputSlot(node)]?.link == null) return
  let tries = 0
  const tick = () => {
    if (!node._epsGrid || node._epsGrid !== state) return // node gone/replaced
    state.sourceProbe = null
    if (!state.canvas?.isConnected) return
    if (currentSourceLine(node)) {
      applyGridHeight(node)
      applyWidthDrivenNodeSize(node)
      renderGrid(node)
      return
    }
    if (++tries >= SOURCE_PROBE_MAX_TRIES) return
    state.sourceProbe = setTimeout(tick, SOURCE_PROBE_INTERVAL_MS)
  }
  state.sourceProbe = setTimeout(tick, SOURCE_PROBE_INTERVAL_MS)
}

function getGridMax(node) {
  const raw = Number(node.properties?.[PROP_GRID_MAX])
  const value = Number.isFinite(raw) && raw > 0 ? raw : GRID_MAX_DEFAULT
  return clamp(Math.round(value), GRID_MAX_FLOOR, GRID_MAX_CEILING)
}

/** Snap unit for a drag: the `multiple_of` widget's value when it's > 0
 * (FORMAT.md §6.5 M2), else the pad's own 64 fallback. */
function getSnapUnit(node) {
  const widget = widgetByName(node, 'multiple_of')
  const value = widget ? Number(widget.value) : 0
  return value > 0 ? value : SNAP_FALLBACK
}

function snapTo(value, unit) {
  if (!(unit > 0)) return value
  return Math.round(value / unit) * unit
}

/**
 * Snaps *value* to the nearest multiple of *unit* via `snapTo` above (the
 * SAME function the M2 grid drag already uses -- no second rounding
 * implementation, per the M5 owner report below: "for a number to snap to
 * the nearest number divisible by 4"), then clamps into [min, max]. The
 * clamp matters because a snap can overshoot a widget's own bound --
 * width 16383 with multiple_of 100 rounds to 16400, past WIDTH_MAX
 * (16384) -- something `snapTo` alone never has to guard against (the
 * grid drag doesn't need it: GRID_MAX_CEILING is itself multiple-of-
 * friendly, and dragging inside the pad can't exceed it). `unit <= 0`
 * ("off") skips the SNAP but still clamps -- a plain INT widget always
 * enforces its own min/max regardless of `multiple_of`, so "off" still
 * leaves the number unchanged in the only case that matters (an already
 * in-bounds value passes straight through). Pure; exported for tests.
 * @param {number} value @param {number} unit @param {number} min @param {number} max
 * @returns {number}
 */
export function snapDimensionValue(value, unit, min, max) {
  return clamp(snapTo(value, unit), min, max)
}

/** `multiple_of`'s current value if positive/finite, else 0 ("off") --
 * shared by the M5 widget-step sync and the width/height self-snap below
 * so both read the SAME single source, and both fail soft to "off" on a
 * missing widget or a garbled saved value (a malformed `multiple_of` must
 * never throw -- FORMAT.md §7/§8). Deliberately its OWN small helper, not
 * shared with `getSnapUnit` above or `conformNodeSizeToRatio` below: those
 * two have their OWN "off" fallback (SNAP_FALLBACK=64, and "no snap at
 * all" respectively), a DIFFERENT semantic from M5's own "off" fallback
 * (NATIVE_DIMENSION_STEP=1) -- own-your-helpers rather than a shared
 * function whose callers would disagree on what "off" even returns. */
function currentMultipleOfValue(node) {
  return Number(widgetByName(node, 'multiple_of')?.value) || 0
}

/**
 * Reads the live `width`/`height` widgets and derives what the pad should
 * PLOT. Never returns a 0 — an axis at 0 (derive mode) is "mirrored" from
 * the other axis purely for plotting (both 0 falls back to DEFAULT_ANCHOR on
 * both axes), so the dot always lands somewhere meaningful instead of
 * pinned at the pad's origin corner. `wAuto`/`hAuto` say which axis (if any)
 * is really in derive mode, for the "auto" readout label.
 */
function computeDisplayWH(node) {
  const rawW = Number(widgetByName(node, 'width')?.value) || 0
  const rawH = Number(widgetByName(node, 'height')?.value) || 0
  const wAuto = rawW <= 0
  const hAuto = rawH <= 0

  let dispW = rawW
  let dispH = rawH
  if (wAuto && hAuto) {
    dispW = DEFAULT_ANCHOR
    dispH = DEFAULT_ANCHOR
  } else if (wAuto) {
    dispW = rawH
  } else if (hAuto) {
    dispH = rawW
  }

  return { rawW, rawH, dispW, dispH, wAuto, hAuto }
}

/** Resolves theme colors through actual computed CSS custom properties —
 * Canvas2D's fillStyle/strokeStyle do not understand `var(...)` themselves,
 * so these must be read via getComputedStyle on a connected element first. */
function readThemeColors(el) {
  const cs = getComputedStyle(el)
  const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback
  return {
    panelBg: pick('--comfy-input-bg', '#1e1e1e'),
    border: pick('--border-color', '#444'),
    text: pick('--input-text', '#ccc'),
    muted: pick('--descrip-text', '#999')
  }
}

/** `widget.value = value; widget.callback?.(value)` — see file header
 * ("Widget-value writes"). No-ops when the value hasn't actually changed, to
 * avoid firing a widget callback (which may mark the graph dirty / touch
 * undo history) on every no-op pointermove tick during a drag. */
function setWidgetValue(widget, value) {
  if (!widget || widget.value === value) return
  widget.value = value
  try {
    widget.callback?.(value)
  } catch (error) {
    warn('width/height widget callback threw', error)
  }
}

/** Writes both axes as real numbers (never 0 — FORMAT.md §6.5 M2) and
 * repaints. This is the ONLY function that turns a drag (or `copy from
 * image`, its other caller) into widget state.
 * (The two setWidgetValue callbacks each request a repaint too; since
 * v0.68.1 `renderGrid` coalesces all three into one paint per frame.)
 *
 * `conformNodeSizeToRatio` (M4, owner ask 2026-08-28) runs FIRST, width as
 * the anchor, before either field is written -- computing the FINAL
 * numbers up front, rather than writing the raw pair and hoping a wrapped
 * width/height callback's own re-derivation lands correctly, matters here:
 * `setWidgetValue`'s value+callback idiom means writing width THEN height
 * separately would let width's own ratio-lock callback wrap (installed by
 * `wireRatioLock`, forward-referenced -- see this function's own module
 * position) derive and write height from the JUST-WRITTEN width, only for
 * the very next line here to immediately overwrite it with the UNCONFORMED
 * raw `height` argument, silently undoing the lock. Pre-conforming once,
 * here, and writing the already-correct pair sidesteps that ordering
 * hazard entirely -- the ratio-lock wrap's own re-derivation on top of an
 * already-conformed pair is then a providable no-op (same inputs, same
 * deterministic math), never a second, different answer. */
function writeSize(node, width, height) {
  const conformed = conformNodeSizeToRatio(node, width, height, 'width')
  // Both writes are consequences of the conform above, not edits: under
  // `withRatioDerivedWrite` the lock's wraps leave the pair exactly as
  // computed (2026-10-05: they used to re-derive from it and could move the
  // anchor by a pixel for an inexact ratio -- see that function).
  withRatioDerivedWrite(node, () => {
    setWidgetValue(widgetByName(node, 'width'), conformed.width)
    setWidgetValue(widgetByName(node, 'height'), conformed.height)
  })
  renderGrid(node)
}

function isGridVisible(node) {
  return node.properties?.[PROP_SHOW_GRID] !== false
}

/** Toggles just the DOM-level show/hide (element display + widget.hidden).
 * Split out from resync so both the property-toggle path
 * (applyGridVisibility, below — an ABSOLUTE resync) and the attach/reload
 * path (applyWidthDrivenNodeSize, below) can share it without pulling in
 * each other's resync semantics. */
function applyGridShowHide(node) {
  const state = node._epsGrid
  if (!state) return
  const show = isGridVisible(node)
  state.canvas.style.display = show ? '' : 'none'
  state.domWidget.hidden = !show
}

/**
 * The LITEGRAPH-reported height of the grid widget for a node *nodeWidth*
 * wide: the full-width square plus the readout strip. The square's drawn
 * side is the ELEMENT width (nodeWidth - 2*margin), and the frontend boxes
 * the element at (reported height - 2*margin) — see file header — so
 * reporting nodeWidth + TEXT_STRIP_H is exactly what makes the element box
 * come out square-plus-strip. Pure; exported for tests.
 */
export function computeGridWidgetHeight(nodeWidth, withSourceLine = false) {
  return (
    Math.max(1, Number(nodeWidth) || 0) + TEXT_STRIP_H + (withSourceLine ? SOURCE_LINE_H : 0)
  )
}

/** The element's own inline CSS height for a node *nodeWidth* wide: the
 * square's side (the content width) plus the readout strip. Pure; exported
 * for tests. */
export function computeGridElementHeight(nodeWidth, margin, withSourceLine = false) {
  const m = Number.isFinite(margin) ? margin : DOM_WIDGET_MARGIN_FALLBACK
  const side = Math.max(1, (Number(nodeWidth) || 0) - 2 * m)
  return side + TEXT_STRIP_H + (withSourceLine ? SOURCE_LINE_H : 0)
}

/** computeGridWidgetHeight() gated on `Show grid` — the live number every
 * litegraph-facing sizing knob reports (hidden collapses to a hard 0). */
function gridWidgetHeightFor(node) {
  return isGridVisible(node) ? computeGridWidgetHeight(node.size[0], hasSourceLine(node)) : 0
}

/**
 * Pushes the CURRENT width-derived answer into the two sizing knobs that
 * need live maintenance: `domWidget.computedHeight` (read directly by the
 * DOM overlay between arranges; also re-derived by `_arrangeWidgets` from
 * the computeSize closure) and the element's own inline height/minHeight
 * (the knob the ~7px-sliver finding says at least one build treats as
 * authoritative — file header). `domWidget.computeSize` and
 * `getMinHeight`/`getMaxHeight` are live closures over the same number,
 * installed once in attachSizeGrid(). Write-guarded so the ResizeObserver
 * can call this without style churn (its own feedback loop must converge).
 * Never touches node.size — applyWidthDrivenNodeSize() owns that.
 */
function applyGridHeight(node) {
  const state = node._epsGrid
  if (!state) return
  const px = isGridVisible(node)
    ? `${Math.round(
        computeGridElementHeight(
          node.size[0],
          Number(state.domWidget?.margin),
          hasSourceLine(node)
        )
      )}px`
    : '0px'
  if (state.canvas.style.height !== px) state.canvas.style.height = px
  if (state.canvas.style.minHeight !== px) state.canvas.style.minHeight = px
  state.domWidget.computedHeight = gridWidgetHeightFor(node)
}

/**
 * HEIGHT FOLLOWS WIDTH (FORMAT.md §6.5 M2, owner fix 2026-07-21): assigns
 * the node's height from node.computeSize()[1] — which already includes
 * the width-derived pad, because the grid widget's computeSize closure
 * reads node.size[0] live. An ASSIGNMENT, never a max() against the
 * current height: that discipline is the whole stuck-tall fix. There is no
 * independent tall state to preserve, so a taller drag snaps back and a
 * narrower node shrinks, in the same frame (file header has the onResize
 * and no-oscillation analysis). No-op while the grid is hidden (a grid-less
 * node sizes like any stock node) or when the grid never attached
 * (fail-soft path). `growWidthToMinimum` additionally raises WIDTH to
 * litegraph's own minimum (attach/reload) — it never narrows, so a
 * reloaded workflow keeps its saved width and only has its height
 * recomputed from it.
 *
 * Sizes via the `size` ACCESSOR, not setSize(): setSize() is the caller of
 * onResize, where this runs on every resize-drag frame — the accessor does
 * the same _size write (plus the frontend's layout-store mutation) without
 * re-entering the callback.
 */
function applyWidthDrivenNodeSize(node, { growWidthToMinimum = false } = {}) {
  if (!node._epsGrid || !isGridVisible(node)) return
  let computed = node.computeSize()
  if (growWidthToMinimum && computed[0] > node.size[0]) {
    node.size = [computed[0], node.size[1]]
    computed = node.computeSize() // height depends on width — remeasure at the grown width
  }
  const height = computed[1]
  if (Number.isFinite(height) && node.size[1] !== height) {
    node.size = [node.size[0], height]
    node.setDirtyCanvas(true, true)
  }
}

/** Property-toggle path (Show grid flips; also reused, via resyncSize(),
 * whenever an outputs-array change fires applyOriginalSizeVisibility/
 * applyPassthroughVisibility): an ABSOLUTE resync, matching every other
 * property toggle in this file — hiding the grid reclaims its space;
 * re-showing recomputes the pad from the node's current width
 * (height-follows-width has no other state to restore, an improvement on
 * v0.19.3's land-back-on-the-floor tradeoff). */
function applyGridVisibility(node) {
  if (!node._epsGrid) return
  applyGridShowHide(node)
  resyncSize(node)
  if (isGridVisible(node)) renderGrid(node)
}

/**
 * FULL-WIDTH SQUARE plot region (FORMAT.md §6.5 M2, owner fix 2026-07-21 —
 * supersedes the centered `min(availW, availH)` letterbox of v0.17-v0.19):
 * the square IS the widget's full width, locked to the left and right
 * edges — plotX is always 0 and side == cssW, so there is structurally
 * never empty space beside the pad. Square cells (owner bug 2026-07-20)
 * stay automatic: mapX/mapY share the ONE side/span scale, which is now
 * simply the content width. Shared by drawGrid() (so the visual gridlines/
 * diagonal/crosshair are square) AND attachGridDrag()'s pointer mapping (so
 * a drag along the visible diagonal actually produces width == height) —
 * one function, two callers, so they can never drift apart into "looks
 * square but drags rectangular" or vice versa. Pure; exported for tests.
 */
export function getPlotRect(cssW) {
  return { plotX: 0, plotY: 0, side: Math.max(1, Number(cssW) || 0) }
}

/** Target value (GRID_MIN_SIZE..gridMax) -> px offset within the plot
 * square. The single shared scale both axes use. Pure; exported for
 * tests. */
export function valueToPlot(value, side, gridMax) {
  const span = Math.max(1, gridMax - GRID_MIN_SIZE)
  return clamp01((value - GRID_MIN_SIZE) / span) * side
}

/** px offset within the plot square -> target value; valueToPlot()'s
 * inverse (before snapping/rounding). A pointer past the square's edges
 * clamps to the edge value, exactly like the visual pad edge. Pure;
 * exported for tests. */
export function plotToValue(px, side, gridMax) {
  const span = Math.max(1, gridMax - GRID_MIN_SIZE)
  return GRID_MIN_SIZE + clamp01(px / Math.max(1, side)) * span
}

/**
 * Draws the pad's contents: gridlines every GRIDLINE_STEP, a faint 1:1
 * diagonal, a crosshair + dot at the current target, and the two-line
 * readout below. All colors come from readThemeColors() so the pad reads
 * on both Comfy themes without any light/dark branching. The plot is the
 * FULL-WIDTH square from getPlotRect() — mapX/mapY share valueToPlot()'s
 * one scale, so a 1000x1000 target sits on the true 45° diagonal and every
 * gridline cell is visually square, not just numerically square.
 */
function drawGrid(node, ctx, cssW) {
  const canvas = node._epsGrid.canvas
  const colors = readThemeColors(canvas)
  const gridMax = getGridMax(node)
  const disp = computeDisplayWH(node)

  const { plotX, plotY, side } = getPlotRect(cssW)
  const mapX = (v) => plotX + valueToPlot(v, side, gridMax)
  const mapY = (v) => plotY + valueToPlot(v, side, gridMax)

  // Gridlines every 512 units.
  ctx.save()
  ctx.strokeStyle = colors.border
  ctx.globalAlpha = 0.35
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let u = GRIDLINE_STEP; u < gridMax; u += GRIDLINE_STEP) {
    const x = Math.round(mapX(u)) + 0.5
    ctx.moveTo(x, plotY)
    ctx.lineTo(x, plotY + side)
    const y = Math.round(mapY(u)) + 0.5
    ctx.moveTo(plotX, y)
    ctx.lineTo(plotX + side, y)
  }
  ctx.stroke()
  ctx.restore()

  // Faint 1:1 diagonal (w == h locus under this now-uniform mapping — the
  // dot always sits exactly on it when w==h, and now that's visually TRUE,
  // not just numerically true, since mapX/mapY share one scale).
  ctx.save()
  ctx.strokeStyle = ACCENT_COLOR
  ctx.globalAlpha = 0.3
  ctx.setLineDash([4, 4])
  ctx.beginPath()
  ctx.moveTo(mapX(GRID_MIN_SIZE), mapY(GRID_MIN_SIZE))
  ctx.lineTo(mapX(gridMax), mapY(gridMax))
  ctx.stroke()
  ctx.restore()

  // Crosshair — drawn ONLY from the origin edges (top + left; origin =
  // smallest size, since mapX/mapY grow right/down) TO the dot, never past it
  // (owner ask 2026-07-21). The segments beyond the dot (x to its right, y
  // below it) would lie OUTSIDE the target rectangle the user is defining —
  // they'd be sizes LARGER than the chosen W/H — so hiding them leaves the two
  // lines tracing the right + bottom edges of the image rectangle, meeting at
  // the dot (the rectangle's far corner).
  const tx = mapX(disp.dispW)
  const ty = mapY(disp.dispH)
  const txPx = Math.round(tx) + 0.5
  const tyPx = Math.round(ty) + 0.5
  ctx.save()
  ctx.strokeStyle = ACCENT_COLOR
  ctx.globalAlpha = 0.45
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(txPx, plotY) // vertical: top edge down to the dot (hidden below it)
  ctx.lineTo(txPx, tyPx)
  ctx.moveTo(plotX, tyPx) // horizontal: left edge across to the dot (hidden right of it)
  ctx.lineTo(txPx, tyPx)
  ctx.stroke()
  ctx.restore()

  // Dot: a panel-bg "halo" cutout ring, then the solid accent dot on top —
  // reads cleanly against the crosshair/gridlines on either theme.
  ctx.save()
  ctx.beginPath()
  ctx.arc(tx, ty, 7, 0, Math.PI * 2)
  ctx.fillStyle = colors.panelBg
  ctx.fill()
  ctx.beginPath()
  ctx.arc(tx, ty, 5, 0, Math.PI * 2)
  ctx.fillStyle = ACCENT_COLOR
  ctx.fill()
  ctx.restore()

  // Readout: two lines of the SAME small size (owner fix 2026-07-21 — the
  // 13px dimension line was too large). Line 1: "1024 x 512" (or "auto"
  // per axis) left + "0.52 MP" RIGHT-ALIGNED on the same line, never
  // wrapped onto its own line. Line 2: the reduced aspect, muted. The
  // strip sits directly below the square (which ends at plotY + side) and
  // spans the pad's full width, matching the square's flush edges.
  // v0.101.0: in scale mode line 1 says what will actually COME OUT
  // (`out 3840 x 2160 (2x)` with an image, `2048 x 2048 (2x of 1024 x
  // 1024)` without) instead of the typed target -- `currentScaleReadoutLine`
  // is null whenever the multiplier is 0, so the pre-v0.101.0 line below is
  // untouched for every node that never set it.
  const scaleLine = currentScaleReadoutLine(node)
  const lines = scaleLine || getReadoutLines(disp)
  const baseY = plotY + side + READOUT_LINE1_BASELINE
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  // ONE line (owner ask 2026-07-21 — the ratio goes NEXT TO the pixel
  // dimensions, not on its own line below): dims (strong) then the reduced
  // aspect (muted) immediately after it on the left; megapixels (muted)
  // right-aligned on the same line.
  ctx.textAlign = 'left'
  ctx.font = READOUT_FONT_STRONG
  ctx.fillStyle = colors.text
  ctx.fillText(lines.dims, READOUT_INSET_X, baseY)
  const dimsWidth = ctx.measureText(lines.dims).width
  ctx.font = READOUT_FONT
  ctx.fillStyle = colors.muted
  // Scale mode: the "(2x)" / "(2x of 1024 x 1024)" tag takes the aspect's
  // slot (the aspect follows it when there is one); otherwise exactly the
  // aspect, as always.
  const mutedText = scaleLine
    ? [scaleLine.tag, scaleLine.aspect].filter(Boolean).join(' ')
    : lines.aspect
  const mutedX = READOUT_INSET_X + dimsWidth + READOUT_ASPECT_GAP
  ctx.fillText(mutedText, mutedX, baseY)
  if (lines.mp) {
    // The scale-mode tag can be long on a narrow pad; the megapixels are
    // dropped rather than drawn over it (compact, never garbled). The
    // pre-v0.101.0 line keeps its unconditional draw.
    const mpFits =
      !scaleLine ||
      cssW - READOUT_INSET_X - ctx.measureText(lines.mp).width >=
        mutedX + ctx.measureText(mutedText).width + READOUT_ASPECT_GAP
    if (mpFits) {
      ctx.textAlign = 'right'
      ctx.fillText(lines.mp, cssW - READOUT_INSET_X, baseY)
    }
  }

  // Line 2 (2026-07-29 owner ask, widened 2026-08-28 to walk through
  // pass-through nodes): the INCOMING image, same shape as line 1 -- dims,
  // then the reduced aspect, with megapixels right-aligned -- but entirely
  // muted and prefixed "in", so the target size stays the one thing that
  // reads as the node's own value. When the walk finds several DIFFERING
  // sizes reachable (a switcher fanning in more than one size, say), that
  // shape has no single aspect/MP to show, so `sourceLineForSummary`
  // returns one combined "mixed: …" string instead -- drawn plain, no
  // aspect/MP fields. Drawn only when there is a real number (or a mixed
  // summary) to show; `hasSourceLine` gates the strip height off the exact
  // same `currentSourceLine` call, so the text can never land outside the
  // element.
  const sourceLine = currentSourceLine(node)
  if (!sourceLine) scheduleSourceProbe(node)
  if (sourceLine) {
    const baseY2 = plotY + side + READOUT_LINE2_BASELINE
    ctx.font = READOUT_FONT
    ctx.fillStyle = colors.muted
    ctx.textAlign = 'left'
    ctx.fillText(SOURCE_PREFIX, READOUT_INSET_X, baseY2)
    const prefixWidth = ctx.measureText(SOURCE_PREFIX).width
    const dimsX = READOUT_INSET_X + prefixWidth + SOURCE_PREFIX_GAP
    if (sourceLine.mixed) {
      ctx.fillText(sourceLine.mixed, dimsX, baseY2)
    } else {
      ctx.fillText(sourceLine.dims, dimsX, baseY2)
      const sourceDimsWidth = ctx.measureText(sourceLine.dims).width
      ctx.fillText(sourceLine.aspect, dimsX + sourceDimsWidth + READOUT_ASPECT_GAP, baseY2)
      ctx.textAlign = 'right'
      ctx.fillText(sourceLine.mp, cssW - READOUT_INSET_X, baseY2)
    }
  }
  ctx.restore()
}

/**
 * v0.68.1 (2026-08-21): ONE paint per animation frame per node. A single
 * drag tick used to paint three times -- writeSize() -> the width AND
 * height callback wraps (each calls renderGrid) -> its own renderGrid() --
 * and every paint is a layout read (getBoundingClientRect) plus a full 2D
 * redraw. Every caller keeps calling renderGrid(); the paint itself
 * (`paintGrid`) lands once, on the next frame. Where requestAnimationFrame
 * is missing (a non-browser probe) it paints synchronously, as before.
 */
function renderGrid(node) {
  const state = node._epsGrid
  if (!state) return
  if (typeof requestAnimationFrame !== 'function') {
    paintGrid(node)
    return
  }
  if (state.renderRaf != null) return
  state.renderRaf = requestAnimationFrame(() => {
    state.renderRaf = null
    paintGrid(node)
  })
}

/** devicePixelRatio-aware repaint: resizes the canvas's backing store to
 * match its CURRENT CSS size (read fresh every call — the "draw-time width
 * check" that keeps this correct regardless of what triggered the repaint,
 * the ResizeObserver included), then draws. Fails soft: a draw error is
 * logged and never breaks the caller (widget writes already happened by the
 * time this runs — see writeSize()). Reached only through renderGrid(). */
function paintGrid(node) {
  const state = node._epsGrid
  if (!state?.canvas?.isConnected) return
  if (!isGridVisible(node)) return

  const canvas = state.canvas
  // getBoundingClientRect() is SCALED by litegraph's canvas zoom (a CSS
  // `transform: scale()` on an ancestor); divide it out to recover the
  // intrinsic (unzoomed) CSS size. The readout's line baselines (+15/+29) and
  // TEXT_STRIP_H are FIXED px added to `side` (= the draw width): drawing at a
  // zoom-shrunk width while those offsets stayed constant pushed line 2 (the
  // aspect) past the also-shrunk element bottom and clipped it — the
  // owner-reported "second line is cut off", reproducing at any zoom < 100%
  // (the rig defaults to 66%). Unzooming keeps the strip math exact at every
  // zoom, and keeps the backing store full-res (crisper text) when zoomed out.
  // (clientWidth is unusable here — the element's width comes from the
  // transform, not layout, so it reads 0.)
  const zoom = app.canvas?.ds?.scale || 1
  const rect = canvas.getBoundingClientRect()
  const cssW = Math.max(1, Math.round(rect.width / zoom))
  const cssH = Math.max(1, Math.round(rect.height / zoom))
  const dpr = window.devicePixelRatio || 1
  const bufW = Math.max(1, Math.round(cssW * dpr))
  const bufH = Math.max(1, Math.round(cssH * dpr))
  if (canvas.width !== bufW) canvas.width = bufW
  if (canvas.height !== bufH) canvas.height = bufH

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  try {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)
    drawGrid(node, ctx, cssW)
  } catch (error) {
    warn('grid draw failed', error)
  }
}

/**
 * Wires pointerdown/move/up drag -> writeSize(), mirroring notebook.js's
 * wireSplitter (see file header). Returns a `cancel()` the caller stashes
 * for node-removal cleanup (a removed node's pointerup never fires, so
 * in-flight window listeners would otherwise leak).
 *
 * Modifiers (FORMAT.md §6.5 M2, owner ask 2026-07-20 — supersedes v0.15.0's
 * "Shift = free drag / no snap"): Shift constrains the drag to a 1:1
 * square; Ctrl/Cmd constrains to the aspect ratio the box had when THIS
 * drag started. The two are mutually exclusive (Shift wins if somehow both
 * are held — a fixed 1:1 is the more explicit ask, and the two targets
 * would otherwise conflict). Snapping (to `multiple_of`, else 64) now
 * applies under BOTH modifiers and under no modifier at all — there is no
 * more no-snap path. The raw-pointer -> width/height mapping below uses
 * getPlotRect()/plotToValue() — the SAME full-width square and scale
 * drawGrid() paints with — so a drag along the visible 45° diagonal lands
 * on width == height even without Shift, and Shift's forced equality
 * survives snapping exactly (both axes run the identical snapTo(), so
 * equal inputs stay equal).
 */
function attachGridDrag(node, canvasEl) {
  let drag = null // { pointerId, aspect, startX, startY }

  const applyFromEvent = (event) => {
    const rect = canvasEl.getBoundingClientRect()
    const gridMax = getGridMax(node)
    const { plotX, plotY, side } = getPlotRect(rect.width)
    const x = clamp(event.clientX - rect.left, 0, rect.width)
    const y = clamp(event.clientY - rect.top, 0, rect.height)

    // Inverse of drawGrid()'s mapX/mapY via the SAME shared plotToValue()
    // scale for both axes (the square-cells fix). A pointer below the
    // square (over the readout strip) clamps to the bottom edge value,
    // exactly like the visual pad edge.
    let w = plotToValue(x - plotX, side, gridMax)
    let h = plotToValue(y - plotY, side, gridMax)

    if (event.shiftKey) {
      // Constrain to a 1:1 square: whichever axis the pointer has pushed
      // further from the pad's origin drives both. No drag-start state
      // needed (unlike Ctrl's captured aspect), so toggling Shift mid-drag
      // just works.
      const size = Math.max(w, h)
      w = size
      h = size
    } else if (drag && (event.ctrlKey || event.metaKey)) {
      // Lock the aspect captured at drag start; let whichever axis has
      // moved further from the drag's origin drive the other (a plain,
      // predictable rule — this pad is deliberately the ANTI-Resolution-
      // Master, so "width always drives" would be simpler still, but this
      // reads more naturally under a real drag).
      const aspect = drag.aspect > 0 ? drag.aspect : 1
      const dxAbs = Math.abs(x - drag.startX)
      const dyAbs = Math.abs(y - drag.startY)
      if (dyAbs > dxAbs) w = h * aspect
      else h = w / aspect
    }

    // Snapping applies unconditionally now — Shift no longer means
    // "free drag" (FORMAT.md §6.5 M2, supersedes v0.15.0).
    const snap = getSnapUnit(node)
    w = snapTo(w, snap)
    h = snapTo(h, snap)

    w = clamp(Math.round(w), GRID_MIN_SIZE, gridMax)
    h = clamp(Math.round(h), GRID_MIN_SIZE, gridMax)
    writeSize(node, w, h)
  }

  const onMove = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    event.preventDefault()
    applyFromEvent(event)
  }

  function detach() {
    if (drag) {
      try {
        canvasEl.releasePointerCapture(drag.pointerId)
      } catch {
        // Not captured, or already released — nothing to do.
      }
    }
    window.removeEventListener('pointermove', onMove, { capture: true })
    window.removeEventListener('pointerup', endDrag, { capture: true })
    window.removeEventListener('pointercancel', endDrag, { capture: true })
    drag = null
  }

  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return
    detach()
  }

  canvasEl.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return // primary mouse button / touch / pen only
    // v0.101.0: inert in scale mode (the CSS `pointer-events: none` is
    // what normally stops the event ever arriving; this is the guard for
    // a build whose overlay re-enables pointer events on the element).
    if (node._epsGrid?.scaleInert) return
    const rect = canvasEl.getBoundingClientRect()
    const disp = computeDisplayWH(node)
    drag = {
      pointerId: event.pointerId,
      aspect: disp.dispH > 0 ? disp.dispW / disp.dispH : 1,
      startX: clamp(event.clientX - rect.left, 0, rect.width),
      startY: clamp(event.clientY - rect.top, 0, rect.height)
    }
    try {
      canvasEl.setPointerCapture(event.pointerId)
    } catch {
      // Best-effort, mirrors notebook.js's wireSplitter — the window-level
      // listeners below still cover the drag either way.
    }
    // Capture phase, deliberately -- notebook.js's 2026-07-30 finding: the
    // Vue-nodes DOM wrapper stops pointer events from BUBBLING to window, so
    // plain window listeners never fire there and the drag never ends.
    // Capture descends from the window first, so it fires in both renderers;
    // the removeEventListener calls above must pass the same flag.
    window.addEventListener('pointermove', onMove, { capture: true })
    window.addEventListener('pointerup', endDrag, { capture: true })
    window.addEventListener('pointercancel', endDrag, { capture: true })
    // Defensive per the round brief — see file header's pointer-event
    // paragraph for why this is (structurally) redundant on THIS frontend's
    // sibling-DOM-widget model, and why it's kept anyway.
    event.preventDefault()
    event.stopPropagation()
    applyFromEvent(event)
  })

  return () => detach()
}

/**
 * Creates and wires the size-grid DOM widget for *node*. Guarded against
 * double-attach; every failure path is caught and logged so a setup error
 * never blocks the rest of attach() — the typed width/height fields keep
 * working regardless (FORMAT.md §6.5 M2's fail-soft requirement).
 */
function attachSizeGrid(node) {
  if (node._epsGrid) return
  try {
    injectGridStyles()

    if (typeof node.addDOMWidget !== 'function') {
      warn('this ComfyUI frontend has no addDOMWidget; size grid not attached')
      return
    }

    const canvasEl = document.createElement('canvas')
    canvasEl.className = 'eps-res-grid-canvas'
    canvasEl.title = GRID_TITLE // see the constant's own comment

    const domWidget = node.addDOMWidget(GRID_WIDGET_NAME, GRID_WIDGET_TYPE, canvasEl, {
      hideOnZoom: true,
      serialize: false,
      // Both the EXACT width-derived height (min == max) — the widget is
      // precisely that tall, per the height-follows-width model. NOT
      // v0.19.3's floor-with-no-ceiling (`getMaxHeight → Infinity`), which
      // is what let the node hold an independent tall state it could get
      // stuck in (file header). Hidden still collapses to a hard 0/0.
      getMinHeight: () => gridWidgetHeightFor(node),
      getMaxHeight: () => gridWidgetHeightFor(node)
    })
    // Same two independent non-serialization flags as notebook.js's
    // attachDomWidget()/premiere-bridge's attachBarWidget() — see either
    // file's header for why both are needed. Grid state derives entirely
    // from the width/height widgets; nothing new serializes here.
    domWidget.serialize = false
    domWidget.serializeValue = () => undefined

    // The third litegraph-facing sizing knob (file header), installed ONCE:
    // a LIVE closure over the node's current width. litegraph invokes it
    // argument-less from _arrangeWidgets and with the node's MIN width from
    // LGraphNode.computeSize(), so the height deliberately ignores the
    // argument and reads node.size[0] itself — this is also what makes
    // node.computeSize()[1] the complete required-height answer
    // applyWidthDrivenNodeSize() assigns from.
    domWidget.computeSize = (width) => [width ?? node.size[0], gridWidgetHeightFor(node)]

    node._epsGrid = {
      canvas: canvasEl,
      domWidget,
      resizeObserver: null,
      cancelDrag: null,
      // Pending source-size probe timer (2026-07-29) -- see scheduleSourceProbe.
      sourceProbe: null,
      // Pending requestAnimationFrame id for the coalesced repaint (v0.68.1)
      // -- see renderGrid.
      renderRaf: null,
      // v0.101.0: true while the scale mode makes the pad inert -- the
      // pointerdown guard in attachGridDrag reads it (applyScaleMultiplierState
      // writes it alongside the GRID_INERT_CLASS toggle).
      scaleInert: false
    }

    node.addProperty(PROP_SHOW_GRID, true, 'boolean')
    node.addProperty(PROP_GRID_MAX, GRID_MAX_DEFAULT, 'number')

    applyGridShowHide(node)
    // Fresh node: raise the width to litegraph's minimum if needed, then
    // derive the height from it (a fresh node's default size predates this
    // widget). The fourth knob (element inline height) follows.
    applyWidthDrivenNodeSize(node, { growWidthToMinimum: true })
    applyGridHeight(node)

    node._epsGrid.cancelDrag = attachGridDrag(node, canvasEl)

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        // The element's laid-out size changed — including width changes
        // from paths that never fire node.onResize (e.g. Vue-nodes
        // layout). Re-derive the node height from the width, refresh the
        // grid's own knobs, repaint. Every write in this chain is
        // change-guarded, so the observer CONVERGES (one corrective pass,
        // then quiescent) instead of looping on its own feedback.
        applyWidthDrivenNodeSize(node)
        applyGridHeight(node)
        renderGrid(node)
      })
      observer.observe(canvasEl)
      node._epsGrid.resizeObserver = observer
    } // else: renderGrid() always re-reads getBoundingClientRect() at draw
    // time, so anything else that triggers a repaint (widget edits,
    // configure, a resize) still draws at the correct, current size. With it
    // present, this is ALSO what repaints the pad once onResize (below) or
    // applyGridHeight() changes the canvas element's own CSS height —
    // belt-and-suspenders with onResize's own direct renderGrid() call, not
    // a substitute for it (this observer never fires from a change to
    // computeSize/computedHeight alone on a render backend that doesn't
    // reflect those into the element's actual CSS box).

    // The incoming-image line has to appear/disappear as the `image` input
    // is wired and unwired (2026-07-29 owner ask). `onConnectionsChange` is
    // litegraph's own hook for exactly that, and it also fires on
    // disconnect — so both directions are covered by one wrap. The height
    // changes with it (one line becomes two), hence applyGridHeight +
    // applyWidthDrivenNodeSize before the repaint, in the same order every
    // other size-affecting path here uses. Wrap-never-replace, per §7.1.
    chainHook(
      node,
      'onConnectionsChange',
      function () {
        applyGridHeight(node)
        applyWidthDrivenNodeSize(node)
        renderGrid(node)
      },
      { warn, label: 'connection-change grid refresh', onOriginalThrow: 'still-run' }
    )

    // A freshly-wired upstream image is usually still DECODING when
    // onConnectionsChange fires, so its naturalWidth reads 0 and the line
    // would silently stay hidden until something else repainted (the exact
    // shape of the Image Grid's own 2026-07-21 slow-load bug). One short
    // poll after any repaint that found no size, cheap and self-cancelling:
    // it stops as soon as a size appears or the tries run out.
    // "editing the numbers moves the dot" — wrap width/height so any
    // programmatic OR user-typed change repaints. try/finally (not catch):
    // an error in the pre-existing callback should propagate exactly as it
    // would without this wrapper; our repaint still runs either way.
    for (const name of ['width', 'height']) {
      const widget = widgetByName(node, name)
      if (!widget) continue
      chainHook(
        widget,
        'callback',
        function () {
          renderGrid(node)
        },
        { warn, label: 'grid repaint (width/height callback)', onOriginalThrow: 'still-run' }
      )
    }

    // Live resize drag: LGraphCanvas's resize interaction calls setSize()
    // on every drag frame, which fires this AFTER the new size lands.
    // applyWidthDrivenNodeSize() then assigns height = f(width) — dragging
    // the node taller snaps straight back, and narrowing it shrinks the
    // square and the node in the same frame; there is no way to leave the
    // drag with height out of step with width (owner bug 2026-07-21,
    // "can't reduce the height"). The assignment goes through the `size`
    // accessor, not setSize(), so this callback cannot re-enter itself
    // (file header). The grid's own knobs + repaint follow, since nothing
    // re-computes a plain computedHeight field for us on a bare drag.
    chainHook(
      node,
      'onResize',
      function (size) {
        applyWidthDrivenNodeSize(this)
        applyGridHeight(this)
        renderGrid(this)
      },
      { warn, label: 'grid repaint (onResize)' }
    )

    // configure() restores widgets_values with a bare assignment (no
    // callback — see file header), so a reloaded workflow needs its own
    // repaint hook. configure() also restores the saved size BEFORE calling
    // onConfigure (its last act), so the width seen here is the file's
    // saved width: height is recomputed from it — a workflow saved
    // stuck-tall by v0.19.3 loads normalized at its saved width, and one
    // saved by this version round-trips exactly (its saved height already
    // equals the derived height).
    chainHook(
      node,
      'onConfigure',
      function (info) {
        applyGridShowHide(this)
        applyWidthDrivenNodeSize(this, { growWidthToMinimum: true })
        applyGridHeight(this)
        if (isGridVisible(this)) renderGrid(this)
      },
      { warn, label: 'grid post-configure reconcile', onOriginalThrow: 'still-run' }
    )

    chainHook(
      node,
      'onRemoved',
      function () {
        try {
          node._epsGrid?.resizeObserver?.disconnect()
        } catch (error) {
          warn('grid resize-observer disconnect failed', error)
        }
        try {
          node._epsGrid?.cancelDrag?.()
        } catch (error) {
          warn('grid drag cleanup failed', error)
        }
        try {
          // The source-size probe (2026-07-29) is the only timer this widget
          // owns; a deleted node must not leave one ticking.
          if (node._epsGrid?.sourceProbe) {
            clearTimeout(node._epsGrid.sourceProbe)
            node._epsGrid.sourceProbe = null
          }
        } catch (error) {
          warn('source-probe cleanup failed', error)
        }
        try {
          // ...and the coalesced repaint's pending frame (v0.68.1).
          if (node._epsGrid?.renderRaf != null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(node._epsGrid.renderRaf)
            node._epsGrid.renderRaf = null
          }
        } catch (error) {
          warn('grid repaint-frame cleanup failed', error)
        }
      },
      { warn, label: 'grid teardown (onRemoved)', order: 'before' }
    )
  } catch (error) {
    warn('size grid setup failed; typed width/height fields remain usable', error)
  }
}

// --------------------------------------------------------------- M3: size presets
//
// A `preset` COMBO widget (NOT hand-drawn -- Vue nodes render standard
// widget types natively; the M2 pad + readout are an addDOMWidget <canvas>
// this file paints itself, which also renders under Vue) plus Save/Delete
// buttons, reflecting/writing the hidden
// `presets` STRING widget the backend contract defines: JSON array of
// preset NAMES, default `"[]"`. Non-empty selection = fan-out (backend
// runs once per preset, ignoring the five typed fields); empty = classic
// single-run, unchanged from M1/M2. Since v0.67.1 a MANUAL edit of any of
// the five fields clears the selection (`wireManualEditClearsSelection`)
// -- the fields you see are always the fields that run. eps_image/nodes_resolution.py's
// INPUT_TYPES already ships `presets` with `"hidden": True` in its OWN
// options (the §7.5 Vue-mode hide flag) -- this section adds the matching
// canvas-mode `widget.hidden` flag and replaces it with real UI.
//
// ---- Widget-order divergence from the literal brief (verified, not an
// oversight) ----
//
// The task brief calls for the `preset` combo at `node.widgets[0]`, above
// `width`. That is NOT done here -- it would corrupt every reload of
// width/height/resize_method/interpolation/multiple_of/presets for every
// user's EXISTING saved workflow, verified directly against this rig's
// installed `comfyui_frontend_package`'s `LGraphNode.ts`
// (`api-BqIxvqZ8.js.map`, `../../src/lib/litegraph/src/LGraphNode.ts`):
//   - SERIALIZE (`o.widgets_values[i] = val`, ~L972-980) writes at the
//     widget's RAW index in `node.widgets`, `continue`-skipping (leaving a
//     HOLE, which JSON round-trips to `null`) any `widget.serialize ===
//     false` widget it passes over.
//   - RESTORE (`widget.value = info.widgets_values[i++]`, ~L917-924) reads
//     via a SEPARATE counter that only advances past NON-skipped widgets --
//     i.e. it expects the saved array to already be dense/compacted, which
//     the save side never produces once a skip sits before a kept widget.
//   These two are provably NOT symmetric except when every `serialize:
//   false` widget sits at the true TAIL of `node.widgets` (no kept widget
//   after it) -- exactly this file's own `GRID_WIDGET_NAME` DOM widget, and
//   exactly the reasoning `web/eps_image/image_grid.js`'s "Clear button"
//   section and `web/lora_library/controller.js`'s header ALREADY document
//   independently ("Two distinct ... serialize flags" / "declared last...
//   do not reorder without re-checking this") -- this is a previously-
//   verified, load-bearing constraint of this exact codebase, not a novel
//   finding. A leading `preset` combo -- serialized or not -- also breaks
//   EVERY pre-existing saved workflow outright: `configure()`'s restore is
//   purely positional, so inserting anything before `width` shifts every
//   later widget's read by one, silently reassigning width's saved value to
//   the new widget, height's to width, etc. `migrateWidgetsValues`
//   (`litegraphUtil.ts`, wired from `litegraphService.ts`'s node `configure`
//   override) does NOT rescue this -- it only reconciles a widget that
//   toggled `forceInput`, and bails (`return widgetsValues` unchanged)
//   whenever the widget/value counts disagree, which is exactly this case.
//   (2026-10-05: `Save`/`Delete` are now ONE DOM-widget row, `eps_resolution_
//   preset_row`, in the same slot -- the same reasoning applies unchanged.)
//   So instead: `preset`/`Save`/`Delete` are inserted immediately AFTER
//   every real backend widget (i.e. after `presets`) and BEFORE the M2 pad
//   -- the same provably-safe tail region `GRID_WIDGET_NAME` already
//   occupies alone. Verified against a plain trace of both loops for the
//   6-real+4-tail-frontend widget shape this file now has, both for a
//   fresh save/reload round trip and for a pre-this-feature workflow
//   loading (shorter `widgets_values`, no leading hole, the existing
//   `if (i >= values.length) break` early-exit leaves `presets`/`preset`/
//   `Save`/`Delete`/the pad at their fresh-construction defaults -- exactly
//   the graceful degradation every OTHER new field in this file already
//   relies on). "Save + Delete directly above the pad" (the brief's other
//   position requirement) IS satisfied exactly as asked.
//
// ---- Vue-nodes scope boundary (verified, not assumed) ----
//
// The combo itself is a REAL `addWidget('combo', ...)` widget, so Vue nodes
// render and single-pick it natively (confirmed against the installed
// frontend's `WidgetSelectDefault.vue`/`useProcessedWidgets.ts`:
// `createWidgetUpdateHandler` calls `widget.callback?.(newValue)` on a Vue
// pick exactly like `BaseWidget.setValue()` does on canvas -- `combo.
// callback` below is therefore the one write path both renderers share).
// The SHIFT/Ctrl/Cmd multi-select gesture is canvas-only, and this is a
// verified renderer limitation, not a missed case: Vue's combo
// (`WidgetSelectDefault.vue`/`useWidgetSelectActions.ts`) implements its
// OWN dropdown (a reka-ui Combobox) and never calls `widget.onClick` --
// canvas's `LGraphCanvas.processWidgetClick` -> `ComboWidget.onClick` path
// this file shadows below simply never runs under Vue, and there is no
// extension point in the Vue component to intercept a raw pointer event's
// modifier keys from outside core. Multi-select therefore degrades to
// "not reachable" (no error, nothing drawn wrong) under Vue nodes mode,
// consistent with this pack's existing, documented §7.5 Vue-mode gaps
// (hand-drawn controls; see `web/eps_image.js`'s `warnIfVueNodesMode`) --
// worth a follow-up if Eric wants it, not silently pretended away here.
//
// `LiteGraph` itself is referenced BELOW as an ambient global, unimported
// -- `web/lora_library/controller.js`'s header already established (and
// cites rgthree's own shipped `power_lora_loader.js` as prior art) that
// `LiteGraph`/`LGraphNode` are not importable via any stable path from a
// node pack's own web dir on real, currently-shipping ComfyUI frontends.
//
// ---- ContextMenu "stay open on click" verification ----
//
// VERIFIED against the SAME installed frontend's `ContextMenu.ts`
// (`api-BqIxvqZ8.js.map`, `../../src/lib/litegraph/src/ContextMenu.ts`,
// `inner_onclick()` ~L320-380): there is no `keep_open`/`closing` FIELD,
// but the mechanism is real -- an item's own `value.callback(...)`
// (distinct from the menu's top-level `options.callback`) is invoked with
// `this` bound to the clicked row DIV (~L353-362), and `if (r === true)
// close_parent = false` (~L361) means returning `true` from that callback
// stops `that.close()` (~L379) from ever running. `openMultiSelectMenu`
// below uses exactly that: each item's callback toggles the preset, mutates
// `this.textContent` in place (no full menu rebuild needed to show the new
// ✓ state), and returns `true`.
//
// ---- Vue "invalid" ring avoidance ----
//
// The combo's `.value` is never an ad-hoc display string. Canvas's
// `_displayValue`/Vue's `WidgetSelectDefault.vue` both derive the shown
// text from `options.getOptionLabel(value)`, but Vue ALSO cross-checks
// `value` against `options.values` and renders an invalid/error ring
// (`aria-invalid`, `ring-1 ring-destructive-background`) whenever it is
// absent (verified in `WidgetSelectDefault.vue`'s `isInvalid`/
// `selectedLabel`). So `.value` is always one of: `PRESET_NONE_VALUE`
// (0 selected), a real preset NAME (1 selected -- even one that no longer
// exists in the fetched store), or `PRESET_MULTI_VALUE` (2+ selected) --
// and `presetComboValues()` (a LIVE `options.values` function; ComboWidget.
// ts explicitly supports that, deprecation-warning aside -- controller.js's
// header already used this same escape hatch for the same reason) always
// folds the CURRENT value into the list even when it is not a "real"
// pickable option, so it is provably always "known" on both renderers.

const PRESETS_WIDGET_NAME = 'presets'
const PRESET_COMBO_NAME = 'preset'
const PRESET_COMBO_LABEL = 'preset'
const PRESETS_ROUTE = '/eps_resolution/presets'
const PRESETS_SAVE_ROUTE = '/eps_resolution/presets/save'
const PRESETS_DELETE_ROUTE = '/eps_resolution/presets/delete'

/** eps_image/nodes_resolution.py's 5-field preset "values" shape -- the
 * fields Save reads off the visible widgets and a picked preset applies
 * back onto them. */
const PRESET_FIELD_NAMES = ['width', 'height', 'resize_method', 'interpolation', 'multiple_of']

/** Sentinel `combo.value` tokens for the 0-/2+-selected states -- long,
 * double-underscore-namespaced strings a user-typed preset name is
 * exceedingly unlikely to collide with, and even if one somehow did,
 * `presetComboValues()`'s function form always folds the CURRENT value in,
 * so a collision would only ever cost a label, never a crash. See "Vue
 * invalid ring avoidance" above for why real, addressable tokens matter at
 * all instead of an arbitrary display string. */
const PRESET_NONE_VALUE = '__eps_resolution_preset_none__'
const PRESET_MULTI_VALUE = '__eps_resolution_preset_multi__'

// --------------------------------------------------- M3: pure helpers (tested under Node)

/** Parses the `presets` widget's raw JSON-array-of-names string. Identical
 * degrade-never-throw contract to `checkpoint_switcher.js`'s
 * `selectionFromWidgetValue` (this file's sibling precedent for a
 * JSON-array selection widget) -- malformed JSON, a non-array value, or a
 * missing/non-string *raw* all degrade to `[]`; non-string entries drop;
 * duplicates collapse to their first occurrence. (The backend's own
 * `_parse_preset_names`, `eps_image/nodes_resolution.py`, does NOT dedupe --
 * a deliberate divergence: this function feeds UI STATE, and this file's
 * own write path, `normalizeSelectionOrder`, can never itself produce a
 * duplicate, so the two never disagree about what actually runs.) */
export function selectionFromWidgetValue(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const seen = new Set()
  const out = []
  for (const entry of parsed) {
    if (typeof entry !== 'string' || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
  }
  return out
}

/** Adds/removes *name* from *list*, preserving every other entry's relative
 * order and never duplicating -- the ContextMenu multi-select toggle
 * primitive. Identical shape to `checkpoint_switcher.js`'s `toggleName`. */
export function toggleSelection(list, name, checked) {
  const arr = Array.isArray(list) ? list : []
  const has = arr.includes(name)
  if (checked) return has ? arr.slice() : [...arr, name]
  return has ? arr.filter((entry) => entry !== name) : arr.slice()
}

/** Re-sorts *selection* to the FETCHED list's own order (checkpoint_switcher
 * .js's established "order is the fetched list's order, not click order"
 * convention -- this file's `EPSCheckpointSwitcher` sibling), with any
 * still-selected name absent from *fetchedNames* ("missing" -- deleted or
 * renamed elsewhere) appended after, in ITS prior relative order rather
 * than dropped (req. 5: "stays in the selection... server errors loudly at
 * run time"). This is the ONE function every write path funnels through
 * (`commitSelection`) and every read path re-derives through
 * (`reconcilePresetsUi`), so the widget's serialized order is always
 * deterministic regardless of pick order or reload timing. Pure; exported
 * for tests. */
export function normalizeSelectionOrder(selection, fetchedNames) {
  const rawList = Array.isArray(selection) ? selection : []
  const names = Array.isArray(fetchedNames) ? fetchedNames : []
  const knownSet = new Set(names)
  const selectedSet = new Set(rawList.filter((name) => typeof name === 'string'))
  const known = names.filter((name) => selectedSet.has(name))
  const missing = []
  const seenMissing = new Set()
  for (const name of rawList) {
    if (typeof name !== 'string' || knownSet.has(name) || seenMissing.has(name)) continue
    seenMissing.add(name)
    missing.push(name)
  }
  return [...known, ...missing]
}

/** The combo's closed-box text for a given selection: "(none)" / the sole
 * name / "N presets" (req. 2's exact three-state contract). Pure and
 * state-free (no "(missing)" annotation -- that needs the fetched-name
 * SET, layered on top by `labelForToken` below); exported for tests. */
export function dropdownLabelFor(selection) {
  const list = Array.isArray(selection) ? selection : []
  if (list.length === 0) return '(none)'
  if (list.length === 1) return list[0]
  return `${list.length} presets`
}

/** Index of the widget named *name* in a plain widgets array -- the pure
 * core of the "find the pad widget's position and splice before it"
 * insertion arithmetic (`relocateBeforePad`), factored out so the index
 * math is directly Node-probeable without a real litegraph node. Pure;
 * exported for tests. */
export function presetRowIndexFor(widgets, name) {
  if (!Array.isArray(widgets)) return -1
  return widgets.findIndex((widget) => widget && widget.name === name)
}

// ------------------------------------------------------- M3: state + lookups

function presetsState(node) {
  return node._epsPresets || null
}

function presetExists(state, name) {
  return !!(state.presetsById && Object.prototype.hasOwnProperty.call(state.presetsById, name))
}

/** `combo.value` for the current selection -- the ONE place the 0/1/2+
 * cases map to a token (see "Vue invalid ring avoidance" above for why
 * these are real tokens, not ad-hoc strings). */
function currentComboValue(selection) {
  if (!selection || selection.length === 0) return PRESET_NONE_VALUE
  if (selection.length === 1) return selection[0]
  return PRESET_MULTI_VALUE
}

/** `options.getOptionLabel`'s implementation -- both renderers call this
 * for EVERY row (list build) and for the closed-box value alike (BaseWidget
 * ._displayValue / WidgetSelectDefault.vue's selectedLabel), so one token ->
 * one label, uniformly. Reuses `dropdownLabelFor` for the none/multi cases
 * so the closed-box text and a hypothetical multi-row's own label can never
 * drift apart into two different strings for the same state. */
function labelForToken(state, token) {
  if (token === PRESET_NONE_VALUE) return dropdownLabelFor([])
  if (token === PRESET_MULTI_VALUE) return dropdownLabelFor(state.selection)
  return presetExists(state, token) ? token : `${token} (missing)`
}

/** Live `options.values` for the combo -- `(none)` + every fetched name,
 * PLUS the combo's own CURRENT value if it isn't already one of those (the
 * multi-sentinel, or a single missing/deleted name) so Vue's
 * known-option check never flags it invalid. Deliberately a FUNCTION, not a
 * static array: `ComboWidget.ts`'s `getValues()` explicitly supports this
 * (deprecated-but-functional, per `lora_library/controller.js`'s own
 * documented use of the identical escape hatch), and it has to be live
 * anyway since the fetched list and the current value both change after
 * construction. */
function presetComboValues(state) {
  const values = [PRESET_NONE_VALUE, ...state.presetNames]
  const current = state.combo ? state.combo.value : PRESET_NONE_VALUE
  if (!values.includes(current)) values.push(current)
  return values
}

// ------------------------------------------------------- M3: selection commit

/**
 * v0.67.1 (owner report 2026-08-18: "if you have a preset set, and then
 * change any of the properties manually, the preset menu should reset to
 * none and there should be no preset applied. Currently it looks like a
 * preset is still selected ... and the preset is overriding the manual
 * size"). Root cause: `applyPresetValues` copies a preset onto the five
 * fields as a courtesy preview, but the hidden `presets` array stays
 * set -- and the BACKEND ignores the fields whenever that array is
 * non-empty (nodes_resolution.py's contract), so a hand-typed width was
 * silently overridden at run time by the still-selected preset. The
 * rule now: a MANUAL edit of any preset field clears the selection, so
 * what you see in the fields is what runs. Pure predicate so the probe
 * can pin it: clear iff a selection exists and the edit is not our own
 * preset-apply writing the fields (the reentrancy guard -- without it
 * picking a preset would clear itself on its first field write).
 * @param {{applying?: boolean, selection?: string[]}} state
 * @returns {boolean}
 */
export function clearsPresetOnManualEdit(state) {
  if (!state || state.applying) return false
  return Array.isArray(state.selection) && state.selection.length > 0
}

/** Wraps the five preset fields' widget callbacks (the one write path both
 * renderers share -- canvas `BaseWidget.setValue()` and Vue's
 * `createWidgetUpdateHandler` both call `widget.callback`, per the M3
 * header) so a manual edit clears the selection through `commitSelection`
 * -- combo to "(none)", hidden `presets` to "[]". try/finally, chaining
 * the original (the M2 grid's own width/height repaint wrap sits
 * underneath) -- the file's established wrap idiom. `copy from image` and
 * a grid drag both write through these same callbacks, so they count as
 * manual edits too: the owner's "change any of the properties". */
function wireManualEditClearsSelection(node, state) {
  for (const field of PRESET_FIELD_NAMES) {
    const widget = widgetByName(node, field)
    if (!widget) continue
    chainHook(
      widget,
      'callback',
      function () {
        if (clearsPresetOnManualEdit(state)) commitSelection(node, [])
      },
      { warn, label: 'preset clear on manual edit', onOriginalThrow: 'still-run' }
    )
  }
}

/** Copies preset *name*'s five stored values onto the visible width/height/
 * resize_method/interpolation/multiple_of widgets, through the file's own
 * `setWidgetValue` (value + callback, so serialization and the M2 grid's
 * width/height callback-wrap both see it -- `renderGrid` below is a second,
 * explicit repaint in case a field's own value didn't actually change and
 * `setWidgetValue`'s equal-value guard no-opped it). A courtesy preview
 * only -- once selection is non-empty the BACKEND ignores these fields
 * entirely and resolves straight from the store (nodes_resolution.py's own
 * docstring) -- but showing what a preset contains, and leaving sane values
 * behind if the user picks back to "(none)", is worth the two-line cost.
 * Missing/garbled preset data (deleted elsewhere between fetch and click) is
 * silently a no-op here; the backend is what "errors loudly at run time"
 * (req. 5), not this preview path.
 *
 * Ratio lock wins here too (M4, owner ask 2026-08-28): a locked ratio
 * conforms the preset's own stored size -- width kept, height recalculated
 * -- exactly like a hand-typed pair would be, and since the preset asked
 * for a SPECIFIC size, the panel says so (a toast naming both the
 * requested and the applied size) rather than silently handing back
 * something else ("a wrong number is worse than no number", applied to a
 * silent override too). Runs inside the SAME `state.applying` guard as the
 * plain field writes above, for the SAME reason: this is a courtesy write,
 * not a manual edit, and must not itself clear the very selection that
 * just produced it. */
function applyPresetValues(node, name) {
  const state = presetsState(node)
  if (!state) return
  const values = state.presetsById && state.presetsById[name]
  if (!values || typeof values !== 'object') return
  // v0.67.1: these field writes are OURS, not a manual edit -- the guard
  // `wireManualEditClearsSelection` reads (try/finally so a throwing
  // widget callback can never leave the flag stuck on).
  state.applying = true
  try {
    for (const field of PRESET_FIELD_NAMES) {
      if (!(field in values)) continue
      setWidgetValue(widgetByName(node, field), values[field])
    }
    const requestedW = Number(values.width)
    const requestedH = Number(values.height)
    if (Number.isFinite(requestedW) && Number.isFinite(requestedH)) {
      const conformed = conformNodeSizeToRatio(node, requestedW, requestedH, 'width')
      if (conformed.width !== requestedW || conformed.height !== requestedH) {
        withRatioDerivedWrite(node, () => {
          setWidgetValue(widgetByName(node, 'width'), conformed.width)
          setWidgetValue(widgetByName(node, 'height'), conformed.height)
        })
        toast(
          node,
          'warn',
          `Preset "${name}" is ${requestedW} x ${requestedH}; conformed to the locked ratio -- ` +
            `applied ${conformed.width} x ${conformed.height}.`
        )
      }
    }
    // M5 (owner report 2026-09-08): a selected preset's own width/height
    // must be snapped by its OWN multiple_of too -- the per-field loop
    // above already wrote this preset's `multiple_of` (last in
    // PRESET_FIELD_NAMES), so this reads the value that's actually live
    // now, not a stale prior one. Silent, like every other courtesy
    // correction in this function -- see `resnapCurrentSizeToMultipleOf`'s
    // own doc for why a bare write here is safe under this guard.
    resnapCurrentSizeToMultipleOf(node)
  } finally {
    state.applying = false
  }
  renderGrid(node)
}

/**
 * THE single write path for the selection -- every picker (plain combo
 * pick, "(none)", the multi-select menu's toggles, Save, Delete) funnels
 * through this. Normalizes to fetched order (`normalizeSelectionOrder`),
 * writes the hidden `presets` widget as JSON via value + callback (this
 * file's established `widget.value = x; widget.callback?.(x)` idiom, file
 * header), applies the sole preset's values when the result is exactly one
 * name (req. 2/req. "consistent regardless of the path that produced it" --
 * a multi-select toggle that nets down to one name applies exactly like a
 * plain pick), and re-renders the combo + Delete's enabled state.
 */
function commitSelection(node, nextSelection) {
  const state = presetsState(node)
  if (!state) return
  const ordered = normalizeSelectionOrder(nextSelection, state.presetNames)
  const json = JSON.stringify(ordered)
  state.selection = ordered
  if (state.widget.value !== json) {
    state.widget.value = json
    state.widget.callback?.(json)
  }
  if (ordered.length === 1) applyPresetValues(node, ordered[0])
  renderPresetCombo(node)
  node.graph?.setDirtyCanvas(true, true)
}

function renderPresetCombo(node) {
  const state = presetsState(node)
  if (!state) return
  state.combo.value = currentComboValue(state.selection)
  updateDeleteEnabled(node)
  node.setDirtyCanvas(true, true)
}

/** Delete's disabled guard (req. 3): enabled only when exactly one preset is
 * selected -- that is this file's definition of "ACTIVE preset", derived
 * from `state.selection` rather than tracked as separate mutable state, so
 * the two can never drift apart. */
function updateDeleteEnabled(node) {
  const state = presetsState(node)
  if (!state || !state.deleteBtn) return
  // v0.101.0: the scale mode greys the whole preset cluster too -- composed
  // here, in the ONE place Delete's enabled state is derived, so neither
  // gate can ever re-enable the button behind the other's back.
  state.deleteBtn.disabled = state.selection.length !== 1 || isScaleModeActive(node)
}

/**
 * The shared reconciliation function -- checkpoint_switcher.js's
 * `reloadFromWidget` pattern (file brief's own pointer): re-derives
 * `state.selection` from the hidden widget's CURRENT value rather than
 * trusting either caller's private snapshot, so whichever of {the initial
 * fetch, `onConfigure`} finishes LAST produces the final, correct render
 * (`wireConfigureReload`'s header, `web/eps_image/checkpoint_switcher.js`).
 * Also enforces the "Presets off -> selection empty" invariant on every
 * reconcile, not just on the property's own toggle handler -- a saved file
 * with `Presets:false` and a stale non-empty `presets` array (should not
 * normally happen; `applyPresetsPropertyVisibility` clears on toggle-off)
 * self-corrects here too, and the correction is written BACK to the widget
 * so a Run never silently sees a selection the UI disagrees with.
 */
function reconcilePresetsUi(node) {
  const state = presetsState(node)
  if (!state) return
  const raw = selectionFromWidgetValue(state.widget.value)
  const enabled = node.properties?.[PROP_PRESETS_ENABLED] !== false
  if (!enabled && raw.length > 0) {
    state.selection = []
    const json = '[]'
    if (state.widget.value !== json) {
      state.widget.value = json
      state.widget.callback?.(json)
    }
  } else {
    state.selection = normalizeSelectionOrder(raw, state.presetNames)
  }
  renderPresetCombo(node)
}

/**
 * Universal State Controller Apply fix (2026-08-29, owner report:
 * "applying any of the sets won't change anything"). `EPS_STATE_WIDGETS`
 * declares `width`/`height`/`resize_method`/`interpolation`/`multiple_of`
 * (the five `PRESET_FIELD_NAMES`) AND `presets` itself as capturable/
 * applicable widgets. A programmatic Apply write to the five plain fields
 * already self-heals the presets combo for free: `_writeApplyPlan()` calls
 * the widget's REAL `.callback`, which `wireManualEditClearsSelection()`
 * wraps to call `commitSelection()` -> `renderPresetCombo()` whenever a
 * preset was active (`clearsPresetOnManualEdit()`) -- an Apply counts as a
 * manual edit by that rule, same as a grid drag or "copy from image." What
 * is NOT already covered: an Apply writing the `presets` widget ITSELF
 * directly (a state that captured a specific preset selection) has no
 * comparable callback wired to repaint the combo, so `reconcilePresetsUi`
 * -- the SAME cache-only, no-network reconciliation `onConfigure` already
 * runs for the restore race -- is called here too, for every entry naming
 * this node regardless of which widget(s) it wrote (cheap and idempotent
 * either way, so no need to inspect the entry's `widgets` list).
 */
let resolutionExternalWriteSubscribed = false

function installExternalWriteSubscription() {
  if (resolutionExternalWriteSubscribed) return
  resolutionExternalWriteSubscribed = true
  subscribeWidgetsChangedExternally((entries) => {
    for (const entry of entries || []) {
      if (entry?.node?._epsPresets) reconcilePresetsUi(entry.node)
      // v0.101.0: an Apply that wrote `scale_multiplier` already fired the
      // wrapped callback; this covers an Apply that wrote NOTHING of ours
      // but still rebuilt panels, and is idempotent either way.
      if (entry?.node?._epsScale) applyScaleMultiplierState(entry.node)
    }
  })
}

// ------------------------------------------------------------- M3: fetch (GET)

function applyPresetsPayload(node, data) {
  const state = presetsState(node)
  if (!state) return
  const presetsObj =
    data && typeof data.presets === 'object' && data.presets !== null ? data.presets : {}
  state.presetsById = presetsObj
  // Object.keys() preserves JSON insertion order for non-numeric-looking
  // string keys (every preset name here) -- confirmed against the backend's
  // own test (`test_get_presets_reflects_saved_presets_in_order`): this IS
  // "the fetched list's order" checkpoint_switcher.js's convention means.
  state.presetNames = Object.keys(presetsObj)
  if (typeof data?.mtime === 'number') state.mtime = data.mtime
  state.loaded = true
}

async function loadPresets(node) {
  const state = presetsState(node)
  if (!state) return
  const token = ++state.loadToken
  try {
    const response = await api.fetchApi(PRESETS_ROUTE)
    if (token !== state.loadToken) return // superseded by a newer fetch
    let data = null
    try {
      data = await response.json()
    } catch {
      throw new Error(`Unexpected response (HTTP ${response.status})`)
    }
    if (!response.ok) {
      throw new Error((data && typeof data.error === 'string' && data.error) || `HTTP ${response.status}`)
    }
    if (token !== state.loadToken) return
    applyPresetsPayload(node, data)
    reconcilePresetsUi(node) // race-safe reconcile -- see file header
  } catch (error) {
    if (token !== state.loadToken) return
    warn('preset fetch failed', error)
    toast(node, 'error', `Could not load presets: ${(error && error.message) || error}`)
  }
}

// --------------------------------------------------------- M3: Save (POST)

/**
 * Asks the user for one line of text -- the ONE prompt this file uses (the
 * preset-name box and, since 2026-10-05, the custom-ratio box both go through
 * it, so a fix to how a box opens or falls back reaches both).
 *
 * Tiers, each tried only when the one before is missing or throws, so a
 * click can NEVER be a silent no-op:
 *
 * 0. `app.extensionManager.dialog.prompt` -- ONLY when `preferExtensionDialog`
 *    (the custom-ratio box). The frontend's own modal prompt, the one ComfyUI
 *    documents for extensions; a promise of the typed text, or `null` on
 *    Cancel. A native widget callback under Nodes 2.0 hands us no pointer
 *    event, so there is nothing to position a floating box with anyway. The
 *    preset-name box does NOT opt in: Save has the real click event and its
 *    small box opening at the pointer is the established behaviour.
 * 1. `LGraphCanvas.prompt(title, value, callback, event)` -- positioned at
 *    *event*, or centred on the canvas when *event* is absent (verified in
 *    `LGraphCanvas.ts`: `if (event) ... else centre`). The EVENT is passed
 *    through from the button's own click (owner report 2026-08-09: "clicking
 *    save ... doesn't seem to do anything": this file used to hand it a null
 *    event, and with neither it threw).
 * 2. `window.prompt` -- `null` on Cancel, `""` on an intentional OK-with-empty.
 * 3. A self-owned DOM dialog (`promptTextFallback`).
 *
 * `onCommit` receives the raw typed text (callers trim/validate); it is NOT
 * called on Cancel (`null`/`undefined`). Every tier's own errors are caught
 * and logged, never thrown into the click.
 *
 * @param {object} node
 * @param {{title: string, message?: string, prefill?: string,
 *   onCommit: (text: string) => void, event?: Event | null,
 *   preferExtensionDialog?: boolean, confirmLabel?: string}} options
 */
function promptText(node, options) {
  const {
    title,
    message,
    prefill = '',
    onCommit,
    event = null,
    preferExtensionDialog = false,
    confirmLabel = 'OK'
  } = options
  const label = message || title
  const commit = (value) => {
    if (value === null || value === undefined) return
    onCommit(String(value))
  }

  const fromCanvasPrompt = () => {
    const canvas = app?.canvas ?? null
    try {
      if (canvas && typeof canvas.prompt === 'function') {
        canvas.prompt(label, prefill, commit, event ?? null)
        return
      }
    } catch (error) {
      warn('canvas.prompt failed; falling back', error)
    }
    try {
      commit(window.prompt(label, prefill))
      return
    } catch (error) {
      warn('window.prompt unavailable; using the built-in dialog', error)
    }
    // Last resort, owned entirely by this file so the click can NEVER be a
    // silent no-op: a minimal DOM dialog over the canvas.
    promptTextFallback(node, { title: label, prefill, confirmLabel }, commit)
  }

  if (preferExtensionDialog) {
    const dialog = app?.extensionManager?.dialog
    if (typeof dialog?.prompt === 'function') {
      try {
        Promise.resolve(dialog.prompt({ title, message: label, defaultValue: prefill }))
          .then(commit, (error) => {
            warn('extensionManager.dialog.prompt rejected; falling back', error)
            fromCanvasPrompt()
          })
          // `commit` runs the caller's handler in a promise callback, where a
          // throw would surface as an unhandled rejection instead of a log line.
          .catch((error) => warn('the text box handler threw', error))
        return
      } catch (error) {
        warn('extensionManager.dialog.prompt failed; falling back', error)
      }
    }
  }
  fromCanvasPrompt()
}

/** The preset-name box: a thin wrapper over `promptText` that trims and
 * ignores an empty/whitespace name (the backend would 400 it anyway, but
 * there is nothing useful to POST for an empty name). */
function promptPresetName(node, prefill, onCommit, event) {
  promptText(node, {
    title: 'Preset name',
    prefill: prefill || '',
    event,
    confirmLabel: 'Save',
    onCommit: (value) => {
      const trimmed = value.trim()
      if (trimmed) onCommit(trimmed)
    }
  })
}

/** Self-owned text dialog -- no litegraph, no window.prompt. Kept
 * deliberately plain (one input, OK/Cancel, Enter/Escape) since it only
 * ever runs when both platform prompts have failed. The input stops
 * `keydown` from propagating so canvas hotkeys never eat the typing. */
function promptTextFallback(node, { title, prefill, confirmLabel }, commit) {
  try {
    const overlay = document.createElement('div')
    overlay.className = 'eps-res-prompt-overlay'
    const box = document.createElement('div')
    box.className = 'eps-res-prompt'
    const label = document.createElement('div')
    label.className = 'eps-res-prompt-label'
    label.textContent = title
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'eps-res-prompt-input'
    input.value = prefill || ''
    const row = document.createElement('div')
    row.className = 'eps-res-prompt-row'
    const cancel = document.createElement('button')
    cancel.textContent = 'Cancel'
    const ok = document.createElement('button')
    ok.textContent = confirmLabel
    row.append(cancel, ok)
    box.append(label, input, row)
    overlay.appendChild(box)

    const close = () => {
      overlay.remove()
    }
    cancel.addEventListener('click', close)
    ok.addEventListener('click', () => {
      const value = input.value
      close()
      commit(value)
    })
    input.addEventListener('keydown', (keyEvent) => {
      keyEvent.stopPropagation() // canvas hotkeys must not eat the typing
      if (keyEvent.key === 'Enter') ok.click()
      else if (keyEvent.key === 'Escape') close()
    })
    document.body.appendChild(overlay)
    input.focus()
    input.select()
  } catch (error) {
    warn('built-in text dialog failed', error)
    toast(node, 'error', 'Could not open the text box.')
  }
}

/** Save's entry point: prefilled with the ACTIVE preset's name (exactly one
 * selected) -- that's "update"; blank otherwise -- "create new" (req. 3). */
function openSaveDialog(node, event) {
  const state = presetsState(node)
  if (!state) return
  const prefill = state.selection.length === 1 ? state.selection[0] : ''
  promptPresetName(node, prefill, (name) => performSave(node, name), event)
}

// --------------------------------------------- M3: Save/Delete in-flight guard

/** 2026-08-26 while-running round (finding 3): an impatient second click on
 * Save or Delete mid-request reused the stale `state.mtime` the FIRST
 * request was still in the middle of updating, manufacturing a bogus 409
 * ("changed elsewhere") on a racing second Save, or a 404 on a racing
 * Delete -- nothing had actually changed on the backend, the first request
 * just hadn't landed yet. ONE shared flag (`state.presetActionPending`),
 * not one per button: Save and Delete both mutate the same on-disk preset
 * store, so only one may ever be outstanding regardless of which button
 * started it. Pure predicate, mirroring `clearsPresetOnManualEdit`'s
 * probeable style above, so this file's probe can pin it directly.
 *
 * Deliberately NOT `frame_saver.js`'s `probeToken`/this file's own
 * `loadToken` idiom: those supersede a stale in-flight request with a
 * newer one (the newest result always wins). A save/delete has no such
 * "latest wins" story -- there is nothing to supersede -- so a second
 * click while one is pending is simply refused, per this round's own
 * "ignored, not queued" instruction.
 * @param {{presetActionPending?: boolean}} state
 * @returns {boolean}
 */
export function presetActionShouldStart(state) {
  return !!(state && !state.presetActionPending)
}

/** Marks a Save/Delete request in flight: disables BOTH buttons (only one
 * of Save/Delete may ever run at a time -- see `presetActionShouldStart`)
 * and relabels *activeBtn* (the one actually clicked) with *pendingLabel*
 * ("Saving…"/"Deleting…", matching `lora_library/notebook.js`'s identical
 * in-progress wording). Returns *activeBtn*'s ORIGINAL label so
 * `endPresetAction` can restore it exactly, rather than hard-coding
 * "Save"/"Delete" back in.
 *
 * *activeBtn* is a real HTML `<button>` since 2026-10-05 (the two used to be
 * litegraph button widgets, whose label was `.name`); the label is its
 * `textContent`. */
function beginPresetAction(node, state, activeBtn, pendingLabel) {
  state.presetActionPending = true
  for (const btn of [state.saveBtn, state.deleteBtn]) {
    if (btn) btn.disabled = true
  }
  const originalLabel = activeBtn ? activeBtn.textContent : null
  if (activeBtn) activeBtn.textContent = pendingLabel
  node.setDirtyCanvas(true, true)
  return originalLabel
}

/** Restores button state once a Save/Delete request settles -- success,
 * error, or the 409 branch's early return alike, since callers always
 * reach this through `finally`, never conditionally. Delete's disabled
 * state is RE-DERIVED through `updateDeleteEnabled` (its own
 * selection-based gate), never just flipped back to enabled: a Delete
 * click that happened to run while the selection changed underneath it
 * must not leave Delete wrongly clickable afterward. */
function endPresetAction(node, state, activeBtn, originalLabel) {
  state.presetActionPending = false
  if (activeBtn && originalLabel != null) activeBtn.textContent = originalLabel
  // Save has no selection-based gate of its own -- only the v0.101.0 scale
  // mode's (the request may have settled after the multiplier was set).
  if (state.saveBtn) state.saveBtn.disabled = isScaleModeActive(node)
  updateDeleteEnabled(node)
  node.setDirtyCanvas(true, true)
}

async function performSave(node, name) {
  const state = presetsState(node)
  if (!state || !presetActionShouldStart(state)) return // finding 3: a click mid-request is ignored, not queued
  const values = {}
  for (const field of PRESET_FIELD_NAMES) {
    const widget = widgetByName(node, field)
    if (widget) values[field] = widget.value
  }
  const body = { name, values }
  // Omitting base_mtime entirely skips the backend's conflict check
  // (routes_resolution_presets.py/test_routes_resolution_presets.py's own
  // "omitted base_mtime skips conflict check" case) -- correct here too:
  // with no fetch/save/delete having resolved yet, there is no baseline to
  // conflict against.
  if (typeof state.mtime === 'number') body.base_mtime = state.mtime
  const originalLabel = beginPresetAction(node, state, state.saveBtn, 'Saving…')
  try {
    const response = await api.fetchApi(PRESETS_SAVE_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      // handled by the status checks below
    }
    if (response.status === 409) {
      // Divergence from the Notebook's fuller Reload/Overwrite UI
      // (`web/lora_library/notebook.js` §3.5/§7.2): a 5-field record has no
      // meaningful partial-merge story, so last-writer-wins-after-a-refresh
      // is the whole story here -- toast + re-fetch, no Reload/Overwrite
      // dialog, per the task brief's own explicit call.
      toast(node, 'warn', `"${name}" changed elsewhere -- refreshing presets.`)
      await loadPresets(node)
      return
    }
    if (!response.ok) {
      throw new Error((data && typeof data.error === 'string' && data.error) || `HTTP ${response.status}`)
    }
    applyPresetsPayload(node, data)
    commitSelection(node, [name]) // saved preset becomes active + selected (req. 3)
    toast(node, 'success', `Saved preset "${name}".`)
  } catch (error) {
    warn('preset save failed', error)
    toast(node, 'error', `Could not save preset: ${(error && error.message) || error}`)
  } finally {
    endPresetAction(node, state, state.saveBtn, originalLabel)
  }
}

// ------------------------------------------------------- M3: Delete (POST)

async function performDelete(node) {
  const state = presetsState(node)
  if (!state || !presetActionShouldStart(state)) return // finding 3: a click mid-request is ignored, not queued
  const active = state.selection.length === 1 ? state.selection[0] : null
  if (!active) return // belt-and-suspenders with the button's `disabled` -- see createPresetButtonRow
  const body = { name: active }
  if (typeof state.mtime === 'number') body.base_mtime = state.mtime
  const originalLabel = beginPresetAction(node, state, state.deleteBtn, 'Deleting…')
  try {
    const response = await api.fetchApi(PRESETS_DELETE_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    let data = null
    try {
      data = await response.json()
    } catch {
      // handled by the status checks below
    }
    if (response.status === 409) {
      toast(node, 'warn', `"${active}" changed elsewhere -- refreshing presets.`)
      await loadPresets(node)
      return
    }
    if (!response.ok) {
      // Covers the store's 404 (already gone) the same as any other
      // failure -- a clear error toast; no confirm dialog either direction,
      // matching the pack's low-friction style (task brief: "deletion is
      // recoverable by re-saving").
      throw new Error((data && typeof data.error === 'string' && data.error) || `HTTP ${response.status}`)
    }
    applyPresetsPayload(node, data)
    commitSelection(node, state.selection.filter((entry) => entry !== active))
    toast(node, 'success', `Deleted preset "${active}".`)
  } catch (error) {
    warn('preset delete failed', error)
    toast(node, 'error', `Could not delete preset: ${(error && error.message) || error}`)
  } finally {
    endPresetAction(node, state, state.deleteBtn, originalLabel)
  }
}

// -------------------------------------------------- M3: multi-select menu

/** SHIFT/Ctrl/Cmd + click on the combo: a checkbox-style `LiteGraph.
 * ContextMenu` (canvas-only -- see file header's Vue scope-boundary note).
 * Each row's own `value.callback` toggles membership through the pure
 * `toggleSelection` helper, commits via `commitSelection` (the one write
 * path), repaints just its own row text in place, and returns `true` so
 * the menu stays open across repeated toggles (verified mechanism -- file
 * header's ContextMenu.ts citation). */
function openMultiSelectMenu(node, opts) {
  const state = presetsState(node)
  if (!state) return
  const names = state.presetNames
  if (!names.length) {
    toast(node, 'info', 'No saved presets to select.')
    return
  }
  const event = opts && opts.e
  const canvas = (opts && opts.canvas) || app.canvas
  const scale = Math.max(1, (canvas && canvas.ds && canvas.ds.scale) || 1)

  const rowLabel = (name, checked) => `${checked ? '✓ ' : '  '}${name}`

  const items = names.map((name) => ({
    title: rowLabel(name, state.selection.includes(name)),
    value: name,
    callback: function presetRowClicked() {
      const nextChecked = !state.selection.includes(name)
      commitSelection(node, toggleSelection(state.selection, name, nextChecked))
      this.textContent = rowLabel(name, nextChecked)
      return true // keep the menu open -- see ContextMenu.ts citation above
    }
  }))

  new LiteGraph.ContextMenu(items, {
    title: 'Select presets (click to toggle)',
    event,
    className: 'dark',
    scale
  })
}

// --------------------------------------------------- M3: widget construction

/** BOTH hide flags (§7.5, req. 1) -- canvas reads `widget.hidden`; Vue reads
 * `widget.options.hidden` and ignores the first outright. The backend
 * already ships `options.hidden: true` in INPUT_TYPES (nodes_resolution.py)
 * for the Vue-mode half; this sets it again anyway (idempotent, matches
 * checkpoint_switcher.js's identical belt-and-suspenders) since a frontend
 * cannot assume any particular backend already did its half.
 *
 * `options` is mutated IN PLACE (2026-10-05; it used to be replaced with a
 * spread copy): Nodes 2.0 keeps a reference to the ORIGINAL options object --
 * the widget store's `_state.options` -- so a replacement is invisible to it
 * (audit V-02). Create it only when the widget somehow has none. */
function hidePresetsWidget(widget) {
  widget.hidden = true
  if (!widget.options) widget.options = {}
  widget.options.hidden = true
}

function createPresetCombo(node, state) {
  // Plain pick (both renderers -- see file header: Vue's updateHandler
  // calls `widget.callback?.(newValue)` exactly like canvas's setValue()
  // does). "(none)" clears; the synthetic multi-sentinel is never itself
  // "pickable" (no-op guard); any real name becomes the sole selection.
  const onPick = (value) => {
    if (value === PRESET_MULTI_VALUE) return
    commitSelection(node, value === PRESET_NONE_VALUE ? [] : [String(value)])
  }
  const combo = node.addWidget('combo', PRESET_COMBO_NAME, PRESET_NONE_VALUE, onPick, {
    values: () => presetComboValues(state),
    getOptionLabel: (raw) => labelForToken(state, raw == null ? PRESET_NONE_VALUE : String(raw)),
    serialize: false // excludes from the API prompt (utils/executionUtil.ts) -- see options.serialize note above
  })
  combo.label = PRESET_COMBO_LABEL
  combo.serialize = false // the workflow.json / widgets_values flag -- see file header's widget-order section
  // Hover text. `NodeTooltip.vue` shows a canvas widget's own `.tooltip`
  // ahead of the node def's (`widget.tooltip ?? translatedTooltip`), which
  // is the only route open to a frontend-added widget -- the backend has no
  // input by this name to hang a tooltip on.
  combo.tooltip =
    'Pick a saved size preset to fill in the fields below. ' +
    'Shift/Ctrl/Cmd-click instead to tick SEVERAL presets: one Run then ' +
    'resizes once per ticked preset, in the order you ticked them.'

  // SHIFT/Ctrl/Cmd -> the multi-select ContextMenu; plain click falls
  // through to the REAL stock ComboWidget.onClick, captured BEFORE
  // shadowing. `LGraphNode.addWidget()`/`toConcreteWidget` hands back the
  // actual ComboWidget INSTANCE (verified precedent:
  // `lora_library/controller.js`'s 2026-07-19c section, `_hookSetWidgetMenu`
  // -- since superseded there for unrelated reasons, but the shadowing
  // technique itself was independently verified stable), so shadowing
  // `.onClick` as an own property is a stable override, canvas-only by
  // construction (Vue never reads `.onClick` at all -- file header).
  // Not chainHook: replaces the combo's `onClick` and calls the stock one only
  // for a plain click (a bound call, no `this` passthrough).
  const stockOnClick = typeof combo.onClick === 'function' ? combo.onClick.bind(combo) : null
  combo.onClick = function presetComboOnClick(opts) {
    const event = opts && opts.e
    const multi = !!(event && (event.shiftKey || event.ctrlKey || event.metaKey))
    if (multi) {
      openMultiSelectMenu(node, opts)
      return
    }
    if (stockOnClick) stockOnClick(opts)
  }
  return combo
}

/**
 * `Save | Delete`, side by side in ONE row (owner ask 2026-10-05: "Save and
 * Delete should be next to each other not stacked"). Two litegraph `button`
 * widgets are always two stacked full-width rows, so this is a DOM widget of
 * two real HTML buttons from the shared `addButtonRow` -- which also owns the
 * invariants these two used to carry by hand (both serialize flags, so no
 * phantom `"Save"`/`"Delete"` input reaches a queued prompt -- rig-caught
 * 2026-08-14; the fixed height under both renderers; the hide flags).
 *
 * Wiring that stays exactly as it was:
 * - Save opens the name box with the REAL click event (`canvas.prompt`
 *   positions itself off `event.clientX/Y`); the HTML button hands us the
 *   `MouseEvent` where a native widget callback under Nodes 2.0 hands us
 *   none.
 * - Delete starts disabled and `updateDeleteEnabled` keeps it in step with
 *   the selection (it writes the `<button>`'s own `disabled`, which is what
 *   the click handler checks too -- the belt-and-suspenders no-op guard).
 * - The tooltips are the same text, as native `title`s (DOM widgets are
 *   skipped by ComfyUI's own tooltip layer).
 *
 * Fills `state.row`/`state.saveBtn`/`state.deleteBtn`; returns the row, or
 * `null` when this frontend can't host DOM widgets (the presets combo still
 * works then; only the buttons are missing -- the pack's fail-soft stance).
 */
function createPresetButtonRow(node, state) {
  const row = addButtonRow(node, PRESET_ROW_WIDGET_NAME, [
    {
      key: 'save',
      label: 'Save',
      title:
        'Save the fields below as a named size preset, stored in your library ' +
        'folder so every machine sharing it sees the same presets. Saving over ' +
        'an existing name replaces it.',
      onClick: (event) => openSaveDialog(node, event)
    },
    {
      key: 'delete',
      label: 'Delete',
      title:
        'Delete the currently picked preset from your library folder. ' +
        'Available only when exactly one preset is picked.',
      disabled: true, // no active preset yet -- updateDeleteEnabled() maintains this from here on
      onClick: () => {
        // Belt-and-suspenders no-op guard (req. 3) alongside `disabled`: the
        // row's own click handler already refuses a disabled button, but a
        // future/forked build's click plumbing is not this file's to trust
        // blindly.
        if (!state.deleteBtn || state.deleteBtn.disabled) return
        performDelete(node)
      }
    }
  ])
  if (!row) return null
  state.row = row
  state.saveBtn = row.buttons.save
  state.deleteBtn = row.buttons.delete
  return row
}

/** Moves *widget* to immediately before the M2 pad widget (req. 3's "find
 * the pad widget's position... and splice before it"), or to the tail if
 * the pad hasn't attached (fail-soft -- still provably safe per the
 * widget-order section above, just not adjacent to a pad that doesn't
 * exist). Called once per new widget, in [combo, Save|Delete row] order, so
 * each relocation's "insert right before the pad" naturally stacks them in
 * that same order immediately above it. */
function relocateBeforePad(node, widget) {
  const widgets = node.widgets
  if (!widgets || !widget) return
  const currentIndex = widgets.indexOf(widget)
  if (currentIndex !== -1) widgets.splice(currentIndex, 1)
  const padIndex = presetRowIndexFor(widgets, GRID_WIDGET_NAME)
  const insertAt = padIndex === -1 ? widgets.length : padIndex
  widgets.splice(insertAt, 0, widget)
}

// ----------------------------------------------- M3: "Presets" property toggle

/** The "Presets" node property (req. 4, default true -- addProperty seeds
 * this silently, see file header's "Defaults flipped to OFF" for why a
 * caller must still apply it explicitly once). When false: the combo and the
 * Save | Delete row are hidden (every hide flag each -- `widget.hidden` AND
 * `widget.options.hidden`, the latter written IN PLACE; the row's own
 * `setHidden` also covers its element, see `button_row.js`) and the
 * selection is forced empty so the backend runs classic mode
 * (`commitSelection(node, [])`), matching req. 7's "byte-identical when
 * unused" bar -- with an empty selection, `applyPresetValues` never fires
 * and every M1/M2 code path is untouched by this file's own construction
 * (no shared mutable state outside `node._epsPresets`). */
function applyPresetsPropertyVisibility(node) {
  const state = presetsState(node)
  if (!state) return
  const enabled = node.properties?.[PROP_PRESETS_ENABLED] !== false
  if (state.combo) {
    state.combo.hidden = !enabled
    if (!state.combo.options) state.combo.options = {}
    state.combo.options.hidden = !enabled // in place: Nodes 2.0 holds the original object
  }
  state.row?.setHidden(!enabled)
  if (!enabled && state.selection.length > 0) commitSelection(node, [])
  resyncSize(node)
  node.graph?.setDirtyCanvas(true, true)
}

// --------------------------------------------------------- M3: attach entry

/**
 * Per-node-instance presets UI setup. Guarded against a double call (the
 * `node._epsPresets` check, mirroring `attachSizeGrid`'s `node._epsGrid`
 * guard) and wrapped in try/catch so a setup failure never blocks M1/M2 --
 * called from `attach()` AFTER `attachSizeGrid(node)` so the pad widget
 * already exists for `relocateBeforePad`'s splice target (still fail-soft
 * if it doesn't -- see that function's own doc).
 */
function attachPresetsUi(node) {
  if (node._epsPresets) return
  try {
    const widget = widgetByName(node, PRESETS_WIDGET_NAME)
    if (!widget) {
      warn('EPSResolution node is missing its `presets` widget; preset UI not attached')
      return
    }
    hidePresetsWidget(widget)

    const state = {
      widget,
      combo: null,
      row: null, // the Save | Delete row (button_row.js handle)
      saveBtn: null, // the row's two real <button> elements
      deleteBtn: null,
      presetsById: {},
      presetNames: [],
      mtime: null,
      selection: selectionFromWidgetValue(widget.value),
      loaded: false,
      loadToken: 0,
      applying: false, // v0.67.1: true only while applyPresetValues writes the fields
      presetActionPending: false // 2026-08-26: true only while a Save/Delete request is in flight
    }
    node._epsPresets = state
    wireManualEditClearsSelection(node, state)

    state.combo = createPresetCombo(node, state)
    createPresetButtonRow(node, state) // fills state.row / saveBtn / deleteBtn
    relocateBeforePad(node, state.combo)
    if (state.row) relocateBeforePad(node, state.row.widget)

    node.addProperty(PROP_PRESETS_ENABLED, true, 'boolean')
    applyPresetsPropertyVisibility(node) // seeding alone fires no callback -- apply once explicitly (file header)
    renderPresetCombo(node)
    resyncSize(node)

    // THE fix for the restore race (checkpoint_switcher.js's
    // wireConfigureReload, cited in the task brief): onConfigure fires
    // AFTER widgets_values are restored, for both a whole-workflow load
    // and a paste, so this is what makes a reloaded selection actually
    // show up in the combo (widgets_values restore itself is a bare
    // assignment with no callback -- file header, "Widget-value writes").
    // Wrapped defensively (own try/catch), distinct from attachSizeGrid's
    // own onConfigure wrap already installed earlier in attach() -- chains
    // on top of it rather than replacing it.
    chainHook(
      node,
      'onConfigure',
      function (info) {
        reconcilePresetsUi(this)
      },
      { warn, label: 'preset post-configure resync', onOriginalThrow: 'still-run' }
    )

    // Universal State Controller Apply fix (see installExternalWriteSubscription's
    // own doc comment): the one shared subscription routes by
    // `node._epsPresets`, which `attachPresetsUi` just stamped above.
    installExternalWriteSubscription()

    loadPresets(node).catch((error) => warn('initial preset load failed', error))
  } catch (error) {
    warn('preset UI setup failed', error)
  }
}

// --------------------------------------------------------------- M4: ratio lock
//
// Owner ask 2026-08-28: "it should be possible to select a ratio and lock
// to it." A VISIBLE `ratio` combo (backend `nodes_resolution.py`
// INPUT_TYPES, appended LAST -- §8 tail law, see that module's own
// comment) plus the ONE uniform rule: whenever width or height changes for
// ANY reason, if a ratio is locked the OTHER dimension is derived to
// satisfy it. `conformToRatio` below is the pure math (mirrored, not
// shared, by nodes_resolution.py's `conform_to_ratio` -- same documented
// rule, separate implementation, tests on both). This section is only the
// LIVE-graph glue around it: reading the current ratio/multiple_of
// widgets, and hooking every place width/height can change so the rule is
// never special-cased per caller.
//
// Orthogonal to presets (owner ask, explicit): locking a ratio must not
// clear a preset, and choosing a preset must not clear the lock. The
// preset feature's own `state.applying` flag (v0.67.1,
// `clearsPresetOnManualEdit`) already exists to mark "this width/height
// write is OURS, not a manual edit" -- `withRatioApplyGuard` below reuses
// that EXACT flag for the ratio's own derived writes, so a ratio pick
// never reads as a manual field edit and never clears an active selection.

/** One number of a ratio: 1-6 integer digits, optionally `.` and 1-6
 * decimals (`21`, `2.39`, `0.5`). `\d` is ASCII-only in a JS RegExp, which is
 * exactly what nodes_resolution.py's `[0-9]` means -- the two agree on what a
 * number is. The six-digit caps stop a typo like `1:99999999999` from
 * becoming a billion-pixel request and keep `String(number)` on both sides
 * free of exponent forms. */
const RATIO_NUMBER = '(\\d{1,6}(?:\\.\\d{1,6})?)'

/** `W:H` -- `:` canonical, but `x` / `X` / `×` / `/` with spaces around it are
 * read too (`16x9`, `16 / 9`, `2.39 : 1`). Anchored. Mirrors nodes_
 * resolution.py's `_RATIO_RE`. */
const RATIO_INPUT_RE = new RegExp(`^${RATIO_NUMBER}\\s*[:xX×/]\\s*${RATIO_NUMBER}$`)

/** "W:H" -> `{w, h}` numbers (decimals allowed), or `null` for "none"/
 * malformed/non-positive. Mirrors nodes_resolution.py's `parse_ratio` exactly
 * -- own implementation, identical documented rule, tested against the same
 * cases on both sides (own-your-helpers). Since 2026-10-05 (owner: "I should
 * be able to type in a ratio not just use presets") the two sides may be
 * decimals (`2.39:1`) and the separator may be `x`, `X`, `×` or `/`.
 * Pure; exported for tests.
 * @param {unknown} value @returns {{w:number,h:number}|null}
 */
export function parseRatio(value) {
  if (typeof value !== 'string') return null
  const match = RATIO_INPUT_RE.exec(value.trim())
  if (!match) return null
  const w = Number(match[1])
  const h = Number(match[2])
  if (!(w > 0) || !(h > 0)) return null
  return { w, h }
}

/** A ratio number as text: no `.0`, no trailing zeros (`16` -> `"16"`,
 * `2.390` -> `"2.39"`, `1.0` -> `"1"`). `toFixed(6)` first so a float's own
 * noise (`0.1 + 0.2`) can never leak into a stored value; six decimals is
 * also the most the input grammar accepts, so nothing real is rounded away.
 * Pure; exported for tests.
 * @param {number} n @returns {string} */
export function formatRatioNumber(n) {
  return String(Number(Number(n).toFixed(6)))
}

/**
 * What the custom-ratio box's text means, as the canonical value the widget
 * stores: `"16:9"`, `"2.39:1"` (`W:H`, no spaces, trailing `.0` trimmed) --
 * or `"none"` for the off state -- or `null` when the text is not a ratio.
 * `21x9`, `21 / 9` and `2.390 : 1.0` become `21:9`, `21:9`, `2.39:1`. Pure;
 * exported for tests.
 * @param {unknown} text @returns {string|null}
 */
export function normalizeRatioInput(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed.toLowerCase() === 'none') return 'none'
  const parsed = parseRatio(trimmed)
  return parsed ? `${formatRatioNumber(parsed.w)}:${formatRatioNumber(parsed.h)}` : null
}

/**
 * The ratio with its sides swapped, for the `rotate` button: `16:9` ->
 * `9:16`, `2.39:1` -> `1:2.39`. Anything that is not a ratio (`none`,
 * unreadable) and a square one (`1:1`) come back unchanged -- there is
 * nothing to flip. Pure; exported for tests.
 * @param {unknown} value @returns {unknown}
 */
export function flipRatioValue(value) {
  const parsed = parseRatio(value)
  if (!parsed || parsed.w === parsed.h) return value
  return `${formatRatioNumber(parsed.h)}:${formatRatioNumber(parsed.w)}`
}

/**
 * The ratio dropdown's option list: the one-click *presets*, then the ratio
 * currently typed in when it is not one of them, then `custom…` -- so a
 * custom value is always "in the list" (Nodes 2.0's select flags a value that
 * is not in its list with a red invalid ring, and a combo that cannot show
 * its own value is a bug), the presets stay one click away, and `custom…` is
 * always last. Only a ratio that actually parses is folded in: a hand-edited
 * `banana` SHOULD look invalid. `custom…` itself is never folded in -- it is
 * a command, not a value. Pure; exported for tests.
 * @param {unknown} presets  the backend's own list
 * @param {unknown} current  the widget's current value
 * @returns {string[]}
 */
export function ratioOptionValues(presets, current) {
  const list = Array.isArray(presets) ? presets.slice() : FALLBACK_RATIO_PRESETS.slice()
  if (
    typeof current === 'string' &&
    current !== RATIO_CUSTOM_OPTION &&
    !list.includes(current) &&
    parseRatio(current)
  ) {
    list.push(current)
  }
  list.push(RATIO_CUSTOM_OPTION)
  return list
}

/** Rounds *value* to the nearest multiple of *multipleOf* -- mirrors
 * nodes_resolution.py's `_round_to_multiple` (off when `multipleOf <= 0`;
 * floored at one multiple so a positive value never collapses to 0). A
 * separate copy from this file's own `snapTo` (the grid drag's plain
 * nearest-multiple, no floor) since the two have different edge-case
 * contracts and `conformToRatio`'s cost must match the backend's bit for
 * bit, not the drag's.
 * @param {number} value @param {number} multipleOf @returns {number}
 */
function roundToMultipleOf(value, multipleOf) {
  if (!(multipleOf > 0) || !(value > 0)) return value
  const rounded = roundHalfUp(value / multipleOf) * multipleOf
  return Math.max(multipleOf, rounded)
}

/** Ties round half UP on both sides since 2026-11-13: nodes_resolution.py's
 * `conform_to_ratio` / `_round_to_multiple` use the pack's `round_half_up` and
 * this file's `roundHalfUp` (below) is the same rule, so the pad shows exactly
 * the number the backend computes (562.5 -> 563; 12.5 multiples of 64 -> 832).
 * Until then the panel rounded half to EVEN to match Python's banker's round(),
 * which read as a plain bug to an artist; the shared tie table in
 * tests/ratio_cases.py pins both readers to each other, ties included. */

/**
 * Applies the ratio lock: keeps *anchor*'s own dimension of *dims* exactly,
 * recalculates the OTHER dimension to satisfy *ratio*, then snaps that
 * RECALCULATED dimension to *multipleOf* (when > 0) -- derive-from-ratio-
 * first, snap-second, matching the owner's own ordering; that snap can
 * cost up to `multipleOf / 2` px of exact ratio, the documented trade for
 * opting into a size constraint. `ratio` unreadable by `parseRatio` (incl.
 * `"none"`) is a no-op passthrough: *dims* comes back unchanged, so a node
 * with the lock off behaves byte-identically to before this feature
 * existed. *anchor*'s own dimension must be a POSITIVE concrete value to
 * derive from; a non-positive anchor also passes *dims* through unchanged.
 * Pure; exported for tests. Mirrored (not shared) in nodes_resolution.py's
 * `conform_to_ratio` -- same rule, separate implementation, tests on both.
 * @param {{width:number, height:number}} dims
 * @param {string} ratio
 * @param {'width'|'height'} anchor
 * @param {number} multipleOf
 * @returns {{width:number, height:number}}
 */
export function conformToRatio(dims, ratio, anchor, multipleOf) {
  const width = Number(dims?.width) || 0
  const height = Number(dims?.height) || 0
  const parsed = parseRatio(ratio)
  if (!parsed) return { width, height }
  if (anchor === 'height') {
    if (!(height > 0)) return { width, height }
    const derived = Math.max(1, roundHalfUp((height * parsed.w) / parsed.h))
    return { width: roundToMultipleOf(derived, multipleOf), height }
  }
  if (!(width > 0)) return { width, height }
  const derived = Math.max(1, roundHalfUp((width * parsed.h) / parsed.w))
  return { width, height: roundToMultipleOf(derived, multipleOf) }
}

/**
 * The size both boxes should show after the user edits *edited* (`'width'`
 * or `'height'`) under a locked *ratio*. A width edit keeps the width and
 * derives the height. A height edit derives the width from it -- and then
 * the height again from THAT width, because the backend is stateless and
 * always works from the width when both are set: with rounding in play
 * (`multiple_of`, or a ratio that does not divide evenly) the typed height
 * may not be reachable, and the box must show the height that will run
 * (3:4, multiple_of 64, height 1152 -> 896 wide -> runs as 896 x 1216).
 * Pure; exported for tests.
 */
export function sizeAfterLockedEdit(dims, ratio, edited, multipleOf) {
  if (edited !== 'height') return conformToRatio(dims, ratio, 'width', multipleOf)
  const fromHeight = conformToRatio(dims, ratio, 'height', multipleOf)
  return conformToRatio(fromHeight, ratio, 'width', multipleOf)
}

/** The `ratio` widget's current value, or `'none'` when the widget is
 * missing (pre-this-feature workflow mid-restore, or a build that never
 * attached it -- fail-soft, same posture as every other widget read in
 * this file). */
function currentRatioValue(node) {
  const value = widgetByName(node, RATIO_WIDGET_NAME)?.value
  return typeof value === 'string' ? value : 'none'
}

/** Live-graph glue: reads the node's CURRENT `ratio`/`multiple_of` widgets
 * and applies `conformToRatio`. The one function every write path below
 * (a typed edit, the grid drag, `copy from image`, a preset apply, and the
 * ratio widget's own pick) funnels through, so they can never compute the
 * lock differently. */
function conformNodeSizeToRatio(node, width, height, anchor) {
  const multipleOf = Number(widgetByName(node, 'multiple_of')?.value) || 0
  return conformToRatio({ width, height }, currentRatioValue(node), anchor, multipleOf)
}

/**
 * Runs *fn* with the presets feature's OWN `state.applying` flag held true
 * -- the exact re-entrancy guard `clearsPresetOnManualEdit` already
 * consults (v0.67.1) to tell "a courtesy preset-value write" apart from "a
 * genuine manual edit". The ratio lock's own derived writes (picking a
 * ratio, or reconciling on reload) are neither a manual edit NOR a preset
 * write, but they must be invisible to that same guard for the identical
 * reason: "locking a ratio must not clear a preset" (owner ask, explicit
 * orthogonality). A no-op passthrough (still calls *fn*) when the presets
 * feature never attached, so this is safe to call unconditionally.
 * try/finally so a throwing *fn* can never leave the flag stuck on.
 */
function withRatioApplyGuard(node, fn) {
  const state = presetsState(node)
  if (!state) {
    fn()
    return
  }
  state.applying = true
  try {
    fn()
  } finally {
    state.applying = false
  }
}

/**
 * Runs *fn* -- a write of a value the lock has ALREADY derived -- with
 * `node._epsRatioDeriving` held, so the width/height callback wraps below do
 * not "helpfully" derive the OTHER axis back from it.
 *
 * Why this exists (2026-10-05, found while making typed ratios usable): the
 * lock's wraps re-derive the other axis whenever either field's callback
 * fires, and a derived write is itself a write that fires a callback. So one
 * typed edit used to bounce: derive height from width, then (height's own
 * callback) derive width from that height, then height again... which only
 * settles where both directions agree. With a ratio that divides evenly
 * (every preset at a round width) the first derivation is already exact and
 * nothing moves; with an inexact one it walks away from what was typed --
 * v1.5.0, 16:9, type width 1000: height 563, then width becomes 1001; typed
 * ratio 2.39:1 at 1024 wide: width becomes 1023. A typed ratio makes the
 * inexact case the common one, and the lock's own contract ("the dimension
 * the user just edited is kept exactly") says it must not happen.
 *
 * The flag marks writes that are CONSEQUENCES, not edits: the other axis a
 * wrap just derived, the height a ratio pick derived, the pre-conformed pair
 * `writeSize` and a preset apply write. A real edit (typing, the arrows) never
 * runs under it, so it still anchors on the field touched. Re-entrant (it
 * restores the previous value), and a throwing *fn* can never leave it set.
 */
function withRatioDerivedWrite(node, fn) {
  const previous = node._epsRatioDeriving
  node._epsRatioDeriving = true
  try {
    fn()
  } finally {
    node._epsRatioDeriving = previous
  }
}

// ------------------------------------------------ M6: typed ratio + custom… box
//
// Owner ask 2026-10-05: "For EPS resolution I should be able to type in a
// ratio not just use presets." The `ratio` widget stays a COMBO -- the presets
// stay one click away -- and gains a last entry, `custom…`. Picking it opens a
// box to type a ratio in (`21:9`, `2.39:1`, `1.85:1`); the result becomes the
// widget's value like any other pick, so the whole lock below (typed edits,
// the pad, presets, copy from image, the backend) needs no special case for a
// typed value -- it is just another `W:H` string.
//
// WHY it is built this way (each piece is load-bearing):
//
// - `custom…` is a COMMAND, never a value. Both renderers write the picked
//   value onto the widget BEFORE calling its callback (`BaseWidget.setValue`
//   on canvas, `createWidgetUpdateHandler` under Nodes 2.0), so the callback's
//   first act is to put the widget straight back to what it held
//   (`node._epsRatioCommitted`, the last real ratio). Nothing ever saves,
//   queues or captures `custom…`.
// - The option list is a FUNCTION (`ratioOptionValues`): presets, then the
//   current value when it is a custom ratio, then `custom…`. Nodes 2.0's
//   select validates its value against the list it shows (a missing value
//   draws a red "invalid" ring) and re-reads a function-valued list whenever
//   the value it reads inside changes -- the same trick `presetComboValues`
//   already relies on -- so a typed ratio is never flagged. Classic shows the
//   value as plain text either way. `options.values` is assigned IN PLACE:
//   Nodes 2.0 keeps a reference to the ORIGINAL options object.
// - The box is `app.extensionManager.dialog.prompt` when the frontend has it,
//   else `canvas.prompt` (positioned at the click when the renderer gave us an
//   event, centred otherwise), else the fallbacks `promptText` documents.
// - A bad entry is refused with a toast and the previous ratio stays; Cancel
//   keeps it too. (An INVALID value is also refused by the backend at queue
//   time -- `EPSResolution.VALIDATE_INPUTS` -- which is the real check, since
//   core's own "value not in list" check cannot be kept for a typed value.)

/** The last REAL ratio the widget held -- what the widget is put back to when
 * `custom…` is picked and what a refused entry leaves in place. Seeded from
 * the widget at attach and re-synced after a restore (configure() assigns
 * widget values with no callback, so nothing else would notice). Never
 * `custom…`. */
function committedRatio(node) {
  return typeof node._epsRatioCommitted === 'string' && node._epsRatioCommitted
    ? node._epsRatioCommitted
    : 'none'
}

/** *value* as a value the ratio widget may HOLD: a string other than the
 * `custom…` command, else `'none'`. */
function settledRatioValue(value) {
  return typeof value === 'string' && value && value !== RATIO_CUSTOM_OPTION ? value : 'none'
}

/** Replaces the `ratio` combo's static option list with the function-valued
 * one (see the section comment) and seeds `node._epsRatioCommitted`. The
 * presets come from the backend's own list as it arrived on the widget, so a
 * preset added to `RATIO_OPTIONS` needs no change here. */
function installRatioChoices(node, ratioWidget) {
  if (!ratioWidget.options) ratioWidget.options = {}
  const options = ratioWidget.options
  const given = Array.isArray(options.values) ? options.values : FALLBACK_RATIO_PRESETS
  const presets = given.filter((entry) => entry !== RATIO_CUSTOM_OPTION)
  // IN PLACE (see the section comment). Reads `ratioWidget.value` at CALL
  // time, never a cached copy: that read is what makes Nodes 2.0 re-run this
  // when the value changes.
  options.values = () => ratioOptionValues(presets, ratioWidget.value)
  node._epsRatioCommitted = settledRatioValue(ratioWidget.value)
}

/**
 * After ANY write to the ratio widget's value (a pick, an Apply from a
 * Universal State, a typed entry): refuse what is not a ratio, store what is
 * in canonical form, and remember it as the committed ratio.
 *
 * - Not a ratio at all (a hand-written Apply, a buggy caller): put back the
 *   committed ratio and say so -- the widget must never hold a value the lock
 *   cannot read, or the panel would show one thing while the backend runs
 *   another ("a wrong number is worse than no number"). Silent for a
 *   non-string (a cleared value is not worth a toast).
 * - A valid ratio in another spelling (`16x9`): rewritten to `16:9`, so every
 *   saved workflow and every state holds ONE form.
 */
function settleRatioValue(node, ratioWidget) {
  const raw = ratioWidget.value
  const canonical = normalizeRatioInput(raw)
  if (canonical === null) {
    const previous = committedRatio(node)
    ratioWidget.value = previous
    if (typeof raw === 'string' && raw.trim() !== '') {
      toast(node, 'warn', `"${raw.trim()}" isn't a ratio -- the ratio stays ${previous}.`)
    }
    return
  }
  if (canonical !== raw) ratioWidget.value = canonical
  node._epsRatioCommitted = canonical
}

/** Re-syncs after configure() (a workflow load, undo/redo, a paste), which
 * restores widget values with a bare assignment and no callback. A saved
 * value that is `custom…` (impossible from this build) or not text becomes
 * `none`; a ratio in another spelling is rewritten canonical; a value that is
 * not a ratio at all is KEPT (never destroy what a file says) but the lock is
 * inert for it, so say so once -- the backend would refuse it at queue time
 * anyway. */
function resyncRatioAfterRestore(node) {
  const ratioWidget = widgetByName(node, RATIO_WIDGET_NAME)
  if (!ratioWidget) return
  const raw = ratioWidget.value
  if (typeof raw !== 'string' || raw === RATIO_CUSTOM_OPTION) {
    ratioWidget.value = 'none'
    node._epsRatioCommitted = 'none'
    return
  }
  const canonical = normalizeRatioInput(raw)
  if (canonical === null) {
    node._epsRatioCommitted = 'none'
    toast(
      node,
      'warn',
      `The saved ratio "${raw}" isn't a ratio, so the lock is off until you pick one.`
    )
    return
  }
  if (canonical !== raw) ratioWidget.value = canonical
  node._epsRatioCommitted = canonical
}

/** The `custom…` pick (see the section comment): puts the widget back, then
 * asks for a ratio. *event* is the click litegraph's own callback passed (the
 * 5th argument); Nodes 2.0 passes none, which `promptText` copes with. */
function openCustomRatioBox(node, ratioWidget, event) {
  const previous = committedRatio(node)
  ratioWidget.value = previous // the command never stays as the value
  node.setDirtyCanvas(true, true)
  // v0.101.0 scale mode: the ratio combo is disabled in both renderers, so
  // `custom…` can only arrive programmatically here -- the widget is already
  // put back above; open no box, write nothing (the ratio is ignored by the
  // run and its value must survive the mode untouched).
  if (currentScaleState(node).customRatio) return
  promptText(node, {
    title: 'Custom ratio',
    message: 'Ratio as width:height, like 21:9 or 2.39:1',
    prefill: previous,
    event: event ?? null,
    preferExtensionDialog: true,
    confirmLabel: 'Set',
    onCommit: (text) => commitTypedRatio(node, ratioWidget, text)
  })
}

/** The box's answer: a ratio becomes the widget's value through its own
 * callback chain (so the lock, the pad and everything else react exactly as
 * to a dropdown pick); anything else is refused with a toast and the previous
 * ratio stays. Re-typing the current ratio is a quiet no-op. */
function commitTypedRatio(node, ratioWidget, text) {
  const typed = String(text ?? '').trim()
  const normalized = normalizeRatioInput(typed)
  const previous = committedRatio(node)
  if (normalized === null) {
    toast(
      node,
      'warn',
      typed === ''
        ? `Nothing typed -- the ratio stays ${previous}.`
        : `"${typed}" isn't a ratio -- type width:height with positive numbers, like 21:9 or ` +
            `2.39:1. The ratio stays ${previous}.`
    )
    return
  }
  if (normalized === ratioWidget.value) return
  ratioWidget.value = normalized
  try {
    ratioWidget.callback?.(normalized, app.canvas, node)
  } catch (error) {
    warn('ratio callback threw after a typed ratio', error)
  }
  node.graph?.setDirtyCanvas(true, true)
  // The Nodes 2.0 prompt dialog is not one the frontend's ChangeTracker
  // watches (canvas.prompt is), so ask for the snapshot ourselves.
  captureUndoState()
}

/**
 * Installs the ratio lock's live wiring on *node*:
 *
 * - The `ratio` widget's OWN pick: width is the anchor (owner tooltip
 *   choice -- "selecting a ratio while none was set recomputes HEIGHT from
 *   the current width"), guarded so it never reads as a manual preset-field
 *   edit.
 * - `width`/`height`'s OWN callbacks (chained on top of the M2 grid's
 *   repaint wrap and the presets feature's manual-edit-clears-selection
 *   wrap, both installed earlier in `attach()`): a genuine hand-typed edit
 *   anchors on WHICHEVER field the user just touched, per the owner's own
 *   wording ("the dimension the user just edited is the anchor"). This one
 *   is intentionally NOT guarded -- typing directly into width/height
 *   already clears an active preset by the pre-existing v0.67.1 rule,
 *   unrelated to the ratio lock, and that is correct here too.
 * - `onConfigure`: a saved workflow whose stored width/height don't
 *   satisfy its own stored (locked) ratio -- possible only via a hand-built
 *   or externally edited workflow file, since the panel always keeps them
 *   in sync on every edit -- is silently reconciled (width anchor, no
 *   toast: this is a load-time repair, not a user action to narrate) so
 *   the panel never shows a lock alongside numbers that contradict it.
 *
 * `writeSize` (the grid drag and `copy from image`'s shared write path)
 * and `applyPresetValues` each conform explicitly at their own call sites
 * instead of relying on these wraps' side effects -- both write width AND
 * height together, and this file's `setWidgetValue`-triggers-callback
 * ordering would otherwise let a later explicit height write silently
 * undo an earlier wrap-triggered conform. See each function's own comment.
 */
function wireRatioLock(node) {
  const ratioWidget = widgetByName(node, RATIO_WIDGET_NAME)
  if (ratioWidget) {
    installRatioChoices(node, ratioWidget)
    // Hand-written, NOT chainHook (HAND_CHAIN_ALLOW): `custom…` is read from the
    // arguments BEFORE the original runs and then skips it entirely.
    const originalRatioCallback = ratioWidget.callback
    ratioWidget.callback = function (...args) {
      // `custom…` is a command, not a value (M6 section): open the box and
      // leave everything else untouched -- nothing changed yet.
      if (args[0] === RATIO_CUSTOM_OPTION) {
        openCustomRatioBox(node, ratioWidget, args[4])
        return undefined
      }
      let result
      try {
        result = originalRatioCallback?.apply(this, args)
      } finally {
        // Refuse a non-ratio, canonicalise a valid one, remember it (M6) --
        // BEFORE the lock below reads the widget.
        settleRatioValue(node, ratioWidget)
        withRatioApplyGuard(node, () => {
          const w = Number(widgetByName(node, 'width')?.value) || 0
          const h = Number(widgetByName(node, 'height')?.value) || 0
          const conformed = conformNodeSizeToRatio(node, w, h, 'width')
          // A derived write -- height's own wrap must not derive width back.
          withRatioDerivedWrite(node, () =>
            setWidgetValue(widgetByName(node, 'height'), conformed.height)
          )
        })
        renderGrid(node)
      }
      return result
    }
  }

  for (const name of ['width', 'height']) {
    const widget = widgetByName(node, name)
    if (!widget) continue
    chainHook(
      widget,
      'callback',
      function () {
        // A callback fired by one of OUR derived writes (see
        // `withRatioDerivedWrite`) has nothing to derive: the pair is already
        // the lock's answer, and deriving back from it is what walked an
        // inexact ratio away from the number the user typed.
        if (node._epsRatioDeriving) return
        const w = Number(widgetByName(node, 'width')?.value) || 0
        const h = Number(widgetByName(node, 'height')?.value) || 0
        const multipleOf = Number(widgetByName(node, 'multiple_of')?.value) || 0
        const next = sizeAfterLockedEdit(
          { width: w, height: h },
          currentRatioValue(node),
          name,
          multipleOf
        )
        withRatioDerivedWrite(node, () => {
          setWidgetValue(widgetByName(node, 'width'), next.width)
          setWidgetValue(widgetByName(node, 'height'), next.height)
        })
      },
      { warn, label: 'ratio-lock apply (dimension callback)', onOriginalThrow: 'still-run' }
    )
  }

  chainHook(
    node,
    'onConfigure',
    function (info) {
      // M6: the restore wrote the ratio with no callback -- re-sync what
      // the custom… flow remembers, and canonicalise, before the reconcile
      // below reads it.
      resyncRatioAfterRestore(this)
      withRatioApplyGuard(this, () => {
        const w = Number(widgetByName(this, 'width')?.value) || 0
        const h = Number(widgetByName(this, 'height')?.value) || 0
        const conformed = conformNodeSizeToRatio(this, w, h, 'width')
        if (conformed.height !== h) {
          withRatioDerivedWrite(this, () =>
            setWidgetValue(widgetByName(this, 'height'), conformed.height)
          )
        }
      })
    },
    { warn, label: 'ratio-lock post-configure reconcile', onOriginalThrow: 'still-run' }
  )
}

// ------------------------------------------- M5: multiple_of widget step + snap
//
// Owner report 2026-09-08: "EPS Resolution can have multiple_of set but it
// doesn't seem to respect it on the front end. For example if it's set to
// 4, and I click the arrows I'd expect the number to jump by 4. Or when
// typing for a number to snap to the nearest number divisible by 4."
// `multiple_of` was already honoured in two places -- the M2 grid drag
// (`getSnapUnit`/`snapTo` above) and the backend's own execution-time
// rounding (nodes_resolution.py's `_round_to_multiple`) -- but never on
// the `width`/`height` widgets THEMSELVES, exactly what's reported here.
//
// Two independent halves, both driven by the SAME `currentMultipleOfValue`
// read above:
//
// 1. The widgets' own arrow-button/drag STEP (`applyMultipleOfWidgetStep`)
//    -- a plain `options.step`/`options.step2` mutation, no callback wrap
//    needed, verified against the REAL semantics in the installed
//    comfyui_frontend_package's own sourcemaps (not guessed -- see the
//    round report): `getWidgetStep()`
//    (`litegraph/src/utils/widget.ts`) is `options.step2 || (options.step
//    || 10) * 0.1` -- `step2` (the modern, real-value field) wins outright
//    when present, and BOTH the canvas `NumberWidget`'s arrow-click/drag
//    handlers and the Vue `WidgetInputNumberInput`'s `stepValue` computed
//    read it live off `this.options`/`props.widget.options` on every
//    interaction, never cached at widget-creation time -- so mutating it
//    here is picked up immediately. `useIntWidget.ts` (the composable that
//    actually builds width/height's widgets, for BOTH renderers per
//    `scripts/widgets.ts`'s `INT: transformWidgetConstructorV2ToV1(
//    useIntWidget())`) itself sets `step: step * 10, step2: step` at
//    creation -- the "historical ×10 scaling" the round brief warned
//    about -- so mirroring BOTH fields here (not just `step2`) keeps a
//    frontend build old enough to predate `step2` (Eric's own production
//    build trails this rig's -- file header, pointer-event paragraph)
//    stepping correctly too via ITS OWN `(options.step || 10) * 0.1`
//    fallback math.
//
// 2. The typed-commit SNAP (`wireMultipleOfSnap`) -- a `widget.callback`
//    wrap in this file's own established idiom, deliberately NOT left to
//    the frontend's built-in step2-driven auto-round alone: that
//    mechanism lives in `useIntWidget.ts`'s `onValueChange`, a
//    comparatively recent addition that an older frontend build may not
//    carry at all, and this fix has to hold on every build the pack
//    supports, not just this rig's. Reusing `snapTo`
//    (`snapDimensionValue`) rather than a second rounding implementation,
//    per the round brief. Verified to fire on COMMIT ONLY, never
//    mid-keystroke, straight from the installed frontend's own
//    `ScrubableNumberInput.vue` source: the raw `<input>` has no `@input`
//    handler at all -- `modelValue` (and so eventually `widget.callback`,
//    "the one write path both renderers share", file header) is written
//    ONLY from `@blur`, `@keyup.enter`, the +/- buttons, or a swipe-drag.
//    So unlike a custom DOM widget's own `<input>` (`frame_saver.js`'s
//    `setFrameInputElValue`, FORMAT.md §7.9's re-render law), there is no
//    "clobbered mid-edit" hazard here to guard against with an
//    `document.activeElement` check -- the widget system's own
//    architecture already makes `widget.callback` a commit-only hook.

/**
 * Keeps the width/height widgets' OWN arrow-button/drag step in lockstep
 * with `multiple_of` -- see this section's own header for the verified
 * frontend semantics. `multiple_of` <= 0 (off, or a malformed/non-numeric
 * widget value -- fail soft) restores the plain native step declared in
 * nodes_resolution.py's own INPUT_TYPES, so "off" really does mean
 * unchanged-from-before-this-feature. Change-gated (FORMAT.md §7.9) --
 * only writes a field when it actually differs.
 */
function applyMultipleOfWidgetStep(node) {
  const unit = currentMultipleOfValue(node)
  const step2 = unit > 0 ? unit : NATIVE_DIMENSION_STEP
  const step = step2 * 10 // legacy ×10 convention -- see section header
  for (const name of ['width', 'height']) {
    const widget = widgetByName(node, name)
    if (!widget?.options) continue
    if (widget.options.step2 !== step2) widget.options.step2 = step2
    if (widget.options.step !== step) widget.options.step = step
  }
}

/**
 * Snaps width/height's OWN value to the current `multiple_of` on every
 * commit -- the typed-input half of the owner report above ("...or when
 * typing for a number to snap to the nearest number divisible by 4").
 * Installed BEFORE `wireRatioLock` in `attach()` so that wrap's own
 * width/height callback -- which reads the CURRENT widget value in its
 * `finally` block to derive the OTHER axis -- sees the ALREADY-snapped
 * anchor: "conform to ratio first, then snap" (the round brief's ordering)
 * already holds for the DERIVED side via `conformNodeSizeToRatio`'s
 * existing `roundToMultipleOf`, but `conformToRatio` never touches its own
 * ANCHOR dimension -- without this wrap, a ratio-locked anchor field would
 * keep ignoring `multiple_of` even after this fix.
 *
 * Skips entirely while `node._epsSuppressMultipleOfSnap` is set --
 * `copyFromImage`'s own write is a deliberate, owner-endorsed
 * exception ("'copy' means copy": see that function's own comment) and
 * must land byte-exact, not snapped.
 *
 * A bare `this.value = snapped` (no `.callback()` re-invoke) avoids
 * recursing back into this very callback -- the established "silent
 * write" idiom `configure()`'s own restore path already uses (file
 * header, "Widget-value writes"). No-op when the value's already aligned,
 * so an on-multiple value never generates a spurious extra write.
 */
function wireMultipleOfSnap(node) {
  for (const name of ['width', 'height']) {
    const widget = widgetByName(node, name)
    if (!widget) continue
    chainHook(
      widget,
      'callback',
      function () {
        if (!node._epsSuppressMultipleOfSnap) {
          const unit = currentMultipleOfValue(node)
          if (unit > 0) {
            const min = Number(this.options?.min) || 0
            const max = Number.isFinite(this.options?.max) ? this.options.max : Infinity
            const snapped = snapDimensionValue(Number(this.value) || 0, unit, min, max)
            if (snapped !== this.value) this.value = snapped
          }
        }
      },
      { warn, label: 'multiple_of snap (dimension callback)', onOriginalThrow: 'still-run' }
    )
  }
}

/**
 * Runs *fn* with the M5 self-snap wrap (`wireMultipleOfSnap`) suppressed
 * for *node* -- `copyFromImage`'s ONLY caller: that button's own
 * doc is explicit ("'copy' means copy, and a set `multiple_of` then
 * rounds ... exactly as it would for a hand-typed size" -- true again
 * post-M5 since a hand-typed size is now ALSO snapped immediately, but
 * the copy button itself stays the one deliberate exception so the wired
 * image's exact pixels are always visible). try/finally so a throwing
 * *fn* can never leave the flag stuck on.
 */
function withMultipleOfSnapSuppressed(node, fn) {
  node._epsSuppressMultipleOfSnap = true
  try {
    fn()
  } finally {
    node._epsSuppressMultipleOfSnap = false
  }
}

/**
 * Re-snaps the CURRENT width/height widget values to the CURRENT
 * `multiple_of`, ratio-lock-aware: conforms to the ratio FIRST (anchor
 * width -- a no-op passthrough when no ratio is locked), THEN snaps BOTH
 * resulting dimensions -- the anchor side directly (a ratio lock never
 * touches its own anchor, so without this it would keep ignoring
 * `multiple_of`), the derived side redundantly-but-harmlessly on top of
 * `conformNodeSizeToRatio`'s own internal `roundToMultipleOf` (idempotent
 * on an already-aligned value). Silent -- bare `widget.value = X`, no
 * `.callback()` -- the SAME idiom `writeSize`/`applyPresetValues` already
 * use for a courtesy correction that must not read as a second manual
 * edit or clear a selected preset. Both callers below (`multiple_of`
 * changing, and a reload reconcile) are exactly that kind of correction,
 * never a user typing into width/height itself (that path is
 * `wireMultipleOfSnap`, which snaps in place inside the field's OWN
 * callback instead). No-op while `multiple_of` is off (0) or either
 * widget is missing.
 */
function resnapCurrentSizeToMultipleOf(node) {
  const widthWidget = widgetByName(node, 'width')
  const heightWidget = widgetByName(node, 'height')
  if (!widthWidget || !heightWidget) return
  const unit = currentMultipleOfValue(node)
  if (!(unit > 0)) return

  const widthMin = Number(widthWidget.options?.min) || 0
  const widthMax = Number.isFinite(widthWidget.options?.max) ? widthWidget.options.max : Infinity
  const heightMin = Number(heightWidget.options?.min) || 0
  const heightMax = Number.isFinite(heightWidget.options?.max) ? heightWidget.options.max : Infinity

  const { width: nextWidth, height: nextHeight } = resnapSize(
    { width: Number(widthWidget.value) || 0, height: Number(heightWidget.value) || 0 },
    currentRatioValue(node),
    unit,
    { widthMin, widthMax, heightMin, heightMax }
  )

  if (widthWidget.value !== nextWidth) widthWidget.value = nextWidth
  if (heightWidget.value !== nextHeight) heightWidget.value = nextHeight
}

/**
 * The size the width/height boxes should show once *unit* (`multiple_of`)
 * applies to *dims* under *ratio*. Width first, THEN the ratio: the backend
 * derives the height from the width it is handed, so the height shown must
 * come from the SNAPPED width (1056 x 1408 at 3:4 with unit 64 is
 * 1088 x 1472, not 1088 x 1408). Pure; exported for tests.
 */
export function resnapSize(dims, ratio, unit, bounds) {
  const width = snapDimensionValue(dims.width, unit, bounds.widthMin, bounds.widthMax)
  const conformed = conformToRatio({ width, height: dims.height }, ratio, 'width', unit)
  const height = snapDimensionValue(conformed.height, unit, bounds.heightMin, bounds.heightMax)
  return { width, height }
}

/**
 * Installs the M5 `multiple_of` <-> width/height wiring on *node*:
 *
 * - Applies the initial widget step once (a fresh node's `multiple_of`
 *   starts at its own default; a reload's saved value lands later, via
 *   `onConfigure` below -- `attach()` always runs BEFORE `configure()`,
 *   file header).
 * - `multiple_of`'s OWN callback: re-syncs the step AND re-snaps the
 *   CURRENT width/height to the new unit -- this file's standing "Number
 *   Controller" principle (the M3/M4 sections above lean on it too): the
 *   box must never show one number while a different one is what the
 *   backend will actually run at execution (`_round_to_multiple`,
 *   nodes_resolution.py) -- so width=1023 with a freshly-set
 *   multiple_of=4 becomes a VISIBLE 1024, not a silent surprise at run
 *   time. This same callback is what makes a SELECTED PRESET's own
 *   width/height end up snapped by the preset's own `multiple_of` too:
 *   `applyPresetValues`'s per-field loop writes `multiple_of` LAST
 *   (`PRESET_FIELD_NAMES`'s own order), so by the time this fires,
 *   width/height already hold the preset's freshly-applied raw values.
 * - `wireMultipleOfSnap`: the typed-commit half (see its own doc).
 * - `onConfigure`: a saved workflow's restored width/height might not
 *   satisfy its OWN restored `multiple_of` (`configure()`'s widget
 *   restore is a bare value assignment with no callback, file header) --
 *   silently reconciled on load, no toast (a load-time repair, not a user
 *   action -- same posture as `wireRatioLock`'s own reload reconcile).
 */
function wireMultipleOfLock(node) {
  applyMultipleOfWidgetStep(node)

  const multipleOfWidget = widgetByName(node, 'multiple_of')
  if (multipleOfWidget) {
    chainHook(
      multipleOfWidget,
      'callback',
      function () {
        applyMultipleOfWidgetStep(node)
        resnapCurrentSizeToMultipleOf(node)
        renderGrid(node)
      },
      { warn, label: 'multiple_of resnap (callback)', onOriginalThrow: 'still-run' }
    )
  }

  wireMultipleOfSnap(node)

  chainHook(
    node,
    'onConfigure',
    function (info) {
      applyMultipleOfWidgetStep(this)
      resnapCurrentSizeToMultipleOf(this)
    },
    { warn, label: 'multiple_of post-configure reconcile', onOriginalThrow: 'still-run' }
  )
}

// ------------------------------------------- v0.101.0: scale multiplier
//
// Owner spec 2026-10-29 (FORMAT.md §6.5 `scale_multiplier`): a FLOAT widget
// (0 = off, -2.0..4.0, step 0.1; a negative value divides -- v1.14.0),
// appended LAST by the backend (§8 tail
// law -- nodes_resolution.py's own comment). Its two meanings -- "a wired
// image at its OWN size times the multiplier" vs "the typed size times the
// multiplier, no image" -- are the backend's contract (`_resolve_one`/
// `_resolve_run`); this section is only (a) the GREYING and (b) the
// READOUT.
//
// (a) With the multiplier > 0 AND an image wired to `image` or any
// `image_N`, the backend ignores the typed width/height, `multiple_of`,
// `ratio`, `resize_method` and every ticked preset -- so those five widgets,
// the preset combo + Save + Delete, `copy from image` and the pad are
// DISABLED here, values KEPT: nothing is written, only `.disabled` flips,
// so setting the multiplier back to 0 restores everything and the greying
// itself can never un-select a preset, re-conform a ratio or re-snap a
// multiple (no widget callback runs). `interpolation` and the multiplier
// stay live. `copy from image` is ALSO disabled whenever no image input is
// wired at all, whatever the multiplier (it used to be clickable and
// toast "Wire an image into this node first"); its wired-but-not-loaded and
// mixed-sizes toasts are unchanged. On this line (the 2026-10-05 round)
// `rotate` and the `custom…` ratio box are greyed too: rotate swaps
// width/height, the box rewrites `ratio` -- both numbers the run ignores and
// must keep -- so the row's rotate `<button>` is disabled and `rotateSize`/
// `openCustomRatioBox` refuse even a programmatic call. The row buttons are
// HTML `<button>`s (button_row.js), so their `.disabled` greys natively in
// both renderers. `scaleMultiplierDisabledState` is the
// pure decision; `applyScaleMultiplierState` is the one writer; it runs on
// the multiplier's own callback, every connect/disconnect (synchronously
// AND via the deferred converge), `onConfigure` (reload, paste, and the
// tab switch that rebuilds every node), a Universal/State Controller
// apply, and once at attach.
//
// ---- `widget.disabled` in BOTH renderers (verified against the rig's
// installed comfyui_frontend_package 1.52.7, extracted from its sourcemaps
// via research/nodes-2.0/tools/extract.py -- not guessed) ----
//
// CLASSIC canvas: `LGraphNode.updateComputedDisabled()` (LGraphNode.ts,
// first thing in `drawWidgets`) sets `widget.computedDisabled =
// widget.disabled || <its input is linked>` on EVERY draw;
// `getWidgetOnPos()` (~L2356) skips a `computedDisabled` widget outright,
// so no click or drag ever reaches it; `BaseSteppedWidget.drawWidget`
// skips the arrows, `drawWidgetShape` skips the outline, and
// `NumberWidget`/`ComboWidget._displayValue` return '' -- a disabled
// number/combo draws as its label on an outline-less pill with the value
// text BLANKED, the exact look core gives a widget whose input is linked.
// The VALUE is untouched (only the paint changes), which is what "values
// kept" needs. `ButtonWidget` likewise loses its outline and its click --
// the existing Delete button relies on precisely this.
//
// VUE nodes (Nodes 2.0): `BaseWidget`'s `disabled` SETTER writes
// `this._state.disabled`, and once the node is in a graph `_state` IS the
// reactive Pinia `widgetValueStore` entry (`setNodeId` -> `registerWidget`
// hands back the store's own proxy, LGraph.add registers every widget).
// `useProcessedWidgets.ts` (~L333) reads `widgetState?.disabled` inside its
// computed and folds it into `options.disabled`; `WidgetInputNumberInput.
// vue` passes that to `ScrubableNumberInput` (`:disabled` -> the <input>,
// both step buttons and the scrub), `WidgetSelectDefault.vue` dims to
// `opacity-50` and disables its trigger, and `WidgetButton.vue` v-binds the
// options straight onto `Button.vue`, whose `disabled` prop lands on the
// <button>. So ONE write -- `widget.disabled = x` -- is the shared path.
// NOT a getter-defined `disabled` (the research contract's "not observed"
// row) and NOT a raw `widget.options.disabled` mutation (the raw options
// object is not the reactive one the store hands Vue). The one renderer
// gap: `WidgetDOM.vue` ignores `disabled` for DOM widgets, and the classic
// overlay's own `computedDisabled` dimming (`DomWidget.vue`) only
// re-composes on a store change -- so the pad (an addDOMWidget <canvas>)
// is greyed by THIS FILE's own `GRID_INERT_CLASS` (opacity + pointer-events)
// plus a pointerdown guard, identical in both renderers.
//
// Tab switch / reload: both renderers rebuild the node (`nodeCreated` ->
// `attach()`, then `configure()` AFTER `graph.add` has registered the
// widgets), and 1.52.7's store can hand a REUSED entry back for the same
// graph+node+widget id (`registerWidget` returns `existing`), so the flag
// is re-derived in the chained `onConfigure` rather than trusted from the
// attach-time write alone. A Universal State apply writes the multiplier
// through its real `.callback` (wrapped below) and also fans out through
// `subscribeWidgetsChangedExternally`; both land on the same idempotent
// `applyScaleMultiplierState`.
//
// (b) The READOUT's line 1 says what will actually come out (owner spec):
// with an image, `out 3840 x 2160 (2x)` -- or `out mixed sizes (2x each)`
// when the incoming-size walk finds several differing sources through a
// switcher (never a guess, same rule as the `in` line); with no image,
// `2048 x 2048 (2x of 1024 x 1024)` (multiple_of applied to the result,
// as the backend does). `getScaleReadoutLine` is pure; the `in` line is
// unchanged.

//: eps_image/nodes_resolution.py INPUT_TYPES' `scale_multiplier` widget.
const SCALE_MULTIPLIER_WIDGET_NAME = 'scale_multiplier'
//: The backend widgets the scale mode ignores (nodes_resolution.py
//: `_resolve_one`) -- disabled with their values kept. `interpolation` is
//: deliberately absent: it still drives the resample. Disabling `ratio` also
//: takes its `custom…` entry out of reach (the combo cannot be opened);
//: `openCustomRatioBox` refuses the box on top of that, and `rotateSize`
//: refuses the swap -- the two controls this line added in its 2026-10-05
//: round, both greyed through `applyScaleMultiplierState` below.
const SCALE_DISABLED_WIDGET_NAMES = ['width', 'height', 'multiple_of', 'ratio', 'resize_method']
//: The pad's inert-state CSS hook (GRID_CSS_TEXT) and its replacement title.
const GRID_INERT_CLASS = 'eps-res-grid-inert'
const GRID_INERT_TITLE =
  'Inactive while scale_multiplier is above 0 and an image is wired: the ' +
  "output is the image's own size times the multiplier. Set the multiplier " +
  'back to 0 to use the pad again.'

/** The `scale_multiplier` widget value as the FACTOR to scale by, or 0
 * ("off"): a positive value is the factor, a negative one divides (`-2` ->
 * 0.5, v1.14.0), 0 and anything not a finite number is off -- mirrors
 * nodes_resolution.py's `coerce_scale_multiplier` exactly (own
 * implementation, same rule, tests on both). Pure; exported for tests.
 * @param {unknown} raw @returns {number} */
export function parseScaleMultiplier(raw) {
  const value = Number(raw)
  if (!Number.isFinite(value) || value === 0) return 0
  return value > 0 ? value : 1 / -value
}

/** Whether any image input -- `image` or an `image_N` extra -- carries a
 * link, over a LIVE litegraph `node.inputs` array (`{name, link}` entries).
 * The same "any image wired" condition the backend's `resolve()` uses to
 * decide the scale mode (`image is not None or extra_images`), so the
 * greying and the run can never disagree. Pure; exported for tests.
 * @param {Array<{name?:string, link?:unknown}>|undefined} inputs
 * @returns {boolean} */
export function anyImageInputWired(inputs) {
  if (!Array.isArray(inputs)) return false
  return inputs.some(
    (input) =>
      !!input &&
      input.link != null &&
      (input.name === 'image' || EXTRA_IMAGE_RE.test(input.name || ''))
  )
}

/**
 * THE decision (owner spec, "put the decision in a pure exported helper"):
 * which controls the scale mode disables for a given multiplier and
 * image-wired state.
 *   - `scaleActive`: multiplier > 0 AND an image is wired -- the backend's
 *     own-size-times-multiplier mode.
 *   - `sizeControls`: width/height/multiple_of/ratio/resize_method, the
 *     preset combo + Save + Delete, and the pad -- disabled exactly when
 *     `scaleActive`.
 *   - `copyFromImage`: disabled when NO image is wired at all (whatever the
 *     multiplier) OR when `scaleActive` -- i.e. the only time it is live is
 *     "an image is wired and the multiplier is 0", the only time its click
 *     could do anything useful.
 *   - `rotate` (this line's 2026-10-05 button -- it swaps width/height,
 *     numbers the run ignores in scale mode): disabled exactly when
 *     `scaleActive`; with nothing wired it stays live, the typed size still
 *     drives the run then.
 *   - `customRatio` (the `custom…` typing box the ratio combo opens): the
 *     combo itself is in `sizeControls`, and this names the FLOW -- a
 *     programmatic `custom…` pick in scale mode must open no box either.
 * Pure; exported for tests.
 * @param {unknown} multiplier @param {boolean} imageWired
 * @returns {{scaleActive:boolean, sizeControls:boolean, copyFromImage:boolean,
 *   rotate:boolean, customRatio:boolean}}
 */
export function scaleMultiplierDisabledState(multiplier, imageWired) {
  const wired = !!imageWired
  const scaleActive = parseScaleMultiplier(multiplier) > 0 && wired
  return {
    scaleActive,
    sizeControls: scaleActive,
    copyFromImage: !wired || scaleActive,
    rotate: scaleActive,
    customRatio: scaleActive
  }
}

/** Nearest whole number, an exact .5 rounding UP -- mirrors
 * nodes_resolution.py's `round_half_up` (round to six decimals first so
 * binary float noise can't flip a tie: 0.3 * 1005 is 301.49999999999994,
 * the user typed 0.3 and expects 302). Pure; exported for tests. */
export function roundHalfUp(value) {
  return Math.floor(Math.round(value * 1e6) / 1e6 + 0.5)
}

/** One axis times the multiplier, floored at 1 px; a non-positive size
 * (the no-image 0 "derive" sentinel) stays as-is -- mirrors
 * nodes_resolution.py's `scale_side`. Pure; exported for tests. */
export function scaleSide(size, multiplier) {
  const s = Number(size) || 0
  if (s <= 0) return s
  return Math.max(1, roundHalfUp(s * multiplier))
}

/** `2x` / `1.5x` / `0.25x` -- or `÷2` for a negative (dividing) value --
 * the number as the user typed it, trailing zeros dropped (the widget
 * rounds to 0.01, so two decimals is exact). Takes the RAW widget value,
 * not the factor, so `-2` reads `÷2` rather than `0.5x`. Pure; exported
 * for tests. */
export function formatScaleMultiplier(multiplier) {
  const raw = Number(multiplier)
  if (Number.isFinite(raw) && raw < 0) return `÷${Number((-raw).toFixed(2))}`
  const m = parseScaleMultiplier(multiplier)
  return `${Number(m.toFixed(2))}x`
}

/**
 * Line 1 of the readout in scale mode, or `null` when the multiplier is 0
 * (the caller then draws the ordinary target line, untouched). Same
 * field shape as `getReadoutLines` plus a muted `tag` that takes the
 * aspect's slot:
 *   - image wired, one unambiguous source: `out 3840 x 2160` + `(2x)` +
 *     the OUTPUT's aspect and megapixels;
 *   - image wired, several differing sources through a switcher: `out
 *     mixed sizes` + `(2x each)` -- says so rather than guessing, the `in`
 *     line's own rule;
 *   - image wired but nothing decoded yet: `out ?` + `(2x of input)` (the
 *     source probe repaints the moment the size lands);
 *   - no image: the scaled typed size, `multiple_of`-rounded like the
 *     backend's own `_round_to_multiple`, + `(2x of 1024 x 1024)`; a 0 axis
 *     reads `auto` on both sides, as the plain line already does.
 * Pure over plain values; exported for tests.
 * @param {{multiplier:unknown, imageWired:boolean,
 *   summary:{kind:string, width?:number, height?:number}|null,
 *   rawW:unknown, rawH:unknown, multipleOf:unknown}} args
 * @returns {null|{dims:string, tag:string, aspect:string|null, mp:string|null}}
 */
export function getScaleReadoutLine({ multiplier, imageWired, summary, rawW, rawH, multipleOf }) {
  const m = parseScaleMultiplier(multiplier)
  if (!(m > 0)) return null
  const factor = formatScaleMultiplier(multiplier)
  if (imageWired) {
    if (summary?.kind === 'single') {
      const w = scaleSide(summary.width, m)
      const h = scaleSide(summary.height, m)
      return {
        dims: `out ${w} x ${h}`,
        tag: `(${factor})`,
        aspect: formatAspect(w, h),
        mp: formatMegapixels(w, h)
      }
    }
    if (summary?.kind === 'mixed') {
      return { dims: 'out mixed sizes', tag: `(${factor} each)`, aspect: null, mp: null }
    }
    return { dims: 'out ?', tag: `(${factor} of input)`, aspect: null, mp: null }
  }
  const w0 = Math.round(Number(rawW) || 0)
  const h0 = Math.round(Number(rawH) || 0)
  const unit = Number(multipleOf) || 0
  const w = roundToMultipleOf(scaleSide(w0, m), unit)
  const h = roundToMultipleOf(scaleSide(h0, m), unit)
  const label = (value) => (value > 0 ? String(value) : 'auto')
  return {
    dims: `${label(w)} x ${label(h)}`,
    tag: `(${factor} of ${label(w0)} x ${label(h0)})`,
    aspect: null,
    mp: w > 0 && h > 0 ? formatMegapixels(w, h) : null
  }
}

/** The live multiplier, via the same fail-soft parse the backend uses. */
function currentScaleMultiplierValue(node) {
  return parseScaleMultiplier(widgetByName(node, SCALE_MULTIPLIER_WIDGET_NAME)?.value)
}

/** `scaleMultiplierDisabledState` over the LIVE node -- the one read every
 * writer below shares. */
function currentScaleState(node) {
  return scaleMultiplierDisabledState(currentScaleMultiplierValue(node), anyImageInputWired(node?.inputs))
}

/** Whether the node is in scale mode right now (an image wired AND the
 * multiplier > 0) -- the gate `updateDeleteEnabled`/`endPresetAction`
 * compose with their own. */
function isScaleModeActive(node) {
  return currentScaleState(node).scaleActive
}

/** `getScaleReadoutLine` over the live node: the same `resolveIncomingImageSummary`
 * walk the `in` line and `copy from image` use, so the three can never
 * disagree about what is wired. */
function currentScaleReadoutLine(node) {
  return getScaleReadoutLine({
    // The RAW value, so a dividing `-2` reads `÷2` (getScaleReadoutLine
    // parses it to the factor itself).
    multiplier: widgetByName(node, SCALE_MULTIPLIER_WIDGET_NAME)?.value,
    imageWired: anyImageInputWired(node.inputs),
    summary: resolveIncomingImageSummary(node),
    rawW: widgetByName(node, 'width')?.value,
    rawH: widgetByName(node, 'height')?.value,
    multipleOf: currentMultipleOfValue(node)
  })
}

/** `widget.disabled = x`, change-guarded (FORMAT.md §7.9) -- the ONE write
 * both renderers observe (section header). Never touches `.value` or
 * `.options`, never calls the callback: greying has no side effects. */
function setWidgetDisabled(widget, disabled) {
  if (!widget) return
  if (!!widget.disabled === disabled) return
  widget.disabled = disabled
}

/**
 * THE one writer: re-derives the scale-mode state from the live node and
 * pushes it onto every affected control. Idempotent and side-effect-free
 * beyond `.disabled`/the pad's class, so every trigger (section header)
 * may call it freely and in any order. Save/Delete are left alone while a
 * request is in flight (`beginPresetAction` owns them until
 * `endPresetAction`, which re-derives through `isScaleModeActive` itself).
 */
function applyScaleMultiplierState(node) {
  const state = currentScaleState(node)
  for (const name of SCALE_DISABLED_WIDGET_NAMES) {
    setWidgetDisabled(widgetByName(node, name), state.sizeControls)
  }
  const presets = presetsState(node)
  if (presets) {
    setWidgetDisabled(presets.combo, state.sizeControls)
    if (!presets.presetActionPending) {
      setWidgetDisabled(presets.saveBtn, state.sizeControls)
      updateDeleteEnabled(node)
    }
  }
  // This line's `copy from image | rotate` are HTML buttons in ONE row widget
  // (`attachCopyRotateRow`, 2026-10-05 round): a native `<button>.disabled`,
  // greyed by button_row.js's own `:disabled` rule in BOTH renderers, and the
  // row's click handler refuses a disabled button outright (`rotateSize`
  // carries its own guard as well). The two have DIFFERENT gates: copy is
  // out whenever nothing is wired, rotate only in scale mode.
  const copyRow = node._epsCopyRow
  if (copyRow?.buttons) {
    setWidgetDisabled(copyRow.buttons.copy, state.copyFromImage)
    setWidgetDisabled(copyRow.buttons.rotate, state.rotate)
  }
  const grid = node._epsGrid
  if (grid?.canvas) {
    grid.scaleInert = state.sizeControls
    grid.canvas.classList.toggle(GRID_INERT_CLASS, state.sizeControls)
    const title = state.sizeControls ? GRID_INERT_TITLE : GRID_TITLE
    if (grid.canvas.title !== title) grid.canvas.title = title
  }
  node.setDirtyCanvas?.(true, true)
  renderGrid(node)
}

/**
 * Installs the scale mode's live wiring on *node* (called LAST in
 * `attach()`, once every widget it reaches exists):
 *
 * - the `scale_multiplier` widget's OWN callback (chained on top of
 *   useFloatWidget's rounding callback -- the file's wrap idiom; this is
 *   the one write path both renderers share, and also what a Universal
 *   State apply calls);
 * - `onConnectionsChange` (chained, never replaced): the synchronous
 *   paint on any connect/disconnect -- `scheduleImageConverge` re-applies
 *   once more after its deferred converge;
 * - `onConfigure` (chained): reload, paste, and the tab switch that
 *   rebuilds every node -- see the section header for why the attach-time
 *   write alone is not trusted;
 * - one initial apply, which on a fresh node disables only `copy from
 *   image` (nothing wired yet).
 */
function wireScaleMultiplier(node) {
  node._epsScale = true
  const widget = widgetByName(node, SCALE_MULTIPLIER_WIDGET_NAME)
  if (widget) {
    chainHook(
      widget,
      'callback',
      function () {
        applyScaleMultiplierState(node)
      },
      { warn, label: 'scale-multiplier state (callback)', onOriginalThrow: 'still-run' }
    )
  } else {
    warn('EPSResolution node is missing its `scale_multiplier` widget; scale-mode greying not wired')
  }

  chainHook(
    node,
    'onConnectionsChange',
    function () {
      applyScaleMultiplierState(this)
    },
    { warn, label: 'scale-mode connection refresh', onOriginalThrow: 'still-run' }
  )

  chainHook(
    node,
    'onConfigure',
    function (info) {
      applyScaleMultiplierState(this)
    },
    { warn, label: 'scale-mode post-configure refresh', onOriginalThrow: 'still-run' }
  )

  applyScaleMultiplierState(node)
}

// --------------------------------------------------------------- lifecycle

/** Frontend-only one-time setup: inject the grid's stylesheet once. */
export function init() {
  injectGridStyles()
}

/** Per-node-instance attach; no-op unless node is EPSResolution. */
// ------------------------------------- v0.61.0: multi-image + widget layout

/** FORMAT.md §6.5 multi-image: how many images one node takes, and the
 * extras' name shape (image_2..image_<MAX_IMAGES>). MUST equal the backend's
 * `MAX_IMAGES` (eps_image/nodes_resolution.py; tests/test_resolution.py pins
 * the pair): the paired resized_N outputs are positional (§8), so the count
 * is fixed on both sides and only ever grows at the tail. 8 until v0.110.19. */
export const MAX_IMAGES = 9
export const EXTRA_IMAGE_RE = new RegExp(`^image_([2-${MAX_IMAGES}])$`)
const RESIZED_PREFIX = 'resized_'

/** The properties marker resolving the v0.61.0 HEIGHT-FIRST widget swap
 * (FORMAT.md §6.5): files WITHOUT it predate the swap, so their
 * positionally-restored width/height VALUES arrive transposed and get
 * swapped back by name. The DECISION always reads the incoming file --
 * never node.properties, which attach pre-stamps on every node. */
const WIDGET_LAYOUT_PROP = 'eps_res_widget_layout'
const WIDGET_LAYOUT_CURRENT = 2

/** Grow/shrink the image_N inputs (§6.4's converge idea, local minimal
 * form): keep exactly one unwired trailing extra once the chain has
 * started, capped at image_<MAX_IMAGES>. Deferred callers coalesce via
 * scheduleImageConverge -- never splice inputs from inside litegraph's own
 * connection dispatch (the v0.16.0 reentrancy lesson). */
function convergeExtraImageInputs(node) {
  const inputs = node.inputs || []
  const baseWired = inputs.find((input) => input?.name === 'image')?.link != null
  let highest = 1
  for (const input of inputs) {
    const match = EXTRA_IMAGE_RE.exec(input?.name || '')
    if (match && input.link != null) highest = Math.max(highest, Number(match[1]))
  }
  // One empty trailing slot once the chain is active; none before.
  const wantThrough = baseWired || highest >= 2 ? Math.min(highest + 1, MAX_IMAGES) : 1

  for (let n = 2; n <= wantThrough; n++) {
    if (!inputs.some((input) => input?.name === `image_${n}`)) {
      node.addInput(`image_${n}`, 'IMAGE')
    }
  }
  for (let n = MAX_IMAGES; n > wantThrough && n >= 2; n--) {
    const idx = (node.inputs || []).findIndex((input) => input?.name === `image_${n}`)
    if (idx !== -1 && node.inputs[idx].link == null) node.removeInput(idx)
  }
}

const RESIZED_NAME_RE = /^resized_(\d+)$/

/** Saved wire intent, read from the RAW workflow JSON.
 * ComfyUI's node class rebuilds saved outputs against the node definition
 * BEFORE litegraph's configure, so by the time onConfigure runs the saved
 * names are already canonical and a pre-fix save's wire on "resized_4"
 * (slot 7, after an old trim shifted things) looks like a wire on the
 * canonical resized_3. The raw names are visible only to the
 * `beforeConfigureGraph(graphData)` extension hook.
 *
 * The intent is keyed by LINK id, never by node id: the frontend
 * de-duplicates node ids across graphs AFTER this hook runs, so a node id
 * recorded here may not exist at apply time, while a link id is what the
 * loaded node's outputs still carry. Settled links and floating wires
 * (serialized separately, own id space) get one map each. */
const savedWireIntent = new Map() // settled linkId -> intended output name
const savedFloatingIntent = new Map() // floating linkId -> intended output name

/** Record intents from one graph scope (root, or a subgraph definition):
 * *nodes* are its saved nodes, *floatingLinks* its saved floating wires.
 * Only entries whose saved index differs from the name's canonical index in
 * the node DEFINITION (never the saved array) are recorded. */
function recordIntentFromScope(nodes, floatingLinks, canonicalNames) {
  const misplaced = (savedNode, index) => {
    const name = savedNode?.outputs?.[index]?.name
    if (!RESIZED_NAME_RE.test(name || '')) return null
    const canonical = canonicalNames.indexOf(name)
    return canonical === -1 || canonical === index ? null : name
  }
  const resolutionNodes = new Map()
  for (const savedNode of nodes || []) {
    if (savedNode?.type !== NODE_TYPE) continue
    resolutionNodes.set(savedNode.id, savedNode)
    ;(savedNode.outputs || []).forEach((saved, index) => {
      const name = misplaced(savedNode, index)
      if (name) for (const linkId of saved.links || []) savedWireIntent.set(linkId, name)
    })
  }
  for (const link of floatingLinks || []) {
    const savedNode = resolutionNodes.get(link?.origin_id)
    const name = savedNode ? misplaced(savedNode, link.origin_slot) : null
    if (name) savedFloatingIntent.set(link.id, name)
  }
}

/** ComfyUI extension hook, called with the raw graphData before
 * graph.configure (web/eps_image.js forwards it). */
export function beforeConfigureGraph(graphData) {
  savedWireIntent.clear() // drop anything stale from an earlier load
  savedFloatingIntent.clear()
  const definition = globalThis.LiteGraph?.registered_node_types?.[NODE_TYPE]
  const canonicalNames = definition?.nodeData?.output_name
  if (!Array.isArray(canonicalNames)) return
  recordIntentFromScope(graphData?.nodes, graphData?.floatingLinks, canonicalNames)
  for (const subgraph of graphData?.definitions?.subgraphs || []) {
    recordIntentFromScope(subgraph?.nodes, subgraph?.floatingLinks, canonicalNames)
  }
}

/** ComfyUI extension hook after the load: anything not yet applied by a
 * deferred converge is stale now. The converges queued during configure
 * fire first (FIFO setTimeout 0), so the clear is itself deferred. */
export function afterConfigureGraph() {
  setTimeout(() => {
    savedWireIntent.clear()
    savedFloatingIntent.clear()
  }, 0)
}

/** Apply the recorded intent (deferred converge, AFTER grow/trim so the
 * intended output exists once its image_N is wired). Walks THIS node's own
 * outputs, so it is independent of node-id remapping and of graph scope:
 * a settled link id (output.links) or floating wire (output._floatingLinks,
 * the same LLink object graph.floatingLinks holds) found in a map moves to
 * the output of its saved name -- never removeOutput (it disconnects). An
 * intended output that does not exist leaves the wire where it is and
 * warns once per pass. */
function applySavedOutputIntent(node) {
  if (!savedWireIntent.size && !savedFloatingIntent.size) return
  const links = node.graph?._links ?? node.graph?.links
  let warned = false
  const targetFor = (intendedName) => {
    const target = outputIndexByName(node, intendedName)
    if (target === -1 && !warned) {
      warned = true
      warn(`saved wire on ${intendedName} kept on its slot: wire the matching image input`)
    }
    return target
  }
  for (const output of [...(node.outputs || [])]) {
    for (const linkId of [...(output.links || [])]) {
      const intendedName = savedWireIntent.get(linkId)
      if (intendedName === undefined) continue
      savedWireIntent.delete(linkId)
      const target = targetFor(intendedName)
      if (target === -1 || node.outputs[target] === output) continue
      output.links = output.links.filter((id) => id !== linkId)
      ;(node.outputs[target].links ??= []).push(linkId)
      const link = links?.get ? links.get(linkId) : links?.[linkId]
      if (link) link.origin_slot = target
    }
    for (const link of [...(output._floatingLinks || [])]) {
      const intendedName = savedFloatingIntent.get(link.id)
      if (intendedName === undefined) continue
      savedFloatingIntent.delete(link.id)
      const target = targetFor(intendedName)
      if (target === -1 || node.outputs[target] === output) continue
      output._floatingLinks.delete(link)
      ;(node.outputs[target]._floatingLinks ??= new Set()).add(link)
      link.origin_slot = target
    }
  }
}

/** Reveal resized_N tail outputs through the highest wired image_N. The
 * outputs are positional and removeOutput() renumbers every later link's
 * origin_slot, so the resized_N set is kept CONTIGUOUS (resized_2..k): the
 * trim only removes an unwired tail and stops at the first wired output
 * (a wired resized_N and everything below it stays, even above the highest
 * wired image_N), and growing appends in order -- never a hole, never an
 * output above a missing lower slot (FORMAT.md §6.5). */
function revealExtraOutputs(node) {
  ensureOriginalSizeOutputs(node) // the pair must occupy slots 4-5 FIRST
  let highest = 1
  for (const input of node.inputs || []) {
    const match = EXTRA_IMAGE_RE.exec(input?.name || '')
    if (match && input.link != null) highest = Math.max(highest, Number(match[1]))
  }
  for (let n = MAX_IMAGES; n > highest && n >= 2; n--) {
    const idx = outputIndexByName(node, `${RESIZED_PREFIX}${n}`)
    if (idx === -1) continue
    if (isOutputConnected(node.outputs[idx])) break
    node.removeOutput(idx)
  }
  for (let n = 2; n <= highest; n++) {
    if (outputIndexByName(node, `${RESIZED_PREFIX}${n}`) === -1) {
      node.addOutput(`${RESIZED_PREFIX}${n}`, 'IMAGE')
    }
  }
  resyncSize(node)
}

/** setTimeout(0)-deferred, coalesced converge+reveal -- the same deferral
 * shape switcher.js's live converge uses (never mutate the inputs array
 * from inside litegraph's in-flight connection dispatch). */
function scheduleImageConverge(node) {
  if (node._epsResConvergeQueued) return
  node._epsResConvergeQueued = true
  setTimeout(() => {
    node._epsResConvergeQueued = false
    try {
      convergeExtraImageInputs(node)
      revealExtraOutputs(node)
      applySavedOutputIntent(node)
      // v0.101.0: the deferred, coalesced re-check of the scale-mode
      // greying -- runs after every connect/disconnect, configure and
      // fresh attach, once the inputs array has settled (the synchronous
      // onConnectionsChange apply is the instant paint; this is the one
      // that can never see a half-updated link).
      applyScaleMultiplierState(node)
    } catch (error) {
      warn('image-input converge failed', error)
    }
  }, 0)
}

//: The v0.63.0 one-click "make the target match what's wired in" button
//: (owner ask 2026-08-14). Label is the owner's own wording.
const COPY_FROM_IMAGE_LABEL = 'copy from image'

//: The `rotate` button beside it (owner ask 2026-10-05: "Next to the copy
//: from image button there should be a 'rotate' button that swaps the width
//: and height values"). Lowercase to match its neighbour.
const ROTATE_LABEL = 'rotate'

/**
 * `copy from image`'s click: writes the incoming image's own pixel size into
 * `width`/`height` (owner ask 2026-08-14, "sets the width/height to the
 * width/height of the input image with one click"). It lives in the row ABOVE
 * the size fields, which is where the ask puts it and where it reads as a
 * heading for the two numbers it fills in.
 *
 * The size comes from `readIncomingImageSize` -- the same live read the
 * source line uses, so the button is right whenever that line is (and the
 * two can never disagree). EXACT pixels, deliberately not snapped to
 * `multiple_of`: "copy" means copy -- a set `multiple_of` still rounds it
 * for real at execution, exactly as before. (M5, owner report 2026-09-08:
 * a HAND-TYPED size now snaps immediately in the panel too, so this
 * button is the one deliberate exception left where the panel shows a
 * different number than what will actually run -- on purpose, so the
 * wired image's exact pixels are always visible here. `writeSize` below
 * runs under `withMultipleOfSnapSuppressed` so M5's self-snap wrap
 * (`wireMultipleOfSnap`) leaves this specific write alone; ratio-lock
 * still applies, same as always.)
 *
 * Failure is never silent (§6.3): nothing wired and "wired but no decoded
 * image yet" are DIFFERENT toasts, because they need different fixes.
 */
function copyFromImage(node) {
  // 2026-08-28: the walk (`resolveIncomingImageSummary`) may now find
  // SEVERAL differing reachable sizes through a switcher/distributor --
  // "worse than no number" applies to picking one of those just as much
  // as to a wrong pixel count, so this refuses with a message instead of
  // guessing (owner ask: "make copy from image refuse-with-a-message
  // rather than pick one").
  const summary = resolveIncomingImageSummary(node)
  if (summary.kind === 'mixed') {
    const parts = summary.sizes.map((s) => `${s.width} x ${s.height}`).join(', ')
    toast(
      node,
      'warn',
      `The wired sources report different sizes (${parts}) -- copy from image won't guess ` +
        'which one you mean. Wire a single unambiguous source, or set width/height by hand.'
    )
    return
  }
  if (summary.kind !== 'single') {
    // v1.2.0 nested reach: "wired" means a REAL source resolves, not just
    // that the input holds a link -- inside a subgraph the link can run to
    // a subgraph input that nothing feeds outside, and "run the loader
    // once" would send the user after an image that does not exist.
    const slot = imageInputSlot(node)
    const wired =
      slot >= 0 &&
      node.inputs?.[slot]?.link != null &&
      upstreamSources(liveRootOf(node), { node }, slot).length > 0
    toast(
      node,
      'warn',
      wired
        ? "The wired image hasn't loaded yet — run the loader once (or wait for its preview), then try again."
        : 'Wire an image into this node first.'
    )
    return
  }
  const size = { width: summary.width, height: summary.height }
  // Ratio lock wins here too (owner ask 2026-08-28): width kept, height
  // recalculated -- and since the image asked for a SPECIFIC size, say so
  // rather than silently handing back something else. `writeSize` itself
  // performs the identical conform before writing; this second call is
  // only to decide whether the two differ enough to be worth a toast.
  const conformed = conformNodeSizeToRatio(node, size.width, size.height, 'width')
  // M5: this write stays byte-exact even with multiple_of set -- see
  // this function's own doc.
  withMultipleOfSnapSuppressed(node, () => writeSize(node, size.width, size.height))
  if (conformed.width !== size.width || conformed.height !== size.height) {
    toast(
      node,
      'warn',
      `The wired image is ${size.width} x ${size.height}; conformed to the locked ratio -- ` +
        `applied ${conformed.width} x ${conformed.height}.`
    )
  }
  node.graph?.setDirtyCanvas(true, true)
}

/**
 * `rotate`'s click: swaps `width` and `height` (owner ask 2026-10-05), and a
 * locked ratio flips with them -- `16:9` becomes `9:16`, `2.39:1` becomes
 * `1:2.39`; `1:1` and `none` stay as they are. Landscape to portrait in one
 * click, with the lock still agreeing with the numbers.
 *
 * It is a MANUAL edit, so it goes through `writeSize` -- the same write path
 * `copy from image` and a pad drag use -- and the callbacks that path fires do
 * the rest: the active size preset un-selects itself (the numbers shown are
 * what runs), the pad and readout repaint, and a locked ratio conforms the
 * pair to itself. Three choices worth knowing:
 *
 * - The ratio is flipped FIRST, with a bare assignment (no callback): the
 *   ratio widget's own callback would re-derive height from width BEFORE the
 *   swapped pair is written, and the swap would land on the wrong numbers.
 *   `node._epsRatioCommitted` is kept in step, since the callback that
 *   normally maintains it is skipped.
 * - The swap runs under `withMultipleOfSnapSuppressed`, exactly like `copy
 *   from image`: both values were already snapped when they were set, so
 *   swapping them needs no re-snap, and a re-snap would only be able to
 *   change a number the user did not ask to change.
 * - Under a lock the swapped pair is CONFORMED to the flipped lock, width
 *   anchored, like every other write -- because that is what the backend
 *   does at run time (`conform_to_ratio`), and the panel must never show a
 *   different number than the one that runs. So `1000 x 418` at `2.39:1`
 *   rotates to `418 x 999` at `1:2.39`, not an exact `418 x 1000`: 418 wide
 *   at 1:2.39 IS 999 tall. With numbers that divide evenly (the normal case
 *   for the presets: 1024 x 576) it is an exact swap.
 *
 * Nothing to rotate (width == height and no ratio to flip) says so rather than
 * doing nothing silently (§6.3: failure is never silent).
 */
function rotateSize(node) {
  // v0.101.0 scale mode: the row's `rotate` button is disabled (and the
  // row's own click handler refuses a disabled button); this is the guard
  // for any other caller -- the swap would touch numbers the run ignores
  // and must keep, so it is refused outright, no toast, nothing written.
  if (currentScaleState(node).rotate) return
  const widthWidget = widgetByName(node, 'width')
  const heightWidget = widgetByName(node, 'height')
  if (!widthWidget || !heightWidget) return
  const width = Number(widthWidget.value) || 0
  const height = Number(heightWidget.value) || 0
  const ratioWidget = widgetByName(node, RATIO_WIDGET_NAME)
  const ratioNow = currentRatioValue(node)
  const ratioNext = flipRatioValue(ratioNow)
  const flipsRatio = ratioWidget != null && ratioNext !== ratioNow

  if (width === height && !flipsRatio) {
    toast(node, 'info', 'Width and height are already the same -- nothing to rotate.')
    return
  }
  if (flipsRatio) {
    ratioWidget.value = ratioNext
    node._epsRatioCommitted = ratioNext
  }
  withMultipleOfSnapSuppressed(node, () => writeSize(node, height, width))
  node.graph?.setDirtyCanvas(true, true)
}

/**
 * `copy from image | rotate`, side by side in one row ABOVE the size fields
 * (owner asks 2026-08-14 and 2026-10-05). Built with the shared `addButtonRow`
 * (`button_row.js`), which owns the invariants these buttons used to carry by
 * hand: BOTH serialize flags -- `options.serialize` gates the API PROMPT,
 * `widget.serialize` gates the workflow FILE, and they are NOT
 * interchangeable (rig-caught 2026-08-14: with only the latter, every queued
 * prompt carried a phantom `"copy from image": null` input) -- plus the fixed
 * height and hide flags under both renderers.
 *
 * The row sits ABOVE the size fields, a NON-TAIL position. That is normally
 * forbidden (FORMAT.md §8: `widgets_values` restores POSITIONALLY), and the
 * reason is real -- litegraph SERIALIZES by array index, skipping
 * `serialize:false` widgets and leaving a HOLE, but CONFIGURES with a
 * compacted counter that skips them again. Rig-proven 2026-08-14: a leading
 * skipped widget turned [333, 777, ...] into [null, 333, 777, ...] and every
 * value shifted by one on the next load.
 *
 * So the hole is compacted back out on the way to disk (below). The saved
 * `widgets_values` is then byte-identical to what a row-less build writes --
 * and to what the two-separate-buttons build (v1.5.0 and before) wrote, which
 * had the same one leading hole: swapping its two button widgets for this one
 * row changes how many frontend-only widgets exist (and so the hole count in
 * the raw array, none of which survive compaction), but not one saved byte.
 * Old workflows load here AND workflows saved here still load on an older
 * build -- no migration shim, no downgrade hazard. tests/test_resolution_rows_js.py
 * proves both directions against a litegraph serialize/configure model.
 * Chained, never replaced.
 */
function attachCopyRotateRow(node) {
  const row = addButtonRow(node, COPY_ROW_WIDGET_NAME, [
    {
      key: 'copy',
      label: COPY_FROM_IMAGE_LABEL,
      title:
        "Fill width and height with the wired image's own size, in one click. " +
        'The exact pixels are copied; a locked ratio still conforms them.',
      onClick: () => copyFromImage(node)
    },
    {
      key: 'rotate',
      label: ROTATE_LABEL,
      title:
        'Swap width and height. A locked ratio flips too (16:9 becomes 9:16); ' +
        '1:1 and none stay as they are.',
      onClick: () => rotateSize(node)
    }
  ])
  if (!row) return
  node._epsCopyRow = row

  // Move it above the size fields (the non-tail position the doc above
  // explains).
  const index = node.widgets.indexOf(row.widget)
  if (index !== -1) node.widgets.splice(index, 1)
  node.widgets.unshift(row.widget)

  // ...which is why the hole is compacted back out on the way to disk (see
  // above). `i in values` is the point: it is false exactly for the holes a
  // skipped widget leaves, and true for a real stored `null`. Chained, never
  // replaced.
  chainHook(
    node,
    'onSerialize',
    function (info) {
      const values = info?.widgets_values
      if (Array.isArray(values)) {
        info.widgets_values = values.filter((_, i) => i in values)
      }
    },
    { warn, label: 'widgets_values compaction' }
  )
}

export function attach(node) {
  if (node.comfyClass !== NODE_TYPE) return

  node.addProperty(PROP_SHOW_PASSTHROUGH, false, 'boolean')
  node.addProperty(PROP_SHOW_ORIGINAL_SIZE, false, 'boolean')

  installPassthroughVisibility(node)

  chainHook(
    node,
    'onPropertyChanged',
    function (name, value, prevValue) {
      if (name === PROP_SHOW_PASSTHROUGH) {
        applyPassthroughVisibility(this)
      } else if (name === PROP_SHOW_ORIGINAL_SIZE) {
        applyOriginalSizeVisibility(this)
      } else if (name === PROP_SHOW_GRID) {
        applyGridVisibility(this)
      } else if (name === PROP_GRID_MAX) {
        renderGrid(this)
      } else if (name === PROP_PRESETS_ENABLED) {
        applyPresetsPropertyVisibility(this)
      }
    },
    { warn, label: 'property visibility sync' }
  )

  // 2026-07-20 owner ask: hidden BY DEFAULT now (M1 shipped shown-by-
  // default). A freshly created node's just-seeded properties are both
  // `false`, but seeding alone doesn't remove anything — onPropertyChanged
  // only fires on a *change*, and addProperty() is a silent assignment (see
  // file header, "Defaults flipped to OFF"). So apply the hidden state once,
  // explicitly, right here. A RELOADED node gets these same two calls too
  // (harmless — both are idempotent); configure()'s own properties-merge
  // loop runs immediately after and fires onPropertyChanged for every
  // property the saved file actually has, landing on the SAME handler above
  // — the file's saved value always wins last regardless of call order.
  applyPassthroughVisibility(node)
  applyOriginalSizeVisibility(node)

  attachSizeGrid(node)
  attachPresetsUi(node)
  // BEFORE wireRatioLock: M5's width/height self-snap wrap must sit
  // INSIDE ratio-lock's own width/height wrap (installed after it, so it
  // runs first/innermost — file header "chain wrap" idiom) so a locked
  // ratio's finally-block read of the anchor's CURRENT value sees the
  // already-snapped number, not the raw typed one (M5's own doc).
  wireMultipleOfLock(node)
  // After attachPresetsUi: wireRatioLock reuses the presets feature's own
  // `state.applying` guard (withRatioApplyGuard), which only exists once
  // attachPresetsUi has run (fail-soft either way -- see that guard's doc).
  wireRatioLock(node)
  // Last, so the unshift lands above widgets that are all already present.
  attachCopyRotateRow(node)
  // v0.101.0: after EVERY widget this file adds exists (the preset cluster,
  // the pad, the copy | rotate row), since the scale-mode greying reaches
  // all of them; its initial apply also disables `copy from image` on a
  // fresh node, which has nothing wired yet.
  wireScaleMultiplier(node)

  // v0.61.0 (FORMAT.md §6.5): height-first layout stamp + old-save value
  // migration, multi-image converge/reveal. The stamp is set on EVERY node
  // here (fresh saves must carry it); the migration DECISION reads the
  // incoming file inside the wrap below, so pre-stamping cannot skip it.
  node.properties[WIDGET_LAYOUT_PROP] = WIDGET_LAYOUT_CURRENT

  chainHook(
    node,
    'onConnectionsChange',
    function () {
      scheduleImageConverge(this)
    },
    { warn, label: 'image converge (onConnectionsChange)', onOriginalThrow: 'log' }
  )

  // Not chainHook: `fromOldLayout` must be read from `info` BEFORE the original
  // onConfigure runs, which chainHook's call-then-ours order cannot express.
  const originalOnConfigureV61 = node.onConfigure
  node.onConfigure = function (info) {
    // Read BEFORE the original runs -- configure merges info.properties
    // into node.properties, after which the file's absence of the stamp
    // is no longer observable.
    const fromOldLayout = info?.properties?.[WIDGET_LAYOUT_PROP] !== WIDGET_LAYOUT_CURRENT
    const result = originalOnConfigureV61?.apply(this, arguments)
    try {
      if (fromOldLayout) {
        // Old file: widgets_values was saved width-first and restored
        // positionally onto the new height-first widget order -- the two
        // VALUES arrived transposed. Swap them back, by name.
        const widthWidget = widgetByName(this, 'width')
        const heightWidget = widgetByName(this, 'height')
        if (widthWidget && heightWidget) {
          const carried = widthWidget.value
          widthWidget.value = heightWidget.value
          heightWidget.value = carried
        }
      }
      this.properties[WIDGET_LAYOUT_PROP] = WIDGET_LAYOUT_CURRENT
      // Deferred, never inline (floating links are restored only after
      // node.configure returns). Saved wire intent was recorded earlier by
      // beforeConfigureGraph; the deferred converge applies it.
      scheduleImageConverge(this)
    } catch (error) {
      warn('v0.61.0 post-configure migration failed', error)
    }
    return result
  }

  // A FRESH node gets neither configure nor a connection event, so the
  // backend's declared outputs would all stay visible. One deferred
  // converge trims to the base shape; for a reloaded node it coalesces
  // with the converge onConfigure schedules.
  scheduleImageConverge(node)
}
