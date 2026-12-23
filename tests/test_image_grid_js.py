"""Frontend tests for EPS Image Grid's focus-clobber root fix (FORMAT.md
§6.6, 2026-07-27).

The bug (owner-reported across several rounds: "when a new image gets added
that image becomes the focus and there is no way to get back to view the
full grid"): frontend 1.45.21 wires every node's ``onDrawBackground`` to
``updatePreviews`` (litegraphService.ts), which re-renders the node's images
FROM ``app.nodeOutputs[locator]`` whenever ``node.images !==
store.images`` -- an ARRAY-IDENTITY comparison -- and core's ``executed``
handler REPLACES that store entry with only the refs a Run reported
(deliberately just the newly-appended ones). So the pack's own full-buffer
refresh lost by construction: repair, then clobber on the very next repaint,
forever. Reproduced live before fixing; the fix makes the store and
``node.images`` share ONE array identity (``syncCoreOutputStore``), with a
synchronous merge at ``executed`` time (``installExecutedMerge``).

These tests drive the PURE exported pieces under Node
(``mergeBufferRefs``/``syncCoreOutputStore``/``setNodeImagesFromRefs``)
against the same stub-`scripts/` served layout every *_js test here uses --
including a faithful re-implementation of ``updatePreviews``' own identity
check, taken verbatim from the extracted core source, as the regression pin.
``installExecutedMerge``/``scheduleRefresh`` are closure/network-bound, so
their wiring is pinned by source-text assertions instead (the
test_frame_saver_paste_js.py convention). Skips cleanly without Node.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from nested_layout import build_layout, run_probe

REPO_ROOT = Path(__file__).resolve().parent.parent
IMAGE_GRID_JS = REPO_ROOT / "web" / "eps_image" / "image_grid.js"

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

PROBE_JS = """
globalThis.Image = class {
  set src(value) { this._src = value }
  get src() { return this._src }
}

import { app } from './scripts/app.js'
import { api } from './scripts/api.js'
import * as grid from './extensions/comfyui-epsnodes/eps_image/image_grid.js'

const R = (name) => ({ filename: name, subfolder: '', type: 'output' })
const rootGraph = {}
app.graph = rootGraph
app.nodeOutputs = {}
// The M2 batch test below exercises `notifyBatchResult`'s toast path -- a
// no-op `add` keeps it off stdout (its `console.info` fallback would
// otherwise interleave with the JSON this script writes at the very end).
app.extensionManager = { toast: { add: () => {} } }

const makeNode = (id, graph) => ({
  id, graph, imgs: null, images: undefined, imageIndex: 7,
  setDirtyCanvas() {}
})

// Core's updatePreviews trigger, verbatim from litegraphService.ts:
//   const isNewOutput = output && this.images !== output.images
const coreWouldRerender = (node) => {
  const output = app.nodeOutputs[String(node.id)]
  return !!(output && node.images !== output.images)
}

const out = {}

// ---- mergeBufferRefs ----
{
  const existing = [R('a.png'), R('b.png')]
  const m1 = grid.mergeBufferRefs(existing, [R('b.png'), R('c.png')])
  const m2 = grid.mergeBufferRefs(existing, [R('a.png')])
  const m3 = grid.mergeBufferRefs(existing, [])
  const m4 = grid.mergeBufferRefs(null, [R('x.png')])
  const m5 = grid.mergeBufferRefs(existing, [null, {}, R('d.png')])
  out.merge = {
    dedupes: m1.refs.map(r => r.filename),
    added: m1.added,
    identityWhenNothingNew: m2.refs === existing && m2.added === 0,
    identityOnEmptyIncoming: m3.refs === existing,
    nullExisting: m4.refs.map(r => r.filename),
    garbageSkipped: { names: m5.refs.map(r => r.filename), added: m5.added }
  }
}

// ---- setNodeImagesFromRefs: the load-bearing identity ----
{
  const node = makeNode(11, rootGraph)
  const refs = [R('a.png'), R('b.png'), R('c.png')]
  grid.setNodeImagesFromRefs(node, refs)
  out.set = {
    imgsLen: node.imgs.length,
    imageIndexNulled: node.imageIndex === null,
    storeHasEntry: !!app.nodeOutputs['11'],
    identityEqual: node.images === app.nodeOutputs['11'].images,
    coreWouldRerender: coreWouldRerender(node)
  }

  // The clobber sequence, replayed: core's executed handler REPLACES the
  // store with just the new ref...
  app.nodeOutputs['11'] = { images: [R('d.png')] }
  out.afterCoreReplace = { coreWouldRerender: coreWouldRerender(node) }
  // ...and the fix's executed-time merge (mergeBufferRefs +
  // setNodeImagesFromRefs, exactly what installExecutedMerge composes)
  // restores one shared identity in the same tick:
  const merged = grid.mergeBufferRefs(node.images, [R('d.png')])
  grid.setNodeImagesFromRefs(node, merged.refs)
  out.afterMerge = {
    added: merged.added,
    gridShowsAll: node.images.map(r => r.filename),
    imageIndexNulled: node.imageIndex === null,
    coreWouldRerender: coreWouldRerender(node)
  }

  // Cached re-send (same refs again): identity-preserving no-op merge, so
  // a user's focused cell must survive the store heal.
  node.imageIndex = 2
  app.nodeOutputs['11'] = { images: [R('d.png')] }
  const resend = grid.mergeBufferRefs(node.images, [R('d.png')])
  grid.syncCoreOutputStore(node, resend.refs)
  out.cachedResend = {
    added: resend.added,
    focusSurvived: node.imageIndex === 2,
    coreWouldRerender: coreWouldRerender(node)
  }
}

// ---- unchanged-content refresh preserves the user's view ----
{
  const node = makeNode(14, rootGraph)
  grid.setNodeImagesFromRefs(node, [R('a.png'), R('b.png')])
  const imgsBefore = node.imgs
  const imagesBefore = node.images
  node.imageIndex = 1 // user enlarged the second image
  // the forced post-run reconcile hands back a FRESH array, same content:
  grid.setNodeImagesFromRefs(node, [R('a.png'), R('b.png')])
  out.unchangedRefresh = {
    focusSurvived: node.imageIndex === 1,
    imgsUntouched: node.imgs === imgsBefore,
    imagesIdentityKept: node.images === imagesBefore,
    storeHealedToNodeArray: app.nodeOutputs['14'].images === imagesBefore,
    coreWouldRerender: coreWouldRerender(node)
  }
  // content actually changed -> full rebuild, back to the grid view:
  grid.setNodeImagesFromRefs(node, [R('a.png'), R('b.png'), R('c.png')])
  out.changedRefresh = {
    rebuilt: node.imgs !== imgsBefore && node.imgs.length === 3,
    backToGrid: node.imageIndex === null
  }
}

// ---- empty buffer clears the store entry ----
{
  const node = makeNode(12, rootGraph)
  grid.setNodeImagesFromRefs(node, [R('a.png')])
  grid.setNodeImagesFromRefs(node, [])
  out.empty = {
    imgsLen: node.imgs.length,
    imagesCleared: node.images === undefined,
    storeEntryDeleted: !('12' in app.nodeOutputs)
  }
}

// ---- subgraph node: store untouched ----
{
  const node = makeNode(13, { otherGraph: true })
  grid.setNodeImagesFromRefs(node, [R('a.png')])
  out.subgraph = {
    storeUntouched: !('13' in app.nodeOutputs),
    imgsStillSet: node.imgs.length === 1
  }
}

// ---- sortFilesForIngest (M1: numeric-aware ingest order) ----
{
  const files = [
    { name: 'img10.png', type: 'image/png' },
    { name: 'IMG2.png', type: 'image/png' },
    { name: 'img1.PNG', type: 'image/png' },
    { name: 'not-an-image.txt', type: 'text/plain' }, // filtered: wrong type
    { name: 'no-type.png' }, // filtered: missing type entirely
    { type: 'image/png' } // tolerated: missing name, sorts as ''
  ]
  const namesBefore = files.map((f) => f.name ?? null)
  const sorted = grid.sortFilesForIngest(files)
  out.sort = {
    names: sorted.map((f) => f.name ?? null),
    length: sorted.length,
    isNewArray: sorted !== files,
    inputUnmutated: files.map((f) => f.name ?? null).every((n, i) => n === namesBefore[i])
  }

  // Stability: two entries whose collated keys tie keep their input order.
  const tie = [
    { name: 'a.png', type: 'image/png', tag: 'first' },
    { name: 'a.png', type: 'image/png', tag: 'second' }
  ]
  out.sortStable = grid.sortFilesForIngest(tie).map((f) => f.tag)
}

// ---- imageUrlForRef / refFromImageSrc (M2: preview + epoch, rand= gone) ----
{
  const ref = { filename: 'a.png', subfolder: 'eps_image_grid/uuid1', type: 'output' }
  const plain = grid.imageUrlForRef(ref)
  const withEpoch = grid.imageUrlForRef(ref, { epoch: 7 })
  const withEpochAgain = grid.imageUrlForRef(ref, { epoch: 7 })
  const withDifferentEpoch = grid.imageUrlForRef(ref, { epoch: 8 })
  const preview = grid.imageUrlForRef(ref, { preview: true, epoch: 7 })
  // The test stub's `api.apiURL` is the identity function, so these come
  // back relative (`/view?...`) -- a real browser only ever assigns an
  // already-absolute `.src`, so this prepends a fake origin to simulate
  // that before round-tripping through `refFromImageSrc` (which does
  // `new URL(src)` with no base).
  const paramOrder = Array.from(new URL('http://x' + preview).searchParams.keys())
  const roundTrip = grid.refFromImageSrc('http://x' + preview)
  out.imageUrl = {
    noRandAnywhere: ![plain, withEpoch, preview].some((u) => u.includes('rand=')),
    stableForEqualInputs: withEpoch === withEpochAgain,
    differsByEpoch: withEpoch !== withDifferentEpoch,
    defaultEpochIsZero: plain.includes('v=0'),
    paramOrder,
    roundTrip
  }
}

// ---- addFilesToBuffer: batch order, hoisted refresh, epoch threading ----
// (the roadmap's M0 probe, extended for M2's rewrite of the same loop)
{
  const node = makeNode(21, rootGraph)
  node.properties = { uuid: '11111111-1111-1111-1111-111111111111' }

  const calls = []
  let addCallCount = 0
  let refreshCount = 0
  // Counts store WRITES for this node's own locator -- the store write
  // happens once per `setNodeImagesFromRefs` refresh (`syncCoreOutputStore`
  // -- see the identity tests above), so this is a direct spy on "how many
  // times did the display actually refresh".
  app.nodeOutputs = new Proxy(app.nodeOutputs, {
    set(target, prop, value) {
      if (prop === String(node.id)) refreshCount++
      target[prop] = value
      return true
    }
  })

  // A recording `api.fetchApi` stub -- reassigning the shared stub module's
  // export is deliberate (its docstring at the top of this file notes it's
  // a mutable object for exactly this). Real `File` instances (not plain
  // `{name, type}` objects) so `FormData.get('image')` hands the upload
  // route its name back, letting the stub prove upload/add ORDER without
  // needing to actually parse multipart bytes.
  api.fetchApi = async (route, options) => {
    const record = { route, method: options?.method }
    calls.push(record)
    if (route === '/upload/image') {
      const uploaded = options.body.get('image')
      record.uploadedName = uploaded?.name
      return {
        ok: true,
        json: async () => ({ name: uploaded?.name, subfolder: '', type: 'input' })
      }
    }
    if (route === '/eps_image_grid/add') {
      const body = JSON.parse(options.body)
      record.addFilename = body.filename
      addCallCount++
      // A growing buffer -- images.length increases by exactly one per
      // add, so the skip-detection heuristic sees "added", never "skipped".
      const images = Array.from({ length: addCallCount }, (_, i) => R(`buffered-${i}.png`))
      return {
        ok: true,
        json: async () => ({ ok: true, uuid: body.uuid, images, generation: 42 })
      }
    }
    return { ok: true, json: async () => ({}) }
  }

  const files = [
    new File(['x'], 'img10.png', { type: 'image/png' }),
    new File(['x'], 'img2.png', { type: 'image/png' }),
    new File(['x'], 'img1.png', { type: 'image/png' })
  ]
  const sorted = grid.sortFilesForIngest(files)
  const returned = await grid.addFilesToBuffer(node, sorted)

  out.batch = {
    sortedNames: sorted.map((f) => f.name),
    uploadOrder: calls.filter((c) => c.route === '/upload/image').map((c) => c.uploadedName),
    addOrder: calls.filter((c) => c.route === '/eps_image_grid/add').map((c) => c.addFilename),
    uploadCount: calls.filter((c) => c.route === '/upload/image').length,
    addCount: calls.filter((c) => c.route === '/eps_image_grid/add').length,
    refreshCount,
    returnedTrue: returned === true
  }
}

// ---- sortFilesForIngest: path-aware order (M3 folder picker) ----
{
  const files = [
    { name: 'img1.png', webkitRelativePath: 'shots/10/img1.png', type: 'image/png' },
    { name: 'img2.png', webkitRelativePath: 'shots/2/img2.png', type: 'image/png' },
    { name: 'img10.png', webkitRelativePath: 'shots/2/img10.png', type: 'image/png' },
    // No `webkitRelativePath` at all -- a plain multi-select mixed into
    // the same call (mixed presence). Falls back to `.name`; 'root.png'
    // collates before 'shots/...' ('r' < 's').
    { name: 'root.png', type: 'image/png' },
    // Wrong type -- the folder picker's ONLY filter (`accept` does
    // nothing on a directory input), must still be dropped.
    { name: 'ignored.txt', webkitRelativePath: 'shots/2/ignored.txt', type: 'text/plain' }
  ]
  const sorted = grid.sortFilesForIngest(files)
  out.folderSort = {
    order: sorted.map((f) => f.webkitRelativePath || f.name),
    length: sorted.length
  }
}

// ---- FOLDER_WARN_THRESHOLD (M3 foot-gun guard) ----
out.folderThreshold = {
  value: grid.FOLDER_WARN_THRESHOLD,
  isNumber: typeof grid.FOLDER_WARN_THRESHOLD === 'number'
}

// ---- delete: a removal always returns to grid view (M5 un-deferred) ----
// `setNodeImagesFromRefs` is the ONLY place `imageIndex` is ever written
// after a display refresh (the delete feature itself has no index math of
// its own -- it just hands `/remove`'s whole-remaining-buffer response to
// this, same as every other add/refresh path). This replays exactly that:
// a 3-image grid with the SECOND tile focused, then a refresh reflecting
// that tile's removal (2 images left, shifted).
{
  const node = makeNode(31, rootGraph)
  grid.setNodeImagesFromRefs(node, [R('a.png'), R('b.png'), R('c.png')])
  node.imageIndex = 1 // user had "b.png" enlarged -- then deletes it
  grid.setNodeImagesFromRefs(node, [R('a.png'), R('c.png')]) // /remove's response: b.png gone
  out.deleteFocus = {
    backToGrid: node.imageIndex === null,
    remaining: node.images.map((r) => r.filename)
  }

  // Deleting a tile that was NOT focused must equally drop back to grid --
  // content changed either way, so there is no special-cased "keep focus
  // if the deleted one wasn't focused" branch to verify separately.
  const node2 = makeNode(32, rootGraph)
  grid.setNodeImagesFromRefs(node2, [R('a.png'), R('b.png'), R('c.png')])
  node2.imageIndex = 0 // focused on "a.png", but "c.png" gets deleted instead
  grid.setNodeImagesFromRefs(node2, [R('a.png'), R('b.png')])
  out.deleteFocusUnrelatedTile = {
    backToGrid: node2.imageIndex === null,
    remaining: node2.images.map((r) => r.filename)
  }
}

