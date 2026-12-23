"""Frontend tests for the EPS Run Multiplier run-count readout (FORMAT.md
§6.10 "Run-count visibility", v0.58.0 -- the pre-queue ESTIMATE layer; the
backend `eps-run-multiplier-count` truth event is covered by
tests/test_cross_sweep.py).

``web/eps_image/cross_sweep.js`` factors the whole estimator into PURE
exported functions -- ``estimateRuns`` (the multiplier math over a plain
graph snapshot), ``formatReadout`` (the one-line text + class),
``snapshotFromGraph`` (the thin live-graph adapter), and the per-source
counters (``switcherEnabledCount``/``checkpointSelectionCount``/
``notebookEntryCount``/``pickerEnabledRowCount``/``iteratorValueCount``) --
precisely so this file can drive them under Node with no litegraph node
stub, following ``tests/test_picker_js.py``'s "served-layout" convention:
the module imports ``../../../scripts/api.js`` and
``../../../scripts/app.js``, resolved against the served layout, so the
fixture mirrors that directory depth in a tmp dir and byte-copies the real
module in. Get the relative import depth wrong and Node cannot resolve the
module at all -- the ``cross_sweep_api`` fixture is therefore also a
regression test for the import paths.

The rest -- attach()'s class gate, the display-only DOM widget's two
serialize flags, the throttled redraw-driven recompute, the toast listener
-- is structural/closure-bound (it only runs against a real litegraph node
and a real DOM) and is pinned via SOURCE-TEXT assertions, matching
test_picker_js.py's module-scope ``source`` fixture convention.

Skips cleanly when Node isn't installed; the LIVE mechanics (the readout
repainting on a real canvas, the toast firing off a real queue) are for the
rig, not here.
"""

# ruff: noqa: RUF001 — the readout/toast pins quote FORMAT.md §6.10's exact
# glyphs (the readout separator is the real MULTIPLICATION SIGN, the floor
# marker the real greater-or-equal sign): byte-exact contract pins, not
# accidental ASCII look-alikes -- test_frame_saver_paste_js.py's identical
# file-scoped convention.

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
CROSS_SWEEP_JS = REPO_ROOT / "web" / "eps_image" / "cross_sweep.js"
ENTRY_JS = REPO_ROOT / "web" / "eps_image.js"

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

# --------------------------------------------------------------- case tables


def _link(origin: str, slot: int = 0) -> dict:
    """One snapshot input link -- the estimator's `{originId, originSlot}`."""
    return {"originId": origin, "originSlot": slot}


def _text_source() -> dict:
    """A core single-output STRING source (allow-list: counts 1)."""
    return {"classType": "PrimitiveStringMultiline", "widgets": {"value": "hello"}, "inputs": {}}


def _notebook(entry: str) -> dict:
    """§6.1 Notebook: fan-out = non-empty `entry` lines."""
    return {
        "classType": "LoraLibraryNotebook",
        "widgets": {"file": "loras.md", "entry": entry},
        "inputs": {},
    }


def _pinned(*names: str) -> str:
    """A provenance-M3 `pinned` widget value naming *names* (FORMAT.md §6.1:
    `{format, entries: [{name, text}], source: {file, token, captured}}`)."""
    return json.dumps(
        {
            "format": 1,
            "entries": [{"name": n, "text": f"{n} body"} for n in names],
            "source": {"file": "loras.md", "token": "m1_t1", "captured": "2026-08-21T10:00:00"},
        }
    )


def _builder(inputs: dict) -> dict:
    """§6.15 Prompt Builder: passes the incoming text axis through (one
    combined output per incoming text); unwired text input -> exactly 1."""
    return {
        "classType": "EPSPromptBuilder",
        "widgets": {"file": "loras.md", "blocks": '["Neon City"]', "separator": ", "},
        "inputs": inputs,
    }


def _checkpoint_switcher(names: list[str]) -> dict:
    """§6.12: every output is `selection`-array length."""
    return {
        "classType": "EPSCheckpointSwitcher",
        "widgets": {"selection": json.dumps(names)},
        "inputs": {},
    }


def _owner_shape(sweep_mode: str) -> dict:
    """The owner's exact v0.57.0 shape: a 4-model Model Switcher + a 2-VAE
    VAE Switcher into one multiplier (FORMAT.md §6.10's sweep_mode story)."""
    nodes: dict = {
        "3": _text_source(),
        "1": {
            "classType": "EPSModelSwitcher",
            "widgets": {"toggles": "{}"},
            "inputs": {f"model_{i}": _link(str(10 + i)) for i in range(1, 5)},
        },
        "2": {
            "classType": "EPSVaeSwitcher",
            "widgets": {"toggles": "{}"},
            "inputs": {"vae_1": _link("15"), "vae_2": _link("16")},
        },
        "5": {
            "classType": "EPSCrossSweep",
            "widgets": {"base_folder": "", "pair_mode": "paired", "sweep_mode": sweep_mode},
            "inputs": {"model": _link("1"), "vae": _link("2"), "text": _link("3")},
        },
    }
    for i in range(1, 5):
        nodes[str(10 + i)] = {"classType": "UNETLoader", "widgets": {}, "inputs": {}}
    for nid in ("15", "16"):
        nodes[nid] = {"classType": "VAELoader", "widgets": {}, "inputs": {}}
    return {"nodes": nodes}


def _owner_shape_with_blocked_label() -> dict:
    """Round-2 repro 7 (ORDERING): the owner shape's aligned CONFLICT
    (model=4 vs vae=2) PLUS a label wired from an EMPTY-selection
    Checkpoint Switcher -- a KNOWN-blocked source. One blocker element in
    any consumed input list blocks the whole node, so run() never executes,
    its conflict ValueError is never raised, and the queue SUCCEEDS with 0
    runs: the readout must say nothing-to-run naming label, never the
    "queue will fail" conflict paint."""
    shape = _owner_shape("aligned")
    shape["nodes"]["20"] = _checkpoint_switcher([])
    shape["nodes"]["5"]["inputs"]["label"] = _link("20", 3)
    return shape


def _owner_shape_solo(token: str, sweep_mode: str = "multiply") -> dict:
    """v0.67.0 provenance M1: the owner shape with a `solo_run` token --
    text-only pairs, so valid multiply tokens are `m{1..4}_v{1..2}_t1`."""
    shape = _owner_shape(sweep_mode)
    shape["nodes"]["5"]["widgets"]["solo_run"] = token
    return shape


def _chained_solo_shape() -> dict:
    """A solo'd multiplier feeding a second multiplier's model input: run()
    truly emits ONE model, so the downstream count must be 1, not the full
    set of 8 -- the reason estimateInner folds solo into `total` instead of
    only dressing the readout."""
    shape = _owner_shape_solo("m3_v2_t1")
    shape["nodes"]["6"] = {
        "classType": "EPSCrossSweep",
        "widgets": {"base_folder": "", "pair_mode": "paired", "sweep_mode": "aligned"},
        "inputs": {"model": _link("5", 0), "text": _link("3")},
    }
    return shape


def _third_party(inputs: dict, **flags) -> dict:
    """A class the estimator has never heard of ("Krea2TEnhancer"), with
    the adapter-injected list flags (v0.68.0) -- or none, for the
    unknowable baseline."""
    return {"classType": "Krea2TEnhancer", "widgets": {}, "inputs": inputs, **flags}


def _models_through(enhancer: dict) -> dict:
    """3-tick Checkpoint Switcher -> enhancer -> multiplier.model, one text."""
    return {
        "nodes": {
            "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
            "3": _text_source(),
            "en": enhancer,
            "5": {
                "classType": "EPSCrossSweep",
                "widgets": {"base_folder": "", "pair_mode": "multiply", "sweep_mode": "multiply"},
                "inputs": {"model": _link("en", 0), "text": _link("3")},
            },
        }
    }


def _blocked_models_through() -> dict:
    """The mapped-enhancer shape over an EMPTY-selection Checkpoint Switcher
    (known-blocked upstream)."""
    shape = _models_through(
        _third_party({"model": _link("20", 0)}, inputIsList=False, outputIsList=[False])
    )
    shape["nodes"]["20"] = _checkpoint_switcher([])
    return shape


def _image_grid_emit(count: int) -> dict:
    """§6.6 Image Grid in Emit mode with the adapter's injected live buffer
    count (a client-side echo of server state, so always a FLOOR)."""
    return {"classType": "EPSImageGrid", "widgets": {"mode": "Emit"}, "inputs": {},
            "imageGridCount": count}


def _resolution(inputs: dict, presets: str = "[]", scale_multiplier: float = 0.0) -> dict:
    """§6.5 EPS Resolution (v0.67.1 in the estimator): mapped over its
    longest list input x max(1, selected presets) -- or x 1 in the v0.101.0
    scale mode (`scale_multiplier` > 0 with an image wired)."""
    return {
        "classType": "EPSResolution",
        "widgets": {
            "width": 1024,
            "height": 1024,
            "presets": presets,
            "scale_multiplier": scale_multiplier,
        },
        "inputs": inputs,
    }


def _resolution_chain(
    resolution_inputs: dict,
    extra_nodes: dict,
    presets: str = "[]",
    scale_multiplier: float = 0.0,
) -> dict:
    """Text source + a Resolution (slot 1 = resized_image) feeding a pair-
    multiply multiplier's image input -- the owner's exact report shape."""
    nodes = {
        "3": _text_source(),
        "res": _resolution(resolution_inputs, presets, scale_multiplier),
        "5": {
            "classType": "EPSCrossSweep",
            "widgets": {"base_folder": "", "pair_mode": "multiply", "sweep_mode": "multiply"},
            "inputs": {"image": _link("res", 1), "text": _link("3")},
        },
    }
    nodes.update(extra_nodes)
    return {"nodes": nodes}


def _image_switcher_two_of_three() -> dict:
    """§6.4 Image Switcher: 3 wired, image_2 toggled off -> emits 2."""
    return {
        "classType": "EPSSwitcher",
        "widgets": {"toggles": '{"image_2": false}'},
        "inputs": {"image_1": _link("91"), "image_2": _link("92"), "image_3": _link("93")},
    }


_LOAD_IMAGES = {
    nid: {"classType": "LoadImage", "widgets": {}, "inputs": {}} for nid in ("91", "92", "93")
}

_PICKER_TWO_ENABLED = {
    "classType": "EPSLoraPicker",
    "widgets": {
        "selection": json.dumps(
            {
                "scope": "",
                "loras": [
                    {"file": "a.st", "on": True, "strength": 1},
                    {"file": "b.st", "strength": 1},  # `on` defaults true
                    {"file": "c.st", "on": False, "strength": 1},  # excluded
                ],
            }
        )
    },
    "inputs": {},
}

