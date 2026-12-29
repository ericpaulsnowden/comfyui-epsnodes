"""Frontend tests for the EPS Number Controller frontend (FORMAT.md proposed
section 6.17).

``web/eps_image/number_controller.js`` factors its values-map/row-count/
type-adoption contract into PURE exported functions (`parseValues`,
`serializeValues`, `slotCarriesContent`, `computeVisibleRowCount`,
`labelForSlot`, `parseNumericInput`, `roundHalfAwayFromZero`,
`displayValueFor`, `isAllowedType`, `resolveAdoptedType`, `jsonTypeFor`,
`typeBadgeFor`, `isOutputConnected`, `slotName`/`parseSlotNumber`, and, for
the 2026-10-25 BOOLEAN rows, `snapToBoolean`, `parseBooleanInput`,
`kindsOfType`, `wouldMixKinds`, `mixRefusalMessage`, `stateTextFor`,
`storedJsonType`, `tooltipForValue`) precisely
so this file can drive them under Node without a litegraph node stub --
``tests/test_distributor_js.py``'s exact convention (that file's own
docstring explains the served-layout mirroring this fixture copies).

The DOM/closure-bound machinery (row-element diffing, the focus-guarded
repaint, the litegraph hook chaining) has no browser harness in this repo,
so most of it is pinned via SOURCE-TEXT assertions --
``test_frame_saver_paste_js.py``'s established convention for that class of
code, restated by ``test_distributor_js.py``'s own "source structure"
section.

**One exception, by explicit instruction:** the re-render law (a tab
switch/undo/redo/workflow-reload tears down and rebuilds every node's DOM
widget -- FORMAT.md's owner rule, "Just switching between workflows
shouldn't ever reset anything in our nodes") is verified with an ACTUAL
Node-level simulation, not just a source pin, since it is the exact bug
class v0.87.3 shipped a fix for elsewhere in this pack. This repo has no
jsdom dependency, so the probe script below builds the handful of DOM/
litegraph primitives `number_controller.js` actually touches
(`document.createElement`, element `.value`/`.className`/event listeners,
`document.activeElement`, a fake litegraph node with `addOutput`/
`removeOutput`/`addDOMWidget`) itself, then drives the REAL, unmodified
`attach()` export against it end to end -- no new export was added to make
this possible; the DOM tree handed to `addDOMWidget` is intercepted by the
fake and walked directly. See `test_rebuild_then_repaint_preserves_a_mid_edit_field`.

**BOOLEAN rows (owner ask 2026-10-25).** The probe's ``bool`` section (tests
B-A..B-J) drives adoption, typing, the one-kind veto (both directions, the
replug window, nested subgraph outputs), untick/re-tick, Universal State
apply, link colour and the structural invariants through the same fake graph;
``tests/test_number_controller.py`` covers the backend's real-``bool``
coercion and the Universal State registry.

Skips cleanly when Node isn't installed; the LIVE mechanics (an actual
connection reaching `onConnectOutput`, a real tab switch, the property
panel) are verified on the rig, not here.

**Fill-style panel sizing (owner bug report 2026-09-01, "dragging the node
taller ... just adds unusable grey space").** `panelContentHeight`/
`panelHeightFor`/`resolveDomWidgetMargin` are pure exported functions
(same convention as the values-map/row-count helpers above) covering the
documented computedHeight-minus-2*margin gotcha directly. The actual
node-growth mechanism (`growNodeToFitRows`, change-gated `Math.max`
against both the node's current height and its floor -- never an
absolute overwrite, so a manual drag survives a row add/remove) is
exercised live, end to end, through the same fake litegraph node as the
re-render-law tests above -- `makeFakeNode`'s `computeSize()` was
widened for this: it now reads the DOM panel's OWN `getMinHeight()` once
attached (this node's actual visual footprint, "No canvas drawing, by
construction" -- module docstring) rather than raw `outputs.length`
(distributor.js's identical-shaped fake genuinely has no DOM widget and so
depends on socket count alone -- not representative here, and it would
otherwise read a wildly inflated floor from the backend's full 16 raw
`RETURN_NAMES` sockets during the split second before `attach()`'s own
first prune settles them down to the true visible count).
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB = REPO_ROOT / "web"
NUMBER_CONTROLLER_JS = WEB / "eps_image" / "number_controller.js"
#: Fake Subgraph slots (SubgraphOutput.connect/disconnect, SubgraphInput) shared
#: with tests/test_bypass_js.py -- see the file's own header.
NESTED_SUBGRAPH_IO_MJS = Path(__file__).resolve().parent / "nested_subgraph_io.mjs"
NUMBER_CONTROLLER_JS = REPO_ROOT / "web" / "eps_image" / "number_controller.js"
PANEL_HELPERS_JS = REPO_ROOT / "web" / "lora_library" / "panel_helpers.js"

NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node (JS runtime) not installed")

#: (rawValue, expected parsed map). parseValues must never throw.
PARSE_VALUES_CASES = [
    ("{}", {}),
    (
        '{"num_1": {"name": "steps", "value": 30, "type": "INT"}}',
        {"num_1": {"name": "steps", "value": 30, "type": "INT"}},
    ),
    ("not json", {}),
    ("[]", {}),
    ("null", {}),
    ("", {}),
    ('"a string"', {}),
    ("42", {}),
]

#: (entry, expected slotCarriesContent()). The literal contract rule: a
#: non-empty (trimmed) name OR a nonzero finite value counts as content; a
#: deliberately-typed 0 with no name reads the same as untouched (module
#: docstring's documented trade-off).
SLOT_CARRIES_CONTENT_CASES = [
    (None, False),
    ({}, False),
    ({"name": "steps"}, True),
    ({"name": "  "}, False),
    ({"name": "  steps  "}, True),
    ({"value": 5}, True),
    ({"value": -3}, True),
    ({"value": 0}, False),
    ({"name": "", "value": 0}, False),
    ({"value": "5"}, True),  # text is content since text rows (2026-12-08)
    ({"value": "portrait"}, True),
    ({"value": ""}, False),  # ...but empty text is the blank row
    ({"value": None}, False),
    ({"value": True}, False),
    ("not an object", False),
    # The checkbox feature (owner ask): an explicitly disabled row is
    # meaningful state on its own -- it carries remembered links to restore
    # on re-check -- even with a blank name/0 value, so it must not vanish.
    ({"enabled": False}, True),
    ({"name": "", "value": 0, "enabled": False}, True),
    ({"enabled": True}, False),  # explicit true is still just the default
    ({"enabled": 0}, False),  # anything but the literal boolean false -> no effect
]

#: (entry, expected isRowEnabled()). distributor.js's isSlotEnabled rule --
#: enabled unless the literal boolean false.
IS_ROW_ENABLED_CASES = [
    (None, True),
    ({}, True),
    ({"enabled": True}, True),
    ({"enabled": False}, False),
    ({"enabled": 0}, True),
    ({"enabled": None}, True),
    ({"enabled": "false"}, True),
]

#: (raw, expected normalizeRememberedLinks()). Fail-soft sanitizing of the
#: checkbox feature's remembered fan-out targets -- one bad item never
#: poisons its neighbours.
NORMALIZE_REMEMBERED_LINKS_CASES = [
    (None, []),
    ([], []),
    ("not an array", []),
    ([{"node": 12, "input": "cfg"}], [{"node": 12, "input": "cfg"}]),
    ([{"node": "abc", "input": "cfg"}], [{"node": "abc", "input": "cfg"}]),  # string id tolerated
    ([{"node": 12, "input": ""}], []),  # empty input name dropped
    ([{"node": 12}], []),  # missing input dropped
    ([{"input": "cfg"}], []),  # missing node dropped
    ([None, "garbage", 5], []),
    ([{"node": True, "input": "cfg"}], []),  # bool is not a valid node id
    # v1.2.0: the subgraph OUTPUT pseudo-node (-20) is an ordinary number id
    # and the output NAME an ordinary input name.
    ([{"node": -20, "input": "out"}], [{"node": -20, "input": "out"}]),
    ([{"node": "-20", "input": "out"}], [{"node": "-20", "input": "out"}]),
    ([{"node": -20, "input": ""}], []),
    (
        [{"node": 1, "input": "a"}, "junk", {"node": 2, "input": "b"}],
        [{"node": 1, "input": "a"}, {"node": 2, "input": "b"}],
    ),
]

#: (valuesMap, highestWiredIndex, expected computeVisibleRowCount()). The
#: growth rule and the never-shrink-below-wired invariant, generalized from
#: distributor.js's own GROW_VISIBLE_CASES/CLAMP_VISIBLE_CASES shape to this
#: node's single pure formula.
ROW_COUNT_CASES = [
    ({}, 0, 1),  # fresh node: exactly one blank spare row
    ({}, None, 1),
    ({}, "abc", 1),  # non-finite wired index -> treated as 0
    ({"num_1": {"value": 5}}, 0, 2),  # content grows the panel
    ({"num_5": {"name": "x"}}, 0, 6),
    ({}, 10, 11),  # never shrinks below a wired slot
    ({}, 20, 16),  # wired index itself clamps at the ceiling
    ({"num_16": {"value": 1}}, 0, 16),  # content at the ceiling can't overflow it
    ({"num_9": {"value": 1}}, 12, 13),  # wired floor wins over a lower content floor
    ({"num_1": {"name": "a"}, "num_3": {"value": 2}}, 0, 4),  # highest of several wins
    # Owner report 2026-09-08 -- unchecking the blank spare row used to make
    # it "content", which grew the panel and handed over a fresh blank spare
    # to uncheck again: one new row per click. A blank row IS the spare,
    # ticked or not, so it must never earn another one.
    ({"num_1": {"name": "", "value": 0, "enabled": False}}, 0, 1),
    ({"num_1": {"name": "s"}, "num_2": {"name": "", "value": 0, "enabled": False}}, 0, 2),
    # ...but a row the user actually filled in still holds its slot when off.
    ({"num_1": {"name": "steps", "enabled": False}}, 0, 2),
    ({"num_1": {"value": 7, "enabled": False}}, 0, 2),
]

#: (entry, expected slotIsOccupied()). Occupancy drives the ROW COUNT and is
#: deliberately narrower than slotCarriesContent(): the off-flag is absent
#: here, which is the whole point of the split.
SLOT_IS_OCCUPIED_CASES = [
    (None, False),
    ({}, False),
    ({"name": "steps"}, True),
    ({"name": "   "}, False),
    ({"value": 5}, True),
    ({"value": 0}, False),
    ({"enabled": False}, False),
    ({"name": "", "value": 0, "enabled": False}, False),
    ({"name": "steps", "enabled": False}, True),
    ({"value": 3, "enabled": False}, True),
    ({"enabled": False, "links": [{"node": "2", "input": "steps"}]}, False),
]

#: (name, n, expected labelForSlot()). Falls back to num_N when unnamed.
LABEL_FOR_SLOT_CASES = [
    ("", 3, "num_3"),
    ("   ", 3, "num_3"),
    ("steps", 3, "steps"),
    ("  steps  ", 3, "steps"),
    (None, 7, "num_7"),
    ("cfg", 16, "cfg"),
]

#: (text, expected parseNumericInput()). `null` means "don't commit yet" --
#: an incomplete number must never overwrite the last complete one.
PARSE_NUMERIC_INPUT_CASES = [
    ("30", 30),
    ("7.5", 7.5),
    ("-3", -3),
    ("", None),
    ("   ", None),
    ("-", None),
    (".", None),
    ("3.", 3),  # JS's lenient Number() parse -- a complete number already
    ("abc", None),
    ("1e2", 100),
    ("  12  ", 12),
    (30, 30),  # already a number
]

#: (value, expected roundHalfAwayFromZero()). Backend rig finding: halves
#: round AWAY from zero, symmetrically for negatives -- NOT Math.round's
#: round-half-to-even-ish behavior on negatives.
ROUND_HALF_AWAY_CASES = [
    (2.5, 3),
    (-2.5, -3),
    (0.5, 1),
    (-0.5, -1),
    (2.4, 2),
    (-2.4, -2),
    (0, 0),
    (3, 3),
    (-3, -3),
    (1.5, 2),
    (-1.5, -2),
]

#: ((value, jsonType), expected displayValueFor()). The panel-display-only
#: snap: INT rounds, everything else passes through untouched.
DISPLAY_VALUE_CASES = [
    ((2.5, "INT"), 3),
    ((-2.5, "INT"), -3),
    ((2.5, "FLOAT"), 2.5),
    ((2.5, "*"), 2.5),
    ((30, "INT"), 30),
    ((None, "FLOAT"), 0),
    (("nan-ish", "INT"), 0),
    # Text is shown exactly as stored, whatever the row's type says.
    (("euler", "STRING"), "euler"),
    (("2.5", "STRING"), "2.5"),
    (("portrait", "*"), "portrait"),
    (("portrait", "INT"), "portrait"),
    (("portrait", "BOOLEAN"), "portrait"),
    # BOOLEAN (owner ask 2026-10-25): ANY non-zero number shows 1 -- including
    # a fraction below 0.5, which a rounding snap would wrongly send to 0 while
    # the backend's `value != 0` sends True. Zero, junk and NaN show 0.
    ((1, "BOOLEAN"), 1),
    ((0, "BOOLEAN"), 0),
    ((2.5, "BOOLEAN"), 1),
    ((-1, "BOOLEAN"), 1),
    ((0.4, "BOOLEAN"), 1),
    ((-0.0, "BOOLEAN"), 0),
    ((None, "BOOLEAN"), 0),
    (("nan-ish", "BOOLEAN"), 0),
]

#: (type, expected isAllowedType()). Only INT/FLOAT are concrete-allowed;
#: litegraph's generic forms always pass.
IS_ALLOWED_TYPE_CASES = [
    ("", True),
    ("*", True),
    (0, True),
    (None, True),
    ("INT", True),
    ("float", True),  # case-insensitive
    ("INT,STRING", True),  # comma-union: one allowed member is enough
    ("INT,IMAGE", True),
    ("STRING", True),  # text rows (2026-12-08)
    ("COMBO", True),  # a dropdown input
    (["euler", "heun"], True),  # an older frontend's dropdown type: its options
    ("IMAGE", False),
    ("MODEL", False),
    # BOOLEAN joined the allowlist 2026-10-25 -- a toggle widget's socket and
    # an optional BOOLEAN input both carry exactly this type string.
    ("BOOLEAN", True),
    ("boolean", True),  # case-insensitive
    ("BOOLEAN,STRING", True),  # union: one allowed member is enough
    ("BOOL", False),  # not a ComfyUI type name
    ("BOOLEANS", False),
]

#: (candidates, expected {type, mixed}). One slot's own links only -- the
#: caller (collectSlotLinkTypes) never pools two different output slots'
#: candidates together (module docstring's per-slot paragraph).
RESOLVE_ADOPTED_TYPE_CASES = [
    ([], {"type": "*", "mixed": False}),  # disconnected -> wildcard
    (["*", "INT"], {"type": "INT", "mixed": False}),
    (["INT", "FLOAT"], {"type": "INT", "mixed": True}),
    (["FLOAT", "FLOAT"], {"type": "FLOAT", "mixed": False}),
    (["INT"], {"type": "INT", "mixed": False}),
    # BOOLEAN needs no special case in the adoption rule: first concrete wins.
    (["BOOLEAN"], {"type": "BOOLEAN", "mixed": False}),
    (["*", "BOOLEAN", "BOOLEAN"], {"type": "BOOLEAN", "mixed": False}),
    # ...and a cross-kind pair (which only a wire the veto never saw can make)
    # keeps the FIRST and is flagged, never resolved by disconnecting anything.
    (["BOOLEAN", "INT"], {"type": "BOOLEAN", "mixed": True}),
    (["INT", "BOOLEAN"], {"type": "INT", "mixed": True}),
]

#: (adoptedType, expected jsonTypeFor()). Defensive fallback to '*' for any
#: foreign concrete type the veto should never have let through.
JSON_TYPE_FOR_CASES = [
    ("INT", "INT"),
    ("FLOAT", "FLOAT"),
    ("*", "*"),
    (None, "*"),
    ("int", "INT"),  # uppercased
    ("STRING", "STRING"),
    ("COMBO", "STRING"),  # a dropdown carries a string: one tag for both
    (["euler", "heun"], "STRING"),
    ("IMAGE", "*"),  # foreign type, defended against
    ("BOOLEAN", "BOOLEAN"),
    ("boolean", "BOOLEAN"),  # uppercased
    ("BOOL", "*"),  # not a ComfyUI type name
    ("INT,BOOLEAN", "*"),  # a union socket stays untyped, same as INT,STRING always did
]

#: (jsonType, expected typeBadgeFor()).
TYPE_BADGE_FOR_CASES = [
    ("INT", "INT"),
    ("FLOAT", "FLOAT"),
    ("*", "any"),
    ("STRING", "TEXT"),
    ("IMAGE", "any"),
    ("BOOLEAN", "BOOL"),  # the badge is 36px wide: BOOLEAN would not fit
    ("BOOL", "any"),  # only the stored tag BOOLEAN earns the badge
]

#: (text typed, the row's type, expected valueFromTyping()). None = "do not
#: commit yet" (JS undefined).
VALUE_FROM_TYPING_CASES = [
    # A text row stores exactly what was typed.
    ("euler", "STRING", "euler"),
    ("30", "STRING", "30"),
    ("", "STRING", ""),
    (" a ", "STRING", " a "),
    # A number row waits for a complete number, as it always has.
    ("30", "INT", 30),
    ("7.5", "FLOAT", 7.5),
    ("-", "INT", None),
    # An on/off row takes 1/0 and the words, nothing else.
    ("true", "BOOLEAN", 1),
    ("off", "BOOLEAN", 0),
    ("tr", "BOOLEAN", None),
    ("", "FLOAT", None),
    ("abc", "INT", None),
    # An unwired row: a number when it is one, the blank row when emptied,
    # the text itself otherwise.
    ("30", "*", 30),
    (" 7.5 ", "*", 7.5),
    ("", "*", 0),
    ("   ", "*", 0),
    ("portrait", "*", "portrait"),
    ("-", "*", "-"),
    ("12abc", "*", "12abc"),
    # A comma list of numbers is kept as typed, wired or not; a broken one is
    # not committed to a number row.
    ("2.0, 4.0", "FLOAT", "2.0, 4.0"),
    ("2, 4", "INT", "2, 4"),
    ("2.0,", "FLOAT", "2.0,"),
    ("2.0, x", "FLOAT", None),
    ("2.0, 4.0", "*", "2.0, 4.0"),
    ("0, 1", "BOOLEAN", None),  # an on/off row takes one value
]

#: (stored value, adopted type, expected valueForAdoptedType()).
VALUE_FOR_ADOPTED_TYPE_CASES = [
    (30, "STRING", "30"),
    (7.5, "STRING", "7.5"),
    (-0.25, "STRING", "-0.25"),
    ("euler", "STRING", "euler"),
    ("30", "INT", 30),
    (" 7.5 ", "FLOAT", 7.5),
    ("", "INT", 0),
    ("portrait", "INT", "portrait"),  # not a number: left for rowProblem to report
    ("true", "BOOLEAN", 1),
    ("no", "BOOLEAN", 0),
    ("", "BOOLEAN", 0),
    ("portrait", "BOOLEAN", "portrait"),
    (2.5, "INT", 2.5),  # the stored number is never rounded, only the display
    ("2, 4", "FLOAT", "2, 4"),
    ("2.5,", "FLOAT", 2.5),  # a list of one is that number
    ("30", "*", "30"),  # unwired: nothing to convert to
    (30, "*", 30),
]

#: (value, socket kinds, expected textCannotFeed()).
TEXT_CANNOT_FEED_CASES = [
    ("portrait", ["number"], True),
    ("30", ["number"], False),
    ("", ["number"], False),
    (30, ["number"], False),
    ("portrait", ["boolean"], True),
    ("true", ["boolean"], False),
    ("off", ["boolean"], False),
    ("1", ["boolean"], False),
    ("portrait", ["text"], False),
    ("portrait", ["number", "text"], False),
    ("portrait", [], False),
    ("2.0, 4.0", ["number"], False),
    ("moody, 35mm", ["number"], True),
    ("0, 1", ["boolean"], True),  # an on/off row takes one value
]

#: (value, options, whether comboMismatch() reports a problem).
COMBO_MISMATCH_CASES = [
    ("euler", ["euler", "heun"], False),
    ("eulr", ["euler", "heun"], True),
    ("euler ", ["euler", "heun"], True),  # a trailing space is a different value
    ("euler", None, False),  # no list to check against
    ("euler", [], True),
]

#: (stored entry, live link type, expected typingTypeFor()).
TYPING_TYPE_FOR_CASES = [
    ({"type": "INT"}, "INT", "INT"),
    ({"type": "STRING"}, "COMBO", "STRING"),
    ({"type": "*"}, "*", "*"),
    (None, "*", "*"),
    # Wired into a number-only union: stored as `*`, still a number row.
    ({"type": "*", "value": 1}, "INT,FLOAT", "FLOAT"),
    ({"type": "*", "value": 1}, "INT,STRING", "*"),
    ({"type": "BOOLEAN"}, "BOOLEAN", "BOOLEAN"),
    # An unticked row holding text keeps storing text verbatim.
    ({"type": "*", "value": "007", "enabled": False}, "*", "STRING"),
    ({"type": "*", "value": 7, "enabled": False}, "*", "*"),
    ({"type": "*", "value": "portrait"}, "*", "*"),
]

#: (label, JS expression building the `output`, expected isOutputConnected()).
#: Identical case list to tests/test_distributor_js.py's OUTPUT_LINK_CASES --
#: the two functions are meant to stay in lockstep.
OUTPUT_LINK_CASES = [
    ("null output", "null", False),
    ("undefined output", "undefined", False),
    ("neither field", "{}", False),
    ("empty links array", "{ links: [] }", False),
    ("settled link", "{ links: [7] }", True),
    ("links not an array", "{ links: 3 }", False),
    ("empty floating set", "{ links: [], _floatingLinks: new Set() }", False),
    ("floating link only", "{ links: [], _floatingLinks: new Set([1]) }", True),
    ("floating with no links field", "{ _floatingLinks: new Set([1, 2]) }", True),
    ("floating set is not a Set", "{ links: [], _floatingLinks: {} }", False),
]

#: (rowCount, expected panelContentHeight()) -- HINT_HEIGHT(20) +
#: rows*ROW_HEIGHT(26) + PANEL_PADDING(10). Non-positive/non-finite floors
#: at MIN_SLOTS(1), matching every other row-count formula in this file
#: never producing zero rows.
PANEL_CONTENT_HEIGHT_CASES = [
    (1, 56),
    (2, 82),
    (3, 108),
    (16, 446),
    (0, 56),
    (None, 56),
    (-5, 56),
]

#: (rowCount, margin) pairs fed to panelHeightFor() -- deliberately several
#: DIFFERENT margins, not just the DOM_WIDGET_MARGIN_FALLBACK default, so
#: the off-by-2*margin gotcha (sets.js's PIN_ROW_HEIGHT precedent) could
#: not regress by accident matching only the fallback case.
PANEL_HEIGHT_FOR_MARGIN_CASES = [
    (1, 10),
    (1, 0),
    (3, 6),
    (16, 12),
]

#: (domWidget-like object, expected resolveDomWidgetMargin()).
#: DOM_WIDGET_MARGIN_FALLBACK is 10 (resolution.js's/sets.js's own copy of
#: `BaseDOMWidgetImpl.DEFAULT_MARGIN`).
RESOLVE_DOM_WIDGET_MARGIN_CASES = [
    ({"margin": 6}, 6),
    ({"margin": 0}, 0),
    ({}, 10),
    (None, 10),
]

#: (text, expected parseBooleanInput()). BOOLEAN rows (owner ask 2026-10-25:
#: "A user would need to input a 0 or 1"): 0/1 first, then the conveniences
#: true/false, on/off, yes/no (case-insensitive), then any OTHER complete
#: number snaps to 1 (non-zero) / 0 (zero). `null` = not a complete answer:
#: the caller keeps the previous value (the existing incomplete-input path).
PARSE_BOOLEAN_INPUT_CASES = [
    ("1", 1),
    ("0", 0),
    ("  1  ", 1),
    ("true", 1),
    ("false", 0),
    ("TRUE", 1),
    ("False", 0),
    ("on", 1),
    ("OFF", 0),
    ("yes", 1),
    ("No", 0),
    ("  yes  ", 1),
    ("2.5", 1),
    ("-1", 1),
    ("42", 1),
    ("0.0", 0),
    ("-0", 0),
    ("0.4", 1),  # NOT rounded: the backend sends True for any non-zero number
    ("1e3", 1),
    (1, 1),
    (0, 0),
    (2.5, 1),
    (-3, 1),
    # not (yet) an answer -> null
    ("", None),
    ("   ", None),
    ("-", None),
    (".", None),
    ("maybe", None),
    ("tr", None),  # half a word
    ("o", None),  # prefix of on/off
    ("y", None),
    ("n", None),
    ("1 (true)", None),  # not an answer unless it is the whole word or number
    ("NaN", None),
    ("Infinity", None),
    ("constructor", None),  # must not find anything on Object.prototype
    ("__proto__", None),
    ("toString", None),
    (None, None),
]

#: (type, expected kindsOfType()). INT and FLOAT are one KIND ("number"),
#: BOOLEAN another; generics and types this node does not carry have none.
KINDS_OF_TYPE_CASES = [
    ("INT", ["number"]),
    ("FLOAT", ["number"]),
    ("float", ["number"]),
    ("BOOLEAN", ["boolean"]),
    ("boolean", ["boolean"]),
    (" BOOLEAN ", ["boolean"]),
    ("INT,BOOLEAN", ["boolean", "number"]),
    ("INT,FLOAT", ["number"]),
    # Text rows (2026-12-08): STRING and COMBO are the `text` kind.
    ("INT,STRING", ["number", "text"]),
    ("STRING", ["text"]),
    ("COMBO", ["text"]),
    (["euler", "heun"], ["text"]),  # an older frontend's dropdown type: its options
    ("IMAGE", []),
    ("*", []),
    ("", []),
    (None, []),
    (0, []),
]

#: (carriedType, incomingType, expected wouldMixKinds()). True ONLY when both
#: are known and share no kind. INT<->FLOAT stays allowed (today's rule).
WOULD_MIX_KINDS_CASES = [
    ("BOOLEAN", "INT", True),
    ("BOOLEAN", "FLOAT", True),
    ("INT", "BOOLEAN", True),
    ("FLOAT", "BOOLEAN", True),
    ("boolean", "int", True),
    ("INT", "FLOAT", False),
    ("FLOAT", "INT", False),
    ("INT", "INT", False),
    ("BOOLEAN", "BOOLEAN", False),
    ("*", "BOOLEAN", False),  # an unwired row takes anything allowed
    ("BOOLEAN", "*", False),
    ("BOOLEAN", "", False),
    (None, "INT", False),
    ("BOOLEAN", "IMAGE", False),  # not ours to judge: isAllowedType refuses it
    # Text rows (2026-12-08): text is a third kind.
    ("BOOLEAN", "STRING", True),
    ("COMBO", "BOOLEAN", True),
    ("INT", "STRING", True),
    ("COMBO", "FLOAT", True),
    ("STRING", "COMBO", False),
    ("*", "STRING", False),
    ("INT", "INT,STRING", False),
    ("BOOLEAN", "INT,BOOLEAN", False),  # a union that accepts the row's kind
    ("INT", "INT,BOOLEAN", False),
    ("INT,BOOLEAN", "BOOLEAN", False),
    ("INT,BOOLEAN", "INT", False),
    ("BOOLEAN", "INT,STRING", True),
]

#: ((jsonType, shownValue), expected stateTextFor()) -- the true/false word
#: beside a BOOLEAN row's box; empty for every other row type.
STATE_TEXT_CASES = [
    (("BOOLEAN", 1), "true"),
    (("BOOLEAN", 0), "false"),
    (("INT", 1), ""),
    (("FLOAT", 0), ""),
    (("*", 1), ""),
    ((None, 1), ""),
    (("BOOL", 1), ""),
]

#: (entry, expected storedJsonType()). Exact-match on the literal tags (the
#: backend only recognises those), else the wildcard.
STORED_JSON_TYPE_CASES = [
    ({"type": "BOOLEAN"}, "BOOLEAN"),
    ({"type": "INT"}, "INT"),
    ({"type": "FLOAT"}, "FLOAT"),
    ({"type": "STRING"}, "STRING"),  # a text row (2026-12-08)
    ({"type": "COMBO"}, "*"),  # never written: a dropdown row is tagged STRING
    ({"type": "*"}, "*"),
    ({"type": "int"}, "*"),  # the backend treats lowercase as untyped, so must the panel
    ({"type": "boolean"}, "*"),
    ({"type": "BOOL"}, "*"),
    ({"type": 5}, "*"),
    ({}, "*"),
    (None, "*"),
    ("BOOLEAN", "*"),  # not an entry
]

#: (value, expected snapToBoolean()) for the JSON-able inputs; NaN/Infinity/
#: junk are driven from inside the probe.
SNAP_TO_BOOLEAN_CASES = [
    (0, 0),
    (1, 1),
    (-1, 1),
    (2.5, 1),
    (1e-9, 1),
    (1e308, 1),
    (-0.0, 0),
]

PROBE_JS = """
import * as nc from './extensions/comfyui-epsnodes/eps_image/number_controller.js'
import * as io from './nested_subgraph_io.mjs'
// The SAME module instance number_controller.js imports (same resolved file),
// so the BOOLEAN tests can install a toast sink on it.
import { app } from './scripts/app.js'

