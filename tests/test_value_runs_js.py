# ruff: noqa: E501, RUF001 -- the JS probes read better unwrapped
"""Comma lists in the EPS Value Controller: ``web/eps_image/value_runs.js``
(FORMAT.md section 6.17, "Several values in one row").

The module is import-free, so the real file runs under Node with plain
objects. The panel half (typing, the hint line) is pinned at the bottom
through ``number_controller.js``'s exports.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
VALUE_RUNS_JS = REPO_ROOT / "web" / "eps_image" / "value_runs.js"
NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

PRELUDE = """
import { splitNumbers, splitChoices, valuesOfRow, expandPrompt, queueEachCombination } from './value_runs.mjs'
const row = (name, value, type, extra = {}) => ({ name, value, type, ...extra })
/** A prompt + matching workflow around one controller, id 1. */
function make(rows, consumers) {
  const values = JSON.stringify(rows)
  const output = { 1: { class_type: 'EPSNumberController', inputs: { values }, _meta: { title: 'V' } } }
  for (const [id, node] of Object.entries(consumers)) output[id] = node
  const workflow = {
    nodes: [
      { id: 1, type: 'EPSNumberController', widgets_values: [values], widgets_values_named: { values }, outputs: [] },
      { id: 2, type: 'Other', widgets_values: ['x'] }
    ]
  }
  return { output, workflow }
}
const dropdown = (options) => (cls, input) => (input === 'sampler' ? { dropdown: true, options } : null)
const valuesSeen = (run, id, input) => {
  const [from, slot] = run.output[id].inputs[input]
  return JSON.parse(run.output[from].inputs.values)[`num_${slot + 1}`]?.value
}
const UPSCALE = {
  num_1: row('Upscale Factor', '2.0, 4.0', 'FLOAT'),
  num_2: row('Creativity', '4.0, 6.0, 8.0', 'FLOAT'),
  num_3: row('steps', 30, 'INT'),
  num_4: row('file', 'up_{upscale factor}_c{Creativity}', 'STRING'),
  num_5: row('prompt', 'moody, {a|b}, 35mm', 'STRING')
}
const UPSCALE_USES = {
  10: { class_type: 'KSampler', inputs: { steps: ['1', 2], text: ['1', 4] } },
  11: { class_type: 'Upscale', inputs: { image: ['10', 0], factor: ['1', 0], creativity: ['1', 1] } },
  12: { class_type: 'SaveImage', inputs: { images: ['11', 0], filename_prefix: ['1', 3] } }
}
const out = {}
"""


def _run(tmp_path: Path, body: str):
    shutil.copyfile(VALUE_RUNS_JS, tmp_path / "value_runs.mjs")
    probe = tmp_path / "probe.mjs"
    probe.write_text(
        PRELUDE + body + "\nprocess.stdout.write(JSON.stringify(out))\n", encoding="utf-8"
    )
    done = subprocess.run([NODE, str(probe)], capture_output=True, encoding="utf-8", timeout=30)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_reading_a_box_as_a_list(tmp_path: Path) -> None:
    out = _run(
        tmp_path,
        """
out.numbers = ['2.0, 4.0', '2,4,', '-1, 1e2', '30', '', ',', '2, x', '2, Infinity', 7]
  .map(splitNumbers)
const opts = ['euler', 'heun', '1:1 (Square, small)', 'big']
out.choices = ['euler, heun', 'euler', '1:1 (Square, small)', 'big, 1:1 (Square, small),euler', 'a, b,']
  .map((t) => splitChoices(t, opts))
out.unknownOptions = splitChoices('a, b', undefined)
out.rows = [
  valuesOfRow(row('', '2.4, 2.2, 3.5, -2.5', 'INT'), null), // rounded, then repeats dropped
  valuesOfRow(row('', '2, 4', 'FLOAT', { enabled: false }), null),
  valuesOfRow(row('', 'moody, 35mm', 'STRING'), null), // plain text is never split
  valuesOfRow(row('', '2, 4', 'STRING'), null),
  valuesOfRow(row('', '2, 4', '*'), null),
  valuesOfRow(row('', '0, 1', 'BOOLEAN'), null), // an on/off row takes one value
  valuesOfRow(null, null)
]
""",
    )
    assert out["numbers"] == [[2, 4], [2, 4], [-1, 100], None, None, None, None, None, None]
    assert out["choices"] == [
        ["euler", "heun"],
        None,
        None,
        ["big", "1:1 (Square, small)", "euler"],
        ["a", "b"],
    ]
    assert out["unknownOptions"] == ["a", "b"]
    assert out["rows"] == [[2, 4, -3], None, None, None, [2, 4], None, None]


def test_six_runs_first_row_changing_fastest(tmp_path: Path) -> None:
    """The owner's own example, in the owner's own order."""
    out = _run(
        tmp_path,
        """
