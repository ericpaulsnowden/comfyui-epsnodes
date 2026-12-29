"""EPSNumberController (FORMAT.md section 6.17, display: "EPS Value
Controller"; "EPS Number Controller" until 2026-12-08 -- the class id, this
module's name and the `num_N` socket names are unchanged so saved workflows
keep opening) -- one node, up to MAX_OUTPUTS (currently 16) independently
named rows, each a plain box wired to wherever a workflow needs a hand-typed
number or text.

**Text rows (owner ask 2026-12-08: "can we change the EPS Number controller
to also accept strings").** A row's `value` may be a JSON string and its
`type` may be `"STRING"` (the frontend writes that for a row wired into a
STRING socket or a dropdown). Such a row returns a Python `str`: the stored
string verbatim. The frontend converts a number to its text when the row
adopts the type, so a number under a `"STRING"` tag is only ever a hand-built
prompt; it is formatted here as best effort (`30` -> `"30"`). A string under
`"INT"`/`"FLOAT"` is read as a number when it is one, else warned about and
`0` (a BOOLEAN row: `False`). An untyped row returns a string as it is. A broken `"STRING"` row reads
`""`, not `0`. Note that ComfyUI does not check a WIRED dropdown value
against the dropdown's list (only literal widget values are validated), so a
text row's value reaches the consuming node unchecked; the panel marks a
value that is not in the list.

**Several values in one row, and `{Row Name}` (owner ask 2026-12-28).** A
number or dropdown row may hold a comma list (`2.0, 4.0`). The FRONTEND turns
that into one queued job per combination (`web/eps_image/value_runs.js`), so
this module normally sees single values only. A list that arrives here anyway
was queued by something other than the ComfyUI page (an API script): a number
row then uses its FIRST value and warns; a dropdown row cannot be told from
plain text here and is sent whole. In a text row, `{Row Name}` (any case) is
replaced by that row's value exactly as its own output sends it, so a filename
can say which run it came from; `off` for an unticked row, whose value is not
in use. Anything in braces that is not a row's name is left alone, so
`{a|b}` prompt syntax and `%date%` patterns pass through.

The owner's own framing: "It could have any number of outputs. Each output
would have a field attached to it where a user could type in a number. This
would allow all numerical values for a workflow to be saved in one place,
and for those values to all be controlled at the same time with our
universal state controller." So this node is deliberately NOT a fancy
numeric widget -- no min/max, no seed-style randomize, no step/scrub (owner
answer, verbatim: "just a plain number box"). Its entire job is to be one
place many otherwise-scattered numbers can live, so the Universal State
Controller (FORMAT.md §6.16) can save and recall all of them together.

**Untyped until wired, then adopts INT, FLOAT or BOOLEAN (owner answer;
BOOLEAN added 2026-10-25).** A row starts as a plain number with no ComfyUI
type. The FRONTEND is what notices a row got wired to a socket and records
that socket's concrete type (INT/FLOAT/BOOLEAN) into this node's own
`values` widget -- the backend never inspects the graph to decide this (this
module has no `prompt`/`unique_id` hidden inputs at all, unlike
EPSDistributor's wiring-aware `check_lazy_status`: nothing here is gated, so
there is nothing that needs graph access). The backend's whole job is the
last mile: given a row's recorded `type` and its typed-in `value`, hand back
a Python `int`, `float` or `bool` that actually behaves like one downstream.

**BOOLEAN (owner ask, verbatim, 2026-10-25: "For the number controller node
it would be useful if one of the options was a boolean. A user would need to
input a 0 or 1 but it could hook into boolean inputs that accept true or
false.").** The user still types a plain number -- `0` or `1` -- into the
same number box; the row just adopts BOOLEAN when it is wired into a BOOLEAN
socket (a toggle widget's socket, or an optional BOOLEAN input), and this
backend then emits a real Python `bool` (`value != 0`) instead of an `int`.
There is NO new widget and NO new output type: the kind lives in the
existing `values` JSON's per-row `type` tag, so `widgets_values` stays
positionally identical to every older save, and `RETURN_TYPES` stays `*`
(core's `validate_node_input` accepts `*` on either side of a link, which is
what lets a `*` output feed a BOOLEAN socket in the first place). A row is
ONE kind: the FRONTEND refuses to wire one row into both a BOOLEAN socket and
an INT/FLOAT socket, so this backend never has to decide between them.

**Coercion is the reason this node exists on the backend at all.**
ComfyUI's own INT-typed sockets/widgets genuinely misbehave when fed a
Python `float` (e.g. a `steps` input landing a `30.0` from an upstream
computation) -- some nodes cast, some silently truncate, some error deep
inside a sampler far from this node. Coercing HERE, once, per the row's
adopted type, means every downstream INT socket gets a real `int` and every
FLOAT socket gets a real `float`, regardless of what the widget happened to
serialize.

**RETURN_NAMES is class-level and therefore generic (`num_1`..`num_16`),
not the user's row names.** ComfyUI reads `RETURN_NAMES` off the CLASS,
once, at node-type registration -- it has no per-instance hook for output
labels. The user's typed name (`values[num_N].name`) is display text the
FRONTEND draws as this instance's socket label (litegraph `output.label`,
the same non-`.name` mechanism EPSDistributor's own renamable outputs use
-- see nodes_distributor.py's "Outputs are renamable" section); the
backend's positional contract underneath never moves. The name never
changes what its own row sends: it is for the on-node display, for
`{Row Name}` in text rows (above) and for matching a row across machines
when the Universal State Controller applies a saved state to a
differently-ordered graph (module docstring's
`name`-never-feeds-its-own-value rule -- see FORMAT.md §6.16's M3
cross-machine matching writeup for the general mechanism this feeds).

**No gating, so none of EPSDistributor's execution-graph machinery
applies.** Every row always carries a real number -- there is no "off"
state, nothing to block, and no upstream to skip -- so this node declares
no `INPUT_IS_LIST`/`OUTPUT_IS_LIST` (nothing here is a list in the first
place: sixteen independent SCALAR outputs, not one value fanned into many
runs or many runs merged into one), no `ExecutionBlocker` import anywhere,
and no lazy inputs. `get_numbers` always returns a fixed
`MAX_OUTPUTS`-length tuple, one Python number per slot, unconditionally.

**No `IS_CHANGED`.** `values` is an ordinary tracked STRING widget, and
ComfyUI's own prompt-hash caching already includes every widget value in a
node's cache key -- editing any row's number changes `values`, which
changes the hash, which invalidates the cache on its own. There is no
other state here that could go stale (contrast §6.7's EPSFrameSaver, whose
`IS_CHANGED` exists because an on-disk video file can change without the
node's own widgets changing at all -- nothing analogous is true here).

**Bridge widget: `values`, a required hidden STRING, JSON object keyed
`num_1`..`num_MAX_OUTPUTS` (FORMAT.md §6.16's JSON-bridge pattern, same
generic shape EPSDistributor's `toggles` and the Prompt Notebook's
`pinned`/`drafts` widgets use).** Each present key maps to `{"name": str,
"value": <JSON number>, "type": "INT" | "FLOAT" | "BOOLEAN" | "*"}`. `required`, not
`optional` -- unlike EPSDistributor's `toggles` (where an ABSENT widget
still has a sensible default: "every output enabled"), `values` IS this
node's entire reason for being; there is no meaningful "everything reads a
sane number" default for a node whose only job is holding hand-typed
numbers, so an API caller who actually wants specific numbers out of this
node must supply them, exactly like the Prompt Notebook's own required
`file`/`entry` widgets (nodes_notebook.py) for the same reason: it is the
node's own essential state, not an optional override of an otherwise
complete default behavior. `default="{}"` still means the node NEVER
fails to run without it -- every row simply reads `0` (see below) --
`required` only affects hand-built `/prompt`s that omit the key entirely at
validation time, not what `get_numbers` does once it runs.

**Degrade table (never raises, one bad row never poisons its neighbours):**
- The whole `values` string fails to parse as JSON, or parses to something
  other than a JSON object -> logged ONCE, every row reads `0` (mirrors
  EPSDistributor's own `_parse_toggles` degrade contract exactly, including
  the blank-input-is-silent case: an empty/`None` `values` is the node's own
  fresh-node default, not a malformed value, so it degrades to `{}` with NO
  warning).
- A row's key (`num_N`) is simply ABSENT from an otherwise-valid `values`
  object -> that row reads `0`, SILENTLY. This is the ordinary steady state
  for every row past however many the user has actually created (the
  frontend only ever writes an entry for a row that exists, the same way
  EPSDistributor's `toggles` only ever names the slots it has overridden) --
  warning on every one of the ~12 unused slots on every single queue would
  be pure log noise for the single most common case this node has, so this
  follows EPSDistributor's own "absent key -> silent default" precedent
  (`_enabled_slots`'s `.get(key, True)`) rather than the letter of "missing
  key -> logger.warning" read as applying even here.
- A row's entry IS present but is malformed in some way that actually
  indicates broken data (not a JSON object at all; its `value` is missing,
  `null`, a bool, a string, or any other non-numeric JSON type; its `value`
  is `NaN`/`Infinity`/`-Infinity`; its `value` is a JSON number too large
  for a Python `float` to represent) -> that row logs a WARNING and reads
  `0` -- or `False` when the row's own `type` is `"BOOLEAN"`, so a toggle
  socket never receives a number it did not ask for (a row whose entry is
  not even an object has no readable `type`, and reads `0`). `type` is never
  validated this strictly -- an unrecognized `type` (anything other than the
  literal strings `"INT"`/`"FLOAT"`/`"BOOLEAN"`) is treated exactly like
  `"*"` (module docstring's coercion table), silently, since a foreign/
  future type tag is not evidence of corrupted data the way a non-numeric
  `value` is.
- `TypeError`/`ValueError` is the parse catch (mirrors every other JSON
  bridge in this pack): `UnicodeDecodeError` is itself a `ValueError`
  subclass, so a `values` payload handed in as raw undecodable bytes by
  some exotic non-frontend caller degrades exactly like garbled text
  instead of raising.

**Coercion table, per row, once `value` is confirmed a finite non-bool
`int`/`float`:**
- `type == "INT"` -> ``int(round(value))`` (half away from zero).
- `type == "FLOAT"` -> ``float(value)``.
- `type == "BOOLEAN"` -> ``value != 0``, a real Python `bool`: `0`/`0.0`/
  `-0.0` -> `False`; `1`, `-1`, `2.5` and any other finite non-zero number
  (`1e308` included) -> `True`. Exactly the "any other number snaps to 1 if
  non-zero" rule the panel shows, so the box and the socket can never
  disagree. A non-finite, non-numeric or unrepresentable `value` degrades to
  `False` (degrade table above).
- `type == "*"`, absent, or any unrecognized tag (not yet wired) ->
  whichever Python type ROUND-TRIPS EXACTLY: `30` (or `30.0`) stays an
  `int`; `7.5` stays a `float`. This is the one case where the row's OWN
  number decides its Python type, because there is no wired socket to
  defer to yet.

**Compatibility (2026-10-25).** `BOOLEAN` is a new tag, so an OLDER EPSNodes
build reading a workflow saved with a BOOLEAN row falls into the last bullet
above (its backend only knows INT/FLOAT): the row is treated as untyped and
the socket receives ``1``/``0`` as a plain `int` (a stored fraction such as
`2.5`, which the panel only DISPLAYS as `1`, arrives as `2.5`) instead of
``True``/``False``. Every ordinary toggle reads that identically (`if flag:`),
a node that tests ``flag is True`` would not. An older FRONTEND additionally
shows the row as `any`, refuses NEW wires into BOOLEAN sockets, and rewrites
the tag to `*` the next time it syncs -- which loses nothing, because the
type is always re-derived from the live wiring when the workflow is opened
again on a current build. Old workflows (INT/FLOAT/`*` rows) are untouched by
this feature: nothing about their coercion moved.
"""