#: (case name, snapshot, node id, expected subset). ``error_contains`` is a
#: list of substrings the error must carry; every other key compares
#: directly (``unknowns`` sorted).
ESTIMATE_CASES = [
    (
        "owner_shape_aligned_disagreement_is_the_queue_error_early",
        _owner_shape("aligned"),
        "5",
        {"error_contains": ["sweep lengths disagree", "model=4", "vae=2", "queue will fail"]},
    ),
    (
        "owner_shape_sweep_multiply_is_4x2_8_runs",
        _owner_shape("multiply"),
        "5",
        {"total": 8, "atLeast": False, "steps": 8, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        "checkpoint_switcher_three_ticks_aligned_is_3",
        {
            "nodes": {
                "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {
                        "model": _link("20", 0),
                        "clip": _link("20", 1),
                        "vae": _link("20", 2),
                        "label": _link("20", 3),
                        "text": _link("3"),
                    },
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 3, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        "notebook_pairs_times_unknown_emit_grid_is_at_least",
        {
            "nodes": {
                "30": _notebook("First\nSecond\n\n"),
                "31": {"classType": "EPSImageGrid", "widgets": {"mode": "Emit"}, "inputs": {}},
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {
                        "image": _link("31"),
                        "text": _link("30", 0),
                        "name": _link("30", 1),
                    },
                },
            }
        },
        "5",
        {
            "total": 2,
            "atLeast": True,
            "steps": 1,
            "pairs": 2,
            "unknowns": ["image"],
            "error": None,
        },
    ),
    (
        # §6.6 focus: a focused frame narrows Emit to exactly one image --
        # count 1, EXACT (no >= floor), regardless of the adapter's echo.
        "emit_grid_with_focus_counts_exactly_one",
        {
            "nodes": {
                "30": _notebook("First\nSecond\n\n"),
                "31": {
                    "classType": "EPSImageGrid",
                    "widgets": {"mode": "Emit", "focus": "frame-abc"},
                    "inputs": {},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {
                        "image": _link("31"),
                        "text": _link("30", 0),
                        "name": _link("30", 1),
                    },
                },
            }
        },
        "5",
        {
            "total": 2,
            "atLeast": False,
            "steps": 1,
            "pairs": 2,
            "unknowns": [],
            "error": None,
        },
    ),
    (
        # The injected imageGridCount is a client-side ECHO of SERVER state
        # (the live node's imgs preview can lag or lie), so the number is
        # used but stays a FLOOR: atLeast True, the readout keeps its >=.
        "emit_grid_with_adapter_injected_count_is_a_floor",
        {
            "nodes": {
                "30": _notebook("First\nSecond\n\n"),
                "31": {
                    "classType": "EPSImageGrid",
                    "widgets": {"mode": "Emit"},
                    "inputs": {},
                    "imageGridCount": 3,
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("31"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 6,
            "atLeast": True,
            "steps": 1,
            "pairs": 6,
            "unknowns": ["image"],
            "error": None,
        },
    ),
    (
        "chained_multiplier_recursion_is_exact",
        {
            "nodes": {
                "40": _checkpoint_switcher(["a.st", "b.st"]),
                "3": _text_source(),
                "41": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("40", 0), "text": _link("3")},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("41", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 2, "atLeast": False, "steps": 2, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        "multiplier_cycle_guard_degrades_to_at_least_never_hangs",
        {
            "nodes": {
                "3": _text_source(),
                "50": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("51", 0), "text": _link("3")},
                },
                "51": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("50", 0), "text": _link("3")},
                },
            }
        },
        "50",
        {"total": 1, "atLeast": True, "unknowns": ["model"], "error": None},
    ),
    (
        "collect_grid_counts_zero_nothing_to_run",
        {
            "nodes": {
                "30": _notebook("First\nSecond"),
                "31": {"classType": "EPSImageGrid", "widgets": {"mode": "Collect"}, "inputs": {}},
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("31"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "pairs": 0,
            "error": None,
            # A Collect-mode grid is a KNOWN-zero image source, so the
            # round-2 zero-collapse names the culprit input.
            "breakdown": "nothing to run (image input is empty/blocked)",
        },
    ),
    (
        # v0.104.0: Emit All is one batch whatever the buffer holds, and a
        # focus doesn't change that -- exact, no floor.
        "emit_all_grid_counts_one_exactly",
        {
            "nodes": {
                "30": _notebook("First\nSecond"),
                "31": {
                    "classType": "EPSImageGrid",
                    "widgets": {"mode": "Emit All", "focus": "0002.png"},
                    "inputs": {},
                    "imageGridCount": 7,
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("31"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 2,
            "atLeast": False,
            "steps": 1,
            "pairs": 2,
            "error": None,
            "breakdown": "1 sweep step × 2 pairs",
        },
    ),
    (
        # ...but an empty buffer with nothing wired has nothing to send. Its
        # count is a client echo, so it reads as a floor (pairsAtLeast), like Emit.
        "emit_all_empty_grid_is_a_floor_of_zero",
        {
            "nodes": {
                "30": _notebook("First\nSecond"),
                "31": {
                    "classType": "EPSImageGrid",
                    "widgets": {"mode": "Emit All"},
                    "inputs": {},
                    "imageGridCount": 0,
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("31"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "pairs": 0,
            "error": None,
            "breakdown": "nothing to run",
        },
    ),
    (
        # v0.98.0: Collect only is a TRUE known-blocked branch (unlike plain
        # Collect, which is merely a §6.10 policy floor -- see the
        # estimator's own comment) -- same zero-collapse shape either way.
        "collect_only_grid_counts_zero_and_blocks_the_same_way_as_collect",
        {
            "nodes": {
                "30": _notebook("First\nSecond"),
                "31": {
                    "classType": "EPSImageGrid",
                    "widgets": {"mode": "Collect only"},
                    "inputs": {},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("31"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "pairs": 0,
            "error": None,
            "breakdown": "nothing to run (image input is empty/blocked)",
        },
    ),
    (
        "per_lora_iterator_with_picker_two_rows_times_three_values",
        {
            "nodes": {
                "10": {"classType": "CheckpointLoaderSimple", "widgets": {}, "inputs": {}},
                "70": _PICKER_TWO_ENABLED,
                "71": {
                    "classType": "LoraLibrarySweep",
                    "widgets": {
                        "min": 0,
                        "max": 1,
                        "increment": 0.5,
                        "mode": "Each lora independently",
                    },
                    "inputs": {
                        "model": _link("10", 0),
                        "clip": _link("10", 1),
                        "lora_stack": _link("70", 0),
                    },
                },
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {
                        "model": _link("71", 0),
                        "clip": _link("71", 1),
                        "label": _link("71", 2),
                        "text": _link("3"),
                    },
                },
            }
        },
        "5",
        {"total": 6, "atLeast": False, "steps": 6, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # Round-3: the iterator's clip OUTPUT with its clip INPUT unwired is
        # a None-passthrough -- _as_clean_list strips it to empty, steps=0,
        # a silent 0-run queue. The estimator used to overclaim 6 here.
        "iterator_clip_output_with_clip_input_unwired_is_none_passthrough",
        {
            "nodes": {
                "10": {"classType": "CheckpointLoaderSimple", "widgets": {}, "inputs": {}},
                "70": _PICKER_TWO_ENABLED,
                "71": {
                    "classType": "LoraLibrarySweep",
                    "widgets": {
                        "min": 0,
                        "max": 1,
                        "increment": 0.5,
                        "mode": "Each lora independently",
                    },
                    "inputs": {"model": _link("10", 0), "lora_stack": _link("70", 0)},
                },
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {
                        "model": _link("71", 0),
                        "clip": _link("71", 1),
                        "label": _link("71", 2),
                        "text": _link("3"),
                    },
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "error": None,
            "breakdown": "nothing to run (clip input is empty/blocked)",
        },
    ),
    (
        # Round-3: a picker's model OUTPUT with its model INPUT unwired is
        # the same None-passthrough shape.
        "picker_model_output_with_model_input_unwired_is_none_passthrough",
        {
            "nodes": {
                "70": _PICKER_TWO_ENABLED,
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("70", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "error": None,
            "breakdown": "nothing to run (model input is empty/blocked)",
        },
    ),
    (
        # Round-3: an EMPTY notebook RAISES at execution ("no entry
        # selected") -- an error paint, never the queue-succeeds
        # empty/blocked family.
        "empty_notebook_is_a_queue_fail_error_not_a_zero",
        {
            "nodes": {
                "90": {"classType": "LoraLibraryNotebook", "widgets": {"entry": ""}, "inputs": {}},
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 1)},
                },
            }
        },
        "5",
        {"error": "EPS Prompt Notebook has no entry selected — the queue will fail"},
    ),
    (
        # §6.15 Prompt Builder passes the incoming text axis through: a
        # 3-line notebook piped into it still means 3 runs downstream.
        "builder_passes_the_notebook_axis_through",
        {
            "nodes": {
                "30": _notebook("First\nSecond\nThird"),
                "40": _builder({"text": _link("30", 0), "name": _link("30", 1)}),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("40", 0), "name": _link("40", 1)},
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 1, "pairs": 3, "unknowns": [], "error": None},
    ),
    (
        # Unwired text input: the builder emits exactly ONE combined prompt
        # from its blocks alone -- never zero, never unknown.
        "builder_with_no_text_input_is_exactly_one",
        {
            "nodes": {
                "40": _builder({}),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("40", 0)},
                },
            }
        },
        "5",
        {"total": 1, "atLeast": False, "steps": 1, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # An empty notebook piped into the builder is still that queue's
        # error -- the builder consumes the raising upstream, so the error
        # paint must survive the pass-through.
        "builder_propagates_the_empty_notebook_error",
        {
            "nodes": {
                "90": {"classType": "LoraLibraryNotebook", "widgets": {"entry": ""}, "inputs": {}},
                "40": _builder({"text": _link("90", 0)}),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("40", 0)},
                },
            }
        },
        "5",
        {"error": "EPS Prompt Notebook has no entry selected — the queue will fail"},
    ),
    (
        # Provenance M3: a baked image's workflow pins the Notebook -- the
        # backend outputs the PINNED entries (3 here) and ignores `entry`
        # (2 lines), so the estimate must say 3, not 2.
        "pinned_notebook_counts_the_pin_not_the_live_entry_lines",
        {
            "nodes": {
                "90": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {
                        "file": "loras.md",
                        "entry": "First\nSecond",
                        "pinned": _pinned("A", "B", "C"),
                    },
                    "inputs": {},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 0)},
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 1, "pairs": 3, "unknowns": [], "error": None},
    ),
    (
        # CHAINING (§6.1, owner ask 2026-09-09): a BUILDER feeding the
        # Notebook is ONE incoming prompt, so the count must not move -- the
        # owner's own words, "for the notebook to run the number of times it
        # would have already run".
        "notebook_chained_from_a_builder_keeps_its_own_count",
        {
            "nodes": {
                "80": {
                    "classType": "EPSPromptBuilder",
                    "widgets": {"file": "loras.md", "blocks": '["A","B"]'},
                    "inputs": {},
                },
                "90": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {"file": "loras.md", "entry": "First\nSecond\nThird"},
                    "inputs": {"text": _link("80", 0)},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 0)},
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 1, "pairs": 3, "unknowns": [], "error": None},
    ),
    (
        # CHAINING: notebook -> notebook MULTIPLIES. 2 selected upstream x 3
        # selected here = 6, not 3. Undercounting here is the failure the
        # owner is most exposed to, since he queues hundreds of images.
        "notebook_chained_from_a_notebook_multiplies",
        {
            "nodes": {
                "80": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {"file": "loras.md", "entry": "Up1\nUp2"},
                    "inputs": {},
                },
                "90": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {"file": "loras.md", "entry": "First\nSecond\nThird"},
                    "inputs": {"text": _link("80", 0)},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 0)},
                },
            }
        },
        "5",
        {"total": 6, "atLeast": False, "steps": 1, "pairs": 6, "unknowns": [], "error": None},
    ),
    (
        # Provenance M3: an EMPTY live selection under a valid pin is NOT the
        # "no entry selected" queue-fail -- the pin is what executes.
        "pinned_notebook_with_empty_entry_is_not_a_queue_fail",
        {
            "nodes": {
                "90": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {"file": "loras.md", "entry": "", "pinned": _pinned("Only")},
                    "inputs": {},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 1)},
                },
            }
        },
        "5",
        {"total": 1, "atLeast": False, "steps": 1, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # Provenance M3: an unparseable `pinned` (e.g. "" after Unpin, or a
        # stray non-pin string) falls back to the live entry lines exactly.
        "unpinned_or_invalid_pin_falls_back_to_live_entry_lines",
        {
            "nodes": {
                "90": {
                    "classType": "LoraLibraryNotebook",
                    "widgets": {
                        "file": "loras.md",
                        "entry": "First\nSecond",
                        "pinned": "not a pin",
                    },
                    "inputs": {},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("90", 0)},
                },
            }
        },
        "5",
        {"total": 2, "atLeast": False, "steps": 1, "pairs": 2, "unknowns": [], "error": None},
    ),
    (
        # Round-3: a KNOWN-blocked inner multiplier never runs, so its
        # dead-output ValueError never raises -- zero-collapse outranks the
        # fail paint.
        "dead_output_on_a_known_blocked_inner_is_zero_not_queue_fail",
        {
            "nodes": {
                "40": {
                    "classType": "EPSCheckpointSwitcher",
                    "widgets": {"selection": "[]"},
                    "inputs": {},
                },
                "3": _text_source(),
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("3"), "name": _link("40", 3)},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("6", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 0, "atLeast": False, "error": None},
    ),
    (
        "unknown_third_party_floors_at_one_and_names_the_input",
        {
            "nodes": {
                "80": {"classType": "SomeThirdPartyLoader", "widgets": {}, "inputs": {}},
                "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {
                        "model": _link("80"),
                        "label": _link("20", 3),
                        "text": _link("3"),
                    },
                },
            }
        },
        "5",
        {
            "total": 3,
            "atLeast": True,
            "steps": 3,
            "pairs": 1,
            "unknowns": ["model"],
            "error": None,
        },
    ),
    (
        "pair_multiply_math_switcher_times_notebook",
        {
            "nodes": {
                **_LOAD_IMAGES,
                "90": _image_switcher_two_of_three(),
                "30": _notebook("a\nb\nc"),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("90"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {"total": 6, "atLeast": False, "steps": 1, "pairs": 6, "unknowns": [], "error": None},
    ),
    (
        "pair_paired_min_clamps_like_run",
        {
            "nodes": {
                **_LOAD_IMAGES,
                "90": _image_switcher_two_of_three(),
                "30": _notebook("a\nb\nc"),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("90"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {"total": 2, "atLeast": False, "steps": 1, "pairs": 2, "unknowns": [], "error": None},
    ),
    (
        "multiply_same_origin_vae_is_the_v057_error_early",
        {
            "nodes": {
                "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "multiply"},
                    "inputs": {
                        "model": _link("20", 0),
                        "vae": _link("20", 2),
                        "text": _link("3"),
                    },
                },
            }
        },
        "5",
        {"error_contains": ["sweep_mode multiply", "vae and model", "same node"]},
    ),
    (
        "aligned_length_one_broadcasts_fine",
        {
            "nodes": {
                "1": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {f"model_{i}": _link("11") for i in range(1, 5)},
                },
                "11": {"classType": "UNETLoader", "widgets": {}, "inputs": {}},
                "15": {"classType": "VAELoader", "widgets": {}, "inputs": {}},
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("1"), "vae": _link("15"), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 4, "atLeast": False, "steps": 4, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # The reviewer's exact fan-in topology: EPSSwitcher.execute FLATTENS
        # each enabled slot's upstream LIST (nodes_switcher.py INPUT_IS_LIST
        # + enabled_values.extend), so Switcher B fed by a 3-fan Switcher A
        # in slot 1 and a single Load Image in slot 2 emits FOUR images, not
        # two -- x 2 notebook lines in pair multiply = 8 runs EXACT.
        "switcher_fan_in_sums_upstream_list_lengths_8_exact",
        {
            "nodes": {
                **_LOAD_IMAGES,
                "94": {"classType": "LoadImage", "widgets": {}, "inputs": {}},
                "100": {  # Switcher A: 3 enabled single-image slots -> 3
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {
                        "image_1": _link("91"),
                        "image_2": _link("92"),
                        "image_3": _link("93"),
                    },
                },
                "101": {  # Switcher B: slot 1 <- A (3), slot 2 <- single (1) -> 4
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"image_1": _link("100"), "image_2": _link("94")},
                },
                "30": _notebook("First\nSecond"),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("101"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {"total": 8, "atLeast": False, "steps": 1, "pairs": 8, "unknowns": [], "error": None},
    ),
    (
        # The reviewer's second topology: LoraLoader has no INPUT_IS_LIST,
        # so core MAPS it over the switcher's 3-model list (one run per
        # element, one output each) -- the 3 must propagate THROUGH it.
        "map_over_list_lora_loader_propagates_switcher_fan_3",
        {
            "nodes": {
                "1": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {f"model_{i}": _link(str(10 + i)) for i in range(1, 4)},
                },
                **{
                    str(10 + i): {"classType": "UNETLoader", "widgets": {}, "inputs": {}}
                    for i in range(1, 4)
                },
                "60": {
                    "classType": "LoraLoader",
                    "widgets": {"lora_name": "x.safetensors", "strength_model": 1},
                    "inputs": {"model": _link("1", 0)},
                },
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("60", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 3, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # nodes_sweep.py also has no INPUT_IS_LIST: core maps sweep() over
        # its model/clip list inputs and concatenates the per-call plans --
        # plan (2 picker rows x 3 values = 6) x 2 switcher-fed models = 12.
        "iterator_plan_multiplies_by_its_mapped_model_fan",
        {
            "nodes": {
                "1": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"model_1": _link("11"), "model_2": _link("12")},
                },
                "11": {"classType": "UNETLoader", "widgets": {}, "inputs": {}},
                "12": {"classType": "UNETLoader", "widgets": {}, "inputs": {}},
                "70": _PICKER_TWO_ENABLED,
                "71": {
                    "classType": "LoraLibrarySweep",
                    "widgets": {
                        "min": 0,
                        "max": 1,
                        "increment": 0.5,
                        "mode": "Each lora independently",
                    },
                    "inputs": {"model": _link("1", 0), "lora_stack": _link("70", 0)},
                },
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("71", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 12, "atLeast": False, "steps": 12, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        "reroutes_are_followed_through",
        {
            "nodes": {
                "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
                "60": {"classType": "Reroute", "widgets": {}, "inputs": {"": _link("20", 0)}},
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("60", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {"total": 3, "atLeast": False, "steps": 3, "pairs": 1, "unknowns": [], "error": None},
    ),
    # ---- Round-2 review: BLOCKED/EMPTY PROPAGATION (cross_sweep.js header;
    # the governing backend rule is nodes_switcher.py check_lazy_status +
    # ComfyUI's one-blocker-blocks-the-consumer semantics).
    (
        # Repro 1: an EMPTY-selection Checkpoint Switcher is known-blocked
        # ([ExecutionBlocker] on every output) but is NOT a sibling
        # switcher, so switcher 1's check_lazy_status still requests the
        # slot and the blocker collapses it; switcher 1 in turn IS a
        # switcher class but is NOT statically all-off (its slot is
        # wired+enabled -- it merely leads nowhere), so nested switcher 2
        # collapses too, GOOD model_2 slot and all: {count: 0, atLeast:
        # false}, never "the empty slot contributes nothing".
        "empty_checkpoint_through_nested_switcher_collapses_all_of_it",
        {
            "nodes": {
                "20": _checkpoint_switcher([]),
                "1": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"model_1": _link("20", 0)},
                },
                "2": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"model_1": _link("1"), "model_2": _link("11")},
                },
                "11": {"classType": "UNETLoader", "widgets": {}, "inputs": {}},
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("2"), "text": _link("3")},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 0,
            "pairs": 1,
            "error": None,
            "breakdown": "nothing to run (model input is empty/blocked)",
        },
    ),
    (
        # Repro 2: a switcher emptied by a DEAD-END reroute chain (no link
        # survives into the serialized prompt, so nothing is wired) feeding
        # switcher 101's only slot leaves 101 with zero enabled values --
        # the whole-node blocker path -- and the multiplier's image member
        # is KNOWN-zero: 0 runs, named.
        "dead_end_reroute_empty_switcher_feeding_a_switcher_is_zero",
        {
            "nodes": {
                "60": {"classType": "Reroute", "widgets": {}, "inputs": {}},
                "100": {
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"image_1": _link("60")},
                },
                "101": {
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"image_1": _link("100")},
                },
                "30": _notebook("First\nSecond"),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("101"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "pairs": 0,
            "error": None,
            "breakdown": "nothing to run (image input is empty/blocked)",
        },
    ),
    (
        # Repro 3: the ONE exemption. Switcher 100 is STATICALLY all-off
        # (its only wired slot literally toggled false) -- exactly the
        # shape a consuming switcher's check_lazy_status skips
        # (_switcher_is_statically_all_off): 100 is never requested, never
        # runs, never emits its blocker, so 101's OTHER slot still counts
        # and the total stays nonzero AND exact.
        "statically_all_off_switcher_into_a_slot_still_lazily_skips",
        {
            "nodes": {
                **_LOAD_IMAGES,
                "100": {
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": '{"image_1": false}'},
                    "inputs": {"image_1": _link("91")},
                },
                "101": {
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"image_1": _link("100"), "image_2": _link("92")},
                },
                "30": _notebook("First\nSecond"),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "aligned"},
                    "inputs": {"image": _link("101"), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {"total": 2, "atLeast": False, "steps": 1, "pairs": 2, "unknowns": [], "error": None},
    ),
    (
        # Repro 4: run() only reads `name` for save_prefix -- it never
        # enters the pair math -- but it IS a consumed input list, and one
        # blocker element in it blocks the whole node: a known-blocked name
        # source is 0 runs, not a confident 1.
        "blocked_name_source_is_nothing_to_run",
        {
            "nodes": {
                "20": _checkpoint_switcher([]),
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("3"), "name": _link("20", 3)},
                },
            }
        },
        "5",
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "pairs": 1,
            "error": None,
            "breakdown": "nothing to run (name input is empty/blocked)",
        },
    ),
    (
        # Repro 5: per-lora with an UNKNOWABLE stack (Apply-Set reads a
        # file on disk). The only count build_sweep_plan GUARANTEES for an
        # unknowable stack is its empty-stack sentinel's single passthrough
        # -- an actually-empty stack sweeps ONCE, not `values` times -- so
        # the plan floors at 1 (>= 1 x pairs), never at values=3.
        "per_lora_unknowable_stack_floors_at_one_not_values",
        {
            "nodes": {
                "10": {"classType": "CheckpointLoaderSimple", "widgets": {}, "inputs": {}},
                "72": {"classType": "LoraLibraryApplySet", "widgets": {}, "inputs": {}},
                "71": {
                    "classType": "LoraLibrarySweep",
                    "widgets": {
                        "min": 0,
                        "max": 1,
                        "increment": 0.5,
                        "mode": "Each lora independently",
                    },
                    "inputs": {"model": _link("10", 0), "lora_stack": _link("72", 0)},
                },
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("71", 0), "text": _link("3")},
                },
            }
        },
        "5",
        {
            "total": 1,
            "atLeast": True,
            "steps": 1,
            "pairs": 1,
            "unknowns": ["model"],
            "error": None,
        },
    ),
    (
        # Repro 6: run()'s v0.51.0 dead-output guard, mirrored at the
        # CONSUMPTION site -- the inner multiplier 41 has no model INPUT
        # wired, and the outer consumes its model OUTPUT (slot 0): the
        # inner's run() raises a queue-time ValueError, painted on the
        # OUTER readout. Its text output (slot 3) is consumed too, proving
        # the always-live slots (text/save_prefix) are exempt.
        "inner_multiplier_dead_model_output_paints_the_v051_error",
        {
            "nodes": {
                "3": _text_source(),
                "41": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"text": _link("3")},
                },
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "paired", "sweep_mode": "aligned"},
                    "inputs": {"model": _link("41", 0), "text": _link("41", 3)},
                },
            }
        },
        "5",
        {
            "error_contains": [
                "model output",
                "model input is not wired",
                "queue will fail",
            ]
        },
    ),
    (
        # Repro 7 (ORDERING): aligned conflict AND a known-blocked label
        # together -- see _owner_shape_with_blocked_label's docstring. The
        # zero-collapse must win: nothing-to-run naming label, NOT the
        # conflict error (the queue actually SUCCEEDS with 0 runs).
        "conflict_plus_known_zero_is_nothing_to_run_not_error",
        _owner_shape_with_blocked_label(),
        "5",
        {
            "total": 0,
            "atLeast": False,
            "error": None,
            "breakdown": "nothing to run (label input is empty/blocked)",
        },
    ),
    # ------------------------------------------------ v0.67.0 solo_run (M1)
    (
        # A valid token collapses the total to the ONE run the backend will
        # emit; the full set size moves to soloOf for the readout.
        "solo_valid_token_is_one_of_eight",
        _owner_shape_solo("m3_v2_t1"),
        "5",
        {
            "total": 1, "atLeast": False, "steps": 8, "pairs": 1,
            "solo": "m3_v2_t1", "soloOf": 8, "soloOfAtLeast": False,
            "error": None,
        },
    ),
    (
        # A dropped image's Notebook is pinned to one prompt, so the text axis
        # is one long and its number (t3) is ignored, exactly as run() does.
        "solo_number_of_a_collapsed_axis_is_ignored",
        _owner_shape_solo("m3_v2_t3"),
        "5",
        {"total": 1, "solo": "m3_v2_t3", "error": None},
    ),
    (
        # Out-of-bounds index: run() raises at queue time, the estimator
        # paints that failure early (all counts here are exact, so the
        # validation is definitive).
        "solo_out_of_bounds_is_the_queue_error_early",
        _owner_shape_solo("m9_v1_t1"),
        "5",
        {"error_contains": ["solo_run", "m9_v1_t1", "8 runs", "queue will fail"]},
    ),
    (
        # Wrong grammar for the modes: aligned mode has no independent vae
        # axis, so a _v fragment can never match (run()'s _run_token never
        # emits one there).
        "solo_v_fragment_in_aligned_mode_never_matches",
        {
            "nodes": {
                "20": _checkpoint_switcher(["a.st", "b.st", "c.st"]),
                "3": _text_source(),
                "5": {
                    "classType": "EPSCrossSweep",
                    "widgets": {
                        "base_folder": "", "pair_mode": "paired",
                        "sweep_mode": "aligned", "solo_run": "m2_v1_t1",
                    },
                    "inputs": {"model": _link("20"), "text": _link("3")},
                },
            }
        },
        "5",
        {"error_contains": ["solo_run", "m2_v1_t1", "queue will fail"]},
    ),
    (
        # Chained: the solo'd upstream emits ONE model, so downstream is 1
        # run, not 8 -- see _chained_solo_shape's docstring.
        "chained_downstream_of_a_solo_multiplier_counts_one",
        _chained_solo_shape(),
        "6",
        {"total": 1, "atLeast": False, "steps": 1, "pairs": 1, "error": None},
    ),
    # ------------------------------------ v0.67.1 EPS Resolution pass-through
    (
        # Owner report: "if an image grid is run through a resolution node
        # before going to a run multiplier, then the multiplier can't count
        # the images". Resolution is mapped over the grid's fan -> the
        # grid's count comes through (still a floor -- the grid echo is),
        # and `image` is no longer an UNKNOWN input.
        "grid_through_resolution_counts_the_grid",
        _resolution_chain({"image": _link("grid")}, {"grid": _image_grid_emit(3)}),
        "5",
        # unknowns lists `image` exactly as the DIRECT grid case above does
        # (a floor is reported as "source unknown" -- parity with wiring
        # the grid straight in is the whole point).
        {"total": 3, "atLeast": True, "pairs": 3, "pairsAtLeast": True,
         "unknowns": ["image"], "error": None},
    ),
    (
        # Bonus shape: Grid -> Switcher -> Resolution -> multiplier. The
        # switcher sums its slots (grid 3 + one LoadImage 1 = 4) and the
        # Resolution maps over that.
        "grid_through_switcher_through_resolution_counts_four",
        _resolution_chain(
            {"image": _link("sw")},
            {
                "grid": _image_grid_emit(3),
                "91": _LOAD_IMAGES["91"],
                "sw": {
                    "classType": "EPSSwitcher",
                    "widgets": {"toggles": "{}"},
                    "inputs": {"image_1": _link("grid"), "image_2": _link("91")},
                },
            },
        ),
        "5",
        {"total": 4, "atLeast": True, "pairs": 4, "unknowns": ["image"], "error": None},
    ),
    (
        # Two size presets ticked = resolve() runs once per preset: a single
        # LoadImage becomes 2 exact pairs.
        "resolution_two_presets_doubles_one_image",
        _resolution_chain({"image": _link("91")}, {"91": _LOAD_IMAGES["91"]}, '["A", "B"]'),
        "5",
        {"total": 2, "atLeast": False, "pairs": 2, "unknowns": [], "error": None},
    ),
    (
        # No image wired into the Resolution: its resized_image output is a
        # per-run ExecutionBlocker, so the multiplier is blocked -- the
        # known-zero family, naming the input.
        "resolution_with_no_image_is_known_zero",
        _resolution_chain({}, {}),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (image input is empty/blocked)"},
    ),
    # ------------------------------------ v0.101.0 EPS Resolution scale mode
    (
        # Same two ticked presets as above, but scale_multiplier 2 with the
        # image wired: the backend ignores the presets and runs ONCE
        # (nodes_resolution.py resolve()) -- so does the estimate.
        "resolution_scale_mode_ignores_ticked_presets",
        _resolution_chain(
            {"image": _link("91")}, {"91": _LOAD_IMAGES["91"]}, '["A", "B"]', 2.0
        ),
        "5",
        {"total": 1, "atLeast": False, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # Scale mode still maps over a fanned input: a 3-image Emit grid
        # through a scaling Resolution is 3 runs, not 3 x presets.
        "resolution_scale_mode_still_maps_over_the_grid",
        _resolution_chain(
            {"image": _link("grid")}, {"grid": _image_grid_emit(3)}, '["A", "B"]', 1.5
        ),
        "5",
        {"total": 3, "atLeast": True, "pairs": 3, "pairsAtLeast": True,
         "unknowns": ["image"], "error": None},
    ),
    # ------------------------------ v0.68.0 generic list flags (any node)
    (
        # Owner ask: 3 models through a third-party enhancer "only shows 1".
        # With the route's flags (plain node: INPUT_IS_LIST false, output
        # not a list) it is MAPPED over the switcher's 3 -> 3 exact steps.
        "third_party_mapped_node_counts_its_longest_list_input",
        _models_through(_third_party({"model": _link("20", 0)},
                                     inputIsList=False, outputIsList=[False])),
        "5",
        {"total": 3, "atLeast": False, "steps": 3, "pairs": 1, "unknowns": [], "error": None},
    ),
    (
        # No flags (route not answered): the pre-v0.68.0 posture, unknowable.
        "third_party_without_flags_stays_unknowable",
        _models_through(_third_party({"model": _link("20", 0)})),
        "5",
        {"total": 1, "atLeast": True, "steps": 1, "unknowns": ["model"], "error": None},
    ),
    (
        # A FLATTENER (INPUT_IS_LIST true, plain output) executes once and
        # emits exactly one -- 1 EXACT, not a floor.
        "third_party_flattener_is_exactly_one",
        _models_through(_third_party({"model": _link("20", 0)},
                                     inputIsList=True, outputIsList=[False])),
        "5",
        {"total": 1, "atLeast": False, "steps": 1, "unknowns": [], "error": None},
    ),
    (
        # OUTPUT_IS_LIST on the consumed slot: it emits a list of its own
        # choosing -- unknowable, honest floor.
        "third_party_list_output_is_a_floor",
        _models_through(_third_party({"model": _link("20", 0)},
                                     inputIsList=False, outputIsList=[True])),
        "5",
        {"total": 1, "atLeast": True, "unknowns": ["model"], "error": None},
    ),
    (
        # A mapped node whose upstream is known-blocked is blocked outright.
        "third_party_mapped_node_over_a_blocked_upstream_is_zero",
        _blocked_models_through(),
        "5",
        {"total": 0, "atLeast": False, "error": None},
    ),
]

#: (estimate object, expected formatReadout result) -- pins the exact line
#: text and class for each of the readout's four states, singulars included.
_ALIGNED_ERROR = "sweep lengths disagree: model=4 vs vae=2 — the queue will fail"
READOUT_CASES = [
    (
        {
            "total": 8,
            "atLeast": False,
            "steps": 4,
            "stepsAtLeast": False,
            "pairs": 2,
            "pairsAtLeast": False,
            "unknowns": [],
            "error": None,
            "breakdown": "4 sweep steps × 2 pairs",
        },
        {"text": "Runs: 8 — 4 sweep steps × 2 pairs", "cls": ""},
    ),
    (
        {
            "total": 8,
            "atLeast": True,
            "steps": 4,
            "stepsAtLeast": True,
            "pairs": 2,
            "pairsAtLeast": False,
            "unknowns": ["model"],
            "error": None,
            "breakdown": "4 sweep steps × 2 pairs",
        },
        {
            "text": "Runs: ≥ 8 — 4 sweep steps × 2 pairs — model source unknown",
            "cls": "eps-rc-warn",
        },
    ),
    (
        {
            "total": 0,
            "atLeast": False,
            "steps": 4,
            "stepsAtLeast": False,
            "pairs": 2,
            "pairsAtLeast": False,
            "unknowns": [],
            "error": _ALIGNED_ERROR,
            "breakdown": "",
        },
        {"text": _ALIGNED_ERROR, "cls": "eps-rc-error"},
    ),
    (
        {
            "total": 0,
            "atLeast": False,
            "steps": 1,
            "stepsAtLeast": False,
            "pairs": 0,
            "pairsAtLeast": False,
            "unknowns": [],
            "error": None,
            "breakdown": "nothing to run",
        },
        {"text": "Runs: 0 — nothing to run", "cls": "eps-rc-warn"},
    ),
    (
        # Round-2 zero-collapse: a KNOWN-blocked member names the culprit
        # input in the breakdown, and the line carries it verbatim -- a
        # WARN, never an error (the queue succeeds with 0 runs).
        {
            "total": 0,
            "atLeast": False,
            "steps": 0,
            "stepsAtLeast": False,
            "pairs": 1,
            "pairsAtLeast": False,
            "unknowns": [],
            "error": None,
            "breakdown": "nothing to run (model input is empty/blocked)",
        },
        {
            "text": "Runs: 0 — nothing to run (model input is empty/blocked)",
            "cls": "eps-rc-warn",
        },
    ),
    (
        {
            "total": 1,
            "atLeast": False,
            "steps": 1,
            "stepsAtLeast": False,
            "pairs": 1,
            "pairsAtLeast": False,
            "unknowns": [],
            "error": None,
            "breakdown": "1 sweep step × 1 pair",
        },
        {"text": "Runs: 1 — 1 sweep step × 1 pair", "cls": ""},
    ),
    (
        # v0.67.0 solo -- warn-painted even when VALID: solo is a mode you
        # can forget you left on.
        {
            "total": 1, "atLeast": False, "steps": 8, "stepsAtLeast": False,
            "pairs": 1, "pairsAtLeast": False, "unknowns": [], "error": None,
            "breakdown": "8 sweep steps × 1 pair",
            "solo": "m3_v2_t1", "soloOf": 8, "soloOfAtLeast": False,
        },
        {"text": "Solo m3_v2_t1 — 1 of 8 runs", "cls": "eps-rc-warn"},
    ),
    (
        # An unknowable set size keeps the honest floor in the "of N".
        {
            "total": 1, "atLeast": False, "steps": 8, "stepsAtLeast": True,
            "pairs": 1, "pairsAtLeast": False, "unknowns": ["model"], "error": None,
            "breakdown": "8 sweep steps × 1 pair",
            "solo": "m3_v2_t1", "soloOf": 8, "soloOfAtLeast": True,
        },
        {"text": "Solo m3_v2_t1 — 1 of ≥ 8 runs", "cls": "eps-rc-warn"},
    ),
]

#: (case name, raw `selection` widget value, expected ENABLED row count) --
#: pickerEnabledRowCount must match lora_library/nodes_picker.py
#: `_parse_selection` byte-for-byte on hostile JSON: `on` is PYTHON
#: truthiness with an absent-key default of True (0/null/''/[]/{} are all
#: DISABLED, not JS-Boolean); a non-coercible strength/strength_clip skips
#: the ROW (bool included -- `_coerce_strength` rejects it explicitly)
#: without entering the dedupe set; dedupe is on the RAW file string, no
#: separator normalization.
PICKER_CASES = [
    ("on_zero_is_disabled", json.dumps({"loras": [{"file": "a.st", "on": 0}]}), 0),
    ("on_null_is_disabled", json.dumps({"loras": [{"file": "a.st", "on": None}]}), 0),
    ("on_empty_string_is_disabled", json.dumps({"loras": [{"file": "a.st", "on": ""}]}), 0),
    # bool([]) is False in Python; Boolean([]) is true in JS -- the exact
    # divergence the byte-for-byte rule exists for.
    ("on_empty_list_is_disabled", json.dumps({"loras": [{"file": "a.st", "on": []}]}), 0),
    ("on_nonempty_string_is_enabled", json.dumps({"loras": [{"file": "a.st", "on": "no"}]}), 1),
    (
        "non_coercible_strength_skips_row",
        json.dumps({"loras": [{"file": "a.st", "strength": "abc"}]}),
        0,
    ),
    (
        "bool_strength_is_rejected_like_coerce_strength",
        json.dumps({"loras": [{"file": "a.st", "strength": True}]}),
        0,
    ),
    (
        "numeric_string_strength_coerces_like_python_float",
        json.dumps({"loras": [{"file": "a.st", "strength": " 0.5 "}]}),
        1,
    ),
    (
        "null_strength_clip_is_tolerated",
        json.dumps({"loras": [{"file": "a.st", "strength_clip": None}]}),
        1,
    ),
    (
        "non_coercible_strength_clip_skips_row",
        json.dumps({"loras": [{"file": "a.st", "strength_clip": []}]}),
        0,
    ),
    (
        "dedupe_is_on_the_raw_file_string_no_normalization",
        json.dumps({"loras": [{"file": "sub\\a.st"}, {"file": "sub/a.st"}]}),
        2,
    ),
    (
        "exact_raw_duplicate_first_parsed_wins",
        json.dumps({"loras": [{"file": "a.st"}, {"file": "a.st", "on": False}]}),
        1,
    ),
    (
        "skipped_duplicate_does_not_block_a_later_valid_row",
        json.dumps({"loras": [{"file": "a.st", "strength": "abc"}, {"file": "a.st"}]}),
        1,
    ),
]

#: (case name, raw `presets` widget value, expected resolutionPresetCount)
#: -- mirrors nodes_resolution.py `_parse_preset_names` byte-for-byte:
#: strings kept in order WITHOUT dedupe, non-strings dropped, malformed /
#: non-array / empty -> 0 ("no presets selected").
RESOLUTION_PRESET_CASES = [
    ("empty_string_is_none", "", 0),
    ("empty_array_is_none", "[]", 0),
    ("one_name", '["A"]', 1),
    ("two_names", '["A", "B"]', 2),
    ("duplicates_are_NOT_deduped_like_the_backend", '["A", "A"]', 2),
    ("non_strings_dropped", '["A", 5, null, "B"]', 2),
    ("non_array_json_is_none", '{"A": 1}', 0),
    ("malformed_is_none", "not json", 0),
]

#: (case name, scale_multiplier widget value, snapshot `inputs` map,
#: expected resolutionScaleModeActive) -- v0.101.0: true iff the multiplier
#: is a finite number > 0 AND `image` or any `image_N` carries a link; the
#: SAME condition nodes_resolution.py's resolve() uses to drop the presets.
_LINKED = {"originId": "91", "originSlot": 0}
RESOLUTION_SCALE_MODE_CASES = [
    ("off_with_image", 0, {"image": _LINKED}, False),
    ("on_with_image", 2, {"image": _LINKED}, True),
    ("on_with_fraction", 0.5, {"image": _LINKED}, True),
    ("on_with_only_an_extra_image", 2, {"image": None, "image_3": _LINKED}, True),
    ("on_with_image_8", 2, {"image_8": _LINKED}, True),
    ("on_with_image_9", 2, {"image_9": _LINKED}, True),
    ("on_with_image_10_only", 2, {"image_10": _LINKED}, False),
    ("on_but_nothing_wired", 2, {"image": None}, False),
    ("on_but_no_inputs_at_all", 2, {}, False),
    ("on_with_a_non_image_input_only", 2, {"mask": _LINKED}, False),
    ("string_multiplier_from_a_hand_edited_file", "1.5", {"image": _LINKED}, True),
    ("garbage_multiplier_is_off", "x", {"image": _LINKED}, False),
    ("negative_is_off", -1, {"image": _LINKED}, False),
    ("inputs_undefined_is_off", 2, None, False),
]

#: (case name, raw `pinned` widget value, expected notebookPinnedCount) --
#: mirrors notebook.js `parsePinned`'s acceptance rule: a JSON object whose
#: `entries` holds >= 1 `{name: string}` item counts those items; anything
#: else is null (= fall back to the live `entry` line count).
NOTEBOOK_PINNED_CASES = [
    ("empty_string_is_live", "", None),
    ("whitespace_is_live", "  ", None),
    ("not_json_is_live", "nope", None),
    ("legacy_tag_string_is_live", "(any)", None),
    ("array_is_live", "[1, 2]", None),
    ("no_entries_key_is_live", json.dumps({"format": 1}), None),
    ("empty_entries_is_live", json.dumps({"entries": []}), None),
    ("nameless_entries_are_not_counted", json.dumps({"entries": [{"text": "x"}, 5, None]}), None),
    ("one_entry", _pinned("A"), 1),
    ("three_entries", _pinned("A", "B", "C"), 3),
    (
        "named_items_counted_nameless_skipped",
        json.dumps({"entries": [{"name": "A"}, {"text": "no"}, {"name": "B", "text": "t"}]}),
        2,
    ),
]


def _image_switcher_with_masks(pass_masks, wired: int = 3, off=("image_2",)) -> dict:
    """§6.4 masks: an Image Switcher with *wired* rows, the rows in *off*
    toggled off, and the `pass_masks` widget at *pass_masks* (`None` =
    absent, as an old save's widgets would read). Its slot 0 (`images`)
    and slot 1 (`masks`) are index-aligned while the gate is on."""
    widgets = {"toggles": json.dumps(dict.fromkeys(off, False))}
    if pass_masks is not None:
        widgets["pass_masks"] = pass_masks
    return {
        "classType": "EPSSwitcher",
        "widgets": widgets,
        "inputs": {f"image_{i}": _link(str(90 + i)) for i in range(1, wired + 1)},
    }


def _mask_shape(switcher: dict, multiplier_inputs: dict, extra: dict | None = None) -> dict:
    """A Notebook with two texts, *switcher* at "sw", LoadImages behind it,
    and a pair-multiply multiplier whose inputs are *multiplier_inputs*."""
    nodes = {
        "30": _notebook("First\nSecond\n\n"),
        "sw": switcher,
        "5": {
            "classType": "EPSCrossSweep",
            "widgets": {"base_folder": "", "pair_mode": "multiply", "sweep_mode": "multiply"},
            "inputs": {"text": _link("30", 0), **multiplier_inputs},
        },
        **_LOAD_IMAGES,
    }
    nodes.update(extra or {})
    return {"nodes": nodes}


# §6.4 masks: `mask` is a consumed member welded to `image` -- it propagates
# zero/blocked/atLeast/error like `name`, never enters the pair math, and
# paints run()'s two mask checks early when the counts are exact.
ESTIMATE_CASES += [
    (
        "image_switcher_masks_on_images_and_masks_count_the_same",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("sw", 1)},
        ),
        "5",
        {"total": 4, "atLeast": False, "steps": 1, "pairs": 4, "unknowns": [], "error": None},
    ),
    (
        "masks_slot_with_pass_masks_off_is_known_blocked",
        _mask_shape(
            _image_switcher_with_masks(False),
            {"image": _link("sw", 0), "mask": _link("sw", 1)},
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (mask input is empty/blocked)"},
    ),
    (
        "masks_slot_with_pass_masks_absent_is_known_blocked",
        _mask_shape(
            _image_switcher_with_masks(None),
            {"image": _link("sw", 0), "mask": _link("sw", 1)},
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (mask input is empty/blocked)"},
    ),
    (
        "images_slot_is_unaffected_by_the_gate",
        _mask_shape(_image_switcher_with_masks(False), {"image": _link("sw", 0)}),
        "5",
        {"total": 4, "atLeast": False, "pairs": 4, "error": None},
    ),
    (
        "mask_count_disagreeing_with_image_is_the_queue_error_early",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("sw2", 1)},
            {"sw2": _image_switcher_with_masks(True, wired=3, off=())},
        ),
        "5",
        {"error_contains": ["mask and image disagree", "image=2", "mask=3", "queue will fail"]},
    ),
    (
        "single_mask_source_broadcasts_without_error",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("91", 1)},
        ),
        "5",
        {"total": 4, "atLeast": False, "unknowns": [], "error": None},
    ),
    (
        "mask_wired_with_image_unwired_is_the_queue_error_early",
        _mask_shape(_image_switcher_with_masks(True), {"mask": _link("91", 1)}),
        "5",
        {"error_contains": ["mask is wired but image is not", "queue will fail"]},
    ),
    (
        "unknown_mask_source_floors_the_total_and_names_mask",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("en", 0)},
            {"en": _third_party({})},
        ),
        "5",
        {"total": 4, "atLeast": True, "unknowns": ["mask"], "error": None},
    ),
    (
        "mask_known_blocked_outranks_the_pairing_error",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("sw2", 1)},
            {"sw2": _image_switcher_with_masks(False, wired=3, off=())},
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (mask input is empty/blocked)"},
    ),
    (
        "chained_multiplier_mask_output_consumed_with_mask_unwired_is_the_dead_output_error",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0)},
            {
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {
                        "image": _link("5", 2), "mask": _link("5", 9), "text": _link("30", 0),
                    },
                }
            },
        ),
        "6",
        {"error_contains": ["chained", "mask output is consumed", "mask input is not wired"]},
    ),
    (
        "chained_multiplier_mask_output_counts_through_when_wired",
        _mask_shape(
            _image_switcher_with_masks(True),
            {"image": _link("sw", 0), "mask": _link("sw", 1)},
            {
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {
                        "image": _link("5", 2), "mask": _link("5", 9), "text": _link("30", 0),
                    },
                }
            },
        ),
        "6",
        {"total": 8, "atLeast": False, "pairs": 8, "unknowns": [], "error": None},
    ),
]



