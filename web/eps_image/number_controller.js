/**
 * @file EPS Value Controller frontend (FORMAT.md section 6.17). The node was
 * "EPS Number Controller" until 2026-12-08; its class id (`EPSNumberController`),
 * this file's name and the `num_N` socket names are unchanged, so saved
 * workflows open as before. Exports the `init()`/`attach(node)` hooks `web/eps_image.js` calls;
 * `attach` no-ops for every node type other than `EPSNumberController`.
 *
 * Owner's ask, verbatim: "It could have any number of outputs. Each output
 * would have a field attached to it where a user could type in a number.
 * This would allow all numerical values for a workflow to be saved in one
 * place, and for those values to all be controlled at the same time with
 * our universal state controller."
 *
 * Contract (backend built in parallel against this exact shape -- frozen,
 * do not deviate): the backend declares `MAX_SLOTS` (16) fixed outputs,
 * `RETURN_NAMES` = `num_1`..`num_16`, every one typed the wildcard `*`.
 * Because `RETURN_NAMES` is a class-level tuple it can never carry a
 * per-instance user name, so THIS file owns naming: each visible socket's
 * `.label` is set from the row's own name field. The one real, serialized
 * widget is `values` -- a hidden STRING holding a JSON OBJECT keyed
 * `num_N`, e.g. `{"num_1": {"name": "steps", "value": 30, "type": "INT"},
 * "num_2": {"name": "cfg", "value": 7.5, "type": "FLOAT"}}`. `name` is a
 * possibly-empty string, `value` a JSON number, `type` one of
 * `"INT"`/`"FLOAT"`/`"BOOLEAN"`/`"*"` (unwired) -- this file writes `type`
 * so the backend can coerce without re-deriving it. A slot with nothing worth
 * remembering (unwired, unnamed, value at the blank default, never
 * disabled) is simply ABSENT from the map -- the same sparse convention
 * `distributor.js`'s `toggles` widget uses, kept minimal on purpose. Two
 * MORE fields, both owner ask (below): `enabled` (bool, default/absent =
 * `true`) and `links` (array of `{"node": <id>, "input": "<name>"}`, the
 * remembered fan-out targets a disabled row detached) plus `owner` (the id
 * of the node that wrote `links`; a paste's copy ignores foreign memory --
 * `ownedRememberedLinks`). The backend never
 * reads either -- `_coerce_slot` only ever looks at `value`/`type` -- so no
 * backend change was needed to add them; the §6.16 state registry's
 * `json_object` kind already covers arbitrary extra keys, which is exactly
 * what lets the Universal State Controller save/recall which rows are on
 * for free.
 *
 * **Per-row enable checkbox (owner ask, verbatim: "each item should also
 * have a checkbox that can be turned off to allow the thing it is
 * connected to to use it's original value").** Rig-verified: ComfyUI has
 * no "pass through, ignore me" execution primitive -- an `ExecutionBlocker`
 * kills the whole downstream branch, the opposite of the ask -- and a
 * target's own widget VALUE is untouched by a link the entire time it is
 * connected (steps=42, wire num_1 into it, steps is still 42 underneath;
 * `targetNode.disconnectInput(slot)` then leaves `inputs[slot].link = null`
 * with that same 42 now live again). So **the only lever is the wire
 * itself**: unchecking a row remembers every current target
 * (`collectOutputTargets`, keyed by `{node id, input NAME}` -- id survives
 * a same-workflow save/reload exactly the way link `origin_id`/`target_id`
 * already have to; name survives the "inputs restore by name" law even if
 * a slot index ever shifts) and detaches them all
 * (`disconnectAllTargets`, one `target.disconnectInput(...)` per
 * remembered link -- the exact rig-verified call). Rechecking replays the
 * remembered list (`reconnectRememberedTargets`, via `node.connect(...)`,
 * the same validated path a manual drag uses -- `wireTypeVeto` still
 * applies), FAILING SOFT per attempt: a target node no longer on the
 * graph, an input that no longer exists, or a slot another link has since
 * claimed are each skipped quietly -- never thrown, never stomping someone
 * else's connection. Dragging a brand-new wire onto a disabled row is
 * unambiguous intent (owner ask 5) and auto-re-enables it
 * (`autoReenableNewlyWiredRows`, run ONLY from the live connection hook --
 * see that function's own docstring for why it must not run from the
 * general sync path). A disabled row's type naturally reverts to `*` once
 * detached (nothing left to derive it from) and recovers on reconnect
 * without any separate "remembered type" bookkeeping -- type adoption
 * already always re-derives from LIVE links. Disabled rows render dimmed
 * (`epsnc-row-disabled`) so the state reads at a glance without needing
 * the checkbox's own state consulted first.
 *
 * **Universal State Controller Apply must re-wire, not just repaint**
 * (owner ask 4). An Apply writes this node's `values` widget directly with
 * nothing else in the loop -- the SAME race the "Universal State
 * Controller compatibility" paragraph below already covers for repainting
 * checkboxes/fields, but flipping `enabled` in the JSON alone changes
 * nothing about the actual graph. `applyEnabledStateToWiring` (run every
 * `syncNode` pass, from every trigger) diffs each row's STORED `enabled`
 * against its LIVE wiring and corrects the graph to match: stored OFF but
 * still wired -> detach (capturing fresh live targets, since whatever
 * `links` the applied JSON carried may be stale); stored ON but not wired
 * -> attempt reconnect from `links`. Idempotent by construction (a row
 * already in agreement is a no-op), which is what lets it run
 * unconditionally on every pass rather than only from a detected external
 * write.
 *
 * **Nested subgraphs (v1.2.0, owner ask 2026-10-03: "Make sure all of the
 * nodes that can control other nodes also looks into nested nodes"; FORMAT.md
 * section 7.10 nested reach).** Two shapes of wire cross a subgraph boundary
 * and the unplug/replug machinery covers both:
 *   (a) a wire INTO a SubgraphNode's input is an ordinary link, in this node's
 *       own graph, to an ordinary node (the SubgraphNode), so
 *       `disconnectInput`/`connect` always worked on it, and the type the row
 *       adopts is that SubgraphNode input's own declared type
 *       (`collectSlotLinkTypes` reads `target.inputs[slot].type`, INT/FLOAT
 *       for a promoted `steps`/`cfg`);
 *   (b) THIS node sitting INSIDE a subgraph with an output wired to that
 *       subgraph's OUTPUT node (link `target_id` -20 -- `SUBGRAPH_OUTPUT_ID`,
 *       a pseudo-node that `getNodeById` never returns). It used to be
 *       skipped silently by all three helpers, so a row switched off still
 *       carried the number out of the subgraph. Now `collectOutputTargets`
 *       remembers it as `{node: -20, input: <the subgraph output's NAME>}`
 *       (the name, never the index or the label: core's `renameOutput` only
 *       rewrites `label`, and `nextUniqueName` keeps names unique, so the name
 *       is the stable identity -- the "inputs restore by name" law again);
 *       `disconnectAllTargets` unplugs it with `SubgraphOutput.disconnect()`,
 *       the call core's own `removeOutput` uses, which also clears the IO
 *       slot's `linkIds` (a bare link-table delete would leave the slot
 *       claiming a link that is gone); `reconnectRememberedTargets` replugs it
 *       with `subgraph.outputs[i].connect(output, node)`, SKIPPING a slot that
 *       already holds a link because core's `connect` REPLACES an existing one
 *       (never stomp). The flattened prompt then has no link for the outer
 *       consumers -- the "downstream uses its own value" meaning the checkbox
 *       promises -- and everything happens inside this node's own graph, so
 *       there is no instance ambiguity however many SubgraphNodes share the
 *       definition. A graph that is not a Subgraph (no `outputs` array, or a
 *       slot without `connect`/`disconnect`) degrades to the old behaviour:
 *       such a link is neither remembered nor touched
 *       (`subgraphOutputSlotOf`).
 *
 * **No canvas drawing, by construction.** Every other hand-drawn EPS
 * control (Switcher's/Distributor's per-row toggles) has to carry a
 * `warnIfVueNodesMode` entry in `web/eps_image.js` because
 * `onDrawForeground`/`onMouseDown` never run under ComfyUI's Vue node
 * renderer (FORMAT.md section 7.5). This node has no on-canvas control at
 * all -- one `addDOMWidget` panel, exactly resolution.js's size-grid /
 * notebook.js's two-pane editor -- so it needs no entry in that set and no
 * escape-hatch toast; DOM widgets render identically in both renderers.
 *
 * **Per-SLOT type adoption, not per-node (the load-bearing difference from
 * `distributor.js`).** Distributor adopts ONE type for the whole node from
 * its single `image` input plus every `out_N` fan-out link combined --
 * `resolveAdoptedType` there is called ONCE per node, over every candidate
 * pooled together. This node has no input at all; each `num_N` output is
 * wired to a DIFFERENT downstream target independently, so `reconcileNode`
 * below calls the SAME pure `resolveAdoptedType` helper ONCE PER VISIBLE
 * SLOT, over that slot's own links only (`collectSlotLinkTypes(node,
 * idx)`). Wire row 1 to KSampler's `steps` -> row 1 alone becomes INT; wire
 * row 2 to `cfg` -> row 2 alone becomes FLOAT; disconnect row 1 -> it alone
 * reverts to `*`. Nothing about one row's wiring ever touches another row's
 * adopted type.
 *
 * **The allowlist must ACTIVELY REFUSE, not just label (rig finding,
 * ComfyUI v0.31.1 against the real frontend + shipped backend).** Every
 * `num_N` output is declared `*`, and litegraph's own `isValidConnection`
 * already accepts anything against a wildcard slot -- confirmed on the rig:
 * with no veto installed, `num_N` connected successfully to
 * `steps`(INT)/`cfg`(FLOAT) **and also** `sampler_name`(COMBO)/
 * `model`(MODEL)/`images`(IMAGE)/`filename_prefix`(STRING), no error, the
 * link just took the target's type. So `ALLOWED_TYPES` (INT, FLOAT and, since
 * 2026-10-25, BOOLEAN) is enforced the same way `distributor.js`'s mechanism
 * 4 enforces its own allowlist: `wireTypeVeto` below installs `node.onConnectOutput`, which
 * `LGraphNode.ts`'s `connectSlots` calls right after `isValidConnection`
 * passes and aborts the connection the instant it returns exactly `false`
 * -- quiet (a toast, no exception) and non-destructive (the link simply
 * never forms). Also confirmed on the rig: KSampler's `seed`/`steps`/
 * `cfg`/`denoise` are already real `node.inputs` entries with a concrete
 * `.type` from the start (`isWidget: true`) -- there is no
 * "convert-widget-to-input" step to special-case; `collectSlotLinkTypes`
 * just reads the target input's live `.type` (falling back to the link's
 * own recorded `.type` for the same restore-ordering reason
 * `distributor.js`'s `collectLinkTypes` documents).
 *
 * **BOOLEAN rows (owner ask, verbatim, 2026-10-25: "For the number controller
 * node it would be useful if one of the options was a boolean. A user would
 * need to input a 0 or 1 but it could hook into boolean inputs that accept
 * true or false.").** `BOOLEAN` joins `ALLOWED_TYPES`, so a row wired into a
 * BOOLEAN socket -- a toggle widget's socket or an optional BOOLEAN input;
 * both are ordinary `node.inputs` entries whose `.type` is `BOOLEAN`, exactly
 * like `steps` is `INT` -- adopts it through the SAME `collectSlotLinkTypes`
 * -> `resolveAdoptedType` -> `jsonTypeFor` chain INT/FLOAT already use; none
 * of the three needed a BOOLEAN special case. Everything BOOLEAN-specific is
 * in a few small pure helpers: `snapToBoolean`/`displayValueFor` (what the
 * box shows), `parseBooleanInput` (what typing means), `kindsOfType`/
 * `wouldMixKinds` (the one-kind-per-row rule) and `stateTextFor` (the
 * true/false hint). Decisions, so nobody re-litigates them:
 *   - **A row is ONE kind.** INT and FLOAT are both "a number" and keep
 *     today's rule (first concrete type wins, a mismatch is only warned
 *     about). BOOLEAN is a different KIND, and `wireTypeVeto` refuses to mix
 *     it with either number type in both directions, with the same quiet
 *     toast-and-`false` refusal as a non-number target. The veto reads the
 *     row's LIVE links, not `output.type`, because `output.type` only narrows
 *     after the deferred reconcile -- so a replug of several remembered
 *     targets (`reconnectRememberedTargets`, which goes through `connect`)
 *     is still guarded in the window where the output is still `*`.
 *   - **Typing is 0 or 1.** `parseBooleanInput` accepts `0`/`1`, then
 *     `true`/`false`, `on`/`off`, `yes`/`no` (case-insensitive) as
 *     conveniences, and snaps any other complete number to 1 (non-zero) or 0
 *     -- the way INT re-snaps a fraction. Anything else (`maybe`, a bare `-`,
 *     an empty box) returns null, so the caller keeps the previous value: the
 *     existing "incomplete input never commits" path, unchanged.
 *   - **Adoption snaps the DISPLAY, not the stored number** (INT's rule): an
 *     untyped row holding `2.5` wired to a BOOLEAN socket shows `1` while
 *     `values` still stores `2.5`, so rewiring it to a FLOAT gets the `2.5`
 *     back. The backend's `value != 0` agrees with the display by
 *     construction. Only a value TYPED into a BOOLEAN row is stored snapped.
 *   - **Display: a plain `1`/`0` box plus a small `true`/`false` word beside
 *     it** (`stateTextFor`), not `1 (true)` inside the box. The box must stay
 *     a number box you can select and retype; text inside it would have to
 *     be parsed back or selected around, and 64px is too narrow for
 *     `0 (false)` anyway. The word sits LEFT of the box, so the value box
 *     and the type badge stay in the same columns as every INT/FLOAT row;
 *     only the (flexible) name field gives up a little width, and only on
 *     BOOLEAN rows (the word is `display: none` everywhere else).
 *   - Link colour needs nothing new: `reconcileNode` already colours every
 *     link by `LGraphCanvas.link_type_colors[type]`, so a BOOLEAN row's links
 *     take the BOOLEAN colour wherever the active palette defines one (and
 *     litegraph's default link colour where it does not -- the same as any
 *     other type without a palette entry).
 * Compatibility (FORMAT.md section 6.17): a BOOLEAN row opened on an older
 * EPS build degrades to an untyped row -- see the backend's module docstring.
 * Shared code: `bypass.js` imports the unplug/replug helpers from this file
 * (none touched here) and `resolveAdoptedType` from `distributor.js`, not
 * from here, so Bypass and Distributor behave exactly as before.
 *
 * **INT rounds half-away-from-zero (backend v-next, rig-verified: 2.5 ->
 * 3).** `Math.round` does NOT do this for negatives (`Math.round(-2.5)` is
 * `-2`, the backend says `-3`) -- `roundHalfAwayFromZero` below matches the
 * backend exactly. The STORED JSON value is left exactly as typed (a
 * user's original `2.5` survives if the row is later rewired to FLOAT or
 * disconnected); only the DISPLAYED number in an INT-adopted row's box is
 * snapped, via `displayValueFor`, so the panel can never show `2.5` while
 * the socket actually sends `3`. This is a pure, idempotent, re-derived-
 * every-render transform of the stored value -- not a second place a
 * number is held -- so it does not conflict with the re-render law below.
 *
 * **No `Outputs` property, unlike `distributor.js`.** Distributor lets the
 * user hand-set a visible-output COUNT via a right-click property, which is
 * why it needs a whole refuse-and-clamp-back-up mechanism (a typed number
 * can disagree with the wiring). This node has no such property: visible
 * row count is ALWAYS the pure derived value
 * `max(highestWiredSlot, highestSlotCarryingNameOrValue) + 1`, clamped
 * `[MIN_SLOTS, MAX_SLOTS]` (`computeVisibleRowCount`) -- there is always
 * exactly one blank spare row at the bottom to type into, and the node
 * grows as it fills. Because the formula itself takes the wired floor,
 * `applyVisibleRowCount` can never be asked to remove a wired slot, so
 * (unlike Distributor) no separate refusal path is needed -- one fewer
 * moving part.
 *
 * **The panel fills the node's available height (owner bug report
 * 2026-09-01: "Increasing the height of the Number Controller node doesn't
 * increase the height of the scrollable area, it just adds unusable grey
 * space to the bottom of the node").** `attachDomWidget` used to report the
 * SAME value from `getMinHeight` and `getMaxHeight` (resolution.js's "exact
 * height" shape, right for a size GRID that must never be free-resizable,
 * wrong here) -- litegraph's `_arrangeWidgets` then had no slack to hand
 * the widget no matter how tall the node was dragged, so a manual drag's
 * extra height became dead grey space below a panel pinned at its old
 * size. Now fill-style, `lora_library/notebook.js`'s/`picker.js`'s
 * identical shape: `getMinHeight` only (the floor -- the panel's own
 * natural height for its CURRENT row count, `panelHeightFor`, can never
 * collapse below that), no `getMaxHeight` (an unset max means "take all
 * remaining space" -- `LGraphNode._arrangeWidgets`'s `distributeSpace()`).
 * `growNodeToFitRows` (called from `renderRows`'s tail, change-gated on the
 * row count actually moving) is the ONLY thing that still writes
 * `node.size` here, and only to grow the node when a NEW row needs more
 * room than it currently has -- always `Math.max` against both the node's
 * CURRENT height and the freshly computed floor, never an absolute
 * overwrite, so a user's own taller drag survives any later row
 * add/remove, keystroke, or rebuild (see that function's own docstring for
 * the compounding-growth bug this must avoid across a `configure()`
 * restore or a Universal State Controller Apply, both of which reset the
 * growth baseline first). Separately, `getMinHeight`'s reported number
 * itself was ALSO undercounting by `2*margin` (`panelHeightFor` below,
 * this pack's documented computedHeight-minus-2*margin gotcha) -- fixed
 * alongside the fill-style change since both bugs live in the same two
 * callbacks.
 *
 * **A live edit must never delete the row out from under the cursor.**
 * Discovered while designing this file, not on the rig: naively re-running
 * `computeVisibleRowCount` on every keystroke means clearing a row's name
 * back to blank (a normal thing to do mid-retype) can make it stop
 * "carrying content" and shrink the panel -- which, if that row happened to
 * be the highest one, would `removeOutput()` the very socket the user's
 * cursor is sitting in. `applyVisibleRowCount` therefore ALSO floors the
 * desired count at whichever row currently has focus
 * (`focusedSlotFloor`), so an in-progress edit always keeps its own row
 * visible regardless of what it currently contains; the floor lifts the
 * moment focus leaves (an `input`'s `blur` handler re-syncs), letting a
 * genuinely abandoned edit shrink the panel back down then.
 *
 * **THE RE-RENDER LAW (owner rule, verbatim: "Just switching between
 * workflows shouldn't ever reset anything in our nodes").** A tab switch /
 * undo / redo / workflow reload tears down and rebuilds every node's DOM
 * widget -- `checkpoint_switcher.js`'s file header traces the exact
 * mechanics: `nodeCreated` (this file's `attach()`) fires again from the
 * fresh node's constructor, BEFORE `configure()` restores `widgets_values`
 * onto it. Three separate guarantees, together, are what make this safe:
 *   1. The `values` widget is the ONLY durable store. `renderRows` always
 *      repaints FROM `state.widget.value` (freshly parsed every call) --
 *      never from a cached JS-side copy of a row's name/value -- so a
 *      rebuilt node's fresh `attach()` call and the later `onConfigure`
 *      call (once `configure()` has actually restored the real JSON) both
 *      converge on the same picture regardless of which ran first. This is
 *      `checkpoint_switcher.js`'s own "whichever of {the fetch, onConfigure}
 *      finishes LAST produces the final render" argument, adapted: here the
 *      two race legs are attach()'s initial paint (covers a value somehow
 *      already on the widget by attach time, e.g. a pasted node's clone)
 *      and the `onConfigure` wrap (covers the ordinary reload case, where
 *      the real value arrives strictly after attach's first paint).
 *   2. `renderRows` NEVER writes to `state.widget` -- reading and rendering
 *      is one direction only; every widget write happens from an explicit
 *      user action (`writeSlotField`, `reconcileNode`'s type-only updates).
 *      A repaint can therefore run any number of times, from any hook, with
 *      no side effect on the stored JSON.
 *   3. Per-FIELD, not per-row, `document.activeElement` guards
 *      (`web/lora_library/notebook.js`'s `populateEditor`'s
 *      `nameMidEdit`/`textMidEdit` pattern, generalized to two independent
 *      inputs per row instead of one field per pane): `renderRows` only
 *      ever writes `row.nameInput.value`/`row.valueInput.value` when that
 *      exact element is NOT the focused one. A rebuild-then-repaint that
 *      lands mid-keystroke therefore never overwrites the field being
 *      typed into, while every OTHER field (including the other one on the
 *      SAME row) still repaints normally.
 * Verified directly, not just argued: `tests/test_number_controller_js.py`
 * simulates a rebuild (a fresh `state`/DOM built against a widget that
 * already carries saved JSON, i.e. `onConfigure` already ran) with a
 * stubbed `document.activeElement` pinned to one row's name input holding
 * unsaved text, and asserts a `renderRows` pass leaves that one input's
 * `.value` untouched while every other field converges on the widget.
 * `values`/`enabled`/`links` all live in the SAME one widget, so the three
 * guarantees above cover the checkbox/remembered-links state exactly as
 * they cover name/value -- there is no separate store for it that could
 * fall out of step across a rebuild.
 *
 * **Universal State Controller compatibility (FORMAT.md section 6.16).**
 * The backend already declares `EPS_STATE_WIDGETS` for `values`
 * (`json_object`, key pattern `^num_\d+$`), so an Apply from that
 * controller writes this node's `values` widget directly
 * (`widget.value = ...; widget.callback?.()`) with nothing else on this
 * node in the loop. FORMAT.md section 6.16's v0.84.0 fix is exactly this
 * situation pack-wide: "the DOM-panel nodes hold their own render state and
 * never re-read a programmatically written widget, so the visible UI
 * stayed stale." `installExternalWriteSubscription` below subscribes ONCE
 * (module-scope guard, shared across every attached node) to `api.js`'s
 * `announceWidgetsChangedExternally`, routing by node identity through a
 * `__epsNcReload` seam stamped on the node at attach time -- this node's
 * own version of every other DOM-panel module's identical fix
 * (checkpoint_switcher.js's `installExternalWriteSubscription`, this
 * pack's established shape for it).
 *
 * **Text rows (owner ask 2026-12-08: "can we change the EPS Number controller
 * to also accept strings").** A row's `value` is a JSON number OR a JSON
 * string, and `type` may also be `"STRING"`. Rules, each in one function:
 *   - `ALLOWED_TYPES` gains `STRING` and `COMBO` (a dropdown input: the
 *     frontend types those inputs `COMBO`, and what they carry is a string).
 *     Both are the `text` KIND, beside `number` (INT, FLOAT) and `boolean`.
 *     A row is one kind (`wouldMixKinds`, refused in `wireTypeVeto`).
 *   - `jsonTypeFor` writes `STRING` for both text types: the backend only
 *     needs to know "send a str".
 *   - `valueFromTyping` is what a keystroke means: a text row stores exactly
 *     what was typed; a number row waits for a complete number, as before; an
 *     UNWIRED row stores a number when the text is one and the text itself
 *     otherwise (an emptied box is the blank row, `0`).
 *   - `valueForAdoptedType` converts the stored value when a row adopts a
 *     type: a number becomes its text (`30` -> `"30"`) for a text socket, and
 *     text that reads as a number becomes that number for a number socket.
 *     Converting HERE, at the edge, is what lets the backend send a text row's
 *     string verbatim, so the box always shows exactly what is sent.
 *   - An unwired row holding text that is not a number cannot be wired into a
 *     number socket, nor text that is not an on/off answer into a BOOLEAN one
 *     (`textCannotFeed`, refused in `wireTypeVeto`).
 *   - A row still holding the blank `0`, wired live into a text socket, takes
 *     that input's current widget text (`targetTextValue`), so wiring alone
 *     never changes what the workflow does. Named or not: naming a row and
 *     then wiring it is the usual order, and a typed `0` cannot be told from
 *     an untouched row (`slotIsOccupied`'s documented trade-off).
 *   - A wired row narrows its socket to ONE type, as it always has (INT or
 *     FLOAT), so litegraph itself refuses a second wire of another type
 *     before `wireTypeVeto` runs: a text row feeds STRING inputs or dropdowns,
 *     not both.
 *   - ComfyUI does NOT check a wired dropdown value against the list (only
 *     literal widget values are validated), so `rowProblem` marks the box and
 *     says so when the text is not one of the wired dropdown's options.
 *
 * **Several values in one row (owner ask 2026-12-28).** `2.0, 4.0` in a number
 * row, or `euler, heun` in a dropdown row, queues the workflow once per value,
 * and every list row is crossed with every other. The box holds the list as
 * the string that was typed; `value_runs.js` reads it and splits the queued
 * prompt into separate jobs (installed from `init()`), so the backend only
 * ever sees single values. This file's part: a number row accepts a list
 * (`valueFromTyping`, `textCannotFeed`, `valueForAdoptedType`), and the
 * hint line counts the runs before you queue (`runsText`). Plain text rows are
 * never split: a comma in a prompt is just a comma. On/off rows take one value.
 *
 * Fail-soft throughout (FORMAT.md section 7/8): `parseValues` never throws
 * on a malformed `values` string -- it degrades to `{}`, which
 * `computeVisibleRowCount` turns into exactly one blank spare row, never an
 * exception and never zero rows. `attach()` and every hook it installs are
 * wrapped in try/catch -> `console.warn`.
 */

