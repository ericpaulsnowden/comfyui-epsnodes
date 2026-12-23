"""On-disk buffer for ``EPSImageGrid`` (FORMAT.md §6.6, roadmap-eps-image-
grid.md "Design guardrails").

A per-node, ever-growing sequence of PNG frames under
``<comfy output dir>/eps_image_grid/<grid_uuid>/`` — one ``NNNN.png`` file
per frame plus an ordered ``manifest.json`` sibling, written atomically
(same-directory temp file + ``os.replace``, the exact pattern
``lora_library/context.py``'s ``_atomic_write_text`` already uses in this
pack; duplicated rather than imported because ``eps_image`` is a sibling
FEATURE FAMILY that deliberately doesn't reach into ``lora_library``, see
FORMAT.md's naming note). The cross-run-durable-accumulation *idea* is the
same one already proven in comfyui-photoshop-bridge's ``cpsb/
compose_psd.py``/``cpsb/handoff.py`` (atomic writes, per-node-id state
surviving restarts) — applied here in the opposite direction: accumulating
INPUTS across separate Runs, instead of composing outputs.

**Why the output directory, not a pack-owned dir**: core's own ``/view``
route resolves ``type: "output"`` against
``folder_paths.get_output_directory()`` and happily serves a *nested*
subfolder under it (verified directly against this repo's ComfyUI checkout,
``server.py``'s ``/view`` handler: it joins ``subfolder`` onto the type's
base dir with a ``commonpath`` containment check, then joins the bare
``os.path.basename(filename)`` — a ``eps_image_grid/<uuid>`` subfolder is
always inside that base dir by construction). That's what makes the
thumbnail grid free (``nodes_image_grid.py`` returns exactly these refs as
``ui.images``). Unlike ComfyUI's *temp* dir (what ``PreviewImage`` uses),
``output/`` is never wiped by ``cleanup_temp()`` on start/stop, so the
buffer survives a restart (roadmap-eps-image-grid.md "Persistence: survive
restart, NO cap").

``folder_paths`` (ComfyUI's own module) is imported lazily, only inside
``_base_dir()``/``_resolve_uploaded_path()``, so this module — and its
manifest/path-validation/clear logic — stays importable and unit-testable
without a real ComfyUI install (see ``tests/test_image_grid_store.py``'s
``fake_folder_paths`` fixture, mirroring this pack's established
``sys.modules`` faking convention). ``torch``/``numpy``/``PIL`` are
imported lazily too, only inside the functions that actually touch
tensors/images (``append_batch``, ``read_all_as_tensors``,
``append_uploaded_image``) — for the same reason; every other function
here never needs them at all.

**M2 addition (FORMAT.md §6.6 "Copy/paste (M2)"):** :func:`append_uploaded_image`
is the Ctrl+V/paste-to-add path's backend half — the frontend uploads a
pasted file through core's own ``POST /upload/image`` first (landing under
``folder_paths``'s ``input``/``output``/``temp`` dirs, NOT our buffer),
then calls this to copy that ONE file into the buffer as the next frame.
Copy/paste OUT (OS clipboard + ComfyUI clipspace) needed no backend
change at all — see ``web/eps_image/image_grid.js``'s module docstring
for why those are already free from ComfyUI core.

**2026-07-20 bug-fix addition (two owner reports):** :func:`clone_buffer`
backs the "copy carries the images, independently" fix — the frontend's
dedup calls it right after minting a fresh uuid for an in-graph duplicate,
so the copy starts with the original's images instead of an empty buffer.
:func:`list_refs` (already existed for M1's own free-grid `ui.images`) is
now ALSO the backend half of the "display reflects the buffer on load" fix,
served fresh over the new ``GET /eps_image_grid/list`` route
(``routes_image_grid.py``) so the frontend can populate `node.imgs` on
attach/reload/undo without waiting for a Run.

**2026-08-21 perf round (owner: "big performance issues" on large
buffers):** two additions, both display-only -- the buffer format, every
existing function's contract and the node's ``ui.images`` shape are
untouched. :func:`with_frame_mtimes` decorates refs with each frame
FILE's own mtime so the frontend can key thumbnail URLs per frame instead
of on :func:`buffer_generation` (the MANIFEST mtime, which moved on every
append and so re-downloaded + re-encoded every UNCHANGED frame after
every Collect run). :func:`thumbnail_path` builds and caches a genuinely
DOWNSCALED ``.webp`` per frame under ``<buffer>/.thumbs/`` for the new
``GET /eps_image_grid/frame?preview=`` route -- core's ``/view?preview=``
re-encodes the FULL-resolution frame (``server.py``: ``Image.open`` +
``img.save``, no resize), so a 100-frame grid was 100 full-res images
drawn per repaint. :func:`frame_path` is the shared manifest-listed-only
gate in front of both.

**2026-08-26 while-running round (mid-run responsiveness audit):**
:func:`with_frame_mtimes` itself was the next O(N) cost -- it stat'd EVERY
frame file on EVERY call, and every ref-returning route calls it, which the
panel hits once per FINISHED RUN during a sweep. It now caches its
decorated output per ``grid_uuid``, keyed on :func:`buffer_generation` (the
same manifest-mtime token every other cache-freshness check here already
uses): while the generation is unchanged the stat loop is skipped
entirely, and every write op (:func:`append_batch`,
:func:`append_uploaded_image`, :func:`remove_frame`, :func:`clear`,
:func:`clone_buffer`) drops that uuid's cache entry so a stale decorated
list can never be served. The cache itself stays small on its own -- see
:data:`_MTIME_CACHE_MAX_UUIDS`. Every route that calls it now does so
through ``asyncio.to_thread`` (``routes_image_grid.py``), matching this
round's other filesystem-touching handlers -- see that module's own dated
docstring section for the HTTP-side half of this round, including
``GET /eps_image_grid/frame``'s non-preview branch, which previously ran
:func:`frame_path` synchronously on the loop even though its ``preview``
sibling was already offloaded.
"""

from __future__ import annotations

import contextlib
import errno
import json
import logging
import ntpath
import os
import posixpath
import re
import shutil
import stat
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

logger = logging.getLogger("eps_image")

#: Subfolder name under the output dir (also the `ui.images` `subfolder`
#: prefix) and the `type` every ref uses — matches core `SaveImage`'s own
#: ui.images shape (`nodes.py`: `self.type = "output"`), which is what lets
#: core's `/view` route (and thus the free thumbnail grid) serve these.
DIRNAME = "eps_image_grid"
OUTPUT_TYPE = "output"
MANIFEST_FILENAME = "manifest.json"
CURRENT_FORMAT = 1

#: `crypto.randomUUID()` (the frontend's generator, `image_grid.js`) always
#: produces a canonical 36-char UUID4, but this is deliberately a little
#: looser — hex digits and hyphens only, 8..64 long — so a hand-edited
#: workflow's near-miss value isn't needlessly rejected, while anything
#: that could reach outside the buffer root (`..`, `/`, `\`, empty, or
#: anything else not in this charset) is refused before ANY filesystem path
#: is built from it (FORMAT.md §6.6 "Regex-validate the uuid before any fs
#: path use").
_GRID_UUID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")