# ---- 2026-11-05 owner report: "if all of the toggles are off it should look
# like nothing is connected". The backend made the multiplier's six
# switcher-feedable inputs (model, model_low, clip, vae, image, mask),
# Resolution's image inputs and the Grid's image LAZY: a slot whose DIRECT
# upstream is a STATICALLY empty source (all-off switcher / empty-selection
# Checkpoint Switcher) is never requested and reads as UNWIRED. Every other
# known-zero still collapses.


def _all_off_image_switcher(wired: int = 2) -> dict:
    """An Image Switcher whose every wired row is literally toggled off."""
    names = [f"image_{i}" for i in range(1, wired + 1)]
    return {
        "classType": "EPSSwitcher",
        "widgets": {"toggles": json.dumps(dict.fromkeys(names, False))},
        "inputs": {name: _link(str(90 + i)) for i, name in enumerate(names, start=1)},
    }


def _two_text_multiplier(inputs: dict, extra: dict) -> dict:
    """A pair-multiply multiplier with a 2-entry Notebook on `text` plus
    *inputs*, alongside *extra* nodes and the LoadImages."""
    nodes = {
        "30": _notebook("First\nSecond"),
        "5": {
            "classType": "EPSCrossSweep",
            "widgets": {"base_folder": "", "pair_mode": "multiply", "sweep_mode": "multiply"},
            "inputs": {"text": _link("30", 0), **inputs},
        },
        **_LOAD_IMAGES,
    }
    nodes.update(extra)
    return {"nodes": nodes}