// ---- basenameForUpload (2026-07-29 folder-upload fix) ----
out.basenames = [
  { name: 'Eric/IMG_1865.PNG' },
  { name: 'Eric' + String.fromCharCode(92) + 'IMG_1865.PNG' }, // backslash, escaping-proof
  { name: 'shots/2/IMG_1865.PNG' },
  { name: 'plain.png' },
  { name: '' },
  { name: '   ' },
  null
].map((f) => grid.basenameForUpload(f))

// ---- 2026-08-21 perf round: per-frame keys, the frame route, Image reuse
// + key adoption, the focused full-res swap ----
{
  const U = '11111111-1111-1111-1111-111111111111'
  const B = (name, mtime) => ({
    filename: name, subfolder: `eps_image_grid/${U}`, type: 'output', ...(mtime ? { mtime } : {})
  })

  // URL shapes
  const keyed = B('0001.png', 1700000000123)
  const thumb = grid.thumbUrlForRef(keyed, { epoch: 7 })
  const thumbOtherEpoch = grid.thumbUrlForRef(B('0001.png', 1700000000123), { epoch: 8 })
  const thumbKeyless = grid.thumbUrlForRef(B('0001.png'), { epoch: 7 })
  const foreignRef = { filename: 'x.png', subfolder: 'other', type: 'output' }
  const thumbForeign = grid.thumbUrlForRef(foreignRef, { epoch: 7 })
  const full = grid.imageUrlForRef(keyed, { epoch: 7 })
  const thumbUrl = new URL('http://x' + thumb)
  out.perfUrls = {
    thumbPath: thumbUrl.pathname,
    thumbParams: Array.from(thumbUrl.searchParams.keys()),
    thumbUuid: thumbUrl.searchParams.get('uuid'),
    thumbPreview: thumbUrl.searchParams.get('preview'),
    thumbV: thumbUrl.searchParams.get('v'),
    stableAcrossEpochsWhenKeyed: thumb === thumbOtherEpoch,
    keylessFallsBackToEpoch: new URL('http://x' + thumbKeyless).searchParams.get('v') === '7',
    foreignFallsBackToView:
      thumbForeign.startsWith('/view?') && thumbForeign.includes('preview=webp%3B80'),
    fullResUsesMtime:
      full.startsWith('/view?') &&
      new URL('http://x' + full).searchParams.get('v') === '1700000000123',
    roundTrip: grid.refFromImageSrc('http://x' + thumb),
    noPreviewStillParses: grid.refFromImageSrc('http://x' + thumb.replace('preview=webp%3B80&', ''))
  }

  // Reuse: an append must not rebuild the unchanged frames' <img>s.
  const node = makeNode(41, rootGraph)
  grid.setNodeImagesFromRefs(node, [B('0001.png', 1000), B('0002.png', 2000)])
  const before = node.imgs.slice()
  grid.setNodeImagesFromRefs(node, [B('0001.png', 1000), B('0002.png', 2000), B('0003.png', 3000)])
  out.reuse = {
    firstTwoReused: node.imgs[0] === before[0] && node.imgs[1] === before[1],
    thirdIsNew: !before.includes(node.imgs[2]),
    thirdSrcIsFrameRoute: node.imgs[2].src.startsWith('/eps_image_grid/frame?'),
    length: node.imgs.length,
    backToGrid: node.imageIndex === null
  }

  // Adopt: the executed merge brings a KEYLESS ref (core's ui.images); the
  // forced /list then keys it -- same arrays, no rebuild, no reload.
  const node2 = makeNode(42, rootGraph)
  grid.setNodeImagesFromRefs(node2, [B('0001.png', 1000)])
  const merged = grid.mergeBufferRefs(node2.images, [B('0002.png')])
  grid.setNodeImagesFromRefs(node2, merged.refs)
  const imgsAfterMerge = node2.imgs
  const imagesAfterMerge = node2.images
  const keylessSrc = node2.imgs[1].src
  node2.imageIndex = 1 // the user focuses the new one before the reconcile lands
  grid.setNodeImagesFromRefs(node2, [B('0001.png', 1000), B('0002.png', 2000)]) // the forced /list
  const adoptedElement = node2.imgs[1]
  const afterAdopt = {
    sameImgsArray: node2.imgs === imgsAfterMerge,
    sameImagesArray: node2.images === imagesAfterMerge, // the store identity, mutated in place
    mtimeAdoptedInPlace: node2.images[1].mtime === 2000,
    srcUntouched: adoptedElement.src === keylessSrc,
    focusKept: node2.imageIndex === 1
  }
  grid.setNodeImagesFromRefs(node2, [B('0001.png', 1000), B('0002.png', 2000), B('0003.png', 3000)])
  out.adopt = {
    keylessSrcUsedTheEpochFallback: new URL('http://x' + keylessSrc).searchParams.get('v') === '0',
    ...afterAdopt,
    laterRebuildReusedTheAdopted: node2.imgs[1] === adoptedElement
  }

  // Changed mtime for the same name = content change (a Clear + re-add from
  // another browser reusing `0001.png`): that image rebuilds, others reuse.
  const node3 = makeNode(43, rootGraph)
  grid.setNodeImagesFromRefs(node3, [B('0001.png', 1000), B('0002.png', 2000)])
  const b3 = node3.imgs.slice()
  node3.imageIndex = 0
  grid.setNodeImagesFromRefs(node3, [B('0001.png', 1000), B('0002.png', 9999)])
  out.changedMtime = {
    firstReused: node3.imgs[0] === b3[0],
    secondRebuilt: node3.imgs[1] !== b3[1],
    backToGrid: node3.imageIndex === null,
    newSrcCarriesNewKey: new URL('http://x' + node3.imgs[1].src).searchParams.get('v') === '9999'
  }

  // Focused full-res swap (ensureFocusedFullRes, driven by the draw wrap).
  const node4 = makeNode(44, rootGraph)
  grid.setNodeImagesFromRefs(node4, [B('0001.png', 1000), B('0002.png', 2000)])
  const arr4 = node4.imgs
  const thumbs4 = node4.imgs.slice()
  node4.imageIndex = 1
  grid.ensureFocusedFullRes(node4)
  const pendingStillThumb = node4.imgs[1] === thumbs4[1]
  const fullImg = thumbs4[1].__epsFull
  const fullSrc = fullImg ? fullImg.src : null
  fullImg.onload() // the browser finishes loading the full frame
  grid.ensureFocusedFullRes(node4)
  const swapped = node4.imgs[1] === fullImg && node4.imgs[0] === thumbs4[0] && node4.imgs === arr4
  node4.imageIndex = null // Escape / the x button / a click back to the grid
  grid.ensureFocusedFullRes(node4)
  const restored = node4.imgs[1] === thumbs4[1] && node4.imgs === arr4
  node4.imageIndex = 1
  grid.ensureFocusedFullRes(node4)
  const instantReswap = node4.imgs[1] === fullImg
  node4.imageIndex = 0 // arrow key to the other tile
  grid.ensureFocusedFullRes(node4)
  const movedRestoresPrevious = node4.imgs[1] === thumbs4[1]
  out.focusSwap = {
    pendingStillThumb,
    fullSrcIsCoreViewFullRes:
      typeof fullSrc === 'string' && fullSrc.startsWith('/view?') && !fullSrc.includes('preview='),
    swapped,
    restored,
    instantReswap,
    movedRestoresPrevious,
    imagesUntouched: node4.images.length === 2 && node4.images[1].filename === '0002.png'
  }
}

// ---- Focused Emit (owner ask 2026-08-23): view<->widget sync + restore ----
{
  const R3 = (name) => ({ filename: name, subfolder: '', type: 'output' })

  function makeGridNode(id, { mode = 'Emit', focusValue = '' } = {}) {
    const calls = []
    const modeWidget = { name: 'mode', value: mode }
    const focusWidget = {
      name: 'focus',
      value: focusValue,
      callback: (v) => calls.push(v)
    }
    const node = {
      id,
      graph: rootGraph,
      imgs: null,
      images: undefined,
      imageIndex: null,
      widgets: [modeWidget, focusWidget],
      setDirtyCanvas() {}
    }
    return { node, modeWidget, focusWidget, calls }
  }

  // currentFocusedFrameId: pure resolution of imageIndex -> a frame filename
  {
    const { node } = makeGridNode(101)
    const unfocused = grid.currentFocusedFrameId(node)
    node.images = [R3('a.png'), R3('b.png')]
    node.imageIndex = 1
    const focused = grid.currentFocusedFrameId(node)
    node.imageIndex = 5 // stale/out-of-range -- a transient mid-rebuild state
    const outOfBounds = grid.currentFocusedFrameId(node)
    out.focusId = { unfocused, focused, outOfBounds }
  }

  // One frame, then more: core enlarges a lone image by itself
  // (`renderPreview`: `imageIndex = 0`), which is not the user's choice.
  {
    const { node, modeWidget, focusWidget } = makeGridNode(110, { mode: 'Emit' })
    grid.setNodeImagesFromRefs(node, [R3('a.png')])
    node.imageIndex = 0
    grid.syncFocusFromView(node)
    const alone = { focus: focusWidget.value, label: modeWidget.label ?? null }
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('b.png')])
    grid.restoreFocusedView(node)
    grid.syncFocusFromView(node)
    out.focusLoneFrame = { alone, focus: focusWidget.value, index: node.imageIndex }
  }

  // syncFocusFromView: writes the widget + fires its callback on a REAL
  // change, no-ops (no re-fire) when the resolved value hasn't changed.
  {
    const { node, focusWidget, calls } = makeGridNode(102, { mode: 'Emit' })
    // Settled by THIS file (a real buffer load), not a bare `node.images =`
    // -- since 2026-11-02 only our own settle lets a clearing write through
    // (core's own preview path also produces an array there; see
    // `writeFocusWidget`).
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('b.png')])
    node.imageIndex = 1
    grid.syncFocusFromView(node)
    const afterFocus = { value: focusWidget.value, calls: calls.length }
    grid.syncFocusFromView(node) // simulates the next draw -- nothing changed
    const afterRepeat = { value: focusWidget.value, calls: calls.length }
    node.imageIndex = null // double-click again / Escape / the close button
    grid.syncFocusFromView(node)
    const afterUnfocus = { value: focusWidget.value, calls: calls.length }
    out.focusSync = { afterFocus, afterRepeat, afterUnfocus }
  }

  // syncFocusFromView: the on-canvas hint only appears when it would
  // actually change what a Run does -- Emit mode AND a resolved focus.
  {
    const { node, modeWidget } = makeGridNode(103, { mode: 'Emit' })
    node.images = [R3('a.png'), R3('b.png')]
    node.imageIndex = 0
    grid.syncFocusFromView(node)
    const emitFocused = modeWidget.label ?? null
    modeWidget.value = 'Collect' // Collect ignores `focus` entirely (backend)
    grid.syncFocusFromView(node)
    const collectFocused = modeWidget.label ?? null
    modeWidget.value = 'Emit'
    node.imageIndex = null
    grid.syncFocusFromView(node)
    const emitUnfocused = modeWidget.label ?? null
    out.focusHint = { emitFocused, collectFocused, emitUnfocused }
  }

  // Delete-clears: `setNodeImagesFromRefs` already resets `imageIndex` to
  // `null` on ANY content change (the M5 mechanism, tested above) whether
  // or not the deleted tile was the focused one -- `syncFocusFromView` (the
  // draw-time poll `installFocusWidgetSync` installs) is what turns that
  // into the WIDGET actually clearing; no separate delete-specific code
  // path exists to test.
  {
    const { node, focusWidget } = makeGridNode(104, { mode: 'Emit' })
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('b.png'), R3('c.png')])
    node.imageIndex = 1 // user focused b.png
    grid.syncFocusFromView(node) // the draw right after focusing
    const focusedValue = focusWidget.value
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('c.png')]) // /remove: b.png gone
    grid.syncFocusFromView(node) // the draw right after the delete refresh
    out.focusDeleteClears = {
      focusedValue,
      clearedAfterDelete: focusWidget.value,
      backToGrid: node.imageIndex === null
    }
  }

  // restoreFocusedView: WIDGET -> VIEW, the reload/restore direction.
  {
    const { node } = makeGridNode(105, { focusValue: 'b.png' })
    node.images = [R3('a.png'), R3('b.png'), R3('c.png')]
    grid.restoreFocusedView(node)
    const resolved = node.imageIndex

    // Stale: the persisted frame no longer exists in the freshly loaded
    // buffer -- left showing the grid, never a crash (matches the backend's
    // own stale-focus degrade).
    const { node: node2 } = makeGridNode(106, { focusValue: 'missing.png' })
    node2.images = [R3('a.png')]
    grid.restoreFocusedView(node2)
    const staleLeftAsGrid = node2.imageIndex

    // Never overwrites a view something else already established.
    const { node: node3 } = makeGridNode(107, { focusValue: 'a.png' })
    node3.images = [R3('a.png'), R3('b.png')]
    node3.imageIndex = 1
    grid.restoreFocusedView(node3)
    const untouched = node3.imageIndex

    // An old save with its only frame "focused": forgotten on load, with no
    // draw hook (Nodes 2.0), so a second frame does not bring it back.
    const { node: lone, focusWidget: loneWidget } = makeGridNode(109, { focusValue: 'a.png' })
    grid.setNodeImagesFromRefs(lone, [R3('a.png')])
    grid.restoreFocusedView(lone)
    grid.setNodeImagesFromRefs(lone, [R3('a.png'), R3('b.png')])
    grid.restoreFocusedView(lone)
    out.loneSavedFocus = { focus: loneWidget.value, index: lone.imageIndex }

    // An empty focus value (the common case -- nothing was ever focused) is
    // a pure no-op.
    const { node: node4 } = makeGridNode(108, { focusValue: '' })
    node4.images = [R3('a.png')]
    grid.restoreFocusedView(node4)
    const emptyFocusNoop = node4.imageIndex

    out.focusRestore = { resolved, staleLeftAsGrid, untouched, emptyFocusNoop }
  }

  // Tab-switch/undo/reload race (rig-caught, the second-half focus bug): a
  // freshly rebuilt node's `imageIndex`/`images` read null/undefined --
  // not because focus was ever cleared, but because the async
  // `refreshFromBuffer` hasn't landed yet -- while the FOCUS WIDGET already
  // holds the real persisted value (`configure()` restores widgets
  // synchronously, well before that fetch resolves). A draw firing in that
  // window must not let the draw-time poll (`syncFocusFromView`) wipe the
  // widget out from under the restore that's still coming.
  {
    const { node, focusWidget } = makeGridNode(109, { focusValue: 'b.png' })
    // Simulates a draw landing BEFORE refreshFromBuffer's fetch resolves:
    // node.images/imageIndex are still their just-created defaults.
    grid.syncFocusFromView(node)
    const survivedPreSettleDraw = focusWidget.value

    // The async refresh finally lands: setNodeImagesFromRefs settles the
    // node, then restoreFocusedView (its one caller) re-resolves the
    // still-intact persisted value.
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('b.png'), R3('c.png')])
    grid.restoreFocusedView(node)
    const resolvedAfterSettle = node.imageIndex

    // A draw AFTER the settle is the ordinary, already-covered case: a
    // real unfocus still legitimately clears the widget.
    node.imageIndex = null
    grid.syncFocusFromView(node)
    const clearsAfterRealUnfocus = focusWidget.value

    out.focusSurvivesRebuild = {
      survivedPreSettleDraw,
      resolvedAfterSettle,
      clearsAfterRealUnfocus
    }
  }

  // 2026-11-02 (owner: "the image grid keeps forgetting its state" on undo
  // and tab switch). Core's output store outlives the node object across
  // both, and its `updatePreviews` would render from it on the first draw
  // -- then its late `onLoaded` nulls `imageIndex`. `adoptPreservedOutputs`
  // runs ahead of it: adopts the store entry as a `/list` result, restores
  // the persisted focus, and leaves core's identity check equal.
  {
    const { node, focusWidget } = makeGridNode(110, { focusValue: 'b.png' })
    app.nodeOutputs['110'] = { images: [R3('a.png'), R3('b.png'), R3('c.png')] }
    const adopted = grid.adoptPreservedOutputs(node)
    const afterAdopt = {
      settled: !!node.__epsGridBufferSettled,
      imageIndex: node.imageIndex,
      thumbs: Array.isArray(node.imgs) && node.imgs.length === 3 && node.imgs.every((i) => !!i.__epsUrl),
      identityEqual: node.images === app.nodeOutputs['110'].images,
      coreWouldRerender: coreWouldRerender(node)
    }
    // The draw-time poll in the same draw (adopt runs first) sees the
    // restored index -- nothing to write, the widget is intact.
    grid.syncFocusFromView(node)
    const widgetAfterDraw = focusWidget.value
    // Already settled: a no-op, the view is the user's now.
    node.imageIndex = 2
    const second = grid.adoptPreservedOutputs(node)
    const untouchedIndex = node.imageIndex

    // Core puts a COPY of its output snapshot back when an undo's load ends,
    // after the first draw: same frames, new array -> ours goes back in.
    app.nodeOutputs['110'] = { images: [R3('a.png'), R3('b.png'), R3('c.png')] }
    grid.adoptPreservedOutputs(node)
    out.restoredCopy = { rerender: coreWouldRerender(node), index: node.imageIndex }
    // Different frames are a real change: left for core to show.
    app.nodeOutputs['110'] = { images: [R3('a.png'), R3('new.png'), R3('c.png')] }
    grid.adoptPreservedOutputs(node)
    out.changedFrames = { rerender: coreWouldRerender(node) }

    // Nothing preserved (a fresh page load) -> nothing to adopt, and no
    // settle either -- the clearing guard keeps holding for `/list`.
    const { node: bare, focusWidget: bareWidget } = makeGridNode(111, { focusValue: 'a.png' })
    const noEntry = grid.adoptPreservedOutputs(bare)
    app.nodeOutputs['111'] = { images: [] }
    const emptyEntry = grid.adoptPreservedOutputs(bare)
    grid.syncFocusFromView(bare)
    const bareState = { settled: !!bare.__epsGridBufferSettled, widget: bareWidget.value }
    delete app.nodeOutputs['111']

    // A subgraph grid keeps core's rendering (same locator rule as
    // syncCoreOutputStore -- the plain id would be some root node's key).
    const { node: nested } = makeGridNode(112, { focusValue: 'a.png' })
    nested.graph = { isSubgraph: true }
    app.nodeOutputs['112'] = { images: [R3('a.png')] }
    const nestedAdopted = grid.adoptPreservedOutputs(nested)
    const nestedUntouched = nested.images === undefined && !nested.__epsGridBufferSettled
    delete app.nodeOutputs['112']

    out.adoptPreserved = {
      adopted, afterAdopt, widgetAfterDraw, second, untouchedIndex,
      noEntry, emptyEntry, bareState, nestedAdopted, nestedUntouched
    }
  }

  // The guard itself, pinned on the exact shape core's path leaves behind:
  // `node.images` IS an array (core assigned it) but THIS file never
  // settled the node, and `imageIndex` is null (core's `onLoaded`). Until
  // 2026-11-02 that passed as a settle and wiped the persisted focus.
  {
    const { node, focusWidget } = makeGridNode(113, { focusValue: 'b.png' })
    node.images = [R3('a.png'), R3('b.png')]
    node.imgs = [new Image(), new Image()]
    node.imageIndex = null
    grid.syncFocusFromView(node)
    out.coreArrayIsNotASettle = focusWidget.value
  }

  // captureUndoStep: every view-driven write is its own undo step; a
  // settled draw with nothing changed captures nothing.
  {
    const captures = []
    app.extensionManager.workflow = {
      activeWorkflow: { changeTracker: { captureCanvasState: () => captures.push('capture') } }
    }
    const { node } = makeGridNode(114)
    grid.setNodeImagesFromRefs(node, [R3('a.png'), R3('b.png')])
    grid.syncFocusFromView(node) // settled, unfocused, widget already '' -> no write
    const afterNoChange = captures.length
    node.imageIndex = 1
    grid.syncFocusFromView(node)
    const afterFocus = captures.length
    grid.syncFocusFromView(node) // the next draw -- unchanged
    const afterRepeat = captures.length
    node.imageIndex = null
    grid.syncFocusFromView(node)
    const afterUnfocus = captures.length

    // Older frontends: only the (now deprecated) checkState exists.
    app.extensionManager.workflow = {
      activeWorkflow: { changeTracker: { checkState: () => captures.push('check') } }
    }
    const legacy = grid.captureUndoStep()
    // No tracker at all (Vue-less test shells, a very old build): false, no throw.
    app.extensionManager.workflow = undefined
    const none = grid.captureUndoStep()
    delete app.extensionManager.workflow

    out.undoStep = { afterNoChange, afterFocus, afterRepeat, afterUnfocus, calls: captures, legacy, none }
  }
}