// ---------------------------------------------------------------------------
// Part 1: pure-helper probing (no DOM involved).
// ---------------------------------------------------------------------------

const out = { pure: {}, dom: {} }

out.pure.exports = {
  hasInit: typeof nc.init === 'function',
  hasAttach: typeof nc.attach === 'function'
}

out.pure.constants = {
  classId: nc.CLASS_ID,
  valuesWidgetName: nc.VALUES_WIDGET_NAME,
  maxSlots: nc.MAX_SLOTS,
  minSlots: nc.MIN_SLOTS,
  wildcard: nc.WILDCARD,
  allowedTypes: nc.ALLOWED_TYPES,
  booleanType: nc.BOOLEAN_TYPE,
  minNodeWidth: nc.MIN_NODE_WIDTH
}

out.pure.slotNames = Array.from({ length: nc.MAX_SLOTS }, (_, i) => nc.slotName(i + 1))
out.pure.parseSlotRoundTrip = [1, 2, 16].map((n) => nc.parseSlotNumber(nc.slotName(n)))
out.pure.parseSlotInvalid = ['image_1', 'num_', 'numx', '', null, undefined, 5, 'num_0x1'].map(
  (v) => nc.parseSlotNumber(v)
)

out.pure.parseValues = %(parse_values_inputs)s.map((v) => nc.parseValues(v))
out.pure.serializeRoundTrip = %(round_trip_maps)s.map((m) => nc.parseValues(nc.serializeValues(m)))

out.pure.slotCarriesContent = %(slot_content_inputs)s.map((v) => nc.slotCarriesContent(v))
out.pure.slotIsOccupied = %(slot_occupied_inputs)s.map((v) => nc.slotIsOccupied(v))
out.pure.isRowEnabled = %(is_row_enabled_inputs)s.map((v) => nc.isRowEnabled(v))
out.pure.normalizeRememberedLinks = %(normalize_links_inputs)s
  .map((v) => nc.normalizeRememberedLinks(v))

out.pure.rowCount = %(row_count_inputs)s
  .map(([map, wired]) => nc.computeVisibleRowCount(map, wired))

out.pure.labelForSlot = %(label_inputs)s.map(([name, n]) => nc.labelForSlot(name, n))

out.pure.parseNumericInput = %(parse_numeric_inputs)s.map((v) => nc.parseNumericInput(v))

out.pure.roundHalfAway = %(round_half_inputs)s.map((v) => nc.roundHalfAwayFromZero(v))

out.pure.displayValue = %(display_value_inputs)s.map(([v, t]) => {
  const value = v === 'nan-ish' ? NaN : v
  return nc.displayValueFor(value, t)
})

out.pure.isAllowed = %(is_allowed_inputs)s.map((v) => nc.isAllowedType(v))
out.pure.resolveAdopted = %(resolve_adopted_inputs)s.map((v) => nc.resolveAdoptedType(v))
out.pure.jsonTypeFor = %(json_type_inputs)s.map((v) => nc.jsonTypeFor(v))
out.pure.typeBadgeFor = %(type_badge_inputs)s.map((v) => nc.typeBadgeFor(v))
const orNull = (v) => (v === undefined ? null : v)
out.pure.valueFromTyping = %(value_from_typing_inputs)s.map(([t, j]) => orNull(nc.valueFromTyping(t, j)))
out.pure.valueForAdoptedType = %(value_for_adopted_inputs)s.map(([v, j]) => nc.valueForAdoptedType(v, j))
out.pure.textCannotFeed = %(cannot_feed_inputs)s.map(([v, k]) => nc.textCannotFeed(v, k))
out.pure.comboMismatch = %(combo_inputs)s.map(([v, o]) => nc.comboMismatch(v, 'sampler_name', o))
out.pure.comboMismatchText = nc.comboMismatch('eulr', 'sampler_name', ['a', 'b', 'c', 'd', 'e'])
out.pure.typingTypeFor = %(typing_type_inputs)s.map(([e, t]) => nc.typingTypeFor(e, t))
out.pure.mixRefusal = nc.mixRefusalMessage('INT', 'COMBO')
out.pure.linkChecks = [%(link_cases)s].map((output) => nc.isOutputConnected(output))

out.pure.panelContentHeight = %(panel_content_inputs)s.map((n) => nc.panelContentHeight(n))
out.pure.panelHeightFor = %(panel_height_inputs)s.map(([n, m]) => nc.panelHeightFor(n, m))
out.pure.resolveDomWidgetMargin = %(margin_widget_inputs)s.map((w) => nc.resolveDomWidgetMargin(w))

// ---------------------------------------------------------------------------
// Part 2: a from-scratch DOM/litegraph-node stub, just enough for the REAL
// attach() export to run end to end. No jsdom in this repo (test_distributor_js.py's
// own docstring notes the same constraint for its own served-layout fixture).
// ---------------------------------------------------------------------------

class FakeNode {}
class FakeElement extends FakeNode {
  constructor(tag) {
    super()
    this.tagName = tag
    this.children = []
    this.attributes = {}
    this._value = ''
    this.checked = false
    this.className = ''
    this.textContent = ''
    this.title = ''
    this._listeners = {}
    this.parentNode = null
  }
  setAttribute(k, v) { this.attributes[k] = String(v) }
  getAttribute(k) { return this.attributes[k] }
  append(...nodes) {
    for (const n of nodes) { if (n) { this.children.push(n); n.parentNode = this } }
  }
  appendChild(n) { this.children.push(n); n.parentNode = this; return n }
  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this)
      if (idx !== -1) this.parentNode.children.splice(idx, 1)
    }
    this.parentNode = null
  }
  addEventListener(type, handler) {
    ;(this._listeners[type] ??= []).push(handler)
  }
  dispatch(type, evt = {}) {
    for (const h of this._listeners[type] || []) h({ target: this, ...evt })
  }
  get value() { return this._value }
  set value(v) { this._value = v }
  blur() {
    // Real browsers update `document.activeElement` BEFORE dispatching
    // `blur` (it reflects the new focus target, or `body`, by the time a
    // blur handler runs) -- this ordering matters here because
    // number_controller.js's own blur handler calls syncNode(), which must
    // see the field as no longer focused to repaint it.
    if (fakeDocument.activeElement === this) fakeDocument.activeElement = fakeDocument.body
    this.dispatch('blur')
  }
}

const fakeDocument = {
  activeElement: null,
  head: new FakeElement('head'),
  body: new FakeElement('body'),
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (text) => {
    const n = new FakeElement('#text')
    n.textContent = text
    return n
  },
  getElementById: () => null
}
fakeDocument.head.appendChild = (n) => { fakeDocument.head.children.push(n); return n }

globalThis.document = fakeDocument
globalThis.Node = FakeNode

// ---------------------------------------------------------------------------
// A minimal fake litegraph GRAPH -- multiple nodes, real link objects, and
// enough of `connect`/`disconnectInput` to drive the checkbox feature's
// remember/detach/reconnect round trip end to end (not just via source
// pins). Deliberately does NOT simulate litegraph's own isValidConnection
// veto plumbing inside `connect` -- that this node's OWN onConnectOutput
// hook gets consulted at all is covered separately by the source-pin tests
// (`test_type_veto_is_installed_and_consults_is_allowed_type`); this fake
// is only responsible for making a real link exist (or not) so this file's
// own detach/remember/reconnect logic has something real to operate on.
// ---------------------------------------------------------------------------

let nextFakeLinkId = 1

function makeFakeGraph() {
  const nodesById = new Map()
  const links = new Map()
  return {
    nodesById,
    links,
    getNodeById(id) {
      return nodesById.get(id) ?? null
    },
    register(node) {
      nodesById.set(node.id, node)
      node.graph = this
    },
    // number_controller.js calls `node.graph?.setDirtyCanvas(...)` after
    // most mutations -- a real litegraph Graph/Canvas has this; the fake
    // just needs to not throw.
    setDirtyCanvas() {}
  }
}

/** A bare-bones downstream node (an INT input, the common case) -- just
 * enough surface for collectSlotLinkTypes/collectOutputTargets/
 * reconnectRememberedTargets to do their real work against. */
function makeFakeTargetNode(id, inputName, inputType, widget) {
  const node = {
    id,
    inputs: [{ name: inputName, type: inputType, link: null, ...(widget ? { widget: { name: inputName } } : {}) }],
    widgets: widget ? [{ name: inputName, ...widget }] : [],

    disconnectInput(slot) {
      const input = this.inputs[slot]
      if (!input || input.link == null) return
      const linkId = input.link
      const link = this.graph?.links?.get(linkId)
      input.link = null
      if (!link) return
      this.graph.links.delete(linkId)
      const origin = this.graph.getNodeById(link.origin_id)
      const originOutput = origin?.outputs?.[link.origin_slot]
      if (originOutput && Array.isArray(originOutput.links)) {
        const i = originOutput.links.indexOf(linkId)
        if (i !== -1) originOutput.links.splice(i, 1)
      }
    }
  }
  return node
}

function makeFakeNode(valuesJson, id) {
  const outputs = []
  for (let n = 1; n <= nc.MAX_SLOTS; n++) {
    outputs.push({ name: nc.slotName(n), type: nc.WILDCARD, links: null })
  }
  const widget = {
    name: nc.VALUES_WIDGET_NAME, value: valuesJson,
    hidden: false, options: {}, callback: null,
  }
  const node = {
    id: id ?? 1,
    comfyClass: nc.CLASS_ID,
    outputs,
    widgets: [widget],
    graph: null,
    size: [300, 100],
    // Driven by the DOM PANEL's own reported getMinHeight() once attached,
    // not by raw `outputs.length` (file header: this node's actual visual
    // footprint is the DOM panel, "No canvas drawing, by construction" --
    // unlike distributor.js's identical-shaped fake, which has no DOM
    // widget and genuinely depends on socket count alone). This also
    // sidesteps a transient-state trap: `node.outputs` briefly holds the
    // backend's full 16 raw sockets before `applyVisibleRowCount`'s very
    // first prune, and a socket-count-driven computeSize() would read a
    // wildly inflated floor during that split second, before
    // growNodeToFitRows's own once-only gating could ever correct it back
    // down (Math.max never shrinks).
    computeSize() {
      const domWidget = this.widgets.find(
        (w) => w.options && typeof w.options.getMinHeight === 'function'
      )
      const widgetHeight = domWidget ? domWidget.options.getMinHeight() : 0
      return [300, 40 + widgetHeight]
    },
    setSize(s) { this.size = s },
    setDirtyCanvas() {},
    addOutput(name, type) { this.outputs.push({ name, type, links: null }) },
    removeOutput(idx) { this.outputs.splice(idx, 1) },
    addDOMWidget(name, type, el, opts) {
      const w = { name, type, element: el, options: opts }
      this.widgets.push(w)
      this.__panelRoot = el
      return w
    },
    // The real litegraph API this file's reconnectRememberedTargets calls
    // (module docstring: "the same validated connection path a manual drag
    // uses"). Creates a real link object shared by both ends, exactly the
    // shape collectSlotLinkTypes/collectOutputTargets read.
    connect(slot, targetNode, targetSlot) {
      const output = this.outputs[slot]
      const input = targetNode.inputs[targetSlot]
      if (!output || !input) return null
      // litegraph's connectSlots: the source node's onConnectOutput may veto.
      if (this.onConnectOutput?.(slot, input.type, input, targetNode, targetSlot) === false) return null
      const linkId = nextFakeLinkId++
      const link = {
        id: linkId,
        origin_id: this.id,
        origin_slot: slot,
        target_id: targetNode.id,
        target_slot: targetSlot,
        type: input.type
      }
      this.graph.links.set(linkId, link)
      if (!Array.isArray(output.links)) output.links = []
      output.links.push(linkId)
      input.link = linkId
      return link
    }
  }
  return node
}

// Row elements live at `panelRoot.children[1]` (the list div, after the hint
// div) -- `.children[i]` for row i (0-based), each row's own children being
// [enabled checkbox, index, nameInput, stateEl, valueInput, typeEl] per
// buildRowEl()'s own append order. (stateEl -- the BOOLEAN true/false word --
// joined between the name and the value on 2026-10-25; it is empty and
// `display: none` for every non-BOOLEAN row.)
function rowsOf(node) {
  const listEl = node.__panelRoot.children[1]
  return listEl.children.map((rowEl) => ({
    el: rowEl,
    enabledInput: rowEl.children[0],
    nameInput: rowEl.children[2],
    stateEl: rowEl.children[3],
    valueInput: rowEl.children[4],
    typeEl: rowEl.children[5]
  }))
}

const dom = out.dom

// --- Test A: a fresh node attaches to exactly one blank row. ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  const rows = rowsOf(node)
  dom.freshRowCount = rows.length
  dom.freshNameValue = rows[0].nameInput.value
  dom.freshValueValue = rows[0].valueInput.value
  dom.freshTypeBadge = rows[0].typeEl.textContent
  dom.widgetHidden = node.widgets[0].hidden
  dom.widgetOptionsHidden = node.widgets[0].options.hidden
}

// --- Test B: a node "restored" with saved content grows to the right row
// count and shows the saved name/value (the ordinary, non-racing restore
// path -- attach() then onConfigure(), exactly litegraph's real order). ---
{
  const saved = JSON.stringify({
    num_1: { name: 'steps', value: 30, type: '*' },
    num_2: { name: 'cfg', value: 7.5, type: '*' }
  })
  const node = makeFakeNode('{}') // attach() sees the FRESH default first...
  nc.attach(node)
  const beforeConfigure = rowsOf(node).length
  node.widgets[0].value = saved // ...then configure() restores the real value...
  node.onConfigure({}) // ...and fires onConfigure, exactly like litegraph does.
  const rows = rowsOf(node)
  dom.restoreBeforeConfigureRowCount = beforeConfigure
  dom.restoreRowCount = rows.length
  dom.restoreRow1Name = rows[0].nameInput.value
  dom.restoreRow1Value = rows[0].valueInput.value
  dom.restoreRow2Name = rows[1].nameInput.value
  dom.restoreRow2Value = rows[1].valueInput.value
}

// --- Test C: THE RE-RENDER LAW. A field the user is actively (mid-keystroke,
// uncommitted) editing must survive an external repaint -- simulating
// Universal State Controller's Apply writing this node's `values` widget
// directly while the panel is already live and focused (module docstring's
// "widget arriving after the panel exists" race leg; announceWidgetsChangedExternally
// is what would trigger this for real, routed through the `__epsNcReload` seam
// attach() stamps on the node -- invoked directly here since the pub/sub
// wiring itself is a one-line stub in this harness, not the thing under test). ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'steps', value: 30, type: '*' } }), 51)
  graph.register(node)
  const target = makeFakeTargetNode(52, 'steps', 'INT')
  graph.register(target)
  nc.attach(node)
  node.connect(0, target, 0) // a NUMBER row: wired into an INT input
  node.__epsNcReload()
  const rows = rowsOf(node)
  const valueInput = rows[0].valueInput

  // User focuses row 1's value box and types "-" (an INCOMPLETE number --
  // parseNumericInput('-') is null, so buildRowEl's own handler will not
  // commit it; this is exactly the uncommitted state the guard exists for).
  fakeDocument.activeElement = valueInput
  valueInput.value = '-'
  valueInput.dispatch('input')
  dom.midEditUncommittedValueAfterOwnInput = valueInput.value // must stay '-'
  dom.midEditWidgetAfterOwnInput = node.widgets[0].value // must be untouched

  // Now an EXTERNAL write lands on the SAME widget -- Apply from the
  // Universal State Controller, indistinguishable here from a direct widget
  // write -- while the user's cursor is still sitting in that same box.
  node.widgets[0].value = JSON.stringify({ num_1: { name: 'steps', value: 42, type: 'INT' } })
  node.__epsNcReload()

  dom.midEditValueAfterExternalWrite = valueInput.value // must STILL be '-'
  const nameInput = rows[0].nameInput
  dom.midEditNameAfterExternalWrite = nameInput.value // untouched field converges normally

  // Leaving the field (blur) is the commit point for an abandoned edit --
  // the display now reverts to the last COMMITTED number (42, from the
  // external write), never to something invented from the abandoned '-'.
  valueInput.blur()
  dom.afterBlurValue = valueInput.value
  dom.afterBlurWidget = node.widgets[0].value
}

