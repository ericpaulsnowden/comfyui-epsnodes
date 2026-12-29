/**
 * @file Comma lists in the EPS Value Controller (FORMAT.md section 6.17,
 * "Several values in one row"): `2.0, 4.0` in a number or dropdown row means
 * "run the workflow once with each". This file owns the two halves that need
 * no panel: reading a box as a list, and turning ONE queued prompt into one
 * prompt per combination. `number_controller.js` imports it for the readout
 * and installs the queue wrapper from its `init()`.
 *
 * **Separate queue jobs, not a list output (owner decision 2026-12-28).** Each
 * job carries plain single values, so a result is saved as soon as it is made,
 * the rest can be cancelled, each saved file records exactly its own values,
 * and a list of images upstream is crossed with the values instead of being
 * zipped against them by core's repeat-last rule.
 *
 * **Why each varying row gets its own copy of the node.** Core's cache key for
 * a node includes every widget of every ancestor. With one shared node, a job
 * that only changes `Upscale Factor` would also re-run a sampler whose `steps`
 * comes from another row of the same controller, once per job. So in the API
 * prompt (never in the workflow) a varying row is served by its own copy of
 * the controller, and the original keeps only the rows that stay the same,
 * byte-identical in every job.
 *
 * Import-free on purpose: everything environmental is passed in, so
 * `tests/test_value_runs_js.py` runs the real file under Node.
 */

export const CONTROLLER_CLASS = 'EPSNumberController'

/** `{Row Name}` inside a text row. Mirrors `_PLACEHOLDER_RE` in
 * nodes_number_controller.py, which does the actual filling in. */
const PLACEHOLDER_RE = /\{([^{}]+)\}/g

// ---------------------------------------------------------------------------
// Reading one box as a list. Both return null for "not a list": no comma, or
// (numbers) a piece that is not a number.
// ---------------------------------------------------------------------------

/** `"2.0, 4"` -> `[2, 4]`. Empty pieces are ignored, so a trailing comma is
 * harmless. */
export function splitNumbers(text) {
  if (typeof text !== 'string' || !text.includes(',')) return null
  const pieces = text.split(',').map((piece) => piece.trim()).filter(Boolean)
  if (pieces.length === 0) return null
  const numbers = pieces.map(Number)
  return numbers.every(Number.isFinite) ? numbers : null
}

/**
 * `"euler, heun"` -> `['euler', 'heun']`. *options* is the dropdown's list
 * when it is known: an option that itself contains a comma is then kept
 * whole, alone (null: not a list) or inside a longer list (the longest run of
 * pieces that spells an option wins).
 */
export function splitChoices(text, options) {
  if (typeof text !== 'string' || !text.includes(',')) return null
  const known = Array.isArray(options) ? options : []
  if (known.includes(text)) return null
  const pieces = text.split(',')
  const choices = []
  for (let i = 0; i < pieces.length; ) {
    let end = pieces.length
    while (end > i + 1 && !known.includes(pieces.slice(i, end).join(',').trim())) end--
    const choice = pieces.slice(i, end).join(',').trim()
    if (choice) choices.push(choice)
    i = end
  }
  return choices.length > 0 ? choices : null
}

/** School rounding, matching the backend's INT coercion (2.5 -> 3, -2.5 -> -3). */
function roundHalfAway(value) {
  return Math.sign(value) * Math.round(Math.abs(value))
}

/**
 * The distinct values one stored row *entry* will run with, or null when it is
 * a single ordinary value. *dropdown* is `{ options }` when the row feeds a
 * dropdown, else null: plain text and on/off rows are never split. Repeats are dropped, because
 * a repeated job would be fully cached and save nothing.
 */
export function valuesOfRow(entry, dropdown) {
  if (!entry || typeof entry !== 'object' || entry.enabled === false) return null
  if (entry.type === 'STRING') {
    const choices = dropdown ? splitChoices(entry.value, dropdown.options) : null
    return choices && [...new Set(choices)]
  }
  if (entry.type === 'BOOLEAN') return null // an on/off row takes one value
  const numbers = splitNumbers(entry.value)
  if (!numbers) return null
  return [...new Set(entry.type === 'INT' ? numbers.map(roundHalfAway) : numbers)]
}

// ---------------------------------------------------------------------------
// One prompt -> one prompt per combination
// ---------------------------------------------------------------------------

function parseRows(raw) {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && Number.isInteger(value[1])
}

/** Every node id a run of *targets* needs (a partial "run this node" queue);
 * all of *output* when no targets are given. */
function neededIds(output, targets) {
  if (!Array.isArray(targets) || targets.length === 0) return new Set(Object.keys(output))
  const needed = new Set()
  const pending = targets.map(String)
  while (pending.length > 0) {
    const id = pending.pop()
    if (needed.has(id) || !output[id]) continue
    needed.add(id)
    for (const value of Object.values(output[id].inputs || {})) {
      if (isLink(value)) pending.push(String(value[0]))
    }
  }
  return needed
}