from __future__ import annotations

import json
import logging
import math
import re
from typing import Any, ClassVar

logger = logging.getLogger("eps_image")

#: How many num_N sockets this node declares. RETURN_TYPES/RETURN_NAMES are
#: both DERIVED from it, never hand-typed (nodes_distributor.py's own
#: MAX_OUTPUTS comment has the full "why 16, why a hard ceiling, why raising
#: it later is safe" argument -- it applies here verbatim, for the identical
#: reason: outputs resolve POSITIONALLY in a saved link
#: (`[origin_id, origin_slot]` indexed straight into RETURN_TYPES), unlike
#: EPSSwitcher's by-NAME inputs, which is why this can't just grow
#: unbounded the way Switcher's image_N inputs do).
MAX_OUTPUTS = 16

#: Default `values` widget value: no rows recorded yet, so every slot reads
#: as the degrade value (`0`) until the frontend creates a row.
DEFAULT_VALUES = "{}"

#: `num_1`..`num_MAX_OUTPUTS`, the fixed key vocabulary `values` may use.
#: The one place the naming scheme (`num_{n}`) is spelled out; RETURN_NAMES
#: below is built from this SAME tuple, so the widget's keys and the
#: node's socket names can never drift apart.
_SLOT_KEYS = tuple(f"num_{n}" for n in range(1, MAX_OUTPUTS + 1))