import { app } from '../../../scripts/app.js'
import { api } from '../../../scripts/api.js'
import { SUBGRAPH_OUTPUT_ID, loggerFor, showToast, subscribeWidgetsChangedExternally } from '../lora_library/api.js'
import { chainHook, el, findWidget, installMinWidth, linkById, nodeClassOf } from '../lora_library/panel_helpers.js'
import { queueEachCombination, splitChoices, splitNumbers, valuesOfRow } from './value_runs.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const CLASS_ID = 'EPSNumberController'
const PREFIX = '[eps_image:number_controller]'
const { warn } = loggerFor(PREFIX)
const NODE_TITLE = 'EPS Value Controller'

/** The one real, serialized widget (module docstring). */
export const VALUES_WIDGET_NAME = 'values'

/** Backend's fixed `RETURN_NAMES` ceiling/floor -- see nodes_number_controller.py's
 * own `MAX_SLOTS`; the two must agree (mirrors distributor.js's
 * `test_frontend_ceiling_matches_backend` precedent). */
export const MAX_SLOTS = 16
export const MIN_SLOTS = 1

/** Litegraph's own "matches anything" wildcard, and this node's own
 * unwired-slot JSON type. */
export const WILDCARD = '*'

/** The concrete types a row may adopt (owner: "one type per node, just do
 * text for now" was Distributor's call for images/text; the owner's
 * equivalent instruction here is numbers only -- plus, since 2026-10-25,
 * on/off switches: see the module docstring's BOOLEAN paragraph). Enforced
 * by `wireTypeVeto` below -- see module docstring's rig-finding paragraph
 * for why this must be an active refusal, not just a label. INT and FLOAT
 * are one KIND ("number"), BOOLEAN another; `wouldMixKinds` is the rule
 * that keeps a row to one kind. */
export const ALLOWED_TYPES = ['INT', 'FLOAT', 'BOOLEAN', 'STRING', 'COMBO']

/** The row type tag written into `values` for a text row (wired into a
 * `STRING` or a `COMBO` socket) -- module docstring's "Text rows" paragraph. */
export const TEXT_TYPE = 'STRING'

/** The ComfyUI type name of an on/off socket (a toggle widget's input, or an
 * optional BOOLEAN input) -- and the row type tag written into `values`. */
export const BOOLEAN_TYPE = 'BOOLEAN'

/** `num_${n}` -- the backend's RETURN_NAMES naming rule. Exported for
 * tests, mirrors distributor.js's `outputName`. */
export function slotName(n) {
  return `num_${n}`
}

const OUTPUT_NAME_RE = /^num_(\d+)$/

/** litegraph's `NodeSlotType.OUTPUT` -- the `type` argument of an output-side
 * `onConnectionsChange` (a plain number here: the enum is not a stable
 * public import, bypass.js's `HOLLOW_CIRCLE_SHAPE` precedent). */
const NODE_SLOT_OUTPUT = 2

/** Inverse of slotName(): the slot number for a name matching `num_<N>`, or
 * null for anything else. Exported for tests. */
export function parseSlotNumber(name) {
  const match = typeof name === 'string' ? OUTPUT_NAME_RE.exec(name) : null
  return match ? Number(match[1]) : null
}

/** DOM widget name/type for `addDOMWidget` -- notebook.js's/checkpoint_switcher.js's
 * own `WIDGET_NAME`/`WIDGET_TYPE` twin. */
const PANEL_WIDGET_NAME = 'eps_nc_panel'
const PANEL_WIDGET_TYPE = 'eps_number_controller_panel'

/** Width floor (FORMAT.md section 7.2's house rule) -- wide enough for the
 * enable checkbox, a name field, a value field, and a type badge without
 * wrapping at the platform's default UI font. */
export const MIN_NODE_WIDTH = 290

/** Panel height constants -- `panelContentHeight`/`panelHeightFor` below.
 * `ROW_HEIGHT` doubles as the per-row growth quantum `growNodeToFitRows`
 * uses to grow/shrink the NODE when a row appears/disappears. */
const HINT_HEIGHT = 20
const ROW_HEIGHT = 26
const PANEL_PADDING = 10

/** `BaseDOMWidgetImpl.DEFAULT_MARGIN` on the installed frontend -- only
 * used when a widget instance doesn't expose its own `margin`.
 * resolution.js's/sets.js's identical fallback constant, copied verbatim
 * (each `eps_image/*.js` module keeps its own copy). */
const DOM_WIDGET_MARGIN_FALLBACK = 10

/** Nodes we've already wired, guarding against a double `nodeCreated`
 * (distributor.js's/switcher.js's identical guard). */
const attachedNodes = new WeakSet()

// ---------------------------------------------------------------------------
// Pure helpers -- exported so tests/test_number_controller_js.py can drive
// the values-map/row-count/type-adoption contract under Node without a
// litegraph node stub. No node/ctx/DOM in any of these signatures.
// ---------------------------------------------------------------------------

/**
 * Parses the `values` widget's raw string into a plain object. Never
 * throws -- a malformed value (never expected from this file's own writes,
 * but a hand-edited workflow is always possible) degrades to "no rows have
 * content", matching distributor.js's `parseToggles` fallback shape
 * exactly (module docstring's fail-soft law). Exported for tests.
 */