def is_valid_grid_uuid(value: Any) -> bool:
    """Whether *value* is safe to use as a single path segment."""
    return isinstance(value, str) and bool(_GRID_UUID_RE.match(value))


# ------------------------------------------------------------- atomic writes


class AtomicSaveError(OSError):
    """A save failed leaving a complete copy of the data under a name other
    than the target; the message names it and it is NOT cleaned up."""


def _replace_over_existing(tmp_name: str, path: Path, data: bytes) -> None:
    """Twin of ``lora_library.context._replace_over_existing`` (see there for
    the gvfs/FUSE rationale): move the original aside by plain rename, put
    the temp in place, restore the original if that fails -- at least one
    complete version always exists on disk."""
    backup = f"{path}.{os.urandom(4).hex()}.bak"
    try:
        os.rename(path, backup)
    except FileNotFoundError:
        backup = ""
    try:
        try:
            os.replace(tmp_name, path)
        except OSError:
            # A mount where even a rename to a free name fails: the last
            # resort is a direct write into the now-free target. The
            # original is safe in the backup meanwhile.
            mode = stat.S_IMODE(os.stat(tmp_name).st_mode)
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT, mode))
            Path(path).write_bytes(data)
            with contextlib.suppress(OSError):
                os.unlink(tmp_name)
    except OSError as exc:
        with contextlib.suppress(OSError):
            os.unlink(path)  # a partial direct write, if any
        if not backup:
            # No original to fall back on: the temp is the only complete copy.
            raise AtomicSaveError(
                f"could not save {path}: {exc}; the new version is complete at {tmp_name}"
            ) from exc
        try:
            os.rename(backup, path)
        except OSError as restore_exc:
            raise AtomicSaveError(
                f"could not save {path}: {exc}; the previous version is at "
                f"{backup} and the new one at {tmp_name} (restore failed: "
                f"{restore_exc})"
            ) from exc
        raise
    if backup:
        with contextlib.suppress(OSError):
            os.unlink(backup)


