"""The gesture and popup helpers in ``group_helpers.js``, run under Node."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
GROUP_HELPERS_JS = REPO_ROOT / "web" / "lora_library" / "group_helpers.js"

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

PROBE_JS = r"""
import { createDoubleTap, blurredToWorkflowTab, flushPendingNameEdit } from '__HELPERS__'
const out = {}

let now = 1000
Date.now = () => now
const taps = (...steps) => {
  const isPair = createDoubleTap()
  return steps.map(([key, gap]) => { now += gap; return isPair(key) })
}
out.quickPair = taps(['A', 0], ['A', 200])
out.slowPair = taps(['A', 0], ['A', 900])
out.twoRows = taps(['A', 0], ['B', 100])
out.threeTaps = taps(['A', 0], ['A', 150], ['A', 150])
out.fourTaps = taps(['A', 0], ['A', 150], ['A', 150], ['A', 150])

// the tab's focusable button CONTAINS the .workflow-tab element
const matching = (up, down) => ({
  closest: (s) => (up === s ? {} : null), querySelector: (s) => (down === s ? {} : null)
})
out.blur = {
  tabButton: blurredToWorkflowTab({ relatedTarget: matching(null, '.workflow-tab') }),
  insideTab: blurredToWorkflowTab({ relatedTarget: matching('.workflow-tab', null) }),
  canvas: blurredToWorkflowTab({ relatedTarget: matching(null, null) }),
  nowhere: blurredToWorkflowTab({ relatedTarget: null })
}

// litegraph nulls `prompt_box` while a second popup is open; the dialog is
// still in the DOM next to the canvas
const flush = (promptBox, inDom) => {
  const widget = { value: 'old', callback(v) { this.seen = v } }
  let closed = false
  const dialog = { isConnected: true, querySelector: () => ({ value: '# Portraits' }), close() { closed = true } }
  flushPendingNameEdit({
    node: { setDirtyCanvas() {} }, widget, title: 'T', warn() {},
    canvas: {
      prompt_box: promptBox ? dialog : null,
      canvas: { parentNode: { querySelectorAll: () => (inDom ? [dialog] : []) } }
    }
  })
  return [widget.value, widget.seen ?? null, closed]
}
out.flushFirst = flush(true, true)
out.flushSecond = flush(false, true)
out.flushNothingOpen = flush(false, false)
console.log(JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def result(tmp_path_factory: pytest.TempPathFactory) -> dict:
    probe = tmp_path_factory.mktemp("group_helpers") / "probe.mjs"
    probe.write_text(PROBE_JS.replace("__HELPERS__", GROUP_HELPERS_JS.as_uri()), encoding="utf-8")
    run = subprocess.run(
        [NODE, str(probe)], capture_output=True, encoding="utf-8", timeout=60
    )
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_only_two_quick_taps_on_one_row_are_a_double_click(result: dict) -> None:
    assert result["quickPair"] == [False, True]
    assert result["slowPair"] == [False, False]
    assert result["twoRows"] == [False, False]


def test_a_pair_is_used_up_so_a_third_tap_starts_over(result: dict) -> None:
    assert result["threeTaps"] == [False, True, False]
    assert result["fourTaps"] == [False, True, False, True]


def test_only_a_click_on_a_workflow_tab_keeps_a_rename_pending(result: dict) -> None:
    assert result["blur"] == {
        "tabButton": True, "insideTab": True, "canvas": False, "nowhere": False,
    }


def test_the_typed_name_is_taken_from_a_second_popup_too(result: dict) -> None:
    committed = ["# Portraits", "# Portraits", True]
    assert result["flushFirst"] == committed
    assert result["flushSecond"] == committed
    assert result["flushNothingOpen"] == ["old", None, False]