const data = make(UPSCALE, UPSCALE_USES)
const before = JSON.stringify(data)
const runs = expandPrompt(data)
out.untouched = JSON.stringify(data) === before
out.pairs = runs.map((r) => [valuesSeen(r, 11, 'factor'), valuesSeen(r, 11, 'creativity')])
out.saved = runs.map((r) => {
  const node = r.workflow.nodes[0]
  if (node.widgets_values_named.values !== node.widgets_values[0]) throw new Error('named copy differs')
  const v = JSON.parse(node.widgets_values[0])
  return [v.num_1.value, v.num_2.value, v.num_3.value, v.num_4.value]
})
out.otherNode = runs[3].workflow.nodes[1]
""",
    )
    expected = [[2, 4], [4, 4], [2, 6], [4, 6], [2, 8], [4, 8]]
    assert out["pairs"] == expected
    assert out["untouched"] is True
    # Each run's saved workflow reopens with that run's single values.
    assert [saved[:2] for saved in out["saved"]] == expected
    assert out["saved"][0][2:] == [30, "up_{upscale factor}_c{Creativity}"]
    assert out["otherNode"] == {"id": 2, "type": "Other", "widgets_values": ["x"]}


def test_steady_rows_keep_one_identical_source_across_runs(tmp_path: Path) -> None:
    """Core caches on every widget of every ancestor: what the sampler depends
    on must be byte-identical in all six jobs, or it samples six times."""
    out = _run(
        tmp_path,
        """
const runs = expandPrompt(make(UPSCALE, UPSCALE_USES))
out.sampler = runs.map((r) => r.output[10].inputs)
out.steady = [...new Set(runs.map((r) => JSON.stringify(r.output[1])))]
out.file = runs.map((r) => {
  const [from] = r.output[12].inputs.filename_prefix
  const v = JSON.parse(r.output[from].inputs.values)
  return [from, v.num_1.value, v.num_2.value]
})
out.creativityOnly = Object.keys(JSON.parse(runs[0].output['1_num_2'].inputs.values))
""",
    )
    assert out["sampler"] == [{"steps": ["1", 2], "text": ["1", 4]}] * 6
    assert len(out["steady"]) == 1
    steady = json.loads(json.loads(out["steady"][0])["inputs"]["values"])
    assert set(steady) == {"num_3", "num_5"}  # `{a|b}` names no row: steady
    assert out["file"][1] == ["1_num_4", 4, 4]
    assert out["creativityOnly"] == ["num_2"]


def test_only_rows_something_running_reads_multiply(tmp_path: Path) -> None:
    out = _run(
        tmp_path,
        """
const lists = (extra) => ({ num_1: row('a', '1, 2', 'FLOAT'), num_2: row('b', '1, 2, 3', 'FLOAT', extra) })
const reads = (id, slot) => ({ [id]: { class_type: 'X', inputs: { v: ['1', slot] } } })
const count = (data, opts) => expandPrompt(data, opts)?.length ?? null
out.unwired = count(make(lists(), reads(5, 0)))
out.nothingWired = count(make(lists(), {}))
out.both = count(make(lists(), { ...reads(5, 0), ...reads(6, 1) }))
out.partial = count(make(lists(), { ...reads(5, 0), ...reads(6, 1) }), { targets: ['6'] })
out.partialElsewhere = count(make(lists(), { ...reads(5, 0), 7: { class_type: 'X', inputs: {} } }), { targets: ['7'] })
""",
    )
    assert out == {
        "unwired": 2,
        "nothingWired": None,
        "both": 6,
        "partial": 3,
        "partialElsewhere": None,
    }


def test_dropdown_rows_split_and_text_rows_do_not(tmp_path: Path) -> None:
    out = _run(
        tmp_path,
        """
const data = make({ num_1: row('s', 'euler, heun', 'STRING') }, { 5: { class_type: 'K', inputs: { sampler: ['1', 0] } } })
out.known = expandPrompt(data, { describeInput: dropdown(['euler', 'heun']) }).map((r) => valuesSeen(r, 5, 'sampler'))
out.text = expandPrompt(data, { describeInput: () => ({ dropdown: false }) })
out.nothingKnown = expandPrompt(data, { describeInput: () => null })
data.workflow.nodes[0].outputs = [{ type: 'COMBO' }]
out.fromSavedSocket = expandPrompt(data, { describeInput: () => null }).length
""",
    )
    assert out == {
        "known": ["euler", "heun"],
        "text": None,
        "nothingKnown": None,
        "fromSavedSocket": 2,
    }


def test_two_controllers_cross_and_subgraph_instances_do_not(tmp_path: Path) -> None:
    out = _run(
        tmp_path,
        """