// --- Test D: growth-while-typing -- filling the last (blank spare) row's
// value field reveals a new spare row immediately, live, not just on blur. ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  const row1 = rowsOf(node)[0]
  row1.valueInput.value = '5'
  row1.valueInput.dispatch('input')
  dom.growthAfterTypingRowCount = rowsOf(node).length // expect 2
}

// --- Test E: clearing a MIDDLE row's name mid-retype must not delete the
// row the cursor is sitting in, even though the pure content-based floor
// alone would otherwise have shrunk the panel to BELOW that row (module
// docstring's focusedSlotFloor paragraph). Row 1 is deliberately NOT the
// focused one: LIFO tail-only removal can never touch the lowest-numbered
// row anyway, so a test focused there would never actually exercise this
// protection -- row 3 (the middle one) is the row whose OWN socket would
// be removed without the fix. ---
{
  const node = makeFakeNode(
    JSON.stringify({
      num_1: { name: 'foo', value: 0, type: '*' },
      num_3: { name: 'bar', value: 0, type: '*' }
    })
  )
  nc.attach(node)
  const rowsBefore = rowsOf(node)
  // expect 4: rows 1-3 have/reach content, row 4 is the spare
  dom.focusRowCountBefore = rowsBefore.length
  const nameInput = rowsBefore[2].nameInput // row 3
  fakeDocument.activeElement = nameInput
  nameInput.value = ''
  // Clears row 3's only content -- the pure content floor alone would drop
  // to 2 (only row 1 still has content), which would try to remove BOTH
  // row 4 (the now-stale spare) AND row 3 itself (the row under the
  // cursor). The focus floor must keep row 3 (but not stop row 4 from
  // going, since row 4 was never focused).
  nameInput.dispatch('input')
  const rowsDuring = rowsOf(node)
  dom.focusRowCountDuring = rowsDuring.length // row 3 must still exist -> 3, not 2
  // rowsOf() builds a fresh wrapper object on every call -- compare the
  // underlying DOM element itself (`.el`), not the wrapper, or this would
  // always read false regardless of whether the row element persisted.
  dom.focusRow3StillPresent = rowsDuring[2].el === rowsBefore[2].el
}

// --- Test F: THE CHECKBOX ROUND TRIP (owner ask). enable(default) -> wire
// -> disable (link gone, the target's own value is untouched -- simulated
// here by there simply being nothing else FOR the link to have touched) ->
// re-enable (reconnects to the SAME remembered target). No setTimeout
// needed: setRowEnabled's own graph mutations are synchronous, and this
// test drives the checkbox directly rather than through the connection-
// change hook (that path is Test H, below). ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 101)
  graph.register(node)
  const target = makeFakeTargetNode(102, 'steps', 'INT')
  graph.register(target)

  nc.attach(node)
  node.connect(0, target, 0) // row 1 wired to an INT input, as if by a drag
  node.__epsNcReload() // settle: row 1 adopts INT, panel grows to 2 rows

  const row1 = rowsOf(node)[0]
  const result = {
    wiredAfterConnect: target.inputs[0].link != null,
    typeBadgeAfterWire: row1.typeEl.textContent,
    checkboxBeforeDisable: row1.enabledInput.checked
  }

  row1.enabledInput.checked = false
  row1.enabledInput.dispatch('change')
  const mapAfterDisable = JSON.parse(node.widgets[0].value)
  result.wiredAfterDisable = target.inputs[0].link != null
  result.checkboxAfterDisable = row1.enabledInput.checked
  result.rowDimmedAfterDisable = row1.el.className.includes('epsnc-row-disabled')
  result.storedEnabledAfterDisable = nc.isRowEnabled(mapAfterDisable.num_1)
  result.storedLinksAfterDisable = nc.normalizeRememberedLinks(mapAfterDisable.num_1?.links)

  row1.enabledInput.checked = true
  row1.enabledInput.dispatch('change')
  const mapAfterReenable = JSON.parse(node.widgets[0].value)
  result.wiredAfterReenable = target.inputs[0].link != null
  result.checkboxAfterReenable = row1.enabledInput.checked
  result.storedEnabledAfterReenable = nc.isRowEnabled(mapAfterReenable.num_1)
  result.storedLinksAfterReenable = nc.normalizeRememberedLinks(mapAfterReenable.num_1?.links)
  result.reconnectedToSameTarget =
    target.inputs[0].link != null &&
    graph.links.get(target.inputs[0].link)?.origin_id === node.id &&
    graph.links.get(target.inputs[0].link)?.target_id === target.id

  dom.enableRoundTrip = result
}

// --- Test G: THE RE-RENDER LAW, extended to the checkbox. A disabled row's
// `enabled`/`links` state survives a rebuild (a brand-new node OBJECT with
// the same saved id, litegraph's real tab-switch/undo/redo mechanics --
// module docstring), the checkbox/dimming repaint correctly from it, and a
// re-check on the REBUILT node object still reconnects to the original
// target. ---
{
  const graph = makeFakeGraph()
  const node1 = makeFakeNode('{}', 201)
  graph.register(node1)
  const target = makeFakeTargetNode(202, 'cfg', 'FLOAT')
  graph.register(target)

  nc.attach(node1)
  node1.connect(0, target, 0)
  node1.__epsNcReload()
  const row1a = rowsOf(node1)[0]
  row1a.enabledInput.checked = false
  row1a.enabledInput.dispatch('change') // disable + detach + remember, on node1

  const savedValue = node1.widgets[0].value // what a real save/restore would carry

  // Rebuild: a fresh node object, same id (a genuine same-workflow reload
  // keeps ids stable -- module docstring's checkbox paragraph), attach()ed
  // BEFORE its widget is restored (the ordinary race order), then
  // configure()-equivalent restore.
  graph.nodesById.delete(201)
  const node2 = makeFakeNode('{}', 201)
  graph.register(node2)
  nc.attach(node2)
  node2.widgets[0].value = savedValue
  node2.onConfigure({ id: node2.id })

  const row1b = rowsOf(node2)[0]
  const result = {
    checkboxAfterRebuild: row1b.enabledInput.checked,
    rowDimmedAfterRebuild: row1b.el.className.includes('epsnc-row-disabled'),
    linksPreservedAfterRebuild: nc.normalizeRememberedLinks(
      JSON.parse(node2.widgets[0].value).num_1?.links
    )
  }

  row1b.enabledInput.checked = true
  row1b.enabledInput.dispatch('change')
  result.reconnectsAfterRebuild = target.inputs[0].link != null

  dom.rebuildPreservesEnabled = result
}

// --- Test H: wiring a brand-new link onto a disabled row auto re-enables
// it (owner ask 5) -- driven through the REAL connection-change hook, which
// defers to the next macrotask (wireRowSync's own docstring), hence the
// await below. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(
    JSON.stringify({ num_1: { name: '', value: 0, type: '*', enabled: false } }),
    301
  )
  graph.register(node)
  const target = makeFakeTargetNode(302, 'denoise', 'FLOAT')
  graph.register(target)

  nc.attach(node)
  const checkboxBeforeWire = rowsOf(node)[0].enabledInput.checked

  const link = node.connect(0, target, 0)
  node.onConnectionsChange('output', 0, true, link, node.outputs[0])
  await new Promise((resolve) => setTimeout(resolve, 0))

  const mapAfterWire = JSON.parse(node.widgets[0].value)
  dom.autoReenableOnNewWire = {
    checkboxBeforeWire,
    wiredAfterWire: target.inputs[0].link != null,
    checkboxAfterWire: rowsOf(node)[0].enabledInput.checked,
    storedEnabledAfterWire: nc.isRowEnabled(mapAfterWire.num_1)
  }
}

// --- Test I: owner ask 4 -- a Universal State Controller Apply (simulated
// as the real subscriber would act: write the `values` widget directly,
// then invoke the `__epsNcReload` seam) must actually DETACH the graph's
// stale link, not just repaint an unchecked box over a wire that is still
// live. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 401)
  graph.register(node)
  const target = makeFakeTargetNode(402, 'steps', 'INT')
  graph.register(target)

  nc.attach(node)
  node.connect(0, target, 0)
  node.__epsNcReload() // settle: ordinary wired+enabled row, exactly like Test F up to here

  const wiredBeforeApply = target.inputs[0].link != null

  node.widgets[0].value = JSON.stringify({
    num_1: { name: '', value: 0, type: 'INT', enabled: false }
  })
  node.__epsNcReload()

  const mapAfterApply = JSON.parse(node.widgets[0].value)
  dom.applyMustRewire = {
    wiredBeforeApply,
    wiredAfterApply: target.inputs[0].link != null,
    checkboxAfterApply: rowsOf(node)[0].enabledInput.checked,
    rememberedAfterApply: nc.normalizeRememberedLinks(mapAfterApply.num_1?.links)
  }
}

// ---------------------------------------------------------------------------
// Fill-style panel sizing (owner bug report 2026-09-01, file header) --
// Tests J-M.
// ---------------------------------------------------------------------------

// --- Test J: the DOM widget options object litegraph actually receives is
// fill-style -- getMinHeight only, no getMaxHeight at all (an unset max is
// litegraph's own "take all remaining space" rule -- notebook.js's/
// picker.js's identical citation; the real arrangement itself is a rig-only
// concern, file header) -- and getMinHeight's reported number tracks the
// CURRENT row count, margin-compensated exactly like the pure function
// above. ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  const panelWidget = node.widgets[1]
  const minHeightAt1Row = panelWidget.options.getMinHeight()
  rowsOf(node)[0].valueInput.value = '5'
  rowsOf(node)[0].valueInput.dispatch('input') // 1 -> 2 rows
  rowsOf(node)[1].valueInput.value = '6'
  rowsOf(node)[1].valueInput.dispatch('input') // 2 -> 3 rows
  dom.fillStyleSizing = {
    hasGetMaxHeight: typeof panelWidget.options.getMaxHeight,
    hasGetMinHeight: typeof panelWidget.options.getMinHeight,
    minHeightAt1Row,
    minHeightAt3Rows: panelWidget.options.getMinHeight(),
    expectedAt1Row: nc.panelContentHeight(1) + 20,
    expectedAt3Rows: nc.panelContentHeight(3) + 20,
    rowCountAfter: rowsOf(node).length
  }
}

// --- Test K: the FLOOR holds -- growNodeToFitRows must never leave the
// node SMALLER than its current natural minimum, even when a rebuild
// restores an undersized `size` (module docstring's "A minimum height so
// the panel can never collapse to unusable" requirement -- e.g. a
// workflow saved back when this node still reported an exact, too-small
// height). ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  const saved = JSON.stringify({
    num_1: { name: 'a', value: 1, type: '*' },
    num_2: { name: 'b', value: 2, type: '*' }
  })
  node.widgets[0].value = saved
  node.size = [300, 10] // absurdly small -- below any real floor
  node.onConfigure({})
  dom.floorHolds = {
    rowCountAfter: rowsOf(node).length, // 2 saved + 1 spare
    sizeAfter: node.size[1],
    floorAfter: node.computeSize()[1]
  }
}

// --- Test L: a MANUAL height survives a rebuild (owner bug report
// 2026-09-01, THE bug this whole fix exists for) -- dragging the node
// taller, then a tab switch / undo / redo / reload (attach() then
// onConfigure(), litegraph's real ordering) must not snap the node back
// down to its bare natural height. ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  node.setSize([300, 900]) // the user's own drag, well past the natural floor
  const saved = JSON.stringify({
    num_1: { name: 'a', value: 1, type: '*' },
    num_2: { name: 'b', value: 2, type: '*' }
  })
  node.widgets[0].value = saved
  node.onConfigure({})
  dom.manualHeightSurvivesRebuild = {
    rowCountAfter: rowsOf(node).length,
    sizeAfter: node.size[1]
  }
}

// --- Test M: a manual height ALSO survives an ORGANIC row addition
// (typing past the last spare row) that doesn't itself need more room than
// the drag already provided -- growNodeToFitRows's Math.max, never an
// absolute overwrite (distributor.js's width-growth reasoning, mirrored
// for height here). The node grows by exactly one row's worth ON TOP OF
// the manual size, never resets to the bare floor. ---
{
  const node = makeFakeNode('{}')
  nc.attach(node)
  node.setSize([300, 900])
  const row1 = rowsOf(node)[0]
  row1.valueInput.value = '5'
  row1.valueInput.dispatch('input') // organic growth: 1 -> 2 rows
  dom.manualHeightSurvivesRowAdd = {
    rowCountAfter: rowsOf(node).length,
    sizeAfter: node.size[1]
  }
}


// ===========================================================================
// NESTED SUBGRAPHS (v1.2.0, owner ask 2026-10-03: "Make sure all of the nodes
// that can control other nodes also looks into nested nodes"; FORMAT.md
// section 7.10) -- Tests N-A..N-I. The fake Subgraph slots (SubgraphOutput
// .connect/.disconnect and friends) come from tests/nested_subgraph_io.mjs; the
// node/graph shapes are this harness's own. No percent signs in here: this
// whole string goes through Python's percent-formatting.
// ===========================================================================

/** A Subgraph whose OUTPUT slots are *outputs* (`[{name, type}]`), under a
 * fresh root graph. */
function makeFakeSubgraph(outputs) {
  const root = makeFakeGraph()
  const sub = io.asSubgraph(makeFakeGraph(), { name: 'Stage', rootGraph: root, outputs })
  return { root, sub }
}
const innerLinksOf = (sub) => [...sub.links.values()].filter((l) => l.target_id === -20)
const nestedState = (sub, node) => ({
  linkIds: sub.outputs[0].linkIds.length,
  nodeOutLinks: (node.outputs[0].links || []).length,
  tableLinks: innerLinksOf(sub).length
})
const tickMs = () => new Promise((resolve) => setTimeout(resolve, 5))

// --- N-A: a row wired to the subgraph OUTPUT: uncheck unplugs the inner
// link, re-check replugs it, the memory round-trips as {node: -20, input: NAME}.
{
  const { sub } = makeFakeSubgraph([{ name: 'steps_out', type: 'INT' }])
  const node = makeFakeNode('{}', 501)
  sub.register(node)
  nc.attach(node)
  sub.outputs[0].connect(node.outputs[0], node)
  node.__epsNcReload()
  const result = {
    before: nestedState(sub, node),
    collected: nc.collectOutputTargets(node, 0),
    badgeBefore: rowsOf(node)[0].typeEl.textContent
  }
  let row1 = rowsOf(node)[0]
  row1.enabledInput.checked = false
  row1.enabledInput.dispatch('change')
  const mapOff = JSON.parse(node.widgets[0].value)
  row1 = rowsOf(node)[0]
  result.off = {
    state: nestedState(sub, node),
    storedEnabled: nc.isRowEnabled(mapOff.num_1),
    storedLinks: nc.normalizeRememberedLinks(mapOff.num_1 && mapOff.num_1.links),
    checkbox: row1.enabledInput.checked,
    dimmed: row1.el.className.includes('epsnc-row-disabled'),
    isOutputConnected: nc.isOutputConnected(node.outputs[0])
  }
  row1.enabledInput.checked = true
  row1.enabledInput.dispatch('change')
  const mapOn = JSON.parse(node.widgets[0].value)
  const link = innerLinksOf(sub)[0]
  result.on = {
    state: nestedState(sub, node),
    linkOrigin: link && link.origin_id, linkTarget: link && link.target_id,
    linkSlot: link && link.target_slot,
    storedEnabled: nc.isRowEnabled(mapOn.num_1),
    storedLinks: nc.normalizeRememberedLinks(mapOn.num_1 && mapOn.num_1.links),
    checkbox: rowsOf(node)[0].enabledInput.checked,
    isOutputConnected: nc.isOutputConnected(node.outputs[0])
  }
  dom.nestedRowRoundTrip = result
}

// --- N-B: the Universal State Apply path against a subgraph output wire.
{
  const { sub } = makeFakeSubgraph([{ name: 'steps_out', type: 'INT' }])
  const node = makeFakeNode('{}', 511)
  sub.register(node)
  nc.attach(node)
  sub.outputs[0].connect(node.outputs[0], node)
  node.__epsNcReload()
  // stored OFF while the wire is still live -> detach, fresh targets captured
  node.widgets[0].value = JSON.stringify({
    num_1: { name: '', value: 0, type: '*', enabled: false }
  })
  node.__epsNcReload()
  const mapOff = JSON.parse(node.widgets[0].value)
  const detached = {
    state: nestedState(sub, node),
    remembered: nc.normalizeRememberedLinks(mapOff.num_1 && mapOff.num_1.links),
    checkbox: rowsOf(node)[0].enabledInput.checked
  }
  // stored ON + unwired + memory -> replug, memory forgotten after ONE attempt
  node.widgets[0].value = JSON.stringify({
    num_1: {
      name: '', value: 0, type: '*', enabled: true, links: [{ node: -20, input: 'steps_out' }]
    }
  })
  node.__epsNcReload()
  const mapOn = JSON.parse(node.widgets[0].value)
  const replugged = {
    state: nestedState(sub, node),
    remembered: nc.normalizeRememberedLinks(mapOn.num_1 && mapOn.num_1.links)
  }
  dom.nestedApply = { detached, replugged }
}

// --- N-C: replug is soft per item and never stomps.
{
  // somebody else's wire now sits on the subgraph output
  const { sub } = makeFakeSubgraph([{ name: 'steps_out', type: 'INT' }])
  const node = makeFakeNode('{}', 521)
  sub.register(node)
  nc.attach(node)
  sub.outputs[0].connect(node.outputs[0], node)
  node.__epsNcReload()
  let row1 = rowsOf(node)[0]
  row1.enabledInput.checked = false
  row1.enabledInput.dispatch('change')
  const other = makeFakeNode('{}', 522)
  sub.register(other)
  const otherLink = sub.outputs[0].connect(other.outputs[0], other)
  row1 = rowsOf(node)[0]
  row1.enabledInput.checked = true
  row1.enabledInput.dispatch('change')
  const claimed = {
    otherKept: sub.outputs[0].linkIds[0] === otherLink.id,
    originNow: innerLinksOf(sub)[0] && innerLinksOf(sub)[0].origin_id,
    nodeOutLinks: (node.outputs[0].links || []).length,
    storedLinks: nc.normalizeRememberedLinks((JSON.parse(node.widgets[0].value).num_1 || {}).links)
  }

  // the output it named no longer exists / this graph is not a subgraph at all
  const gone = makeFakeSubgraph([{ name: 'something_else', type: 'INT' }])
  const goneNode = makeFakeNode('{}', 523)
  gone.sub.register(goneNode)
  nc.attach(goneNode)
  let threw = null
  try {
    nc.reconnectRememberedTargets(goneNode, 0, [{ node: -20, input: 'steps_out' }])
    const plain = makeFakeGraph()
    const plainNode = makeFakeNode('{}', 524)
    plain.register(plainNode)
    nc.reconnectRememberedTargets(plainNode, 0, [{ node: -20, input: 'steps_out' }])
  } catch (e) { threw = String(e) }

  // one item throwing never blocks its neighbours
  const mixed = makeFakeSubgraph([{ name: 'steps_out', type: 'INT' }])
  const mixedNode = makeFakeNode('{}', 525)
  mixed.sub.register(mixedNode)
  const target = makeFakeTargetNode(526, 'cfg', 'FLOAT')
  mixed.sub.register(target)
  mixed.sub.outputs[0].connect = () => { throw new Error('boom') }
  let mixedThrew = null
  try {
    nc.reconnectRememberedTargets(mixedNode, 0, [
      { node: -20, input: 'steps_out' }, { node: 526, input: 'cfg' }])
  } catch (e) { mixedThrew = String(e) }

  // the type veto still applies to a replug onto a subgraph output typed IMAGE
  const veto = makeFakeSubgraph([{ name: 'img_out', type: 'IMAGE' }])
  const vetoNode = makeFakeNode('{}', 527)
  veto.sub.register(vetoNode)
  nc.attach(vetoNode)
  nc.reconnectRememberedTargets(vetoNode, 0, [{ node: -20, input: 'img_out' }])

  dom.nestedSoftReplug = {
    claimed, goneLinks: innerLinksOf(gone.sub).length, threw,
    mixedThrew, mixedNeighbourReplugged: target.inputs[0].link != null,
    vetoed: {
      tableLinks: innerLinksOf(veto.sub).length,
      nodeOutLinks: (vetoNode.outputs[0].links || []).length
    }
  }
}

// --- N-D: a graph that is NOT a Subgraph with a stray -20 link degrades to the
// old behaviour -- not remembered, not touched, never thrown.
{
  const attempt = (outputs) => {
    const graph = makeFakeGraph()
    const node = makeFakeNode('{}', 531)
    graph.register(node)
    if (outputs !== undefined) graph.outputs = outputs
    const link = {
      id: 9031, origin_id: node.id, origin_slot: 0, target_id: -20, target_slot: 0, type: '*'
    }
    graph.links.set(link.id, link)
    node.outputs[0].links = [link.id]
    let threw = null
    let collected = null
    try {
      collected = nc.collectOutputTargets(node, 0)
      nc.disconnectAllTargets(node, 0)
    } catch (e) { threw = String(e) }
    return {
      threw, collected, stillThere: graph.links.has(link.id),
      outLinks: node.outputs[0].links.length
    }
  }
  dom.nestedNotASubgraph = {
    noOutputs: attempt(undefined),
    objectShaped: attempt({}),
    noMethods: attempt([{ name: 'out', type: 'INT' }]),
    noName: attempt([{ name: '', type: 'INT', connect() {}, disconnect() {} }]),
    pure: {
      isLink: [-20, '-20', 5, undefined].map((id) => nc.isSubgraphOutputLink({ target_id: id })),
      nullLink: nc.isSubgraphOutputLink(null)
    }
  }
}