export function parseValues(rawValue) {
  try {
    const parsed = JSON.parse(rawValue || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    return {}
  }
}

/** Inverse of parseValues() -- exported so the round-trip is itself a
 * driveable, pure test rather than an assumption. */
export function serializeValues(map) {
  return JSON.stringify(map || {})
}

/**
 * Whether *entry* (one `values[num_N]` record, or undefined) is worth
 * keeping a row visible for on its own -- a non-empty `name`, a `value`
 * that differs from the blank-row default of `0`, OR the row being
 * explicitly DISABLED (`enabled === false`, the checkbox row-enable
 * feature -- module docstring). This is the literal meaning of the
 * contract's "highest slot carrying a name or a value", extended by one
 * case: a deliberately unchecked row is meaningful state (it carries
 * remembered links to restore on re-check) even when its name/value are
 * still blank, so it must not silently vanish from the map/panel the
 * moment it stops being wired. (Documented trade-off, unchanged from
 * before: a deliberately-typed `0` with no name and nothing disabled reads
 * the same as never having typed anything -- accepted for a "just a plain
 * number box" node with no separate touched/blank flag.) Exported for
 * tests.
 */
export function slotCarriesContent(entry) {
  if (!entry || typeof entry !== 'object') return false
  return entry.enabled === false || slotIsOccupied(entry)
}

/**
 * Whether a row is OCCUPIED -- the user has actually put something in it (a
 * name or a non-zero number). Deliberately NOT `slotCarriesContent()`: that
 * one answers "keep this entry in `values`" and folds in a disabled row, so
 * an off-state survives a reload. THIS one answers "does a spare row need to
 * exist below it", and the two must not be the same question.
 *
 * Conflating them was owner-visible (report 2026-09-08, reproduced on the
 * rig): the blank spare row at the bottom became "content" the instant it
 * was unchecked, the grow rule appended a FRESH spare below it, unchecking
 * that appended another -- one new row per click, filling `values` with junk
 * `{name:'', value:0, enabled:false}` entries. A blank row IS the spare
 * whether it is ticked or not, so it must never earn another one.
 */
export function slotIsOccupied(entry) {
  if (!entry || typeof entry !== 'object') return false
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  if (name !== '') return true
  const value = normalizeStoredValue(entry.value)
  return value !== 0 && value !== ''
}

/**
 * A row's stored `value` as this file trusts it: a finite number or a string
 * as-is, and the blank row's `0` for anything else (missing, `null`, a bool,
 * `NaN`, an object from a hand-edited workflow). Exported for tests.
 */
export function normalizeStoredValue(raw) {
  if (typeof raw === 'string') return raw
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
}

/**
 * Whether a row reads as enabled: enabled unless *entry* explicitly records
 * the literal boolean `false` -- distributor.js's `isSlotEnabled`
 * (`!== false`, not `!== false && 'enabled' in entry`) applied to this
 * node's own per-row checkbox, so any other value (`true`, `0`, `null`,
 * missing) still reads as ON. Absent means ON, matching "Default ON for a
 * new row" (owner ask). Exported for tests.
 */
export function isRowEnabled(entry) {
  return entry?.enabled !== false
}

/**
 * Sanitizes a `values[num_N].links` value -- the remembered fan-out targets
 * a checkbox-off row detached, restored on re-check. Never throws: not an
 * array degrades to `[]`; each item must be a plain object with a
 * non-empty string `input` (the target's input NAME -- inputs restore by
 * name, module docstring) and a `node` id that is a number or string
 * (litegraph node ids are numeric, but a hand-edited/foreign workflow could
 * plausibly stringify one); anything else is dropped, one bad item never
 * poisoning its neighbours. `-20` (`SUBGRAPH_OUTPUT_ID`, v1.2.0) is an
 * ordinary number here: a wire to the owning subgraph's output node is
 * remembered as `{node: -20, input: <subgraph output name>}` (module
 * docstring, nested paragraph) and sanitises like any other target.
 * Exported for tests.
 */
export function normalizeRememberedLinks(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const nodeId = item.node
    const input = item.input
    if (typeof input !== 'string' || input === '') continue
    if (typeof nodeId !== 'number' && typeof nodeId !== 'string') continue
    out.push({ node: nodeId, input })
  }
  return out
}

/**
 * Whether a `configure(info)` call is configuring a COPY of a node rather
 * than restoring one. A remembered-target memory (this file's rows,
 * bypass.js's `links`, switcher.js's `EPSSwitcher.unplugged`) names targets
 * by node id, and an id means something only inside the graph it was
 * recorded in -- so the memory belongs to ONE node, and a copy is another
 * node. litegraph configures a copy without a real id: a paste
 * (`_deserializeItems`) sets `info.id = -1` and configures the node AFTER
 * `graph.add` already gave it its new id, and `LGraphNode.clone()` (Ctrl+C
 * / Alt-drag ghosts, which may never join a graph) sets `data.id =
 * undefined`. A workflow load, undo/redo, tab switch, Save As, Duplicate
 * and convert-to-subgraph all configure each node with its saved id. So the
 * decision can only be taken here, in configure, never at replug time (the
 * id is no longer informative by then). Each memory's `onConfigure` wrap
 * calls this and drops what it remembers.
 */
export function configuredAsCopy(info) {
  return info?.id == null || String(info.id) === '-1'
}

/**
 * The graph identity a remembered-target memory is valid in -- the second
 * half of `configuredAsCopy`'s rule, for nodes that live in a SUBGRAPH. A
 * subgraph's interior is configured with REAL node ids even when it is a
 * paste (`_deserializeItems` creates the definition and calls
 * `subgraph.configure(info)`), after `remapClipboardSubgraphNodeIds` renumbered
 * the ids that collided with the destination workflow -- and it does not touch
 * widget values or properties, so a remembered target id can come to name an
 * unrelated interior node while `owner` still matches. What does change on a
 * paste is the definition's UUID (`subgraphInfo.id = createUuidv4()`); a
 * workflow load, undo, tab switch, Save As and Duplicate keep it (they change
 * only the ROOT workflow id). So a memory written inside a subgraph carries
 * that UUID (`graph`) and is foreign anywhere else. In the ROOT graph there
 * is nothing to compare (the root id changes on Save As / Duplicate while the
 * memory stays valid; a root paste is `configuredAsCopy`'s case), so a root
 * node writes no `graph`. Returns undefined in the root graph or off-graph.
 */
export function subgraphIdOf(node) {
  const graph = node?.graph
  return graph && graph.isRootGraph === false ? graph.id : undefined
}

/** The stamp every remembered-target memory is written with: the writing
 * node's id, plus its subgraph's UUID when it lives in one. */
export function memoryStamp(node) {
  const graph = subgraphIdOf(node)
  return graph === undefined ? { owner: node.id } : { owner: node.id, graph }
}

/** The stamp fields cleared when a memory is forgotten (spread into a patch). */
export const FORGOTTEN = { owner: undefined, graph: undefined, links: undefined }

/**
 * Whether the stored *stamp* (`{owner, graph}`, as `memoryStamp` wrote it)
 * was written by a different node, or by this node in a different subgraph.
 * A stamp without `owner` is not foreign here: the caller decides whether
 * unstamped (older) memory is trusted. Without `graph` (written in the root
 * graph, or before the stamp existed) a node now in a subgraph is accepted --
 * convert-to-subgraph keeps node ids, so that memory is still valid -- and
 * its `onConfigure` re-stamps it for that subgraph.
 */
export function isForeignStamp(stamp, node) {
  if (stamp?.owner == null) return false
  if (node?.id == null || String(stamp.owner) !== String(node.id)) return true
  const here = subgraphIdOf(node)
  return here !== undefined && stamp.graph != null && stamp.graph !== here
}

/** Re-writes every row's remembered targets for this node as it is configured:
 * a COPY forgets them, anything else keeps what is still its own, re-stamped
 * for the graph it now sits in (foreign memory goes; older memory is stamped).
 * Leaves the rows' own enabled/name/value alone. Writes `widget.value`
 * directly, as configure itself does -- no callback. */
function restampRememberedLinks(node, asCopy) {
  const widget = findWidget(node, VALUES_WIDGET_NAME)
  if (!widget) return
  const map = parseValues(widget.value)
  for (const entry of Object.values(map)) {
    if (!entry || (entry.links === undefined && entry.owner === undefined)) continue
    const links = asCopy ? [] : ownedRememberedLinks(entry, node)
    delete entry.owner
    delete entry.graph
    delete entry.links
    if (links.length > 0) Object.assign(entry, memoryStamp(node), { links })
  }
  const json = serializeValues(map)
  if (json !== widget.value) widget.value = json
}

/**
 * The remembered links of one row's stored *entry* that belong to *node*.
 * The memory rides in the `values` widget, which a paste copies verbatim, so
 * it carries the id of the node that wrote it (`owner`, a sibling of
 * `links` in the row entry) and the subgraph it was written in (`graph`,
 * only inside a subgraph -- `subgraphIdOf`), and a node that differs in
 * either ignores it -- the same rule as bypass.js's `parseMemory` and
 * switcher.js's `parseUnplugMemory` (`isForeignStamp`). Without it a pasted copy,
 * ticked on, wires itself into the ORIGINAL's consumers and the original
 * later finds them taken and forgets its memory. MIGRATION: memory saved
 * before the stamp existed has no `owner`; it is adopted by the first node
 * that reads it (`reconcileNode`, which runs on every sync pass, re-writes it
 * with that node's id), so the node that saved it keeps working. Exported
 * for tests.
 */
export function ownedRememberedLinks(entry, node) {
  const links = normalizeRememberedLinks(entry?.links)
  if (links.length === 0) return links
  return isForeignStamp(entry, node) ? [] : links
}

/**
 * The visible row count: `max(highestWiredIndex, highest slot carrying
 * content) + 1`, clamped `[MIN_SLOTS, MAX_SLOTS]` -- there is always
 * exactly one blank spare row at the bottom to type into, and the node
 * grows as it fills (module docstring). Because the wired index is one of
 * the two terms taken the MAX over, this can never fall below
 * `highestWiredIndex` -- the "never shrink below a wired slot" rule holds
 * by construction, with no separate refusal path needed (contrast
 * distributor.js's `clampVisibleCount`, which needs one because it also has
 * to satisfy a user-typed property). *highestWiredIndex* of `0`/`null`/
 * non-finite means "nothing wired". Pure; exported for tests -- this is the
 * function the real `applyVisibleRowCount` (node-bound, adds a focus floor
 * on top -- module docstring) actually calls.
 */
export function computeVisibleRowCount(valuesMap, highestWiredIndex) {
  let highestContent = 0
  if (valuesMap && typeof valuesMap === 'object') {
    for (const key of Object.keys(valuesMap)) {
      const n = parseSlotNumber(key)
      if (n == null) continue
      if (slotIsOccupied(valuesMap[key])) highestContent = Math.max(highestContent, n)
    }
  }
  const wiredRaw = Number(highestWiredIndex)
  const wired = Number.isFinite(wiredRaw) ? Math.max(0, Math.round(wiredRaw)) : 0
  const highest = Math.max(wired, highestContent)
  return Math.min(MAX_SLOTS, Math.max(MIN_SLOTS, highest + 1))
}

/** Display label for a row given its user-typed *name* -- falls back to
 * `num_N` when unnamed (blank/whitespace-only), exactly like the socket's
 * own `.label` (contract: "every row carries a name" but naming is
 * optional per-row). Exported for tests. */
export function labelForSlot(name, n) {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return trimmed || slotName(n)
}

/**
 * Lenient numeric parse for the value input's live `input` event: `null`
 * for anything not a complete, finite number (empty string, a bare `-`, a
 * trailing `.`, `NaN`/`Infinity` spellings) so the caller knows NOT to
 * commit yet -- module docstring's "never clobber mid-edit" reasoning
 * applied to values, not just focus: an incomplete number must not
 * overwrite the last COMPLETE one a user typed. Exported for tests.
 */
