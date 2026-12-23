"""EPS Apply LoRA Set applies the EPS LoRA Picker named in ``mirrors loader``.

Owner report 2026-12-22: a picker chosen by name had no effect on the image.
The probe runs the real ``sets.js`` on fake graphs and records what a queued
run would send; those exact strings then go through the real backend.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from lora_library import nodes_picker, nodes_sets, sets_store
from lora_library.context import LibraryContext

WEB = Path(__file__).resolve().parent.parent / "web" / "lora_library"
NODE = shutil.which("node")

PROBE_JS = """
globalThis.window = { addEventListener() {} }
const el = () => ({ style: {}, append() {}, appendChild() {}, addEventListener() {} })
globalThis.document = { createElement: el, getElementById: () => null, head: el() }
const { app } = await import('./scripts/app.js')
const sets = await import('./extensions/comfyui-epsnodes/lora_library/sets.js')

const A = { file: 'detailer.safetensors', on: true, strength: 0.8 }
const B = { file: 'styles/film_grain.safetensors', on: true, strength: 0.4 }
const pickerNode = (id, loras) => ({
  id, comfyClass: 'EPSLoraPicker', title: 'EPS LoRA Picker',
  widgets: [{ name: 'selection', value: JSON.stringify({ scope: 'styles', loras }) }]
})
function applyNode(id, pinned = '') {
  const node = {
    id, comfyClass: 'LoraLibraryApplySet', properties: {}, setDirtyCanvas() {},
    widgets: [
      { name: 'set', value: 'some-state', options: {} },
      { name: 'pinned_state', value: pinned, options: {} }
    ],
    addWidget(type, name, value, callback, options) {
      const widget = { type, name, value, callback, options }
      this.widgets.push(widget)
      return widget
    },
    addDOMWidget(name, type, element, options) {
      const widget = { name, type, element, options }
      this.widgets.push(widget)
      return widget
    },
    addProperty(name, value) { this.properties[name] = value }
  }
  return node
}
const w = (node, name) => node.widgets.find((x) => x.name === name)
const sub = (id, nodes) => ({ id, comfyClass: 'uuid', subgraph: { _nodes: nodes } })
const choose = (node, label) => {
  w(node, 'mirrors loader').value = label
  w(node, 'mirrors loader').callback(label)
}
const sent = (node) => w(node, 'pinned_state').serializeValue()
const load = (nodes, node) => {
  app.graph = { _nodes: nodes }
  sets.attachApplySetBehavior(node)
}
const out = {}