def _open_temp_beside(path: Path) -> tuple[int, str]:
    """Twin of ``lora_library.context._open_temp_beside`` (see there): keeps
    the target's permissions and refuses a target marked read-only."""
    try:
        mode = stat.S_IMODE(os.stat(path).st_mode)
    except FileNotFoundError:
        mode = None
    if mode is not None and not mode & 0o222:
        raise PermissionError(errno.EACCES, "the file is read-only", str(path))
    tmp_name = f"{path}.{os.urandom(4).hex()}.tmp"
    # Created WITH the target's mode, so it is never more open than the target
    # even where the chmod (which puts back bits the umask took) is refused.
    fd = os.open(
        tmp_name,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0),
        0o666 if mode is None else mode,
    )
    if mode is not None:
        with contextlib.suppress(OSError):  # a mount without permissions
            os.chmod(tmp_name, mode)
    return fd, tmp_name


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    """*data* to *path* via a same-directory temp file + ``os.replace``.

    The binary twin of ``lora_library/context.py``'s ``_atomic_write_text``
    (same-directory matters: ``os.replace`` is only atomic within one
    filesystem). Duplicated here rather than imported — see module
    docstring's family-separation note.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = _open_temp_beside(path)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        try:
            os.replace(tmp_name, path)
        except FileExistsError:
            _replace_over_existing(tmp_name, path, data)
    except AtomicSaveError:
        raise
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise


def _atomic_write_text(path: Path, text: str) -> None:
    _atomic_write_bytes(path, text.encode("utf-8"))


# ------------------------------------------------------------------- paths


def _base_dir() -> Path:
    """``<comfy output dir>/eps_image_grid/``, created."""
    import folder_paths  # ComfyUI's own module; only importable inside ComfyUI

    base = Path(folder_paths.get_output_directory()) / DIRNAME
    base.mkdir(parents=True, exist_ok=True)
    return base


def buffer_dir(grid_uuid: str) -> Path | None:
    """``<output>/eps_image_grid/<grid_uuid>/``, or ``None`` for an invalid uuid.

    Every function below funnels through this, so a malformed/empty/hostile
    ``grid_uuid`` (a hand-edited workflow, a stale or not-yet-generated
    widget value) can never reach the filesystem at all — let alone escape
    the buffer root.
    """
    if not is_valid_grid_uuid(grid_uuid):
        return None
    return _base_dir() / grid_uuid


def _manifest_path(directory: Path) -> Path:
    return directory / MANIFEST_FILENAME


# --------------------------------------------------------------- locking
# (2026-09-13 data-loss fix, RELEASE-REVIEW-2026-09-13.md finding #2.)

#: A per-grid ``threading.RLock``, keyed on that grid's buffer directory
#: (:func:`_lock_key`), guarding the WHOLE read-manifest -> allocate-name ->
#: write-image(s) -> commit-manifest sequence in every mutator below
#: (:func:`append_batch`, :func:`append_uploaded_image`, :func:`remove_frame`,
#: :func:`clear`, :func:`clone_buffer`). Fixes a real data-loss bug
#: (reproduced by widening the window right after each thread's manifest
#: read, see the test file's concurrency section): two concurrent mutators
#: of the SAME grid both read the same manifest, both compute the same
#: "next" frame name, and the second writer's PNG + manifest entry silently
#: clobbers the first's -- one image vanishes (from disk, or just from the
#: manifest) while BOTH callers report success.
#:
#: Deliberately NOT locked: every reader (:func:`list_refs`,
#: :func:`frame_path`, :func:`read_all_as_tensors`,
#: :func:`read_frame_as_tensor`, :func:`buffer_generation`,
#: :func:`buffer_token`) -- each manifest swap is one atomic ``os.replace``,
#: so a reader always sees a whole manifest -- and :func:`thumbnail_path`'s
#: ``.thumbs/`` write, a derived cache file that is only ever served for a
#: frame the manifest still lists (a thumb landing in a just-cleared or
#: just-removed slot is unreachable, and its ``mtime_ns`` stamp makes a
#: later frame reusing that name rebuild it).
#:
#: **Why a plain OS thread lock, not asyncio.Lock:** :func:`append_batch`
#: runs synchronously on ComfyUI's prompt-executor thread
#: (``nodes_image_grid.py``'s ``run()``) -- not on the asyncio event loop at
#: all -- while ``routes_image_grid.py``'s handlers reach the other four
#: mutators via ``asyncio.to_thread``, i.e. also off the loop, on a
#: threadpool worker. Neither caller is a coroutine scheduled on the loop,
#: so an ``asyncio.Lock`` (which only coordinates coroutines on ONE loop,
#: and is documented as not thread-safe to touch from any other thread)
#: cannot serialize them against each other at all -- only a real
#: ``threading`` lock, which blocks whatever OS thread calls it regardless
#: of what that thread is running, actually closes this race.
#:
#: **Why RLock, not a plain Lock:** :func:`clone_buffer` locks BOTH its
#: source and destination grids for the whole copy (below); when the two
#: uuids happen to be equal that resolves to the SAME lock, and a plain
#: ``Lock`` would deadlock a thread trying to acquire what it already
#: holds. (:func:`_locked` also de-duplicates identical keys down to a
#: single ``acquire()`` call, so this exact spot never actually re-enters
#: today -- but the registry hands out RLocks unconditionally rather than
#: depend on that de-dup staying the only path in here: no OTHER mutator
#: below ever calls another locked mutator, or re-acquires its own lock, so
#: RLock costs those call sites nothing extra.)
#:
#: **Why keyed on the resolved directory, not the raw ``grid_uuid`` string:**
#: the uuid IS the buffer dir's one path segment (:func:`buffer_dir`), so
#: the string alone would already be a fine key in practice -- normalising
#: through :func:`_lock_key` (``os.path.realpath`` + ``os.path.normcase``)
#: is defensive belt-and-suspenders so a symlinked output dir or a
#: case-insensitive filesystem can never let two different-LOOKING paths to
#: the SAME on-disk grid end up guarded by two independent locks, which
#: would silently defeat this whole fix.
#:
#: Never evicted (unlike :data:`_mtime_cache`, which is deliberately
#: bounded): a bare ``RLock`` is a handful of bytes, one per DISTINCT grid
#: this process has ever mutated -- cheap enough for a process lifetime
#: that eviction would only add complexity for no real memory win.
_grid_locks: dict[str, threading.RLock] = {}
#: Guards *creation* of a new entry in :data:`_grid_locks` -- the only
#: mutation that dict ever sees. Without this, two threads racing to mint
#: the FIRST lock for the same never-yet-seen grid could each build their
#: own ``RLock`` and each proceed believing it holds "the" lock -- exactly
#: the check-then-act race this whole module exists to close, just one
#: level up.
_grid_locks_guard = threading.Lock()


def _lock_key(directory: Path) -> str:
    """*directory*'s canonical on-disk identity for :data:`_grid_locks` --
    ``os.path.realpath`` resolves symlinks, ``os.path.normcase`` folds case
    on a case-insensitive filesystem -- so two different-looking paths to
    the SAME grid always share one lock (see :data:`_grid_locks`'s
    docstring)."""
    return os.path.normcase(os.path.realpath(str(directory)))


def _grid_lock(directory: Path) -> threading.RLock:
    """The single :class:`threading.RLock` guarding *directory* -- minted
    on first use, reused forever after (see :data:`_grid_locks`)."""
    key = _lock_key(directory)
    with _grid_locks_guard:
        lock = _grid_locks.get(key)
        if lock is None:
            lock = threading.RLock()
            _grid_locks[key] = lock
        return lock


@contextlib.contextmanager
def _locked(*directories: Path):
    """Hold the lock(s) for *directories* for the ``with`` block's duration
    -- the one choke point every mutator below funnels its whole
    read -> allocate -> write -> commit sequence through.

    Locks are acquired in a FIXED order -- sorted by :func:`_lock_key`, not
    argument order -- so two threads locking the same PAIR of grids in
    opposite directions (e.g. two concurrent clones, A->B and B->A racing
    each other) can never each hold one lock while blocked waiting on the
    other. Passing the same directory more than once (:func:`clone_buffer`
    with ``src_uuid == dst_uuid``) de-duplicates to a single acquire, so
    that case can't self-deadlock either.

    Holding a grid's lock while its PNGs are written (tens to hundreds of
    milliseconds for a large batch) only serializes mutators of THIS ONE
    grid against each other -- a different ``grid_uuid`` has its own lock
    and proceeds fully in parallel.
    """
    unique: dict[str, threading.RLock] = {}
    for directory in directories:
        unique[_lock_key(directory)] = _grid_lock(directory)
    ordered = [unique[key] for key in sorted(unique)]
    for lock in ordered:
        lock.acquire()
    try:
        yield
    finally:
        for lock in reversed(ordered):
            lock.release()


# ---------------------------------------------------------------- manifest


def _empty_manifest() -> dict:
    return {"format": CURRENT_FORMAT, "frames": []}


def _load_manifest(directory: Path) -> dict:
    """The ordered ``{"format", "frames": [filenames, ...]}`` at *directory*.

    Missing, unreadable, or malformed → an empty manifest rather than an
    exception (FORMAT.md §6.6 "Never crash on a missing/malformed dir") —
    logged only when it's genuinely unexpected (a corrupt/foreign file);
    silent when the buffer simply hasn't been written to yet.
    """
    path = _manifest_path(directory)
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return _empty_manifest()
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning(
            "eps_image_grid: unreadable manifest %s (%s); treating as empty", path, exc
        )
        return _empty_manifest()
    if not isinstance(data, dict) or not isinstance(data.get("frames"), list):
        logger.warning("eps_image_grid: malformed manifest %s; treating as empty", path)
        return _empty_manifest()
    frames = [name for name in data["frames"] if isinstance(name, str)]
    return {"format": CURRENT_FORMAT, "frames": frames}


def _save_manifest(directory: Path, manifest: dict) -> None:
    _atomic_write_text(_manifest_path(directory), json.dumps(manifest, indent=2) + "\n")


def _next_frame_filename(frames: list[str]) -> str:
    """``NNNN.png``, one past the highest existing index.

    Never reuses a name, even across a future per-image delete (M3) — a
    stale on-disk file from an earlier state of the buffer can then never
    collide with a freshly appended one.
    """
    highest = 0
    for name in frames:
        stem = Path(name).stem
        if stem.isdigit():
            highest = max(highest, int(stem))
    return f"{highest + 1:04d}.png"


def _refs_for(grid_uuid: str, frames: list[str]) -> list[dict]:
    """The core ``SaveImage``/``PreviewImage`` ``ui.images`` ref shape
    (roadmap-eps-image-grid.md "Grid display is FREE") — ``subfolder`` is
    relative to the output dir, exactly what core's ``/view`` route expects.
    """
    subfolder = f"{DIRNAME}/{grid_uuid}"
    return [{"filename": name, "subfolder": subfolder, "type": OUTPUT_TYPE} for name in frames]


# ------------------------------------------------------------------ append


def append_batch(grid_uuid: str, image_batch: Any) -> list[dict]:
    """Append every frame of a ``[B,H,W,C]`` tensor batch as its own PNG.

    Returns the refs for the WHOLE buffer after appending, in append order
    (FORMAT.md §6.6 "ALWAYS read the whole buffer" — callers never need a
    separate :func:`list_refs` call right after this one). A no-op that
    returns ``[]`` for an invalid *grid_uuid* — never raises: a malformed or
    not-yet-generated uuid must not crash a Run just because Collect mode
    happened to have an image wired.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        logger.warning("eps_image_grid: refusing to append -- invalid grid_uuid %r", grid_uuid)
        return []

    import numpy as np

    # 2026-09-13 data-loss fix: the WHOLE read-manifest -> allocate-name ->
    # write-PNG(s) -> commit-manifest sequence must be atomic w.r.t. every
    # OTHER mutator of this same grid_uuid (a concurrent /add, /remove,
    # /clear or /clone from routes_image_grid.py, or another Run of this
    # same node) -- see _grid_locks's docstring for why this specific race
    # (two threads reading the same manifest and allocating the same "next"
    # frame name) was silently losing images.
    with _locked(directory):
        manifest = _load_manifest(directory)
        frames = manifest["frames"]

        batch_len = int(image_batch.shape[0])
        for i in range(batch_len):
            # Mirrors core `SaveImage.save_images`'s own tensor->PNG
            # conversion exactly (ComfyUI `nodes.py`): scale 0..1 floats to
            # 0..255 bytes, clip defensively against a slightly-out-of-range
            # upstream tensor.
            frame = image_batch[i]
            array = (255.0 * frame.detach().cpu().numpy()).clip(0, 255).astype(np.uint8)
            name = _next_frame_filename(frames)
            _atomic_write_bytes(directory / name, _encode_png(array))
            frames.append(name)

        _save_manifest(directory, manifest)
        _mtime_cache_invalidate(grid_uuid)  # a write must drop any cached decoration
    # `frames` is this call's OWN local list (from `_load_manifest`, never
    # shared with another call) -- safe to read after releasing the lock.
    return _refs_for(grid_uuid, frames)