export function parseNumericInput(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/**
 * What typing *text* into a row's value box stores, given the row's current
 * *jsonType* -- or `undefined` for "do not commit yet" (module docstring's
 * "Text rows" paragraph). A text row keeps exactly what was typed, the empty
 * string included. A number row waits for a complete number, so a mid-typing
 * `-` never overwrites the last good one; a comma list of numbers is kept as
 * typed. An unwired row has no socket to
 * obey: text that reads as a number is that number, an emptied box is the
 * blank row's `0`, and anything else is kept as text. Pure; exported for
 * tests.
 */
export function valueFromTyping(text, jsonType) {
  if (typeof text !== 'string') return undefined
  if (jsonType === TEXT_TYPE) return text
  if (jsonType === BOOLEAN_TYPE) return parseBooleanInput(text) ?? undefined
  const n = parseNumericInput(text)
  if (n !== null) return n
  if (splitNumbers(text)) return text
  if (jsonType !== WILDCARD) return undefined
  return text.trim() === '' ? 0 : text
}

/**
 * Which of `valueFromTyping`'s three rules a keystroke in a row follows --
 * `TEXT_TYPE`, a number type, or the wildcard -- given the row's stored
 * *entry* and the type its live links resolved to (*liveType*). The stored
 * tag decides when it is concrete. Two rows have no concrete tag and still
 * are not free: one wired into a number-only union such as `INT,FLOAT`
 * (stored as `*` because it is neither one) stays a number row, and an
 * UNTICKED row holding text stays a text row, so `007` is not turned into
 * `7` before the tick plugs it back into its text input. Pure; exported for
 * tests.
 */
export function typingTypeFor(entry, liveType) {
  const stored = storedJsonType(entry)
  if (stored !== WILDCARD) return stored
  const kinds = kindsOfType(liveType)
  if (kinds.length === 1 && kinds[0] === 'number') return 'FLOAT'
  if (kinds.length === 1 && kinds[0] === 'boolean') return BOOLEAN_TYPE
  if (entry?.enabled === false && typeof entry.value === 'string') return TEXT_TYPE
  return WILDCARD
}

/**
 * The stored value a row should hold once it has adopted *jsonType* (module
 * docstring's "Text rows" paragraph): a number becomes its text for a text
 * row; text that reads as a number (or is blank) becomes that number for a
 * number row, and so does a comma list with only one number in it (`2.0,`).
 * Everything else is returned unchanged -- text that is not a
 * number stays as it is on a number row, where `rowProblem` reports it and
 * the backend sends `0`. Pure; exported for tests.
 */
export function valueForAdoptedType(value, jsonType) {
  if (jsonType === TEXT_TYPE) return typeof value === 'number' ? String(value) : value
  if ((jsonType === 'INT' || jsonType === 'FLOAT') && typeof value === 'string') {
    if (value.trim() === '') return 0
    const list = splitNumbers(value)
    const n = list?.length === 1 ? list[0] : parseNumericInput(value)
    return n === null ? value : n
  }
  if (jsonType === BOOLEAN_TYPE && typeof value === 'string') {
    if (value.trim() === '') return 0
    return parseBooleanInput(value) ?? value
  }
  return value
}

/**
 * Whether a row holding *value* has nothing to send to a socket of *kinds*
 * (`kindsOfType`'s answer): text that is not a number, or a comma list of numbers, for a number socket,
 * text that is not an on/off answer for a BOOLEAN one. Blank text and
 * numbers always can. Pure; exported for tests.
 */
export function textCannotFeed(value, kinds) {
  if (typeof value !== 'string' || value.trim() === '' || kinds.length !== 1) return false
  if (kinds[0] === 'number') return parseNumericInput(value) === null && !splitNumbers(value)
  if (kinds[0] === 'boolean') return parseBooleanInput(value) === null
  return false
}

/**
 * Rounds half-away-from-zero, matching the backend's INT coercion exactly
 * (rig-verified: `2.5 -> 3`). `Math.round` alone disagrees on negatives
 * (`Math.round(-2.5) === -2`, backend says `-3`) -- module docstring.
 * Exported for tests.
 */
export function roundHalfAwayFromZero(value) {
  return Math.sign(value) * Math.round(Math.abs(value))
}

/**
 * The on/off snap: `1` for any finite non-zero number, `0` for zero and for
 * anything that is not a finite number (NaN, Infinity, a string, null). The
 * backend's BOOLEAN coercion is `value != 0` over the same finite numbers, so
 * the box and the socket cannot disagree -- the way
 * `roundHalfAwayFromZero` mirrors the backend's INT rounding. Pure; exported
 * for tests.
 */
export function snapToBoolean(value) {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0 ? 1 : 0
}

/**
 * The number to SHOW in a typed row's box -- the stored *value* unchanged for
 * FLOAT/unwired rows, snapped via `roundHalfAwayFromZero` for an INT-adopted
 * one, and snapped to `1`/`0` for a BOOLEAN-adopted one, so the panel can
 * never display `2.5` while the socket actually sends `3` (or `true`) --
 * module docstring. Pure and re-derived on every render -- the STORED JSON
 * value is never mutated by this. Exported for tests.
 */
export function displayValueFor(value, jsonType) {
  const n = normalizeStoredValue(value)
  if (typeof n === 'string') {
    const list = jsonType === 'INT' ? splitNumbers(n) : null
    return list ? list.map(roundHalfAwayFromZero).join(', ') : n // text is shown as stored
  }
  if (jsonType === BOOLEAN_TYPE) return snapToBoolean(n)
  return jsonType === 'INT' ? roundHalfAwayFromZero(n) : n
}

/** Words a BOOLEAN row's box accepts besides numbers (2026-10-25), all
 * case-insensitive. A Map, not an object literal: a typed word such as
 * `constructor` must not find anything on `Object.prototype`. */
const BOOLEAN_WORDS = new Map([
  ['true', 1],
  ['false', 0],
  ['on', 1],
  ['off', 0],
  ['yes', 1],
  ['no', 0]
])

/**
 * What typing *text* means in a BOOLEAN row's box: `1` (on) or `0` (off), or
 * `null` when the text is not (yet) a complete answer and the caller must
 * keep the previous value -- the same contract as `parseNumericInput`, which
 * decides everything that is not a word. Owner (2026-10-25): "A user would
 * need to input a 0 or 1"; the words are conveniences. Any other COMPLETE
 * number snaps (`2.5`, `-1`, `1e3` -> 1; `0.0`, `-0` -> 0), the way an INT
 * row re-snaps a fraction. A half-typed word (`tr`, `o`) is junk until it is
 * a whole word, so it returns null instead of clobbering the committed
 * value mid-keystroke. Pure; exported for tests.
 */
export function parseBooleanInput(text) {
  if (typeof text === 'string') {
    const word = BOOLEAN_WORDS.get(text.trim().toLowerCase())
    if (word !== undefined) return word
  }
  const n = parseNumericInput(text)
  return n === null ? null : snapToBoolean(n)
}

/** The `true`/`false` word shown beside a BOOLEAN row's box (module docstring:
 * why a word beside a plain box, not text inside it). *shownValue* is the
 * already-snapped `displayValueFor` result. Empty string for every other row
 * type, which is what keeps the word out of INT/FLOAT/untyped rows entirely.
 * Pure; exported for tests. */
export function stateTextFor(jsonType, shownValue) {
  if (jsonType !== BOOLEAN_TYPE) return ''
  return shownValue ? 'true' : 'false'
}

/** The row type tag to TRUST in a stored entry: exactly one of
 * `ALLOWED_TYPES`, else the wildcard. Exact-match on purpose (not
 * `jsonTypeFor`, which upper-cases): the backend only recognises the literal
 * tags, so a hand-edited lowercase `"int"` is untyped THERE and must not be
 * painted as typed HERE. Pure; exported for tests. */
export function storedJsonType(entry) {
  const type = entry?.type
  return type === 'INT' || type === 'FLOAT' || type === BOOLEAN_TYPE || type === TEXT_TYPE ? type : WILDCARD
}

// ---------------------------------------------------------------------------
// Type adoption -- pure helpers. No node/graph/DOM in any signature, so
// tests/test_number_controller_js.py drives these directly. Structurally
// identical to distributor.js's own mechanism-4 helpers (same algorithm),
// duplicated rather than imported -- "each eps_image/*.js module keeps its
// own copy" (distributor.js's file header states this house rule
// explicitly for its own verbatim-copied helpers).
// ---------------------------------------------------------------------------

/** Litegraph's own "matches anything" set -- mirrors `isValidConnection`'s
 * generic check. Not exported: an internal detail of the type-adoption
 * helpers, not part of the tested contract (distributor.js's identical
 * choice for its own `isGenericSlotType`). */
function isGenericSlotType(type) {
  return type === '' || type === '*' || type === 0 || type === null || type === undefined
}

/**
 * Whether *type* is compatible with `ALLOWED_TYPES`: true for litegraph's
 * generic forms, true when any comma-separated member of *type*
 * (case-insensitive) is `INT`, `FLOAT` or `BOOLEAN`, else false. This is the
 * function `wireTypeVeto` actually calls to decide whether to abort a
 * connection -- see module docstring's rig-finding paragraph for why that
 * veto has to exist at all. Exported for tests.
 */
export function isAllowedType(type) {
  if (isGenericSlotType(type)) return true
  const members = String(socketTypeOf(type)).split(',')
  return members.some((member) => ALLOWED_TYPES.includes(member.trim().toUpperCase()))
}

/** A socket type as this file compares it: a dropdown input's type is the
 * string `COMBO` on current frontends and was the ARRAY of its options on
 * older ones (and in links they saved) -- both read as `COMBO`. */
function socketTypeOf(type) {
  return Array.isArray(type) ? 'COMBO' : type
}


/** Which KIND each allowed concrete type belongs to. INT and FLOAT are one
 * kind -- today's rule lets a row feed both (first wins, a mismatch is only
 * warned about) and that is unchanged; BOOLEAN is the other. A Map so a
 * hostile type string can never hit `Object.prototype`. */
const KIND_OF_TYPE = new Map([
  ['INT', 'number'],
  ['FLOAT', 'number'],
  [BOOLEAN_TYPE, 'boolean'],
  ['STRING', 'text'],
  ['COMBO', 'text']
])

/**
 * The kinds (`'number'`, `'boolean'`; sorted) a socket of *type* can carry:
 * one entry per distinct kind among its comma-separated, case-insensitive
 * members, and `[]` for litegraph's generic forms and for any type this node
 * does not carry at all (that case is `isAllowedType`'s to refuse, not
 * ours). A union such as `INT,BOOLEAN` carries both kinds. Pure; exported
 * for tests.
 */
export function kindsOfType(type) {
  if (isGenericSlotType(type)) return []
  const kinds = new Set()
  for (const member of String(socketTypeOf(type)).split(',')) {
    const kind = KIND_OF_TYPE.get(member.trim().toUpperCase())
    if (kind) kinds.add(kind)
  }
  return [...kinds].sort()
}

/**
 * Whether wiring a row that already feeds *carriedType* (the type its live
 * links resolved to) into a socket of *incomingType* would put two KINDS on
 * one row -- the owner-decided rule (2026-10-25) that a row is ONE kind, so a
 * number and an on/off switch can never share it. INT with FLOAT is the same
 * kind and so never conflicts (today's behaviour, deliberately unchanged).
 * True only when both sides are definitely known and share NO kind: an
 * unwired row (`*`), a socket that accepts the row's kind as one member of a
 * union, or a type this node does not carry all answer false. Pure; exported
 * for tests.
 */
export function wouldMixKinds(carriedType, incomingType) {
  const have = kindsOfType(carriedType)
  const want = kindsOfType(incomingType)
  if (have.length === 0 || want.length === 0) return false
  return !want.some((kind) => have.includes(kind))
}

/** Plain-words name for what *type* is, for the refusal toast. */
function describeKind(type) {
  const kinds = kindsOfType(type)
  const name = String(socketTypeOf(type)).toUpperCase()
  if (kinds.length === 1 && kinds[0] === 'boolean') return 'an on/off (BOOLEAN) input'
  if (kinds.length === 1 && kinds[0] === 'text') {
    return name === 'COMBO' ? 'a dropdown (COMBO) input' : `a text (${name}) input`
  }
  return `a number (${name}) input`
}

/**
 * The toast text for a refused kind mix, same quiet style as the
 * not-a-number refusal. Pure; exported for tests.
 */
export function mixRefusalMessage(carriedType, incomingType) {
  return (
    `${NODE_TITLE}: a row is one kind -- this one already feeds ${describeKind(carriedType)}, ` +
    `so it can't also feed ${describeKind(incomingType)}. Use another row.`
  )
}

/**
 * The type one slot should adopt, given every currently-relevant candidate
 * type for THAT SLOT alone (module docstring's per-slot-not-per-node
 * paragraph -- the caller, `collectSlotLinkTypes`, only ever gathers one
 * output's own links). Generic entries are ignored; returns the first
 * CONCRETE type encountered, or the wildcard if none is concrete. `mixed`
 * is true when more than one DISTINCT concrete type is present (multiple
 * links off the same slot disagreeing) -- warned about, never acted on by
 * disconnecting anything. Pure; exported for tests.
 */
export function resolveAdoptedType(candidates) {
  const distinct = []
  for (const candidate of candidates) {
    if (isGenericSlotType(candidate)) continue
    const value = String(socketTypeOf(candidate))
    if (!distinct.includes(value)) distinct.push(value)
  }
  if (distinct.length === 0) return { type: WILDCARD, mixed: false }
  return { type: distinct[0], mixed: distinct.length > 1 }
}

/**
 * Maps an adopted type (from `resolveAdoptedType`, which is NOT restricted
 * to `ALLOWED_TYPES` on its own -- it just picks the first concrete
 * candidate) down to exactly what the wire contract allows in the JSON:
 * `'INT'`/`'FLOAT'`/`'BOOLEAN'`, or `'*'` for the wildcard AND for any
 * foreign concrete type that should never reach here in practice (the veto
 * blocks it at connect time) but is defended against anyway -- a
 * hand-edited workflow can always produce a link this file never approved.
 * Exported for tests.
 */
export function jsonTypeFor(adoptedType) {
  if (isGenericSlotType(adoptedType)) return WILDCARD
  const upper = String(socketTypeOf(adoptedType)).toUpperCase()
  if (KIND_OF_TYPE.get(upper) === 'text') return TEXT_TYPE
  return ALLOWED_TYPES.includes(upper) ? upper : WILDCARD
}

/** Short badge text for a row's type indicator -- `'INT'`/`'FLOAT'` as-is,
 * `'BOOL'` for BOOLEAN (the badge is 36px wide; `BOOLEAN` does not fit),
 * `'any'` for the wildcard (lowercase, matching distributor.js's own `'any'`
 * label for its unwired `image` input). Exported for tests. */
export function typeBadgeFor(jsonType) {
  if (jsonType === BOOLEAN_TYPE) return 'BOOL'
  if (jsonType === TEXT_TYPE) return 'TEXT'
  return jsonType === 'INT' || jsonType === 'FLOAT' ? jsonType : 'any'
}

// ---------------------------------------------------------------------------
// Node / widget lookups (`nodeClassOf` / `findWidget` / `linkById` are
// imported from panel_helpers.js).
// ---------------------------------------------------------------------------

function outputIndexByName(node, name) {
  return (node.outputs || []).findIndex((output) => output?.name === name)
}

/** The colour to paint a link carrying *type* -- Reroute's own rule
 * (distributor.js's mechanism 4): `LGraphCanvas.link_type_colors[type]`, or
 * `undefined` for the wildcard (falls back to litegraph's default link
 * colour). Guarded: `LGraphCanvas` may not be a global on every fork. */
function linkColorFor(type) {
  if (typeof LGraphCanvas === 'undefined') return undefined
  return LGraphCanvas.link_type_colors?.[type]
}

/**
 * Whether *output* currently carries a real link -- checks BOTH `.links`
 * (settled) and `._floatingLinks` (a link mid-drag, not yet dropped),
 * mirroring `LGraphCanvas.ts`'s own `hasRelevantOutputLinks`
 * (distributor.js's/resolution.js's identical function, kept in lockstep
 * across all three files -- a `.links`-only check would let
 * `applyVisibleRowCount` `removeOutput()` a socket the user still has hold
 * of). Exported for tests.
 */
export function isOutputConnected(output) {
  if (!output) return false
  if (Array.isArray(output.links) && output.links.length > 0) return true
  const floating = output._floatingLinks
  if (floating && typeof floating.size === 'number' && floating.size > 0) return true
  return false
}

/** distributor.js's `toast` verbatim -- the only reason this file imports
 * `app` (module docstring). Never throws: a frontend without the toast
 * service still gets the `console.warn` at the call site. */
function toast(node, severity, detail) {
  showToast(severity, node.title || NODE_TITLE, detail, { warn })
}

/**
 * Both hide flags, deliberately (FORMAT.md section 7.5): litegraph's canvas
 * renderer hides on `widget.hidden`, but the Vue-nodes renderer decides
 * visibility from `widget.options.hidden` and IGNORES `widget.hidden`
 * outright -- so without the second flag this internal widget would leak
 * into a Vue node as a raw editable text field. Canvas mode ignores
 * `options.hidden` right back, so setting both is safe everywhere.
 *
 * EXPORTED (v0.99.0): `bypass.js` hides its `links` memory widget through
 * THIS function (imported, not copied) so the two-flag rule above cannot
 * drift between the two nodes.
 */
export function hideValuesWidget(node, widget) {
  widget.hidden = true
  widget.options = { ...(widget.options || {}), hidden: true }
  node.graph?.setDirtyCanvas(true, true)
}

// Universal State Controller Apply compatibility (module docstring). One
// shared subscription to api.js's `announceWidgetsChangedExternally()`
// serves every attached number controller -- installed once, idempotently,
// from the first `attach()` call. Routes by NODE IDENTITY (the announce
// entry's own `.node` reference against the `__epsNcReload` seam stamped
// on each attached node below) -- checkpoint_switcher.js's identical
// precedent: no network, just re-derives everything from the widget's
// CURRENT value via the same `syncNode` every other write path uses.
let externalWriteSubscribed = false

function installExternalWriteSubscription() {
  if (externalWriteSubscribed) return
  externalWriteSubscribed = true
  subscribeWidgetsChangedExternally((entries) => {
    for (const entry of entries || []) entry?.node?.__epsNcReload?.()
  })
}

// ---------------------------------------------------------------------------
// Row model -- every currently-visible `num_N` output, node-bound.
// ---------------------------------------------------------------------------

/** @returns {{idx:number, n:number, name:string, output:object, wired:boolean}[]}
 * every currently-visible `num_N` output, in array order (contiguous
 * 1..currentCount -- this file only ever adds/removes at the tail, so a
 * gap can never occur, exactly distributor.js's `outputEntries`
 * invariant). */
function outputEntries(node) {
  const entries = []
  const outputs = node.outputs || []
  for (let idx = 0; idx < outputs.length; idx++) {
    const output = outputs[idx]
    const match = output && OUTPUT_NAME_RE.exec(output.name)
    if (!match) continue
    entries.push({
      idx,
      n: Number(match[1]),
      name: output.name,
      output,
      wired: isOutputConnected(output)
    })
  }
  return entries
}

/** Highest slot number among currently-wired outputs, or 0 if none are
 * wired -- feeds `computeVisibleRowCount`'s floor. */
function highestWiredSlot(node) {
  let max = 0
  for (const entry of outputEntries(node)) {
    if (entry.wired && entry.n > max) max = entry.n
  }
  return max
}

/**
 * Every slot type currently relevant to ONE output's own adoption --
 * module docstring's per-slot paragraph: called once PER VISIBLE SLOT, not
 * once for the whole node. For each of *idx*'s own links: the TARGET
 * node's declared input type (read live, so a rewired downstream is always
 * current), falling back to the link's own recorded `.type` when the
 * target node can't be found yet (mid-`configure()`, the target may
 * restore AFTER this node -- distributor.js's identical restore-ordering
 * caveat). Tolerant of a missing graph/links throughout -- always returns
 * an array, never throws.
 *
 * Nested (v1.2.0, owner ask 2026-10-03): a SubgraphNode input target is an
 * ordinary node input, so it adopts its declared type; a link into the owning
 * subgraph's OUTPUT node (`target_id` -20) has no node behind it
 * (`getNodeById` is null, `targetInput` undefined), so only the link's own
 * recorded `.type` is pushed -- a row wired straight to a subgraph output stays
 * `*` unless that recorded type is concrete, which the backend renders as a
 * plain int-or-float number (`_coerce_slot`). Degrades, never throws.
 */
function collectSlotLinkTypes(node, idx) {
  const types = []
  try {
    const graph = node?.graph
    const output = node.outputs?.[idx]
    const links = output?.links
    if (Array.isArray(links)) {
      for (const linkId of links) {
        const link = linkById(graph, linkId)
        if (!link) continue
        const target = graph?.getNodeById?.(link.target_id)
        const targetInput = target?.inputs?.[link.target_slot]
        types.push(targetInput?.type, link.type)
      }
    }
  } catch (error) {
    warn('collectSlotLinkTypes failed', error)
    return []
  }
  return types
}

/**
 * Whether *link* ends at its own graph's subgraph OUTPUT pseudo-node
 * (`target_id` -20, litegraph's `SUBGRAPH_OUTPUT_ID`). Ids compare as strings:
 * newer frontends brand node ids, and a hand-edited workflow can stringify
 * one. EXPORTED (v1.2.0) for `bypass.js`, which classifies the consumers on
 * the far side of such a wire. Pure; never throws.
 */
export function isSubgraphOutputLink(link) {
  return link != null && String(link.target_id) === String(SUBGRAPH_OUTPUT_ID)
}

/**
 * The subgraph OUTPUT slot a link into the subgraph output node enters, as
 * `{slot, index}`, or null (owner ask 2026-10-03, module docstring's nested
 * paragraph). Null for every case this file cannot actually unplug and
 * replug, so all three shared helpers below degrade the SAME way: not a
 * `-20` link, *graph* is not a Subgraph (no `outputs` array -- a root LGraph,
 * or an old litegraph's object-shaped `outputs`), the slot is missing or has
 * no usable name, or it lacks the `connect`/`disconnect` methods core's
 * `SubgraphOutput` has (verified in `subgraph/SubgraphOutput.ts`). `index` is
 * the link's `target_slot` -- index-aligned with `graph.outputs`. EXPORTED for
 * `bypass.js`. Never throws.
 */
export function subgraphOutputSlotOf(graph, link) {
  if (!isSubgraphOutputLink(link)) return null
  const slots = graph?.outputs
  if (!Array.isArray(slots)) return null
  const index = Number(link.target_slot)
  const slot = slots[index]
  if (!slot || typeof slot.name !== 'string' || slot.name === '') return null
  if (typeof slot.connect !== 'function' || typeof slot.disconnect !== 'function') return null
  return { slot, index }
}

/** Whether subgraph output *slot* already holds a live link -- core's own
 * stomp condition (`SubgraphOutput.connect` replaces `getLinks().at(0)`), so
 * a replug that respects it can never evict somebody else's wire. */
function subgraphOutputIsTaken(slot) {
  if (typeof slot.getLinks === 'function') return slot.getLinks().length > 0
  return Array.isArray(slot.linkIds) && slot.linkIds.length > 0
}

/** The widget behind each live target input of output *idx*, as
 * `{input, type, widget}` (targets with no widget are skipped). Never throws. */
function targetWidgets(node, idx) {
  const found = []
  try {
    const graph = node?.graph
    for (const linkId of node.outputs?.[idx]?.links || []) {
      const link = linkById(graph, linkId)
      const target = link && graph?.getNodeById?.(link.target_id)
      const input = target?.inputs?.[link.target_slot]
      const widget = input?.widget?.name && findWidget(target, input.widget.name)
      if (widget) found.push({ input: input.name, type: socketTypeOf(input.type), widget })
    }
  } catch (error) {
    warn('targetWidgets failed', error)
  }
  return found
}

/** The current text of the first wired input of output *idx* that has a
 * widget holding a string, else `''` (module docstring: a blank row wired
 * into a text socket takes over what was already there). */
function targetTextValue(node, idx) {
  const hit = targetWidgets(node, idx).find(({ widget }) => typeof widget.value === 'string')
  return hit ? hit.widget.value : ''
}

/**
 * Why a dropdown would not accept *value*: a sentence naming the input and a
 * few of its options, or `''` when *options* is not a list (nothing to check
 * against) or contains the value. Pure; exported for tests.
 */
export function comboMismatch(value, inputName, options) {
  if (!Array.isArray(options) || options.includes(value)) return ''
  const sample = options.slice(0, 4).map(String).join(', ')
  const more = options.length > 4 ? ', ...' : ''
  return `"${value}" is not one of ${inputName}'s options (${sample}${more}). The node may stop the run or quietly use another option.`
}

/**
 * What is wrong with a row as it stands, in words, or `''` (module
 * docstring's "Text rows" paragraph): text on a number row, or a dropdown
 * value the wired dropdown does not list -- ComfyUI checks neither for a
 * wired input, so this is the only place the user is told before a run.
 */
function rowProblem(node, idx, value, jsonType) {
  if ((jsonType === 'INT' || jsonType === 'FLOAT') && typeof value === 'string') {
    if (splitNumbers(value)) return ''
    return 'This row feeds a number input but holds text, so it sends 0. Type a number.'
  }
  if (jsonType === BOOLEAN_TYPE && typeof value === 'string') {
    return 'This row feeds an on/off input but holds text, so it sends false. Type 1 or 0.'
  }
  if (jsonType !== TEXT_TYPE) return ''
  for (const { input, type, widget } of targetWidgets(node, idx)) {
    if (type !== 'COMBO') continue
    const options = widget.options?.values
    for (const choice of splitChoices(value, options) || [value]) {
      const problem = comboMismatch(choice, input, options)
      if (problem) return problem
    }
  }
  return ''
}

/**
 * The hint line for *counts*, the number of values in each list row: how many
 * runs one click will queue, or the plain hint when no row holds a list. Pure;
 * exported for tests.
 */
export function runsText(counts) {
  const lists = counts.filter((count) => count > 1)
  if (lists.length === 0) return 'One row per value. Separate several with commas.'
  const total = lists.reduce((product, count) => product * count, 1)
  const how = lists.length > 1 ? ` (${lists.join(' \u00d7 ')})` : ''
  return `Runs: ${total}${how}, each queued as its own job.`
}

/** How many values each wired, ticked row of *node* will run with. */
function rowRunCounts(node, map) {
  return outputEntries(node)
    .filter((entry) => entry.wired)
    .map((entry) => {
      const isDropdown = resolveAdoptedType(collectSlotLinkTypes(node, entry.idx)).type === 'COMBO'
      const target = targetWidgets(node, entry.idx).find(({ type }) => type === 'COMBO')
      const dropdown = isDropdown ? { options: target?.widget.options?.values } : null
      return valuesOfRow(map[entry.name], dropdown)?.length ?? 1
    })
}

/**
 * Every current target of output *idx*, as `{node: id, input: name}` pairs
 * -- what a checkbox-off row needs to remember before detaching (module
 * docstring's checkbox paragraph). Read live from the graph, never from a
 * previously-stored `links` list, so what gets remembered is always
 * whatever is ACTUALLY about to be removed. Tolerant of a missing graph/
 * links/target -- always returns an array, never throws.
 *
 * A link into the owning subgraph's OUTPUT node (v1.2.0, owner ask
 * 2026-10-03) has no target node, so it is remembered as `{node: -20, input:
 * <the subgraph output's name>}` -- the id the serialized link itself carries
 * (`SUBGRAPH_OUTPUT_ID`), the output's NAME rather than its index/label (see
 * the module docstring's nested paragraph for why). Anything
 * `subgraphOutputSlotOf` cannot vouch for is skipped, as before.
 *
 * EXPORTED (v0.99.0) together with `disconnectAllTargets` and
 * `reconnectRememberedTargets` below (and `normalizeRememberedLinks`,
 * already exported): these four ARE the unplug/replug machinery, and EPS
 * Bypass (`bypass.js`, FORMAT.md section 6.18) uses them verbatim through an
 * import under these same bare names instead of a hand copy -- this pack's
 * duplicated-helper fixes have missed siblings three times already
 * (ROADMAP-shared-panel-code.md). A change to any of the four is a change to
 * BOTH nodes: grep `web/` for the name and run tests/test_bypass_js.py.
 * They take an output INDEX, never a row, so nothing about them is
 * number-controller-specific. Since the all-off unplug, switcher.js imports
 * `reconnectRememberedTargets` and `normalizeRememberedLinks` too (plus
 * bypass.js's `inputVerdict`/`sameTarget`) -- also run
 * tests/test_switcher_all_off_unplug_js.py.
 */
export function collectOutputTargets(node, idx) {
  const targets = []
  try {
    const graph = node?.graph
    const output = node.outputs?.[idx]
    const links = output?.links
    if (Array.isArray(links)) {
      for (const linkId of links) {
        const link = linkById(graph, linkId)
        if (!link) continue
        const target = graph?.getNodeById?.(link.target_id)
        const targetInput = target?.inputs?.[link.target_slot]
        if (target && targetInput?.name) {
          targets.push({ node: link.target_id, input: targetInput.name })
          continue
        }
        const sub = target ? null : subgraphOutputSlotOf(graph, link)
        if (sub) targets.push({ node: SUBGRAPH_OUTPUT_ID, input: sub.slot.name })
      }
    }
  } catch (error) {
    warn('collectOutputTargets failed', error)
  }
  return targets
}

/**
 * Detaches every current link off output *idx* -- the checkbox-off
 * mechanism's actual effect (module docstring): `target.disconnectInput(
 * targetSlot)` per link, the exact call the owner's rig verification used
 * ("Called disconnectInput(slot) -> inputs[slot].link becomes null and the
 * widget value is still 42"). Snapshots `output.links` before iterating --
 * disconnecting mutates that same live array out from under a direct
 * for-of. Never throws: one link failing to resolve does not block the
 * rest (each link has its own guard).
 *
 * A link into the owning subgraph's OUTPUT node (v1.2.0) has no target node
 * to call `disconnectInput` on: it is unplugged with the subgraph output
 * slot's own `disconnect()` -- what core's `removeOutput` calls, and the one
 * method that removes the inner link AND clears the slot's `linkIds` AND
 * fires the origin node's `onConnectionsChange` (note it passes the
 * SubgraphOutput, not this node's output, as the slot argument -- the hooks
 * that listen for it key on type + index as well). Afterwards the output
 * reads unconnected (`isOutputConnected`), which is what keeps a row's/the
 * Bypass toggle's ON/OFF agreeing with the wiring.
 */
export function disconnectAllTargets(node, idx) {
  try {
    const graph = node?.graph
    const output = node.outputs?.[idx]
    const links = Array.isArray(output?.links) ? [...output.links] : []
    for (const linkId of links) {
      try {
        const link = linkById(graph, linkId)
        if (!link) continue
        const target = graph?.getNodeById?.(link.target_id)
        if (!target) {
          subgraphOutputSlotOf(graph, link)?.slot.disconnect()
          continue
        }
        if (typeof target.disconnectInput !== 'function') continue
        target.disconnectInput(link.target_slot)
      } catch (error) {
        warn('disconnectAllTargets: one link failed', error)
      }
    }
  } catch (error) {
    warn('disconnectAllTargets failed', error)
  }
}

/**
 * Replugs one remembered `{node: -20, input: name}` item onto the subgraph
 * OUTPUT slot of the same name -- `reconnectRememberedTargets`' branch for the
 * pseudo-node target (v1.2.0). Looked up by NAME, like every other remembered
 * target; skips quietly when this graph is not a Subgraph, the output is gone
 * or renamed-away, this node's output index is gone, or the slot already
 * holds a link (core's `SubgraphOutput.connect` REPLACES an existing link, so
 * the skip is what makes "never stomp" true here too). `connect` itself still
 * refuses a type mismatch and runs this node's `onConnectOutput` veto
 * (`wireTypeVeto`), exactly like a manual drag onto the subgraph output.
 */
function reconnectToSubgraphOutput(node, idx, item) {
  const slots = node.graph?.outputs
  if (!Array.isArray(slots)) return
  const slot = slots.find((s) => s && s.name === item?.input)
  if (!slot || typeof slot.connect !== 'function') return // output gone -- skip quietly
  if (subgraphOutputIsTaken(slot)) return // already taken -- never stomp
  const output = node.outputs?.[idx]
  if (!output) return // this node's output index is gone -- skip quietly
  slot.connect(output, node)
}

/**
 * Replays *remembered* (a `normalizeRememberedLinks`-sanitized list) onto
 * output *idx*, via `node.connect(idx, target, targetSlot)` -- the same
 * validated connection path a manual drag uses, so `wireTypeVeto` still
 * applies. FAILS SOFT per item, exactly the checkbox contract (module
 * docstring): a target node no longer on the graph, an input that no
 * longer exists by that name, or a slot another link has since claimed are
 * each skipped quietly -- this function never throws and never disconnects
 * anything on its own (only `node.connect`'s own veto can decline a
 * reconnect, which it does by simply not connecting, not by touching
 * anything else). Each item has its own guard, so one bad item cannot
 * block its neighbours.
 *
 * An item whose `node` is -20 (`SUBGRAPH_OUTPUT_ID`, v1.2.0) is the owning
 * subgraph's output node and is replugged by `reconnectToSubgraphOutput`.
 */
export function reconnectRememberedTargets(node, idx, remembered) {
  try {
    const graph = node?.graph
    if (typeof node.connect !== 'function') return
    for (const item of remembered || []) {
      try {
        if (String(item?.node) === String(SUBGRAPH_OUTPUT_ID)) {
          reconnectToSubgraphOutput(node, idx, item)
          continue
        }
        const target = graph?.getNodeById?.(item?.node)
        if (!target) continue // target node no longer exists -- skip quietly
        const targetSlot = (target.inputs || []).findIndex((inp) => inp?.name === item?.input)
        if (targetSlot === -1) continue // input no longer exists -- skip quietly
        if (target.inputs[targetSlot].link != null) continue // already taken -- never stomp
        node.connect(idx, target, targetSlot)
      } catch (error) {
        warn('reconnectRememberedTargets: one item failed', error)
      }
    }
  } catch (error) {
    warn('reconnectRememberedTargets failed', error)
  }
}

/**
 * Grows the NODE (never shrinks it below `computeSize()`'s current floor)
 * when the panel's own row count just changed -- `lora_library/picker.js`'s
 * `syncSelectedGrowth`/`notebook.js`'s `syncPinnedNodeHeight`, the same
 * shape applied to this node's rows. Owner bug report 2026-09-01: dragging
 * the node taller left the panel pinned at its OLD exact size (dead grey
 * space below it) because `getMinHeight`/`getMaxHeight` used to report the
 * SAME value -- litegraph's `_arrangeWidgets` then had no slack to hand the
 * widget no matter how tall the node was dragged. `attachDomWidget` below
 * now reports `getMinHeight` only (notebook.js's/picker.js's fill-style
 * shape: an unset max means "take all remaining space"), so a manual drag
 * already flows straight through to the widget's own box with NO help from
 * this function -- this function's only job is the auto-grow-by-row-count
 * half of the contract (module docstring's "no Outputs property" section):
 * a NEW row must still grow the node's natural height today, exactly as it
 * always has.
 *
 * Change-gated on `state.rows.length` actually differing from the last
 * call (`state.lastRowCount`) -- never runs merely because `renderRows`
 * repainted (a keystroke, a blur, an unrelated field edit), which is what
 * makes it safe to call unconditionally from the tail of every
 * `renderRows` pass rather than threading a "did the count change" flag
 * through every caller. `Math.max(node.size[1] + delta, floor)`, never an
 * absolute overwrite -- distributor.js's `resyncSize` grows WIDTH via
 * `Math.max` for the identical reason; this applies the same rule to
 * HEIGHT so a user's own taller drag survives a later row addition that
 * doesn't itself need the extra room the drag already provided. A row
 * REMOVAL only gives back that row's own `ROW_HEIGHT`, never snaps the
 * node down to the bare floor -- `Math.max` against `floor` is only
 * ever a backstop for the case a shrink would otherwise dip below it.
 *
 * `state.lastRowCount` MUST be reset to `null` immediately before any
 * WHOLESALE external replacement of `widget.value` (a `configure()`
 * restore, a Universal State Controller Apply) -- see the reset calls at
 * both those call sites. Skipping that reset reproduces picker.js's own
 * 2026-08-14 bug verbatim: the pre-restore row count would still be sitting
 * in `state.lastRowCount` when the restored value's row count is first
 * measured, so this function would compute a delta between two counts that
 * were never actually adjacent in time and pile that (wrong) delta ON TOP
 * of the size `configure()` (or the Apply) had just legitimately set --
 * compounding a little more on every tab switch. `previous == null` (the
 * post-reset state) computes `delta = 0`, which is exactly "trust whatever
 * size just landed, only enforce the floor" -- the correct behavior for a
 * wholesale replacement.
 */
function growNodeToFitRows(state) {
  const node = state.node
  const count = state.rows.length
  const previous = state.lastRowCount
  state.lastRowCount = count
  if (previous === count) return
  if (!node?.size || typeof node.setSize !== 'function') return
  const floor = typeof node.computeSize === 'function' ? node.computeSize()[1] : 0
  const delta = previous == null ? 0 : (count - previous) * ROW_HEIGHT
  const nextHeight = Math.max(node.size[1] + delta, floor)
  if (nextHeight === node.size[1]) return
  node.setSize([node.size[0], nextHeight])
  node.graph?.setDirtyCanvas(true, true)
}

/** The slot number of whichever row currently has focus (name OR value
 * input), or `0` if nothing in this panel is focused -- module docstring's
 * "never delete the row out from under the cursor" paragraph. Guarded for a
 * DOM-less environment (never expected in a real browser, but this file is
 * also probed under Node -- FORMAT.md's fail-soft law). */
function focusedSlotFloor(state) {
  if (typeof document === 'undefined') return 0
  const active = document.activeElement
  if (!active) return 0
  for (const row of state.rows) {
    if (row.nameInput === active || row.valueInput === active) return row.n
  }
  return 0
}

/**
 * Carries this node's own unplug memory across an external write of `values`
 * (a Universal State Controller Apply): a state saved while the row was on
 * holds no `links`, so applying it would erase the targets a currently-off row
 * remembers, leaving the row ticked with no wire and nothing to replay. Where
 * the wires went is the node's business, not the saved state's, so every row
 * that was off BEFORE the write keeps its memory; `applyEnabledStateToWiring`
 * then replays it for a row the state switched on. Pure; exported for tests.
 */
export function keepUnplugMemory(previousMap, nextMap, node) {
  const merged = { ...nextMap }
  for (const [key, previous] of Object.entries(previousMap)) {
    if (isRowEnabled(previous)) continue // (a key the state lacks is a row it has ON)
    const links = ownedRememberedLinks(previous, node)
    if (links.length > 0) merged[key] = { ...merged[key], ...memoryStamp(node), links }
  }
  return merged
}

/**
 * Reconciles the LIVE graph wiring with each row's STORED `enabled` flag --
 * owner ask 4, "Universal State apply must actually re-wire, not just
 * repaint checkboxes" (module docstring). Runs from `syncNode`, every pass,
 * from every trigger: an ordinary keystroke/blur/restore is a no-op here
 * (stored and live already agree, by construction), and that is exactly
 * what makes it safe to run unconditionally rather than only from a
 * detected external write -- the one case that actually needs it (a
 * Universal State Controller Apply, which only ever touches the `values`
 * JSON, never the graph).
 *
 * Per visible slot: stored OFF but still wired -> the graph hasn't caught
 * up to the newly-applied OFF yet; capture the CURRENT live targets
 * (`collectOutputTargets` -- not whatever `links` the applied JSON
 * happened to carry, which may be stale) and detach them
 * (`disconnectAllTargets`), writing the fresh remembered list back.
 * Stored ON but not wired -> attempt `reconnectRememberedTargets` from the
 * entry's own `links`, skipped entirely when that list is empty (the
 * overwhelmingly common case: an ordinary row that has never been
 * disabled has no `links` to replay). Both directions fail soft by
 * construction (the two helpers they call already do).
 *
 * Deliberately NOT where a wire dragged onto a disabled row gets handled
 * (owner ask 5) -- that is `autoReenableNewlyWiredRows`, run ONLY from the
 * live connection hook, strictly BEFORE this function gets a chance to run
 * on the same pass. See that function's own docstring for why the two
 * must not be merged: this function cannot otherwise tell "a Universal
 * State Apply hasn't caught up yet" (should disconnect) apart from "the
 * user just manually wired this exact row" (should flip the row back on
 * instead) -- both look identical from the data alone (`enabled: false`
 * stored, `wired: true` live).
 */
function applyEnabledStateToWiring(state) {
  const node = state.node
  const widget = state.widget
  if (!widget) return
  const map = parseValues(widget.value)
  for (const entry of outputEntries(node)) {
    const stored = map[entry.name]
    const storedEnabled = isRowEnabled(stored)
    if (!storedEnabled && entry.wired) {
      const remembered = collectOutputTargets(node, entry.idx)
      disconnectAllTargets(node, entry.idx)
      writeSlotField(node, entry.n, { enabled: false, ...memoryStamp(node), links: remembered })
    } else if (storedEnabled && !entry.wired) {
      const remembered = ownedRememberedLinks(stored, node)
      if (remembered.length > 0) {
        reconnectRememberedTargets(node, entry.idx, remembered)
        // ONE attempt, then forget the memory regardless of outcome
        // (`links: undefined` -- JSON.stringify drops it, same as never
        // having been set). Without this, a row a user later unplugs by
        // hand (nothing to do with the checkbox) would silently reconnect
        // itself again on the very next syncNode pass -- this function
        // runs on EVERY pass, including a plain keystroke anywhere in the
        // panel, not just right after a re-enable.
        writeSlotField(node, entry.n, FORGOTTEN)
      }
    }
  }
}

/**
 * The single formula for "how many rows should be visible RIGHT NOW",
 * shared by every caller that needs it (`applyVisibleRowCount`,
 * `renderRows`, `wireRowSync`'s deferred pass) -- `max(
 * computeVisibleRowCount(map, wired), focusedSlotFloor(state))`. Pulled
 * into one function after a real bug found while testing (not on the rig):
 * `applyVisibleRowCount` and `renderRows` used to compute this SEPARATELY,
 * and `renderRows`'s own copy forgot the focus floor -- so
 * `applyVisibleRowCount` would correctly keep the focused row's OUTPUT
 * SOCKET, but `renderRows` would then rebuild the DOM to a SMALLER count
 * and rip that row's `<input>` elements out from under the user's cursor
 * anyway, even though the underlying socket survived. One formula, called
 * from every site that needs a row count, makes that class of drift
 * impossible.
 */
function desiredRowCount(state) {
  const widget = state.widget
  const map = widget ? parseValues(widget.value) : {}
  const wired = highestWiredSlot(state.node)
  return Math.max(computeVisibleRowCount(map, wired), focusedSlotFloor(state))
}

/**
 * Applies `desiredRowCount(state)` to `node.outputs`: adds missing tail
 * outputs when growing, removes tail outputs when shrinking. Tail-only
 * and strictly LIFO (highest array index first) -- `removeOutput()`
 * splices `node.outputs` by POSITION (distributor.js's/resolution.js's
 * shared finding: outputs resolve POSITIONALLY against the backend's fixed
 * `RETURN_TYPES` tuple, so only genuine tail removal is safe). The pure
 * formula's own wired floor already makes a WIRED removal impossible; the
 * focus floor (module docstring) makes removing the row under active edit
 * impossible too. A freshly revealed spare socket always starts at the
 * WILDCARD type (unlike distributor.js's spares, which inherit the node's
 * single adopted type -- there is no "the node's type" here, every slot is
 * independent).
 */
function applyVisibleRowCount(state) {
  const node = state.node
  const widget = state.widget
  if (!widget) return
  const desired = desiredRowCount(state)

  const entries = outputEntries(node)
  const currentCount = entries.length

  if (desired > currentCount) {
    for (let n = currentCount + 1; n <= desired; n++) {
      if (outputIndexByName(node, slotName(n)) === -1) node.addOutput(slotName(n), WILDCARD)
    }
  } else if (desired < currentCount) {
    const toRemove = entries.filter((entry) => entry.n > desired).sort((a, b) => b.idx - a.idx)
    for (const entry of toRemove) node.removeOutput(entry.idx)
  }

  // No node-height write here (unlike distributor.js's identical-shaped
  // function, which has no DOM widget of its own): `renderRows`, called
  // right after this by every caller, is where `state.rows.length` becomes
  // authoritative for the new count, and `growNodeToFitRows` there is what
  // actually grows/shrinks the node -- see that function's own docstring.
}

/**
 * Reconciles the `values` map, every visible output's `.type`/`.label`,
 * and its links' colour, with the CURRENT wiring -- one pass, called after
 * `applyEnabledStateToWiring`/`applyVisibleRowCount` have already settled
 * the graph and `node.outputs`' shape. For each visible slot (module
 * docstring's per-slot paragraph):
 *   - `resolveAdoptedType(collectSlotLinkTypes(node, entry.idx))` decides
 *     that ONE slot's type, independently of every other slot.
 *   - The map entry is KEPT (created/updated) when the slot is wired,
 *     carries content, or is explicitly disabled (`slotCarriesContent`,
 *     which folds `enabled === false` into "content" -- module docstring),
 *     else DROPPED entirely -- `name`/`value`/`enabled`/`links` are
 *     preserved from whatever was already stored (never invented here),
 *     only `type` is ever written by this function.
 *   - `output.type`/`output.label` are updated to match (never
 *     `output.name` -- the RETURN_NAMES/map-key contract, distributor.js's
 *     identical rule), and every link off that slot is recoloured to the
 *     adopted type (Reroute's own precedent, distributor.js's mechanism 4).
 *   - A MIXED slot (two links disagreeing on type) never disconnects
 *     anything -- keeps the first candidate's type (already what
 *     `resolveAdoptedType` returns) and warns once per slot per distinct
 *     mismatch, keyed on the node so a fresh mismatch still gets its own
 *     message.
 * Wrapped by every caller in try/catch; this function itself assumes
 * `state.widget` exists (callers all check first).
 */
function reconcileNode(state, { liveConnect = false } = {}) {
  const node = state.node
  const widget = state.widget
  if (!widget) return
  const map = parseValues(widget.value)
  const nextMap = {}
  let sideEffectsChanged = false
  const mixedWarnings = node.__epsNcMixedWarnings || (node.__epsNcMixedWarnings = {})

  for (const entry of outputEntries(node)) {
    const key = entry.name
    const candidates = collectSlotLinkTypes(node, entry.idx)
    const { type, mixed } = resolveAdoptedType(candidates)
    const jsonType = jsonTypeFor(type)

    const existing = map[key]
    const name = typeof existing?.name === 'string' ? existing.name : ''
    const stored = normalizeStoredValue(existing?.value)
    // A blank row the user just wired into a text socket takes over that
    // input's own text; any other row's value is converted to the adopted
    // type (module docstring's "Text rows" paragraph).
    const value =
      liveConnect && jsonType === TEXT_TYPE && stored === 0
        ? targetTextValue(node, entry.idx)
        : valueForAdoptedType(stored, jsonType)
    const enabled = isRowEnabled(existing)
    const rememberedLinks = ownedRememberedLinks(existing, node)

    if (entry.wired || slotCarriesContent({ name, value, enabled })) {
      const nextEntry = { name, value, type: jsonType }
      // Sparse on purpose (module docstring): omit both unless they carry
      // real information, so an ordinary never-disabled row's JSON stays
      // exactly the shape it was before this feature existed.
      if (!enabled) nextEntry.enabled = false
      if (rememberedLinks.length > 0) {
        Object.assign(nextEntry, memoryStamp(node), { links: rememberedLinks })
      }
      nextMap[key] = nextEntry
    }

    if (entry.output.type !== type) {
      entry.output.type = type
      sideEffectsChanged = true
    }
    const label = name.trim() ? labelForSlot(name, entry.n) : ''
    if ((entry.output.label || '') !== label) {
      if (label) entry.output.label = label
      else delete entry.output.label
      sideEffectsChanged = true
    }
    const links = entry.output.links
    if (Array.isArray(links)) {
      for (const linkId of links) {
        const link = linkById(node.graph, linkId)
        if (!link) continue
        const color = linkColorFor(type)
        if (link.color !== color) {
          link.color = color
          sideEffectsChanged = true
        }
      }
    }

    if (mixed) {
      const distinct = [...new Set(candidates.filter((c) => !isGenericSlotType(c)).map(String))]
      const signature = distinct.join(',')
      if (mixedWarnings[key] !== signature) {
        mixedWarnings[key] = signature
        // The veto keeps a number and an on/off switch off one row, so this
        // only fires for wiring that never went through it (a hand-edited or
        // scripted workflow). Nothing is disconnected -- the first concrete
        // type stays -- but say plainly why the other wire is off-kind.
        const crossKind = new Set(distinct.flatMap(kindsOfType)).size > 1
        warn(`${key} has mismatched wired types (${distinct.join(', ')}); keeping ${type}.` +
            (crossKind
              ? ' A row is one kind: move the number wire or the on/off wire to another row.'
              : '')
        )
      }
    } else if (mixedWarnings[key]) {
      delete mixedWarnings[key]
    }
  }

  const nextJson = serializeValues(nextMap)
  if (widget.value !== nextJson) {
    widget.value = nextJson
    widget.callback?.(nextJson)
    sideEffectsChanged = true
  }
  if (sideEffectsChanged) node.graph?.setDirtyCanvas(true, true)
}

/** Writes an arbitrary *patch* (`{name}`/`{value}` from user typing,
 * `{enabled, links}` from the checkbox -- module docstring) into slot *n*'s
 * map entry, preserving whatever else was already stored -- the SOLE
 * mutation point for a direct user action (the "durable store" law: every
 * write happens from an explicit action, never as a repaint side effect).
 * `type` is never patched here; `reconcileNode` (called right after, by
 * every caller) is the only place that ever decides it. */
function writeSlotField(node, n, patch) {
  const widget = findWidget(node, VALUES_WIDGET_NAME)
  if (!widget) return
  const map = parseValues(widget.value)
  const key = slotName(n)
  const existing = map[key] || { name: '', value: 0, type: WILDCARD }
  map[key] = { ...existing, ...patch }
  const json = serializeValues(map)
  if (widget.value === json) return
  widget.value = json
  widget.callback?.(json)
  node.graph?.setDirtyCanvas(true, true)
}

/**
 * The checkbox's own handler (owner ask, module docstring's checkbox
 * paragraph). Unchecking remembers every current target and detaches them
 * (the target's own widget value was never touched by the link, so it is
 * simply what runs again -- rig-verified); checking replays whatever was
 * last remembered, ONE attempt, then forgets the memory regardless of
 * outcome (`applyEnabledStateToWiring`'s identical reasoning: keeping it
 * around would silently reconnect a row the user later unplugs by hand,
 * unrelated to the checkbox, on the very next sync pass). Both directions
 * go through `writeSlotField` for the JSON half and the graph-mutation
 * helpers above for the wiring half, then `syncNode` settles everything
 * else (count/types/labels/repaint) from the result -- this function does
 * not repaint anything itself.
 */
function setRowEnabled(state, n, checked) {
  const node = state.node
  const entry = outputEntries(node).find((e) => e.n === n)
  if (!entry) return
  if (checked) {
    const map = state.widget ? parseValues(state.widget.value) : {}
    const remembered = ownedRememberedLinks(map[slotName(n)], node)
    reconnectRememberedTargets(node, entry.idx, remembered)
    writeSlotField(node, n, { enabled: true, ...FORGOTTEN })
  } else {
    const remembered = collectOutputTargets(node, entry.idx)
    writeSlotField(node, n, { enabled: false, ...memoryStamp(node), links: remembered })
    disconnectAllTargets(node, entry.idx)
  }
  syncNode(state)
}

/** The one orchestrator every call site uses: reconcile the graph's
 * wiring against each row's stored enabled state, settle the output
 * COUNT, reconcile TYPES/labels/the map, then repaint the DOM from
 * whatever the widget now holds. Idempotent and safe to call redundantly
 * from any hook (attach, onConfigure, the deferred connect pass, every row
 * field's input/blur handler, the checkbox handler, an external write). */
function syncNode(state) {
  try {
    applyEnabledStateToWiring(state)
    applyVisibleRowCount(state)
    reconcileNode(state)
    renderRows(state)
    state.settledValues = state.widget?.value ?? '{}'
  } catch (error) {
    warn('syncNode failed', error)
  }
}

// ---------------------------------------------------------------------------
// DOM panel
// ---------------------------------------------------------------------------

const STYLE_TAG_ID = 'eps-number-controller-styles'
let stylesInjected = false

const CSS_TEXT = `
.epsnc-root { display: flex; flex-direction: column; width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; background: var(--comfy-input-bg, #1e1e1e); border: 1px solid var(--border-color, #444); border-radius: 4px; font-family: inherit; font-size: 11px; color: var(--input-text, #ccc); }
.epsnc-hint { flex: 0 0 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 4px 7px 2px; color: var(--descrip-text, #999); font-size: 10px; }
.epsnc-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 2px 5px 5px; }
.epsnc-row { display: flex; align-items: center; gap: 5px; padding: 2px 0; opacity: 1; transition: opacity 0.1s ease; }
.epsnc-row-disabled { opacity: 0.45; }
.epsnc-row-enabled { flex: 0 0 auto; margin: 0; cursor: pointer; }
.epsnc-row-index { flex: 0 0 auto; width: 16px; text-align: right; color: var(--descrip-text, #999); font-size: 10px; }
.epsnc-row-name { flex: 1 1 0; min-width: 0; background: var(--comfy-menu-bg, #262626); border: 1px solid var(--border-color, #444); color: var(--input-text, #ccc); border-radius: 3px; padding: 3px 6px; font-size: 11px; }
.epsnc-row-value { flex: 1 1 0; min-width: 0; text-align: right; background: var(--comfy-menu-bg, #262626); border: 1px solid var(--border-color, #444); color: var(--input-text, #ccc); border-radius: 3px; padding: 3px 6px; font-size: 11px; }
.epsnc-row-text .epsnc-row-value { text-align: left; }
.epsnc-row-value-bad { border-color: var(--error-text, #ff4444); }
.epsnc-row-state { display: none; flex: 0 0 auto; width: 30px; text-align: right; font-size: 10px; }
.epsnc-row-state-on { display: block; color: #a8dd93; }
.epsnc-row-state-off { display: block; color: var(--descrip-text, #999); }
.epsnc-row-type { flex: 0 0 auto; width: 36px; text-align: center; font-size: 9.5px; font-weight: 600; letter-spacing: 0.03em; border-radius: 3px; padding: 3px 0; }
.epsnc-row-type-any { color: var(--descrip-text, #999); border: 1px solid var(--border-color, #444); }
.epsnc-row-type-set { color: #a8dd93; border: 1px solid #4f9a44; background: rgba(79, 154, 68, 0.15); }
`

function injectStyles() {
  if (stylesInjected) return
  stylesInjected = true
  if (typeof document === 'undefined' || document.getElementById(STYLE_TAG_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_TAG_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}

function tooltipForType(jsonType) {
  if (jsonType === 'INT') return "Wired as a whole number (INT) -- matches what it's plugged into."
  if (jsonType === 'FLOAT') return "Wired as a decimal (FLOAT) -- matches what it's plugged into."
  if (jsonType === BOOLEAN_TYPE) return 'Wired as an on/off switch (BOOLEAN) -- 1 = true, 0 = false.'
  if (jsonType === TEXT_TYPE) {
    return "Wired as text -- sent as typed. {Row Name} is replaced by that row's value."
  }
  return 'Not wired yet. Connect this output and it becomes a whole number, a decimal, an on/off switch or text to match.'
}

const NUMBER_BOX_TOOLTIP =
  'What this output sends: a whole number, a decimal, or text. Wired into a dropdown, type one of its options exactly. ' +
  'For numbers and dropdowns, separate several values with commas to run once with each.'
const BOOLEAN_BOX_TOOLTIP =
  'Type 1 for on (true) or 0 for off (false). true/false, on/off and yes/no work too, ' +
  'and any other number counts as on unless it is 0.'

/** The value box's tooltip for a row of *jsonType* -- Exported for tests. */
export function tooltipForValue(jsonType) {
  return jsonType === BOOLEAN_TYPE ? BOOLEAN_BOX_TOOLTIP : NUMBER_BOX_TOOLTIP
}

/**
 * The panel's own CONTENT height for *rowCount* visible rows -- hint strip
 * + one row per slot + bottom padding. This is "the intended visible box":
 * what `.epsnc-list` actually needs to show every row without scrolling.
 * *rowCount* below `MIN_SLOTS` (including `undefined`/non-finite) floors at
 * `MIN_SLOTS`, matching every other row-count formula in this file never
 * producing zero rows. Pure; exported for tests. */
export function panelContentHeight(rowCount) {
  const rows =
    typeof rowCount === 'number' && Number.isFinite(rowCount) && rowCount > 0 ? rowCount : MIN_SLOTS
  return HINT_HEIGHT + rows * ROW_HEIGHT + PANEL_PADDING
}

/** `domWidget.margin` when the instance exposes a real number, else
 * `DOM_WIDGET_MARGIN_FALLBACK` -- resolution.js's/sets.js's identical
 * fallback idiom. Takes the widget-like object itself (not a node/state)
 * so it stays a plain pure helper; exported for tests. */
export function resolveDomWidgetMargin(domWidget) {
  return typeof domWidget?.margin === 'number' ? domWidget.margin : DOM_WIDGET_MARGIN_FALLBACK
}

/**
 * The height THIS file actually reports to litegraph (via `getMinHeight`)
 * for *rowCount* rows: `panelContentHeight` PLUS `2 * margin`. A DOM
 * widget's visible box is `computedHeight - 2*margin` (this pack's
 * documented gotcha -- sets.js's `PIN_ROW_HEIGHT`/`state.outerHeight`,
 * resolution.js's grid, cross_sweep.js's readout all pre-compensate the
 * same way), so reporting the bare content height alone silently
 * undersizes the panel by `2*margin` the instant litegraph turns this
 * number into the widget's actual `computedHeight`. Rig-reproduced before
 * this fix: with `getMinHeight`/`getMaxHeight` both returning the
 * un-compensated content height, `.epsnc-list`'s `scrollHeight` measured
 * TALLER than its own `offsetHeight` even at the panel's own natural/floor
 * size -- the list was already clipped-and-scrolling before the node was
 * ever dragged. Pure; exported for tests -- assert
 * `panelHeightFor(n, m) - 2*m === panelContentHeight(n)` so this
 * arithmetic can never regress. */
export function panelHeightFor(rowCount, margin) {
  const m = typeof margin === 'number' && Number.isFinite(margin) ? margin : DOM_WIDGET_MARGIN_FALLBACK
  return panelContentHeight(rowCount) + 2 * m
}

/** state-bound convenience: `panelHeightFor` over the panel's CURRENT row
 * count and the real DOM widget's own margin (falling back before the
 * widget exists yet -- e.g. the very first `getMinHeight` probe, which can
 * run from inside `addDOMWidget` itself, strictly before this file gets a
 * chance to stash the returned widget on `state.domWidget`). */
function currentPanelHeight(state) {
  const rows = state.rows ? state.rows.length : MIN_SLOTS
  return panelHeightFor(rows, resolveDomWidgetMargin(state.domWidget))
}

/**
 * Builds one row's DOM: an enable checkbox, an index label, a name text
 * input, a value text input, and a read-only type badge.
 * `type="text"` (not `type="number"`) on purpose -- a native number
 * input's scroll-wheel-over-focused-field behavior IS a scrub control, and
 * the owner's brief is explicit: no step/scrub, "just a plain number box".
 * `inputmode="decimal"` still gets a numeric-friendly on-screen keyboard
 * on touch devices without any of that baggage.
 *
 * Both text inputs commit on every `input` event (module docstring's
 * "durable store" law -- a tab switch mid-keystroke should lose at most
 * the ONE incomplete keystroke, never a previously-committed value): the
 * name field always commits (any string, including empty, is a valid
 * name); the value field commits only when `parseNumericInput` returns a
 * complete number, so a mid-typing state like `"-"` or `"3."` never
 * overwrites the last valid number. `blur` re-syncs the whole panel
 * (`syncNode`) once the field is no longer being actively edited -- the
 * point at which an abandoned invalid edit should revert its DISPLAY to
 * the last committed value, and at which a just-cleared row is safe to let
 * shrink the panel (the focus floor no longer protects it).
 *
 * The checkbox is not a text field -- no mid-edit/focus concern applies to
 * it (`renderRows` always sets `.checked` unconditionally) -- its `change`
 * handler goes straight to `setRowEnabled`, the owner's checkbox feature
 * (module docstring).
 *
 * A row that is currently BOOLEAN reads its box with `parseBooleanInput`
 * (0/1, true/false, on/off, yes/no, any other number snapped) instead of
 * `parseNumericInput` -- the SAME commit-or-wait contract (null = keep the
 * previous value), so everything above about incomplete input holds for
 * both. The kind is read by `typingTypeFor`, the
 * one place the adopted type is already durable. The extra `stateEl` child
 * is the true/false word beside the box (`stateTextFor`); it sits between
 * the name and the value so the value box and the badge keep their columns.
 */
function buildRowEl(state, n) {
  const enabledInput = el('input', {
    className: 'epsnc-row-enabled',
    attrs: {
      type: 'checkbox',
      title:
        "On: this value overrides whatever it's wired to. Off: disconnected -- " +
        'the thing it was plugged into goes back to using its own value.'
    }
  })
  const indexEl = el('span', { className: 'epsnc-row-index', text: String(n) })
  const nameInput = el('input', {
    className: 'epsnc-row-name',
    attrs: {
      type: 'text',
      placeholder: slotName(n),
      title:
        "What this value is for (optional) -- shown as the wire's label. " +
        `Leave blank to keep ${slotName(n)}.`
    }
  })
  const valueInput = el('input', {
    className: 'epsnc-row-value',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      title: NUMBER_BOX_TOOLTIP
    }
  })
  const stateEl = el('span', { className: 'epsnc-row-state' })
  const typeEl = el('span', { className: 'epsnc-row-type' })

  enabledInput.addEventListener('change', () => {
    setRowEnabled(state, n, enabledInput.checked)
  })
  nameInput.addEventListener('input', () => {
    writeSlotField(state.node, n, { name: nameInput.value })
    syncNode(state)
  })
  valueInput.addEventListener('input', () => {
    const entry = state.widget ? parseValues(state.widget.value)[slotName(n)] : undefined
    const idx = outputIndexByName(state.node, slotName(n))
    const liveType = resolveAdoptedType(collectSlotLinkTypes(state.node, idx)).type
    const value = valueFromTyping(valueInput.value, typingTypeFor(entry, liveType))
    if (value === undefined) return // incomplete number -- wait for more keystrokes
    writeSlotField(state.node, n, { value })
    syncNode(state)
  })
  for (const input of [nameInput, valueInput]) {
    // Canvas hotkeys (Delete/Ctrl+C/etc.) must not intercept typing here --
    // checkpoint_switcher.js's filter input / notebook.js's textarea do the
    // same.
    input.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Enter') input.blur()
    })
    input.addEventListener('blur', () => syncNode(state))
  }
  // Said once per distinct problem, once the edit is finished (after the
  // re-sync above has settled it): the box's red edge alone is easy to miss,
  // and nothing else warns before the run fails.
  valueInput.addEventListener('blur', () => {
    const problem = state.problems.get(n) || ''
    if (problem && state.toldProblems.get(n) !== problem) toast(state.node, 'warn', `Row ${n}: ${problem}`)
    state.toldProblems.set(n, problem)
  })

  const rowEl = el('div', { className: 'epsnc-row', attrs: { 'data-slot': String(n) } }, [
    enabledInput,
    indexEl,
    nameInput,
    stateEl,
    valueInput,
    typeEl
  ])
  return { n, el: rowEl, enabledInput, nameInput, stateEl, valueInput, typeEl }
}