def _resolution_into_text(res_inputs: dict, extra: dict, scale_multiplier: float = 0.0) -> dict:
    """A 3-preset Resolution whose `width` (slot 2) feeds a mapped
    (list-flagged) formatter into the multiplier's `text` -- the count of
    Resolution's NON-image outputs, i.e. mapLen x presets."""
    nodes = {
        "res": _resolution(res_inputs, '["A", "B", "C"]', scale_multiplier),
        "fmt": {
            "classType": "SomeIntToString",
            "widgets": {},
            "inputs": {"value": _link("res", 2)},
            "inputIsList": False,
            "outputIsList": [False],
        },
        "5": {
            "classType": "EPSCrossSweep",
            "widgets": {"base_folder": "", "pair_mode": "multiply", "sweep_mode": "multiply"},
            "inputs": {"text": _link("fmt", 0)},
        },
        **_LOAD_IMAGES,
    }
    nodes.update(extra)
    return {"nodes": nodes}


_TEXT_ONLY_TWO = {
    "total": 2, "atLeast": False, "steps": 1, "pairs": 2, "unknowns": [], "error": None,
}

ALL_OFF_CASES = [
    (
        "all_off_image_switcher_on_image_reads_as_unwired_text_only",
        _two_text_multiplier({"image": _link("sw")}, {"sw": _all_off_image_switcher()}),
        "5",
        {**_TEXT_ONLY_TWO, "breakdown": "1 sweep step × 2 pairs"},
    ),
    (
        "empty_image_switcher_nothing_wired_reads_as_unwired",
        _two_text_multiplier(
            {"image": _link("sw")},
            {"sw": {"classType": "EPSSwitcher", "widgets": {"toggles": "{}"}, "inputs": {}}},
        ),
        "5",
        _TEXT_ONLY_TWO,
    ),
    (
        "all_off_image_switcher_through_a_reroute_reads_as_unwired",
        _two_text_multiplier(
            {"image": _link("rr")},
            {
                "sw": _all_off_image_switcher(),
                "rr": {"classType": "Reroute", "widgets": {}, "inputs": {"": _link("sw")}},
            },
        ),
        "5",
        _TEXT_ONLY_TWO,
    ),
    (
        # The SAME shape with a Collect-only Grid on `image` is NOT the
        # lazy-skip shape: still a zero-collapse, named.
        "collect_only_grid_on_image_still_collapses",
        _two_text_multiplier(
            {"image": _link("31")},
            {"31": {"classType": "EPSImageGrid", "widgets": {"mode": "Collect only"},
                    "inputs": {}}},
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (image input is empty/blocked)"},
    ),
    (
        # A switcher whose ONLY slot is an all-off switcher is not itself
        # statically all-off (its slot is wired+enabled): it runs, has
        # nothing to emit, and blocks -- unchanged collapse.
        "switcher_behind_an_all_off_switcher_still_collapses",
        _two_text_multiplier(
            {"image": _link("outer")},
            {
                "sw": _all_off_image_switcher(),
                "outer": {"classType": "EPSSwitcher", "widgets": {"toggles": "{}"},
                          "inputs": {"image_1": _link("sw")}},
            },
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (image input is empty/blocked)"},
    ),
    (
        # Chained switcher -> switcher with a live sibling slot: the
        # switcher's own lazy skip, unchanged (2 images x 2 texts).
        "all_off_switcher_into_a_switcher_with_a_live_slot_is_unchanged",
        _two_text_multiplier(
            {"image": _link("outer")},
            {
                "sw": _all_off_image_switcher(),
                "outer": {"classType": "EPSSwitcher", "widgets": {"toggles": "{}"},
                          "inputs": {"image_1": _link("sw"), "image_2": _link("93")}},
            },
        ),
        "5",
        {"total": 2, "atLeast": False, "steps": 1, "pairs": 2, "error": None},
    ),
    (
        # image AND mask both from one all-off switcher (pass_masks on):
        # both lazy, both unwired -- no "mask without image" paint.
        "all_off_switcher_images_and_masks_both_read_as_unwired",
        _two_text_multiplier(
            {"image": _link("sw", 0), "mask": _link("sw", 1)},
            {"sw": {**_all_off_image_switcher(),
                    "widgets": {"toggles": '{"image_1": false, "image_2": false}',
                                "pass_masks": True}}},
        ),
        "5",
        _TEXT_ONLY_TWO,
    ),
    (
        "all_off_model_switcher_on_model_reads_as_no_sweep",
        _two_text_multiplier(
            {"model": _link("ms")},
            {
                "ms": {"classType": "EPSModelSwitcher",
                       "widgets": {"toggles": '{"model_1": false}'},
                       "inputs": {"model_1": _link("11")}},
                "11": {"classType": "UNETLoader", "widgets": {}, "inputs": {}},
            },
        ),
        "5",
        _TEXT_ONLY_TWO,
    ),
    (
        # An all-off model switcher alongside a LIVE vae switcher: the model
        # axis is simply absent, the vae axis still counts.
        "all_off_model_axis_absent_vae_axis_still_counts",
        _two_text_multiplier(
            {"model": _link("ms"), "vae": _link("vs")},
            {
                "ms": {"classType": "EPSModelSwitcher", "widgets": {"toggles": "{}"},
                       "inputs": {}},
                "vs": {"classType": "EPSVaeSwitcher", "widgets": {"toggles": "{}"},
                       "inputs": {"vae_1": _link("15"), "vae_2": _link("16")}},
                "15": {"classType": "VAELoader", "widgets": {}, "inputs": {}},
                "16": {"classType": "VAELoader", "widgets": {}, "inputs": {}},
            },
        ),
        "5",
        {"total": 4, "atLeast": False, "steps": 2, "pairs": 2, "error": None},
    ),
    (
        # `label` is NOT lazy: an all-off switcher there still blocks.
        "all_off_switcher_on_non_lazy_label_still_collapses",
        _two_text_multiplier(
            {"label": _link("sw")},
            {"sw": {"classType": "EPSClipSwitcher", "widgets": {"toggles": "{}"},
                    "inputs": {}}},
        ),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (label input is empty/blocked)"},
    ),
    (
        "empty_checkpoint_switcher_on_model_clip_vae_reads_as_unwired",
        _two_text_multiplier(
            {"model": _link("20", 0), "clip": _link("20", 1), "vae": _link("20", 2)},
            {"20": _checkpoint_switcher([])},
        ),
        "5",
        _TEXT_ONLY_TWO,
    ),
    (
        # ...but an empty-selection Checkpoint Switcher on `label` (not
        # lazy) still collapses, exactly as before.
        "empty_checkpoint_switcher_on_label_still_collapses",
        _two_text_multiplier({"label": _link("20", 3)}, {"20": _checkpoint_switcher([])}),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (label input is empty/blocked)"},
    ),
    (
        "resolution_fed_an_all_off_switcher_counts_its_presets",
        _resolution_into_text({"image": _link("sw")}, {"sw": _all_off_image_switcher()}),
        "5",
        {"total": 3, "atLeast": False, "steps": 1, "pairs": 3, "error": None},
    ),
    (
        # Scale mode needs an image WIRED; an all-off one is not, so the
        # presets fan out instead of collapsing to one run.
        "resolution_scale_mode_off_when_its_image_is_all_off",
        _resolution_into_text(
            {"image": _link("sw")}, {"sw": _all_off_image_switcher()}, scale_multiplier=1.5
        ),
        "5",
        {"total": 3, "atLeast": False, "pairs": 3, "error": None},
    ),
    (
        # Resolution's image_3 lazily skipped, its `image` live: the live
        # image still drives scale mode (one run), nothing collapses.
        "resolution_extra_image_all_off_live_image_still_counts",
        _resolution_into_text(
            {"image": _link("91"), "image_3": _link("sw")},
            {"sw": _all_off_image_switcher()},
            scale_multiplier=1.5,
        ),
        "5",
        {"total": 1, "atLeast": False, "pairs": 1, "error": None},
    ),
    (
        # Its resized image output with the image lazily skipped is the same
        # per-run blocker as with nothing wired -- the multiplier collapses.
        "resolution_resized_image_with_all_off_image_still_blocks",
        _resolution_chain({"image": _link("sw")}, {"sw": _all_off_image_switcher(), **_LOAD_IMAGES}),
        "5",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (image input is empty/blocked)"},
    ),
    (
        # Emit All grid with an empty buffer: an all-off switcher on its
        # `image` is "nothing wired" -> the blocked floor (0, atLeast).
        "emit_all_grid_with_all_off_image_counts_as_unwired",
        _two_text_multiplier(
            {"image": _link("31")},
            {
                "31": {"classType": "EPSImageGrid", "widgets": {"mode": "Emit All"},
                       "inputs": {"image": _link("sw")}, "imageGridCount": 0},
                "sw": _all_off_image_switcher(),
            },
        ),
        "5",
        {"total": 0, "pairs": 0},
    ),
    (
        # Chained (backend parity 2026-11-05): the inner multiplier's image
        # comes from an all-off switcher -- run() EXEMPTS that from the
        # v0.51.0 miswire guard (a deliberate "no images this run"), so no
        # error; its image output carries only per-run blockers, so the
        # outer multiplier consuming it is KNOWN-ZERO and named.
        "chained_inner_image_all_off_consumed_image_output_is_known_zero",
        {
            "nodes": {
                **_two_text_multiplier({"image": _link("sw")},
                                       {"sw": _all_off_image_switcher()})["nodes"],
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {"image": _link("5", 2), "text": _link("30", 0)},
                },
            }
        },
        "6",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (image input is empty/blocked)"},
    ),
    (
        # The inner multiplier itself still runs text-only (2 runs) -- the
        # exemption never collapses the node that owns the all-off input.
        "chained_inner_with_all_off_image_still_counts_text_only_itself",
        {
            "nodes": {
                **_two_text_multiplier({"image": _link("sw")},
                                       {"sw": _all_off_image_switcher()})["nodes"],
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {"image": _link("5", 2), "text": _link("30", 0)},
                },
            }
        },
        "5",
        {**_TEXT_ONLY_TWO, "breakdown": "1 sweep step × 2 pairs"},
    ),
    (
        # Same exemption for model: an empty-selection Checkpoint Switcher
        # on the inner's model, its model output consumed -> known-zero.
        "chained_inner_model_from_empty_checkpoint_output_is_known_zero",
        {
            "nodes": {
                **_two_text_multiplier({"model": _link("20", 0)},
                                       {"20": _checkpoint_switcher([])})["nodes"],
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {"model": _link("5", 0), "text": _link("30", 0)},
                },
            }
        },
        "6",
        {"total": 0, "atLeast": False, "error": None,
         "breakdown": "nothing to run (model input is empty/blocked)"},
    ),
    (
        # A genuinely UNWIRED inner image with its output consumed keeps the
        # v0.51.0 dead-output error.
        "chained_inner_image_unwired_consumed_image_output_is_still_dead",
        {
            "nodes": {
                **_two_text_multiplier({}, {})["nodes"],
                "6": {
                    "classType": "EPSCrossSweep",
                    "widgets": {"pair_mode": "multiply", "sweep_mode": "multiply"},
                    "inputs": {"image": _link("5", 2), "text": _link("30", 0)},
                },
            }
        },
        "6",
        {"error_contains": ["chained", "image output is consumed", "image input is not wired"]},
    ),
]

