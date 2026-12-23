"""EPS Frame Saver follows the file picked in a WIRED Load Video.

A Load Video wired into the `video` input is the Frame Saver's source, and its
`file` widget can change without any wire moving. Before v0.110.26 nothing
told the Frame Saver: the preview, the frame count and the size kept describing
the old file while a Run used the new one (adversarial review of the size
badge, 2026-12-06).

Drives the REAL ``attach()`` under Node against a fake DOM and a recording
``api.fetchApi``; what is asserted is what the node ASKS THE SERVER for (the
probe requests), which is what decides everything it then shows.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB = REPO_ROOT / "web" / "eps_image"
NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

PROBE = r"""
import { calls } from './scripts/api.js'

const stub = (name) => new Proxy(function () {}, {
  get: (t, p) => p === Symbol.toPrimitive ? () => ''
    : p === 'style' ? new Proxy({}, { set: () => true, get: () => '' })
    : p === 'classList' ? { add() {}, remove() {}, toggle() {} }
    : p === 'children' ? [] : stub(p),
  set: () => true, apply: () => stub('r'),
})
// A stub that remembers what was put on it: its text, class and listeners.
const made = []
const element = () => {
  const seen = { on: {} }
  const base = stub('el')
  const proxy = new Proxy(function () {}, {
    get: (t, p) => p === 'addEventListener' ? (type, fn) => { (seen.on[type] ??= []).push(fn) }
      : p in seen ? seen[p] : base[p],
    set: (t, p, v) => { seen[p] = v; return true }, apply: () => stub('r'),
  })
  made.push({ seen, proxy })
  return proxy
}
globalThis.document = {
  createElement: () => element(), getElementById: () => null, head: stub('head'),
  body: stub('body'), createTextNode: () => stub('t'),
  addEventListener() {}, removeEventListener() {},
}
globalThis.window = { isSecureContext: true, addEventListener() {}, removeEventListener() {} }
globalThis.Node = class {}
globalThis.localStorage = { getItem: () => null, setItem() {} }
const warnings = []
console.warn = (...a) => warnings.push(a.map(String).join(' '))

const saver = await import('./extensions/comfyui-epsnodes/eps_image/frame_saver.js')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const makeGraph = () => {
  const graph = { nodes: new Map(), links: new Map(), setDirtyCanvas() {} }
  graph.getNodeById = (id) => graph.nodes.get(id) ?? null
  return graph
}
const makeLoadVideo = (graph, id, file) => {
  const node = { id, comfyClass: 'LoadVideo', type: 'LoadVideo', title: 'Load Video', graph,
    widgets: [{ name: 'file', value: file, options: {} }], inputs: [], outputs: [{ name: 'VIDEO', links: [] }] }
  graph.nodes.set(id, node)
  return node
}
const makeSaver = (graph, id) => {
  const node = {
    id, comfyClass: 'EPSFrameSaver', properties: {}, graph,
    inputs: [{ name: 'video', link: null }], outputs: [],
    widgets: [{ name: 'video_path', value: '', options: {} }, { name: 'frame', value: 0, options: {} }],
    addDOMWidget(name, type, el, opts) { const w = { name, type, element: el, options: opts || {} }; this.widgets.push(w); return w },
    addWidget(type, name, v, cb, opts) { const w = { type, name, value: v, callback: cb, options: opts || {} }; this.widgets.push(w); return w },
    setDirtyCanvas() {}, size: [300, 300], setSize() {}, computeSize: () => [300, 300],
  }
  graph.nodes.set(id, node)
  return node
}
let nextLink = 1
const wire = (graph, from, to) => {
  const id = nextLink++
  graph.links.set(id, { id, origin_id: from.id, origin_slot: 0, target_id: to.id, target_slot: 0 })
  to.inputs[0].link = id
  to.onConnectionsChange?.(1, 0, true, graph.links.get(id), to.inputs[0])
}
const unwire = (graph, to) => {
  const id = to.inputs[0].link
  graph.links.delete(id)
  to.inputs[0].link = null
  to.onConnectionsChange?.(1, 0, false, null, to.inputs[0])
}
/** Picks a file the way the widget does: value first, then its callback. */
const pick = (loader, file) => {
  const widget = loader.widgets[0]
  widget.value = file
  widget.callback?.(file)
}
const probed = () => calls
  .map((c) => String(c[0]))
  .filter((url) => url.includes('/eps_frame_saver/probe'))
  .map((url) => decodeURIComponent(url.split('input_ref=')[1] ?? url))