/** Adds/removes row ELEMENTS (never their content) to make `state.rows`
 * exactly *count* long -- a structural diff, not a full teardown, so an
 * unrelated row-count change never destroys a DIFFERENT row's focused
 * input (distinct from checkpoint_switcher.js's `renderList`, which can
 * safely `replaceChildren()` every pass because checkboxes have no
 * mid-edit state to lose; this node's rows do). */
function ensureRowElements(state, count) {
  while (state.rows.length > count) {
    const row = state.rows.pop()
    row.el.remove()
  }
  while (state.rows.length < count) {
    const n = state.rows.length + 1
    const row = buildRowEl(state, n)
    state.rows.push(row)
    state.listEl.append(row.el)
  }
}

/**
 * Single entry point that repaints the whole panel FROM `state.widget`'s
 * current value -- the re-render law's core function (module docstring).
 * Structural (row count) and content (name/value/enabled/type per row) all
 * re-derive from the widget every call; the ONLY thing this function never
 * overwrites is a name/value input that is `document.activeElement` right
 * now (module docstring's per-field guard) -- the checkbox has no mid-edit
 * concept and is always set unconditionally. Never mutates the widget,
 * never touches `node.outputs` or the graph's wiring -- purely a DOM sync
 * (`applyEnabledStateToWiring`/`applyVisibleRowCount`/`reconcileNode` own
 * those).
 */