def _encode_png(array: Any) -> bytes:
    """A ``[H,W,C]`` ``uint8`` numpy array -> PNG bytes."""
    from PIL import Image

    return _encode_png_image(Image.fromarray(array))


def _encode_png_image(pil_image: Any) -> bytes:
    """A PIL ``Image`` -> PNG bytes. Shared tail of :func:`_encode_png`
    (M1, tensor batches) and :func:`append_uploaded_image` (M2, an
    already-on-disk file opened directly) — both funnel through this so
    the buffer's on-disk shape is identical either way."""
    import io

    buffer = io.BytesIO()
    pil_image.save(buffer, format="PNG")
    return buffer.getvalue()


# --------------------------------------------------------- append (M2: add)


def _resolve_uploaded_path(filename: str, subfolder: str, source_type: str) -> Path | None:
    """``<folder_paths dir for source_type>/<subfolder>/<filename>``,
    contained -- mirrors core's own ``/upload/image``+``/view`` resolution
    (``server.py``) exactly, INCLUDING its containment check, so a hostile
    filename/subfolder can never escape *source_type*'s base directory.
    ``None`` for an unresolvable type or a path that would resolve outside
    it -- callers treat that exactly like "file not found".
    """
    if not isinstance(filename, str) or not _is_plain_filename(filename):
        return None
    if not isinstance(subfolder, str) or not _is_plain_subfolder(subfolder):
        return None

    import folder_paths  # ComfyUI's own module; only importable inside ComfyUI

    base = folder_paths.get_directory_by_type(source_type)
    if base is None:
        return None

    # Containment is checked on the FULL path, filename included, never on
    # the directory alone: on Windows ``Path(dir) / "C:\\x.png"`` replaces
    # the directory with the drive-qualified name, so a check that stopped
    # at the directory let a LAN caller copy any image on the host into a
    # readable grid buffer (audit 2026-11-13). `_is_plain_filename` already
    # refuses such names; this is the second, independent fence.
    # realpath, not abspath: a symlink (or Windows junction) INSIDE the
    # allowed folder pointing outside it would pass a syntactic check with an
    # ordinary-looking name (review 2026-11-13); both sides are canonicalized
    # so a base that is itself a link (an input folder on a NAS) still works.
    base_real = os.path.realpath(base)
    full_real = os.path.realpath(os.path.join(base_real, subfolder, filename))
    try:
        common = os.path.commonpath((full_real, base_real))
    except ValueError:  # different drives on Windows: nothing in common
        return None
    if os.path.normcase(common) != os.path.normcase(base_real):
        return None
    return Path(full_real)


def _is_plain_subfolder(subfolder: str) -> bool:
    """``True`` for ``""`` or a RELATIVE folder path under both flavours: no
    leading separator, no drive or UNC prefix, no ``..`` anywhere, no NUL --
    the shape core's own ``/upload/image`` hands back. Judged with ``ntpath``
    on every OS for the same reason as :func:`_is_plain_filename`."""
    if subfolder == "":
        return True
    if "\x00" in subfolder or ".." in subfolder or subfolder[0] in ("/", "\\"):
        return False
    return not ntpath.splitdrive(subfolder)[0]


def _is_plain_filename(name: str) -> bool:
    """``True`` for exactly one path component under BOTH path flavours: no
    separator, no drive (``C:x.png``, ``\\\\host\\share\\x.png``), not ``.``
    or ``..``, no NUL. Judged with ``ntpath`` AND ``posixpath`` on every OS,
    so an upload name is accepted or refused the same way on the owner's
    Windows PC and the Linux box -- a backslash or a drive letter has no
    legitimate meaning in a file the frontend just uploaded."""
    if not name or "\x00" in name or name in (".", ".."):
        return False
    for flavour in (ntpath, posixpath):
        drive, _tail = flavour.splitdrive(name)
        if drive or flavour.dirname(name) or flavour.basename(name) != name:
            return False
    return True


def append_uploaded_image(
    grid_uuid: str, filename: str, subfolder: str = "", source_type: str = "input"
) -> list[dict]:
    """Append ONE already-uploaded image to the buffer as the next frame --
    the M2 Ctrl+V/paste-to-add path (FORMAT.md §6.6 "Copy/paste (M2)"): the
    frontend POSTs ``/upload/image`` first (core's own route), then this
    with that response's ``{name, subfolder, type}`` (as ``filename``,
    ``subfolder``, ``source_type``) plus our own *grid_uuid*.

    Re-encodes through PIL (open -> convert RGB -> PNG via
    :func:`_encode_png_image`, the exact tail :func:`append_batch` (M1)
    also uses) so whatever format was actually uploaded (PNG/JPEG/WEBP --
    browsers vary on what a copied image becomes) lands in the buffer as
    the same canonical PNG-on-disk shape, and reuses the exact same
    manifest/atomic-write machinery. Returns the whole buffer's refs, same
    contract as :func:`append_batch`.

    Never raises: an invalid *grid_uuid*, an unresolvable source (bad
    type/traversal attempt), or an unreadable/missing source file are all
    a no-op that returns the CURRENT buffer unchanged (or ``[]`` for an
    invalid uuid) -- a bad paste must not crash the node's next Run.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        logger.warning("eps_image_grid: refusing to add -- invalid grid_uuid %r", grid_uuid)
        return []

    source_path = _resolve_uploaded_path(filename, subfolder, source_type)
    if source_path is None:
        logger.warning(
            "eps_image_grid: refusing to add -- unresolvable source "
            "(filename=%r subfolder=%r type=%r)",
            filename,
            subfolder,
            source_type,
        )
        return list_refs(grid_uuid)

    from PIL import Image

    try:
        with Image.open(source_path) as raw:
            png_bytes = _encode_png_image(raw.convert("RGB"))
    except (OSError, ValueError, SyntaxError) as exc:
        # SyntaxError included deliberately (2026-07-29, found live during
        # the per-tile-delete round): PIL's PngImagePlugin raises a PLAIN
        # SyntaxError -- not an OSError/ValueError subclass -- on a
        # truncated/corrupt PNG, which made a corrupt upload 500 instead of
        # honoring this function's own "never raises" contract.
        logger.warning("eps_image_grid: could not read %s to add (%s)", source_path, exc)
        return list_refs(grid_uuid)

    # 2026-09-13 data-loss fix: the decode above reads from a DIFFERENT
    # directory (input/output/temp, not this grid's buffer dir) and doesn't
    # depend on this grid's state at all, so it deliberately runs BEFORE the
    # lock is taken -- only the read-manifest -> allocate-name -> write ->
    # commit-manifest sequence below needs to be atomic against this grid's
    # other mutators (see _grid_locks's docstring).
    with _locked(directory):
        manifest = _load_manifest(directory)
        frames = manifest["frames"]
        name = _next_frame_filename(frames)
        _atomic_write_bytes(directory / name, png_bytes)
        frames.append(name)
        _save_manifest(directory, manifest)
        _mtime_cache_invalidate(grid_uuid)  # a write must drop any cached decoration
    # `frames` is this call's OWN local list -- safe to read post-unlock.
    return _refs_for(grid_uuid, frames)


# -------------------------------------------------------------- list / read


def list_refs(grid_uuid: str) -> list[dict]:
    """The whole buffer's ``ui.images`` refs, in append order.

    ``[]`` for an invalid uuid or an empty/nonexistent buffer — never
    raises.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return []
    manifest = _load_manifest(directory)
    return _refs_for(grid_uuid, manifest["frames"])