ESTIMATE_CASES += ALL_OFF_CASES


def _distributor_into_multiplier(toggles: str, slot: int) -> dict:
    """An EPSDistributor (list flags known, as the adapter injects them) whose
    output *slot* feeds the multiplier's `image`, next to one text prompt."""
    return {
        "nodes": {
            "1": {"classType": "LoadImage", "widgets": {}, "inputs": {}},
            "2": {
                "classType": "EPSDistributor",
                "widgets": {"toggles": toggles},
                "inputs": {"image": _link("1")},
                "inputIsList": False,
                "outputIsList": [False] * 16,
            },
            "4": _text_source(),
            "3": {
                "classType": "EPSCrossSweep",
                "widgets": {},
                "inputs": {"image": _link("2", slot), "text": _link("4")},
            },
        }
    }


# An EMPTY Checkpoint Switcher on one row of a Model Switcher is skipped like
# an all-off switcher (backend lazy skip): the other row still runs once.
ESTIMATE_CASES += [
    (
        "empty_checkpoint_switcher_row_is_skipped_not_a_zero_collapse",
        {
            "nodes": {
                "10": _checkpoint_switcher([]),
                "11": {"classType": "CheckpointLoaderSimple", "widgets": {}, "inputs": {}},
                "12": {
                    "classType": "EPSModelSwitcher",
                    "widgets": {},
                    "inputs": {"model_1": _link("10", 0), "model_2": _link("11", 0)},
                },
                "4": _text_source(),
                "3": {
                    "classType": "EPSCrossSweep",
                    "widgets": {},
                    "inputs": {"model": _link("12"), "text": _link("4")},
                },
            }
        },
        "3",
        {"total": 1, "atLeast": False},
    ),
]