function renderRows(state) {
  const widget = state.widget
  const map = widget ? parseValues(widget.value) : {}
  // desiredRowCount(), not a fresh local computeVisibleRowCount() call --
  // see that function's own docstring for the bug this fixes (a focused
  // row's DOM getting rebuilt smaller than the socket count
  // applyVisibleRowCount had just correctly kept).
  ensureRowElements(state, desiredRowCount(state))

  const activeElement = typeof document !== 'undefined' ? document.activeElement : null

  for (const row of state.rows) {
    const key = slotName(row.n)
    const entry = map[key]
    const name = typeof entry?.name === 'string' ? entry.name : ''
    const value = normalizeStoredValue(entry?.value)
    const jsonType = storedJsonType(entry)
    const shownValue = displayValueFor(value, jsonType)
    const enabled = isRowEnabled(entry)
    const problem = rowProblem(state.node, outputIndexByName(state.node, key), value, jsonType)

    if (activeElement !== row.nameInput) row.nameInput.value = name
    if (activeElement !== row.valueInput) row.valueInput.value = String(shownValue)
    row.enabledInput.checked = enabled
    row.valueInput.className = problem ? 'epsnc-row-value epsnc-row-value-bad' : 'epsnc-row-value'
    row.valueInput.title = problem || tooltipForValue(jsonType)
    state.problems.set(row.n, problem)

    // BOOLEAN rows get a true/false word beside the box; every other row
    // gets an empty, `display: none` one (module docstring), so INT/FLOAT/
    // untyped rows lay out exactly as before this feature existed.
    const stateText = typeof value === 'string' ? '' : stateTextFor(jsonType, shownValue)
    row.stateEl.textContent = stateText
    row.stateEl.title = stateText ? '1 = true (on), 0 = false (off).' : ''
    row.stateEl.className = stateText
      ? `epsnc-row-state ${shownValue ? 'epsnc-row-state-on' : 'epsnc-row-state-off'}`
      : 'epsnc-row-state'

    row.typeEl.textContent = typeBadgeFor(jsonType)
    row.typeEl.title = tooltipForType(jsonType)
    row.typeEl.className =
      jsonType === WILDCARD ? 'epsnc-row-type epsnc-row-type-any' : 'epsnc-row-type epsnc-row-type-set'

    // Dimmed row = "off at a glance" (owner ask 6) without needing the
    // checkbox's own state consulted first.
    // A text row (wired as text, or unwired and holding text) reads left to
    // right; a number stays right-aligned.
    const isText = jsonType === TEXT_TYPE || (typeof value === 'string' && !splitNumbers(value))
    row.el.className =
      'epsnc-row' + (enabled ? '' : ' epsnc-row-disabled') + (isText ? ' epsnc-row-text' : '')
    row.valueInput.setAttribute('inputmode', isText ? 'text' : 'decimal')
  }

  state.hintEl.textContent = runsText(rowRunCounts(state.node, map))
  growNodeToFitRows(state)
}