// --- N-E: type adoption (C) -- a SubgraphNode INPUT adopts its declared type;
// a wire into the subgraph OUTPUT has no node (getNodeById is null), only the
// link's recorded type, and nothing throws.
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 541)
  graph.register(node)
  const sg = makeFakeTargetNode(542, 'steps', 'INT') // an ordinary node to the graph
  sg.subgraph = io.asSubgraph(makeFakeGraph(), {
    name: 'Inner', rootGraph: graph, inputs: [{ name: 'steps', type: 'INT' }]
  })
  graph.register(sg)
  nc.attach(node)
  node.connect(0, sg, 0)
  node.__epsNcReload()
  const storedOf = (n) => (JSON.parse(n.widgets[0].value).num_1 || {})
  const intoSubgraphNode = {
    badge: rowsOf(node)[0].typeEl.textContent, stored: storedOf(node).type
  }
  let row1 = rowsOf(node)[0]
  row1.enabledInput.checked = false
  row1.enabledInput.dispatch('change')
  const off = {
    wired: sg.inputs[0].link != null,
    remembered: nc.normalizeRememberedLinks(storedOf(node).links)
  }
  row1 = rowsOf(node)[0]
  row1.enabledInput.checked = true
  row1.enabledInput.dispatch('change')
  const on = { wired: sg.inputs[0].link != null, badge: rowsOf(node)[0].typeEl.textContent }

  const { sub } = makeFakeSubgraph([{ name: 'out', type: '*' }])
  const inner = makeFakeNode('{}', 543)
  sub.register(inner)
  nc.attach(inner)
  sub.outputs[0].connect(inner.outputs[0], inner)
  let threw = null
  try { inner.__epsNcReload() } catch (e) { threw = String(e) }
  const untyped = {
    threw, badge: rowsOf(inner)[0].typeEl.textContent, stored: storedOf(inner).type
  }
  // the same wire, recorded with a concrete type: adopted from link.type
  innerLinksOf(sub)[0].type = 'INT'
  inner.__epsNcReload()
  const typed = {
    badge: rowsOf(inner)[0].typeEl.textContent,
    nullIds: [sub.getNodeById(-10), sub.getNodeById(-20)]
  }
  dom.nestedAdoption = { intoSubgraphNode, off, on, untyped, typed }
}

// --- N-F: the connection hook re-syncs a row whose subgraph output the USER
// unplugged, even though SubgraphOutput.disconnect() reports the SubgraphOutput
// (named by the user, not num_N) as `slot`.
{
  const { sub } = makeFakeSubgraph([{ name: 'my_steps', type: 'INT' }])
  const node = makeFakeNode('{}', 551)
  sub.register(node)
  nc.attach(node)
  sub.outputs[0].connect(node.outputs[0], node)
  await tickMs()
  innerLinksOf(sub)[0].type = 'INT'
  node.__epsNcReload()
  const badgeWired = rowsOf(node)[0].typeEl.textContent
  sub.outputs[0].disconnect() // the user drags the wire off the subgraph output
  await tickMs()
  dom.nestedUserUnplug = { badgeWired, badgeAfter: rowsOf(node)[0].typeEl.textContent }
}


// ===========================================================================
// BOOLEAN ROWS (owner ask 2026-10-25: "For the number controller node it would
// be useful if one of the options was a boolean. A user would need to input a
// 0 or 1 but it could hook into boolean inputs that accept true or false.") --
// Tests B-A..B-J. Every top-level name here starts with `b` or lives in a
// block, so nothing collides with the sections above. No percent signs in
// here: this whole string goes through Python's percent-formatting.
// ===========================================================================

const bd = (dom.bool = {})
const bToasts = []
app.extensionManager = { toast: { add: (t) => bToasts.push(t) } }
const bStored = (node, key = 'num_1') => JSON.parse(node.widgets[0].value)[key] || {}
/** What a row SHOWS: badge, tooltips, the box, the true/false word. */
const bView = (row) => ({
  badge: row.typeEl.textContent,
  badgeTitle: row.typeEl.title,
  badgeClass: row.typeEl.className,
  box: row.valueInput.value,
  boxTitle: row.valueInput.title,
  stateText: row.stateEl.textContent,
  stateClass: row.stateEl.className
})
/** Typing into a row's value box the way a user does: focus, edit, input event. */
const bType = (node, rowIndex, text) => {
  const row = rowsOf(node)[rowIndex]
  fakeDocument.activeElement = row.valueInput
  row.valueInput.value = text
  row.valueInput.dispatch('input')
}
const bBlur = (node, rowIndex) => rowsOf(node)[rowIndex].valueInput.blur()
/** What litegraph's `connect` does around the veto: ask `onConnectOutput`
 * first, and only make a link when it does not answer exactly `false`. */
const bVetoedConnect = (node) => {
  const rawConnect = node.connect.bind(node)
  node.connect = function (slot, target, targetSlot) {
    const input = target.inputs[targetSlot]
    const verdict = this.onConnectOutput
      ? this.onConnectOutput(slot, input.type, input, target, targetSlot)
      : undefined
    if (verdict === false) {
      return null
    }
    return rawConnect(slot, target, targetSlot)
  }
}
const bVerdict = (result) => (result === false ? 'refused' : 'allowed')

// --- B-A: ADOPTION. An untyped row holding 2.5 is wired into a BOOLEAN
// socket (a toggle WIDGET's socket): it adopts BOOLEAN, the badge says BOOL,
// the box re-snaps to 1 with a `true` word beside it -- while `values` still
// STORES 2.5 (INT's rule), so unwiring or rewiring to a FLOAT gets it back.
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'gate', value: 2.5, type: '*' } }), 601)
  graph.register(node)
  const toggle = makeFakeTargetNode(602, 'enabled', 'BOOLEAN')
  toggle.inputs[0].widget = { name: 'enabled' }
  graph.register(toggle)
  nc.attach(node)
  const untyped = bView(rowsOf(node)[0])

  node.connect(0, toggle, 0)
  node.__epsNcReload()
  const wired = bView(rowsOf(node)[0])
  const wiredStored = bStored(node)
  const wiredOutput = { type: node.outputs[0].type, label: node.outputs[0].label }

  toggle.disconnectInput(0)
  node.__epsNcReload()
  const unwired = bView(rowsOf(node)[0])

  const cfg = makeFakeTargetNode(603, 'cfg', 'FLOAT')
  graph.register(cfg)
  node.connect(0, cfg, 0)
  node.__epsNcReload()
  const asFloat = bView(rowsOf(node)[0])
  bd.adoption = { untyped, wired, wiredStored, wiredOutput, unwired, asFloat }
}

// --- B-B: TYPING in a BOOLEAN row. 0/1 and the words commit (snapped to 1/0),
// any other complete number snaps, junk and half-typed words keep the previous
// value (the existing incomplete-input path) and the box reverts on blur. A
// row that is NOT boolean keeps its old numeric rules exactly.
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'gate', value: 1, type: '*' } }), 611)
  graph.register(node)
  const toggle = makeFakeTargetNode(612, 'enabled', 'BOOLEAN')
  graph.register(toggle)
  nc.attach(node)
  node.connect(0, toggle, 0)
  node.__epsNcReload()

  const steps = []
  const probe = (text) => {
    bType(node, 0, text)
    const row = rowsOf(node)[0]
    steps.push({
      typed: text, stored: bStored(node).value, boxWhileFocused: row.valueInput.value,
      stateText: row.stateEl.textContent
    })
  }
  const typed = ['0', 'true', 'off', 'YES', 'No', 'ON', '2.5', '-1', '0.0', '-', 'maybe', 'tr', '']
  for (const text of typed) {
    probe(text)
  }
  probe('1')
  bBlur(node, 0)
  const afterBlur = bView(rowsOf(node)[0])

  // junk typed over a good value reverts on blur to the last COMMITTED value
  bType(node, 0, 'maybe')
  bBlur(node, 0)
  const afterJunkBlur = bView(rowsOf(node)[0])

  // a plain unwired row: a word is kept as TEXT there (2026-12-08), numbers stay numbers
  const plain = makeFakeNode(JSON.stringify({ num_1: { name: '', value: 5, type: '*' } }), 613)
  graph.register(plain)
  nc.attach(plain)
  bType(plain, 0, 'true')
  const plainWord = bStored(plain).value
  bType(plain, 0, '2.5')
  const plainFraction = bStored(plain).value

  // an INT row keeps its old rules too: the fraction is stored, only DISPLAYED snapped
  const intNode = makeFakeNode('{}', 614)
  graph.register(intNode)
  const stepsIn = makeFakeTargetNode(615, 'steps', 'INT')
  graph.register(stepsIn)
  nc.attach(intNode)
  intNode.connect(0, stepsIn, 0)
  intNode.__epsNcReload()
  bType(intNode, 0, 'true')
  const intWord = bStored(intNode).value
  bType(intNode, 0, '2.5')
  const intFraction = bStored(intNode).value
  bBlur(intNode, 0)
  const intShown = bView(rowsOf(intNode)[0])

  bd.typing = {
    steps, afterBlur, afterJunkBlur, plainWord, plainFraction, intWord, intFraction, intShown
  }
}

// --- B-C: THE VETO. One row = one KIND. A row feeding a BOOLEAN socket refuses
// INT/FLOAT and vice versa, judged from the row's LIVE links (so it holds in
// the window where output.type is still the wildcard); INT with FLOAT is the
// same kind and stays allowed exactly as before; unions, generics, unwired
// rows and a chained original hook behave as documented.
{
  const askAll = (node, types) => {
    const result = {}
    for (const type of types) {
      result[type] = bVerdict(node.onConnectOutput(0, type, { type }, null, 0))
    }
    return result
  }
  const TYPES = [
    'INT', 'FLOAT', 'BOOLEAN', 'int', 'boolean', 'INT,BOOLEAN', '*', '', 'STRING', 'IMAGE'
  ]

  const makeRow = (targetType, reconcile) => {
    const graph = makeFakeGraph()
    const node = makeFakeNode('{}', 621)
    graph.register(node)
    nc.attach(node)
    if (targetType) {
      const target = makeFakeTargetNode(622, 'in', targetType)
      graph.register(target)
      node.connect(0, target, 0)
      if (reconcile) node.__epsNcReload()
    }
    return node
  }

  const boolFirst = makeRow('BOOLEAN', false)
  const boolFirstOutputType = boolFirst.outputs[0].type
  bToasts.length = 0
  const boolFirstVerdicts = askAll(boolFirst, TYPES)
  const boolFirstToasts = bToasts.map((t) => t.detail)

  bd.veto = {
    boolFirstOutputType,
    boolFirst: boolFirstVerdicts,
    boolFirstToasts,
    boolFirstReconciled: askAll(makeRow('BOOLEAN', true), TYPES),
    intFirst: askAll(makeRow('INT', false), TYPES),
    floatFirst: askAll(makeRow('FLOAT', true), TYPES),
    unwired: askAll(makeRow(null, true), TYPES)
  }

  // the chained, previously-installed hook is still consulted
  const graph = makeFakeGraph()
  const chained = makeFakeNode('{}', 623)
  chained.onConnectOutput = function () { return 'original-hook-answer' }
  graph.register(chained)
  nc.attach(chained)
  bd.vetoChained = {
    allowed: chained.onConnectOutput(0, 'BOOLEAN', {}, null, 0),
    refusedBeforeTheHook: chained.onConnectOutput(0, 'MODEL', {}, null, 0)
  }
}

// --- B-D: a REPLUG that would mix kinds is guarded by the same veto. A row
// switched off remembers a BOOLEAN socket and an INT socket (a hand-edited
// memory; the UI can no longer build this): re-ticking reconnects the first and
// the veto declines the second, through the real connect path, softly.
{
  const graph = makeFakeGraph()
  const memory = [{ node: 632, input: 'enabled' }, { node: 633, input: 'steps' }]
  const node = makeFakeNode(
    JSON.stringify({ num_1: { name: 'gate', value: 1, type: '*', enabled: false, links: memory } }),
    631
  )
  graph.register(node)
  const toggle = makeFakeTargetNode(632, 'enabled', 'BOOLEAN')
  const steps = makeFakeTargetNode(633, 'steps', 'INT')
  graph.register(toggle)
  graph.register(steps)
  bVetoedConnect(node)
  nc.attach(node)
  bToasts.length = 0
  const row = rowsOf(node)[0]
  row.enabledInput.checked = true
  row.enabledInput.dispatch('change')
  bd.replugMix = {
    toggleWired: toggle.inputs[0].link != null,
    stepsWired: steps.inputs[0].link != null,
    toastCount: bToasts.length,
    storedType: bStored(node).type,
    badge: rowsOf(node)[0].typeEl.textContent
  }
}

// --- B-E: UNTICK / RE-TICK a BOOLEAN row (checkbox feature unchanged): the
// wire goes, the row reads `any` with no true/false word, and re-ticking puts
// the SAME wire back and the row is BOOLEAN again with its number intact.
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'gate', value: 1, type: '*' } }), 641)
  graph.register(node)
  const toggle = makeFakeTargetNode(642, 'enabled', 'BOOLEAN')
  graph.register(toggle)
  nc.attach(node)
  node.connect(0, toggle, 0)
  node.__epsNcReload()
  const on = bView(rowsOf(node)[0])

  let row = rowsOf(node)[0]
  row.enabledInput.checked = false
  row.enabledInput.dispatch('change')
  const offMap = bStored(node)
  const off = {
    view: bView(rowsOf(node)[0]),
    wired: toggle.inputs[0].link != null,
    remembered: nc.normalizeRememberedLinks(offMap.links),
    enabled: nc.isRowEnabled(offMap),
    outputType: node.outputs[0].type
  }
  row = rowsOf(node)[0]
  row.enabledInput.checked = true
  row.enabledInput.dispatch('change')
  const backMap = bStored(node)
  const back = {
    view: bView(rowsOf(node)[0]),
    wired: toggle.inputs[0].link != null,
    sameTarget: graph.links.get(toggle.inputs[0].link)?.target_id === 642,
    storedType: backMap.type,
    storedValue: backMap.value,
    remembered: nc.normalizeRememberedLinks(backMap.links)
  }
  bd.untick = { on, off, back }
}

// --- B-F: UNIVERSAL STATE. Applying a state whose row is BOOLEAN (and later
// one that switches it off) repaints and re-wires like any other row.
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 651)
  graph.register(node)
  const toggle = makeFakeTargetNode(652, 'enabled', 'BOOLEAN')
  graph.register(toggle)
  nc.attach(node)
  node.connect(0, toggle, 0)
  node.__epsNcReload()
  node.widgets[0].value = JSON.stringify({ num_1: { name: 'gate', value: 0, type: 'BOOLEAN' } })
  node.__epsNcReload()
  const appliedOff = bView(rowsOf(node)[0])
  node.widgets[0].value = JSON.stringify({ num_1: { name: 'gate', value: 1, type: 'BOOLEAN' } })
  node.__epsNcReload()
  const appliedOn = bView(rowsOf(node)[0])
  node.widgets[0].value = JSON.stringify({
    num_1: { name: 'gate', value: 1, type: 'BOOLEAN', enabled: false }
  })
  node.__epsNcReload()
  bd.apply = {
    appliedOff, appliedOn,
    detached: toggle.inputs[0].link == null,
    remembered: nc.normalizeRememberedLinks(bStored(node).links)
  }
}

// --- B-G: LINK COLOUR comes from the generic by-type lookup: a BOOLEAN row's
// link takes the BOOLEAN colour, an INT row's the INT colour. (LGraphCanvas is
// a browser global; set for this block only.)
{
  globalThis.LGraphCanvas = { link_type_colors: { BOOLEAN: '#boolcolor', INT: '#intcolor' } }
  try {
    const graph = makeFakeGraph()
    // row 2 holds content so the panel really has an output 2 to wire (attach()
    // prunes the fake's 16 raw outputs down to the visible rows)
    const node = makeFakeNode(JSON.stringify({ num_2: { name: 'b', value: 1, type: '*' } }), 661)
    graph.register(node)
    const toggle = makeFakeTargetNode(662, 'enabled', 'BOOLEAN')
    const steps = makeFakeTargetNode(663, 'steps', 'INT')
    graph.register(toggle)
    graph.register(steps)
    nc.attach(node)
    node.connect(0, toggle, 0)
    node.connect(1, steps, 0)
    node.__epsNcReload()
    bd.colour = {
      boolean: graph.links.get(toggle.inputs[0].link)?.color,
      int: graph.links.get(steps.inputs[0].link)?.color
    }
  } finally {
    delete globalThis.LGraphCanvas
  }
}

// --- B-H: NOTHING STRUCTURAL MOVES. A BOOLEAN row at the ceiling keeps its
// positional output, the node gains no widget (the type lives in `values`),
// and the stored entry is the same {name, value, type} shape.
{
  const graph = makeFakeGraph()
  // content in row 16 so the panel grows to the full 16 outputs before wiring
  const node = makeFakeNode(JSON.stringify({ num_16: { name: 'last', value: 1, type: '*' } }), 671)
  graph.register(node)
  const toggle = makeFakeTargetNode(672, 'enabled', 'BOOLEAN')
  graph.register(toggle)
  nc.attach(node)
  node.connect(15, toggle, 0)
  node.__epsNcReload()
  bd.structure = {
    outputCount: node.outputs.length,
    last: { name: node.outputs[15].name, type: node.outputs[15].type },
    widgetNames: node.widgets.map((w) => w.name),
    storedKeys: Object.keys(bStored(node, 'num_16')).sort(),
    storedType: bStored(node, 'num_16').type
  }
}

// --- B-I: NESTED. A row wired into a SubgraphNode INPUT declared BOOLEAN adopts
// BOOLEAN and survives untick/re-tick; a row feeding a BOOLEAN socket inside a
// subgraph cannot also be wired to a subgraph OUTPUT typed INT (the veto runs
// on the SubgraphOutput.connect path too).
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 681)
  graph.register(node)
  const sg = makeFakeTargetNode(682, 'enabled', 'BOOLEAN')
  sg.subgraph = io.asSubgraph(makeFakeGraph(), {
    name: 'Inner', rootGraph: graph, inputs: [{ name: 'enabled', type: 'BOOLEAN' }]
  })
  graph.register(sg)
  nc.attach(node)
  node.connect(0, sg, 0)
  node.__epsNcReload()
  const intoSubgraphNode = bView(rowsOf(node)[0])
  let row = rowsOf(node)[0]
  row.enabledInput.checked = false
  row.enabledInput.dispatch('change')
  const offWired = sg.inputs[0].link != null
  row = rowsOf(node)[0]
  row.enabledInput.checked = true
  row.enabledInput.dispatch('change')
  const backView = bView(rowsOf(node)[0])
  const backWired = sg.inputs[0].link != null

  // inside a subgraph: BOOLEAN socket first, then an INT-typed subgraph output
  const { sub } = makeFakeSubgraph([{ name: 'steps_out', type: 'INT' }])
  const inner = makeFakeNode('{}', 683)
  sub.register(inner)
  const innerToggle = makeFakeTargetNode(684, 'enabled', 'BOOLEAN')
  sub.register(innerToggle)
  nc.attach(inner)
  inner.connect(0, innerToggle, 0)
  const refused = sub.outputs[0].connect(inner.outputs[0], inner)

  // a BOOLEAN-typed subgraph output is the same kind: allowed, and adopted
  // from the link's recorded type
  const same = makeFakeSubgraph([{ name: 'gate_out', type: 'BOOLEAN' }])
  const innerSame = makeFakeNode('{}', 685)
  same.sub.register(innerSame)
  nc.attach(innerSame)
  innerSame.outputs[0].type = 'BOOLEAN'
  const link = same.sub.outputs[0].connect(innerSame.outputs[0], innerSame)
  innerSame.__epsNcReload()
  bd.nested = {
    intoSubgraphNode, offWired, backWired, backBadge: backView.badge,
    refused: refused === undefined, refusedInnerLinks: innerLinksOf(sub).length,
    sameKindLinked: !!link, sameKindBadge: rowsOf(innerSame)[0].typeEl.textContent,
    sameKindStored: bStored(innerSame).type
  }
}

// --- B-J: MIXED WIRING THAT NEVER WENT THROUGH THE VETO (a hand-edited or
// scripted workflow). Nothing is disconnected; the first concrete type wins
// (today's rule) and a plain-words warning is logged once.
{
  const warns = []
  const realWarn = console.warn
  console.warn = (...args) => warns.push(args.join(' '))
  try {
    const graph = makeFakeGraph()
    const node = makeFakeNode('{}', 691)
    graph.register(node)
    const steps = makeFakeTargetNode(692, 'steps', 'INT')
    const toggle = makeFakeTargetNode(693, 'enabled', 'BOOLEAN')
    graph.register(steps)
    graph.register(toggle)
    nc.attach(node)
    // A hand-edited workflow's links never went through the veto.
    const veto = node.onConnectOutput
    node.onConnectOutput = null
    node.connect(0, steps, 0)
    node.connect(0, toggle, 0)
    node.onConnectOutput = veto
    node.__epsNcReload()
    node.__epsNcReload()
    bd.mixedLoad = {
      badge: rowsOf(node)[0].typeEl.textContent,
      storedType: bStored(node).type,
      stepsWired: steps.inputs[0].link != null,
      toggleWired: toggle.inputs[0].link != null,
      warnings: warns.filter((w) => w.includes('mismatched wired types'))
    }
  } finally {
    console.warn = realWarn
  }
}

// --- pure helpers added for BOOLEAN -----------------------------------------
out.pure.parseBoolean = %(parse_boolean_inputs)s.map((v) => nc.parseBooleanInput(v))
out.pure.kindsOfType = %(kinds_inputs)s.map((v) => nc.kindsOfType(v))
out.pure.wouldMixKinds = %(would_mix_inputs)s.map(([a, b]) => nc.wouldMixKinds(a, b))
out.pure.stateText = %(state_text_inputs)s.map(([t, v]) => nc.stateTextFor(t, v))
out.pure.storedJsonType = %(stored_type_inputs)s.map((v) => nc.storedJsonType(v))
out.pure.snapToBoolean = %(snap_inputs)s.map((v) => nc.snapToBoolean(v))
out.pure.snapToBooleanJunk = [NaN, Infinity, -Infinity, null, undefined, '1', true, {}, [1]]
  .map((v) => nc.snapToBoolean(v))
out.pure.messages = {
  boolThenInt: nc.mixRefusalMessage('BOOLEAN', 'INT'),
  intThenBool: nc.mixRefusalMessage('INT', 'BOOLEAN'),
  floatThenBool: nc.mixRefusalMessage('float', 'boolean')
}
out.pure.valueTooltips = {
  boolean: nc.tooltipForValue('BOOLEAN'),
  int: nc.tooltipForValue('INT'),
  wildcard: nc.tooltipForValue('*')
}