def _parse_values(values: Any) -> dict[str, Any]:
    """Best-effort JSON-object parse of the `values` widget value.

    Adapted from (not imported from) nodes_distributor.py's
    `_parse_toggles` -- same degrade contract, own log text, so a malformed
    value reported here always says "EPS Number Controller", never
    misattributes to a sibling node (own-your-helpers precedent, also
    followed by nodes_cross_sweep.py). Never raises: a malformed/foreign
    value degrades to "no rows recorded" -- i.e. every slot reads `0` --
    rather than crashing the node, logging a warning so the cause is
    visible without being fatal. An empty/`None` value is the ordinary
    fresh-node default, not a malformed one, so it is silent.
    """
    if not values:
        return {}
    try:
        parsed = json.loads(values)
    except (TypeError, ValueError) as exc:
        # UnicodeDecodeError is a ValueError subclass, so raw undecodable
        # bytes from an exotic caller degrade the same way as garbled text.
        logger.warning(
            "EPS Value Controller: malformed `values` (%s); every row reads as 0",
            exc,
        )
        return {}
    if not isinstance(parsed, dict):
        logger.warning(
            "EPS Value Controller: `values` was not a JSON object (got %r); "
            "every row reads as 0",
            type(parsed).__name__,
        )
        return {}
    return parsed