const values = JSON.stringify({ num_1: row('a', '1, 2', 'FLOAT') })
const ctrl = () => ({ class_type: 'EPSNumberController', inputs: { values } })
const reads = (from) => ({ class_type: 'X', inputs: { v: [from, 0] } })
const two = {
  output: { 1: ctrl(), 2: ctrl(), 5: reads('1'), 6: reads('2') },
  workflow: { nodes: [{ id: 1, widgets_values: [values] }, { id: 2, widgets_values: [values] }] }
}
out.two = expandPrompt(two).map((r) => [valuesSeen(r, 5, 'v'), valuesSeen(r, 6, 'v')])
// One subgraph used twice: one saved node behind '3:9' and '4:9'.
const twice = {
  output: { '3:9': ctrl(), '4:9': ctrl(), 5: reads('3:9'), 6: reads('4:9') },
  workflow: {
    nodes: [{ id: 3, type: 'sg' }, { id: 4, type: 'sg' }],
    definitions: { subgraphs: [{ id: 'sg', nodes: [{ id: 9, widgets_values: { values } }] }] }
  }
}
const runs = expandPrompt(twice)
out.twice = runs.map((r) => [valuesSeen(r, 5, 'v'), valuesSeen(r, 6, 'v')])
out.savedInside = JSON.parse(runs[1].workflow.definitions.subgraphs[0].nodes[0].widgets_values.values).num_1.value
""",
    )
    assert out["two"] == [[1, 1], [2, 1], [1, 2], [2, 2]]
    assert out["twice"] == [[1, 1], [2, 2]]
    assert out["savedInside"] == 2


def test_the_queue_wrapper(tmp_path: Path) -> None:
    out = _run(
        tmp_path,
        """
const calls = []
const api = {
  async queuePrompt(number, data, options, extra) {
    if (calls.length === this.failAt) throw new Error('refused')
    const factor = data.output[11] && valuesSeen(data, 11, 'factor')
    calls.push({ number, factor, promptId: options?.promptId, keep: options?.keep, extra, same: data === this.sent })
    return { prompt_id: `p${calls.length}` }
  }
}
const events = []
api.queuePrompt = queueEachCombination(api.queuePrompt, {
  onQueued: (n) => events.push(['queued', n]), onStopped: (k, n) => events.push(['stopped', k, n])
})
const send = async (rows, number, options) => {
  calls.length = 0; events.length = 0
  api.sent = make(rows, UPSCALE_USES)
  let response
  try { response = await api.queuePrompt(number, api.sent, options, 'extra') } catch (e) { response = e.message }
  return { calls: [...calls], events: [...events], response }
}
const two = { num_1: row('u', '2, 4', 'FLOAT') }
out.back = await send(two, 0, { promptId: 'mine', keep: 1 })
out.front = await send(two, -1)
out.plain = await send({ num_1: row('u', 2, 'FLOAT') }, 0, { promptId: 'mine' })
out.text = await send({ num_1: row('u', 2, 'FLOAT'), num_5: row('p', 'moody, 35mm', 'STRING') }, 0)
api.failAt = 1
out.stopped = await send(two, 0)
api.failAt = 0
out.refusedAtOnce = await send(two, 0)
""",
    )
    back = out["back"]
    assert [(c["factor"], c.get("promptId"), c["keep"]) for c in back["calls"]] == [
        (2, "mine", 1),
        (4, None, 1),  # an id can name only one job
    ]
    assert {c["extra"] for c in back["calls"]} == {"extra"}
    assert back["response"] == {"prompt_id": "p1"}
    assert back["events"] == [["queued", 2]]
    # Each job sent to the front lands ahead of the last, so they go out reversed.
    assert [c["factor"] for c in out["front"]["calls"]] == [4, 2]
    assert out["front"]["response"] == {"prompt_id": "p2"}
    for name in ("plain", "text"):
        assert len(out[name]["calls"]) == 1
        assert out[name]["calls"][0]["same"] is True, "an ordinary prompt goes out untouched"
        assert out[name]["events"] == []
    assert out["stopped"]["response"] == "refused"
    assert out["stopped"]["events"] == [["stopped", 1, 2]]
    assert out["refusedAtOnce"]["events"] == []


def test_the_hint_line_and_the_int_display(install_switcher_js, tmp_path: Path) -> None:
    install_switcher_js(tmp_path)
    probe = tmp_path / "probe.mjs"
    probe.write_text(
        """
import * as nc from './extensions/comfyui-epsnodes/eps_image/number_controller.js'
import { api } from './scripts/api.js'
api.queuePrompt = async () => ({ prompt_id: 'x' })
const original = api.queuePrompt
nc.init()
const wrapped = api.queuePrompt
nc.init()
process.stdout.write(JSON.stringify({
  text: [[1, 1], [1, 2], [2, 1, 3]].map(nc.runsText),
  int: nc.displayValueFor('2.5, 4', 'INT'),
  float: nc.displayValueFor('2.0, 4.0', 'FLOAT'),
  wrappedOnce: wrapped !== original && wrapped === api.queuePrompt
}))
""",
        encoding="utf-8",
    )
    done = subprocess.run([NODE, str(probe)], capture_output=True, encoding="utf-8", timeout=30)
    assert done.returncode == 0, done.stderr
    out = json.loads(done.stdout)
    assert out["text"][0].startswith("One row per value")
    assert out["text"][1].startswith("Runs: 2,")
    assert out["text"][2].startswith("Runs: 6 (2 × 3),")
    assert out["int"] == "3, 4"  # the box shows what is sent
    assert out["float"] == "2.0, 4.0"
    assert out["wrappedOnce"] is True