def _empty_ckpt_row_snapshot(selection: str) -> dict:
    snap = ESTIMATE_CASES[-1][1]  # the empty-Checkpoint-Switcher graph above
    snap = json.loads(json.dumps(snap))
    snap["nodes"]["10"]["widgets"]["selection"] = selection
    return snap


# The backend skips ONLY a literal array with no string entry
# (`_checkpoint_switcher_is_statically_all_off`); a malformed or non-array
# selection is requested, its blocker blocks the whole Model Switcher.
ESTIMATE_CASES += [
    (f"malformed_checkpoint_selection_{label}_still_blocks_the_consumer",
     _empty_ckpt_row_snapshot(sel), "3", {"total": 0, "atLeast": False})
    for label, sel in (("object", "{}"), ("truncated", "{"), ("null", "null"))
]

_WIRED_TOGGLES = _distributor_into_multiplier('{"out_2": false}', 1)
_WIRED_TOGGLES["nodes"]["6"] = {
    "classType": "PrimitiveStringMultiline",
    "widgets": {"value": "{}"},
    "inputs": {},
}
_WIRED_TOGGLES["nodes"]["2"]["inputs"]["toggles"] = _link("6")
ESTIMATE_CASES += [
    (
        "distributor_with_wired_toggles_is_not_a_confident_zero",
        _WIRED_TOGGLES,
        "3",
        {"total": 1, "atLeast": False},
    ),
]

# §6.11: a Distributor output toggled OFF emits an ExecutionBlocker, which
# blocks the multiplier fed by it -- 0 runs, not 1.
ESTIMATE_CASES += [
    (
        "distributor_slot_toggled_off_blocks_the_multiplier",
        _distributor_into_multiplier('{"out_2": false}', 1),
        "3",
        {"total": 0, "atLeast": False},
    ),
    (
        "distributor_other_slot_off_does_not_touch_this_slot",
        _distributor_into_multiplier('{"out_1": false}', 1),
        "3",
        {"total": 1, "atLeast": False},
    ),
    (
        "distributor_slot_on_passes_through",
        _distributor_into_multiplier("{}", 1),
        "3",
        {"total": 1, "atLeast": False},
    ),
]