function buildUi(state) {
  injectStyles()
  state.hintEl = el('div', { className: 'epsnc-hint' })
  state.listEl = el('div', { className: 'epsnc-list' })
  state.root = el('div', { className: 'epsnc-root' }, [state.hintEl, state.listEl])
  attachDomWidget(state)
  renderRows(state) // initial paint -- whatever the widget already holds at attach time
}

/**
 * Wraps `node.addDOMWidget`. Fill-style (`getMinHeight` only, no
 * `getMaxHeight`) -- `lora_library/notebook.js`'s/`picker.js`'s identical
 * shape, both cited in their own file headers against
 * `LGraphNode._arrangeWidgets`'s `distributeSpace()`: an unset max means
 * "take all remaining space", i.e. "the widget fills available height"
 * (FORMAT.md's own §7.2 line for the Notebook: "The node is resizable; the
 * widget fills available height.").
 *
 * Owner bug report 2026-09-01, fixed here: this used to return the SAME
 * value from both callbacks (resolution.js's "exact height" shape, right
 * for a size GRID that must never be free-resizable, wrong for a plain
 * scrollable row list) -- pinning the widget's own box to an exact height
 * no matter how tall the node was dragged, so the extra height became dead
 * grey space below a panel that could never grow into it. `getMinHeight`
 * alone remains the FLOOR -- `growNodeToFitRows` is what keeps the node
 * from ever being SMALLER than it (never below the panel's own natural
 * size for its current row count).
 */