/** The saved-workflow node behind API prompt id *id* (`"3:2"` is node 2 inside
 * the subgraph that node 3 is an instance of), or null. */
function savedNodeOf(workflow, id) {
  let nodes = workflow?.nodes
  let found = null
  for (const part of String(id).split(':')) {
    found = Array.isArray(nodes) ? nodes.find((node) => String(node?.id) === part) : null
    if (!found) return null
    nodes = workflow?.definitions?.subgraphs?.find((graph) => graph?.id === found.type)?.nodes
  }
  return found
}

function rowName(entry, key) {
  return (typeof entry?.name === 'string' && entry.name.trim()) || key
}

/** Whether text row *entry* names any row of *keys* in a `{placeholder}`. */
function mentionsAny(entry, rows, keys) {
  if (typeof entry?.value !== 'string') return false
  const names = new Set([...keys].map((key) => rowName(rows[key], key).toLowerCase()))
  return [...entry.value.matchAll(PLACEHOLDER_RE)].some((match) =>
    names.has(match[1].trim().toLowerCase())
  )
}

/**
 * Every controller in the prompt that has at least one list row in use, as
 * `{ ids, saved, raw, rows, uses, axes }`: *uses* are the links reading it, *axes*
 * `[{ key, values }]` in row order. A row counts only when something that will
 * run reads it, so an unticked, unwired or bypassed row never multiplies.
 * Instances of one subgraph share the one saved node, so they are ONE
 * controller here -- its rows vary together, not against each other.
 */
function findControllers(data, targets, describeInput) {
  const output = data?.output || {}
  const byNode = new Map()
  const byId = new Map()
  for (const [id, node] of Object.entries(output)) {
    if (node?.class_type !== CONTROLLER_CLASS || typeof node.inputs?.values !== 'string') continue
    const saved = savedNodeOf(data.workflow, id)
    const group = byNode.get(saved || id) || {
      ids: [], saved, raw: node.inputs.values, rows: parseRows(node.inputs.values), uses: []
    }
    group.ids.push(id)
    byNode.set(saved || id, group)
    byId.set(id, group)
  }
  if (byId.size === 0) return []

  for (const id of neededIds(output, targets)) {
    for (const [input, value] of Object.entries(output[id]?.inputs || {})) {
      const group = isLink(value) && byId.get(String(value[0]))
      if (group) {
        group.uses.push({ id, input, from: String(value[0]), key: `num_${value[1] + 1}` })
      }
    }
  }

  const found = []
  for (const group of byNode.values()) {
    const axes = []
    for (const key of [...new Set(group.uses.map((use) => use.key))].sort(
      (a, b) => Number(a.slice(4)) - Number(b.slice(4))
    )) {
      const values = valuesOfRow(group.rows[key], dropdownOf(group, key, output, describeInput))
      if (values) axes.push({ key, values })
    }
    if (axes.length > 0) found.push({ ...group, axes })
  }
  return found
}

/** `{ options }` when row *key* feeds a dropdown, else null: from the reading
 * node's own definition, or from the type the socket had when saved for a node
 * whose definition does not say. */
function dropdownOf(group, key, output, describeInput) {
  for (const use of group.uses) {
    if (use.key !== key) continue
    const described = describeInput?.(output[use.id].class_type, use.input)
    if (described?.dropdown) return { options: described.options }
  }
  const saved = group.saved?.outputs?.[Number(key.slice(4)) - 1]?.type
  return saved === 'COMBO' || Array.isArray(saved) ? { options: undefined } : null
}

/** *rows* with each axis set to its value for run number *run*. The first
 * axis changes on every run, the next once the first has gone round, ... */
function rowsForRun(rows, axes, run) {
  const next = { ...rows }
  for (const { key, values, stride } of axes) {
    next[key] = { ...rows[key], value: values[Math.floor(run / stride) % values.length] }
  }
  return next
}

/** *output* with controller *group* set to run *run* -- file header, "Why each
 * varying row gets its own copy". Returns a new prompt; shares what is unchanged. */
function promptForRun(output, group, rows) {
  const axisKeys = new Set(group.axes.map((axis) => axis.key))
  const varying = new Set(
    group.uses
      .map((use) => use.key)
      .filter(
        (key) =>
          axisKeys.has(key) ||
          (group.rows[key]?.type === 'STRING' && mentionsAny(group.rows[key], group.rows, axisKeys))
      )
  )
  const steady = Object.fromEntries(
    Object.entries(group.rows).filter(([key]) => !axisKeys.has(key) && !varying.has(key))
  )
  const next = { ...output }
  const withValues = (id, values) => ({
    ...output[id],
    inputs: { ...output[id].inputs, values: JSON.stringify(values) }
  })
  for (const id of group.ids) next[id] = withValues(id, steady)
  for (const { id, input, from, key } of group.uses) {
    if (!varying.has(key)) continue
    const copyId = `${from}_${key}`
    // An axis row needs only itself; a text row needs the rows it names.
    next[copyId] ??= withValues(from, axisKeys.has(key) ? { [key]: rows[key] } : rows)
    next[id] = {
      ...next[id],
      inputs: { ...next[id].inputs, [input]: [copyId, Number(key.slice(4)) - 1] }
    }
  }
  return next
}