// ---------------------------------------------------------------------------
// Text rows (owner ask 2026-12-08) -- Tests N-T. Each drives the REAL
// attach() + the real connection hook against targets that have a widget.
// ---------------------------------------------------------------------------

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
async function wire(node, slot, target) {
  const link = node.connect(slot, target, 0)
  if (link) {
    node.onConnectionsChange('output', slot, true, link, node.outputs[slot])
    await settle()
  }
  return link
}
function typeInto(input, text) {
  fakeDocument.activeElement = input
  input.value = text
  input.dispatch('input')
}
const stored = (node, n = 1) => JSON.parse(node.widgets[0].value)['num_' + n]

// --- Test N: a blank row wired into a text input takes that input's own
// text; typing then stores exactly what was typed. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 501)
  graph.register(node)
  const target = makeFakeTargetNode(502, 'filename_prefix', 'STRING', { value: 'ComfyUI' })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  const row = rowsOf(node)[0]
  const result = {
    storedAfterWire: stored(node),
    boxAfterWire: row.valueInput.value,
    badge: row.typeEl.textContent,
    rowClass: row.el.className,
    inputmode: row.valueInput.getAttribute('inputmode'),
    outputType: node.outputs[0].type
  }
  typeInto(row.valueInput, 'shot 07')
  result.storedAfterTyping = stored(node)
  typeInto(row.valueInput, '')
  result.storedAfterEmptying = stored(node)
  typeInto(row.valueInput, '30')
  result.storedAfterDigits = stored(node)
  dom.textRow = result
}

// --- Test O: a row already holding a number, wired into a text input, sends
// that number as text. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'n', value: 7.5, type: '*' } }), 511)
  graph.register(node)
  const target = makeFakeTargetNode(512, 'text', 'STRING', { value: 'old prompt' })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  dom.numberIntoText = { stored: stored(node), box: rowsOf(node)[0].valueInput.value }
}

// --- Test P: an unwired row keeps typed text; text that is not a number is
// refused by a number input and accepted by a text input; text that IS a
// number converts when it reaches a number input. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 521)
  graph.register(node)
  const steps = makeFakeTargetNode(522, 'steps', 'INT', { value: 20 })
  const prefix = makeFakeTargetNode(523, 'filename_prefix', 'STRING', { value: 'ComfyUI' })
  graph.register(steps)
  graph.register(prefix)
  nc.attach(node)
  const row = () => rowsOf(node)[0]
  typeInto(row().valueInput, 'portrait')
  const result = { storedUnwired: stored(node), rowClassUnwired: row().el.className }
  result.intoNumberRefused = (await wire(node, 0, steps)) === null
  result.stepsStillUnwired = steps.inputs[0].link === null
  result.intoTextAccepted = (await wire(node, 0, prefix)) !== null
  result.storedAfterText = stored(node) // keeps 'portrait', does NOT take 'ComfyUI'
  // One row, one kind: now it feeds text, a number input is refused.
  result.mixRefused = (await wire(node, 0, steps)) === null

  const node2 = makeFakeNode(JSON.stringify({ num_1: { name: '', value: '30', type: '*' } }), 524)
  graph.register(node2)
  nc.attach(node2)
  result.numericTextAccepted = (await wire(node2, 0, steps)) !== null
  result.numericTextStored = stored(node2)
  dom.unwiredText = result
}

// --- Test Q: a dropdown. The row takes the dropdown's current choice; a
// value that is not in its list is marked, explained, and said once. ---
{
  const toasts = []
  const { app } = await import('./scripts/app.js')
  app.extensionManager = { toast: { add: (t) => toasts.push(t) } }
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 531)
  graph.register(node)
  const sampler = makeFakeTargetNode(532, 'sampler_name', 'COMBO', {
    value: 'euler',
    options: { values: ['euler', 'heun', 'dpmpp_2m'] }
  })
  graph.register(sampler)
  nc.attach(node)
  await wire(node, 0, sampler)
  const row = rowsOf(node)[0]
  const result = {
    storedAfterWire: stored(node),
    badge: row.typeEl.textContent,
    classOk: row.valueInput.className,
    titleOk: row.valueInput.title
  }
  typeInto(row.valueInput, 'eulr')
  result.storedBad = stored(node)
  result.classBad = row.valueInput.className
  result.titleBad = row.valueInput.title
  row.valueInput.blur()
  row.valueInput.blur() // the same problem is not said twice
  result.toastsAfterBad = toasts.map((t) => t.detail)
  typeInto(row.valueInput, 'heun')
  row.valueInput.blur()
  result.classFixed = row.valueInput.className
  result.toastCountAfterFix = toasts.length
  app.extensionManager = undefined
  dom.dropdown = result
}

// --- Test Q2 (v1): text meets an on/off input. An unwired row holding an
// on/off word becomes that switch; any other text is refused with a toast. ---
{
  const toasts = []
  const { app } = await import('./scripts/app.js')
  app.extensionManager = { toast: { add: (t) => toasts.push(t) } }
  const graph = makeFakeGraph()
  const node = makeFakeNode(
    JSON.stringify({
      num_1: { name: 'gate', value: 'off', type: '*' },
      num_2: { name: 'look', value: 'portrait', type: '*' }
    }),
    541
  )
  graph.register(node)
  const toggleA = makeFakeTargetNode(542, 'enabled', 'BOOLEAN')
  const toggleB = makeFakeTargetNode(543, 'enabled', 'BOOLEAN')
  graph.register(toggleA)
  graph.register(toggleB)
  nc.attach(node)
  await wire(node, 0, toggleA)
  const refused = node.connect(1, toggleB, 0)
  dom.textMeetsBoolean = {
    wordRow: JSON.parse(node.widgets[0].value).num_1,
    wordBox: rowsOf(node)[0].valueInput.value,
    wordState: rowsOf(node)[0].stateEl.textContent,
    refused: refused == null,
    refusedWired: toggleB.inputs[0].link != null,
    toasts: toasts.map((t) => t.detail)
  }
  app.extensionManager = undefined
}

// --- Test R: untick and tick a text row -- the text and the wire come back. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 541)
  graph.register(node)
  const target = makeFakeTargetNode(542, 'filename_prefix', 'STRING', { value: 'ComfyUI' })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  const row = rowsOf(node)[0]
  typeInto(row.valueInput, 'shot')
  row.valueInput.blur()
  row.enabledInput.checked = false
  row.enabledInput.dispatch('change')
  const result = { unpluggedOff: target.inputs[0].link === null, storedOff: stored(node).value, typeOff: stored(node).type }
  row.enabledInput.checked = true
  row.enabledInput.dispatch('change')
  result.pluggedOn = target.inputs[0].link !== null
  result.storedOn = { value: stored(node).value, type: stored(node).type }
  // While unticked the row still holds text for a text input: digits typed
  // now must not lose their leading zeros before the tick plugs it back.
  row.enabledInput.checked = false
  row.enabledInput.dispatch('change')
  typeInto(row.valueInput, '0007')
  row.valueInput.blur()
  row.enabledInput.checked = true
  row.enabledInput.dispatch('change')
  result.digitsTypedWhileOff = { value: stored(node).value, type: stored(node).type }
  dom.textRowToggle = result
}

// --- Test U: a row wired into a number-only union input (`INT,FLOAT`) is
// stored untyped, but it is still a number row: text is not accepted. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 571)
  graph.register(node)
  const target = makeFakeTargetNode(572, 'value', 'INT,FLOAT', { value: 1 })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  const row = rowsOf(node)[0]
  typeInto(row.valueInput, '12')
  typeInto(row.valueInput, 'portrait')
  dom.unionNumberRow = { stored: stored(node) }
}

// --- Test V: naming a row and then wiring it is the usual order -- a named
// row still holding 0 takes the input's own text too. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode(JSON.stringify({ num_1: { name: 'prefix', value: 0, type: '*' } }), 581)
  graph.register(node)
  const target = makeFakeTargetNode(582, 'filename_prefix', 'STRING', { value: 'ComfyUI' })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  dom.namedBlankRow = { stored: stored(node) }
}

// --- Test S: a saved text row restores as it was (attach, then configure). ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 551)
  graph.register(node)
  const target = makeFakeTargetNode(552, 'filename_prefix', 'STRING', { value: 'ComfyUI' })
  graph.register(target)
  nc.attach(node)
  node.connect(0, target, 0)
  node.widgets[0].value = JSON.stringify({ num_1: { name: 'prefix', value: '0', type: 'STRING' } })
  node.onConfigure({ id: 551 })
  dom.textRowRestore = { stored: stored(node), box: rowsOf(node)[0].valueInput.value }
}

// --- Test T: a Universal State writes text onto a row wired to a number
// input: nothing is converted silently, and the box says what will happen. ---
{
  const graph = makeFakeGraph()
  const node = makeFakeNode('{}', 561)
  graph.register(node)
  const target = makeFakeTargetNode(562, 'steps', 'INT', { value: 20 })
  graph.register(target)
  nc.attach(node)
  await wire(node, 0, target)
  node.widgets[0].value = JSON.stringify({ num_1: { name: '', value: 'portrait', type: 'INT' } })
  node.__epsNcReload()
  const row = rowsOf(node)[0]
  dom.textOnNumberRow = { stored: stored(node), cls: row.valueInput.className, title: row.valueInput.title }
}