function attachDomWidget(state) {
  installMinWidth(state.node, MIN_NODE_WIDTH)
  const domWidget = state.node.addDOMWidget(PANEL_WIDGET_NAME, PANEL_WIDGET_TYPE, state.root, {
    hideOnZoom: true,
    serialize: false, // excludes from the API prompt (utils/executionUtil.ts)
    getMinHeight: () => currentPanelHeight(state)
  })
  // Excludes from the workflow JSON -- a DIFFERENT flag from options.serialize
  // above (notebook.js's attachDomWidget() header explains why both exist).
  // Nothing new serializes here regardless: this panel's whole state lives
  // in the `values` widget, which serializes itself normally.
  domWidget.serialize = false
  domWidget.serializeValue = () => undefined
  // Stashed so `currentPanelHeight`/`resolveDomWidgetMargin` can read the
  // widget's REAL margin once it exists (the very first `getMinHeight`
  // probe above, which can fire from inside this same `addDOMWidget` call,
  // falls back to `DOM_WIDGET_MARGIN_FALLBACK` gracefully either way).
  state.domWidget = domWidget
  return domWidget
}

// ---------------------------------------------------------------------------
// Litegraph hooks
// ---------------------------------------------------------------------------

/**
 * Flips a row's stored `enabled` back to `true` the instant a NEW live
 * link lands on it while the JSON still says it is off -- owner ask 5,
 * "Wiring a new link into a disabled row re-enables it", unambiguous user
 * intent the moment it happens.
 *
 * Deliberately called ONLY from `wireRowSync`'s connection-change-triggered
 * deferred pass, never from the general `syncNode`/`applyEnabledStateToWiring`
 * path (module docstring's checkbox paragraph explains why the two must
 * stay separate): from data alone, "stored off, but live-wired" is
 * IDENTICAL in two situations --
 *   (a) the user just dragged a brand-new wire onto this exact row (should
 *       flip the row back on, keeping the wire), and
 *   (b) a Universal State Controller Apply set `enabled: false` in the
 *       JSON while the graph itself hasn't caught up yet (should DETACH
 *       the stale wire to honor the newly-applied off state).
 * Only the CALLER knows which one just happened -- (a) is reachable only
 * through a real `onConnectionsChange` firing on this node's own output,
 * (b) only through an external widget write with no connection event at
 * all -- so running this here, strictly BEFORE `applyEnabledStateToWiring`
 * gets a chance to run on the SAME pass, resolves the ambiguity by
 * construction: by the time the general reconciliation looks, case (a)'s
 * row already reads `enabled: true` and matches its (now correctly kept)
 * wiring, so there is nothing left to "fix".
 */
function autoReenableNewlyWiredRows(state) {
  const node = state.node
  const widget = state.widget
  if (!widget) return
  const map = parseValues(widget.value)
  let changed = false
  for (const entry of outputEntries(node)) {
    const stored = map[entry.name]
    if (entry.wired && stored?.enabled === false) {
      // Clears any remembered `links` too, not just the flag -- the wire
      // the user just made supersedes whatever an EARLIER disable had
      // remembered; keeping the old memory around could otherwise
      // reconnect to a stale target the next time this row is unplugged
      // by hand (applyEnabledStateToWiring's identical "one attempt, then
      // forget" reasoning).
      map[entry.name] = { ...stored, enabled: true, ...FORGOTTEN }
      changed = true
    }
  }
  if (!changed) return
  const json = serializeValues(map)
  if (widget.value === json) return
  widget.value = json
  widget.callback?.(json)
  node.graph?.setDirtyCanvas(true, true)
}

/**
 * Chains *node*'s `configure` and `onConnectionsChange` so wiring/unwiring
 * any `num_N` output re-syncs this node -- distributor.js's
 * `wireOutputGrowth`, structurally ported (both litegraph findings that
 * function's own docstring cites apply unchanged: growing/shrinking
 * `node.outputs` from inside `configure()`'s own restore-loop iteration
 * would splice under a live iterator, and the live path must defer past
 * the current call frame since `disconnectOutput` dispatches
 * `onConnectionsChange` before it returns).
 *
 * `state.restoring` blanks scheduling for exactly the duration of THIS
 * node's `configure()` call; nothing is lost, because `attach()`'s
 * `onConfigure` wrap calls `syncNode(state)` directly (not through this
 * deferred path) once `configure()` has fully settled `node.outputs` AND
 * restored `widget.value` -- the one place in this file that is allowed to
 * assume both are stable.
 *
 * The deferred pass runs `autoReenableNewlyWiredRows` FIRST -- see that
 * function's own docstring for why a live connection change is the one
 * place it is safe to run, and why it must run before anything else on
 * this pass -- then always re-derives TYPES (`reconcileNode`, unconditional
 * -- a type can change on a MIDDLE slot without moving the total count) and
 * always repaints the DOM, but only calls the count-changing
 * `applyVisibleRowCount` when the derived count actually differs from what
 * is already on screen -- an unconditional pass would otherwise add/remove
 * `node.outputs` entries needlessly on every single connect and disconnect,
 * distributor.js's identical `wireOutputGrowth` lesson. `renderRows`'s own
 * `growNodeToFitRows` call, always reached at the tail of this pass
 * regardless, is separately change-gated on the row count actually moving
 * (its own docstring), so it never fights a manual node resize either.
 * Deliberately does NOT call `applyEnabledStateToWiring` (unlike the
 * general `syncNode`) -- this pass IS the live connection event; running
 * the external-write reconciler here too would risk exactly the ambiguity
 * `autoReenableNewlyWiredRows`'s docstring describes, and it isn't needed:
 * the auto-reenable step above already resolves the one case this pass
 * actually needs to handle.
 */
function wireRowSync(state) {
  const node = state.node
  const hook = { restoring: false, scheduled: false }

  function runDeferred(target) {
    hook.scheduled = false
    // A configure() that started while this was pending runs its own pass
    // in onConfigure; a node removed from the graph meanwhile needs none.
    if (hook.restoring || !target.graph) return
    try {
      autoReenableNewlyWiredRows(state)
      reconcileNode(state, { liveConnect: true })
      if (desiredRowCount(state) !== outputEntries(target).length) applyVisibleRowCount(state)
      renderRows(state)
      state.settledValues = state.widget?.value ?? '{}'
    } catch (error) {
      warn('deferred sync failed', error)
    }
  }

  function schedule(target) {
    if (hook.scheduled) return
    hook.scheduled = true
    setTimeout(() => runDeferred(target), 0)
  }

  const originalConfigure = node.configure
  node.configure = function (...args) {
    hook.restoring = true
    try {
      return originalConfigure?.apply(this, args)
    } finally {
      hook.restoring = false
    }
  }

  chainHook(
    node,
    'onConnectionsChange',
    function (type, index, isConnected, linkInfo, slot) {
      // Name-matched (`num_N` is only ever an output on this node) rather
      // than slot-type-matched -- distributor.js's identical reasoning. This
      // deliberately never branches on `isConnected`: litegraph's restore
      // loop passes it hardcoded `true` even for a slot with no link, and
      // `highestWiredSlot`/`slotCarriesContent` both recompute wiring/content
      // from the slots and the map themselves, so a stale argument can never
      // misdrive this. A subgraph output's own `disconnect()` (v1.2.0, nested
      // paragraph) reports the SubgraphOutput -- whose name the user may have
      // changed -- as `slot` but still passes THIS node's output index, so
      // the output-kind event is also matched by that index's name.
      const ownOutputName = type === NODE_SLOT_OUTPUT ? this.outputs?.[index]?.name : ''
      if (
        !hook.restoring &&
        (OUTPUT_NAME_RE.test(slot?.name || '') || OUTPUT_NAME_RE.test(ownOutputName || ''))
      ) {
        schedule(this)
      }
    },
    { warn, label: 'schedule grow (onConnectionsChange)' }
  )
}

/**
 * Installs the frontend-only `ALLOWED_TYPES` allowlist as litegraph's own
 * connection-veto hook -- module docstring's rig-finding paragraph:
 * without this, every `num_N` output (declared `*`) connects successfully
 * to ANY target type. `LGraphNode.ts`'s `connectSlots` calls
 * `isValidConnection` first (already permissive for a wildcard slot), and
 * only if that passes calls `sourceNode.onConnectOutput?.(...)`, aborting
 * the connection the instant it returns exactly `false` -- quiet (a toast,
 * no exception) and non-destructive (the link simply never forms).
 * Chained with whatever else installed `onConnectOutput` first.
 *
 * Two refusals, in this order: a target type outside `ALLOWED_TYPES`
 * (`isAllowedType`), and -- since 2026-10-25 -- a target of a DIFFERENT KIND
 * than the row already feeds (`wouldMixKinds`: a number against an on/off
 * switch, either way round). Both use the same quiet toast-and-`false` path.
 */
function wireTypeVeto(node) {
  chainHook(
    node,
    'onConnectOutput',
    function (outputIndex, inputType, input, targetNode, inputIndex) {
      const output = this.outputs?.[outputIndex]
      if (output && OUTPUT_NAME_RE.test(output.name || '')) {
        if (!isAllowedType(inputType)) {
          toast(
            this,
            'warn',
            `${NODE_TITLE} carries numbers, on/off (BOOLEAN) values and text -- not ${inputType}.`
          )
          return false
        }
        // One row, one KIND (owner decision 2026-10-25): a number wire and an
        // on/off wire may not share a row, in either direction. INT with FLOAT
        // is the same kind and stays allowed, exactly as before. The row's
        // current kind comes from its LIVE links (the same per-slot read the
        // adoption pass uses), not `output.type`: that only narrows after the
        // deferred reconcile, so a replug that connects several remembered
        // targets back to back would otherwise slip a mixed pair through while
        // the output still reads `*`.
        const carriedType = resolveAdoptedType(collectSlotLinkTypes(this, outputIndex)).type
        if (wouldMixKinds(carriedType, inputType)) {
          toast(this, 'warn', mixRefusalMessage(carriedType, inputType))
          return false
        }
        // Text that is not a number (or not an on/off answer) has nothing to
        // send to that kind of input.
        const stored = parseValues(findWidget(this, VALUES_WIDGET_NAME)?.value)[output.name]?.value
        if (textCannotFeed(stored, kindsOfType(inputType))) {
          toast(
            this,
            'warn',
            `${NODE_TITLE}: this row holds text ("${stored}"), so it can't feed ${describeKind(inputType)}. Change what it holds first.`
          )
          return false
        }
      }
    },
    { warn, label: 'type veto (onConnectOutput)', order: 'before', veto: true }
  )
}

// ---------------------------------------------------------------------------
// Public entry points (called from web/eps_image.js)
// ---------------------------------------------------------------------------

/** What input *inputName* of node class *classType* is, from the definition
 * the frontend registered: `{ dropdown, options }`, or null when unknown. */
function describeInput(classType, inputName) {
  const spec = globalThis.LiteGraph?.registered_node_types?.[classType]?.nodeData?.input
  const input = spec?.required?.[inputName] ?? spec?.optional?.[inputName]
  if (!Array.isArray(input)) return null
  if (Array.isArray(input[0])) return { dropdown: true, options: input[0] }
  return { dropdown: input[0] === 'COMBO', options: input[1]?.options }
}

let queueWrapped = false

/** One-time setup: the queue wrapper that turns list rows into one job per
 * combination (`value_runs.js`). Installed after EPS Image Grid's own
 * `queuePrompt` wrapper (`eps_image.js` init order), so the grid sees every
 * job. Everything else here is per-instance, done in `attach()`. */
export function init() {
  if (queueWrapped || typeof api.queuePrompt !== 'function') return
  queueWrapped = true
  api.queuePrompt = queueEachCombination(api.queuePrompt, {
    describeInput,
    onQueued: (total) =>
      showToast('info', NODE_TITLE, `Queued ${total} runs, one per combination.`, { warn }),
    onStopped: (queued, total) =>
      showToast(
        'error',
        NODE_TITLE,
        `Stopped after queueing ${queued} of ${total} runs. The ones already queued will still run.`,
        { warn }
      )
  })
}

/**
 * Per-node-instance attach; no-op unless *node* is an EPSNumberController.
 * Never throws (FORMAT.md section 7/8) -- every failure is logged via
 * `console.warn` and leaves the node's plain (visible, unstyled) `values`
 * widget fully functional on its own.
 */
export function attach(node) {
  try {
    if (!node) return
    if (nodeClassOf(node) !== CLASS_ID) return
    if (attachedNodes.has(node)) return
    if (typeof node.addDOMWidget !== 'function') {
      warn('this ComfyUI frontend has no addDOMWidget; number controller panel not attached')
      return
    }
    const widget = findWidget(node, VALUES_WIDGET_NAME)
    if (!widget) {
      warn(
        'EPSNumberController node is missing its `values` widget; panel not attached'
      )
      return
    }
    attachedNodes.add(node)

    hideValuesWidget(node, widget)

    // `lastRowCount: null` -- `growNodeToFitRows`'s own docstring: `null`
    // means "no baseline yet", so its very first call trusts whatever size
    // the node already has (only enforcing the floor) instead of computing
    // a delta against a row count that never actually preceded it.
    const state = { node, widget, rows: [], root: null, listEl: null, domWidget: null, lastRowCount: null, settledValues: '{}', problems: new Map(), toldProblems: new Map() }
    buildUi(state)
    wireRowSync(state)
    wireTypeVeto(node)

    // Universal State Controller Apply fix (module docstring): publish this
    // node's reload seam and make sure the one shared subscription to the
    // announce event is installed.
    node.__epsNcReload = () => {
      // An Apply replaces `values` WHOLESALE from outside this file's own
      // increment-by-one row logic -- forget the growth baseline first so
      // `growNodeToFitRows`'s delta is computed against the node's CURRENT
      // size, not a stale pre-Apply row count (picker.js's identical
      // `reloadFromWidget` fix, owner report 2026-08-14: compounding growth
      // on every reload -- `growNodeToFitRows`'s own docstring).
      state.lastRowCount = null
      if (widget) {
        widget.value = serializeValues(
          keepUnplugMemory(parseValues(state.settledValues), parseValues(widget.value), node)
        )
      }
      syncNode(state)
    }
    installExternalWriteSubscription()

    // The re-render law's other race leg (module docstring): `onConfigure`
    // is the one hook that fires AFTER `configure()` has restored
    // `widget.value` for both a whole-workflow load and a paste
    // (distributor.js's/checkpoint_switcher.js's identical citation of this
    // ordering). Chained, never replaced.
    chainHook(
      node,
      'onConfigure',
      function (info) {
        restampRememberedLinks(this, configuredAsCopy(info))
        // Same reset, same reason as `__epsNcReload` above: `configure()`
        // just replaced `widget.value` (and `node.size`) WHOLESALE, so the
        // pre-restore row count in `state.lastRowCount` must not be diffed
        // against the freshly-restored one.
        state.lastRowCount = null
        syncNode(state)
      },
      { warn, label: 'post-configure sync' }
    )

    // Settle once now: covers a FRESH node (nothing to restore -- collapses
    // to one blank row) and the other race order, a value already sitting
    // on the widget by attach time (module docstring). A genuine reload's
    // real value still arrives correctly via the onConfigure wrap above,
    // strictly after this.
    syncNode(state)
  } catch (error) {
    warn('attach failed', error)
  }
}