def _number_from_text(text: str) -> int | float | None:
    """The number *text* spells, or None. Whole numbers stay `int`."""
    stripped = text.strip()
    if not stripped:
        return 0
    try:
        return int(stripped)
    except ValueError:
        pass
    try:
        return float(stripped)
    except ValueError:
        return None


def _first_of_number_list(text: str) -> int | float | None:
    """The first number of a comma list (`"2.0, 4.0"` -> `2.0`), or None when
    *text* is not a list made only of finite numbers."""
    if "," not in text:
        return None
    numbers = [_number_from_text(piece) for piece in text.split(",") if piece.strip()]
    if not numbers or any(n is None or not math.isfinite(n) for n in numbers):
        return None
    return numbers[0]


#: `{Row Name}` in a text row. Mirrored by `PLACEHOLDER_RE` in value_runs.js,
#: which has to know which text rows change from run to run.
_PLACEHOLDER_RE = re.compile(r"\{([^{}]+)\}")


def _fill_placeholders(values: list[Any], parsed: dict[str, Any]) -> list[Any]:
    """*values* with each `{Row Name}` inside a text value replaced (module
    docstring). One pass over the values as sent: text that was filled in is
    never searched again, so rows naming each other cannot loop. When two rows
    share a name, the first one answers."""
    if not any(isinstance(value, str) and "{" in value for value in values):
        return values
    by_name: dict[str, str] = {}
    for slot_key, value in zip(_SLOT_KEYS, values, strict=True):
        entry = parsed.get(slot_key)
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        name = name.strip() if isinstance(name, str) else ""
        shown = "off" if entry.get("enabled") is False else str(value)
        by_name.setdefault((name or slot_key).lower(), shown)
    return [
        _PLACEHOLDER_RE.sub(
            lambda match: by_name.get(match[1].strip().lower(), match[0]), value
        )
        if isinstance(value, str)
        else value
        for value in values
    ]