const settle = async () => { await sleep(40) }
const out = {}

// ---- one Frame Saver fed by a Load Video ----
{
  const graph = makeGraph()
  const loader = makeLoadVideo(graph, 1, 'a.mp4')
  let userCallbackSaw = null
  loader.widgets[0].callback = function (value) { userCallbackSaw = value; return 'kept' }
  const node = makeSaver(graph, 2)
  saver.attach(node)
  node.onAdded?.(graph)
  await settle()
  calls.length = 0
  wire(graph, loader, node)
  await settle()
  const afterWire = probed()

  calls.length = 0
  const returned = (() => { loader.widgets[0].value = 'b.mp4'; return loader.widgets[0].callback('b.mp4') })()
  await settle()
  const afterPick = probed()

  calls.length = 0
  pick(loader, 'b.mp4') // the same file again: nothing changed
  await settle()
  const afterSamePick = probed()

  calls.length = 0
  unwire(graph, node)
  await settle()
  calls.length = 0
  pick(loader, 'c.mp4') // no longer our source
  await settle()
  const afterUnwiredPick = probed()

  out.single = { afterWire, afterPick, afterSamePick, afterUnwiredPick, userCallbackSaw, returned }
}

// ---- two Frame Savers on one Load Video; one is deleted ----
{
  const graph = makeGraph()
  const loader = makeLoadVideo(graph, 1, 'a.mp4')
  const first = makeSaver(graph, 2)
  const second = makeSaver(graph, 3)
  for (const node of [first, second]) { saver.attach(node); node.onAdded?.(graph) }
  await settle()
  wire(graph, loader, first)
  wire(graph, loader, second)
  await settle()

  calls.length = 0
  pick(loader, 'b.mp4')
  await settle()
  const both = probed()

  first.onRemoved?.()
  graph.nodes.delete(first.id)
  calls.length = 0
  pick(loader, 'c.mp4')
  await settle()
  out.pair = { both, afterOneRemoved: probed() }
}

// ---- a Load Video with NO file yet: picking the first one is noticed ----
{
  const graph = makeGraph()
  const loader = makeLoadVideo(graph, 1, '')
  const node = makeSaver(graph, 2)
  saver.attach(node)
  node.onAdded?.(graph)
  await settle()
  wire(graph, loader, node)
  await settle()
  calls.length = 0
  pick(loader, 'first.mp4')
  await settle()
  out.emptyThenPicked = probed()
}

// ---- what the panel says and does while only a wire feeds it ----
{
  made.length = 0
  const { app } = await import('./scripts/app.js')
  const graph = makeGraph()
  const loader = makeLoadVideo(graph, 1, 'a.mp4')
  const node = makeSaver(graph, 2)
  saver.attach(node)
  node.onAdded?.(graph)
  await settle()
  const counter = made.find((m) => m.seen.className === 'epsfs-counter').seen
  const unwired = counter.textContent
  wire(graph, loader, node)
  await settle()
  const drops = node.widgets.filter((w) => w.element).map((w) => {
    const { on } = made.find((m) => m.proxy === w.element).seen
    app.dragOverNode = null
    let prevented = false
    const event = { dataTransfer: { items: [{ kind: 'file' }] }, preventDefault() { prevented = true } }
    for (const fn of on.dragover ?? []) fn(event)
    for (const fn of on.drop ?? []) fn(event)
    return prevented && app.dragOverNode === node
  })
  out.panel = { unwired, wired: counter.textContent, drops }
}