// ---- Clipspace copy full-res parity (owner report 2026-09-09):
// "if you right click to copy clipspace from the image grid node, if you
// copy from the grid you get a different image size than if you copy from
// the 1 up view ... you should get the same (largest possible) size image."
// `withGridFullResSrcs` is the pure swap/restore core of the fix; the
// `ComfyApp.copyToClipspace` wrap itself (`installClipspaceCopyFullRes`) is
// pinned by source text below, the same convention this file already uses
// for `installCopyImageMenuItem`/`installFocusedFullResSwap`.
{
  const R4 = (name) => ({ filename: name, subfolder: '', type: 'output' })
  const makeThumbImg = (src) => {
    const img = new Image()
    img.src = src
    return img
  }

  // A grid node with three thumbnail tiles -- the shape setNodeImagesFromRefs
  // itself would produce, built by hand so this doesn't depend on that
  // function's own internals.
  function makeCopyNode(overrides = {}) {
    const images = [R4('a.png'), R4('b.png'), R4('c.png')]
    const imgs = images.map((ref) => makeThumbImg(`/eps_image_grid/frame?filename=${ref.filename}`))
    return { id: 900, graph: rootGraph, images, imgs, imageIndex: null, ...overrides }
  }
  const expectedFull = (ref) => grid.imageUrlForRef(ref, { epoch: 0 })

  // Grid view (imageIndex null) and focused view (imageIndex set) must
  // yield the IDENTICAL full-res src for the same frame -- the bug's own
  // symptom, and the property this fix exists to guarantee. Neither call
  // reads/writes imageIndex at all, which is exactly why they agree.
  const gridNode = makeCopyNode({ imageIndex: null })
  const gridThumbs = gridNode.imgs.map((i) => i.src)
  let duringGrid
  grid.withGridFullResSrcs(gridNode, () => {
    duringGrid = gridNode.imgs.map((i) => i.src)
  })
  const afterGrid = gridNode.imgs.map((i) => i.src)

  const focusedNode = makeCopyNode({ imageIndex: 1 })
  let duringFocused
  grid.withGridFullResSrcs(focusedNode, () => {
    duringFocused = focusedNode.imgs.map((i) => i.src)
  })
  const afterFocused = focusedNode.imgs.map((i) => i.src)

  const matchesExpected = (srcs, node) =>
    srcs.every((src, i) => src === expectedFull(node.images[i]))

  out.clipspaceFullRes = {
    sameFullResRegardlessOfView: duringGrid[1] === duringFocused[1],
    gridMatchesExpected: matchesExpected(duringGrid, gridNode),
    focusedMatchesExpected: matchesExpected(duringFocused, focusedNode),
    restoredAfterGridCopy: JSON.stringify(afterGrid) === JSON.stringify(gridThumbs),
    restoredAfterFocusedCopy: JSON.stringify(afterFocused) === JSON.stringify(gridThumbs),
    returnsFnResult: grid.withGridFullResSrcs(makeCopyNode(), () => 42) === 42
  }

  // No `node.images` at all (a node mid-load, nothing buffered yet) -- every
  // tile is left exactly as it was; fn still runs.
  const noImagesNode = makeCopyNode({ images: undefined })
  const noImagesBefore = noImagesNode.imgs.map((i) => i.src)
  let noImagesFnRan = false
  grid.withGridFullResSrcs(noImagesNode, () => { noImagesFnRan = true })
  const noImagesAfter = noImagesNode.imgs.map((i) => i.src)
  out.clipspaceFullRes.noImagesArrayDegradesToANoop = {
    fnRan: noImagesFnRan,
    untouched: JSON.stringify(noImagesAfter) === JSON.stringify(noImagesBefore)
  }

  // A length mismatch (fewer refs than imgs, e.g. a node mid-load) swaps
  // only the tiles that line up and leaves the rest untouched -- then
  // restores everything it DID touch.
  const shortNode = makeCopyNode()
  shortNode.images = shortNode.images.slice(0, 1)
  const shortBefore = shortNode.imgs.map((i) => i.src)
  let duringShort
  grid.withGridFullResSrcs(shortNode, () => {
    duringShort = shortNode.imgs.map((i) => i.src)
  })
  out.clipspaceFullRes.lengthMismatch = {
    firstSwapped: duringShort[0] === expectedFull(shortNode.images[0]),
    restLeftAsThumbs: duringShort[1] === shortBefore[1] && duringShort[2] === shortBefore[2],
    allRestored: JSON.stringify(shortNode.imgs.map((i) => i.src)) === JSON.stringify(shortBefore)
  }

  // A ref missing `filename` degrades only that one tile.
  const badRefNode = makeCopyNode()
  badRefNode.images[2] = { subfolder: '', type: 'output' }
  const badRefBefore = badRefNode.imgs.map((i) => i.src)
  let duringBadRef
  grid.withGridFullResSrcs(badRefNode, () => {
    duringBadRef = badRefNode.imgs.map((i) => i.src)
  })
  out.clipspaceFullRes.missingRefFilename = {
    othersStillSwapped: duringBadRef[0] === expectedFull(badRefNode.images[0]),
    badTileLeftAsThumb: duringBadRef[2] === badRefBefore[2]
  }

  // No `node.imgs` at all (nothing collected yet) -- fn still runs, its
  // result still returned, and there is nothing to restore.
  {
    let ran = false
    const bareNode = { id: 901, graph: rootGraph, images: undefined, imgs: null }
    const result = grid.withGridFullResSrcs(bareNode, () => { ran = true; return 'ok' })
    out.clipspaceFullRes.noImgsArrayStillCallsThrough = { ran, result }
  }

  // A throwing fn (standing in for a throwing `original`) still restores
  // every touched src before the throw propagates -- never swallowed.
  const throwNode = makeCopyNode()
  const throwBefore = throwNode.imgs.map((i) => i.src)
  let threw = null
  try {
    grid.withGridFullResSrcs(throwNode, () => {
      throw new Error('boom')
    })
  } catch (error) {
    threw = error.message
  }
  out.clipspaceFullRes.throwingFnPropagatesAndStillRestores = {
    threw,
    restored: JSON.stringify(throwNode.imgs.map((i) => i.src)) === JSON.stringify(throwBefore)
  }
}

