"""Hidden plumbing widgets get no input socket (``web/lora_library/hidden_sockets.js``).

2026-12-09 owner report: on the classic canvas every widget built from
INPUT_TYPES also gets an input socket, and a hidden widget's socket is parked at
the top of the node, on top of the first real input. A link dragged onto a
Prompt Notebook's ``text`` input landed on the invisible ``file`` socket instead,
and the run failed as ``could not read r34l1sm``. These tests drive the module
under Node against a minimal litegraph-like node (copied into a served layout
with ``scripts/app.js``/``api.js`` stubbed); the live canvas behavior (sockets
gone, links into them dropped on load, remaining links intact) was verified on
a CPU ComfyUI rig with frontend 1.61.13 in both renderers.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB = REPO_ROOT / "web"

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

PROBE = """
const h = await import('./extensions/comfyui-epsnodes/lora_library/hidden_sockets.js')

const NOTEBOOK_DEF = {
  category: 'EPSNodes/Prompts',
  input: {
    required: {
      file: ['STRING', { default: 'loras.md', hidden: true }],
      entry: ['STRING', { hidden: true }]
    },
    optional: {
      pinned: ['STRING', { hidden: true }],
      drafts: ['STRING', { hidden: true }],
      text: ['STRING', { forceInput: true }],
      name: ['STRING', { forceInput: true }],
      separator: ['STRING', { default: ', ' }]
    }
  }
}

// Just enough of LGraphNode: inputs, links by slot, removeInput/disconnectInput.
function makeNode(def, { links = {} } = {}) {
  class Fake {}
  Fake.nodeData = def
  const node = new Fake()
  node.id = 7
  node.title = 'EPS Prompt Notebook'
  node.removed = []
  node.disconnected = []
  node.dirty = 0
  const widgetInput = (name) =>
    ({ name, type: 'STRING', widget: { name }, link: links[name] ?? null })
  node.inputs = [
    widgetInput('file'), widgetInput('entry'), widgetInput('pinned'), widgetInput('drafts'),
    { name: 'text', type: 'STRING', link: links.text ?? null },
    { name: 'name', type: 'STRING', link: null },
    widgetInput('separator')
  ]
  node.removeInput = (i) => { node.removed.push(node.inputs[i].name); node.inputs.splice(i, 1) }
  node.disconnectInput = (i) => {
    node.disconnected.push(node.inputs[i].name)
    node.inputs[i].link = null
  }
  node.setDirtyCanvas = () => { node.dirty++ }
  node.configureCalls = 0
  node.onConfigure = function () { this.configureCalls++ }
  return node
}

const out = {}
out.hiddenV1 = [...h.hiddenInputNames(NOTEBOOK_DEF)].sort()
const v2Def = { inputs: { a: { hidden: true }, b: { hidden: false }, c: {} } }
out.hiddenV2 = [...h.hiddenInputNames(v2Def)]
out.hiddenNone = [...h.hiddenInputNames(null)]

const plain = makeNode(NOTEBOOK_DEF)
out.plainRemoved = h.dropHiddenWidgetSockets(plain)
out.plainLeft = plain.inputs.map((s) => s.name)
out.plainDirty = plain.dirty
out.plainAgain = h.dropHiddenWidgetSockets(plain)

const wired = makeNode(NOTEBOOK_DEF, { links: { file: 11, text: 12 } })
const warnings = []
const realWarn = console.warn
console.warn = (...a) => warnings.push(a.join(' '))
h.dropHiddenWidgetSockets(wired)
console.warn = realWarn
out.wiredDisconnected = wired.disconnected
out.wiredTextLink = wired.inputs.find((s) => s.name === 'text').link
out.wiredWarned = warnings.some((w) => w.includes('"file"'))

const foreign = makeNode({ ...NOTEBOOK_DEF, category: 'image' })
out.foreignRemoved = h.dropHiddenWidgetSockets(foreign)
out.foreignIsPack = h.isPackNode(foreign)
out.lookalike = h.isPackNode(makeNode({ ...NOTEBOOK_DEF, category: 'EPSNodesExtra/x' }))
out.rootCategory = h.isPackNode(makeNode({ ...NOTEBOOK_DEF, category: 'EPSNodes' }))