{ // same level, then an edit in the picker with nothing touched on the node
  const picker = pickerNode(5, [A]), node = applyNode(2)
  load([picker, node], node)
  out.any = sent(node)
  out.options = w(node, 'mirrors loader').options.values()
  choose(node, 'EPS LoRA Picker #5')
  out.sameLevel = sent(node)
  out.label = w(node, 'set').label
  out.disabled = w(node, 'set').disabled
  w(picker, 'selection').value = JSON.stringify({ scope: '', loras: [B] })
  out.afterEdit = sent(node)
  w(picker, 'selection').value = ''
  out.emptyPicker = sent(node)
  out.savedValue = w(node, 'pinned_state').value
  choose(node, '(any)')
  out.backToAny = sent(node)
  out.labelBack = w(node, 'set').label ?? null
  out.disabledBack = !!w(node, 'set').disabled
}
{ // the node nested, the picker at the root
  const picker = pickerNode(5, [A]), node = applyNode(2)
  load([picker, sub(9, [node])], node)
  choose(node, 'EPS LoRA Picker #5')
  out.nodeNested = sent(node)
}
{ // the picker nested, sharing the node's id number
  const picker = pickerNode(2, [A]), node = applyNode(2)
  load([node, sub(9, [picker])], node)
  choose(node, 'EPS LoRA Picker #9:2')
  out.pickerNested = sent(node)
}
{ // a Power Lora Loader stays a Push State tag
  const node = applyNode(2)
  load([{ id: 5, type: 'Power Lora Loader (rgthree)' }, node], node)
  choose(node, 'Power Lora Loader #5')
  out.powerLoader = sent(node)
  out.powerLoaderDisabled = !!w(node, 'set').disabled
}
{ // the picker is gone
  const node = applyNode(2)
  load([node], node)
  choose(node, 'EPS LoRA Picker #5')
  out.missing = sent(node)
}
{ // an API-format import restores the last run's rows into the widget, and
  // flattens nested ids into root ids
  const picker = pickerNode('9:2', [B]), node = applyNode(2, out.sameLevel)
  load([picker, node], node)
  choose(node, 'EPS LoRA Picker #9:2')
  out.importedFollowing = sent(node)
  choose(node, '(any)')
  out.importedAny = sent(node)
}
{ // a pin captured from an image wins
  const pin = JSON.stringify({ format: 1, slug: 's', set: { name: 's', loras: [] } })
  const node = applyNode(2, pin)
  load([pickerNode(5, [A]), node], node)
  choose(node, 'EPS LoRA Picker #5')
  out.pinKept = sent(node) === pin
  out.pinLabel = w(node, 'set').label
}
process.stdout.write(JSON.stringify(out))
process.exit(0)
"""


@pytest.fixture(scope="module")
def sent(tmp_path_factory: pytest.TempPathFactory) -> dict:
    if NODE is None:
        pytest.skip("node (JS runtime) not installed")
    layout = tmp_path_factory.mktemp("web_root")
    modules = layout / "extensions" / "comfyui-epsnodes" / "lora_library"
    modules.mkdir(parents=True)
    for name in ("sets.js", "api.js", "version.js", "panel_helpers.js"):
        shutil.copyfile(WEB / name, modules / name)
    scripts = layout / "scripts"
    scripts.mkdir()
    (scripts / "api.js").write_text(
        "export const api = { fetchApi: async () => { throw new Error('offline') },"
        " apiURL: (p) => p, addEventListener() {} }\n",
        encoding="utf-8",
    )
    (scripts / "app.js").write_text("export const app = {}\n", encoding="utf-8")
    probe = layout / "probe.mjs"
    probe.write_text(PROBE_JS, encoding="utf-8")
    result = subprocess.run(
        [NODE, str(probe)], capture_output=True, encoding="utf-8", timeout=60, cwd=layout
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


@pytest.fixture(autouse=True)
def _contexts(context: LibraryContext):
    context.resolve_lora_path = lambda name: name
    nodes_sets.set_context(context)
    nodes_picker.set_context(context)
    yield
    nodes_sets.set_context(None)
    nodes_picker.set_context(None)


def _run(pinned: str, set_slug: str = "None", **kwargs):
    return nodes_sets.LoraLibraryApplySet().apply(set_slug, pinned_state=pinned, **kwargs)


@pytest.fixture
def saved_state(context: LibraryContext) -> str:
    row = {"file": "styles/cinematic.safetensors", "on": True, "strength": 1.0}
    slug, _ = sets_store.save_set(
        context, {"name": "State", "loras": [row], "trigger_words": "x", "notes": ""}
    )
    return slug


@pytest.mark.parametrize("case", ["sameLevel", "nodeNested", "pickerNested"])
def test_the_named_pickers_loras_run_instead_of_the_chosen_state(
    sent: dict, saved_state: str, case: str
) -> None:
    _m, _c, stack, _words, text = _run(sent[case], saved_state)
    assert stack == [("detailer.safetensors", 0.8, 0.8)]
    assert text == "detailer_0.8"


def test_an_edit_in_the_picker_reaches_the_next_run(sent: dict, saved_state: str) -> None:
    assert _run(sent["afterEdit"], saved_state)[2] == [("styles/film_grain.safetensors", 0.4, 0.4)]
    changed = nodes_sets.LoraLibraryApplySet.IS_CHANGED
    assert changed(saved_state, pinned_state=sent["sameLevel"]) != changed(
        saved_state, pinned_state=sent["afterEdit"]
    )


def test_an_imported_workflow_uses_the_live_picker_not_the_last_runs_rows(sent: dict) -> None:
    assert _run(sent["importedFollowing"])[2] == [("styles/film_grain.safetensors", 0.4, 0.4)]


def test_an_empty_picker_applies_no_loras_rather_than_the_state(
    sent: dict, saved_state: str
) -> None:
    assert _run(sent["emptyPicker"], saved_state)[2] == []


@pytest.mark.parametrize("case", ["any", "backToAny", "powerLoader", "missing", "importedAny"])
def test_without_a_picker_the_chosen_state_runs(sent: dict, saved_state: str, case: str) -> None:
    assert sent[case] == ""
    assert _run(sent[case], saved_state)[2] == [("styles/cinematic.safetensors", 1.0, 1.0)]


def test_the_set_dropdown_says_when_it_is_ignored(sent: dict) -> None:
    assert sent["options"] == ["(any)", "EPS LoRA Picker #5"]
    assert sent["label"] == "set (ignored: using the picker)"
    assert sent["disabled"] is True
    assert sent["labelBack"] is None
    assert sent["disabledBack"] is False
    assert sent["powerLoaderDisabled"] is False


def test_a_pin_from_an_image_wins_and_nothing_is_written_to_the_workflow(sent: dict) -> None:
    assert sent["pinKept"] is True
    assert sent["pinLabel"] == "set (ignored while pinned)"
    assert sent["savedValue"] == ""


def test_the_folder_scope_is_not_sent(sent: dict) -> None:
    assert "scope" not in sent["sameLevel"]


def test_strength_scale_applies_to_the_pickers_loras(sent: dict) -> None:
    assert _run(sent["sameLevel"], strength_scale=0.5)[2] == [("detailer.safetensors", 0.4, 0.4)]


def test_same_output_as_wiring_the_picker(sent: dict) -> None:
    selection = json.dumps(json.loads(sent["sameLevel"])["picker"])
    assert _run(sent["sameLevel"]) == nodes_picker.EPSLoraPicker().build(selection)


def test_trigger_words_come_from_the_pickers_loras_and_an_edit_reruns(
    sent: dict, context: LibraryContext, tmp_path: Path
) -> None:
    context.resolve_lora_path = lambda name: str(tmp_path / name)
    changed = nodes_sets.LoraLibraryApplySet.IS_CHANGED
    before = changed("None", pinned_state=sent["sameLevel"])
    (tmp_path / "detailer.txt").write_text("sharp", encoding="utf-8")
    assert _run(sent["sameLevel"])[3] == "sharp"
    assert changed("None", pinned_state=sent["sameLevel"]) != before