out.warnings = warnings.filter((w) => w.includes('frame_saver'))
process.stdout.write('\nRESULT:' + JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def probe(tmp_path_factory: pytest.TempPathFactory) -> dict:
    layout = tmp_path_factory.mktemp("wired_source_layout")
    module_dir = layout / "extensions" / "comfyui-epsnodes" / "eps_image"
    module_dir.mkdir(parents=True)
    shutil.copyfile(WEB / "frame_saver.js", module_dir / "frame_saver.js")
    helpers_dir = layout / "extensions" / "comfyui-epsnodes" / "lora_library"
    helpers_dir.mkdir(parents=True)
    for name in ("panel_helpers.js", "api.js", "version.js"):
        shutil.copyfile(WEB.parent / "lora_library" / name, helpers_dir / name)
    scripts = layout / "scripts"
    scripts.mkdir()
    (scripts / "app.js").write_text("export const app = {}\n", encoding="utf-8")
    (scripts / "api.js").write_text(
        "export const calls = []\n"
        "export const api = {\n"
        "  apiURL: (p) => p,\n"
        "  fetchApi: async (url, opts) => { calls.push([url, opts]); "
        "return { ok: true, status: 200, json: async () => "
        "({ fps: 24, frame_count: 48, width: 1920, height: 1080, duration: 2, is_local: true }) } },\n"
        "  addEventListener: () => {}\n"
        "}\n",
        encoding="utf-8",
    )
    (layout / "package.json").write_text('{"type":"module"}', encoding="utf-8")
    (layout / "probe.mjs").write_text(PROBE, encoding="utf-8")
    result = subprocess.run(
        [NODE, str(layout / "probe.mjs")],
        capture_output=True,
        encoding="utf-8",
        cwd=layout,
        timeout=60,
    )
    assert result.returncode == 0, f"probe failed:\n{result.stderr}"
    return json.loads(result.stdout.rsplit("\nRESULT:", 1)[1])


def test_wiring_a_load_video_probes_its_file(probe: dict) -> None:
    assert probe["single"]["afterWire"] == ["a.mp4"]


def test_picking_another_file_in_the_wired_load_video_reprobes(probe: dict) -> None:
    """The bug: this list was empty, so the old size, frame count and preview stayed."""
    assert probe["single"]["afterPick"] == ["b.mp4"]


def test_the_load_videos_own_callback_still_runs_and_answers(probe: dict) -> None:
    # Chain, never replace: Load Video's callback sees the value and its result is returned.
    assert probe["single"]["userCallbackSaw"] == "c.mp4"
    assert probe["single"]["returned"] == "kept"


def test_picking_the_same_file_again_asks_for_nothing(probe: dict) -> None:
    assert probe["single"]["afterSamePick"] == []


def test_a_load_video_that_is_no_longer_wired_is_ignored(probe: dict) -> None:
    assert probe["single"]["afterUnwiredPick"] == []


def test_every_frame_saver_on_one_load_video_follows_it(probe: dict) -> None:
    assert probe["pair"]["both"] == ["b.mp4", "b.mp4"]


def test_a_deleted_frame_saver_stops_following(probe: dict) -> None:
    assert probe["pair"]["afterOneRemoved"] == ["c.mp4"]


def test_the_first_file_picked_in_an_empty_load_video_is_noticed(probe: dict) -> None:
    assert probe["emptyThenPicked"] == ["first.mp4"]


def test_no_frame_saver_warnings(probe: dict) -> None:
    assert probe["warnings"] == []


def test_the_counter_shows_the_frame_when_only_a_wire_feeds_it(probe: dict) -> None:
    assert probe["panel"]["unwired"] == "No video selected"
    assert probe["panel"]["wired"] == "Frame 0 / 48"


def test_a_file_dropped_on_any_part_of_the_panel_goes_to_this_node(probe: dict) -> None:
    """Core reads ``app.dragOverNode`` at the drop; the panel's own elements
    cover the canvas that normally sets it."""
    assert probe["panel"]["drops"] == [True, True, True]