def remove_frame(grid_uuid: str, filename: str) -> list[dict]:
    """Remove ONE frame from the buffer by its own frame filename
    (``NNNN.png``) -- the owner's un-brick-my-grid ask (2026-07-29: "you
    get a duplicate image and then the grid is useless and you have to
    start fresh"). Returns the whole remaining buffer's refs, same
    contract as :func:`append_uploaded_image`.

    Soft-fail like every sibling: invalid uuid -> ``[]``; a filename not in
    the manifest -> the current buffer unchanged. The frame FILE is deleted
    best-effort (a locked/vanished file still gets its manifest entry
    removed -- the manifest is the truth the node reads; an orphaned file
    on disk is harmless and unreachable). Deleting a frame never touches
    the user's original upload: frames are this store's OWN re-encoded
    PNGs under the buffer dir (:func:`_encode_png_image` writes them), not
    references to ``input/``.

    Frame numbering stays collision-safe afterwards:
    :func:`_next_frame_filename` is one-past-the-highest-EXISTING frame,
    written for exactly this future. The manifest rewrite also advances
    :func:`buffer_generation`, so frontend display URLs refresh on their
    own.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return []
    # 2026-09-13 data-loss fix: the whole read-manifest -> rewrite ->
    # commit-manifest sequence (plus the best-effort unlinks that follow --
    # kept inside the same locked section so no concurrent mutator can ever
    # observe this grid mid-removal) must be atomic against this grid's
    # other mutators. See _grid_locks's docstring.
    with _locked(directory):
        manifest = _load_manifest(directory)
        frames = manifest.get("frames", [])
        if filename not in frames:
            return _refs_for(grid_uuid, frames)
        manifest["frames"] = [name for name in frames if name != filename]
        _save_manifest(directory, manifest)
        _mtime_cache_invalidate(grid_uuid)  # a write must drop any cached decoration
        try:
            (directory / filename).unlink()
        except OSError:
            logger.warning(
                "eps_image_grid: frame file %s could not be deleted (manifest entry removed)",
                filename,
            )
        # Its cached thumbnail goes too (2026-08-21) -- best-effort, same as
        # the frame: a stale thumb is unreachable anyway (`thumbnail_path`
        # refuses anything the manifest no longer lists) and `clear` rmtrees
        # the lot.
        with contextlib.suppress(OSError):
            _thumb_path_for(directory / filename).unlink()
        return _refs_for(grid_uuid, manifest["frames"])


def buffer_generation(grid_uuid: str) -> int:
    """A monotonic-enough cache token for the buffer's CONTENTS: the
    manifest's mtime in integer milliseconds, ``0`` for an invalid uuid or
    a buffer with no manifest yet. Never raises.

    Why this exists (2026-07-29, the bulk-add work): frame files are
    append-only while a buffer lives, but :func:`clear` is an ``rmtree``
    and :func:`_next_frame_filename` restarts from the highest EXISTING
    frame — so after Clear, ``0001.png`` is reused with different pixels at
    the same path. Frontend thumbnails therefore can't use fully stable
    URLs (a cached stale frame would show) nor per-render ``rand=``
    cache-busting (100 buffered images become 100 uncached full fetches per
    refresh). This value changes exactly when the buffer's contents change
    — every append and every clone rewrite the manifest, and after a Clear
    the next append creates a fresh one — so the frontend appends it as a
    ``v=`` param: stable within a generation (cacheable), new after
    anything that could have reused a name.

    mtime, not a stored counter, deliberately: it needs no manifest schema
    change, and a Clear (which deletes the counter's would-be home) can't
    reset it backwards in any way that matters — the next manifest's mtime
    is later than the old one's by wall clock. (A clock jumping backwards
    across a Clear+re-add could in principle repeat a value; accepting that
    beats a schema migration for what is only a cache token.)
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return 0
    try:
        return int(_manifest_path(directory).stat().st_mtime * 1000)
    except OSError:
        return 0


def buffer_token(grid_uuid: str) -> str:
    """The buffer's cache-identity for ``EPSImageGrid.IS_CHANGED``'s
    Emit-mode branch (v0.80.0 sweep-performance round): the manifest's
    ``(mtime_ns, size)``. Every append/clone/delete rewrites the manifest
    and a Clear removes it, so this changes exactly when a re-Emit would
    produce different frames -- and an UNCHANGED buffer lets core's
    prompt-to-prompt cache skip the whole decode (previously ~16 ms/frame,
    every queue, forever). ns resolution rather than
    :func:`buffer_generation`'s ms: this one gates EXECUTION, not just a
    thumbnail URL. Invalid uuid / missing manifest return coarse tokens
    that still change when that situation changes."""
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return f"no-buffer:{grid_uuid!r}"
    try:
        stat = _manifest_path(directory).stat()
    except OSError:
        return f"no-manifest:{directory}"
    return f"{stat.st_mtime_ns}:{stat.st_size}"


# ------------------------------------------- frame files + thumbnails
# (2026-08-21 perf round -- see the module docstring's dated section and
# ``routes_image_grid.py``'s ``GET /eps_image_grid/frame``.)

#: Where a buffer keeps its downscaled display copies: ``<buffer>/.thumbs/
#: <frame filename>.webp``. Dot-prefixed so it can never collide with a
#: frame name (:func:`_next_frame_filename` only ever mints ``NNNN.png``),
#: and invisible to everything else here by construction -- ``list_refs``,
#: ``clone_buffer``, ``read_all_as_tensors`` and ``_next_frame_filename``
#: all walk the MANIFEST, never the directory; ``clear`` is an ``rmtree``
#: (thumbs go with the frames); ``clone_buffer`` copies manifest frames
#: only (a clone regenerates its own thumbs lazily, on first view).
THUMBS_DIRNAME = ".thumbs"
#: Long-edge bound of a thumbnail, in pixels. The on-node grid draws every
#: buffered frame into a cell a few dozen to a couple of hundred px wide
#: (core's ``renderPreview``, ``useImagePreviewWidget.ts``), so 256 keeps a
#: 100-frame grid at ~100 x 65k px of draw work per repaint instead of
#: ~100 x 1-4M. Core's SINGLE-image view never scales UP (``Math.min(scaleX,
#: scaleY, 1)`` there), which is why the frontend swaps the full frame back
#: in for a focused tile rather than this being larger.
THUMB_MAX_EDGE = 256
THUMB_QUALITY = 80