process.stdout.write(JSON.stringify(out))
"""


@pytest.fixture(scope="module")
def number_controller_api(tmp_path_factory: pytest.TempPathFactory) -> dict:
    """Runs the probe against the REAL number_controller.js in a served-layout
    tmp dir (tests/test_distributor_js.py's own docstring explains why the
    layout depth matters: get it wrong and Node cannot resolve the module's
    imports at all)."""
    layout = tmp_path_factory.mktemp("web_root")

    module_dir = layout / "extensions" / "comfyui-epsnodes" / "eps_image"
    module_dir.mkdir(parents=True)
    shutil.copyfile(NUMBER_CONTROLLER_JS, module_dir / "number_controller.js")
    shutil.copyfile(NUMBER_CONTROLLER_JS.parent / "value_runs.js", module_dir / "value_runs.js")

    scripts = layout / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    (scripts / "app.js").write_text("export const app = {}\n", encoding="utf-8")

    # number_controller.js's second import. v1.2.0 (nested reach) it also takes
    # `SUBGRAPH_OUTPUT_ID` from the REAL api.js, so the real module sits next to
    # a thin stub that re-exports it and shadows only the pub/sub the probe does
    # not drive (Test C invokes the `__epsNcReload` seam directly, same as the
    # real subscriber callback would; a local export beats an `export *` of the
    # same name). The real api.js imports ../version.js and scripts/app.js +
    # scripts/api.js, so those sit in the layout too.
    lora_library = layout / "extensions" / "comfyui-epsnodes" / "lora_library"
    lora_library.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(WEB / "lora_library" / "api.js", lora_library / "api_real.js")
    shutil.copyfile(WEB / "lora_library" / "version.js", lora_library / "version.js")
    (scripts / "api.js").write_text("export const api = {}\n", encoding="utf-8")
    shutil.copyfile(NESTED_SUBGRAPH_IO_MJS, layout / "nested_subgraph_io.mjs")
    shutil.copyfile(PANEL_HELPERS_JS, lora_library / "panel_helpers.js")
    # The REAL logger + toast live in api.js; only the subscription is a no-op,
    # in the `api.js` stub that re-exports them from the real copy.
    shutil.copyfile(PANEL_HELPERS_JS.parent / "api.js", lora_library / "api_real.js")
    shutil.copyfile(PANEL_HELPERS_JS.parent / "version.js", lora_library / "version.js")
    (scripts / "api.js").write_text("export const api = {}\n", encoding="utf-8")
    (lora_library / "api.js").write_text(
        "export * from './api_real.js'\n"
        "export function subscribeWidgetsChangedExternally(handler) {}\n",
        encoding="utf-8",
    )

    probe = layout / "probe.mjs"
    probe.write_text(
        PROBE_JS
        % {
            "parse_values_inputs": json.dumps([v for v, _ in PARSE_VALUES_CASES]),
            "round_trip_maps": json.dumps(
                [expected for _, expected in PARSE_VALUES_CASES if expected]
            ),
            "slot_content_inputs": json.dumps([v for v, _ in SLOT_CARRIES_CONTENT_CASES]),
            "is_row_enabled_inputs": json.dumps([v for v, _ in IS_ROW_ENABLED_CASES]),
            "normalize_links_inputs": json.dumps([v for v, _ in NORMALIZE_REMEMBERED_LINKS_CASES]),
            "row_count_inputs": json.dumps([[m, w] for m, w, _ in ROW_COUNT_CASES]),
            "slot_occupied_inputs": json.dumps([e for e, _ in SLOT_IS_OCCUPIED_CASES]),
            "label_inputs": json.dumps([[n, i] for n, i, _ in LABEL_FOR_SLOT_CASES]),
            "parse_numeric_inputs": json.dumps([v for v, _ in PARSE_NUMERIC_INPUT_CASES]),
            "round_half_inputs": json.dumps([v for v, _ in ROUND_HALF_AWAY_CASES]),
            "display_value_inputs": json.dumps([list(v) for v, _ in DISPLAY_VALUE_CASES]),
            "is_allowed_inputs": json.dumps([v for v, _ in IS_ALLOWED_TYPE_CASES]),
            "resolve_adopted_inputs": json.dumps([v for v, _ in RESOLVE_ADOPTED_TYPE_CASES]),
            "json_type_inputs": json.dumps([v for v, _ in JSON_TYPE_FOR_CASES]),
            "type_badge_inputs": json.dumps([v for v, _ in TYPE_BADGE_FOR_CASES]),
            "value_from_typing_inputs": json.dumps([[t, j] for t, j, _ in VALUE_FROM_TYPING_CASES]),
            "value_for_adopted_inputs": json.dumps(
                [[v, j] for v, j, _ in VALUE_FOR_ADOPTED_TYPE_CASES]
            ),
            "cannot_feed_inputs": json.dumps([[v, k] for v, k, _ in TEXT_CANNOT_FEED_CASES]),
            "combo_inputs": json.dumps([[v, o] for v, o, _ in COMBO_MISMATCH_CASES]),
            "typing_type_inputs": json.dumps([[e, t] for e, t, _ in TYPING_TYPE_FOR_CASES]),
            "link_cases": ", ".join(js for _, js, _ in OUTPUT_LINK_CASES),
            "panel_content_inputs": json.dumps([n for n, _ in PANEL_CONTENT_HEIGHT_CASES]),
            "panel_height_inputs": json.dumps([[n, m] for n, m in PANEL_HEIGHT_FOR_MARGIN_CASES]),
            "margin_widget_inputs": json.dumps([w for w, _ in RESOLVE_DOM_WIDGET_MARGIN_CASES]),
            "parse_boolean_inputs": json.dumps([v for v, _ in PARSE_BOOLEAN_INPUT_CASES]),
            "kinds_inputs": json.dumps([v for v, _ in KINDS_OF_TYPE_CASES]),
            "would_mix_inputs": json.dumps([[a, b] for a, b, _ in WOULD_MIX_KINDS_CASES]),
            "state_text_inputs": json.dumps([list(v) for v, _ in STATE_TEXT_CASES]),
            "stored_type_inputs": json.dumps([v for v, _ in STORED_JSON_TYPE_CASES]),
            "snap_inputs": json.dumps([v for v, _ in SNAP_TO_BOOLEAN_CASES]),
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
    return NUMBER_CONTROLLER_JS.read_text(encoding="utf-8")


def _function_body(source: str, signature: str) -> str:
    """The body of a top-level ``function <signature> {`` declaration, up to
    its closing brace at column 0 -- test_distributor_js.py's identical
    helper (this file's own top-level functions follow the same 2-space
    internal indent / unindented closing brace convention)."""
    import re

    start_match = re.search(re.escape(f"function {signature} {{") + r"\n", source)
    assert start_match, f"function {signature} {{ not found"
    start = start_match.end()
    end_match = re.search(r"\n\}\n", source[start:])
    assert end_match, f"function {signature}'s closing brace not found"
    return source[start : start + end_match.start()]


# --------------------------------------------------------------- parses


def test_number_controller_js_parses() -> None:
    """`node --check` -- the file must at minimum be valid ES module syntax."""
    result = subprocess.run(
        [NODE, "--check", str(NUMBER_CONTROLLER_JS)],
        capture_output=True,
        encoding="utf-8",
        timeout=60,
    )
    assert result.returncode == 0, result.stderr


def test_module_exports_the_extension_entry_points(number_controller_api: dict) -> None:
    assert number_controller_api["pure"]["exports"] == {"hasInit": True, "hasAttach": True}


# --------------------------------------------------------------- constants


def test_constants(number_controller_api: dict) -> None:
    constants = number_controller_api["pure"]["constants"]
    assert constants["classId"] == "EPSNumberController"
    assert constants["valuesWidgetName"] == "values"
    assert constants["maxSlots"] == 16
    assert constants["minSlots"] == 1
    assert constants["wildcard"] == "*"
    assert constants["allowedTypes"] == ["INT", "FLOAT", "BOOLEAN", "STRING", "COMBO"]
    assert constants["booleanType"] == "BOOLEAN"
    assert constants["minNodeWidth"] >= 150


def test_frontend_ceiling_matches_backend(number_controller_api: dict) -> None:
    """`MAX_SLOTS`/`MAX_OUTPUTS` are declared in TWO places -- the backend
    (which builds the real RETURN_TYPES/RETURN_NAMES tuples) and this file
    (which decides how far growth may reveal). They must agree, exactly
    distributor.js's `test_frontend_ceiling_matches_backend` precedent."""
    from eps_image.nodes_number_controller import MAX_OUTPUTS as BACKEND_MAX

    assert number_controller_api["pure"]["constants"]["maxSlots"] == BACKEND_MAX


def test_slot_names_match_backend_return_names(number_controller_api: dict) -> None:
    from eps_image.nodes_number_controller import EPSNumberController

    assert number_controller_api["pure"]["slotNames"] == list(EPSNumberController.RETURN_NAMES)


# ------------------------------------------------------------ slot naming


def test_parse_slot_number_round_trips(number_controller_api: dict) -> None:
    assert number_controller_api["pure"]["parseSlotRoundTrip"] == [1, 2, 16]


def test_parse_slot_number_rejects_non_matching_names(number_controller_api: dict) -> None:
    assert number_controller_api["pure"]["parseSlotInvalid"] == [None] * 8


# --------------------------------------------------------- values JSON


def test_parse_values_never_throws_and_degrades_to_empty(number_controller_api: dict) -> None:
    pairs = zip(PARSE_VALUES_CASES, number_controller_api["pure"]["parseValues"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"parseValues({given!r}) -> {got!r}, wanted {expected!r}"


def test_serialize_values_round_trips(number_controller_api: dict) -> None:
    maps = [expected for _, expected in PARSE_VALUES_CASES if expected]
    pairs = zip(maps, number_controller_api["pure"]["serializeRoundTrip"], strict=True)
    for given, got in pairs:
        assert got == given, f"round-trip of {given!r} -> {got!r}"


# ------------------------------------------------------- content / row count


def test_slot_is_occupied(number_controller_api: dict) -> None:
    """Occupancy is what earns a spare row below you, and it is NARROWER than
    slotCarriesContent(): the off-flag alone never counts.

    Keeping these two questions in one predicate is what produced the
    owner's 2026-09-08 runaway-rows bug, so the split is pinned here.
    """
    for (given, expected), got in zip(
        SLOT_IS_OCCUPIED_CASES, number_controller_api["pure"]["slotIsOccupied"], strict=True
    ):
        assert got is expected, f"slotIsOccupied({given!r}) -> {got!r}, wanted {expected!r}"


def test_the_two_predicates_are_deliberately_different(source: str) -> None:
    """A disabled blank row is KEPT (its off-state must survive a reload) but
    is NOT occupied (it must not earn another spare row). If these two ever
    agree on that entry again, the runaway-rows bug is back."""
    assert "export function slotIsOccupied(entry)" in source
    occupied = _function_body(source, "slotIsOccupied(entry)")
    assert "enabled" not in occupied, (
        "slotIsOccupied must not look at the off-flag -- that is exactly the "
        "conflation that grew a new row on every click"
    )
    carries = _function_body(source, "slotCarriesContent(entry)")
    assert "entry.enabled === false" in carries, (
        "slotCarriesContent must still fold in the off-flag so a disabled "
        "row's state survives a reload"
    )


def test_slot_carries_content(number_controller_api: dict) -> None:
    pairs = zip(
        SLOT_CARRIES_CONTENT_CASES, number_controller_api["pure"]["slotCarriesContent"], strict=True
    )
    for (given, expected), got in pairs:
        assert got is expected, f"slotCarriesContent({given!r}) -> {got!r}, wanted {expected!r}"


def test_is_row_enabled(number_controller_api: dict) -> None:
    """distributor.js's isSlotEnabled rule, applied to the checkbox feature:
    enabled unless the entry EXPLICITLY records the literal boolean
    false."""
    pairs = zip(IS_ROW_ENABLED_CASES, number_controller_api["pure"]["isRowEnabled"], strict=True)
    for (given, expected), got in pairs:
        assert got is expected, f"isRowEnabled({given!r}) -> {got!r}, wanted {expected!r}"


def test_normalize_remembered_links(number_controller_api: dict) -> None:
    """Fail-soft sanitizing of the checkbox feature's remembered fan-out
    targets: never throws, one bad item never poisons its neighbours."""
    pairs = zip(
        NORMALIZE_REMEMBERED_LINKS_CASES,
        number_controller_api["pure"]["normalizeRememberedLinks"],
        strict=True,
    )
    for (given, expected), got in pairs:
        assert got == expected, (
            f"normalizeRememberedLinks({given!r}) -> {got!r}, wanted {expected!r}"
        )


def test_compute_visible_row_count(number_controller_api: dict) -> None:
    """The contract's growth rule: `max(highestWiredIndex, highest slot
    carrying content) + 1`, clamped [1, 16]."""
    pairs = zip(ROW_COUNT_CASES, number_controller_api["pure"]["rowCount"], strict=True)
    for (values_map, wired, expected), got in pairs:
        msg = f"computeVisibleRowCount({values_map!r}, {wired!r}) -> {got!r}, wanted {expected!r}"
        assert got == expected, msg


def test_compute_visible_row_count_never_shrinks_below_wired(number_controller_api: dict) -> None:
    """Stated as an invariant over the whole case list, independent of the
    hand-written expectations above (distributor.js's
    `test_grow_visible_count_never_shrinks` precedent): the result is never
    below `wired + 1` when wired is a genuine positive number."""
    for (_values_map, wired, _expected), got in zip(
        ROW_COUNT_CASES, number_controller_api["pure"]["rowCount"], strict=True
    ):
        if isinstance(wired, int | float) and wired and wired == wired:  # finite, truthy
            floor = min(16, max(1, round(wired)) + 1)
            assert got >= floor, (
                f"computeVisibleRowCount(..., {wired!r}) fell below the wired floor"
            )


def test_compute_visible_row_count_stays_within_bounds(number_controller_api: dict) -> None:
    for got in number_controller_api["pure"]["rowCount"]:
        assert 1 <= got <= 16


# --------------------------------------------------------------- labels


def test_label_for_slot_falls_back_to_num_n(number_controller_api: dict) -> None:
    pairs = zip(LABEL_FOR_SLOT_CASES, number_controller_api["pure"]["labelForSlot"], strict=True)
    for (name, n, expected), got in pairs:
        assert got == expected, f"labelForSlot({name!r}, {n!r}) -> {got!r}, wanted {expected!r}"


# --------------------------------------------------------- numeric parsing


def test_parse_numeric_input(number_controller_api: dict) -> None:
    pairs = zip(
        PARSE_NUMERIC_INPUT_CASES, number_controller_api["pure"]["parseNumericInput"], strict=True
    )
    for (given, expected), got in pairs:
        assert got == expected, f"parseNumericInput({given!r}) -> {got!r}, wanted {expected!r}"


def test_round_half_away_from_zero(number_controller_api: dict) -> None:
    """Backend rig finding: halves round AWAY from zero -- symmetric for
    negatives, unlike `Math.round` alone."""
    pairs = zip(ROUND_HALF_AWAY_CASES, number_controller_api["pure"]["roundHalfAway"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"roundHalfAwayFromZero({given!r}) -> {got!r}, wanted {expected!r}"


def test_display_value_for(number_controller_api: dict) -> None:
    pairs = zip(DISPLAY_VALUE_CASES, number_controller_api["pure"]["displayValue"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"displayValueFor{given!r} -> {got!r}, wanted {expected!r}"


# --------------------------------------------------------- type adoption


def test_is_allowed_type(number_controller_api: dict) -> None:
    """Only INT/FLOAT/BOOLEAN are concrete-allowed -- deliberately narrower
    than distributor.js's IMAGE/STRING allowlist (rig finding: without this,
    every wildcard num_N output connects to ANY target type)."""
    pairs = zip(IS_ALLOWED_TYPE_CASES, number_controller_api["pure"]["isAllowed"], strict=True)
    for (given, expected), got in pairs:
        assert got is expected, f"isAllowedType({given!r}) -> {got!r}, wanted {expected!r}"


def test_resolve_adopted_type(number_controller_api: dict) -> None:
    """The first CONCRETE candidate among ONE SLOT's own links wins; `mixed`
    flags disagreement without ever picking anything else."""
    pairs = zip(
        RESOLVE_ADOPTED_TYPE_CASES, number_controller_api["pure"]["resolveAdopted"], strict=True
    )
    for (given, expected), got in pairs:
        assert got == expected, f"resolveAdoptedType({given!r}) -> {got!r}, wanted {expected!r}"


def test_resolve_adopted_type_disconnect_reverts_to_wildcard(number_controller_api: dict) -> None:
    """No candidates (every link removed from a slot) -> that slot alone
    reverts to '*' -- the disconnect case, called out explicitly."""
    empty_case_index = next(i for i, (c, _) in enumerate(RESOLVE_ADOPTED_TYPE_CASES) if c == [])
    assert number_controller_api["pure"]["resolveAdopted"][empty_case_index] == {
        "type": "*",
        "mixed": False,
    }


def test_json_type_for(number_controller_api: dict) -> None:
    pairs = zip(JSON_TYPE_FOR_CASES, number_controller_api["pure"]["jsonTypeFor"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"jsonTypeFor({given!r}) -> {got!r}, wanted {expected!r}"


def test_type_badge_for(number_controller_api: dict) -> None:
    pairs = zip(TYPE_BADGE_FOR_CASES, number_controller_api["pure"]["typeBadgeFor"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"typeBadgeFor({given!r}) -> {got!r}, wanted {expected!r}"


# ------------------------------------------------------------ BOOLEAN rows
# Owner ask, verbatim, 2026-10-25: "For the number controller node it would be
# useful if one of the options was a boolean. A user would need to input a 0 or
# 1 but it could hook into boolean inputs that accept true or false."
# Pure helpers first, then the end-to-end rows through the fake graph (B-A..B-J
# in the probe), then source pins for the parts that only run inside attach().


def test_parse_boolean_input(number_controller_api: dict) -> None:
    """0/1, then true/false, on/off, yes/no (any case), then any OTHER complete
    number snaps to 1/0; anything that is not a complete answer is null so the
    caller keeps the previous value (the existing incomplete-input path)."""
    pairs = zip(
        PARSE_BOOLEAN_INPUT_CASES, number_controller_api["pure"]["parseBoolean"], strict=True
    )
    for (given, expected), got in pairs:
        assert got == expected, f"parseBooleanInput({given!r}) -> {got!r}, wanted {expected!r}"


def test_snap_to_boolean(number_controller_api: dict) -> None:
    pure = number_controller_api["pure"]
    pairs = zip(SNAP_TO_BOOLEAN_CASES, pure["snapToBoolean"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"snapToBoolean({given!r}) -> {got!r}, wanted {expected!r}"
    # NaN, +-Infinity, null, undefined, a string, a boolean, an object: all 0
    assert pure["snapToBooleanJunk"] == [0] * 9


def test_kinds_of_type(number_controller_api: dict) -> None:
    pairs = zip(KINDS_OF_TYPE_CASES, number_controller_api["pure"]["kindsOfType"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"kindsOfType({given!r}) -> {got!r}, wanted {expected!r}"


def test_would_mix_kinds(number_controller_api: dict) -> None:
    """THE MIXING RULE (owner-decided 2026-10-25): a row is ONE kind. BOOLEAN
    never mixes with INT/FLOAT, in either direction; INT with FLOAT is one kind
    and keeps today's behaviour (allowed)."""
    pairs = zip(WOULD_MIX_KINDS_CASES, number_controller_api["pure"]["wouldMixKinds"], strict=True)
    for (carried, incoming, expected), got in pairs:
        assert got is expected, f"wouldMixKinds({carried!r}, {incoming!r}) -> {got!r}"


def test_state_text_for(number_controller_api: dict) -> None:
    pairs = zip(STATE_TEXT_CASES, number_controller_api["pure"]["stateText"], strict=True)
    for (given, expected), got in pairs:
        assert got == expected, f"stateTextFor{given!r} -> {got!r}, wanted {expected!r}"


def test_stored_json_type_is_exact_match(number_controller_api: dict) -> None:
    pairs = zip(
        STORED_JSON_TYPE_CASES, number_controller_api["pure"]["storedJsonType"], strict=True
    )
    for (given, expected), got in pairs:
        assert got == expected, f"storedJsonType({given!r}) -> {got!r}, wanted {expected!r}"


def test_mix_refusal_message_names_both_kinds_in_plain_words(number_controller_api: dict) -> None:
    messages = number_controller_api["pure"]["messages"]
    assert messages["boolThenInt"] == (
        "EPS Value Controller: a row is one kind -- this one already feeds an on/off "
        "(BOOLEAN) input, so it can't also feed a number (INT) input. Use another row."
    )
    assert messages["intThenBool"] == (
        "EPS Value Controller: a row is one kind -- this one already feeds a number (INT) "
        "input, so it can't also feed an on/off (BOOLEAN) input. Use another row."
    )
    assert "a number (FLOAT) input" in messages["floatThenBool"]  # case-folded


def test_value_box_tooltip_explains_the_boolean_entry_rules(number_controller_api: dict) -> None:
    tips = number_controller_api["pure"]["valueTooltips"]
    assert "1 for on" in tips["boolean"] and "0 for off" in tips["boolean"]
    assert "true/false" in tips["boolean"] and "yes/no" in tips["boolean"]
    assert tips["int"] == tips["wildcard"]
    assert "a whole number, a decimal, or text" in tips["int"]


def test_boolean_adoption_resnaps_the_display_but_not_the_stored_number(
    number_controller_api: dict,
) -> None:
    """An untyped row holding 2.5 wired into a toggle WIDGET's BOOLEAN socket:
    badge BOOL (green, with the owner-specified tooltip), the box re-snaps to
    1 with a `true` word beside it -- and `values` still stores 2.5, so
    unwiring gives 2.5 back and rewiring to a FLOAT keeps it."""
    r = number_controller_api["dom"]["bool"]["adoption"]

    assert r["untyped"]["badge"] == "any"
    assert r["untyped"]["box"] == "2.5"
    assert r["untyped"]["stateText"] == ""

    wired = r["wired"]
    assert wired["badge"] == "BOOL"
    assert wired["badgeTitle"] == "Wired as an on/off switch (BOOLEAN) -- 1 = true, 0 = false."
    assert wired["badgeClass"] == "epsnc-row-type epsnc-row-type-set"
    assert wired["box"] == "1", "the box must show what the socket actually sends"
    assert wired["stateText"] == "true"
    assert wired["stateClass"] == "epsnc-row-state epsnc-row-state-on"
    assert "1 for on" in wired["boxTitle"]
    assert r["wiredStored"] == {"name": "gate", "value": 2.5, "type": "BOOLEAN"}
    assert r["wiredOutput"] == {"type": "BOOLEAN", "label": "gate"}

    unwired = r["unwired"]
    assert (unwired["badge"], unwired["box"], unwired["stateText"]) == ("any", "2.5", "")
    assert unwired["stateClass"] == "epsnc-row-state", "the word must hide again"

    as_float = r["asFloat"]
    assert (as_float["badge"], as_float["box"], as_float["stateText"]) == ("FLOAT", "2.5", "")


def test_typing_into_a_boolean_row(number_controller_api: dict) -> None:
    """0/1 and the words commit snapped; other complete numbers snap; junk and
    half-typed words keep the previous value; the focused box is never
    rewritten mid-typing and reverts to the committed value on blur."""
    r = number_controller_api["dom"]["bool"]["typing"]
    by_typed = [(step["typed"], step["stored"]) for step in r["steps"]]
    assert by_typed == [
        ("0", 0),
        ("true", 1),
        ("off", 0),
        ("YES", 1),
        ("No", 0),
        ("ON", 1),
        ("2.5", 1),
        ("-1", 1),
        ("0.0", 0),
        ("-", 0),  # incomplete -> keeps the previous value
        ("maybe", 0),  # junk -> keeps the previous value
        ("tr", 0),  # half a word -> keeps the previous value
        ("", 0),  # emptied -> keeps the previous value
        ("1", 1),
    ]
    # what the user typed stays in the focused box untouched
    shown = [step["boxWhileFocused"] for step in r["steps"]]
    assert shown == [step["typed"] for step in r["steps"]]
    # the word beside the box follows each COMMITTED value
    words = {step["typed"]: step["stateText"] for step in r["steps"]}
    assert words["0"] == "false" and words["true"] == "true" and words["off"] == "false"
    assert words["maybe"] == "false", "junk must not move the word either"

    assert r["afterBlur"]["box"] == "1" and r["afterBlur"]["stateText"] == "true"
    assert r["afterJunkBlur"]["box"] == "1", "an abandoned junk edit reverts to the committed value"


def test_non_boolean_rows_keep_their_old_numeric_rules(number_controller_api: dict) -> None:
    """An untyped row keeps a typed word as text (text rows, 2026-12-08: it is
    not on/off until it is wired into a toggle) and keeps fractions; an INT
    row ignores words, stores the fraction and only DISPLAYS it snapped."""
    r = number_controller_api["dom"]["bool"]["typing"]
    assert r["plainWord"] == "true", "an unwired row stores the word as text, not as 1"
    assert r["plainFraction"] == 2.5
    assert r["intWord"] == 0
    assert r["intFraction"] == 2.5
    assert (r["intShown"]["badge"], r["intShown"]["box"]) == ("INT", "3")
    assert r["intShown"]["stateText"] == ""


_KINDS = ["INT", "FLOAT", "BOOLEAN", "int", "boolean", "INT,BOOLEAN", "*", "", "STRING", "IMAGE"]


def test_veto_refuses_a_boolean_row_into_a_number_socket(number_controller_api: dict) -> None:
    """BOOLEAN row -> INT/FLOAT socket is refused, judged from the row's LIVE
    links even though its output.type is still the wildcard (the window before
    the deferred reconcile that a back-to-back replug lives in)."""
    v = number_controller_api["dom"]["bool"]["veto"]
    assert v["boolFirstOutputType"] == "*", "this case is about the still-untyped output"
    assert v["boolFirst"] == {
        "INT": "refused",
        "FLOAT": "refused",
        "BOOLEAN": "allowed",
        "int": "refused",
        "boolean": "allowed",
        "INT,BOOLEAN": "allowed",  # a union that accepts the row's own kind
        "*": "allowed",
        "": "allowed",
        "STRING": "refused",  # text is another kind (2026-12-08)
        "IMAGE": "refused",
    }
    # the same answers once the output has narrowed to BOOLEAN
    assert number_controller_api["dom"]["bool"]["veto"]["boolFirstReconciled"] == v["boolFirst"]


def test_veto_refuses_a_number_row_into_a_boolean_socket(number_controller_api: dict) -> None:
    v = number_controller_api["dom"]["bool"]["veto"]
    assert v["intFirst"] == {
        "INT": "allowed",
        "FLOAT": "allowed",  # TODAY'S rule, deliberately unchanged: one kind
        "BOOLEAN": "refused",
        "int": "allowed",
        "boolean": "refused",
        "INT,BOOLEAN": "allowed",
        "*": "allowed",
        "": "allowed",
        "STRING": "refused",
        "IMAGE": "refused",
    }
    assert v["floatFirst"] == v["intFirst"]


def test_an_unwired_row_may_still_become_any_allowed_kind(number_controller_api: dict) -> None:
    v = number_controller_api["dom"]["bool"]["veto"]
    for kind in ("INT", "FLOAT", "BOOLEAN", "STRING"):
        assert v["unwired"][kind] == "allowed"
    assert v["unwired"]["IMAGE"] == "refused"


def test_veto_refusals_toast_in_plain_words(number_controller_api: dict) -> None:
    toasts = number_controller_api["dom"]["bool"]["veto"]["boolFirstToasts"]
    assert len(toasts) == 5  # INT, FLOAT, int, STRING, IMAGE
    mixes = [t for t in toasts if "a row is one kind" in t]
    assert len(mixes) == 4  # STRING is a kind of its own since text rows
    assert all("already feeds an on/off (BOOLEAN) input" in t for t in mixes)
    assert "so it can't also feed a text (STRING) input" in mixes[-1]
    others = [t for t in toasts if "a row is one kind" not in t]
    assert others == [
        "EPS Value Controller carries numbers, on/off (BOOLEAN) values and text -- not IMAGE."
    ]


def test_veto_still_chains_to_a_previously_installed_hook(number_controller_api: dict) -> None:
    r = number_controller_api["dom"]["bool"]["vetoChained"]
    assert r["allowed"] == "original-hook-answer"
    assert r["refusedBeforeTheHook"] is False


def test_a_replug_cannot_smuggle_a_second_kind_onto_a_row(number_controller_api: dict) -> None:
    """Re-ticking a row whose memory holds a BOOLEAN socket and an INT socket:
    the first reconnects, the veto declines the second through the real
    connect path, softly (a toast, no exception, nothing else touched)."""
    r = number_controller_api["dom"]["bool"]["replugMix"]
    assert r["toggleWired"] is True
    assert r["stepsWired"] is False
    assert r["toastCount"] == 1
    assert (r["storedType"], r["badge"]) == ("BOOLEAN", "BOOL")


def test_unticking_a_boolean_row_unplugs_and_replugs_like_any_other(
    number_controller_api: dict,
) -> None:
    r = number_controller_api["dom"]["bool"]["untick"]
    assert (r["on"]["badge"], r["on"]["box"], r["on"]["stateText"]) == ("BOOL", "1", "true")

    assert r["off"]["wired"] is False, "unticking must unplug the BOOLEAN socket"
    assert r["off"]["enabled"] is False
    assert r["off"]["remembered"] == [{"node": 642, "input": "enabled"}]
    assert r["off"]["outputType"] == "*", "nothing left to derive the type from"
    assert (r["off"]["view"]["badge"], r["off"]["view"]["stateText"]) == ("any", "")

    assert r["back"]["wired"] is True and r["back"]["sameTarget"] is True
    assert r["back"]["storedType"] == "BOOLEAN"
    assert r["back"]["storedValue"] == 1
    assert r["back"]["remembered"] == [], "one attempt, then the memory is forgotten"
    assert (r["back"]["view"]["badge"], r["back"]["view"]["stateText"]) == ("BOOL", "true")


def test_universal_state_apply_of_a_boolean_row_repaints_and_rewires(
    number_controller_api: dict,
) -> None:
    r = number_controller_api["dom"]["bool"]["apply"]
    assert (r["appliedOff"]["box"], r["appliedOff"]["stateText"]) == ("0", "false")
    assert r["appliedOff"]["stateClass"] == "epsnc-row-state epsnc-row-state-off"
    assert (r["appliedOn"]["box"], r["appliedOn"]["stateText"]) == ("1", "true")
    assert r["detached"] is True, "an applied enabled:false must really unplug the socket"
    assert r["remembered"] == [{"node": 652, "input": "enabled"}]


def test_boolean_links_take_the_boolean_type_colour(number_controller_api: dict) -> None:
    colours = number_controller_api["dom"]["bool"]["colour"]
    assert colours == {"boolean": "#boolcolor", "int": "#intcolor"}


def test_a_boolean_row_changes_nothing_structural(number_controller_api: dict) -> None:
    """16-output ceiling and positional outputs intact; NO new widget (the kind
    lives in the existing `values` JSON, so widgets_values is byte-identical to
    every older save); the entry keeps the {name, value, type} shape."""
    r = number_controller_api["dom"]["bool"]["structure"]
    assert r["outputCount"] == 16
    assert r["last"] == {"name": "num_16", "type": "BOOLEAN"}
    assert r["widgetNames"] == ["values", "eps_nc_panel"]
    assert r["storedKeys"] == ["name", "type", "value"]
    assert r["storedType"] == "BOOLEAN"


def test_boolean_rows_work_across_subgraph_boundaries(number_controller_api: dict) -> None:
    r = number_controller_api["dom"]["bool"]["nested"]
    iv = r["intoSubgraphNode"]
    assert (iv["badge"], iv["box"], iv["stateText"]) == ("BOOL", "0", "false")
    assert r["offWired"] is False and r["backWired"] is True and r["backBadge"] == "BOOL"
    # the veto runs on the SubgraphOutput.connect path too
    assert r["refused"] is True and r["refusedInnerLinks"] == 0
    assert r["sameKindLinked"] is True
    assert (r["sameKindBadge"], r["sameKindStored"]) == ("BOOL", "BOOLEAN")


def test_mixed_wiring_that_skipped_the_veto_is_kept_and_warned_once(
    number_controller_api: dict,
) -> None:
    """A hand-edited/scripted workflow can carry both kinds on one row. Today's
    rule holds: first concrete type wins, nothing is disconnected, one warning."""
    r = number_controller_api["dom"]["bool"]["mixedLoad"]
    assert (r["badge"], r["storedType"]) == ("INT", "INT")
    assert r["stepsWired"] is True and r["toggleWired"] is True
    assert len(r["warnings"]) == 1
    assert "A row is one kind" in r["warnings"][0]
    assert "(INT, BOOLEAN); keeping INT." in r["warnings"][0]


def test_is_output_connected_counts_floating_links_too(number_controller_api: dict) -> None:
    """Identical case list/function to distributor.js's/resolution.js's own
    `isOutputConnected` -- the three are meant to stay in lockstep."""
    pairs = zip(OUTPUT_LINK_CASES, number_controller_api["pure"]["linkChecks"], strict=True)
    for (label, _js, expected), got in pairs:
        assert got is expected, f"isOutputConnected({label}) -> {got!r}, wanted {expected!r}"


# --------------------------------------------------- DOM simulation (attach())


def test_fresh_node_shows_one_blank_row(number_controller_api: dict) -> None:
    dom = number_controller_api["dom"]
    assert dom["freshRowCount"] == 1
    assert dom["freshNameValue"] == ""
    assert dom["freshValueValue"] == "0"
    assert dom["freshTypeBadge"] == "any"


def test_values_widget_is_hidden_both_flags(number_controller_api: dict) -> None:
    dom = number_controller_api["dom"]
    assert dom["widgetHidden"] is True
    assert dom["widgetOptionsHidden"] is True


def test_restore_path_attach_then_configure(number_controller_api: dict) -> None:
    """attach() runs against the fresh default (one blank row); configure()
    restoring the real saved JSON and firing onConfigure must grow the panel
    and show the saved content -- litegraph's real ordering
    (checkpoint_switcher.js's file header), reproduced here rather than
    assumed."""
    dom = number_controller_api["dom"]
    assert dom["restoreBeforeConfigureRowCount"] == 1
    assert dom["restoreRowCount"] == 3  # 2 saved rows + one spare
    assert dom["restoreRow1Name"] == "steps"
    assert dom["restoreRow1Value"] == "30"
    assert dom["restoreRow2Name"] == "cfg"
    assert dom["restoreRow2Value"] == "7.5"


def test_rebuild_then_repaint_preserves_a_mid_edit_field(number_controller_api: dict) -> None:
    """THE RE-RENDER LAW, verified directly (module docstring's own promise):
    a field the user is actively (uncommitted) editing survives an external
    repaint -- here, a Universal State Controller Apply writing this node's
    `values` widget directly while the user's cursor sits in a DIFFERENT,
    incomplete edit. The focused field must be untouched by the repaint; an
    unrelated field (the name box on the same row) converges normally; and
    once the user leaves the field (blur), the display reverts to the real,
    externally-applied number -- nothing is silently lost OR corrupted."""
    dom = number_controller_api["dom"]
    assert dom["midEditUncommittedValueAfterOwnInput"] == "-"
    assert json.loads(dom["midEditWidgetAfterOwnInput"]) == {
        "num_1": {"name": "steps", "value": 30, "type": "INT"}
    }
    assert dom["midEditValueAfterExternalWrite"] == "-", (
        "the focused field was clobbered by an external repaint"
    )
    assert dom["midEditNameAfterExternalWrite"] == "steps", (
        "an unrelated field should still repaint normally"
    )
    assert dom["afterBlurValue"] == "42", "blur should reveal the real, externally-applied value"
    assert json.loads(dom["afterBlurWidget"])["num_1"]["value"] == 42


def test_growth_while_typing_is_live_not_just_on_blur(number_controller_api: dict) -> None:
    dom = number_controller_api["dom"]
    assert dom["growthAfterTypingRowCount"] == 2


def test_focused_row_survives_clearing_its_own_content(number_controller_api: dict) -> None:
    """Discovered while designing this file (module docstring): clearing a
    MIDDLE row's name back to blank while the cursor is still in it must
    not `removeOutput()` that row's own socket, even though the pure
    content-based floor alone would otherwise have shrunk the panel to
    below it. Row 3, not row 1: LIFO tail-only removal can never touch the
    lowest-numbered row regardless of focus, so only a middle row actually
    exercises this protection."""
    dom = number_controller_api["dom"]
    assert dom["focusRowCountBefore"] == 4
    assert dom["focusRowCountDuring"] == 3, "row 3's own socket must not be removed"
    assert dom["focusRow3StillPresent"] is True


# ------------------------------------------------------- checkbox feature
# (owner ask: "each item should also have a checkbox that can be turned off
# to allow the thing it is connected to to use it's original value") --
# driven through a from-scratch fake litegraph GRAPH (multiple nodes, real
# link objects, a working connect()/disconnectInput()), not just a single
# fake node, since this feature's entire point is genuine graph rewiring.


def test_checkbox_round_trip_detaches_and_reconnects(number_controller_api: dict) -> None:
    """enable(default) -> wire -> disable -> re-enable, end to end against a
    real (faked) litegraph link: unchecking must actually remove the link
    (rig-verified mechanism: the target's own value was never touched by
    the link, so removing it is what restores it), and re-checking must
    reconnect to the SAME remembered target -- both directions through the
    checkbox's own change handler, not the external-write path (that is
    test_universal_state_apply_detaches_a_stale_link below)."""
    r = number_controller_api["dom"]["enableRoundTrip"]
    assert r["wiredAfterConnect"] is True
    assert r["typeBadgeAfterWire"] == "INT"
    assert r["checkboxBeforeDisable"] is True, "a fresh row must default ON"

    assert r["wiredAfterDisable"] is False, "unchecking must detach the live link"
    assert r["checkboxAfterDisable"] is False
    assert r["rowDimmedAfterDisable"] is True
    assert r["storedEnabledAfterDisable"] is False
    assert r["storedLinksAfterDisable"] == [{"node": 102, "input": "steps"}]

    assert r["wiredAfterReenable"] is True, "re-checking must reconnect the remembered target"
    assert r["checkboxAfterReenable"] is True
    assert r["storedEnabledAfterReenable"] is True
    assert r["reconnectedToSameTarget"] is True
    assert r["storedLinksAfterReenable"] == [], (
        "the remembered links must be cleared after one reconnect attempt -- "
        "otherwise a later manual unplug (unrelated to the checkbox) would "
        "silently reconnect itself again on the next sync pass"
    )


def test_checkbox_state_and_links_survive_a_rebuild(number_controller_api: dict) -> None:
    """THE RE-RENDER LAW, extended to the checkbox (module docstring): a
    disabled row's `enabled` flag and remembered `links` must survive a
    tab-switch-style rebuild (a brand-new node object, same saved id), the
    checkbox must repaint unchecked-and-dimmed from the restored JSON alone
    (no live link exists to infer it from), and re-checking on the REBUILT
    node object must still reconnect to the original target -- proving the
    remembered link data itself, not just the boolean, survived."""
    r = number_controller_api["dom"]["rebuildPreservesEnabled"]
    assert r["checkboxAfterRebuild"] is False
    assert r["rowDimmedAfterRebuild"] is True
    assert r["linksPreservedAfterRebuild"] == [{"node": 202, "input": "cfg"}]
    assert r["reconnectsAfterRebuild"] is True


def test_new_wire_onto_disabled_row_reenables_it(number_controller_api: dict) -> None:
    """Owner ask 5: dragging a brand-new wire onto a disabled row is
    unambiguous intent and must flip it back on automatically -- driven
    through the real connection-change hook (deferred past the current call
    frame, hence this being the one DOM test that awaits a macrotask)."""
    r = number_controller_api["dom"]["autoReenableOnNewWire"]
    assert r["checkboxBeforeWire"] is False
    assert r["wiredAfterWire"] is True
    assert r["checkboxAfterWire"] is True, "a new wire onto a disabled row must re-enable it"
    assert r["storedEnabledAfterWire"] is True


def test_universal_state_apply_detaches_a_stale_link(number_controller_api: dict) -> None:
    """Owner ask 4: an Apply that writes `enabled: false` into the `values`
    widget directly (nothing else in the loop -- no connection event fires)
    must still cause the panel to genuinely DETACH the graph's now-stale
    live link, not just repaint an unchecked box over a wire that is still
    doing something. `applyEnabledStateToWiring` is the mechanism; this
    drives it through the real `__epsNcReload` seam, the same one
    `announceWidgetsChangedExternally` would call in production."""
    r = number_controller_api["dom"]["applyMustRewire"]
    assert r["wiredBeforeApply"] is True
    assert r["wiredAfterApply"] is False, "the Apply must actually detach the graph link"
    assert r["checkboxAfterApply"] is False
    assert r["rememberedAfterApply"] == [{"node": 402, "input": "steps"}], (
        "the CURRENT live target must be captured fresh, not trusted from "
        "whatever (possibly stale) links the applied JSON itself carried"
    )


# ------------------------------------------------------ nested subgraphs
# v1.2.0 (owner ask 2026-10-03: "Make sure all of the nodes that can control
# other nodes also looks into nested nodes"; FORMAT.md section 7.10). The
# three shared unplug/replug helpers (collectOutputTargets /
# disconnectAllTargets / reconnectRememberedTargets) now also handle a wire
# into the OWNING subgraph's OUTPUT node (link target_id -20), which has no
# node behind it. Fake Subgraph slots: tests/nested_subgraph_io.mjs (core's
# SubgraphOutput.connect/disconnect). EPS Bypass imports the same three
# helpers; tests/test_bypass_js.py drives them from the Bypass side.

_GONE = {"linkIds": 0, "nodeOutLinks": 0, "tableLinks": 0}
_WIRED = {"linkIds": 1, "nodeOutLinks": 1, "tableLinks": 1}


def test_a_row_wired_to_the_subgraph_output_unplugs_and_replugs(
    number_controller_api: dict,
) -> None:
    """The silent failure this closes: unchecking the row used to skip the -20
    link everywhere, marking the row OFF while the wire still carried the
    number out of the subgraph."""
    r = number_controller_api["dom"]["nestedRowRoundTrip"]
    assert r["before"] == _WIRED
    # remembered as the id the serialized link carries + the output's NAME
    assert r["collected"] == [{"node": -20, "input": "steps_out"}]
    assert r["off"]["state"] == _GONE
    assert r["off"]["storedEnabled"] is False
    assert r["off"]["storedLinks"] == [{"node": -20, "input": "steps_out"}]
    assert r["off"]["checkbox"] is False
    assert r["off"]["dimmed"] is True
    assert r["off"]["isOutputConnected"] is False, "ON/OFF must agree with the wiring"
    assert r["on"]["state"] == _WIRED
    assert (r["on"]["linkOrigin"], r["on"]["linkTarget"], r["on"]["linkSlot"]) == (501, -20, 0)
    assert r["on"]["storedEnabled"] is True
    assert r["on"]["storedLinks"] == [], "one attempt, then the memory is forgotten"
    assert r["on"]["checkbox"] is True
    assert r["on"]["isOutputConnected"] is True


def test_universal_state_apply_detaches_and_replugs_a_subgraph_output_wire(
    number_controller_api: dict,
) -> None:
    r = number_controller_api["dom"]["nestedApply"]
    assert r["detached"]["state"] == _GONE, "stored OFF + still wired -> detach"
    assert r["detached"]["remembered"] == [{"node": -20, "input": "steps_out"}], (
        "the CURRENT live target is captured fresh"
    )
    assert r["detached"]["checkbox"] is False
    assert r["replugged"]["state"] == _WIRED, "stored ON + unwired + memory -> replug"
    assert r["replugged"]["remembered"] == []


def test_replug_onto_a_subgraph_output_is_soft_and_never_stomps(
    number_controller_api: dict,
) -> None:
    r = number_controller_api["dom"]["nestedSoftReplug"]
    claimed = r["claimed"]
    assert claimed["otherKept"] is True, "core's connect REPLACES a link: it must be skipped"
    assert claimed["originNow"] == 522
    assert claimed["nodeOutLinks"] == 0
    assert claimed["storedLinks"] == []
    assert r["goneLinks"] == 0, "the named output no longer exists: skipped quietly"
    assert r["threw"] is None
    assert r["mixedThrew"] is None, "one item raising never escapes"
    assert r["mixedNeighbourReplugged"] is True, "...and never blocks its neighbours"
    assert r["vetoed"] == {"tableLinks": 0, "nodeOutLinks": 0}, (
        "wireTypeVeto still applies to a replug onto a subgraph output typed IMAGE"
    )


def test_a_minus_20_link_in_a_graph_that_is_not_a_subgraph_is_left_alone(
    number_controller_api: dict,
) -> None:
    """No `outputs` array / object-shaped `outputs` / a slot without
    connect+disconnect / a nameless slot: the link is neither remembered nor
    touched (the pre-v1.2.0 behaviour), and nothing throws."""
    r = number_controller_api["dom"]["nestedNotASubgraph"]
    for case in ("noOutputs", "objectShaped", "noMethods", "noName"):
        assert r[case] == {"threw": None, "collected": [], "stillThere": True, "outLinks": 1}, case
    assert r["pure"] == {"isLink": [True, True, False, False], "nullLink": False}


def test_type_adoption_through_a_subgraph_boundary(number_controller_api: dict) -> None:
    """(a) a SubgraphNode INPUT is an ordinary node input: it adopts its
    declared INT, and off/on works on the outer wire. (c) a wire into the
    subgraph OUTPUT has no node (`getNodeById(-20)` is null): only the link's
    own recorded type is available, so it stays `*` until that is concrete."""
    r = number_controller_api["dom"]["nestedAdoption"]
    assert r["intoSubgraphNode"] == {"badge": "INT", "stored": "INT"}
    assert r["off"]["wired"] is False
    assert r["off"]["remembered"] == [{"node": 542, "input": "steps"}]
    assert r["on"] == {"wired": True, "badge": "INT"}
    assert r["untyped"]["threw"] is None
    assert r["untyped"]["badge"] == "any"
    assert r["untyped"]["stored"] in (None, "*")
    assert r["typed"]["badge"] == "INT"
    assert r["typed"]["nullIds"] == [None, None]


def test_a_user_unplug_of_the_subgraph_output_resyncs_the_row(number_controller_api: dict) -> None:
    """`SubgraphOutput.disconnect()` passes the SubgraphOutput (a name the user
    chose, not `num_N`) as `slot` but this node's output INDEX: the connection
    hook matches the output-kind event by that index's name too."""
    r = number_controller_api["dom"]["nestedUserUnplug"]
    assert r["badgeWired"] == "INT"
    assert r["badgeAfter"] == "any"


def test_the_nested_branches_live_in_the_shared_helpers_once(source: str) -> None:
    """Structure: the -20 detection is one exported pair
    (`isSubgraphOutputLink` / `subgraphOutputSlotOf`) that all three shared
    helpers use, so they can never disagree about what a -20 link is; the
    constant comes from api.js, never a second copy of the number."""
    assert "import { SUBGRAPH_OUTPUT_ID, loggerFor, showToast, subscribeWidgetsChangedExternally } from" in source
    assert "const SUBGRAPH_OUTPUT_ID" not in source
    collect = _function_body(source, "collectOutputTargets(node, idx)")
    assert "subgraphOutputSlotOf(graph, link)" in collect
    assert "node: SUBGRAPH_OUTPUT_ID, input: sub.slot.name" in collect
    disconnect = _function_body(source, "disconnectAllTargets(node, idx)")
    assert "subgraphOutputSlotOf(graph, link)?.slot.disconnect()" in disconnect
    reconnect = _function_body(source, "reconnectRememberedTargets(node, idx, remembered)")
    assert "String(item?.node) === String(SUBGRAPH_OUTPUT_ID)" in reconnect
    assert "reconnectToSubgraphOutput(node, idx, item)" in reconnect
    replug = _function_body(source, "reconnectToSubgraphOutput(node, idx, item)")
    assert "slot.connect(output, node)" in replug
    # never stomp: core's SubgraphOutput.connect replaces an existing link
    assert replug.index("subgraphOutputIsTaken(slot)") < replug.index("slot.connect(output, node)")
    helper = _function_body(source, "subgraphOutputSlotOf(graph, link)")
    assert "Array.isArray(slots)" in helper
    assert "typeof slot.connect !== 'function' || typeof slot.disconnect !== 'function'" in helper


# ------------------------------------------------- fill-style panel sizing
# (owner bug report 2026-09-01: "Increasing the height of the Number
# Controller node doesn't increase the height of the scrollable area, it
# just adds unusable grey space to the bottom of the node".) Pure-function
# margin arithmetic first, then the live growNodeToFitRows mechanism through
# the same fake litegraph node as the checkbox/re-render-law tests above.


def test_panel_content_height(number_controller_api: dict) -> None:
    pure = number_controller_api["pure"]
    assert pure["panelContentHeight"] == [expected for _, expected in PANEL_CONTENT_HEIGHT_CASES]


def test_resolve_dom_widget_margin(number_controller_api: dict) -> None:
    pure = number_controller_api["pure"]
    assert pure["resolveDomWidgetMargin"] == [
        expected for _, expected in RESOLVE_DOM_WIDGET_MARGIN_CASES
    ]


def _expected_panel_content_height(row_count: int) -> int:
    """Python mirror of `panelContentHeight`'s own formula -- HINT_HEIGHT(20)
    + rows*ROW_HEIGHT(26) + PANEL_PADDING(10) -- the same hand-computed
    convention PANEL_CONTENT_HEIGHT_CASES already uses above, kept as a
    function here so the margin-arithmetic test below reads as one
    equation rather than a table lookup."""
    rows = row_count if isinstance(row_count, int) and row_count > 0 else 1  # MIN_SLOTS
    return 20 + rows * 26 + 10


def test_panel_height_for_accounts_for_the_margin_gotcha(number_controller_api: dict) -> None:
    """The documented gotcha: a DOM widget's visible box is `computedHeight
    - 2*margin` (sets.js's `PIN_ROW_HEIGHT`/`state.outerHeight`,
    resolution.js's grid, cross_sweep.js's readout all pre-compensate the
    same way). `panelHeightFor`'s reported number must equal the panel's
    intended CONTENT box plus exactly `2*margin` -- checked for several
    DIFFERENT margins, not just the DOM_WIDGET_MARGIN_FALLBACK default, so
    a future frontend exposing a different `widget.margin` can't silently
    regress this arithmetic without a test noticing."""
    reported = number_controller_api["pure"]["panelHeightFor"]
    assert len(reported) == len(PANEL_HEIGHT_FOR_MARGIN_CASES)
    for (rows, margin), height in zip(PANEL_HEIGHT_FOR_MARGIN_CASES, reported, strict=True):
        assert height - 2 * margin == _expected_panel_content_height(rows), (
            f"panelHeightFor({rows}, {margin}) should exceed panelContentHeight({rows}) "
            f"by exactly 2*{margin}"
        )


def test_fill_style_sizing_has_no_get_max_height(number_controller_api: dict) -> None:
    """Owner bug report 2026-09-01: `getMinHeight`/`getMaxHeight` used to
    return the SAME value, pinning the panel to an exact height no matter
    how tall the node was dragged -- litegraph's `_arrangeWidgets` then had
    no slack to hand the widget. The fix is fill-style: `getMinHeight` only
    (the floor), no `getMaxHeight` at all -- an unset max is litegraph's own
    "take all remaining space" rule (notebook.js's/picker.js's identical
    citation). The actual live arrangement is a rig-only concern (file
    header); this pins the OPTIONS OBJECT shape this file hands litegraph,
    which is the actual mechanism the fix depends on."""
    fs = number_controller_api["dom"]["fillStyleSizing"]
    assert fs["hasGetMaxHeight"] == "undefined"
    assert fs["hasGetMinHeight"] == "function"


def test_panel_min_height_tracks_row_count_with_margin_compensated(
    number_controller_api: dict,
) -> None:
    """The panel's reported height tracks the node's row count (the floor
    itself grows as rows are added) and stays margin-compensated live, not
    just in the pure function above."""
    fs = number_controller_api["dom"]["fillStyleSizing"]
    assert fs["rowCountAfter"] == 3
    assert fs["minHeightAt1Row"] == fs["expectedAt1Row"]
    assert fs["minHeightAt3Rows"] == fs["expectedAt3Rows"]
    assert fs["minHeightAt3Rows"] > fs["minHeightAt1Row"]


def test_floor_holds_across_an_undersized_restore(number_controller_api: dict) -> None:
    """"A minimum height so the panel can never collapse to unusable" --
    growNodeToFitRows must never leave the node SMALLER than its own
    current natural minimum, even when a rebuild restores an undersized
    `size` (e.g. a workflow saved back when this node still reported an
    exact, too-small height)."""
    floor = number_controller_api["dom"]["floorHolds"]
    assert floor["rowCountAfter"] == 3  # 2 saved rows + one spare
    assert floor["sizeAfter"] == floor["floorAfter"], (
        "the node must never be left smaller than its own natural floor"
    )


def test_manual_height_survives_a_rebuild(number_controller_api: dict) -> None:
    """THE bug this whole fix exists for (owner report 2026-09-01): a
    manually-dragged-taller node must not snap back to its natural height
    on a tab switch / undo / redo / reload (attach() then onConfigure(),
    litegraph's real ordering)."""
    rebuild = number_controller_api["dom"]["manualHeightSurvivesRebuild"]
    assert rebuild["rowCountAfter"] == 3
    assert rebuild["sizeAfter"] == 900


def test_manual_height_survives_an_organic_row_addition(number_controller_api: dict) -> None:
    """A NEW row must still grow the node (module docstring's "no `Outputs`
    property" section: the node grows as it fills), but only by that row's
    own height, ON TOP of whatever the user last dragged -- never a reset
    to the bare floor (distributor.js's width-`Math.max` reasoning, mirrored
    for height here)."""
    grown = number_controller_api["dom"]["manualHeightSurvivesRowAdd"]
    assert grown["rowCountAfter"] == 2
    assert grown["sizeAfter"] == 900 + 26  # ROW_HEIGHT


# ------------------------------------------------------- source structure
# The pieces below only run inside attach() against a real litegraph node's
# live connection/configure hooks -- pinned via SOURCE-TEXT assertions,
# tests/test_distributor_js.py's/test_frame_saver_paste_js.py's established
# convention for that class of code.


def test_per_slot_adoption_loops_independently(source: str) -> None:
    """The load-bearing difference from distributor.js (module docstring):
    `resolveAdoptedType` must be called ONCE PER VISIBLE SLOT inside
    `reconcileNode`'s own per-entry loop -- never once for the whole node."""
    body = _function_body(source, "reconcileNode(state, { liveConnect = false } = {})")
    assert "for (const entry of outputEntries(node))" in body
    assert "collectSlotLinkTypes(node, entry.idx)" in body
    assert "resolveAdoptedType(candidates)" in body


def test_type_veto_is_installed_and_consults_is_allowed_type(source: str) -> None:
    """The rig-finding fix: without an active refusal, every wildcard num_N
    output connects to any target type. wireTypeVeto must be installed from
    attach() and its hook must actually consult isAllowedType, not just
    exist as a stub."""
    assert "wireTypeVeto(node)" in source, "not installed from attach()"
    body = _function_body(source, "wireTypeVeto(node)")
    assert "chainHook(" in body and "'onConnectOutput'" in body
    assert "veto: true" in body and "node.onConnectOutput =" not in body
    assert "isAllowedType(inputType)" in body
    assert "return false" in body


def test_veto_returns_false_not_throws(source: str) -> None:
    """Quiet and non-destructive (module docstring): the veto must decline
    via a return value, never an exception."""
    body = _function_body(source, "wireTypeVeto(node)")
    assert "throw" not in body


def test_no_widget_to_convert_dance(source: str) -> None:
    """Rig finding 2: KSampler's INT/FLOAT inputs already exist with a
    concrete `.type` from construction -- there is no 'convert widget to
    input' step this file needs to special-case. Pinned as an absence: no
    code here searches for or manufactures a widget-to-input conversion."""
    assert "convertToInput" not in source
    assert "widgetToInput" not in source


def test_tail_only_removal_is_strictly_lifo(source: str) -> None:
    """applyVisibleRowCount must only ever remove entries strictly ABOVE the
    desired count, sorted highest-array-index first -- distributor.js's/
    resolution.js's shared 'removeOutput splices by position' rule."""
    assert "entries.filter((entry) => entry.n > desired)" in source
    assert ".sort((a, b) => b.idx - a.idx)" in source


def test_never_shrinks_a_wired_or_focused_slot(source: str) -> None:
    """The two floors that together make an unsafe removal impossible: the
    pure row-count formula's wired floor, and the DOM-bound focus floor
    (module docstring's 'never delete the row out from under the cursor').
    Both live in the ONE shared `desiredRowCount` formula (a bug fix found
    while testing, source-pinned separately below) -- `applyVisibleRowCount`
    just calls it."""
    body = _function_body(source, "applyVisibleRowCount(state)")
    assert "const desired = desiredRowCount(state)" in body
    formula_body = _function_body(source, "desiredRowCount(state)")
    assert "computeVisibleRowCount(map, wired)" in formula_body
    assert "focusedSlotFloor(state)" in formula_body
    assert "Math.max(computeVisibleRowCount(map, wired), focusedSlotFloor(state))" in formula_body


def test_row_count_formula_is_shared_not_duplicated(source: str) -> None:
    """The bug this fixes (found while testing, not on the rig): renderRows
    used to compute its own row count WITHOUT the focus floor, so it could
    rebuild the DOM smaller than applyVisibleRowCount had just correctly
    kept, ripping the focused row's `<input>` elements out from under the
    cursor even though the underlying output socket survived. One formula,
    every caller that needs a row count uses it -- pinned as: exactly one
    definition of the Math.max(...) formula in the whole file."""
    pinned = "Math.max(computeVisibleRowCount(map, wired), focusedSlotFloor(state))"
    assert source.count(pinned) == 1
    render_body = _function_body(source, "renderRows(state)")
    assert "desiredRowCount(state)" in render_body
    assert "computeVisibleRowCount(map, wired)" not in render_body
    deferred_body = _function_body(source, "wireRowSync(state)")
    assert "desiredRowCount(state)" in deferred_body


def test_spare_socket_starts_wildcard_not_inherited(source: str) -> None:
    """Unlike distributor.js's spares (which inherit the node's single
    adopted type), a freshly revealed num_N here always starts at WILDCARD
    -- there is no 'the node's type' when every slot adopts independently."""
    body = _function_body(source, "applyVisibleRowCount(state)")
    assert "node.addOutput(slotName(n), WILDCARD)" in body


def test_render_rows_never_writes_to_the_widget(source: str) -> None:
    """The re-render law's second guarantee (module docstring): renderRows
    is read-only with respect to the widget -- every widget write happens
    from writeSlotField/reconcileNode, never from the repaint path."""
    body = _function_body(source, "renderRows(state)")
    assert "widget.value =" not in body
    assert ".callback?.(" not in body


def test_render_rows_guards_each_field_independently(source: str) -> None:
    """Per-FIELD (not per-row) activeElement guards -- generalized from
    notebook.js's populateEditor() single-field guard to this node's two
    independent inputs per row."""
    body = _function_body(source, "renderRows(state)")
    assert "activeElement !== row.nameInput" in body
    assert "activeElement !== row.valueInput" in body


def test_write_slot_field_is_the_sole_user_mutation_point(source: str) -> None:
    """The durable-store law: writeSlotField is the only place a user
    keystroke ever reaches the widget. It merges an arbitrary `patch`
    (`{name}`/`{value}` from typing, `{enabled}`/`{links}` from the
    checkbox) onto the existing entry via a plain spread -- the only
    fallback default (used when the slot has no entry yet) supplies a
    `type`, but nothing here ever independently DECIDES a type from patch
    data; only reconcileNode (a separate, source-pinned function) does."""
    body = _function_body(source, "writeSlotField(node, n, patch)")
    assert "widget.value = json" in body
    assert "map[key] = { ...existing, ...patch }" in body
    assert body.count("type") == 1, "the only type-shaped default may live in the fallback object"


def test_veto_judges_the_kind_from_live_links_and_runs_after_the_allowlist(source: str) -> None:
    """The kind check must read the row's LIVE links (`collectSlotLinkTypes` ->
    `resolveAdoptedType`, the same per-slot read adoption uses) -- not
    `output.type`, which only narrows after the deferred reconcile -- and it
    must run AFTER the allowlist refusal so a non-number target still gets the
    original message. Same quiet `return false`, no exception."""
    body = _function_body(source, "wireTypeVeto(node)")
    allow_at = body.index("isAllowedType(inputType)")
    kind_at = body.index("wouldMixKinds(carriedType, inputType)")
    assert allow_at < kind_at
    assert "resolveAdoptedType(collectSlotLinkTypes(this, outputIndex)).type" in body
    code = "\n".join(ln for ln in body.splitlines() if not ln.strip().startswith("//"))
    assert "output.type" not in code
    assert "mixRefusalMessage(carriedType, inputType)" in body
    assert "throw" not in body


def test_render_reads_the_type_tag_through_the_shared_exact_match_reader(source: str) -> None:
    """One reader for the stored tag (`storedJsonType`), so the panel and the
    backend can never disagree about which tags are real -- the old inline
    `=== 'INT' || === 'FLOAT'` test is gone from the render path."""
    body = _function_body(source, "renderRows(state)")
    assert "storedJsonType(entry)" in body
    assert "entry?.type ===" not in body
    assert "stateTextFor(jsonType, shownValue)" in body


def test_the_true_false_word_is_hidden_unless_the_row_is_boolean(source: str) -> None:
    """Old rows must lay out exactly as before: the word's base class is
    `display: none`, and only a BOOLEAN row's render adds an -on/-off class."""
    assert ".epsnc-row-state { display: none;" in source
    assert ".epsnc-row-state-on { display: block;" in source
    assert ".epsnc-row-state-off { display: block;" in source
    body = _function_body(source, "renderRows(state)")
    assert ": 'epsnc-row-state'" in body


def test_the_state_word_sits_between_the_name_and_the_value_box(source: str) -> None:
    """Keeps the value box and the type badge in the same columns as every
    INT/FLOAT row (the word takes its width from the flexible name field)."""
    body = _function_body(source, "buildRowEl(state, n)")
    assert "nameInput,\n    stateEl,\n    valueInput,\n    typeEl\n" in body


def test_value_input_skips_incomplete_numbers(source: str) -> None:
    """An unparseable value (empty, a bare '-', a trailing letter) must
    never overwrite the last complete committed number."""
    body = _function_body(source, "buildRowEl(state, n)")
    assert "valueFromTyping(valueInput.value, typingTypeFor(entry, liveType))" in body
    assert "if (value === undefined) return" in body


# --------------------------------------------------------- checkbox feature
# The DOM/live-connection round trip is verified directly above
# (test_checkbox_round_trip_detaches_and_reconnects et al.); these pin the
# structural rules that are hard to observe from outside the panel.


def test_disconnect_uses_the_rig_verified_call(source: str) -> None:
    """The owner's rig verification is the entire justification for this
    feature's mechanism (module docstring): `target.disconnectInput(slot)`
    is the exact call that leaves the target's own widget value untouched
    while removing the link."""
    body = _function_body(source, "disconnectAllTargets(node, idx)")
    assert "target.disconnectInput(link.target_slot)" in body


def test_reconnect_goes_through_the_validated_connect_path(source: str) -> None:
    """Reconnecting uses `node.connect(...)`, the same path a manual drag
    uses -- so wireTypeVeto still applies to a checkbox-driven reconnect,
    not a second, unvetted way to make a link."""
    body = _function_body(source, "reconnectRememberedTargets(node, idx, remembered)")
    assert "node.connect(idx, target, targetSlot)" in body


def test_reconnect_fails_soft_and_never_stomps(source: str) -> None:
    """Every one of the three fail-soft cases the owner's brief calls out
    by name: a target node no longer on the graph, an input that no longer
    exists by that name, and a slot another link has since claimed."""
    body = _function_body(source, "reconnectRememberedTargets(node, idx, remembered)")
    assert "if (!target) continue" in body
    assert "if (targetSlot === -1) continue" in body
    assert "if (target.inputs[targetSlot].link != null) continue" in body
    assert "throw" not in body


def test_remembered_links_keyed_by_name_not_slot_index(source: str) -> None:
    """Inputs restore BY NAME (this pack's non-negotiable law) -- the
    remembered target must be looked up by matching `.name`, never by
    trusting a slot INDEX to still mean the same thing after a reload."""
    body = _function_body(source, "reconnectRememberedTargets(node, idx, remembered)")
    assert "(target.inputs || []).findIndex((inp) => inp?.name === item?.input)" in body


def test_disable_captures_fresh_targets_not_stale_ones(source: str) -> None:
    """collectOutputTargets reads the LIVE graph, never a previously-stored
    `links` list -- what gets remembered on disable is always whatever is
    ACTUALLY about to be removed."""
    body = _function_body(source, "collectOutputTargets(node, idx)")
    assert "output?.links" in body
    assert "graph?.getNodeById?.(link.target_id)" in body


def test_slot_carries_content_folds_in_disabled(source: str) -> None:
    """A disabled row must not vanish from the map/panel just because its
    name/value happen to be blank -- slotCarriesContent's own rule, pinned
    at the call site too since this is the row-count/prune floor."""
    body = _function_body(source, "slotCarriesContent(entry)")
    assert "entry.enabled === false" in body


def test_apply_enabled_state_to_wiring_is_called_from_sync_node(source: str) -> None:
    """Owner ask 4: syncNode -- the one orchestrator every hook uses -- must
    run applyEnabledStateToWiring on every pass, not only from a specially
    detected external write (its own idempotency, pinned separately below,
    is what makes running it unconditionally safe)."""
    body = _function_body(source, "syncNode(state)")
    assert "applyEnabledStateToWiring(state)" in body
    apply_at = body.index("applyEnabledStateToWiring(")
    count_at = body.index("applyVisibleRowCount(")
    assert apply_at < count_at, "wiring must be reconciled before the row count is derived from it"


def test_apply_enabled_state_to_wiring_diffs_both_directions(source: str) -> None:
    body = _function_body(source, "applyEnabledStateToWiring(state)")
    assert "!storedEnabled && entry.wired" in body
    assert "disconnectAllTargets(node, entry.idx)" in body
    assert "storedEnabled && !entry.wired" in body
    assert "reconnectRememberedTargets(node, entry.idx, remembered)" in body


def test_auto_reenable_runs_only_from_the_connection_hook(source: str) -> None:
    """The ambiguity this function's own docstring explains: 'stored off,
    still wired' looks identical whether a user just dragged a new wire
    (should re-enable) or an Apply hasn't caught up yet (should disconnect)
    -- only the CALLER's context resolves it. Pinned as: exactly one call
    site (wireRowSync's deferred pass), and it is NOT called from syncNode
    or applyEnabledStateToWiring themselves."""
    total = source.count("autoReenableNewlyWiredRows(state)")
    declaration = source.count("function autoReenableNewlyWiredRows(state)")
    assert total - declaration == 1, "must be CALLED from exactly one place"
    sync_body = _function_body(source, "syncNode(state)")
    assert "autoReenableNewlyWiredRows" not in sync_body
    apply_body = _function_body(source, "applyEnabledStateToWiring(state)")
    assert "autoReenableNewlyWiredRows" not in apply_body


def test_auto_reenable_runs_before_the_general_sync(source: str) -> None:
    """Inside the deferred connect-triggered pass, the auto-reenable flip
    must land BEFORE syncNode (and therefore before
    applyEnabledStateToWiring) gets a chance to read the row and treat it
    as a stale-wiring mismatch instead."""
    body = _function_body(source, "wireRowSync(state)")
    reenable_at = body.index("autoReenableNewlyWiredRows(state)")
    reconcile_at = body.index("reconcileNode(state, { liveConnect: true })")
    assert reenable_at < reconcile_at


def test_reconnect_attempts_are_forgotten_not_retried_forever(source: str) -> None:
    """Both places that attempt a reconnect from remembered `links` clear
    that memory afterward (`FORGOTTEN`: `links: undefined` etc. --
    JSON.stringify drops it) --
    otherwise a row a user later unplugs BY HAND, with nothing to do with
    the checkbox, would silently reconnect itself again on the very next
    sync pass, since applyEnabledStateToWiring runs on every one of them."""
    apply_body = _function_body(source, "applyEnabledStateToWiring(state)")
    assert "FORGOTTEN" in apply_body
    setrow_body = _function_body(source, "setRowEnabled(state, n, checked)")
    assert "FORGOTTEN" in setrow_body
    reenable_body = _function_body(source, "autoReenableNewlyWiredRows(state)")
    assert "FORGOTTEN" in reenable_body


def test_checkbox_change_handler_calls_set_row_enabled(source: str) -> None:
    body = _function_body(source, "buildRowEl(state, n)")
    assert "setRowEnabled(state, n, enabledInput.checked)" in body


def test_disabled_row_renders_dimmed(source: str) -> None:
    """Owner ask 6: a disabled row must be visibly off at a glance."""
    body = _function_body(source, "renderRows(state)")
    assert "epsnc-row-disabled" in body
    assert "row.enabledInput.checked = enabled" in body


# ------------------------------------------------------------- FORMAT §7/§8


def test_no_canvas_drawing(source: str) -> None:
    """This node has no on-canvas control at all -- one addDOMWidget panel,
    per module docstring's 'no canvas drawing, by construction' paragraph.
    The module docstring itself discusses these two hooks in prose (why
    this file doesn't need them), so the pin looks for an ASSIGNMENT to
    either, not just the bare word anywhere in the file."""
    assert "node.onDrawForeground" not in source
    assert "node.onMouseDown" not in source
    assert ".onDrawForeground =" not in source
    assert ".onMouseDown =" not in source


def test_no_per_tick_repaint_loop(source: str) -> None:
    """Change-gated repaints only -- never a per-tick setDirtyCanvas loop
    (the pack's 1Hz-poller lesson)."""
    assert "setInterval(" not in source
    assert "requestAnimationFrame(" not in source


def test_no_window_or_document_level_listeners(source: str) -> None:
    """Every listener this file installs is scoped to one input element
    (keydown stopPropagation / blur) -- there is no window/document-level
    listener that would need the capture-phase law FORMAT.md §7/§8
    otherwise requires."""
    assert "window.addEventListener" not in source
    assert "document.addEventListener" not in source


def test_hidden_widget_sets_both_flags(source: str) -> None:
    """FORMAT.md §7.5: canvas reads widget.hidden, Vue-nodes reads
    widget.options.hidden -- both must be set or the widget leaks into one
    renderer or the other."""
    body = _function_body(source, "hideValuesWidget(node, widget)")
    assert "widget.hidden = true" in body
    assert "widget.options = " in body
    assert "hidden: true" in body


def test_attach_dom_widget_reports_no_get_max_height(source: str) -> None:
    """Owner bug report 2026-09-01 (file header): the fix is fill-style --
    `getMinHeight` only, no `getMaxHeight` -- so litegraph's own
    `_arrangeWidgets` has the slack to hand a dragged-taller node's extra
    room to the widget."""
    body = _function_body(source, "attachDomWidget(state)")
    assert "getMinHeight: () => currentPanelHeight(state)" in body
    assert "getMaxHeight" not in body


def test_grow_node_to_fit_rows_never_writes_an_absolute_height(source: str) -> None:
    """A user's manual height must not be stomped by a later row change
    unless the natural minimum genuinely exceeds it (task/owner
    requirement) -- `Math.max` against the node's CURRENT height, mirroring
    distributor.js's own width-growth reasoning; never an unconditional
    `node.setSize([..., floor])` overwrite."""
    body = _function_body(source, "growNodeToFitRows(state)")
    assert "Math.max(node.size[1] + delta, floor)" in body
    assert "node.setSize([node.size[0], floor])" not in body


def test_growth_baseline_resets_on_wholesale_replacement(source: str) -> None:
    """picker.js's own 2026-08-14 compounding-growth bug, guarded against
    here the same way: `state.lastRowCount` must be reset to `null`
    immediately before BOTH kinds of wholesale `values`-widget replacement
    (a `configure()` restore and a Universal State Controller Apply) --
    otherwise growNodeToFitRows would diff two row counts that were never
    actually adjacent in time and pile a bogus delta on top of the size
    that replacement had just legitimately set."""
    reload_body = _function_body(source, "attach(node)")
    assert "state.lastRowCount = null" in reload_body
    assert reload_body.count("state.lastRowCount = null") >= 2, (
        "expected a reset in both node.__epsNcReload and the onConfigure wrap"
    )


def test_attach_never_throws(source: str) -> None:
    """FORMAT.md §7/§8's fail-soft law: attach() wraps its entire body in
    try/catch -> console.warn."""
    body = _function_body(source, "attach(node)")
    assert "try {" in body
    assert "warn('attach failed', error)" in source


def test_sync_node_never_throws(source: str) -> None:
    body = _function_body(source, "syncNode(state)")
    assert "try {" in body
    assert "catch (error)" in body


def test_deferred_hook_guards_restore_and_missing_graph(source: str) -> None:
    """distributor.js's wireOutputGrowth's two litegraph findings, ported:
    the restoring flag (don't mutate under configure()'s live restore-loop
    iterator) and the graph-presence check (a node removed from the graph
    meanwhile needs no pass)."""
    body = _function_body(source, "wireRowSync(state)")
    assert "node.configure = function" in body
    assert "chainHook(\n    node,\n    'onConnectionsChange'," in body
    assert "hook.restoring = true" in body
    assert "hook.restoring = false" in body
    assert "if (hook.restoring || !target.graph) return" in body


def test_growth_defers_past_the_litegraph_call_frame(source: str) -> None:
    body = _function_body(source, "wireRowSync(state)")
    assert "setTimeout(" in body
    assert "hook.scheduled" in body


# ------------------------------------------------- text rows (2026-12-08)


def _check(number_controller_api: dict, key: str, cases: list, label: str) -> None:
    got = number_controller_api["pure"][key]
    assert len(got) == len(cases)
    for case, actual in zip(cases, got, strict=True):
        assert actual == case[-1], f"{label}{case[:-1]!r} -> {actual!r}, wanted {case[-1]!r}"


def test_value_from_typing(number_controller_api: dict) -> None:
    _check(number_controller_api, "valueFromTyping", VALUE_FROM_TYPING_CASES, "valueFromTyping")


def test_value_for_adopted_type(number_controller_api: dict) -> None:
    _check(
        number_controller_api,
        "valueForAdoptedType",
        VALUE_FOR_ADOPTED_TYPE_CASES,
        "valueForAdoptedType",
    )


def test_text_cannot_feed(number_controller_api: dict) -> None:
    _check(number_controller_api, "textCannotFeed", TEXT_CANNOT_FEED_CASES, "textCannotFeed")


def test_combo_mismatch(number_controller_api: dict) -> None:
    pure = number_controller_api["pure"]
    for (value, options, is_problem), message in zip(
        COMBO_MISMATCH_CASES, pure["comboMismatch"], strict=True
    ):
        assert bool(message) is is_problem, f"comboMismatch({value!r}, {options!r}) -> {message!r}"
    text = pure["comboMismatchText"]
    assert '"eulr"' in text and "sampler_name" in text
    assert "a, b, c, d, ..." in text, "names a few options and says there are more"


def test_mix_refusal_names_both_kinds_and_the_new_node_name(number_controller_api: dict) -> None:
    message = number_controller_api["pure"]["mixRefusal"]
    assert message.startswith("EPS Value Controller")
    assert "number (INT)" in message and "dropdown (COMBO)" in message


def test_blank_row_wired_into_text_takes_the_inputs_own_text(number_controller_api: dict) -> None:
    """Wiring alone must not change what the workflow does: the row shows and
    sends what the input already held. Typing then stores the text verbatim,
    digits and the empty string included (a text row never turns '30' into a
    number)."""
    row = number_controller_api["dom"]["textRow"]
    assert row["storedAfterWire"] == {"name": "", "value": "ComfyUI", "type": "STRING"}
    assert row["boxAfterWire"] == "ComfyUI"
    assert row["badge"] == "TEXT"
    assert "epsnc-row-text" in row["rowClass"]
    assert row["inputmode"] == "text"
    assert row["outputType"] == "STRING"
    assert row["storedAfterTyping"]["value"] == "shot 07"
    assert row["storedAfterEmptying"]["value"] == ""
    assert row["storedAfterDigits"]["value"] == "30"


def test_a_number_wired_into_text_is_sent_as_its_text(number_controller_api: dict) -> None:
    result = number_controller_api["dom"]["numberIntoText"]
    assert result["stored"] == {"name": "n", "value": "7.5", "type": "STRING"}
    assert result["box"] == "7.5"


def test_unwired_text_and_the_number_input_refusals(number_controller_api: dict) -> None:
    result = number_controller_api["dom"]["unwiredText"]
    assert result["storedUnwired"] == {"name": "", "value": "portrait", "type": "*"}
    assert "epsnc-row-text" in result["rowClassUnwired"]
    assert result["intoNumberRefused"] and result["stepsStillUnwired"]
    assert result["intoTextAccepted"]
    assert result["storedAfterText"] == {"name": "", "value": "portrait", "type": "STRING"}
    assert result["mixRefused"], "a row feeding text must not also feed a number input"
    assert result["numericTextAccepted"]
    assert result["numericTextStored"] == {"name": "", "value": 30, "type": "INT"}


def test_dropdown_row_adopts_the_choice_and_reports_a_value_not_in_the_list(
    number_controller_api: dict,
) -> None:
    result = number_controller_api["dom"]["dropdown"]
    assert result["storedAfterWire"] == {"name": "", "value": "euler", "type": "STRING"}
    assert result["badge"] == "TEXT"
    assert "epsnc-row-value-bad" not in result["classOk"]
    assert result["storedBad"]["value"] == "eulr", "what was typed is kept, not replaced"
    assert "epsnc-row-value-bad" in result["classBad"]
    assert "sampler_name" in result["titleBad"] and "euler, heun, dpmpp_2m" in result["titleBad"]
    assert len(result["toastsAfterBad"]) == 1, "said once, not on every blur"
    assert "Row 1" in result["toastsAfterBad"][0] and "eulr" in result["toastsAfterBad"][0]
    assert "epsnc-row-value-bad" not in result["classFixed"]
    assert result["toastCountAfterFix"] == 1


def test_text_row_survives_untick_and_tick(number_controller_api: dict) -> None:
    result = number_controller_api["dom"]["textRowToggle"]
    assert result["unpluggedOff"] and result["storedOff"] == "shot" and result["typeOff"] == "*"
    assert result["pluggedOn"]
    assert result["storedOn"] == {"value": "shot", "type": "STRING"}


def test_saved_text_row_restores_unchanged(number_controller_api: dict) -> None:
    """A saved text '0' must come back as '0', not be replaced by the wired
    input's own text: that takeover is for a live wire only."""
    result = number_controller_api["dom"]["textRowRestore"]
    assert result["stored"] == {"name": "prefix", "value": "0", "type": "STRING"}
    assert result["box"] == "0"


def test_text_on_a_number_row_is_reported_not_hidden(number_controller_api: dict) -> None:
    result = number_controller_api["dom"]["textOnNumberRow"]
    assert result["stored"]["value"] == "portrait"
    assert "epsnc-row-value-bad" in result["cls"]
    assert "sends 0" in result["title"]


def test_typing_type_for(number_controller_api: dict) -> None:
    _check(number_controller_api, "typingTypeFor", TYPING_TYPE_FOR_CASES, "typingTypeFor")


def test_digits_typed_into_an_unticked_text_row_keep_their_leading_zeros(
    number_controller_api: dict,
) -> None:
    result = number_controller_api["dom"]["textRowToggle"]["digitsTypedWhileOff"]
    assert result == {"value": "0007", "type": "STRING"}


def test_row_on_a_number_only_union_input_refuses_text(number_controller_api: dict) -> None:
    stored = number_controller_api["dom"]["unionNumberRow"]["stored"]
    assert stored["value"] == 12, "text typed into a number row must not replace the last number"


def test_named_row_still_at_zero_takes_the_inputs_text(number_controller_api: dict) -> None:
    stored = number_controller_api["dom"]["namedBlankRow"]["stored"]
    assert stored == {"name": "prefix", "value": "ComfyUI", "type": "STRING"}



def test_text_meets_an_on_off_input(number_controller_api: dict) -> None:
    """v1 only: an unwired row holding an on/off word becomes that switch when
    wired into a toggle; text that is not an on/off answer is refused."""
    r = number_controller_api["dom"]["textMeetsBoolean"]
    assert r["wordRow"] == {"name": "gate", "value": 0, "type": "BOOLEAN"}
    assert (r["wordBox"], r["wordState"]) == ("0", "false")
    assert r["refused"] is True and r["refusedWired"] is False
    assert len(r["toasts"]) == 1
    assert '"portrait"' in r["toasts"][0] and "an on/off (BOOLEAN) input" in r["toasts"][0]