def _text_from_number(value: float) -> str:
    """A finite float as the text the panel would show for it: `30.0` is `"30"`."""
    if value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    return str(value)


def _coerce_slot(slot_key: str, entry: Any) -> int | float | bool | str:
    """Turn one `values[slot_key]` entry into the Python value its adopted
    `type` calls for -- module docstring's coercion table. Never raises:
    every way an entry can be broken (not an object, a missing/non-numeric/
    NaN/inf/oversized `value`) degrades to `0` (`False` for a BOOLEAN row,
    `""` for a text row) plus a logged WARNING, and nothing here shares state with any other
    slot, so one bad row can never drag a neighbour down with it.
    """
    if not isinstance(entry, dict):
        logger.warning(
            "EPS Value Controller: %s entry is not an object (got %r); reads as 0",
            slot_key,
            type(entry).__name__,
        )
        return 0

    slot_type = entry.get("type")
    # What a broken row reads as. A BOOLEAN row degrades to a real `False`,
    # not `0` (2026-10-25): its socket asked for an on/off value, and `False`
    # is also the safe answer for a toggle -- "off" never switches a feature
    # on because the data was damaged. (`False == 0`, so a consumer that only
    # tests truthiness cannot tell the difference; one that checks `is False`
    # gets what it expects.)
    degraded: int | bool = False if slot_type == "BOOLEAN" else 0

    raw_value = entry.get("value")
    if slot_type == "STRING":
        if isinstance(raw_value, str):
            return raw_value
        if isinstance(raw_value, int) and not isinstance(raw_value, bool):
            return str(raw_value)
        if isinstance(raw_value, float) and math.isfinite(raw_value):
            return _text_from_number(raw_value)
        logger.warning(
            "EPS Value Controller: %s is a text row but its `value` is %r; reads as empty text",
            slot_key,
            raw_value,
        )
        return ""
    if isinstance(raw_value, str):
        if slot_type not in ("INT", "FLOAT", "BOOLEAN"):
            return raw_value  # an untyped row holding text
        parsed = _number_from_text(raw_value)
        if (
            parsed is None
            and slot_type != "BOOLEAN"  # an on/off row takes one value
            and (first := _first_of_number_list(raw_value)) is not None
        ):
            logger.warning(
                "EPS Value Controller: %s holds several values (%r), which only the ComfyUI "
                "page can queue as separate runs; using the first",
                slot_key,
                raw_value,
            )
            parsed = first
        if parsed is None:
            logger.warning(
                "EPS Value Controller: %s feeds a number or on/off input but holds text (%r); reads as %r",
                slot_key,
                raw_value,
                degraded,
            )
            return degraded
        raw_value = parsed
    # `bool` is an `int` subclass in Python -- rejected explicitly so a
    # stray JSON `true`/`false` (never something a user typed into a number
    # box) degrades like any other non-numeric value instead of quietly
    # becoming 1/0.
    if isinstance(raw_value, bool) or not isinstance(raw_value, (int, float)):
        logger.warning(
            "EPS Value Controller: %s `value` is not a number (got %r); reads as %r",
            slot_key,
            raw_value,
            degraded,
        )
        return degraded
    try:
        # `math.isnan`/`math.isinf` convert their argument to `float`
        # internally, which is exactly where a huge JSON integer (arbitrary
        # precision in Python, unlike `float`) raises `OverflowError` --
        # caught below alongside the same failure mode in the coercions
        # further down, since both are "this number is too large to
        # represent as a float", not "this number is not finite".
        if math.isnan(raw_value) or math.isinf(raw_value):
            logger.warning(
                "EPS Value Controller: %s `value` is not finite (%r); reads as %r",
                slot_key,
                raw_value,
                degraded,
            )
            return degraded

        if slot_type == "BOOLEAN":
            # 2026-10-25 (owner ask: wire a row into a true/false input and
            # type 0 or 1). A real `bool`, not 0/1: ComfyUI never type-checks
            # a linked value at run time, but a node that tests `flag is
            # True` (or serialises the flag) needs the actual object. ANY
            # finite non-zero number is True -- `2.5` and `-1` included --
            # which is the same snap the panel displays, so the box and the
            # socket cannot disagree. `!=` on an int/float already yields a
            # `bool`, and -0.0 != 0 is False, so there is nothing to special-
            # case. The NaN/inf screen above has already run, so the garbage
            # reading (False) is decided by the degrade path, not here.
            return raw_value != 0
        if slot_type == "INT":
            # Deliberately NOT `round()`: Python rounds halves to EVEN
            # (2.5 -> 2 but 3.5 -> 4), which reads as a plain bug to anyone
            # who is not a programmer. This path IS reachable in ordinary
            # use -- a row holds whatever was typed while it was still
            # unwired, so typing 2.5 and only then plugging the row into an
            # INT socket like `steps` arrives here with a fraction -- and
            # school arithmetic says 2.5 goes to 3. Halves therefore round
            # AWAY from zero, symmetrically for negatives (-2.5 -> -3).
            # The panel re-snaps the DISPLAYED number on adoption too, so
            # the box never shows 2.5 while the socket quietly sends 3.
            if isinstance(raw_value, int):
                return raw_value
            if raw_value >= 0:
                return math.floor(raw_value + 0.5)
            return math.ceil(raw_value - 0.5)
        if slot_type == "FLOAT":
            return float(raw_value)
        # "*", absent, or any unrecognized tag: not (yet) wired, or a
        # foreign value from a future frontend -- fall back to whichever
        # Python type round-trips exactly, so an untyped 30 stays an int
        # and an untyped 7.5 stays a float.
        as_float = float(raw_value)
        as_int = int(as_float)
        return as_int if as_int == as_float else as_float
    except OverflowError:
        # A JSON number too large for a Python float (e.g. a huge integer
        # literal) -- pathological, but "never raise" means even this
        # degrades rather than crashing the node.
        logger.warning(
            "EPS Value Controller: %s `value` is too large to represent (%r); reads as %r",
            slot_key,
            raw_value,
            degraded,
        )
        return degraded