/** *stored* (a saved node's widget values: an array, or an object keyed by
 * widget name) with *from* replaced by *to*. */
function patchStoredValues(stored, { from, to }) {
  const patch = (value) => (value === from ? to : value)
  if (Array.isArray(stored)) return stored.map(patch)
  if (!stored || typeof stored !== 'object') return stored
  return Object.fromEntries(Object.entries(stored).map(([name, value]) => [name, patch(value)]))
}

/** *workflow* with each saved controller's `values` replaced, so the file a run
 * saves reopens with that run's single values. Shallow copies along the way.
 * Newer frontends save widget values twice and load `widgets_values_named` in
 * preference (rig-verified on 1.62.4), so both are patched. */
function workflowForRun(workflow, replacements) {
  if (!workflow || replacements.size === 0) return workflow
  const swap = (node) => {
    const change = replacements.get(node)
    if (!change) return node
    const next = { ...node }
    for (const field of ['widgets_values', 'widgets_values_named']) {
      if (field in node) next[field] = patchStoredValues(node[field], change)
    }
    return next
  }
  const swapNodes = (graph) =>
    Array.isArray(graph?.nodes) ? { ...graph, nodes: graph.nodes.map(swap) } : graph
  const next = swapNodes(workflow)
  const subgraphs = workflow.definitions?.subgraphs
  if (!Array.isArray(subgraphs)) return next
  return { ...next, definitions: { ...workflow.definitions, subgraphs: subgraphs.map(swapNodes) } }
}

/**
 * The prompts to queue in place of *data* (`{ output, workflow }`), one per
 * combination, in run order -- or null when no row in use holds a list and
 * *data* goes out untouched. *describeInput(classType, inputName)* answers
 * `{ dropdown, options }` for an input. Never mutates *data*.
 */
export function expandPrompt(data, { targets, describeInput } = {}) {
  const groups = findControllers(data, targets, describeInput)
  if (groups.length === 0) return null
  let total = 1
  for (const group of groups) {
    for (const axis of group.axes) {
      axis.stride = total
      total *= axis.values.length
    }
  }
  return Array.from({ length: total }, (_, run) => {
    let output = data.output
    const replacements = new Map()
    for (const group of groups) {
      const rows = rowsForRun(group.rows, group.axes, run)
      output = promptForRun(output, group, rows)
      if (group.saved) replacements.set(group.saved, { from: group.raw, to: JSON.stringify(rows) })
    }
    return { ...data, output, workflow: workflowForRun(data.workflow, replacements) }
  })
}

/** Cheap look before the real work: is there a controller with a comma in it?
 * Answers false on anything odd, so a prompt this file has no business with
 * can never be held up by it. */
function mayHoldLists(data) {
  try {
    return Object.values(data?.output || {}).some(
      (node) =>
        node?.class_type === CONTROLLER_CLASS &&
        Object.values(parseRows(node.inputs?.values)).some(
          (entry) => typeof entry?.value === 'string' && entry.value.includes(',')
        )
    )
  } catch {
    return false
  }
}

/**
 * Wraps `api.queuePrompt(number, data, options, ...)`: a prompt with list rows
 * is submitted once per combination, everything else passes straight through.
 * Below the seed's "control after generate" step on purpose, so every
 * combination of one click runs with the same seed.
 *
 * The caller gets the first run's response. Jobs sent to the FRONT of the
 * queue (`number === -1`) go out last-first, since each one lands ahead of the
 * one before. A refusal part-way is reported through *onStopped(queued,
 * total)* and rethrown; what was already queued stays queued.
 */
export function queueEachCombination(original, { describeInput, onQueued, onStopped } = {}) {
  return async function (number, data, options, ...rest) {
    const runs = mayHoldLists(data)
      ? expandPrompt(data, { targets: options?.partialExecutionTargets, describeInput })
      : null
    if (!runs) return original.call(this, number, data, options, ...rest)

    const order = runs.map((_, run) => run)
    if (number === -1) order.reverse()
    let first
    let queued = 0
    for (const run of order) {
      // A caller-chosen id can name only one job.
      const own = run > 0 && options?.promptId ? { ...options, promptId: undefined } : options
      try {
        const response = await original.call(this, number, runs[run], own, ...rest)
        if (run === 0) first = response
      } catch (error) {
        if (queued > 0) onStopped?.(queued, runs.length)
        throw error
      }
      queued++
    }
    if (runs.length > 1) onQueued?.(runs.length)
    return first
  }
}