def _is_bare_frame_name(filename: Any) -> bool:
    """Whether *filename* is a plain single path segment -- the only shape a
    manifest frame name ever has (``NNNN.png``). Anything with a separator,
    a ``.``/``..`` segment, a NUL, or a leading dot (``.thumbs`` itself, a
    temp file) is refused before any path is built from it."""
    if not isinstance(filename, str) or not filename:
        return False
    if "/" in filename or "\\" in filename or "\x00" in filename:
        return False
    return filename not in (".", "..") and not filename.startswith(".")


def frame_path(grid_uuid: str, filename: str) -> Path | None:
    """The on-disk path of ONE manifest-listed frame, or ``None``.

    The single gate in front of every route that serves a frame's bytes
    (``GET /eps_image_grid/frame``, ``routes_image_grid.py``): the uuid
    must pass :func:`is_valid_grid_uuid` (via :func:`buffer_dir`), the name
    must be a bare single segment (:func:`_is_bare_frame_name`) AND be
    listed in the manifest -- the same "manifest-listed names only" rule
    :func:`remove_frame` applies -- and the file must exist. So a hostile or
    merely stale ``filename`` can never name anything outside the buffer
    dir, nor anything inside it the manifest doesn't own. Never raises.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None or not _is_bare_frame_name(filename):
        return None
    if filename not in _load_manifest(directory)["frames"]:
        return None
    path = directory / filename
    try:
        if not path.is_file():
            return None
    except OSError:
        return None
    return path


def _frame_mtime_ms(path: Path) -> int:
    try:
        return path.stat().st_mtime_ns // 1_000_000
    except OSError:
        return 0


# ------------------------------------------- with_frame_mtimes cache (2026-08-26)
# (mid-run responsiveness audit -- see the module docstring's dated section.)

#: How many distinct grid_uuids' decorated-ref lists to keep at once. Small
#: on purpose: one entry is one buffer's worth of refs (a handful of dicts,
#: not the frames themselves), and a session rarely has more than a few
#: EPSImageGrid nodes open across however many workflows were touched --
#: this just stops an unbounded server session from accumulating one entry
#: per grid_uuid ever seen forever. Eviction is plain LRU (:class:`OrderedDict`,
#: oldest-untouched-first) via :func:`_mtime_cache_put`.
_MTIME_CACHE_MAX_UUIDS = 64

#: grid_uuid -> (generation, [filename, ...], decorated refs). The filename
#: list is a cheap (no filesystem) sanity check that the cached decoration
#: was built from the SAME frame sequence a same-generation caller is now
#: asking about, on top of the generation match itself.
_mtime_cache: OrderedDict[str, tuple[int, list[Any], list[dict]]] = OrderedDict()
#: The cache is read lock-free by /list and node runs while writes on OTHER
#: threads invalidate it, and a get-then-move_to_end is not atomic: an
#: invalidate landing between the two raised KeyError (2026-09-13 review).
_mtime_cache_lock = threading.Lock()


def _mtime_cache_get(grid_uuid: str, generation: int, names: list[Any]) -> list[dict] | None:
    with _mtime_cache_lock:
        entry = _mtime_cache.get(grid_uuid)
        if entry is None or entry[0] != generation or entry[1] != names:
            return None
        _mtime_cache.move_to_end(grid_uuid)
        return entry[2]


def _mtime_cache_put(
    grid_uuid: str, generation: int, names: list[Any], decorated: list[dict]
) -> None:
    with _mtime_cache_lock:
        _mtime_cache[grid_uuid] = (generation, names, decorated)
        _mtime_cache.move_to_end(grid_uuid)
        while len(_mtime_cache) > _MTIME_CACHE_MAX_UUIDS:
            _mtime_cache.popitem(last=False)  # evict the least-recently-used uuid


def _mtime_cache_invalidate(grid_uuid: str) -> None:
    """Drop *grid_uuid*'s cached decoration, if any -- called from every
    write op (append/remove/clear/clone) so a stale entry can never survive
    past the write that made it stale. Belt-and-suspenders on top of the
    generation-keying above (a write always advances the manifest mtime
    too, so a lookup after one would miss on its own) -- explicit here so
    the "write ops invalidate" contract doesn't depend on wall-clock
    resolution at all, matching :func:`buffer_generation`'s own documented
    ms-collision caveat rather than trusting it never bites this cache too.
    """
    with _mtime_cache_lock:
        _mtime_cache.pop(grid_uuid, None)


def _mtime_cache_clear() -> None:
    """Test-only: drop every cached decoration for every uuid.

    Production code never calls this -- individual write ops invalidate
    just their own uuid (:func:`_mtime_cache_invalidate`). This exists
    purely for test isolation: the cache is process-lifetime by design, and
    different tests reusing the same ``grid_uuid`` string (this pack's own
    ``VALID_UUID``/``OTHER_VALID_UUID`` fixtures) against DIFFERENT
    throwaway buffers could otherwise share a stale entry if two fast tests
    land on the same millisecond-resolution generation.
    """
    with _mtime_cache_lock:
        _mtime_cache.clear()


def with_frame_mtimes(grid_uuid: str, refs: list[dict]) -> list[dict]:
    """*refs* (the ``ui.images`` triples :func:`_refs_for` builds) with a
    per-frame ``"mtime"`` added -- that frame FILE's mtime in integer
    milliseconds (``0`` when it can't be stat'ed), the same unit
    :func:`buffer_generation` uses. New dicts; *refs* is never mutated.

    Why (2026-08-21 perf round): the frontend keyed every thumbnail URL on
    :func:`buffer_generation` -- the MANIFEST mtime, which moves on every
    append/remove/clone -- so after each Collect run all N UNCHANGED frames
    got a brand-new URL: N re-downloads + N full-resolution re-encodes
    (core's ``/view?preview=`` does not resize) per run, scaling with
    buffer size. A frame file's own mtime changes only when THAT file is
    (re)written -- a fresh append, or a post-Clear re-add that reuses its
    name (the very case the generation token existed for) -- so keying on
    it keeps unchanged frames' URLs stable across appends and the browser
    cache serves them. Rides every route that returns refs (``/list``,
    ``/add``, ``/remove``, ``/clone``); NOT the node's ``ui.images`` (core's
    shape, untouched) -- the frontend adopts the key from the next
    ``/list`` without a reload.

    **2026-08-26 while-running round:** this was itself an O(N) filesystem
    pass -- one ``stat()`` per frame, on EVERY call, and every ref-returning
    route calls it, which the panel hits once per FINISHED RUN during a
    sweep. Now cached per *grid_uuid*, keyed on :func:`buffer_generation`
    (plus a cheap filename-list check, see :func:`_mtime_cache_get`): while
    the buffer's generation hasn't moved, the cached decorated list from the
    previous call is returned outright and the stat loop never runs. Every
    write op invalidates its own uuid's entry (:func:`_mtime_cache_invalidate`),
    so a stale decoration can never be served. Callers on the event loop
    should still run this through ``asyncio.to_thread`` on a miss (the
    cache lookup itself is cheap, but the miss path is the same stat loop
    as before) -- see ``routes_image_grid.py``.
    """
    generation = buffer_generation(grid_uuid)
    names = [ref.get("filename") if isinstance(ref, dict) else None for ref in refs]
    cached = _mtime_cache_get(grid_uuid, generation, names)
    if cached is not None:
        return cached

    directory = buffer_dir(grid_uuid)
    decorated: list[dict] = []
    for ref, name in zip(refs, names, strict=True):
        mtime = 0
        if directory is not None and _is_bare_frame_name(name):
            mtime = _frame_mtime_ms(directory / name)
        decorated.append({**ref, "mtime": mtime})

    _mtime_cache_put(grid_uuid, generation, names, decorated)
    return decorated


def _thumb_path_for(frame: Path) -> Path:
    return frame.parent / THUMBS_DIRNAME / f"{frame.name}.webp"


def thumbnail_path(
    grid_uuid: str, filename: str, *, max_edge: int = THUMB_MAX_EDGE
) -> Path | None:
    """The cached DOWNSCALED copy of one manifest-listed frame --
    ``<buffer>/.thumbs/<frame>.webp``, long edge at most *max_edge* px
    (aspect kept), webp quality :data:`THUMB_QUALITY` -- generated (or
    regenerated) on demand. ``None`` when the frame can't be resolved
    (:func:`frame_path`'s rules) or the thumbnail can't be produced (PIL
    missing/failing, an unreadable frame, a read-only dir) -- the route then
    404s and the frontend degrades to core's ``/view?preview=`` for that
    one frame. Never raises.

    Staleness: the thumb is stamped with the SOURCE frame's exact
    ``mtime_ns`` (``os.utime``) and reused only while the two still match.
    Equality, not "thumb newer than source", on purpose -- a post-Clear
    re-add reuses the frame NAME with new pixels (:func:`_next_frame_filename`
    restarts from the highest existing frame), and a future-dated source
    (clock skew on a synced/NAS output dir) would otherwise regenerate on
    every single request. Written with the same temp + ``os.replace`` as
    every other file here, so two concurrent first requests for one frame
    simply both produce the same bytes. CPU work -- ``GET /eps_image_grid/
    frame``'s ``preview`` branch runs THIS CALL off the event loop
    (``asyncio.to_thread``). (2026-08-26: that route's OTHER branch --
    :func:`frame_path`, the full-PNG path -- used to run synchronously on
    the loop despite this docstring's wording reading as if the whole route
    were already covered; it is now offloaded too, symmetrically -- see
    ``routes_image_grid.py``.)
    """
    source = frame_path(grid_uuid, filename)
    if source is None:
        return None
    try:
        src_stat = source.stat()
    except OSError:
        return None
    thumb = _thumb_path_for(source)
    try:
        thumb_stat = thumb.stat()
        if thumb_stat.st_size > 0 and thumb_stat.st_mtime_ns == src_stat.st_mtime_ns:
            return thumb
    except OSError:
        pass  # no cached thumb yet (or unreadable) -- build it below

    try:
        import io

        from PIL import Image

        with Image.open(source) as raw:
            image = raw.convert("RGB")
            image.thumbnail((max_edge, max_edge))
            buffer = io.BytesIO()
            image.save(buffer, format="WEBP", quality=THUMB_QUALITY)
        _atomic_write_bytes(thumb, buffer.getvalue())
        os.utime(thumb, ns=(src_stat.st_atime_ns, src_stat.st_mtime_ns))
    except Exception as exc:  # broad on purpose -- display-only; the route must never 500
        # Broad on purpose (unlike the sibling PIL catches): a thumbnail is a
        # pure display optimization with a documented fallback, so ANY
        # failure here -- PIL absent, no webp codec, a corrupt frame, a
        # read-only dir -- must degrade, never surface.
        logger.warning("eps_image_grid: could not build thumbnail for %s (%s)", source, exc)
        return None
    return thumb


def read_all_as_tensors(grid_uuid: str) -> list:
    """Every buffered frame, decoded fresh from disk, as its own
    ``[1,H,W,C]`` float tensor (FORMAT.md §6.6: "NEVER stacked — buffered
    images may differ in size"; Emit All does its own fitting and stacking,
    :func:`stack_frames`). Nothing is cached between calls — this IS
    the lazy decode the docs ask for.

    ``[]`` for an invalid uuid or an empty buffer. A frame file that's
    missing, truncated, or otherwise unreadable is logged and skipped
    rather than raising — one corrupt/hand-deleted PNG must not sink the
    whole emit.
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return []

    import numpy as np
    import torch
    from PIL import Image, ImageOps

    manifest = _load_manifest(directory)
    tensors = []
    for name in manifest["frames"]:
        path = directory / name
        try:
            with Image.open(path) as raw:
                # Mirrors core `LoadImage`'s own PNG->tensor conversion
                # (ComfyUI `nodes.py`), restricted to the plain-RGB case —
                # `append_batch` above never writes anything else.
                pil_image = ImageOps.exif_transpose(raw)
                pil_image = pil_image.convert("RGB")
                array = np.array(pil_image).astype(np.float32) / 255.0
        except (OSError, ValueError, SyntaxError) as exc:
            # Same PIL SyntaxError gap as append_uploaded_image's catch --
            # one corrupt frame must skip, not sink the whole Emit.
            logger.warning("eps_image_grid: skipping unreadable frame %s (%s)", path, exc)
            continue
        tensors.append(torch.from_numpy(array)[None, ...])
    return tensors


def stack_frames(frames: list) -> tuple[Any, int]:
    """Stack `[B,H,W,C]` tensors into one batch at the FIRST frame's size.

    Returns `(batch, resized)`, where *resized* counts the frames that had
    to change size. Mirrors core Batch Images (`batch_images`,
    comfy_extras/nodes_post_processing.py) so a mixed-size grid gives the
    pixels a user would get from that node: alpha pads to the widest channel
    count, then a different size is bilinear-resized with a center crop.
    Not imported from there because that module is core's own node file --
    importing it again would re-execute it. `comfy.utils` is imported only
    when a frame actually needs resizing.
    """
    import torch

    channels = max(int(frame.shape[-1]) for frame in frames)
    padded = [
        torch.nn.functional.pad(frame, (0, channels - int(frame.shape[-1])), value=1.0)
        if int(frame.shape[-1]) < channels
        else frame
        for frame in frames
    ]
    height, width = int(padded[0].shape[1]), int(padded[0].shape[2])
    resized = 0
    fitted = []
    for frame in padded:
        if int(frame.shape[1]) != height or int(frame.shape[2]) != width:
            import comfy.utils

            resized += int(frame.shape[0])
            frame = comfy.utils.common_upscale(
                frame.movedim(-1, 1), width, height, "bilinear", "center"
            ).movedim(1, -1)
        fitted.append(frame)
    return torch.cat(fitted, dim=0), resized


def read_frame_as_tensor(grid_uuid: str, filename: str) -> Any | None:
    """Decode ONE manifest-listed frame fresh from disk, as its own
    ``[1,H,W,C]`` float tensor -- the single-frame counterpart to
    :func:`read_all_as_tensors`, added for ``EPSImageGrid``'s Emit-mode
    ``focus`` narrowing (``nodes_image_grid.py``'s ``run()``, owner ask
    2026-08-23: "the widget should only output that one image"). Decoding
    the WHOLE buffer just to pick one frame back out of it would be needless
    work on top of a buffer that already has no size cap.

    Reuses :func:`frame_path` as its one gate (uuid regex, bare single-
    segment name, MANIFEST-listed, exists) — the same validation
    :func:`remove_frame`/the ``GET /eps_image_grid/frame`` route already
    trust — so a hostile or merely stale *filename* (a frame deleted since
    the caller last read the buffer) can never reach a filesystem path here
    at all. Returns ``None``, never raises, for either that case or a
    decode failure (missing/truncated/corrupt PNG) — the SAME per-frame
    tolerance :func:`read_all_as_tensors` already applies to one bad frame
    among many; the caller (``nodes_image_grid.py``) treats a ``None`` here
    as "this focus no longer resolves" and degrades to emitting the whole
    buffer instead, logging its own warning.
    """
    path = frame_path(grid_uuid, filename)
    if path is None:
        return None

    import numpy as np
    import torch
    from PIL import Image, ImageOps

    try:
        with Image.open(path) as raw:
            # Mirrors read_all_as_tensors' own conversion exactly (same
            # plain-RGB case; append_batch never writes anything else).
            pil_image = ImageOps.exif_transpose(raw)
            pil_image = pil_image.convert("RGB")
            array = np.array(pil_image).astype(np.float32) / 255.0
    except (OSError, ValueError, SyntaxError) as exc:
        # Same PIL SyntaxError gap as append_uploaded_image's catch.
        logger.warning("eps_image_grid: skipping unreadable frame %s (%s)", path, exc)
        return None
    return torch.from_numpy(array)[None, ...]


# --------------------------------------------------------------------- clear


def clear(grid_uuid: str) -> bool:
    """Wipe the buffer dir (manifest + every frame).

    ``True`` iff a buffer directory existed and was removed; ``False`` for
    an invalid uuid or an already-empty/nonexistent buffer — both are a
    successful no-op, not an error (FORMAT.md §6.6 "Never crash on a
    missing/malformed dir").
    """
    directory = buffer_dir(grid_uuid)
    if directory is None:
        return False
    # 2026-09-13 data-loss fix: the exists-check + rmtree must be atomic
    # against every other mutator of this grid -- an append racing an
    # unlocked Clear could otherwise write its PNG/manifest entry into a
    # directory that Clear is mid-rmtree'ing (or immediately after, losing
    # that append entirely with no error reported to either caller). See
    # _grid_locks's docstring.
    with _locked(directory):
        if not directory.exists():
            return False
        shutil.rmtree(directory, ignore_errors=True)
        _mtime_cache_invalidate(grid_uuid)  # a write must drop any cached decoration
        return True


# --------------------------------------------------------------------- clone


def clone_buffer(src_uuid: str, dst_uuid: str) -> list[dict]:
    """Copy *src_uuid*'s whole buffer (manifest + every ``NNNN.png`` frame)
    into *dst_uuid*'s buffer dir, so the two uuids end up as INDEPENDENT
    copies (FORMAT.md §6.6 "Copy carries the images, independently") — a
    later append/clear against either uuid never touches the other.

    This is the backend half of the "images didn't travel to a copy" fix:
    the frontend (`image_grid.js`'s `ensureUniqueUuid`) calls this right
    after minting a fresh uuid for an in-graph duplicate (a genuine
    live-sibling collision), so the duplicate starts with its own copy of
    the original's images instead of an empty buffer.

    Returns the refs for *dst_uuid*'s buffer after the copy — same
    ``list_refs`` shape every other function here returns, so a caller never
    needs a separate follow-up call. A safe no-op that returns ``[]`` and
    touches NOTHING on disk (does not even create *dst_uuid*'s directory)
    when: either uuid fails :func:`is_valid_grid_uuid`, *src_uuid* has no
    buffer directory yet, or its buffer is empty (nothing to clone) — never
    raises. An individual frame that's missing or unreadable is logged and
    skipped rather than aborting the whole clone (mirrors
    :func:`read_all_as_tensors`'s per-frame tolerance); only frames actually
    copied are recorded in *dst_uuid*'s manifest.
    """
    src_dir = buffer_dir(src_uuid)
    dst_dir = buffer_dir(dst_uuid)
    if src_dir is None or dst_dir is None:
        logger.warning(
            "eps_image_grid: refusing to clone -- invalid uuid(s) src=%r dst=%r",
            src_uuid,
            dst_uuid,
        )
        return []
    # 2026-09-13 data-loss fix: a clone REPLACES the destination manifest
    # (`_save_manifest` below is a full overwrite, not a merge) -- so an
    # unlocked append into *dst_uuid* landing between this function's own
    # manifest read/copy and its `_save_manifest` used to survive on disk as
    # an orphan PNG but vanish from the manifest the very next read (the
    # append's caller had already been told it succeeded). Locking BOTH
    # source and destination for the whole copy closes that, and also stops
    # a concurrent `remove_frame`/`clear` of the SOURCE from deleting a
    # frame out from under this function's own read loop below. Fixed
    # acquisition order (sorted lock keys, not src/dst argument order) inside
    # `_locked` prevents a two-clone deadlock; src == dst de-duplicates to
    # one lock, so cloning a grid into itself can't self-deadlock either --
    # see `_locked`'s and `_grid_locks`'s docstrings for both.
    with _locked(src_dir, dst_dir):
        if not src_dir.exists():
            return []

        manifest = _load_manifest(src_dir)
        copied: list[str] = []
        for name in manifest["frames"]:
            src_path = src_dir / name
            try:
                data = src_path.read_bytes()
            except OSError as exc:
                logger.warning(
                    "eps_image_grid: clone skipping unreadable frame %s (%s)", src_path, exc
                )
                continue
            _atomic_write_bytes(dst_dir / name, data)
            copied.append(name)

        if not copied:
            return []

        _save_manifest(dst_dir, {"format": CURRENT_FORMAT, "frames": copied})
        _mtime_cache_invalidate(dst_uuid)  # a write must drop any cached decoration
        # Built from `copied` directly (this call's OWN local list) rather
        # than a fresh `list_refs(dst_uuid)` re-read -- so the returned refs
        # are an exact snapshot of what THIS clone just wrote, still taken
        # while the destination lock is held, immune to a write landing in
        # the gap between releasing the lock and re-reading the manifest.
        return _refs_for(dst_uuid, copied)