// attach: nothing changes until the current task ends (a load or paste is
// still configuring the node and matching saved links by slot), then drops;
// and again after a later configure restores the sockets.
const tick = () => new Promise((r) => setTimeout(r, 0))
const guarded = makeNode(NOTEBOOK_DEF)
h.attachHiddenSocketGuard(guarded)
out.attachImmediate = guarded.inputs.length
await tick()
out.attachLeft = guarded.inputs.map((s) => s.name)
guarded.inputs.unshift({ name: 'file', type: 'STRING', widget: { name: 'file' }, link: null })
guarded.onConfigure({})
out.configureImmediate = guarded.inputs[0].name
await tick()
out.afterConfigureLeft = guarded.inputs.map((s) => s.name)
out.originalConfigureRan = guarded.configureCalls
h.attachHiddenSocketGuard(guarded)
guarded.onConfigure({})
out.installedOnce = guarded.configureCalls

// scheduleDrop coalesces: two calls in one task run the drop once.
const twice = makeNode(NOTEBOOK_DEF)
let runs = 0
const realRemove = twice.removeInput
twice.removeInput = (i) => { runs++; realRemove(i) }
h.scheduleDrop(twice)
h.scheduleDrop(twice)
await tick()
out.coalescedRemovals = runs

await tick()

process.stdout.write('RESULT:' + JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def probe(tmp_path_factory: pytest.TempPathFactory) -> dict:
    layout = tmp_path_factory.mktemp("hidden_sockets_layout")
    helpers_dir = layout / "extensions" / "comfyui-epsnodes" / "lora_library"
    helpers_dir.mkdir(parents=True)
    for name in ("hidden_sockets.js", "panel_helpers.js", "api.js", "version.js"):
        shutil.copyfile(WEB / "lora_library" / name, helpers_dir / name)
    scripts = layout / "scripts"
    scripts.mkdir()
    (scripts / "app.js").write_text("export const app = {}\n", encoding="utf-8")
    (scripts / "api.js").write_text("export const api = {}\n", encoding="utf-8")
    (layout / "package.json").write_text('{"type":"module"}', encoding="utf-8")
    (layout / "probe.mjs").write_text(PROBE, encoding="utf-8")
    result = subprocess.run(
        [NODE, str(layout / "probe.mjs")],
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        cwd=layout,
    )
    assert result.returncode == 0, f"probe failed:\n{result.stderr}"
    return json.loads(result.stdout.split("RESULT:", 1)[1])


def test_hidden_names_come_from_the_python_spec(probe: dict) -> None:
    assert probe["hiddenV1"] == ["drafts", "entry", "file", "pinned"]
    assert probe["hiddenV2"] == ["a"]
    assert probe["hiddenNone"] == []


def test_hidden_sockets_are_removed_and_real_inputs_kept(probe: dict) -> None:
    assert probe["plainRemoved"] == 4
    assert probe["plainLeft"] == ["text", "name", "separator"]
    assert probe["plainDirty"] == 1


def test_second_pass_is_a_no_op(probe: dict) -> None:
    assert probe["plainAgain"] == 0


def test_link_into_a_hidden_socket_is_dropped_with_a_warning(probe: dict) -> None:
    assert probe["wiredDisconnected"] == ["file"]
    assert probe["wiredWarned"] is True


def test_link_into_a_real_input_is_left_alone(probe: dict) -> None:
    assert probe["wiredTextLink"] == 12


def test_other_packs_nodes_are_untouched(probe: dict) -> None:
    assert probe["foreignRemoved"] == 0
    assert probe["foreignIsPack"] is False
    assert probe["lookalike"] is False
    assert probe["rootCategory"] is True


def test_guard_waits_for_the_current_task_before_removing(probe: dict) -> None:
    # A load or paste configures the node in the same task as nodeCreated, and
    # the frontend matches saved links to slots by number until it finishes;
    # removing earlier mis-targeted saved links on the rig.
    assert probe["attachImmediate"] == 7
    assert probe["configureImmediate"] == "file"


def test_guard_reruns_after_configure_and_chains_the_original(probe: dict) -> None:
    assert probe["attachLeft"] == ["text", "name", "separator"]
    assert probe["afterConfigureLeft"] == ["text", "name", "separator"]
    assert probe["originalConfigureRan"] == 1


def test_guard_installs_once_per_node(probe: dict) -> None:
    assert probe["installedOnce"] == 2


def test_scheduled_drops_coalesce_within_a_task(probe: dict) -> None:
    assert probe["coalescedRemovals"] == 4


def test_extension_entry_wires_the_guard_for_every_node() -> None:
    source = (WEB / "lora_library.js").read_text(encoding="utf-8")
    assert "hiddenSockets.attachHiddenSocketGuard(node)" in source
    assert "hiddenSockets.scheduleDrop(node)" in source