// ---- v0.98.0 "Collect only" link dimming (reconcileLinkDimming/outputLinkIds) ----
{
  const DIM = 'rgba(128,128,128,0.25)'
  const OWNER_KEY = '__epsLinkColorOwner'
  const RESYNC_HOOK = '__epsResyncLinkColors'

  const makeLink = (id, targetId, color) => ({ id, target_id: targetId, color })
  const makeGraph = (linksById, nodesById) => {
    const g = {
      links: linksById,
      getNodeById: (id) => nodesById?.[id],
      dirtyCount: 0
    }
    g.setDirtyCanvas = () => { g.dirtyCount++ }
    return g
  }
  const makeGridNode = (modeValue, graph, outputs) => ({
    widgets: [{ name: 'mode', value: modeValue }],
    outputs,
    graph
  })

  // -- outputLinkIds: pure collection over exactly the three named outputs --
  {
    const node = {
      outputs: [
        { name: 'image', links: [1, 2] },
        { name: 'width', links: [3] },
        { name: 'height', links: null }, // malformed -- tolerated, contributes nothing
        { name: 'ignored_other', links: [99] } // not one of the three dimmable names
      ]
    }
    out.dimIds = grid.outputLinkIds(node)
  }

  // -- dim, idempotent no-op, then restore EXACTLY (undefined AND a
  // pre-existing colour, e.g. one distributor.js already painted) --
  {
    const linkA = makeLink(1, 100) // no prior colour -- "usually undefined"
    const linkB = makeLink(2, 101, 'rgb(0,100,200)') // pre-coloured by someone else
    const graph = makeGraph({ 1: linkA, 2: linkB }, {})
    const node = makeGridNode('Collect only', graph, [
      { name: 'image', links: [1] },
      { name: 'width', links: [2] },
      { name: 'height', links: [] }
    ])

    grid.reconcileLinkDimming(node)
    const afterDim = {
      aColor: linkA.color, aOwner: linkA[OWNER_KEY],
      bColor: linkB.color, bOwner: linkB[OWNER_KEY],
      dirtyAfterDim: graph.dirtyCount
    }

    grid.reconcileLinkDimming(node) // nothing changed -- must not re-dirty
    const dirtyAfterNoop = graph.dirtyCount

    node.widgets[0].value = 'Collect' // leave Collect only
    grid.reconcileLinkDimming(node)

    out.dimRoundTrip = {
      dimmedBothToSameColor: afterDim.aColor === DIM && afterDim.bColor === DIM,
      ownedByGridWhileDimmed: afterDim.aOwner === 'EPSImageGrid:collect-only' &&
        afterDim.bOwner === 'EPSImageGrid:collect-only',
      dirtiedOnceForTheDim: afterDim.dirtyAfterDim === 1,
      noopDoesNotRedirty: dirtyAfterNoop === afterDim.dirtyAfterDim,
      restoredUndefinedExactly: linkA.color === undefined,
      restoredPriorColorExactly: linkB.color === 'rgb(0,100,200)',
      ownerClearedOnRestore: !(OWNER_KEY in linkA) && !(OWNER_KEY in linkB)
    }
  }

  // -- a link freshly connected to an output WHILE already in Collect only
  // is dimmed on the very next reconcile (onConnectionsChange's job) --
  {
    const linkA = makeLink(10, 200)
    const linkC = makeLink(11, 201) // "connected later"
    const graph = makeGraph({ 10: linkA, 11: linkC }, {})
    const outputImage = { name: 'image', links: [10] }
    const node = makeGridNode('Collect only', graph, [
      outputImage, { name: 'width', links: [] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    const cUntouchedBeforeConnect = linkC.color === undefined
    outputImage.links.push(11) // simulate the new connection landing
    grid.reconcileLinkDimming(node)
    out.dimNewConnection = {
      cUntouchedBeforeConnect,
      cDimmedAfterConnect: linkC.color === DIM,
      aStillDimmed: linkA.color === DIM
    }
  }

  // -- a link disconnected while dimmed is dropped from tracking; an
  // untouched sibling is left alone --
  {
    const linkA = makeLink(20, 300)
    const linkB = makeLink(21, 301)
    const linksById = { 20: linkA, 21: linkB }
    const graph = makeGraph(linksById, {})
    const outputImage = { name: 'image', links: [20, 21] }
    const node = makeGridNode('Collect only', graph, [
      outputImage, { name: 'width', links: [] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    // Disconnect link 21 -- litegraph removes it from BOTH the slot's
    // `.links` array and the graph's own link table.
    outputImage.links = [20]
    delete linksById[21]
    grid.reconcileLinkDimming(node)
    out.dimDisconnect = {
      aStillDimmed: linkA.color === DIM,
      droppedFromTracking: !node.__epsGridDimmedLinkIds.has(21)
    }
  }

  // -- forceUndim (the onRemoved path) restores regardless of what the
  // widget still says -- the node is being torn down either way --
  {
    const linkA = makeLink(30, 400, 'green')
    const graph = makeGraph({ 30: linkA }, {})
    const node = makeGridNode('Collect only', graph, [
      { name: 'image', links: [30] }, { name: 'width', links: [] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    const dimmedFirst = linkA.color === DIM
    grid.reconcileLinkDimming(node, { forceUndim: true })
    out.dimForceUndim = {
      dimmedFirst,
      modeStillSaysCollectOnly: node.widgets[0].value === 'Collect only',
      restoredAnyway: linkA.color === 'green',
      ownerCleared: !(OWNER_KEY in linkA)
    }
  }

  // -- distributor.js convention: the target's resync hook fires exactly
  // once, only on restore, AFTER this file's own colour is put back --
  {
    let resyncCalls = 0
    const targetNode = { [RESYNC_HOOK]: () => { resyncCalls++ } }
    const linkA = makeLink(40, 500, 'orange')
    const graph = makeGraph({ 40: linkA }, { 500: targetNode })
    const node = makeGridNode('Collect only', graph, [
      { name: 'image', links: [40] }, { name: 'width', links: [] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    const callsWhileDimmed = resyncCalls
    node.widgets[0].value = 'Emit'
    grid.reconcileLinkDimming(node)
    out.dimResyncHook = {
      noCallWhileDimming: callsWhileDimmed === 0,
      calledExactlyOnceOnRestore: resyncCalls === 1,
      restoredColorFirst: linkA.color === 'orange'
    }
  }

  // -- a link ANOTHER owner has claimed keeps its colour and its tag for the
  // whole dim/restore cycle; a sibling link nobody owns is still dimmed and
  // still restored exactly (the same rule switcher.js / save_image.js /
  // checkpoint_switcher.js follow) --
  {
    const OTHER = 'EPSSwitcher:all-off'
    const claimed = makeLink(50, 600, 'orange')
    claimed[OWNER_KEY] = OTHER
    const free = makeLink(51, 601, 'teal')
    const graph = makeGraph({ 50: claimed, 51: free }, {})
    const node = makeGridNode('Collect only', graph, [
      { name: 'image', links: [50] }, { name: 'width', links: [51] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    const whileDimming = {
      claimedColor: claimed.color, claimedOwner: claimed[OWNER_KEY],
      freeColor: free.color, freeOwner: free[OWNER_KEY],
      claimedTracked: node.__epsGridDimmedLinkIds.has(50)
    }
    node.widgets[0].value = 'Collect' // leave Collect only
    grid.reconcileLinkDimming(node)
    out.dimOtherOwner = {
      whileDimming,
      afterRestore: {
        claimedColor: claimed.color, claimedOwner: claimed[OWNER_KEY],
        freeColor: free.color, freeOwnerCleared: !(OWNER_KEY in free)
      }
    }

    // only a claimed link on the outputs: nothing to do, so no repaint
    const lone = makeLink(52, 602, 'pink')
    lone[OWNER_KEY] = OTHER
    const loneGraph = makeGraph({ 52: lone }, {})
    grid.reconcileLinkDimming(makeGridNode('Collect only', loneGraph, [
      { name: 'image', links: [52] }, { name: 'width', links: [] }, { name: 'height', links: [] }
    ]))
    out.dimOtherOwner.loneClaimedLinkDirtied = loneGraph.dirtyCount
  }

  // -- mode never Collect only: a pure no-op, nothing tracked, no repaint --
  {
    const linkA = makeLink(60, 700)
    const graph = makeGraph({ 60: linkA }, {})
    const node = makeGridNode('Collect', graph, [
      { name: 'image', links: [60] }, { name: 'width', links: [] }, { name: 'height', links: [] }
    ])
    grid.reconcileLinkDimming(node)
    out.dimNoopWhenNotCollectOnly = {
      untouchedColor: linkA.color === undefined,
      notDirtied: graph.dirtyCount === 0
    }
  }
}

process.stdout.write(JSON.stringify(out))
"""


#: image_grid.js's two ComfyUI imports, stubbed at the served depth
#: (`../../../scripts/{app,api}.js`) -- the same fixture shape
#: tests/test_distributor_js.py and test_resolution_grid_js.py use, so a
#: wrong relative depth fails module resolution outright.
APP_STUB = "export const app = {}\nexport class ComfyApp {}\n"
API_STUB = (
    "export const api = {\n"
    "  apiURL: (p) => p,\n"
    "  fetchApi: async () => ({ ok: true, json: async () => ({}) }),\n"
    "  addEventListener: () => {}\n"
    "}\n"
)


def _build_grid_layout(root: Path) -> Path:
    """The served layout for image_grid.js. Since v1.2.0 (nested reach,
    FORMAT.md §7.10) the module imports ``../lora_library/api.js`` for the
    shared boundary-crossing helpers, so the layout builder (which always
    copies ``lora_library/api.js`` + ``version.js`` and the shared
    ``nested_graph.mjs`` fake) replaces the old single-file byte copy."""
    return build_layout(
        root,
        eps_image=("image_grid.js", "owned_link_colour.js"),
        api_stub=API_STUB,
        app_stub=APP_STUB,
    )


@pytest.fixture(scope="module")
def grid_api(tmp_path_factory: pytest.TempPathFactory) -> dict:
    layout = _build_grid_layout(tmp_path_factory.mktemp("web_root"))
    probe = layout / "probe.mjs"
    probe.write_text(PROBE_JS, encoding="utf-8")
    result = subprocess.run(
        [NODE, str(probe)], capture_output=True, encoding="utf-8", cwd=layout, timeout=60
    )
    assert result.returncode == 0, f"probe failed:\n{result.stderr}"
    return json.loads(result.stdout)


def test_merge_dedupes_and_appends_in_order(grid_api: dict) -> None:
    assert grid_api["merge"]["dedupes"] == ["a.png", "b.png", "c.png"]
    assert grid_api["merge"]["added"] == 1
    assert grid_api["merge"]["nullExisting"] == ["x.png"]
    assert grid_api["merge"]["garbageSkipped"] == {"names": ["a.png", "b.png", "d.png"], "added": 1}


def test_merge_preserves_identity_when_nothing_new(grid_api: dict) -> None:
    # Load-bearing, not an optimization: the returned array IS the existing
    # one, so the store heal on a cached re-send keeps `node.images ===
    # store.images` and updatePreviews stays quiet.
    assert grid_api["merge"]["identityWhenNothingNew"] is True
    assert grid_api["merge"]["identityOnEmptyIncoming"] is True


def test_set_installs_one_shared_identity(grid_api: dict) -> None:
    """THE regression pin: after our refresh, core's own updatePreviews
    trigger (`output && node.images !== output.images`, verbatim from
    litegraphService.ts) must be FALSE -- the repaint clobber cannot fire."""
    assert grid_api["set"]["identityEqual"] is True
    assert grid_api["set"]["coreWouldRerender"] is False
    assert grid_api["set"]["imageIndexNulled"] is True
    assert grid_api["set"]["imgsLen"] == 3


def test_executed_replay_restores_shared_identity(grid_api: dict) -> None:
    """Core replaces the store with just the new ref (rerender armed); the
    executed-time merge must disarm it in the same tick AND show the whole
    grid with the new image included."""
    assert grid_api["afterCoreReplace"]["coreWouldRerender"] is True
    assert grid_api["afterMerge"]["added"] == 1
    assert grid_api["afterMerge"]["gridShowsAll"] == ["a.png", "b.png", "c.png", "d.png"]
    assert grid_api["afterMerge"]["imageIndexNulled"] is True
    assert grid_api["afterMerge"]["coreWouldRerender"] is False


def test_cached_resend_heals_store_without_yanking_focus(grid_api: dict) -> None:
    # A queued batch re-sends the same cached ui once per run; the user's
    # deliberately focused cell must not be yanked back to the grid.
    assert grid_api["cachedResend"]["added"] == 0
    assert grid_api["cachedResend"]["focusSurvived"] is True
    assert grid_api["cachedResend"]["coreWouldRerender"] is False


def test_unchanged_refresh_preserves_the_users_view(grid_api: dict) -> None:
    """The post-run reconcile fires on EVERY finished execution, including
    ones that appended nothing -- it must not reset an enlarged view or
    rebuild every <img>, and the store heal must reuse `node.images`' OWN
    identity (not the fresh fetch's array) to keep updatePreviews quiet."""
    assert grid_api["unchangedRefresh"]["focusSurvived"] is True
    assert grid_api["unchangedRefresh"]["imgsUntouched"] is True
    assert grid_api["unchangedRefresh"]["imagesIdentityKept"] is True
    assert grid_api["unchangedRefresh"]["storeHealedToNodeArray"] is True
    assert grid_api["unchangedRefresh"]["coreWouldRerender"] is False


def test_changed_refresh_rebuilds_and_returns_to_the_grid(grid_api: dict) -> None:
    assert grid_api["changedRefresh"]["rebuilt"] is True
    assert grid_api["changedRefresh"]["backToGrid"] is True


def test_empty_buffer_deletes_the_store_entry(grid_api: dict) -> None:
    assert grid_api["empty"]["imgsLen"] == 0
    assert grid_api["empty"]["imagesCleared"] is True
    assert grid_api["empty"]["storeEntryDeleted"] is True


def test_subgraph_node_never_touches_the_store(grid_api: dict) -> None:
    # A subgraph node's locator is subgraph-scoped; writing the plain id
    # would hit an unrelated ROOT node's entry.
    assert grid_api["subgraph"]["storeUntouched"] is True
    assert grid_api["subgraph"]["imgsStillSet"] is True


# ---- M1: sortFilesForIngest (roadmap owner decision: numeric-aware order) ----


def test_sort_files_for_ingest_is_numeric_aware_and_case_insensitive(grid_api: dict) -> None:
    names = grid_api["sort"]["names"]
    # A missing `.name` is tolerated (never thrown) and sorts as if its key
    # were '' -- first, ahead of every named file.
    assert names[0] is None
    # img1 < img2 < img10 numerically (not "1" < "10" < "2" lexically), and
    # case doesn't affect the order ("IMG2.png" sorts with "img2.png").
    assert names[1:] == ["img1.PNG", "IMG2.png", "img10.png"]


def test_sort_files_for_ingest_filters_non_images(grid_api: dict) -> None:
    # 6 inputs in: a .txt file and a file with no `type` at all are dropped;
    # a file with no `.name` is kept (tolerated, not a filter reason).
    assert grid_api["sort"]["length"] == 4


def test_sort_files_for_ingest_is_pure(grid_api: dict) -> None:
    assert grid_api["sort"]["isNewArray"] is True
    assert grid_api["sort"]["inputUnmutated"] is True


def test_sort_files_for_ingest_is_stable_for_equal_keys(grid_api: dict) -> None:
    assert grid_api["sortStable"] == ["first", "second"]


# ---- M2: imageUrlForRef / refFromImageSrc (preview + epoch, rand= gone) ----


def test_image_url_for_ref_never_carries_rand(grid_api: dict) -> None:
    """Buffer frames are append-only PNGs while a buffer lives
    (`image_grid_store.py`'s `_next_frame_filename`: "never reuses a name"),
    so a per-render `rand=Math.random()` cache-buster was pure waste -- the
    single cause of "100 files ~= 5,050 full-resolution loads" (roadmap
    M2). It's gone outright, replaced by the server-derived `generation`
    epoch (`v=`), which is stable across calls describing the same buffer
    contents and only changes when a Clear could have reused a filename."""
    assert grid_api["imageUrl"]["noRandAnywhere"] is True


def test_image_url_for_ref_epoch_is_a_stable_cache_token(grid_api: dict) -> None:
    assert grid_api["imageUrl"]["stableForEqualInputs"] is True
    assert grid_api["imageUrl"]["differsByEpoch"] is True
    assert grid_api["imageUrl"]["defaultEpochIsZero"] is True


def test_image_url_for_ref_preview_after_identity_params(grid_api: dict) -> None:
    assert grid_api["imageUrl"]["paramOrder"] == [
        "filename",
        "subfolder",
        "type",
        "preview",
        "v",
    ]


def test_ref_from_image_src_round_trips_a_preview_url(grid_api: dict) -> None:
    assert grid_api["imageUrl"]["roundTrip"] == {
        "name": "a.png",
        "subfolder": "eps_image_grid/uuid1",
        "type": "output",
    }


# ---- M0/M2: addFilesToBuffer -- batch order + hoisted refresh ----


def test_add_files_to_buffer_uploads_and_adds_in_sorted_order(grid_api: dict) -> None:
    batch = grid_api["batch"]
    assert batch["sortedNames"] == ["img1.png", "img2.png", "img10.png"]
    assert batch["uploadOrder"] == ["img1.png", "img2.png", "img10.png"]
    assert batch["addOrder"] == ["img1.png", "img2.png", "img10.png"]
    assert batch["uploadCount"] == 3
    assert batch["addCount"] == 3
    assert batch["returnedTrue"] is True


def test_add_files_to_buffer_refreshes_the_display_exactly_once(grid_api: dict) -> None:
    """THE M2 regression pin: before the rewrite, `addFilesToBuffer` called
    `setNodeImagesFromRefs` INSIDE the per-file loop, so 3 files meant 3
    full-buffer rebuilds (and 100 files meant ~5,050 image loads). The
    refresh is now hoisted to `runAddBatch`'s K=10-and-final cadence -- for
    a 3-file batch (under K), that means exactly ONE store write."""
    assert grid_api["batch"]["refreshCount"] == 1


# ---- M3: "Add folder..." -- path-aware sort + foot-gun threshold ----


def test_sort_files_for_ingest_is_path_aware_for_folder_picks(grid_api: dict) -> None:
    """`shots/2/...` must sort before `shots/10/...` (numeric across the
    path SEGMENT, not just within one filename), and files within one
    folder must still sort numerically among themselves."""
    assert grid_api["folderSort"]["order"] == [
        "root.png",  # no webkitRelativePath -- falls back to `.name`
        "shots/2/img2.png",
        "shots/2/img10.png",
        "shots/10/img1.png",
    ]


def test_sort_files_for_ingest_folder_filter_still_applies(grid_api: dict) -> None:
    # 5 inputs in: one non-image (.txt) dropped, the rest (including one
    # with no `webkitRelativePath` at all -- mixed presence) kept.
    assert grid_api["folderSort"]["length"] == 4


def test_folder_warn_threshold_is_exported_and_numeric(grid_api: dict) -> None:
    assert grid_api["folderThreshold"]["value"] == 200
    assert grid_api["folderThreshold"]["isNumber"] is True


# ---- M5 un-deferred: delete one image (owner ask 2026-07-29) ----


def test_delete_of_the_focused_tile_returns_to_grid_view(grid_api: dict) -> None:
    """No index math needed for delete -- `setNodeImagesFromRefs` already
    resets `imageIndex` to `null` on ANY content change (never just the
    additions this was originally written for), and a successful delete is
    by definition a content change (the buffer shrinks by one), so this
    already-proven mechanism covers the delete-focused-tile case for free."""
    assert grid_api["deleteFocus"]["backToGrid"] is True
    assert grid_api["deleteFocus"]["remaining"] == ["a.png", "c.png"]


def test_delete_of_an_unrelated_tile_also_returns_to_grid_view(grid_api: dict) -> None:
    # Whether or not the deleted tile was the focused one, `imageIndex`
    # cannot survive pointing at stale data -- there is no "was it the
    # focused index" branch in the actual implementation to test separately.
    assert grid_api["deleteFocusUnrelatedTile"]["backToGrid"] is True
    assert grid_api["deleteFocusUnrelatedTile"]["remaining"] == ["a.png", "b.png"]


# ---- closure-bound wiring, pinned by source text ----

_SOURCE = IMAGE_GRID_JS.read_text(encoding="utf-8")


def test_attach_installs_the_executed_merge() -> None:
    assert "installExecutedMerge(node)" in _SOURCE


def test_progress_refresh_is_forced_and_the_800ms_bet_is_gone() -> None:
    assert "scheduleRefresh(node, { force: true })" in _SOURCE
    assert ", 800)" not in _SOURCE


def test_set_never_clones_the_refs_array() -> None:
    # The whole fix rests on ONE array instance on both sides of core's
    # identity check; a well-meaning defensive copy would resurrect the bug
    # with every test above still green except this one.
    assert "node.images = refs" in _SOURCE
    assert "node.images = [...refs]" not in _SOURCE
    assert "node.images = refs.slice()" not in _SOURCE


# ---- M1/M2 bulk-add: more closure-bound wiring, pinned by source text ----


def _function_body(marker: str) -> str:
    """The full brace-matched `{...}` body of the function whose
    declaration contains *marker* (e.g. ``"export async function
    addFilesToBuffer"``). Brace-matching (rather than e.g. "up to the next
    blank line" or "up to the next `export`") keeps the boundary exact
    regardless of what surrounds the function, including nested arrow
    functions and object/template-literal braces inside it (both are
    inherently balanced, so a naive counter still lands correctly).

    Skips past the PARAMETER LIST first (paren-matched) before looking for
    the body's opening brace -- `runAddBatch`'s own signature has a
    destructuring default (`{ noun = 'images' } = {}`), whose braces would
    otherwise be mistaken for the body itself.
    """
    start = _SOURCE.index(marker)
    paren_start = _SOURCE.index("(", start)
    depth = 0
    paren_end = None
    for i in range(paren_start, len(_SOURCE)):
        ch = _SOURCE[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                paren_end = i
                break
    if paren_end is None:
        raise AssertionError(f"unbalanced parens scanning from {marker!r}")

    brace_start = _SOURCE.index("{", paren_end)
    depth = 0
    for i in range(brace_start, len(_SOURCE)):
        ch = _SOURCE[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return _SOURCE[brace_start : i + 1]
    raise AssertionError(f"unbalanced braces scanning from {marker!r}")


def test_hoisted_refresh_not_inside_the_per_file_loop() -> None:
    """M2's whole reason for existing: `addFilesToBuffer` used to call
    `setNodeImagesFromRefs` once per file (100 files ~= 5,050 image loads).
    The refresh now lives entirely inside the shared `runAddBatch` --
    `addFilesToBuffer`'s OWN body must not call it directly."""
    body = _function_body("export async function addFilesToBuffer")
    assert "setNodeImagesFromRefs(" not in body
    assert "runAddBatch(" in body


def test_batch_runner_hoists_refresh_to_k_interval_and_final() -> None:
    body = _function_body("async function runAddBatch")
    assert "BATCH_REFRESH_INTERVAL" in body
    assert body.count("setNodeImagesFromRefs(") == 2  # the K-interval call + the final call


def test_uuid_captured_once_per_batch() -> None:
    """Roadmap risk #1, "uuid remint race": a debounced collision sweep can
    remint a node's uuid mid-batch; both bulk-ingest loops must capture
    `currentUuid(node)` ONCE, before their loop starts, and thread that same
    value through every item -- never re-read it per item."""
    files_body = _function_body("export async function addFilesToBuffer")
    assert files_body.count("currentUuid(node)") == 1
    assert "addUploadToBuffer(node, uploaded, uuid, signal)" in files_body

    clipspace_body = _function_body("async function addClipspaceToBuffer")
    assert clipspace_body.count("currentUuid(node)") == 1


def test_batch_runner_restores_the_label_in_finally() -> None:
    body = _function_body("async function runAddBatch")
    finally_index = body.index("finally")
    assert finally_index != -1
    assert "buttonWidget.label = idleLabel" in body[finally_index:]


def test_batch_runner_sends_one_aggregate_toast() -> None:
    body = _function_body("async function runAddBatch")
    assert body.count("notifyBatchResult(") == 1


def test_sort_applied_in_both_the_picker_and_drop_paths() -> None:
    picker_body = _function_body("function ensureFileInput")
    assert "sortFilesForIngest(" in picker_body

    drop_body = _function_body("function installDragAndDrop")
    assert "sortFilesForIngest(" in drop_body


def test_add_images_button_copies_clear_button_exactly() -> None:
    body = _function_body("function addAddImagesButton")
    assert "node.addWidget(" in body
    assert "widget.serialize = false" in body


def test_batch_runner_wires_an_abort_controller_for_cancel() -> None:
    body = _function_body("async function runAddBatch")
    assert "new AbortController()" in body
    assert "batchState.cancelled" in body
    assert "controller?.signal" in body


# ---- M3 "Add folder...": more closure-bound wiring, pinned by source text ----


def test_folder_input_uses_webkitdirectory() -> None:
    body = _function_body("function ensureFolderInput")
    assert "input.webkitdirectory = true" in body
    # accept is a no-op on a directory input (per the roadmap) -- must not
    # be set here the way the plain file picker sets it.
    assert "input.accept" not in body


def test_folder_batch_is_confirm_gated_on_the_warn_threshold() -> None:
    body = _function_body("async function startFolderBatch")
    assert "FOLDER_WARN_THRESHOLD" in body
    assert "window.confirm(" in body
    # The threshold must actually gate the confirm, not just co-occur.
    threshold_index = body.index("FOLDER_WARN_THRESHOLD")
    confirm_index = body.index("window.confirm(")
    assert threshold_index < confirm_index


def test_both_add_buttons_share_the_busy_guard() -> None:
    """Roadmap M3: 'one batch per node total, not per button' -- both
    button click handlers must route through the SAME cancel/busy check
    (`handleAddButtonClicked`), not two independent copies of it."""
    images_body = _function_body("function onAddImagesClicked")
    folder_body = _function_body("function onAddFolderClicked")
    assert "handleAddButtonClicked(" in images_body
    assert "handleAddButtonClicked(" in folder_body


def test_batch_runner_progress_targets_the_invoking_button() -> None:
    """`runAddBatch` must look up the progress/Cancel widget by a
    PARAMETER, not the "Add images..." constant hard-coded -- otherwise a
    folder-picker batch would silently mutate the wrong button."""
    body = _function_body("async function runAddBatch")
    assert "findWidget(node, buttonLabel)" in body
    assert "findWidget(node, ADD_IMAGES_BUTTON_LABEL)" not in body


def test_add_files_to_buffer_threads_button_label_through() -> None:
    body = _function_body("export async function addFilesToBuffer")
    assert "buttonLabel" in body
    assert "{ buttonLabel }" in body


# ---- M5 "delete this image": more closure-bound wiring, pinned by source text ----


def test_delete_menu_registered_on_the_same_surface_as_copy() -> None:
    """Roadmap M5 un-deferred: Delete must reuse the SAME resolution
    (`currentMenuSelection`) and the SAME wrap-`getExtraMenuOptions`-not-
    replace idiom `installCopyImageMenuItem` established, not a parallel
    mechanism for deciding "which tile is this menu about"."""
    body = _function_body("function installDeleteImageMenuItem")
    assert "currentMenuSelection(node)" in body
    assert "'getExtraMenuOptions'" in body and "node.getExtraMenuOptions =" not in body
    assert "DELETE_MENU_LABEL" in body


def test_delete_derives_the_ref_from_node_images_never_from_src() -> None:
    """Roadmap ask, verbatim: derive the ref via `node.images[idx]` --
    NEVER parse `.src`. Neither the menu installer nor the delete request
    itself may reference `refFromImageSrc` or `.src` anywhere."""
    menu_body = _function_body("function installDeleteImageMenuItem")
    delete_body = _function_body("async function deleteBufferFrame")
    for body in (menu_body, delete_body):
        assert "refFromImageSrc" not in body
        assert ".src" not in body


def test_delete_refuses_while_a_batch_is_running() -> None:
    body = _function_body("function installDeleteImageMenuItem")
    assert "state.batch && !state.batch.done" in body
    assert "getNodeFileState(node)" in body


def test_delete_path_has_no_confirm_dialog() -> None:
    """Verified against `image_grid_store.py` before shipping this: every
    buffer frame is either a fresh tensor-encode or a PIL RE-ENCODED COPY
    of the uploaded/referenced source (never the source file itself), so
    deleting one is never destructive to anything the user can't
    regenerate -- same reasoning Clear already relies on for its own lack
    of a confirm dialog."""
    menu_body = _function_body("function installDeleteImageMenuItem")
    delete_body = _function_body("async function deleteBufferFrame")
    assert "window.confirm" not in menu_body
    assert "window.confirm" not in delete_body


def test_delete_refresh_reuses_the_generation_and_display_pipeline() -> None:
    body = _function_body("async function deleteBufferFrame")
    assert "noteBufferGeneration(node, result)" in body
    assert "setNodeImagesFromRefs(node, result.images)" in body


# ---- folder-upload filename + button order (2026-07-29 owner reports) ------


def test_upload_sends_a_bare_basename_never_a_path(grid_api: dict) -> None:
    """Owner bug: "Adding a folder fails" with
    `FileNotFoundError: ...\\Input\\Eric\\IMG_1865.PNG` from core's own
    /upload/image. A webkitdirectory pick names each File after its place in
    the tree, `FormData.append(name, file)` transmits that whole string as
    the filename, and core joins it into the path while only creating the
    directory implied by the SUBFOLDER param -- so the write target's parent
    never exists. Reproduced live (500 with a path-y name, 200 with a
    basename) before fixing."""
    assert grid_api["basenames"] == [
        "IMG_1865.PNG",  # posix folder pick
        "IMG_1865.PNG",  # windows separator
        "IMG_1865.PNG",  # nested
        "plain.png",  # already bare -- unchanged
        "image.png",  # empty name -> generic (core 400s a blank filename)
        "image.png",  # whitespace-only
        "image.png",  # missing/!File
    ]


def test_upload_call_passes_the_explicit_filename(grid_api: dict) -> None:
    # The third FormData argument IS the fix; without it the browser falls
    # back to file.name and the bug returns silently.
    source = (REPO_ROOT / "web" / "eps_image" / "image_grid.js").read_text(encoding="utf-8")
    assert "formData.append('image', file, basenameForUpload(file))" in source


def test_clear_button_is_installed_after_both_add_buttons() -> None:
    """Owner ask: "the clear button should be below the two add buttons" --
    destructive action last. Widget paint order is install order."""
    source = (REPO_ROOT / "web" / "eps_image" / "image_grid.js").read_text(encoding="utf-8")
    images_at = source.index("addAddImagesButton(node) // M1")
    folder_at = source.index("addAddFolderButton(node) // M3")
    clear_at = source.rindex("addClearButton(node)")
    assert images_at < folder_at < clear_at


# ---- 2026-08-21 perf round: per-frame keys, frame route, reuse/adopt, focus swap,
# one /list per run, no phantom prompt inputs ----


def test_thumb_url_is_the_frame_route_keyed_by_the_frames_own_mtime(grid_api: dict) -> None:
    """Display URLs come from the pack's own `GET /eps_image_grid/frame`
    (a real downscaled thumbnail -- core's `/view?preview=` never resizes),
    keyed by that FRAME's mtime so an unchanged frame keeps its URL across
    appends (the buffer-wide generation re-keyed all N per run)."""
    urls = grid_api["perfUrls"]
    assert urls["thumbPath"] == "/eps_image_grid/frame"
    assert urls["thumbParams"] == ["uuid", "filename", "preview", "v"]
    assert urls["thumbUuid"] == "11111111-1111-1111-1111-111111111111"
    assert urls["thumbPreview"] == "webp;80"  # the toggle core's Open/Save/Copy Image strip
    assert urls["thumbV"] == "1700000000123"
    assert urls["stableAcrossEpochsWhenKeyed"] is True
    assert urls["keylessFallsBackToEpoch"] is True
    assert urls["foreignFallsBackToView"] is True
    assert urls["fullResUsesMtime"] is True


def test_ref_from_image_src_round_trips_the_frame_route_shape(grid_api: dict) -> None:
    expected = {
        "name": "0001.png",
        "subfolder": "eps_image_grid/11111111-1111-1111-1111-111111111111",
        "type": "output",
    }
    assert grid_api["perfUrls"]["roundTrip"] == expected
    assert grid_api["perfUrls"]["noPreviewStillParses"] == expected


def test_an_append_reuses_the_unchanged_frames_image_elements(grid_api: dict) -> None:
    reuse = grid_api["reuse"]
    assert reuse["firstTwoReused"] is True
    assert reuse["thirdIsNew"] is True
    assert reuse["thirdSrcIsFrameRoute"] is True
    assert reuse["length"] == 3
    assert reuse["backToGrid"] is True


def test_a_keyless_merged_ref_adopts_its_key_in_place_without_a_reload(grid_api: dict) -> None:
    """The `executed` merge shows core's keyless `ui.images` ref at once;
    the forced `/list` that follows keys it -- same `node.images` array
    (the store identity), `.src` untouched, focus untouched, and a LATER
    rebuild reuses that element instead of re-fetching the frame."""
    adopt = grid_api["adopt"]
    assert adopt["keylessSrcUsedTheEpochFallback"] is True
    assert adopt["sameImgsArray"] is True
    assert adopt["sameImagesArray"] is True
    assert adopt["mtimeAdoptedInPlace"] is True
    assert adopt["srcUntouched"] is True
    assert adopt["focusKept"] is True
    assert adopt["laterRebuildReusedTheAdopted"] is True


def test_a_changed_mtime_for_the_same_name_rebuilds_that_image_only(grid_api: dict) -> None:
    changed = grid_api["changedMtime"]
    assert changed["firstReused"] is True
    assert changed["secondRebuilt"] is True
    assert changed["backToGrid"] is True
    assert changed["newSrcCarriesNewKey"] is True


def test_focused_tile_swaps_to_full_res_once_loaded_and_back_on_unfocus(grid_api: dict) -> None:
    """Core's single-image view never scales UP (`Math.min(scaleX, scaleY,
    1)`), so a focused 256 px thumb would paint tiny: the draw-time swap
    puts a LOADED full-res element in `node.imgs[imageIndex]` in place, and
    the thumb back the moment focus leaves (homogeneous grid again)."""
    swap = grid_api["focusSwap"]
    assert swap["pendingStillThumb"] is True  # never swap an unloaded Image (naturalWidth 0)
    assert swap["fullSrcIsCoreViewFullRes"] is True
    assert swap["swapped"] is True
    assert swap["restored"] is True
    assert swap["instantReswap"] is True
    assert swap["movedRestoresPrevious"] is True
    assert swap["imagesUntouched"] is True


def test_all_three_buttons_set_both_serialize_flags() -> None:
    """`graphToPrompt` (executionUtil.ts) skips a widget ONLY on
    `options.serialize === false`; the instance flag keeps it out of
    `widgets_values` (LGraphNode.ts). With only the latter, every queued
    prompt carried phantom `"Clear": null` / `"Add images…": null` /
    `"Add folder…": null` inputs (resolution.js precedent, rig-caught
    2026-08-14)."""
    for marker in (
        "function addClearButton",
        "function addAddImagesButton",
        "function addAddFolderButton",
    ):
        body = _function_body(marker)
        assert "serialize: false" in body, marker  # options bag -> API prompt
        assert "widget.serialize = false" in body, marker  # instance -> widgets_values


def test_empty_buffer_warning_reads_the_reconcile_instead_of_fetching() -> None:
    body = _function_body("function warnIfEmptyAfterRun")
    assert "fetchApi" not in body
    assert "LIST_ROUTE" not in body
    assert "refreshed !== true" in body
    assert "node.images" in body


def test_progress_listener_chains_the_warning_onto_the_single_forced_list() -> None:
    body = _function_body("function installExecutionRefreshListener")
    assert "scheduleRefresh(node, { force: true }).then(" in body
    assert "warnIfEmptyAfterRun(node, refreshed)" in body


# ---- visibility backoff (2026-08-26 while-running round) ----
# While the tab is backgrounded, a finished-run refresh is queued instead of
# fired, then flushed once (for every queued node) on `visibilitychange` --
# the same coalesce-don't-drop idiom `scheduleRefresh`'s own `pendingForce`
# already uses, one level up.


def test_finished_run_is_queued_not_fetched_while_the_tab_is_hidden() -> None:
    body = _function_body("function installExecutionRefreshListener")
    assert "if (document.hidden) {" in body
    assert "pendingHiddenRefresh.add(node)" in body
    # the forced-refresh branch must still be the `else`, unchanged
    # otherwise -- a visible tab's behavior is not this round's finding.
    else_branch = body.split("pendingHiddenRefresh.add(node)", 1)[1]
    assert "scheduleRefresh(node, { force: true }).then(" in else_branch
    assert "warnIfEmptyAfterRun(node, refreshed)" in else_branch


def test_visibility_flush_is_installed_once_alongside_the_progress_listener() -> None:
    body = _function_body("function installExecutionRefreshListener")
    assert "if (executionRefreshListenerInstalled) return" in body
    assert "installVisibilityRefreshFlush()" in body


def test_visibility_flush_drains_every_queued_node_exactly_once() -> None:
    body = _function_body("function installVisibilityRefreshFlush")
    assert "if (visibilityRefreshFlushInstalled) return" in body
    assert "document.addEventListener('visibilitychange', () => {" in body
    assert "if (document.hidden || pendingHiddenRefresh.size === 0) return" in body
    # snapshot-then-clear -- a node queued DURING the flush (a fresh
    # 'finished' arriving in the same tick) is not silently dropped by a
    # clear() racing the iteration, and the set never grows unbounded.
    assert "const nodes = [...pendingHiddenRefresh]" in body
    assert "pendingHiddenRefresh.clear()" in body
    clear_index = body.index("pendingHiddenRefresh.clear()")
    loop_index = body.index("for (const node of nodes)")
    assert clear_index < loop_index
    assert "scheduleRefresh(node, { force: true }).then(" in body
    assert "warnIfEmptyAfterRun(node, refreshed)" in body


def test_pending_hidden_refresh_is_a_plain_enumerable_set() -> None:
    """Must be enumerable to flush (unlike this file's WeakMap/WeakSet
    one-shot guards elsewhere), so it has to be a plain `Set`, not a
    `WeakSet` -- pinned directly since that's an easy, silent regression
    (a `WeakSet` swap would fail only at the `[...pendingHiddenRefresh]`
    spread, not at any call site)."""
    assert "const pendingHiddenRefresh = new Set()" in _SOURCE


def test_executed_merge_schedules_no_list_of_its_own() -> None:
    # core sends `executed` BEFORE `finish_progress` (execution.py), so the
    # progress listener's forced /list always follows the merge -- a second
    # forced fetch here was a guaranteed duplicate.
    body = _function_body("function installExecutedMerge")
    assert "scheduleRefresh" not in body
    assert "mergeBufferRefs(existing, incoming)" in body


def test_display_thumbnails_come_from_the_frame_route_and_degrade_once() -> None:
    body = _function_body("export function setNodeImagesFromRefs")
    assert "thumbUrlForRef(ref, { epoch })" in body
    assert "createThumbImage(node, ref, url)" in body
    # no full-res /view URL on the display path any more
    assert "imageUrlForRef(ref, { preview: true, epoch })" not in body
    create = _function_body("function createThumbImage")
    assert "__epsDegraded" in create
    assert "imageUrlForRef(ref, { preview: true" in create  # the one-shot degrade target


def test_attach_installs_the_focus_swap_as_a_draw_wrap() -> None:
    assert "installFocusedFullResSwap(node)" in _SOURCE
    body = _function_body("function installFocusedFullResSwap")
    # wraps, never replaces core's hook: ours first, then chainHook calls through
    assert "chainHook(" in body and "'onDrawBackground'" in body
    assert "order: 'before'" in body
    assert "node.onDrawBackground =" not in body
    assert "ensureFocusedFullRes(this)" in body


def test_frame_route_and_preview_param_are_pinned_constants() -> None:
    assert "const FRAME_ROUTE = '/eps_image_grid/frame'" in _SOURCE
    assert "const PREVIEW_PARAM = 'webp;80'" in _SOURCE
    assert "const REF_SUBFOLDER_PREFIX = 'eps_image_grid/'" in _SOURCE


# ---- Focused Emit (owner ask 2026-08-23): "if you have a single image in
# focus (double click to make it large) the widget should only output that
# one image." ----


def test_current_focused_frame_id_resolves_imageindex_against_images(grid_api: dict) -> None:
    focus_id = grid_api["focusId"]
    assert focus_id["unfocused"] == ""
    assert focus_id["focused"] == "b.png"
    # A stale/out-of-range imageIndex (a transient mid-rebuild state) must
    # degrade to "" rather than throwing or returning undefined.
    assert focus_id["outOfBounds"] == ""


def test_sync_focus_from_view_writes_the_widget_and_fires_its_callback(
    grid_api: dict,
) -> None:
    sync = grid_api["focusSync"]
    assert sync["afterFocus"] == {"value": "b.png", "calls": 1}
    # Calling again with nothing changed must NOT re-fire the callback --
    # writeFocusWidget's whole point is a cheap per-draw no-op once settled.
    assert sync["afterRepeat"] == {"value": "b.png", "calls": 1}
    assert sync["afterUnfocus"] == {"value": "", "calls": 2}


def test_sync_focus_from_view_hints_only_in_emit_mode_with_a_resolved_focus(
    grid_api: dict,
) -> None:
    hint = grid_api["focusHint"]
    assert hint["emitFocused"] == "mode — 1 focused, emitting only it"
    # Collect ignores `focus` entirely on the backend -- the hint must not
    # claim emission is narrowed there either.
    assert hint["collectFocused"] is None
    assert hint["emitUnfocused"] is None


def test_a_lone_frame_is_never_recorded_as_focused(grid_api: dict) -> None:
    """Otherwise the first collected frame stays focused as more arrive and
    Emit sends only that one."""
    lone = grid_api["focusLoneFrame"]
    assert lone["alone"] == {"focus": "", "label": None}
    assert lone["focus"] == ""
    assert lone["index"] is None


def test_delete_of_the_focused_tile_clears_the_focus_widget_too(grid_api: dict) -> None:
    """No delete-specific code writes the widget -- `setNodeImagesFromRefs`
    already resets `imageIndex` to `null` on any content change (M5,
    verified above), and `syncFocusFromView`'s draw-time poll is what turns
    that into the widget actually clearing on the next draw."""
    delete_clears = grid_api["focusDeleteClears"]
    assert delete_clears["focusedValue"] == "b.png"
    assert delete_clears["clearedAfterDelete"] == ""
    assert delete_clears["backToGrid"] is True


def test_restore_focused_view_resolves_a_persisted_focus_to_an_index(grid_api: dict) -> None:
    assert grid_api["focusRestore"]["resolved"] == 1


def test_restore_focused_view_degrades_when_the_frame_no_longer_exists(grid_api: dict) -> None:
    # Matches the backend's own stale-focus degrade -- never a crash, and
    # never a fabricated index; the grid view (`null`) is left showing.
    assert grid_api["focusRestore"]["staleLeftAsGrid"] is None


def test_restore_focused_view_never_overwrites_an_established_view(grid_api: dict) -> None:
    assert grid_api["focusRestore"]["untouched"] == 1


def test_restore_focused_view_is_a_noop_for_an_empty_focus_value(grid_api: dict) -> None:
    assert grid_api["focusRestore"]["emptyFocusNoop"] is None


def test_focus_widget_is_hidden_on_both_the_canvas_and_vue_paths() -> None:
    """Mirrors `hideGridUuidWidget`'s own BOTH-flags requirement right above
    it in the source -- the backend's INPUT_TYPES options dict already
    covers Vue's `options.hidden`; this is the classic-canvas half."""
    body = _function_body("function hideFocusWidget")
    assert "widget.hidden = true" in body
    assert "hidden: true" in body


def test_attach_hides_the_focus_widget_and_installs_its_draw_sync() -> None:
    assert "hideFocusWidget(node)" in _SOURCE
    assert "installFocusWidgetSync(node)" in _SOURCE
    # Both must run at attach time, same as every other per-node install.
    attach_body = _function_body("export function attach")
    assert "hideFocusWidget(node)" in attach_body
    assert "installFocusWidgetSync(node)" in attach_body


def test_focus_widget_sync_wraps_ondrawbackground_without_replacing_it() -> None:
    body = _function_body("function installFocusWidgetSync")
    assert "chainHook(" in body and "'onDrawBackground'" in body  # wraps, never replaces
    assert "order: 'before'" in body
    assert "node.onDrawBackground =" not in body
    assert "syncFocusFromView(this)" in body


def test_write_focus_widget_sets_value_before_firing_the_callback() -> None:
    """Same load-bearing order `writeUuid` already established: a widget's
    `.callback` is a notification hook, not a setter, so `.value =` must
    happen FIRST or the callback would see/report the stale value."""
    body = _function_body("function writeFocusWidget")
    value_index = body.index("widget.value = value")
    callback_index = body.index("widget.callback(value")
    assert value_index < callback_index


def test_refresh_from_buffer_restores_the_focused_view_after_a_load() -> None:
    body = _function_body("async function refreshFromBuffer")
    assert "restoreFocusedView(node)" in body
    # Must run AFTER the buffer's own refs are in, not before.
    set_index = body.index("setNodeImagesFromRefs(node, data.refs)")
    restore_index = body.index("restoreFocusedView(node)")
    assert set_index < restore_index


def test_focus_widget_survives_a_draw_that_lands_before_the_buffer_settles(
    grid_api: dict,
) -> None:
    """The second-half tab-switch/undo/reload bug: a draw firing before
    `refreshFromBuffer` lands must not let the draw-time poll
    (`syncFocusFromView`) wipe the `focus` widget's already-restored,
    persisted value out from under `restoreFocusedView`, which is still
    coming. Once the buffer actually settles, the persisted value resolves
    normally, and a REAL subsequent unfocus still clears the widget."""
    survives = grid_api["focusSurvivesRebuild"]
    assert survives["survivedPreSettleDraw"] == "b.png"
    assert survives["resolvedAfterSettle"] == 1
    assert survives["clearsAfterRealUnfocus"] == ""


def test_clear_node_preview_marks_the_buffer_settled() -> None:
    """`clearNodePreview` sets `node.images = undefined`, the same shape as
    a not-yet-refreshed node -- without its own settle marker, the Clear
    button's own legitimate widget-clear would be held back by the same
    guard that protects a not-yet-restored one."""
    body = _function_body("function clearNodePreview")
    assert "markBufferSettled(node)" in body


# ---- Undo / tab switch kept un-focusing the grid (owner report 2026-11-02) ----


def test_adopt_preserved_outputs_settles_restores_and_pre_empts_core(grid_api: dict) -> None:
    """Core keeps `app.nodeOutputs` across an undo (`clean = false`) and a
    tab switch (`ChangeTracker.store()/restore()`), and would render the
    rebuilt node from it on the first draw -- then null `imageIndex` when
    its full-res loads land. Adopting the entry first makes the store and
    `node.images` one identity (core's check equal, its load never starts)
    and restores the persisted focus against those very refs."""
    adopt = grid_api["adoptPreserved"]
    assert adopt["adopted"] is True
    assert adopt["afterAdopt"] == {
        "settled": True,
        "imageIndex": 1,
        "thumbs": True,
        "identityEqual": True,
        "coreWouldRerender": False,
    }
    assert adopt["widgetAfterDraw"] == "b.png"
    assert adopt["second"] is False  # settled -> the view is the user's
    assert adopt["untouchedIndex"] == 2


def test_adopt_preserved_outputs_is_a_noop_without_an_entry(grid_api: dict) -> None:
    """A fresh page load has nothing preserved: no adopt, and -- just as
    important -- no settle, so the clearing guard keeps holding the
    persisted focus for the `/list` that is still coming."""
    adopt = grid_api["adoptPreserved"]
    assert adopt["noEntry"] is False
    assert adopt["emptyEntry"] is False
    assert adopt["bareState"] == {"settled": False, "widget": "a.png"}


def test_adopt_preserved_outputs_skips_subgraph_nodes(grid_api: dict) -> None:
    """Same locator rule as `syncCoreOutputStore`: inside a subgraph the
    plain id would be some unrelated root node's store key."""
    adopt = grid_api["adoptPreserved"]
    assert adopt["nestedAdopted"] is False
    assert adopt["nestedUntouched"] is True


def test_core_assigned_images_array_is_not_a_settle(grid_api: dict) -> None:
    """The exact shape core's own preview path leaves behind -- an array in
    `node.images`, a null `imageIndex` from its `onLoaded` -- must not let
    the draw-time poll clear the persisted focus. Until 2026-11-02 it did."""
    assert grid_api["coreArrayIsNotASettle"] == "b.png"


def test_focus_write_is_its_own_undo_step(grid_api: dict) -> None:
    """Core captures undo state at mouse-up, but a tile's focus is set by
    core one draw later and written to the widget the draw after -- so
    without a capture of our own the NEXT action's capture bundled the
    focus in, and undoing that action un-focused the grid."""
    step = grid_api["undoStep"]
    assert step["afterNoChange"] == 0
    assert step["afterFocus"] == 1
    assert step["afterRepeat"] == 1  # an unchanged draw never re-captures
    assert step["afterUnfocus"] == 2
    assert step["calls"] == ["capture", "capture", "check"]
    assert step["legacy"] is True
    assert step["none"] is False


def test_write_focus_widget_guard_reads_only_this_files_settle() -> None:
    body = _function_body("function writeFocusWidget")
    assert "if (!value && !node.__epsGridBufferSettled) return" in body
    assert "Array.isArray(node.images)" not in body
    # The undo step is captured AFTER the value and its callback land.
    assert body.index("widget.callback(value") < body.index("captureUndoStep()")


def test_an_old_saves_lone_focused_frame_is_forgotten_without_a_draw(grid_api: dict) -> None:
    assert grid_api["loneSavedFocus"] == {"focus": "", "index": None}


def test_cores_late_copy_of_the_same_frames_keeps_the_enlarged_one(grid_api: dict) -> None:
    assert grid_api["restoredCopy"] == {"rerender": False, "index": 2}
    assert grid_api["changedFrames"] == {"rerender": True}


def test_adopt_runs_first_in_the_outermost_draw_wrap() -> None:
    """Order is load-bearing twice over: ahead of `syncFocusFromView` in the
    same draw (so the poll reads the restored index), and ahead of core's
    prototype hook (so its identity check is already equal)."""
    body = _function_body("function installFocusWidgetSync")
    assert body.index("adoptPreservedOutputs(this)") < body.index("syncFocusFromView(this)")
    attach_body = _function_body("export function attach")
    swap = attach_body.index("installFocusedFullResSwap(node)")
    sync = attach_body.index("installFocusWidgetSync(node)")
    assert swap < sync  # installed last of the draw wraps -> outermost -> runs first


# ---- Clipspace copy full-res parity (owner report 2026-09-09) ----
#
# "if you right click to copy clipspace from the image grid node, if you
# copy from the grid you get a different image size than if you copy from
# the 1 up view. No matter which view you copy from you should get the
# same (largest possible) size image."
#
# `withGridFullResSrcs` (the pure swap/restore core) is Node-probed above;
# `installClipspaceCopyFullRes` (the `ComfyApp.copyToClipspace` wrap itself)
# is closure-bound over a static core method the same way
# `installCopyImageMenuItem`/`installFocusedFullResSwap` are, so it's pinned
# by source text below, following this file's own convention for that shape
# of wiring.


def test_grid_view_and_focused_view_copy_the_same_full_res_src(grid_api: dict) -> None:
    result = grid_api["clipspaceFullRes"]
    assert result["sameFullResRegardlessOfView"] is True
    assert result["gridMatchesExpected"] is True
    assert result["focusedMatchesExpected"] is True


def test_full_res_swap_restores_the_thumbnails_afterwards(grid_api: dict) -> None:
    result = grid_api["clipspaceFullRes"]
    assert result["restoredAfterGridCopy"] is True
    assert result["restoredAfterFocusedCopy"] is True


def test_with_grid_full_res_srcs_returns_the_wrapped_calls_result(grid_api: dict) -> None:
    assert grid_api["clipspaceFullRes"]["returnsFnResult"] is True


def test_with_grid_full_res_srcs_degrades_when_node_images_is_missing(grid_api: dict) -> None:
    """A node mid-load with no ref buffer yet (`node.images` still
    `undefined`) must not break the copy -- every tile is left exactly as
    it was, and the wrapped call still runs."""
    result = grid_api["clipspaceFullRes"]["noImagesArrayDegradesToANoop"]
    assert result == {"fnRan": True, "untouched": True}


def test_with_grid_full_res_srcs_degrades_on_a_length_mismatch(grid_api: dict) -> None:
    """Fewer refs than `imgs` swaps only the tiles that line up and leaves
    the rest as thumbnails -- then restores everything it DID touch."""
    result = grid_api["clipspaceFullRes"]["lengthMismatch"]
    assert result == {"firstSwapped": True, "restLeftAsThumbs": True, "allRestored": True}


def test_with_grid_full_res_srcs_degrades_on_a_ref_missing_filename(grid_api: dict) -> None:
    result = grid_api["clipspaceFullRes"]["missingRefFilename"]
    assert result == {"othersStillSwapped": True, "badTileLeftAsThumb": True}


def test_with_grid_full_res_srcs_passes_through_a_node_with_no_imgs(grid_api: dict) -> None:
    """A node nothing has ever been collected into (`node.imgs` still
    `null`) still runs the wrapped call and returns its result -- there is
    nothing to swap or restore."""
    result = grid_api["clipspaceFullRes"]["noImgsArrayStillCallsThrough"]
    assert result == {"ran": True, "result": "ok"}


def test_with_grid_full_res_srcs_restores_before_a_throw_propagates(grid_api: dict) -> None:
    """A throwing original (stood in for here by a throwing *fn*) must
    never break the copy silently -- every touched src is restored in the
    `finally` before the error propagates; it is never swallowed."""
    result = grid_api["clipspaceFullRes"]["throwingFnPropagatesAndStillRestores"]
    assert result == {"threw": "boom", "restored": True}


def test_clipspace_copy_full_res_is_wrapped_once_and_class_gated() -> None:
    body = _function_body("function installClipspaceCopyFullRes")
    assert "if (clipspaceCopyWrapped) return" in body
    assert "clipspaceCopyWrapped = true" in body
    assert "ComfyApp.copyToClipspace = function (node, ...rest) {" in body
    # Non-EPSImageGrid nodes pass straight through to *original* -- no swap
    # logic runs for them at all.
    assert "if (nodeClassOf(node) !== CLASS_ID) return original.call(this, node, ...rest)" in body
    # The original itself always runs, wrapped in the full-res swap for a
    # grid node -- never replaced, never skipped.
    assert "withGridFullResSrcs(node, () => original.call(this, node, ...rest))" in body


def test_clipspace_copy_full_res_never_touches_image_index() -> None:
    """The whole reason a grid-view copy and a focused-view copy agree:
    neither `installClipspaceCopyFullRes` nor `withGridFullResSrcs` reads or
    writes `node.imageIndex` -- core's own selection logic is left
    completely alone."""
    install_body = _function_body("function installClipspaceCopyFullRes")
    swap_body = _function_body("export function withGridFullResSrcs")
    assert "imageIndex" not in install_body
    assert "imageIndex" not in swap_body


def test_clipspace_copy_full_res_restores_in_a_finally() -> None:
    body = _function_body("export function withGridFullResSrcs")
    finally_index = body.index("finally")
    assert finally_index != -1
    assert "img.src = src" in body[finally_index:]


def test_init_installs_the_clipspace_copy_full_res_wrap() -> None:
    body = _function_body("export function init")
    assert "installClipspaceCopyFullRes()" in body


# ---- v0.98.0 "Collect only" link dimming ----------------------------------


def test_output_link_ids_collects_only_the_three_named_dimmable_outputs(
    grid_api: dict,
) -> None:
    # image/width/height, in RETURN_NAMES order; `ignored_other` and the
    # malformed `null` `.links` array both contribute nothing.
    assert grid_api["dimIds"] == [1, 2, 3]


def test_dim_paints_every_output_link_the_same_dim_grey(grid_api: dict) -> None:
    result = grid_api["dimRoundTrip"]
    assert result["dimmedBothToSameColor"] is True
    assert result["ownedByGridWhileDimmed"] is True


def test_dim_is_change_gated_a_noop_pass_never_redirties(grid_api: dict) -> None:
    result = grid_api["dimRoundTrip"]
    assert result["dirtiedOnceForTheDim"] is True
    assert result["noopDoesNotRedirty"] is True


def test_leaving_collect_only_restores_each_links_exact_prior_colour(
    grid_api: dict,
) -> None:
    # item 2: "usually undefined" for a never-coloured link, but a link
    # someone else (e.g. distributor.js) had already coloured comes back to
    # EXACTLY that colour, not undefined and not the dim grey.
    result = grid_api["dimRoundTrip"]
    assert result["restoredUndefinedExactly"] is True
    assert result["restoredPriorColorExactly"] is True
    assert result["ownerClearedOnRestore"] is True


def test_a_link_connected_while_already_in_collect_only_gets_dimmed(
    grid_api: dict,
) -> None:
    result = grid_api["dimNewConnection"]
    assert result["cUntouchedBeforeConnect"] is True
    assert result["cDimmedAfterConnect"] is True
    assert result["aStillDimmed"] is True  # untouched sibling unaffected


def test_a_link_disconnected_while_dimmed_is_dropped_from_tracking(grid_api: dict) -> None:
    result = grid_api["dimDisconnect"]
    assert result["aStillDimmed"] is True
    assert result["droppedFromTracking"] is True


def test_force_undim_restores_even_though_the_widget_still_says_collect_only(
    grid_api: dict,
) -> None:
    # The onRemoved path (installLinkDimCleanup): the node is being torn
    # down, so there is nothing left to derive the mode FROM -- restore
    # unconditionally rather than leaving a permanently grey orphaned link.
    result = grid_api["dimForceUndim"]
    assert result["dimmedFirst"] is True
    assert result["modeStillSaysCollectOnly"] is True
    assert result["restoredAnyway"] is True
    assert result["ownerCleared"] is True


def test_distributor_resync_hook_fires_once_only_on_restore_after_the_colour(
    grid_api: dict,
) -> None:
    # The distributor.js convention: no ping-pong while dimmed (the hook is
    # never called during dimming), and exactly one direct call -- never a
    # subscription -- once this file lets go of the link.
    result = grid_api["dimResyncHook"]
    assert result["noCallWhileDimming"] is True
    assert result["calledExactlyOnceOnRestore"] is True
    assert result["restoredColorFirst"] is True


def test_a_link_another_node_has_claimed_is_never_recoloured(grid_api: dict) -> None:
    """The owner tag is a claim: Collect only must not paint over a link some
    other EPS node is colouring, nor take its tag, nor "restore" it later --
    while a link nobody owns is still dimmed and still gets its colour back."""
    result = grid_api["dimOtherOwner"]
    assert result["whileDimming"] == {
        "claimedColor": "orange",
        "claimedOwner": "EPSSwitcher:all-off",
        "freeColor": "rgba(128,128,128,0.25)",
        "freeOwner": "EPSImageGrid:collect-only",
        "claimedTracked": False,
    }
    assert result["afterRestore"] == {
        "claimedColor": "orange",
        "claimedOwner": "EPSSwitcher:all-off",
        "freeColor": "teal",
        "freeOwnerCleared": True,
    }
    assert result["loneClaimedLinkDirtied"] == 0


def test_dim_is_a_pure_noop_outside_collect_only(grid_api: dict) -> None:
    result = grid_api["dimNoopWhenNotCollectOnly"]
    assert result["untouchedColor"] is True
    assert result["notDirtied"] is True


def test_dim_link_color_is_a_visibly_dim_low_alpha_grey() -> None:
    assert "rgba(128,128,128,0.25)" in _SOURCE


def test_attach_wires_all_three_collect_only_dim_installers() -> None:
    assert "installModeDimSync(node)" in _SOURCE
    assert "installLinkDimConnectionsSync(node)" in _SOURCE
    assert "installLinkDimCleanup(node)" in _SOURCE


def test_configure_refresh_also_rederives_link_dimming() -> None:
    """The rebuild-survives-teardown law (FORMAT.md §7.9): a tab switch/
    undo/redo/pasted-node restore must re-derive the dim from the
    JUST-RESTORED `mode` widget value, not assume/inherit anything."""
    body = _function_body("function installConfigureRefresh")
    assert "reconcileLinkDimming(this)" in body


def test_mode_widget_callback_chains_never_replaces_the_original() -> None:
    body = _function_body("function installModeDimSync")
    assert "chainHook(\n    widget,\n    'callback'," in body
    assert "widget.callback =" not in body
    assert "reconcileLinkDimming(node)" in body


def test_link_dim_connections_sync_chains_never_replaces_onconnectionschange() -> None:
    body = _function_body("function installLinkDimConnectionsSync")
    assert "chainHook(" in body and "'onConnectionsChange'" in body
    assert "node.onConnectionsChange =" not in body
    assert "reconcileLinkDimming(this)" in body


def test_link_dim_cleanup_chains_never_replaces_onremoved() -> None:
    body = _function_body("function installLinkDimCleanup")
    assert "chainHook(" in body and "'onRemoved'" in body
    assert "order: 'before'" in body and "node.onRemoved =" not in body
    assert "forceUndim: true" in body


def test_mode_dim_sync_and_connections_sync_are_guarded_per_instance() -> None:
    """Each installer guards on its OWN flag (never `attachedNodes`, which
    only guards `attach()` itself) -- matches every other `install*` helper
    in this file."""
    assert "widget.__epsGridDimSyncInstalled" in _SOURCE
    assert "node.__epsGridLinkDimConnectionsWrapped" in _SOURCE
    assert "node.__epsGridLinkDimCleanupWrapped" in _SOURCE


# ===========================================================================
# v1.2.0 NESTED REACH (owner ask 2026-10-03: "make sure all of the nodes that
# can control other nodes also looks into nested nodes"; FORMAT.md §7.10).
#
# Driven for real under Node: tests/nested_image_grid_probe.mjs runs the real
# image_grid.js against the shared fake nested litegraph (tests/nested_graph.
# mjs -- SubgraphNode.subgraph, boundary links with origin id -10 / target id
# -20, one definition shared by several SubgraphNodes). What it cannot cover
# (the rig must): the real LGraph/LLink classes, a real run's execution ids,
# core's Pinia output store and canvas repaint.
# ===========================================================================

NESTED_PROBE = Path(__file__).resolve().parent / "nested_image_grid_probe.mjs"


@pytest.fixture(scope="module")
def nested(tmp_path_factory: pytest.TempPathFactory) -> dict:
    layout = _build_grid_layout(tmp_path_factory.mktemp("nested_grid"))
    result = run_probe(layout, NESTED_PROBE.read_text(encoding="utf-8"))
    # No module warning may have fired anywhere in the probe (an `attach
    # failed` / `... threw` would otherwise hide behind a green assertion).
    assert result["warns"] == [], result["warns"]
    return result


# ---- 1. identity collision on paste ----


def test_a_grid_pasted_into_a_subgraph_next_to_a_root_grid_is_minted(nested: dict) -> None:
    got = nested["pasteNested"]
    assert got["nestedMinted"] is True  # property AND widget carry the fresh uuid
    assert got["rootKept"] is True
    # The buffer travels: cloned FROM the shared uuid TO the minted one, and
    # the display refresh fetches the NEW uuid.
    assert got["cloned"] == [{"from": "00000001-0000-4000-8000-000000000000", "toIsNew": True}]
    assert got["refreshedNewUuid"] is True


def test_a_nested_duplicate_names_its_path_in_the_log_line(nested: dict) -> None:
    line = nested["pasteNested"]["logLine"]
    assert line is not None
    # shape kept ("node #N: grid_uuid collided ...") with the path added
    assert "node #2 (path 3:2): grid_uuid collided with a live sibling" in line


def test_a_root_grid_pasted_next_to_a_nested_grid_is_minted(nested: dict) -> None:
    got = nested["pasteRootNextToNested"]
    assert got["rootMinted"] is True
    assert got["nestedKept"] is True
    assert got["cloneCount"] == 1
    # a root node's label is unchanged -- no path noise for the flat case
    assert "node #9: grid_uuid collided" in got["logLine"]


def test_two_grids_in_different_subgraph_definitions_are_detected(nested: dict) -> None:
    # neither grid is in the root list: only a whole-workflow walk sees the pair
    got = nested["pasteNestedNextToNested"]
    assert got["pastedMinted"] is True
    assert got["otherKept"] is True
    assert got["cloneCount"] == 1
    assert "node #2 (path 4:2): grid_uuid collided" in got["logLine"]


def test_a_shared_definition_grid_is_not_its_own_sibling(nested: dict) -> None:
    got = nested["pasteShared"]
    # the SAME object really is walked under both path ids ...
    assert got["pathsSeen"] == ["10:2", "11:2"]
    # ... and still never collides with itself: nothing minted, nothing cloned
    assert got["uuidUnchanged"] is True
    assert got["cloneCount"] == 0
    assert got["logged"] is False


# ---- 2. settled-collision sweep ----


def test_sweep_a_nested_duplicate_loses_to_the_lower_root_id(nested: dict) -> None:
    got = nested["sweepNestedLoses"]
    assert got["keeperKept"] is True
    assert got["dupMinted"] is True
    assert got["cloneCount"] == 1  # never a data loss: the buffer is cloned
    line = got["logLine"]
    assert "reminting node #2 (path 3:2) (buffer cloned, lowest-id node keeps the identity)" in line


def test_sweep_ranks_by_path_id_not_root_first(nested: dict) -> None:
    # root #5 vs nested "3:2": "3:2" < "5" per comparePathIds, so the ROOT
    # grid is the one reminted.
    got = nested["sweepPathOrdering"]
    assert got["nestedKept"] is True
    assert got["rootMinted"] is True
    assert "reminting node #5 (buffer cloned" in got["logLine"]  # root: no path suffix


def test_sweep_compares_path_segments_numerically(nested: dict) -> None:
    # root 12, "3:2", "10:1": numeric per segment -> "3:2" < "10:1" < "12"
    got = nested["sweepNumericSegments"]
    assert got["keeper"] == [False, True, False]
    assert got["cloneCount"] == 2
    assert "reminting node #1 (path 10:1)" in got["logs"][0]
    assert "reminting node #12 (buffer cloned" in got["logs"][1]


def test_sweep_leaves_a_lone_shared_definition_grid_alone(nested: dict) -> None:
    got = nested["sweepSharedAlone"]
    assert got["unchanged"] is True
    assert got["cloneCount"] == 0
    assert got["logged"] is False


def test_sweep_dedupes_a_shared_definition_grid_by_object(nested: dict) -> None:
    # root #5 + ONE grid object under "10:2" and "11:2": that is a single
    # duplicate (one remint, one clone), not one per path id.
    got = nested["sweepSharedDuplicate"]
    assert got["rootKept"] is True
    assert got["sharedMinted"] is True
    assert got["cloneCount"] == 1
    assert len(got["logs"]) == 1
    assert "(path 10:2)" in got["logs"][0]  # the LOWEST path id names it


# ---- 3. post-run refresh keyed by execution path id ----


def test_progress_state_keyed_by_the_path_id_refreshes_the_nested_grid_once(nested: dict) -> None:
    got = nested["progressNested"]
    assert got["afterRunning"] == {"root": 0, "nested": 0}
    assert got["afterNestedFinish"] == {"root": 0, "nested": 1}
    # the registry resends every non-pending node's state: no second fetch
    assert got["afterResend"] == {"root": 0, "nested": 1}


def test_a_root_key_refreshes_only_the_root_grid_that_owns_it(nested: dict) -> None:
    # root grid id 3 and nested grid with LOCAL id 3 (path "4:3"): "3" is the
    # root one, never the nested one
    got = nested["progressNested"]
    assert got["afterRootKey"] == {"root": 1, "nested": 1}
    assert got["afterRootResend"] == {"root": 1, "nested": 1}


def test_a_bare_local_id_never_matches_a_nested_grid(nested: dict) -> None:
    assert nested["progressBareIdIgnored"]["refreshes"] == 0


def test_two_instances_of_one_definition_do_not_mask_each_other(nested: dict) -> None:
    # events: 10:2 done/11:2 running -> 11:2 done too -> resend -> both
    # running -> both done in ONE event. A single per-node memory re-fired or
    # swallowed these; per node+path gives 1, 2, 2, 2, 3 (one fetch per event
    # that carries a fresh transition, never one per instance).
    assert nested["progressShared"]["steps"] == [1, 2, 2, 2, 3]


def test_a_finish_in_a_hidden_tab_flushes_once_even_under_two_path_ids(nested: dict) -> None:
    got = nested["progressHidden"]
    assert got["whileHidden"] == 0  # queued, not fetched (2026-08-26 backoff)
    assert got["afterVisible"] == 1  # one node object -> one flush


def test_the_empty_buffer_warning_reads_the_real_wiring_across_the_boundary(nested: dict) -> None:
    got = nested["progressWarning"]
    # nested grid fed from a subgraph input that nothing outside feeds: the
    # run sees no input, so the warning fires (it used to be silenced by the
    # non-null inner link) ...
    assert got["danglingBoundaryWarns"] == 1
    # ... and not once the outside is wired
    assert got["wiredBoundaryAddsNoToast"] == 0
    # flat behaviour unchanged: a linked input is silent, an unlinked one warns
    assert got["flatWarnedFor"] == ["bare grid"]


# ---- 4. core output store ----


def test_a_nested_grid_writes_core_store_under_the_subgraph_locator(nested: dict) -> None:
    got = nested["store"]
    # `<immediate-containing-subgraph-uuid>:<local id>` -- types/
    # nodeIdentification.ts NodeLocatorId, exactly what core's own
    # nodeToNodeLocatorId reads back in updatePreviews
    assert got["key"] == "00000077-0000-4000-8000-000000000000:2"
    after = got["afterSet"]
    assert after["storeKeyed"] is True
    assert after["sharedIdentity"] is True  # node.images IS the store's array
    assert after["coreWouldRerender"] is False
    # a ROOT node with the same bare id keeps its own entry
    assert after["bystanderUntouched"] is True


def test_a_nested_grid_survives_the_core_executed_clobber(nested: dict) -> None:
    got = nested["store"]["afterMerge"]
    assert got["clobberedBefore"] is True  # core replaced the entry with 1 ref
    assert got["allThree"] == ["a.png", "b.png", "c.png"]
    assert got["coreWouldRerender"] is False
    assert got["storeIdentity"] is True


def test_an_emptied_nested_grid_removes_only_its_own_store_entry(nested: dict) -> None:
    got = nested["store"]["afterEmpty"]
    assert got["nestedEntryDeleted"] is True
    assert got["bystanderUntouched"] is True


def test_the_store_is_left_alone_when_the_locator_cannot_be_proven(nested: dict) -> None:
    refusals = nested["store"]["refusals"]
    assert refusals["control"] == ["00000078-0000-4000-8000-000000000000:2"]
    for case in ("nonUuidSubgraphId", "staleWorkflow", "idWithColon", "notASubgraph"):
        assert refusals[case] == [], case


def test_clear_on_a_nested_grid_repaints_the_nodes_own_graph(nested: dict) -> None:
    # the root canvas is detached while a subgraph is on screen
    # (LGraph.attachCanvas), so app.graph.setDirtyCanvas repaints nothing
    assert nested["repaint"] == {"subgraphDirtied": 1, "rootDirtied": 0}


# ---- 5. Collect-only link dimming across the boundary ----


def test_dim_follows_a_grid_wire_into_a_subgraph_and_restores_exactly(nested: dict) -> None:
    got = nested["dimOutsideIn"]
    dimmed = got["dimmed"]
    assert dimmed["outer"] is True  # the grid's own link (id-based, as before)
    assert dimmed["inner"] is True  # the continuation inside the subgraph
    assert dimmed["innerOwned"] is True
    assert dimmed["tracked"] == 1
    assert dimmed["resyncsWhileDimming"] == 0  # no ping-pong while dimmed
    assert got["dirtyAfterDim"] == 1
    assert got["noopRedirty"] == 0  # change-gated, like the flat path
    assert got["restoredOuter"] is True
    assert got["restoredInnerExactly"] is True  # the prior colour, not undefined
    assert got["resyncsAfterRestore"] == 1  # the reader's hook, once, after
    assert got["trackedAfter"] == 0


def test_dim_leaves_a_neighbouring_owners_link_alone(nested: dict) -> None:
    got = nested["dimOutsideIn"]
    assert got["dimmed"]["unrelatedUntouched"] is True
    assert got["unrelatedStillUntouched"] is True


def test_a_continuation_link_taken_over_while_dimmed_keeps_its_new_owner(nested: dict) -> None:
    got = nested["dimTakenOver"]
    assert got["colourKept"] is True
    assert got["tagKept"] is True
    assert got["resyncs"] == 0
    assert got["dropped"] is True


def test_cutting_the_grids_wire_releases_the_continuation(nested: dict) -> None:
    got = nested["dimCutOuterWire"]
    assert got["dimmedAgain"] is True
    assert got["innerRestored"] is True
    assert got["resyncs"] == 1


def test_a_wire_removed_inside_the_subgraph_is_dropped_quietly(nested: dict) -> None:
    got = nested["dimInnerWireRemoved"]
    assert got["was"] is True
    assert got["dropped"] is True
    assert got["resyncs"] == 0


def test_a_grid_inside_a_subgraph_dims_the_wire_that_leaves_through_it(nested: dict) -> None:
    got = nested["dimInsideOut"]
    assert got["dimmed"] == {"inner": True, "outer": True}
    # onRemoved's forceUndim: the node's outputs are already torn down, so the
    # tracked link OBJECTS are the only way to release the outer wire
    assert got["outerRestoredExactly"] is True
    assert got["innerRestored"] is True
    assert got["resyncs"] == 1


def test_the_existing_triggers_rederive_the_nested_dim(nested: dict) -> None:
    # attach(): mode combo callback on, off, then onConfigure (load/undo/paste)
    assert nested["dimHooks"]["steps"] == [True, True, True, True]


def test_loaded_graph_node_rederives_the_dim_after_the_whole_graph_is_configured(
    nested: dict,
) -> None:
    # a nested grid's own onConfigure runs before the root's nodes exist, so
    # loadedGraphNode (per node, nested included) is what makes the load case
    assert nested["dimLoaded"] == {"before": True, "after": True}


def test_dim_follows_a_chain_through_two_subgraph_levels(nested: dict) -> None:
    got = nested["dimTwoLevels"]
    assert got["dimmed"] == [True, True, True]
    assert got["restored"] == [True, True, True]
    assert got["resyncs"] == 1  # one call per consuming node, after the pass


def test_dim_skips_a_link_inside_a_definition_shared_by_several_instances(nested: dict) -> None:
    # the shared inner link carries a different feed per instance; dimming it
    # for one instance's grid would paint a live wire for the others
    got = nested["dimSharedDefinitionFeed"]
    assert got["ownOuterWireDimmed"] is True
    assert got["otherInstanceWireUntouched"] is True
    assert got["sharedInnerLeftAlone"] is True
    assert got["nothingTracked"] is True


def test_a_grid_inside_a_shared_definition_dims_every_instances_outer_wire(nested: dict) -> None:
    got = nested["dimSharedDefinitionGrid"]
    assert got["both"] == [True, True]
    assert got["restored"] == [True, True]


def test_flat_dim_never_allocates_or_resolves_anything_nested(nested: dict) -> None:
    got = nested["dimFlat"]
    assert got["dimmed"] is True
    assert got["restored"] is True
    assert got["nestedStateNeverAllocated"] is True


# ---- source pins: the structure the behaviour above rests on ----


def test_image_grid_imports_the_shared_nested_helpers_instead_of_copying_them() -> None:
    # The pack's shared-code rule: one definition of the walk / ordering /
    # resolvers (web/lora_library/api.js), imported here -- never a by-hand
    # copy that the next fix would miss.
    assert "from '../lora_library/api.js'" in _SOURCE
    for name in ("walkLiveNodes", "comparePathIds", "resolveOutputTargets", "resolveInputSources"):
        assert re.search(rf"^\s+{name},?$", _SOURCE, re.M), name
        assert f"function {name}(" not in _SOURCE, f"{name} must be imported, not redefined"


def test_no_root_only_node_walk_is_left_in_image_grid() -> None:
    # every other-node read goes through the whole-workflow walk now
    assert "app.graph?._nodes" not in _SOURCE
    assert "app.graph?.nodes" not in _SOURCE
    assert "app.graph?.setDirtyCanvas" not in _SOURCE  # root canvas is detached in a subgraph
    for marker in ("function siblingUuids", "function liveGridEntries"):
        assert "walkLiveNodes(app.graph)" in _function_body(marker), marker
    assert "walkLiveNodes(app.graph)" in _function_body("function installExecutionRefreshListener")


def test_progress_listener_looks_up_the_path_id_and_keeps_per_path_memory() -> None:
    body = _function_body("function installExecutionRefreshListener")
    assert "nodes[pathId]" in body
    assert "nodes[String(node.id)]" not in body
    assert "byPath.get(pathId)" in body
    assert "byPath.set(pathId, state)" in body
    assert "new WeakMap()" in _SOURCE.split("const lastKnownProgressState", 1)[1].split("\n", 1)[0]


def test_sweep_orders_by_path_id_not_numeric_node_id() -> None:
    body = _function_body("function scheduleSettledCollisionSweep")
    assert "comparePathIds(a.pathId, b.pathId)" in body
    assert "(a.id || 0) - (b.id || 0)" not in body
    assert "comparePathIds(pathId, known) < 0" in _function_body("function liveGridEntries")


def test_core_locator_is_the_proven_subgraph_key_with_a_stale_instance_guard() -> None:
    body = _function_body("function coreOutputLocator")
    assert "return String(node.id)" in body  # the root key, unchanged
    assert "`${subgraphId}:${nodeId}`" in body
    assert "graph.isRootGraph !== false" in body  # core's isSubgraph()
    assert "rootGraphOf(graph) !== app.graph" in body  # replaced-graph guard
    assert "CORE_UUID_RE.test(subgraphId)" in body
    assert "coreOutputLocator(node)" in _function_body("export function syncCoreOutputStore")


def test_loaded_graph_node_rederives_link_dimming() -> None:
    body = _function_body("export function loadedGraphNode")
    assert "reconcileLinkDimming(node)" in body


def test_continuation_dimming_tracks_link_objects_not_ids() -> None:
    body = _function_body("function reconcileContinuationDimming")
    assert "node.__epsGridDimmedNestedLinks" in body
    assert "new Map()" in body  # link OBJECT -> {graph, targets}; ids are per-graph
    assert "dimStash" in body and "LINK_COLOR_OWNER_KEY" in body
    # the flat id-based passes are untouched and still run first
    flat = _function_body("export function reconcileLinkDimming")
    assert "node.__epsGridDimmedLinkIds" in flat
    after_flat_passes = flat.index("tracked.add(id)")
    assert after_flat_passes < flat.index("reconcileContinuationDimming(node, shouldDim)")