PROBE_JS = """
import * as m from './extensions/comfyui-epsnodes/eps_image/cross_sweep.js'

const cases = %(estimate_inputs)s

const out = {
  exports: {
    hasInit: typeof m.init === 'function',
    hasAttach: typeof m.attach === 'function',
    hasEstimateRuns: typeof m.estimateRuns === 'function',
    hasFormatReadout: typeof m.formatReadout === 'function',
    hasSnapshotFromGraph: typeof m.snapshotFromGraph === 'function',
    hasSwitcherEnabledCount: typeof m.switcherEnabledCount === 'function',
    hasCheckpointSelectionCount: typeof m.checkpointSelectionCount === 'function',
    hasNotebookEntryCount: typeof m.notebookEntryCount === 'function',
    hasNotebookPinnedCount: typeof m.notebookPinnedCount === 'function',
    hasPickerEnabledRowCount: typeof m.pickerEnabledRowCount === 'function',
    hasIteratorValueCount: typeof m.iteratorValueCount === 'function',
    hasResolutionPresetCount: typeof m.resolutionPresetCount === 'function',
    hasResolutionScaleModeActive: typeof m.resolutionScaleModeActive === 'function'
  },
  constants: {
    classId: m.CLASS_ID,
    eventName: m.EVENT_NAME
  },
  estimates: cases.map(([snapshot, nodeId]) => m.estimateRuns(snapshot, nodeId)),
  estimateReadouts: cases.map(([snapshot, nodeId]) => m.formatReadout(m.estimateRuns(snapshot, nodeId))),
  readouts: %(readout_inputs)s.map((est) => m.formatReadout(est)),
  iteratorValues: [
    m.iteratorValueCount(0, 1, 0.1),
    m.iteratorValueCount(0, 1, 0.5),
    m.iteratorValueCount(0.5, 0.5, 0.1),
    m.iteratorValueCount(0, 1, 0),
    m.iteratorValueCount(1, 0, 0.1),
    m.iteratorValueCount(0, 0.5, 0.2),
    m.iteratorValueCount(0, 2.5, 1),
    m.iteratorValueCount(-1.35, -0.1, 0.1),
    m.iteratorValueCount(-1.04, 0.01, 0.1)
  ],
  pickerCounts: %(picker_inputs)s.map((raw) => m.pickerEnabledRowCount(raw)),
  resolutionPresetCounts: %(resolution_preset_inputs)s.map((raw) => m.resolutionPresetCount(raw)),
  resolutionScaleModes: %(resolution_scale_inputs)s.map(
    ([mult, inputs]) => m.resolutionScaleModeActive(mult, inputs === null ? undefined : inputs)
  ),
  notebookPinnedCounts: %(notebook_pinned_inputs)s.map((raw) => m.notebookPinnedCount(raw))
}

process.stdout.write(JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def cross_sweep_api(tmp_path_factory: pytest.TempPathFactory) -> dict:
    """Runs the probe against the REAL cross_sweep.js in a served-layout tmp
    dir (see module docstring) and returns its JSON output."""
    layout = tmp_path_factory.mktemp("web_root")

    module_dir = layout / "extensions" / "comfyui-epsnodes" / "eps_image"
    module_dir.mkdir(parents=True)
    shutil.copyfile(CROSS_SWEEP_JS, module_dir / "cross_sweep.js")
    # its shared logger/toast (`loggerFor`, `showToast`) live in lora_library/api.js,
    # `nodeClassOf` in lora_library/panel_helpers.js
    helpers_dir = layout / "extensions" / "comfyui-epsnodes" / "lora_library"
    helpers_dir.mkdir(parents=True)
    for name in ("api.js", "version.js", "panel_helpers.js"):
        shutil.copyfile(REPO_ROOT / "web" / "lora_library" / name, helpers_dir / name)

    # cross_sweep.js's two imports -- `../../../scripts/api.js` and
    # `../../../scripts/app.js` -- stubbed exactly as test_picker_js.py
    # stubs them. Only the pure helpers run here, so no-op stubs suffice;
    # the relative DEPTH is the load-bearing part.
    scripts = layout / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    (scripts / "api.js").write_text(
        "export const api = { fetchApi: () => {}, addEventListener: () => {} }\n",
        encoding="utf-8",
    )
    (scripts / "app.js").write_text("export const app = {}\n", encoding="utf-8")

    probe = layout / "probe.mjs"
    probe.write_text(
        PROBE_JS
        % {
            "estimate_inputs": json.dumps(
                [[snapshot, node_id] for _, snapshot, node_id, _ in ESTIMATE_CASES]
            ),
            "readout_inputs": json.dumps([est for est, _ in READOUT_CASES]),
            "picker_inputs": json.dumps([raw for _, raw, _ in PICKER_CASES]),
            "resolution_preset_inputs": json.dumps(
                [raw for _, raw, _ in RESOLUTION_PRESET_CASES]
            ),
            "resolution_scale_inputs": json.dumps(
                [[mult, inputs] for _, mult, inputs, _ in RESOLUTION_SCALE_MODE_CASES]
            ),
            "notebook_pinned_inputs": json.dumps([raw for _, raw, _ in NOTEBOOK_PINNED_CASES]),
        },
        encoding="utf-8",
    )

    result = subprocess.run(
        [NODE, str(probe)], capture_output=True, encoding="utf-8", timeout=60, cwd=layout
    )
    assert result.returncode == 0, f"probe failed:\n{result.stderr}"
    return json.loads(result.stdout)


@pytest.fixture(scope="module")
def source() -> str:
    """Raw text of cross_sweep.js -- for SOURCE-STRUCTURE assertions about
    code that only runs against a real litegraph node and a real DOM (the
    class gate, the DOM widget's serialize flags, the redraw-driven
    throttle, the toast listener) -- test_picker_js.py's identical
    convention."""
    return CROSS_SWEEP_JS.read_text(encoding="utf-8")


def _function_body(source_text: str, signature: str) -> str:
    """The body of a top-level ``function <signature> {`` declaration (an
    `export` prefix, if any, is not part of *signature*), up to its closing
    brace at column 0 -- test_picker_js.py's identical helper."""
    start_match = re.search(re.escape(f"function {signature} {{") + r"\n", source_text)
    assert start_match, f"function {signature} {{ not found"
    start = start_match.end()
    end_match = re.search(r"\n\}\n", source_text[start:])
    assert end_match, f"function {signature}'s closing brace not found"
    return source_text[start : start + end_match.start()]


# ------------------------------------------------------------- parses / exports


def test_cross_sweep_js_parses() -> None:
    """`node --check` -- the file must at minimum be valid ES module syntax."""
    result = subprocess.run(
        [NODE, "--check", str(CROSS_SWEEP_JS)], capture_output=True, encoding="utf-8", timeout=60
    )
    assert result.returncode == 0, result.stderr


def test_module_exports_the_hooks_and_pure_helpers(cross_sweep_api: dict) -> None:
    """web/eps_image.js consumes init()/attach(); the pure estimator and its
    per-source counters are the seams this file's own probe drives."""
    assert cross_sweep_api["exports"] == {
        "hasInit": True,
        "hasAttach": True,
        "hasEstimateRuns": True,
        "hasFormatReadout": True,
        "hasSnapshotFromGraph": True,
        "hasSwitcherEnabledCount": True,
        "hasCheckpointSelectionCount": True,
        "hasNotebookEntryCount": True,
        "hasNotebookPinnedCount": True,
        "hasPickerEnabledRowCount": True,
        "hasIteratorValueCount": True,
        "hasResolutionPresetCount": True,
        "hasResolutionScaleModeActive": True,
    }


def test_class_id_and_event_name_constants(cross_sweep_api: dict) -> None:
    """Pins the exact §6.10 contract shared with the backend: the frozen
    class id and the run()-side send_sync event name -- a typo on either
    side fails loudly instead of silently never toasting."""
    constants = cross_sweep_api["constants"]
    assert constants["classId"] == "EPSCrossSweep"
    assert constants["eventName"] == "eps-run-multiplier-count"


def test_event_name_appears_verbatim_in_both_layers(source: str) -> None:
    """The string must match nodes_cross_sweep.py's send_sync exactly."""
    assert "'eps-run-multiplier-count'" in source
    backend = (REPO_ROOT / "eps_image" / "nodes_cross_sweep.py").read_text(encoding="utf-8")
    assert '"eps-run-multiplier-count"' in backend


# ------------------------------------------------------------------ estimator


def test_estimate_runs_case_table(cross_sweep_api: dict) -> None:
    """The §6.10 estimator over snapshot fixtures -- the owner's exact
    4-model x 2-VAE shape in both sweep modes, every per-source count rule,
    the chained-multiplier recursion, the cycle guard, both early error
    paints, and the round-2 BLOCKED/EMPTY PROPAGATION repros (known-zero
    collapse vs the statically-all-off lazy-skip exemption, the blocked
    `name` member, the per-lora unknowable-stack floor, the dead-output
    paint, and zero-collapse suppressing the conflict error)."""
    pairs = zip(ESTIMATE_CASES, cross_sweep_api["estimates"], strict=True)
    for (name, _snapshot, _node_id, expected), got in pairs:
        for key, want in expected.items():
            if key == "error_contains":
                assert got["error"], f"{name}: expected an error, got {got!r}"
                for fragment in want:
                    assert fragment in got["error"], (
                        f"{name}: error {got['error']!r} lacks {fragment!r}"
                    )
            elif key == "unknowns":
                assert sorted(got["unknowns"]) == sorted(want), f"{name}: {got!r}"
            else:
                assert got[key] == want, f"{name}: {key} -> {got!r}, wanted {expected!r}"


def test_all_off_readout_says_nothing_about_the_absent_input(cross_sweep_api: dict) -> None:
    """2026-11-05: an all-off switcher on a LAZY input is simply not an axis --
    the readout is byte-identical to the one for that input unwired, and
    never names it as empty/blocked."""
    names = [name for name, *_ in ESTIMATE_CASES]
    readouts = dict(zip(names, cross_sweep_api["estimateReadouts"], strict=True))
    for name in (
        "all_off_image_switcher_on_image_reads_as_unwired_text_only",
        "all_off_switcher_images_and_masks_both_read_as_unwired",
        "empty_checkpoint_switcher_on_model_clip_vae_reads_as_unwired",
        "all_off_model_switcher_on_model_reads_as_no_sweep",
    ):
        assert readouts[name] == {"text": "Runs: 2 — 1 sweep step × 2 pairs", "cls": ""}, name


def test_all_off_marker_is_set_once_and_read_only_by_lazy_consumers(source: str) -> None:
    """The `allOff` marker is born in ONE place (sourceCount's statically-
    empty check, before every branch) and is consumed ONLY through the
    lazy helpers -- the non-lazy members keep the plain collapse."""
    assert source.count("srcId: id, allOff: true }") == 1
    assert "return src?.allOff ? null : src" in source
    assert (
        "export const MULTIPLIER_LAZY_INPUTS = new Set(['model', 'model_low', 'clip', 'vae', "
        "'image', 'mask'])" in source
    )
    body = _function_body(source, "sourceCount(snapshot, link, path)")
    assert body.index("sourceIsStaticallyEmpty(snapshot, node)") < body.index(
        "const prefix = SWITCHER_PREFIXES[type]"
    )


def test_estimator_never_hangs_on_a_cycle(cross_sweep_api: dict) -> None:
    """The probe FINISHING is itself the cycle-guard proof (two multipliers
    feeding each other would otherwise recurse forever); the degraded
    result must be the honest `≥` floor, never a confident number."""
    by_name = {
        name: got
        for (name, _s, _n, _e), got in zip(
            ESTIMATE_CASES, cross_sweep_api["estimates"], strict=True
        )
    }
    cyclic = by_name["multiplier_cycle_guard_degrades_to_at_least_never_hangs"]
    assert cyclic["atLeast"] is True
    assert cyclic["error"] is None


def test_iterator_value_count_mirrors_step_values(cross_sweep_api: dict) -> None:
    """nodes_sweep.py `_step_values` parity: inclusive endpoints (0..1 by
    0.1 = 11), the degenerate single-value collapses, and -- the last four
    cases -- Python round()'s round-half-to-EVEN on an exactly-halfway
    quotient, where Math.round's half-up would say one MORE step:
    (0,0.5,0.2) and (0,2.5,1) quotient 2.5 -> 2 (3 values, not 4);
    (-1.35,-0.1,0.1) quotient 12.5 -> 12 (13, not 14); (-1.04,0.01,0.1)
    quotient 10.5 -> 10 (11, not 12). Bit-identical because JS and Python
    share IEEE-754 doubles."""
    assert cross_sweep_api["iteratorValues"] == [11, 3, 1, 1, 1, 3, 3, 13, 11]


def test_picker_enabled_row_count_matches_parse_selection(cross_sweep_api: dict) -> None:
    """nodes_picker.py `_parse_selection` parity on hostile JSON -- see
    PICKER_CASES' own comment for the exact rules (Python-truthiness `on`,
    row-skipping coercion failures, raw-string dedupe)."""
    pairs = zip(PICKER_CASES, cross_sweep_api["pickerCounts"], strict=True)
    for (name, raw, expected), got in pairs:
        assert got == expected, (
            f"{name}: pickerEnabledRowCount({raw!r}) -> {got!r}, wanted {expected!r}"
        )


def test_resolution_preset_count_mirrors_parse_preset_names(cross_sweep_api: dict) -> None:
    """v0.67.1: the Resolution branch's K factor must match
    nodes_resolution.py `_parse_preset_names` exactly -- including NOT
    deduping (the UI never writes duplicates, but the backend would run
    them twice, so the estimate must too)."""
    for (name, _raw, expected), got in zip(
        RESOLUTION_PRESET_CASES, cross_sweep_api["resolutionPresetCounts"], strict=True
    ):
        assert got == expected, f"{name}: got {got!r}, wanted {expected!r}"


def test_resolution_scale_mode_active_mirrors_resolve(cross_sweep_api: dict) -> None:
    """v0.101.0: the K factor is 1 exactly when nodes_resolution.py's
    resolve() drops the presets -- multiplier > 0 AND an image wired to
    `image` or any `image_N`."""
    for (name, _mult, _inputs, expected), got in zip(
        RESOLUTION_SCALE_MODE_CASES, cross_sweep_api["resolutionScaleModes"], strict=True
    ):
        assert got == expected, f"{name}: got {got!r}, wanted {expected!r}"


def test_notebook_pinned_count_mirrors_parse_pinned(cross_sweep_api: dict) -> None:
    """Provenance M3: `notebookPinnedCount(raw)` -> the pin's named-entry
    count, or null for anything that is not a valid pin (so the Notebook
    branch falls back to `notebookEntryCount(entry)`); the acceptance rule
    is notebook.js `parsePinned`'s, kept in sync by hand."""
    for (name, _raw, expected), got in zip(
        NOTEBOOK_PINNED_CASES, cross_sweep_api["notebookPinnedCounts"], strict=True
    ):
        assert got == expected, f"{name}: got {got!r}, wanted {expected!r}"


def test_notebook_branch_prefers_the_pin_over_the_live_lines(source: str) -> None:
    """Structural pin for the M3 Notebook branch: the pinned count wins when
    present, the live `entry` line count otherwise, and the zero-lines
    queue-fail paint stays downstream of that choice."""
    body = _function_body(source, "sourceCount(snapshot, link, path)")
    branch = body.split("if (type === 'LoraLibraryNotebook') {", 1)[1]
    branch = branch.split("\n  if (type === ", 1)[0]
    assert "const pinnedLines = notebookPinnedCount(node.widgets?.pinned)" in branch
    assert "const lines = pinnedLines ?? notebookEntryCount(node.widgets?.entry)" in branch
    assert branch.index("notebookPinnedCount(") < branch.index("if (lines === 0) {")


def test_resolution_branch_is_mapped_not_flattened(source: str) -> None:
    """v0.67.1 structural pins: the Resolution branch maps over its longest
    list input (max, not sum -- nodes_resolution.py has no INPUT_IS_LIST),
    multiplies by max(1, presets), and treats an image-typed output with
    its backing image input unwired as the known-zero family (the
    per-run `_resized(None)` blocker)."""
    body = _function_body(source, "sourceCount(snapshot, link, path)")
    assert "if (type === 'EPSResolution') {" in body
    branch = body.split("if (type === 'EPSResolution') {", 1)[1]
    branch = branch.split("if (CORE_SINGLE_CLASSES.has(type))", 1)[0]
    assert "mapLen = Math.max(mapLen, inner.count)" in branch
    assert "Math.max(1, resolutionPresetCount(node.widgets?.presets))" in branch
    # v0.101.0: the scale mode short-circuits the preset factor to 1.
    # 2026-11-05: scale mode reads only the inputs that survived the lazy
    # skip (an all-off switcher on `image` is unwired -> presets fan out).
    assert (
        "const scaleMode = resolutionScaleModeActive(node.widgets?.scale_multiplier, liveInputs)"
        in branch
    )
    assert "const presets = scaleMode ? 1 : Math.max(1, resolutionPresetCount(" in branch
    assert "slot <= 1 ? 'image' : slot >= 6 ? `image_${slot - 4}` : null" in branch
    assert "return { count: 0, atLeast: false, srcId: id }" in branch


def test_list_flags_are_fetched_once_and_injected_by_the_adapter(source: str) -> None:
    """v0.68.0: init() kicks off ONE fetch of the pack's `/eps/list_flags`;
    the adapter injects each class's flags onto the snapshot entry; the
    generic branch keys off exactly those two fields, and a late answer
    recomputes every graph (root + subgraphs)."""
    assert "export const LIST_FLAGS_ROUTE = '/eps/list_flags'" in source
    init = _function_body(source, "init()")
    assert "loadListFlags()" in init
    loader = _function_body(source, "loadListFlags()")
    assert "api.fetchApi(LIST_FLAGS_ROUTE)" in loader
    assert "recomputeEveryGraph()" in loader
    adapter = _function_body(source, "snapshotFromGraph(graph)")
    assert "const flags = listFlags?.get(classType)" in adapter
    assert "entry.inputIsList = flags.inputIsList" in adapter
    assert "entry.outputIsList = flags.outputIsList" in adapter
    body = _function_body(source, "sourceCount(snapshot, link, path)")
    assert "const flagsKnown = typeof node.inputIsList === 'boolean' && typeof slotIsList === 'boolean'" in body
    assert "if (flagsKnown && node.inputIsList && !slotIsList) {" in body
    assert "if (CORE_SINGLE_CLASSES.has(type) || (flagsKnown && !node.inputIsList && !slotIsList)) {" in body


def test_format_readout_cases(cross_sweep_api: dict) -> None:
    """Byte-exact pins for the readout line's states (plain / `≥` with the
    unknowable input named / error / nothing-to-run, both unnamed and with
    the round-2 empty/blocked input named) plus singulars."""
    pairs = zip(READOUT_CASES, cross_sweep_api["readouts"], strict=True)
    for (est, expected), got in pairs:
        assert got == expected, f"formatReadout({est!r}) -> {got!r}, wanted {expected!r}"


# ------------------------------------------------------------- toast listener


def test_toast_listener_is_wired_once_through_the_api_event(source: str) -> None:
    """§6.10 layer 2: ONE module-scope api.addEventListener on the backend
    event, guarded against double init (image_grid.js's install-once
    idiom), toasting through the pack's established surface."""
    body = _function_body(source, "init()")
    assert "if (countListenerInstalled) return" in body
    assert "countListenerInstalled = true" in body
    assert "api.addEventListener(EVENT_NAME" in body
    assert "showToast('info', summary," in source


def test_toast_message_is_the_contract_string(source: str) -> None:
    """"EPS Run Multiplier: <total> run(s) (<steps> sweep step(s) x <pairs>
    pair(s))" -- the §6.10 toast wording, total/steps/pairs from the event
    payload, gated on all three being real numbers."""
    body = _function_body(source, "init()")
    expected = (
        "`${NODE_TITLE}: ${total} run(s) "
        "(${steps} sweep step(s) × ${pairs} pair(s))`"
    )
    assert expected in body
    assert "Number.isFinite" in body
    assert "const NODE_TITLE = 'EPS Run Multiplier'" in source


# --------------------------------------------------------- readout DOM widget


def test_attach_gates_on_the_exact_class_id(source: str) -> None:
    body = _function_body(source, "attach(node)")
    assert "if (nodeClassOf(node) !== CLASS_ID) return" in body
    assert "export const CLASS_ID = 'EPSCrossSweep'" in source


def test_attach_guards_against_a_double_nodecreated(source: str) -> None:
    body = _function_body(source, "attach(node)")
    assert "if (attachedNodes.has(node)) return" in body
    assert "attachedNodes.add(node)" in body


def test_readout_widget_is_display_only_with_both_serialize_flags(source: str) -> None:
    """picker.js attachDomWidget's exact two-flag block: options.serialize
    excludes the API prompt, widget.serialize + serializeValue exclude the
    workflow JSON -- nothing may enter the file (§8: a serialized value
    would positionally shift widgets_values on downgrade)."""
    body = _function_body(source, "attach(node)")
    assert "serialize: false" in body
    assert "domWidget.serialize = false" in body
    assert "domWidget.serializeValue = () => undefined" in body


def test_readout_classes_are_the_contract_classes(source: str) -> None:
    assert "eps-rc-line" in source
    assert ".eps-rc-warn" in source
    assert ".eps-rc-error" in source


# ------------------------------------------------ refresh idiom (§6.3 / §7.5)


def test_all_three_refresh_triggers_share_the_wrapped_throttle(source: str) -> None:
    """§6.3's controller idiom, Vue-aware: onDrawForeground NEVER fires
    under the Vue renderer (project rule: no canvas drawing there), so the
    recompute rides THREE chained triggers -- the onDrawForeground wrap as
    the litegraph catch-all, plus onConnectionsChange and the two mode
    widgets' callbacks, which exist in BOTH renderers -- all through the
    SAME chainHook -> maybeRecompute throttle. No polling loop."""
    body = _function_body(source, "attach(node)")
    assert "const onTrigger = () => maybeRecompute(state)" in body
    assert "chainHook(node, 'onDrawForeground', onTrigger, hookOptions)" in body
    assert "chainHook(node, 'onConnectionsChange', onTrigger, hookOptions)" in body
    # v0.67.0: solo_run joined the widget-callback triggers (a token
    # paste changes the count with no rewire, same as a mode flip).
    assert "for (const name of ['pair_mode', 'sweep_mode', 'solo_run'])" in body
    assert "chainHook(widget, 'callback', onTrigger, hookOptions)" in body


def test_trigger_wrapper_chains_originals_and_never_throws(source: str) -> None:
    """The triggers must WRAP, never replace: the original hook or widget
    callback (possibly undefined) runs first with its own this/arguments, its
    return value passes through, and the recompute is caught so it can never
    throw out of a draw or a callback. That contract is chainHook's
    (tests/test_chain_hook_js.py); here: every trigger goes through it, the
    old private wrapper is gone, and the warn names the recompute."""
    assert "wrapWithRecompute" not in source
    body = _function_body(source, "attach(node)")
    assert "label: 'run-count recompute'" in body
    assert "warn," in body


@pytest.mark.skipif(NODE is None, reason="node not installed")
def test_throttle_never_drops_the_last_change(source: str) -> None:
    """A burst recomputes at once and once more at the end of the interval, so
    the readout ends on the LAST state. Dropping the late trigger left the old
    count on the node until the next redraw (seen live 2026-12-22)."""
    interval = re.search(r"^const READOUT_MIN_INTERVAL_MS = .*$", source, re.M).group(0)
    body = _function_body(source, "maybeRecompute(state)")
    script = """
let now = 10000
const timers = []
Date.now = () => now
globalThis.setTimeout = (fn, ms) => timers.push({ fn, at: now + ms })
const warn = () => {}
let live = 0
const shown = []
const recompute = () => shown.push([now, live])
INTERVAL
function maybeRecompute(state) {
BODY
}
const state = { lastStamp: 0, trailingTimer: null }
live = 1; maybeRecompute(state)
now += 20; live = 2; maybeRecompute(state)
now += 20; live = 3; maybeRecompute(state)
const pending = timers.length
now = timers[0].at; timers.shift().fn()
now += 5000; live = 4; maybeRecompute(state)
console.log(JSON.stringify({ shown, pending, left: timers.length }))
""".replace("INTERVAL", interval).replace("BODY", body)
    done = subprocess.run(
        [NODE, "--input-type=module", "-e", script],
        capture_output=True, text=True, encoding="utf-8", timeout=60, check=True,
    )
    result = json.loads(done.stdout)
    assert result["shown"] == [[10000, 1], [10500, 3], [15500, 4]]
    assert (result["pending"], result["left"]) == (1, 0)


def test_no_window_listeners_and_no_interval_timers(source: str) -> None:
    """§7.5 (window listeners) and §6.10's "no polling timers of its own"
    -- neither may appear even once. setTimeout appears exactly THREE
    times, all DEFERRALS, not polling timers: the one-shot post-add recompute
    (at nodeCreated the node has no id yet, and the Vue renderer never
    self-heals via a redraw -- 2026-08-14), the per-tick coalescer for the
    graph-change watch (v0.63.2), and the throttle's one trailing pass."""
    assert "window.addEventListener" not in source
    assert "setInterval" not in source
    assert source.count("setTimeout(") == 3
    attach = _function_body(source, "attach(node)")
    assert "setTimeout(() => {" in attach  # the documented post-add deferral
    coalescer = _function_body(source, "scheduleGraphRecompute(graph)")
    assert "graph.__epsRcRefreshQueued" in coalescer


def test_recompute_repaints_only_on_change(source: str) -> None:
    """A busy canvas redraws constantly; identical text must not thrash the
    DOM."""
    body = _function_body(source, "recompute(state)")
    assert "if (view.text === state.lastText && view.cls === state.lastCls) {" in body
    assert "estimateRuns(snapshotFromGraph(graph), String(state.node.id))" in body


def test_adapter_injects_the_live_image_grid_count(source: str) -> None:
    """The one live-only fact: the estimator stays snapshot-pure while the
    adapter reads the litegraph node's own imgs length (§6.10: Emit's
    buffer count is server state, not graph state)."""
    body = _function_body(source, "snapshotFromGraph(graph)")
    assert "Number.isFinite(node.imgs?.length)" in body
    assert "entry.imageGridCount = node.imgs.length" in body


# ----------------------------------------------------------- extension entry


def test_entry_file_wires_init_and_attach(source: str) -> None:
    """The eps_image.js hookup this readout ships with -- the import, the
    init() call, and the safely() attach inside nodeCreated, in the entry
    file's own style."""
    entry = ENTRY_JS.read_text(encoding="utf-8")
    assert "import * as crossSweep from './eps_image/cross_sweep.js'" in entry
    assert "safely('crossSweep.init', () => crossSweep.init?.())" in entry
    assert "safely('crossSweep.attach', () => crossSweep.attach?.(node))" in entry


def test_readout_sizes_itself_the_compact_standalone_way(source: str) -> None:
    """Owner report 2026-08-09 ("cropped ... about 1/3 the space it needs
    so it's not legible"): a COMPACT STANDALONE addDOMWidget is not sized
    by getMinHeight/getMaxHeight alone -- the row collapses to ~7px and
    clips the text. The cprb v0.5.0 root-cause and its exact fix: size
    through computeSize + computedHeight + an explicit element height.
    (The picker/notebook panels never hit this because they are FILL
    widgets riding the node's spare height.)"""
    body = _function_body(source, "attach(node)")
    assert "root.style.height = `${READOUT_HEIGHT}px`" in body
    # v0.61.3 (owner report 2026-08-14, "still cropped"): every height
    # REPORTED to litegraph budgets the overlay's 2*margin, because the
    # visible box is `computedHeight - margin*2` (DomWidgets.vue) -- the
    # bare text height left a 6px window. The element keeps the text half.
    assert "state.outerHeight = READOUT_HEIGHT + 2 * margin" in body
    assert "domWidget.computeSize = (width) => [width, state.outerHeight]" in body
    assert "domWidget.computedHeight = state.outerHeight" in body
    # The belt-and-braces hints stay for renderers that DO honor them.
    assert "getMinHeight: () => state.outerHeight" in body


def test_readout_wraps_and_grows_to_fit_long_messages(source: str) -> None:
    """Owner report 2026-08-14: long floor/error messages must be readable,
    not ellipsized -- the line wraps and sizeToContent grows the box (and
    the node) to fit, capped at READOUT_MAX_HEIGHT, never acting on a 0
    measurement (the §7.5 frozen-RAF artifact)."""
    assert "white-space: normal; overflow-wrap: anywhere;" in source
    assert "text-overflow" not in source
    body = _function_body(source, "sizeToContent(state)")
    # 0-height = hidden/between-frames; 0-WIDTH = pre-layout, where every
    # character wraps and scrollHeight reads hundreds of px -- neither may
    # be trusted, and the skipped pass retries via needsMeasure.
    assert "if (!scrollH || !lineEl.clientWidth) {" in body
    assert "state.needsMeasure = true" in body
    recompute_body = _function_body(source, "recompute(state)")
    # ...and a stale-WIDTH measurement re-sizes too: wrapping depends on
    # width, so a pass taken mid-layout (or before a node resize) must be
    # redone once the width settles.
    assert (
        "if (state.needsMeasure || state.lineEl.clientWidth !== state.lastMeasuredWidth)"
        in recompute_body
    )
    assert "state.lastMeasuredWidth = lineEl.clientWidth" in body
    assert "Math.min(scrollH + 6, READOUT_MAX_HEIGHT)" in body
    assert "if (needed === state.textHeight) return" in body
    # v0.87.5 tab-switch audit: the delta write is now gated on
    # `wasBaselined` (test_readout_size_never_double_counts_across_a_rebuild
    # below covers WHY) -- the growth math itself is otherwise unchanged.
    assert (
        "const target = wasBaselined ? node.size[1] + (state.outerHeight - previousOuter)"
        " : node.size[1]" in body
    )
    assert "Math.max(target, floor)" in body
    assert "sizeToContent(state)" in _function_body(source, "recompute(state)")


def test_readout_size_never_double_counts_across_a_rebuild(source: str) -> None:
    """Tab-switch audit (2026-08-31), reproduced live on the rig: a Run
    Multiplier showing a wrapped (grown) readout got a LITTLE TALLER on
    every round-trip through another workflow tab, never shrinking back.

    Root cause: `attach()` builds a brand-new `state` on every rebuild (tab
    switch, undo/redo, a plain reload), reseeded to READOUT_HEIGHT --
    `sizeToContent`'s delta math (`node.size[1] + (state.outerHeight -
    previousOuter)`) then diffed the CURRENT (correctly wrapped) message
    against that fresh default instead of against what `node.size` already
    accounted for post-restore, adding the readout's own height on TOP of a
    size that already included it. `state.heightBaselined` (seeded `false`
    in attach()'s state literal) closes this: the first size-changing pass
    for a given `state` only ever floors (`node.size[1]` unmodified, just
    maxed against `computeSize()`), never subtracts/adds a delta it has no
    way to know is accurate; only a LATER pass -- once `state.textHeight`
    reflects a change this function itself made -- resumes the ordinary
    grow/shrink-back delta."""
    attach_body = _function_body(source, "attach(node)")
    assert "heightBaselined: false" in attach_body, (
        "state must start un-baselined so the first post-rebuild pass floors "
        "instead of trusting a stale delta"
    )
    body = _function_body(source, "sizeToContent(state)")
    assert "const wasBaselined = state.heightBaselined" in body
    assert "state.heightBaselined = true" in body
    # The un-baselined branch must floor via node.size[1] alone -- no delta.
    assert re.search(r"wasBaselined\s*\?\s*node\.size\[1\]\s*\+.*?:\s*node\.size\[1\]", body), (
        "the un-baselined branch must fall back to node.size[1] with no delta"
    )
    # Establishing the baseline must happen strictly BEFORE state.textHeight
    # is overwritten -- reading `wasBaselined` after that line would always
    # see the value this same pass just set.
    read_at = body.index("const wasBaselined = state.heightBaselined")
    overwrite_at = body.index("state.textHeight = needed")
    assert read_at < overwrite_at, "wasBaselined must be captured before textHeight moves"


def test_run_count_refreshes_on_graph_changes_not_only_draws(source: str) -> None:
    """The count depends on the WHOLE upstream graph, but every other
    trigger fires only for this node's OWN edits -- and the Vue renderer
    never calls onDrawForeground (§7.5). EPSCrossSweep is deliberately NOT
    in eps_image.js's VUE_AFFECTED_CLASSES, so "works under Vue" is a
    promise this file has to keep: deleting an upstream loader must not
    leave a stale number behind."""
    assert "function installGraphNodeWatch(graph)" in source
    watch = _function_body(source, "installGraphNodeWatch(graph)")
    assert "graph.__epsRcNodeWatch" in watch, "per-graph record of the installed wrappers"
    assert "'onNodeAdded', 'onNodeRemoved', 'onAfterChange'" in watch
    assert "chainHook(graph, hook," in watch, "chained, never replaced"
    # State hangs off the node, so a deleted node takes its state with it.
    assert "node.__epsRcState = state" in source
    assert "installGraphNodeWatch(node.graph || app.graph)" in source
    # v0.68.1: NOT a one-shot boolean. Core's useGraphNodeManager cleanup and
    # installErrorClearingHooks disposer (1.48.7 source maps) RESTORE
    # graph.onNodeAdded/onNodeRemoved to the values captured at THEIR
    # install on every subgraph enter/exit -- dropping a later wrapper -- so
    # the installed wrapper is stored per hook and re-verified on every call
    # (re-wrapping the CURRENT value when it is no longer ours), a surviving
    # older wrapper of ours is adopted (bounded chain), and the graph is the
    # closure's, not `this` (a core wrapper may chain to us receiver-less).
    assert "graph.__epsRcNodeWatch = true" not in source, "the one-shot flag is gone"
    assert "if (current && current === stored[hook]) continue" in watch
    assert "if (current && current.__epsRcNodeWatch) {" in watch
    assert "const wrapper = graph[hook]" in watch
    assert "wrapper.__epsRcNodeWatch = true" in watch
    assert "scheduleGraphRecompute(graph)" in watch
    assert "scheduleGraphRecompute(this)" not in watch
    # ...re-verified from every recompute pass, which is also what arms a
    # SUBGRAPH's own graph: node.graph is null at nodeCreated (attach falls
    # back to app.graph, the root) and the deferred first recompute sees it.
    recompute = _function_body(source, "recompute(state)")
    assert "installGraphNodeWatch(graph)" in recompute
    assert recompute.index("installGraphNodeWatch(graph)") < recompute.index(
        "estimateRuns(snapshotFromGraph(graph)"
    )


def test_mask_is_a_consumed_member_welded_to_image_in_the_estimator(source: str) -> None:
    """§6.4 masks: `mask` is counted like `name` -- a consumed input that
    propagates zero/blocked/atLeast/error into the node and floors the
    total -- but it never enters the sweep-member loop or the pair math
    (it is never an axis); the chained dead-output guard covers slot 9;
    and the Image Switcher's slot 1 reads as known-blocked while
    `pass_masks` is off, mirroring the backend's one-blocker output."""
    assert "9: 'mask'" in source
    assert "const maskSrc = countMember('mask')" in source
    assert "if (maskSrc?.atLeast) unknowns.add('mask')" in source
    assert "mask: maskSrc" in source
    assert "Boolean(maskSrc?.atLeast)" in source
    # never a sweep member, never in the pair math
    assert "for (const name of ['model', 'model_low', 'clip', 'label', 'vae'])" in source
    assert "pairs = imageSrc.count * textSrc.count" in source
    assert "maskSrc.count *" not in source
    # the two early paints, inside the zero-collapse-first block
    body = _function_body(source, "estimateInner(snapshot, nodeId, path)")
    zero_block = body.index("if (zeroNames.length === 0) {")
    assert zero_block < body.index("'mask is wired but image is not — the queue will fail'")
    assert zero_block < body.index("maskSrc.count !== imageSrc.count")
    pairing_paint = body.index("maskSrc.count !== imageSrc.count")
    assert pairing_paint < body.index("// Steps -- run()'s exact ladder")
    # the switcher branch's gate read mirrors nodes_switcher.py `_flag_is_on`
    assert "function passMasksOn(raw)" in source
    count = _function_body(source, "sourceCount(snapshot, link, path)")
    assert "(resolved.slot ?? 0) === 1 && !passMasksOn(node.widgets?.pass_masks)" in count


def test_model_low_is_a_welded_axis_member_in_the_estimator(source: str) -> None:
    """v0.66.0 WAN pairing: model_low participates in zero-collapse, the
    aligned agreement check, and the axis length -- and NEVER adds an axis
    of its own, so the readout's counts stay exactly what they were.
    Backend wired_sweep parity, which the referee rounds taught us to keep
    exact."""
    assert "for (const name of ['model', 'model_low', 'clip', 'label', 'vae'])" in source
    assert "for (const name of ['model', 'model_low', 'clip', 'label'])" in source
    assert "7: 'model_low'" in source  # chained dead-output guard covers the new tail


def test_estimator_defaults_missing_modes_to_multiply(source: str) -> None:
    """v0.66.1 backend parity: run()'s python defaults are multiply, so a
    snapshot with no stored mode value must read as multiply too -- the
    referee lesson: estimator and backend must never disagree."""
    assert "const pairMultiply = (widgets.pair_mode ?? 'multiply') === 'multiply'" in source
    assert "const sweepMultiply = (widgets.sweep_mode ?? 'multiply') === 'multiply'" in source


def test_mode_combos_hidden_behind_a_property(source: str) -> None:
    """v0.66.1 (owner): both mode combos hidden by default, revealed by the
    'Show mode options' node property. BOTH hide flags per §7.5 (canvas
    reads widget.hidden, Vue reads options.hidden); the widgets stay in
    node.widgets so §8's positional widgets_values contract is untouched."""
    assert "const PROP_SHOW_MODES = 'Show mode options'" in source
    body = _function_body(source, "applyModeVisibility(node)")
    assert "widget.hidden = hidden" in body
    assert "widget.options = { ...(widget.options || {}), hidden }" in body
    wire = _function_body(source, "wireModeVisibility(node)")
    assert "node.addProperty(PROP_SHOW_MODES, false, 'boolean')" in wire
    assert "applyModeVisibility(node)" in wire  # apply-once at attach
    assert "wireModeVisibility(node)" in _function_body(source, "attach(node)")