class EPSNumberController:
    """Any number of named, plain-number rows in one node, each adopting
    INT, FLOAT or BOOLEAN once wired (class docstring's framing; see the
    module docstring for the full rationale behind every choice below).

    RETURN_TYPES/RETURN_NAMES are both built from MAX_OUTPUTS -- never
    hand-typed -- so the two can never drift apart in length.
    `get_numbers` always returns a fixed-length MAX_OUTPUTS-tuple of plain
    Python `int`/`float`/`bool` values, one per slot, unconditionally: there
    is no "off" state and nothing to gate, unlike EPSDistributor's per-slot
    `ExecutionBlocker`.
    """

    CATEGORY = "EPSNodes/Controllers"
    # "*" (matches EPSDistributor's own contract): the socket is
    # type-agnostic server side -- ComfyUI's own `validate_node_input`
    # accepts `*` on either side of a link, so an INT-, FLOAT- or BOOLEAN-
    # typed downstream input all validate cleanly. The FRONTEND is what
    # narrows each wired row's adopted type and feeds it back into `values`;
    # the backend's job is only to coerce the NUMBER, never to police the
    # wire.
    RETURN_TYPES = ("*",) * MAX_OUTPUTS
    # Class-level and therefore generic -- see module docstring's
    # "RETURN_NAMES is class-level" section for why this can never carry
    # the user's own row names: ComfyUI reads RETURN_NAMES off the CLASS
    # once, at registration, with no per-instance hook. The frontend sets
    # the visible socket LABEL per instance instead (litegraph
    # `output.label`, not `.name`), the same mechanism EPSDistributor's
    # renamable outputs use.
    RETURN_NAMES = _SLOT_KEYS
    OUTPUT_TOOLTIPS = (
        "This row's value -- a whole number, a decimal, an on/off value "
        "(1 = true, 0 = false) or text, whichever kind the socket you wire "
        "it into expects.",
    ) * MAX_OUTPUTS
    #: The node's name until 2026-12-08, so the node search still finds it.
    SEARCH_ALIASES: ClassVar[list[str]] = ["EPS Number Controller", "number controller"]
    FUNCTION = "get_numbers"
    DESCRIPTION = (
        "One place to keep every hand-typed value your workflow uses -- "
        "steps, cfg, a filename prefix, a sampler name, anything you'd "
        "otherwise type into a dozen separate nodes. Each row is just a "
        "name and a plain box. Wire a row into a socket and it quietly "
        "becomes the right kind of value for that socket -- a whole number, "
        "a decimal or text -- you never have to choose. To drive an on/off "
        "switch (a true/false input), wire a row into it and type 1 for on "
        "or 0 for off. Wired into a dropdown, type one of its options "
        "exactly. Put several values in a number or dropdown row, separated "
        "by commas (2.0, 4.0), and the workflow is queued once with each; "
        "several such rows run every combination. In a text row, {Row Name} "
        "becomes that row's value, handy for naming files. A new row "
        f"appears as you use the last one, up to {MAX_OUTPUTS}. Because "
        "every value lives on this one node, the EPS Universal State "
        "Controller can save and recall the whole set together, even across "
        "different computers. (Formerly EPS Number Controller.)"
    )

    #: §6.16 state registry: the widget a Universal State Controller may
    #: capture/apply, declared next to the parser that owns its shape.
    EPS_STATE_WIDGETS: ClassVar[dict[str, Any]] = {
        "format": 1,
        "widgets": {
            "values": {"kind": "json_object", "key_pattern": r"^num_\d+$"},
        },
    }

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                # `required`, not `optional` -- module docstring's "Bridge
                # widget" section has the full rationale (mirrors
                # nodes_notebook.py's own required `file`/`entry`: this IS
                # the node's entire state, not an optional override of an
                # otherwise-complete default). `default="{}"` still means
                # the node never fails to run without it -- every row just
                # reads 0.
                #
                # "hidden": True is the VUE-nodes ("New node design") hide
                # flag (2026-07-29, same as every other internal bridge
                # widget in this pack -- see nodes_distributor.py's
                # `toggles` for the full citation): that renderer decides
                # widget visibility from the input spec's options
                # (`options.hidden`, useProcessedWidgets.ts) and IGNORES the
                # litegraph `widget.hidden` the frontend sets -- without
                # this, this internal widget leaks into Vue nodes as a raw
                # editable field. The classic canvas renderer ignores this
                # key right back, so it changes nothing there.
                "values": (
                    "STRING",
                    {
                        "default": DEFAULT_VALUES,
                        "multiline": False,
                        "hidden": True,
                        "tooltip": (
                            "Every row's name, value, and adopted type, "
                            "maintained automatically by the panel -- you "
                            "don't need to edit this directly."
                        ),
                    },
                ),
            },
        }

    def get_numbers(self, values: str = DEFAULT_VALUES) -> tuple[Any, ...]:
        """Return one coerced Python value per `num_N` slot, in order,
        always MAX_OUTPUTS long.

        Every failure mode degrades to `0` (`False` for a BOOLEAN row) for
        just that slot (module docstring's degrade table) -- this never
        raises, and one bad row never affects any other.
        """
        parsed = _parse_values(values)
        results: list[int | float | bool | str] = []
        for slot_key in _SLOT_KEYS:
            entry = parsed.get(slot_key)
            if entry is None:
                # Absent (or explicit JSON `null`) -- the ordinary steady
                # state for every row past however many the user has
                # actually created (module docstring's degrade table: this
                # mirrors EPSDistributor's own "absent key -> silent
                # default" rule instead of warning on every unused slot on
                # every single queue).
                results.append(0)
                continue
            results.append(_coerce_slot(slot_key, entry))
        return tuple(_fill_placeholders(results, parsed))
