"""EPS Distributor's visible socket count, driven through the real ``attach()``
under Node: it follows the wiring up AND back down, the ``Outputs`` property
only ever changes when the user edits it, and the "can't go below" message is
said only for such an edit (it used to fire on ordinary wiring of out_4)."""

from __future__ import annotations

import json
import shutil
import subprocess

import pytest

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

APP_JS = """
export const toasts = []
export const app = { extensionManager: { toast: { add: (t) => toasts.push(t.detail) } } }
"""

PROBE_JS = r"""
import * as d from './extensions/comfyui-epsnodes/eps_image/distributor.js'
import { toasts } from './scripts/app.js'

const tick = () => new Promise((r) => setTimeout(r, 5))
function makeNode() {
  const graph = { links: new Map(), getNodeById: () => null, setDirtyCanvas() {} }
  return {
    id: 1, comfyClass: 'EPSDistributor', graph, size: [300, 200], properties: {},
    inputs: [{ name: 'image', type: '*', link: null }],
    outputs: Array.from({ length: 16 }, (_, i) => ({ name: `out_${i + 1}`, type: '*', links: null })),
    widgets: [{ name: 'toggles', value: '{}', options: {} }],
    addProperty(k, v) { this.properties[k] ??= v },
    addOutput(name, type) { this.outputs.push({ name, type, links: null }) },
    removeOutput(i) { this.outputs.splice(i, 1) },
    addCustomWidget(w) { this.widgets.push(w); return w },
    computeSize() { return [200, 30 * this.outputs.length] },
    setSize(s) { this.size = s }, setDirtyCanvas() {},
    // litegraph restores the slots first, then replays every saved property
    // through onPropertyChanged, then calls onConfigure
    configure(info) {
      this.outputs = info.outputs
      this.widgets[0].value = '{}' // the save's own widgets_values
      for (const k in info.properties) {
        this.properties[k] = info.properties[k]
        this.onPropertyChanged?.(k, info.properties[k])
      }
      this.onConfigure?.(info)
    }
  }
}
let nextLink = 1
async function wire(node, n, on = true) {
  node.outputs[n - 1].links = on ? [nextLink++] : null
  node.onConnectionsChange?.(2, n - 1, on, null, node.outputs[n - 1])
  await tick()
}
const setOutputs = (node, v) => { node.properties.Outputs = v; node.onPropertyChanged('Outputs', v) }
const snap = (node) => ({ count: node.outputs.length, stored: node.properties.Outputs, toasts: toasts.splice(0) })
const wiredOutputs = (count, ...wired) =>
  Array.from({ length: count }, (_, i) => ({ name: `out_${i + 1}`, type: '*', links: wired.includes(i + 1) ? [nextLink++] : null }))

const out = {}
{
  const node = makeNode(); d.attach(node)
  out.fresh = snap(node)
  for (const n of [1, 2, 3, 4, 5]) await wire(node, n)
  out.wiredFive = snap(node)
  for (const n of [5, 4, 3, 2, 1]) await wire(node, n, false)
  out.unwired = snap(node)
}
{
  const node = makeNode(); d.attach(node)
  await wire(node, 3)
  setOutputs(node, 1)
  out.editedBelowWire = snap(node)
}
for (const [key, stored] of [['reloaded', 3], ['oldSave', 6]]) {
  const node = makeNode(); d.attach(node); toasts.splice(0)
  node.configure({ properties: { Outputs: stored }, outputs: wiredOutputs(6, 1, 2, 3, 4, 5) })
  await tick()
  out[key] = snap(node)
  for (const n of [5, 4, 3, 2, 1]) await wire(node, n, false)
  out[key + 'Unwired'] = snap(node)
}
{
  const node = makeNode(); d.attach(node)
  setOutputs(node, 8)
  await wire(node, 2); await wire(node, 2, false)
  out.typedEight = snap(node)
}
{
  // what the user set on an output outlives its wire
  const node = makeNode(); d.attach(node)
  for (const n of [3, 4, 5]) await wire(node, n)
  node.outputs[4].label = 'Upscale'
  const w = node.widgets.find((w) => w.name === 'toggles')
  w.value = JSON.stringify({ ...JSON.parse(w.value), out_5: false })
  await wire(node, 5, false); await wire(node, 4, false)
  out.kept = { count: node.outputs.length, label: node.outputs[4]?.label, on: JSON.parse(w.value).out_5 }
  await wire(node, 3, false)
  setOutputs(node, 4); setOutputs(node, 3)
  out.loweredByHand = node.outputs.length
}
console.log(JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def result(tmp_path_factory: pytest.TempPathFactory, install_switcher_js) -> dict:
    layout = tmp_path_factory.mktemp("dist_count")
    install_switcher_js(layout, APP_JS)
    (layout / "probe.mjs").write_text(PROBE_JS, encoding="utf-8")
    run = subprocess.run(
        [NODE, str(layout / "probe.mjs")],
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        cwd=layout,
    )
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout.strip().splitlines()[-1])


def test_wiring_grows_the_node_without_a_message_or_a_stored_count(result: dict) -> None:
    assert result["fresh"] == {"count": 3, "stored": 3, "toasts": []}
    assert result["wiredFive"] == {"count": 6, "stored": 3, "toasts": []}


def test_unplugging_everything_returns_to_the_users_count(result: dict) -> None:
    assert result["unwired"] == {"count": 3, "stored": 3, "toasts": []}


def test_lowering_outputs_below_a_wire_is_refused_out_loud(result: dict) -> None:
    refused = result["editedBelowWire"]
    assert refused["stored"] == 3
    assert refused["count"] >= 3
    assert len(refused["toasts"]) == 1 and "out_3 is wired" in refused["toasts"][0]


@pytest.mark.parametrize("save", ["reloaded", "oldSave"])
def test_opening_a_wired_workflow_is_silent_and_still_shrinks(result: dict, save: str) -> None:
    assert result[save] == {"count": 6, "stored": 3, "toasts": []}
    assert result[save + "Unwired"] == {"count": 3, "stored": 3, "toasts": []}


def test_a_renamed_switched_off_output_stays_when_unplugged(result: dict) -> None:
    assert result["kept"] == {"count": 5, "label": "Upscale", "on": False}
    assert result["loweredByHand"] == 3  # the user's own edit still removes it


def test_a_typed_count_is_a_minimum(result: dict) -> None:
    assert result["typedEight"] == {"count": 8, "stored": 8, "toasts": []}
