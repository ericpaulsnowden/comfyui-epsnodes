/**
 * Hidden plumbing widgets get no input socket (owner report 2026-12-09).
 *
 * Every widget ComfyUI builds from INPUT_TYPES also gets an input socket, and
 * `"hidden": True` hides only the widget's row, not that socket. A hidden
 * widget has no row to anchor its socket, so litegraph parks the socket at the
 * top of the node -- on top of the first real input. Dragging a link onto a
 * Prompt Notebook's `text` input could land on the invisible `file` socket
 * instead (four hidden sockets were stacked there), and the run then tried to
 * open a "notebook" named after the upstream prompt:
 * `could not read r34l1sm` (the first word of the prompt). The canvas draws a
 * widget socket while a link of a matching type is being dragged, which is
 * how the stray dot showed up.
 *
 * This removes those sockets from every EPSNodes node. A link already plugged
 * into one is always a mistake (nothing in the pack drives a hidden widget from
 * upstream; the defensive "is it wired?" checks in switcher.js and
 * checkpoint_switcher.js only existed because the socket did), so it is
 * removed, with one toast per batch, and the widget's own value is used again.
 *
 * WHEN matters. Removing a socket shifts the slot number of every input after
 * it. A saved workflow's links name their target by slot number, and the
 * frontend only matches them back to sockets by name at the very end of a load
 * (`realignInputLinkSlots`, frontend 1.61). Removing the sockets at
 * `nodeCreated`, before that, mis-targeted saved links on the rig: a correct
 * link into `text` was lost and a stray one into `file` came back on `text`.
 * So the removal is deferred to the next task, after the synchronous load,
 * paste or undo has finished; then `removeInput` re-numbers the remaining
 * links itself (rig-verified on frontend 1.61.13, both renderers).
 *
 * Which widgets: exactly those whose Python input spec says `"hidden": True`
 * (DEVELOPING.md §7: every plumbing widget carries it), read from the node
 * definition so Python stays the one source of truth. Widgets stay as they
 * are: they still serialize and still reach Python at queue time, the same way
 * ComfyUI's own socketless widgets (upload buttons) do.
 */
import { chainHook } from './panel_helpers.js'
import { loggerFor, showToast } from './api.js'

const { warn } = loggerFor('[EPSNodes hidden sockets]')

/** Category prefix every EPSNodes node registers under (DEVELOPING.md §1). */
const PACK_CATEGORY = 'EPSNodes'

const guardedNodes = new WeakSet()

/** The node definition ComfyUI built *node* from, or null. */
function nodeDefOf(node) {
  return node?.constructor?.nodeData ?? node?.nodeData ?? null
}

/** True when *node* is one of this pack's Python-backed nodes. */
export function isPackNode(node) {
  const category = nodeDefOf(node)?.category
  return typeof category === 'string' && (category === PACK_CATEGORY || category.startsWith(`${PACK_CATEGORY}/`))
}

/**
 * Names of the inputs *nodeDef* declares with `hidden: true`. Reads the V1
 * shape (`input.required/optional[name] = [type, options]`) and falls back to
 * V2 (`inputs[name].hidden`), since the frontend has carried both.
 * @param {object|null} nodeDef @returns {Set<string>}
 */
export function hiddenInputNames(nodeDef) {
  const names = new Set()
  if (!nodeDef || typeof nodeDef !== 'object') return names
  for (const group of ['required', 'optional']) {
    const specs = nodeDef.input?.[group]
    if (!specs || typeof specs !== 'object') continue
    for (const [name, spec] of Object.entries(specs)) {
      if (Array.isArray(spec) && spec[1] && spec[1].hidden === true) names.add(name)
    }
  }
  const v2 = nodeDef.inputs
  if (v2 && typeof v2 === 'object') {
    for (const [name, spec] of Object.entries(v2)) {
      if (spec && spec.hidden === true) names.add(name)
    }
  }
  return names
}

let pendingRemovedLinks = 0

/** One toast per batch (a whole workflow load), however many links went. */
function noteRemovedLink() {
  if (pendingRemovedLinks === 0) {
    setTimeout(() => {
      const total = pendingRemovedLinks
      pendingRemovedLinks = 0
      showToast(
        'warn',
        'EPSNodes: removed links into hidden settings',
        `${total} link${total === 1 ? ' was' : 's were'} plugged into a hidden internal setting ` +
          "(such as a Prompt Notebook's file). Reconnect each one to the input you meant, " +
          'usually "text". The browser console names the nodes.',
        { warn }
      )
    }, 0)
  }
  pendingRemovedLinks++
}

/**
 * Removes the input sockets of *node*'s hidden widgets, dropping any link
 * plugged into one. Call it on a fully configured node (see the module
 * docstring); `attachHiddenSocketGuard` does the scheduling. Returns how many
 * sockets were removed.
 * @param {object} node @returns {number}
 */
export function dropHiddenWidgetSockets(node) {
  if (!isPackNode(node) || !Array.isArray(node.inputs)) return 0
  const hidden = hiddenInputNames(nodeDefOf(node))
  if (hidden.size === 0) return 0
  let removed = 0
  // Back to front, so removing one never shifts an index still to visit.
  for (let index = node.inputs.length - 1; index >= 0; index--) {
    const slot = node.inputs[index]
    const widgetName = slot?.widget?.name
    if (!widgetName || !hidden.has(widgetName)) continue
    if (slot.link != null) {
      warn(
        `${node.title || node.type} #${node.id}: removed a link into the hidden "${widgetName}" setting. ` +
          'It is internal and only set by the node itself; the node uses its own value again.'
      )
      node.disconnectInput?.(index)
      noteRemovedLink()
    }
    node.removeInput(index)
    removed++
  }
  if (removed) node.setDirtyCanvas?.(true, true)
  return removed
}

const scheduledNodes = new WeakSet()

/** Runs `dropHiddenWidgetSockets(node)` once, after the current task. */
export function scheduleDrop(node) {
  if (scheduledNodes.has(node)) return
  scheduledNodes.add(node)
  setTimeout(() => {
    scheduledNodes.delete(node)
    try {
      dropHiddenWidgetSockets(node)
    } catch (error) {
      warn('dropping hidden sockets failed', error)
    }
  }, 0)
}

/**
 * `nodeCreated` hook body: drops the sockets once creation (and any load or
 * paste configure that follows it in the same task) is done, and again after
 * every later configure (undo, reload). Install-once per node.
 * @param {object} node
 */
export function attachHiddenSocketGuard(node) {
  if (!isPackNode(node) || guardedNodes.has(node)) return
  guardedNodes.add(node)
  scheduleDrop(node)
  chainHook(
    node,
    'onConfigure',
    function () {
      scheduleDrop(this)
    },
    { warn, label: 'hidden sockets (onConfigure)' }
  )
}
