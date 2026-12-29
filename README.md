# EPSNodes

![CI](https://github.com/ericpaulsnowden/comfyui-epsnodes/actions/workflows/ci.yml/badge.svg)

Eric Paul Snowden's ComfyUI node pack — practical workflow utilities that
live in **plain files you own**. Everything appears under **EPSNodes** in
the node browser and Settings. It started as a LoRA family and has grown
beyond it — image-flow utilities now live here too.

## Install

You need ComfyUI (a 2025+ build) and git. The pack has no pip dependencies,
so there is nothing else to install. (rgthree-comfy is optional, and only one
node uses it — see [The twenty-five nodes](#the-twenty-five-nodes).)

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/ericpaulsnowden/comfyui-epsnodes
```

Restart ComfyUI. The server log shows `EPSNodes vX.Y.Z loaded`, and Settings
gains an **EPSNodes** section.

To update, run `git pull` inside `custom_nodes/comfyui-epsnodes`, restart
ComfyUI, and hard-refresh the browser tab — the version shown in
**Settings → EPSNodes** must match on both halves (see
[Versioning](#versioning)). The full steps, including pointing the library at
a folder of your choice, are in [docs/INSTALL.md](docs/INSTALL.md).
Developing or running the tests: [docs/DEVELOPING.md](docs/DEVELOPING.md).

## Quick start

1. **Clone** the repo into `ComfyUI/custom_nodes/` (the command above).
2. **Restart ComfyUI and hard-refresh your browser tab.** Check
   **Settings → EPSNodes**: it should list the pack's version. (The count in
   the server-log line can read lower than twenty-five — the two State
   Controllers are drawn in the browser and aren't counted there.)
3. **Find the nodes.** Right-click the canvas → **Add Node → EPSNodes**. They
   sit in six folders — Images, Prompts, Controllers, Utilities, LoRA and
   Switchers — listed below.
4. **Try an example.** Drag
   [`examples/eps-test-distributor.json`](examples/eps-test-distributor.json)
   onto the canvas (or File → Open) and press **Run**. It needs no checkpoint
   and no GPU: it sends ComfyUI's own `example.png` down three branches, and
   the note on the canvas shows how to switch one off. The other examples are
   listed in [examples/README.md](examples/README.md), simplest first.
5. **Look up a node.** The table under
   [The twenty-five nodes](#the-twenty-five-nodes) is the map; each node then has
   its own section further down. Your notebooks, saved lora sets and size
   presets live in one library folder — see
   [The library folder](#the-library-folder) if you want to move it.
6. **Contributing?** Start with [docs/DEVELOPING.md](docs/DEVELOPING.md):
   architecture map, one worked request, module ownership, storage
   lifetimes, supported versions, the exact test commands, and where to
   add a node, route or panel control. [docs/FORMAT.md](docs/FORMAT.md) is
   the binding contract it cites by section.

**Where to find them.** The six folders under **Add Node → EPSNodes**:

| Folder | What's in it |
| --- | --- |
| **Images** | Image Grid, Save Image, Resolution, Frame Saver |
| **Prompts** | Prompt Notebook, Prompt Builder |
| **Controllers** | Value Controller (formerly Number Controller), Universal State Controller |
| **Utilities** | Node Audit, Distributor, Bypass, Group Bypass, Splat Placement, Run Multiplier |
| **LoRA** | LoRA Picker, Apply LoRA Set, LoRA Iterator, Lora Loader State Controller |
| **Switchers** | Image, Model, CLIP, VAE, Audio, Latent, and Checkpoint Switchers |

Moving a node between folders only changes where it sits in that menu —
workflows you've already saved are unaffected, and nothing needs updating.

## The twenty-five nodes

No third-party packs required — every node here runs on ComfyUI alone;
the Lora Loader State Controller is built to extend rgthree-comfy, but only
its Power Lora Loader targets need it — its EPS LoRA Picker targets work
without rgthree installed. Some nodes are drag-and-drop
on their own; others are designed to pair with a saved set or another EPS
node — the **Works with** column says which. Each node also has its own
section further down; this is the map.

| Node | What it does | Works with |
| --- | --- | --- |
| [**EPS Prompt Notebook**](#eps-prompt-notebook-shipped) | Your prompt library as a node — a scrolling list of named prompts with an editor beside it, backed by a plain Markdown file you own (local or on a NAS). Select several and the workflow runs once per prompt. | Nothing — its own Markdown file (auto-created). |
| [**EPS Prompt Builder**](#eps-prompt-builder-shipped) | Composes prompts *from* your Prompt Notebook: its entries listed on the left, a reorderable list of building blocks on the right, all combined — after any piped-in text — into one output. The notebook stays the single place you edit. | An EPS Prompt Notebook on the canvas (it defines the file). |
| [**EPS LoRA Picker**](#eps-lora-picker-shipped) | Browse your loras by folder instead of one flat list — drill down, star favorites, see recents, pin a per-workflow folder scope — and build a selection with per-lora strengths. Outputs a `LORA_STACK`, patched model/clip, trigger words, and a filename token. | Your LoRA files; nothing else — favorites/recents live in the shared library folder. |
| [**EPS Apply LoRA Set**](#eps-apply-lora-set-shipped) | Pick a saved lora configuration ("state") from a dropdown and apply it — which loras, order, on/off, strengths. Standalone: MODEL/CLIP in → out, plus a `LORA_STACK` and trigger words. | Your LoRA files + a saved set (via the Controller, the API, or by hand). |
| [**EPS Universal State Controller**](#eps-universal-state-controller-shipped) | Save and re-apply the *whole workflow's* EPS-node settings as named states — prompts selected, switcher ticks, picker stacks, resolution, distributor toggles, all of it — with a per-workflow checklist of which nodes to include. | Nothing — frontend-only, drives the other EPS nodes. |
| [**EPS Lora Loader State Controller**](#eps-lora-loader-state-controller-shipped-requires-rgthree-comfy) | Captures and applies those states directly on an [rgthree Power Lora Loader](https://github.com/rgthree/rgthree-comfy) or an EPS LoRA Picker — the loader stays the loader, this moves whole configurations in and out of it. | **rgthree-comfy**'s Power Lora Loader (third-party; only those targets need it) and/or the EPS LoRA Picker (no dependency). |
| [**EPS LoRA Iterator**](#eps-lora-iterator-shipped) | Auditions any `LORA_STACK` by strength: set min/max/increment and one queue runs your workflow once per step (per lora, or all together). | A `LORA_STACK` source (usually Apply LoRA Set) + a model. |
| [**EPS Image Switcher**](#eps-image-switcher-shipped) | Any number of image inputs, each independently on/off; the enabled ones fan out (N enabled → N runs). Disabled branches never execute. | Nothing — drag-and-drop with core nodes. |
| [**EPS Model / CLIP / VAE Switcher**](#eps-model--clip--vae-switcher-shipped) | The image Switcher's exact mechanism for models, CLIPs, and VAEs: any number of inputs, each on/off, enabled ones fan out (N enabled → N runs), disabled branches — including their checkpoint loads — never execute. | Nothing — drag-and-drop with core nodes. |
| [**EPS Audio Switcher**](#eps-audio-switcher-shipped) | The same switcher for audio: any number of audio inputs, each on/off, enabled ones fan out (N enabled → N runs), and a switched-off clip's Load Audio (or speech/music generator) never runs. *(v1.8.0)* | Nothing — drag-and-drop with core nodes. |
| [**EPS Latent Switcher**](#eps-latent-switcher-shipped) | The same switch for latents: any number of LATENT inputs, each on/off, the enabled ones fan out in slot order so the rest of the workflow runs once per latent. Wire an Empty Latent, a VAE Encode or a sampler's output into each row. | Nothing — drag-and-drop with core nodes. |
| [**EPS Distributor**](#eps-distributor-shipped) | The mirror of the Switcher: one image — or one text — in, up to sixteen branches out, each independently on/off. New outputs appear as you wire them up. Toggle a branch off and only that branch is skipped — everything happens in one run. | Nothing — drag-and-drop with core nodes. |
| [**EPS Bypass**](#eps-bypass-shipped) | Plug anything into it — audio, an image, a model, a mask — and switch it off: whatever it feeds then behaves exactly as if nothing were connected, and the wire comes back when you switch it on. For inputs that are optional (a video node's audio, an optional mask); if what it feeds needs that input, the switch refuses and names the node. The Universal State Controller can save and recall the on/off state. *(v0.99.0)* | Nothing — drag-and-drop with core nodes. |
| [**EPS Group Bypass**](#eps-group-bypass-shipped) | An on/off switch for a whole group: pick the group from a dropdown and switch it off to bypass every node in it (or mute them, with the `mute` switch on). Wire a boolean into the switch — an EPS Number Controller row set to 1 or 0, or any toggle — and that drives the group instead. The group changes the moment the switch does, before you run. *(v1.14.0)* | Nothing — drag-and-drop with core nodes; pairs with the Number Controller. |
| [**EPS Splat Placement**](#eps-splat-placement-shipped) | Makes core **Render Splat** draw a gaussian splat exactly as the 3D viewer (Save Splat, Preview Splat, Load 3D) shows it, by moving, rotating and scaling the splat the way the viewer did. Without it, a splat you fitted to the viewer renders as a dot. *(v0.100.0)* | Core's Get Splat and Render Splat, plus the viewer node's `model_3d_info` and `camera_info`. |
| [**EPS Node Audit**](#eps-node-audit-shipped) | A plain-language look at what your other installed node packs can reach: their web routes, where they've called out to, and a scan of their code for a few patterns worth knowing about — green/yellow/red per pack, with a verbose toggle for the technical detail. | Nothing — reads whatever else is installed. |
| [**EPS Value Controller**](#eps-value-controller-shipped) | Formerly EPS Number Controller. Every hand-typed value a workflow uses, kept in one place: named rows, each a plain box. Wire one into a socket and it quietly becomes the right kind of value for it — a whole number, a decimal, text (dropdowns included), or an on/off switch you drive with a 1 or a 0. Separate several numbers or dropdown options with commas and every combination is queued. Untick a row and whatever it was plugged into goes back to its own value. The Universal State Controller can save and recall the whole set, including which rows are switched on. | Nothing — drag-and-drop with core nodes. |
| [**EPS Checkpoint Switcher**](#eps-checkpoint-switcher-shipped) | Tick several checkpoint files in a list; one queue runs the workflow once per ticked checkpoint, with each run's model, CLIP, and VAE kept together and a label for save paths. | Your checkpoint files — drag-and-drop with core nodes. |
| [**EPS Resolution**](#eps-resolution-shipped) | Image-first resize + size in one node: target size (with a drag pad, a ratio lock you can type your own ratio into, and a rotate button), four resize modes, and the original image + both sets of dimensions passed through. Named size presets are shared across your machines — tick several and one Run resizes once per preset. Wire in extra images and they all come out at the same target size in one Run — or set `scale_multiplier` and each comes out at its own size × that factor (a negative factor divides: `-2` halves). | Nothing — drag-and-drop with core nodes. |
| [**EPS Image Grid**](#eps-image-grid-shipped) | Collects images across separate Runs into a buffer that survives restarts, shows them as a thumbnail grid, and fans the whole set out on demand. Add whole batches at once — a multiselect picker, a folder importer, or one big drag. | Nothing — drag-and-drop with core nodes. |
| [**EPS Run Multiplier**](#eps-run-multiplier-shipped) | Multiplies whatever you wire in: a sweep group (LoRA Iterator, or Checkpoint Switcher with its VAEs) × images × texts, in one node — or just images × texts with no sweep at all — with per-run save paths so big runs land in tidy folders. | Any of: EPS LoRA Iterator / EPS Checkpoint Switcher / EPS Model + VAE Switchers (`models`→`model`, `models_low`→`model_low`, `vaes`→`vae`) on the sweep side; an Image Grid or Image Switcher plus a multi-select Prompt Notebook on the pair side. |
| [**EPS Save Image**](#eps-save-image-shipped) | Save Image with provenance baked in: wire the Run Multiplier's `run_info` and every saved file carries a workflow already soloed to the run that made it — drop the image onto the canvas to recreate just that one. Without `run_info` it is exactly Save Image. A **preview_only** switch (v1.1.0) turns it into a Preview Image — nothing saved — without swapping nodes. A **format** choice (png, exr or avif — with bit depth and color space under *Show advanced inputs*) saves more than PNG. | Nothing — a drop-in for the core Save Image node; `run_info` from EPS Run Multiplier unlocks the recreate-one-image drop. exr and avif need a ComfyUI that has those encoders. |
| [**EPS Frame Saver**](#eps-frame-saver-shipped) | Loads a video by path — or takes one from a wire — lets you scrub or play to a frame, and outputs that frame as an image. | A video file on the ComfyUI machine, or any `VIDEO` output in the workflow. |

> **Status: pre-release.** Contracts live in
> [docs/FORMAT.md](docs/FORMAT.md). Want to see the nodes working? Every
> workflow in [examples/](examples/) is annotated on the canvas and ready
> to load — twelve example files between them cover sixteen of the
> twenty-five nodes (the newer ones — LoRA Picker, Universal State
> Controller, Value Controller, Bypass, Group Bypass, Audio Switcher, Latent Switcher, Splat
> Placement, Node Audit — have no example yet), some sharing a graph. Most just want a Run; the LoRA trio (Apply LoRA Set,
> LoRA Iterator, and the rgthree-dependent Lora Loader State Controller) only
> shows up in `eps-test-cross-sweep.json` and `eps-full-pipeline.json`,
> which need a real checkpoint and a saved LoRA state to actually generate.
> See [examples/README.md](examples/README.md) for which need setup and
> which just want a Run.

## A note on ComfyUI's "Nodes 2.0" design

ComfyUI is rolling out a new way of drawing nodes (Settings → search "Nodes
2.0"; older versions call it "New node design (beta)" — the app may prompt
you to try it). Several EPS controls are **drawn directly on the node** — the per-row
toggles on all four Switchers and the Distributor, the Resolution size readouts, the
double-click renames — and the new design **does not run that drawing yet**,
so those controls disappear while it's on. Nothing errors; they're just gone.
The pack now shows a one-time warning when it notices, and the fix is to turn
the option off and reload. Full support for the new design is planned.

Worth knowing: the prompt appears **per browser**, so two machines pointed at
the same ComfyUI can end up in different modes — if the nodes look right on
one machine and broken on another, check this setting first on the machine
that looks broken.

## Long runs: what the pack does for you, and two dials worth knowing

A few hundred runs multiply every per-run cost, so the pack is built to keep
its own overhead near zero and to protect ComfyUI's caches (v0.80.0 round —
measured on a live 200-run sweep: the pack's whole per-run machinery,
provenance-baked saves included, costs ~25–50 ms per run):

- **Run order already minimizes model churn.** Model-major nesting (models
  outermost, texts innermost) keeps each model resident on the GPU for its
  whole stretch — see the Run Multiplier section.
- **Workflows move between Windows and Linux/macOS (v0.84.0).** A notebook
  file saved as `Z:\docs\prompts.md` on the PC used to fail on the Linux box
  with a confusing `Invalid argument` error — a Windows path isn't "absolute"
  to Linux, so it got pasted onto your library folder instead. Those paths now
  resolve automatically by finding the file inside your library folder, in
  either direction, and newly picked files are stored relative to the library
  folder so they're portable from the start.
- **Editing your library no longer nukes the cache.** The Notebook and the
  Prompt Builder now key their cache tokens on the *selected/blocked
  entries' content*, not the whole file — polish an unrelated prompt in a
  500-entry file and a re-queue skips everything unchanged. (A pinned
  notebook ignores file edits entirely.)
- **An unchanged Image Grid buffer re-queues for free** — Emit only re-runs
  (and re-runs everything downstream) when the buffer actually changed.
- **Multiple checkpoints load politely.** With several ticked, the
  Checkpoint Switcher parks all loaded weights on the CPU before the sweep
  starts, so idle models never squat on VRAM while another one samples.

- **The panels stay instant while workflows run (v0.82.0).** Every panel
  gesture was audited against a busy server: clicking a prompt in the
  Notebook now uses the text it already has (zero network requests);
  Save/Push/Delete on the State Controller, notebook drags, renames and
  multi-deletes all paint immediately and do their (possibly slow) NAS round
  trip in the background — failures come back loud, never silent; every
  remaining backend route moved its file work off the server's event loop,
  so one slow panel request can no longer stall ComfyUI itself. A write that
  never answers times out after 30 s and reloads to show you what actually
  landed, instead of wedging the panel.

Two dials on *your* side that measurably matter at scale:

- **Sampler live previews** re-render per step, per run — for a big
  overnight sweep, set ComfyUI's preview method to *none* (or TAESD) in
  Settings; it's the one per-run overhead that scales with steps × runs.
- **Know what a one-word edit re-runs.** ComfyUI caches per *node*, not per
  list element: change one selected text and every downstream node re-runs
  for ALL combinations (that's core's design, not the pack's). Keep big
  exploratory sweeps and small iteration sweeps in separate workflows and
  the caches work for you.

### If the pack doesn't load at all

Every node showing red ("missing node") means the pack failed to import.
Since v0.87.2 that can no longer be caused by your library folder: if the
NAS/share isn't mounted when ComfyUI starts, the nodes still load and only
the library-backed panels are affected — the ComfyUI console will say
which half is broken. Check the console for lines starting `EPSNodes:`.

Note the pack never blocks or delays ComfyUI startup waiting for a mount.
If you want ComfyUI itself to wait for a share on Linux, that belongs in
your own service/launch setup — and prefer a system mount (fstab/systemd
`.mount`) over a gvfs one, since gvfs shares belong to a desktop login
session and often aren't visible to a service-started ComfyUI at all.

## EPS Prompt Notebook (shipped)

- **Chain prompts into it.** Two new inputs, `text` and `name`, let you wire
  another Prompt Notebook, an EPS Prompt Builder, or any text source into
  this one. Whatever arrives is put in front of each prompt you've selected
  here, joined by the new `separator` box — which defaults to a new line,
  so chained prompts stack rather than running together. Type `\n` for a
  newline, or put anything else in (a comma and a space, ` | `, whatever).
- **What that does to your run count.** One incoming prompt — a Builder, or
  a plain bit of text — leaves the count alone: three selected still runs
  three times, each with the incoming text in front. Wire in a *Notebook*
  with two prompts selected and you get all six combinations, taking the
  first upstream prompt through everything selected here, then the second.
  Leave the inputs unwired and nothing changes at all.

`EPSNodes → EPS Prompt Notebook`: a two-pane editor inside the node — entry
list on the left (grouped by `# Category` headings, with `＋ New` /
`🗑 Delete`), a flexible text editor + `Save` on the right. Outputs:
`text` and `name` (the entry's heading — handy for filename prefixes and
captions).

- **Instant on tab switch (v0.74.0):** switching between open workflows used to leave the Notebook on an empty list until the file was re-read — over a minute on a slow NAS. It now repaints instantly from what it loaded earlier in this browser session (a faint "cached — refreshing…" shows while it re-checks), and the re-check tells the server what it already has, so an unchanged file costs a stat, not a full re-read.
- **Pinned from an image (v0.72.0):** drop an EPS Save Image file and the Notebook shows a `📌 Pinned — captured from image …` badge: the prompt text exactly as it was when that image was made, read-only, with a `≠` mark wherever your notebook has changed since — the run recreates the image byte-for-byte. One click on **Unpin** goes back to the live file.
- **Search everything:** the box at the top of the list filters as you
  type, matching every word you enter against prompt **titles and bodies**
  (so "portrait rim" finds a prompt titled "Studio A" whose text mentions
  rim light). Esc clears it. Filtering never changes your selection — a
  selected prompt that's filtered out of view stays selected — and
  drag-reorder pauses while a filter is active.
- **Select several prompts, get one run per prompt:** ctrl/cmd+click
  toggles entries into the selection, shift+click selects a range. Queue
  once and the workflow executes once per selected prompt, in selection
  order, with `text`/`name` paired. A single selection behaves exactly
  like a plain string.
- **Drag to reorder:** drag entries within the list (an insertion line
  shows the landing spot); drop onto a category header to move an entry
  into that category — the file is rewritten to match, byte-safe.
- **Paste anything — `#` headings included.** The file uses `#`/`##`
  headings as its own structure, so pasted content (LLM output, notes)
  that starts lines with `#` or `##` used to be refused. Now it just
  saves: those lines are automatically demoted two levels (`# Title` →
  `### Title`) so they stay inside your entry, the status line tells you
  how many were adjusted, and the editor shows exactly what was stored.
  `###`-and-deeper headings, and anything inside a code fence, were
  always fine and are untouched. An unclosed ``` code fence is closed for
  you (the status line says so) — left open, it would have hidden every
  entry below it on the next reload — and an edit that could not survive a
  reload (a hand-edited file with a fence left open above it) is refused
  with a message naming the line, never saved and lost.
- **Renaming, two ways** (whichever you reach for first):
  - **Double-click the name** — in the list, on a prompt or a category
    header — and type over it. Enter saves, Esc cancels, clicking away
    saves. The rename happens right there in the row.
  - **Or use the name field** at the top of the editor pane. Change it and
    `Save` lights up; saving commits the new name together with whatever you
    changed in the text, in one write.

  Either way it renames the `##` heading in the file and nothing else — the
  prompt text is untouched, and a name that's already taken is refused with a
  message rather than quietly overwriting the other one.
- **Categories, made in the UI:** click `＋ New` and type a name starting
  with `#` (e.g. `# Styles`) to create a category instead of a prompt.
  Click any category header and the editor switches to that category's
  **description** — the prose that lives under its `# heading` in the
  markdown, so it reads naturally in any text editor too. A hint above the
  editor always says whether you're editing a prompt or a category.

- **Plain Markdown, yours:** one `## Entry Name` per entry in a file you
  point the node at — relative names live in the library folder, absolute
  paths (including NAS shares) work as-is. Edit it in ComfyUI, VS Code, or
  on the other machine; the node re-reads the file every run, so external
  edits are picked up automatically (`IS_CHANGED` hashes the file).
- **Two tabs, one notebook, no lost edits (v0.107.0):** if two browser tabs (on this
  computer or another one using the same ComfyUI) change the same notebook at
  almost the same moment, the second one gets the usual "File changed on disk"
  banner with Reload and Overwrite. Earlier versions could quietly undo the
  other change.
- **Putting it on a NAS — just click it in Browse…:** the picker lists the
  shares and drives your machine already has mounted, **wherever they
  live**, named for humans (`personal_folder on my-nas.local`,
  `nas (network)`, `USB-STICK (exfat)`) with network shares first. On Linux
  it reads the system mount table, so a share mounted by your file manager,
  by `/etc/fstab`, or by an admin at some path nobody would guess all show
  up on their own — you never have to know or type a path. macOS lists
  `/Volumes`, Windows lists drive letters.
- **Opening the same workflow from a second machine** (e.g. ComfyUI runs on a
  Linux box, you drive it from a laptop): a notebook that lives *outside* the
  library folder — on a NAS, say — is blocked for the second machine until the
  host allows it. That's deliberate: ComfyUI's custom routes have no login, so
  a browser on another machine is only trusted with the library folder plus
  whatever the host explicitly shares. **The fix is one click, on the machine
  running ComfyUI:** open the notebook there and tick **"Share this folder with
  remote browsers"** under the file path. The laptop can then read and edit it
  normally. Only that machine can grant it, and it grants exactly that one
  folder — not its parent, not a similarly-named neighbour. The box stays
  there, ticked, on that machine: untick it to stop sharing.
- **What won't work is a `smb://…` URL** typed into the file box. That's a
  file-manager *address*, not a filesystem path — no program (ComfyUI
  included) can open one, and the node says so plainly instead of failing
  silently. If a share isn't in the Browse… list yet, it isn't mounted on
  the machine ComfyUI runs on; mount it once (clicking it in your file
  manager is enough on most desktops) and it appears. This is the same
  constraint ComfyUI itself has for `models/`, `input/`, and `output/`.
- **Safe for shared files:** saving checks the file hasn't changed under
  you since you loaded it. If it has (the other machine got there first),
  nothing is written — you get *File changed on disk* with **Reload** /
  **Overwrite** to resolve it yourself. Writes are atomic, and the file's
  existing CRLF/LF style is preserved so cross-OS diffs stay clean. If a save
  fails (read-only file or share, full disk, dropped mount) you get an error
  message naming the file and the cause, and the previous file is left
  untouched. A save keeps the file's permissions.
- The workflow stores only the file path + selected entry name — never the
  text. The file is the truth; the node is a view.

- **Dragging into an empty group works (v0.85.1).** Dropping prompts into a
  group that has nothing in it — including the top one — now puts them
  there instead of in the last group. And if a save is ever refused because
  the file changed underneath, the list snaps back to the truth instead of
  showing a move that didn't happen.
- **Audition an edit before saving (v0.87.0).** Change a selected prompt's
  text and queue — even without clicking Save, the run uses what's on
  screen, not the saved file. The status line says so ("1 unsaved edit —
  runs as edited") so it's never invisible, and saving (or undoing back to
  the saved text) returns to normal. Images saved during an audition record
  the text they actually used. Switching workflow tabs never disturbs it —
  only saving, undoing back to the saved text, or selecting a different
  prompt resets an audition. **The same protection now covers a category's
  description text too**, and clicking away to another category and back —
  including via a tab switch — reopens the same category you had open, with
  your unsaved edit still sitting in the box. Nothing reaches disk until you
  save.
  Renaming a prompt or category in the list keeps its unsaved edit too —
  it moves to the new name instead of being dropped.
- **Selected prompts run in list order (v0.85.0).** The order prompts run
  in — and the `t1`, `t2`, `t3` parts of your filenames — follows the order
  they appear in the notebook, not the order you happened to click them.
  Drag entries to change the run order; ctrl-clicking them in a different
  sequence no longer matters. (This renumbers `t{N}` for workflows where
  those two used to differ, so a solo token you wrote down before now
  points at a different run.)
- **Option-click opens or closes every section (v1.14.0).** Hold Option
  (Alt on Windows/Linux) and click any section heading: if that section is
  open, every section closes; if it's closed, every section opens — the
  Finder's disclosure-triangle shortcut. It's a view change only: nothing is
  selected, and two quick Option-clicks never open the rename box. The same
  shortcut works in the Prompt Builder and both State Controllers.
- **Section headers now match the State Controller (v0.81.0).** A collapsed
  section shows its prompt count — `▸ Styles (4)` — and every header carries
  the controller's armed two-click ✕: first click asks `sure?`, second
  removes the heading. **Removing a heading never deletes prompts** — its
  entries (and description) merge into the section above, exactly as if the
  heading line were erased by hand.
- **Closed sections stay closed — per workflow (v0.79.0).** Collapse a
  category (`#` heading) and that workflow remembers it: the state saves
  with the workflow and the sections render collapsed from the first paint
  on reload. Group prompts by workflow type and each workflow keeps its own
  view — the sections you never want to see there stop re-opening. (It's a
  right-click node property, `Collapsed sections`, if you ever want to
  hand-edit it.)
- **The pane splitter follows your mouse (v0.100.2).** Dragging the bar
  between the prompt list and the editor now stays under the pointer at any
  canvas zoom; before, zoomed out it snapped narrower on the first move and
  lagged, and zoomed in it jumped and ran ahead.

## EPS Prompt Builder (shipped)

`EPSNodes → EPS Prompt Builder`: the Prompt Notebook's composing partner. The
Notebook stays your library — writing, renaming, reordering, deleting all
happen there — and the Builder assembles prompts *out of* it:

- **Left pane: your notebook's prompts,** same names, same order, with the
  same search (titles and bodies). A dropdown at the top lists every Prompt
  Notebook on the canvas — the Builder mirrors the selected one's Markdown
  file; with a single notebook on the canvas it picks it automatically. The
  list is read-only here on purpose: one place to edit, no drift.
- **Grouped like your notebook.** Prompts sit under the same group headings,
  in the same order, with a count on each. Click a heading to collapse it —
  remembered per node; Option/Alt-click one to open or close every heading
  at once (v1.14.0). Searching still works across groups, and a group with
  no matches disappears heading and all rather than leaving an empty title.
- **Right pane: building blocks.** Double-click a prompt on the left and it's
  appended as a block. Drag blocks to reorder; the ✕ removes a block from
  this list only — the notebook entry is untouched.
- **Each prompt only once.** A prompt already in the block list shows dimmed
  with an *added* tag and won't respond to a second double-click. Remove it
  from the right first if you want it somewhere else in the order.
- **Unsaved edits run here too.** If you're auditioning a change to a prompt
  without saving it, the Builder now uses your edited text, the same as
  running the Notebook directly. It used to quietly fall back to the saved
  version while the Notebook's hint promised otherwise.
- **Blocks are live references, not copies.** A block stores the entry's
  *name*; its text is read from the file at run time, so polishing a prompt
  in the Notebook flows straight into every Builder that uses it. A block
  whose entry was renamed or deleted shows a red *missing* badge, and the
  queue fails loudly naming it — never a silently wrong prompt.
- **Combined behind the scenes:** at run time the blocks' texts are joined in
  order into the `text` output, with a separator you control (a small
  `separator` widget, defaulting to a new line; type `\n` for one, or put in
  a comma, ` | `, or anything else). The `name`
  output joins the block names the same way for save paths.
- **`text`/`name` inputs for chaining:** pipe a Prompt Notebook (or anything)
  in and its text is prepended before your blocks. A **multi-select**
  notebook upstream keeps its sweep axis: N incoming prompts → N combined
  outputs, so the Run Multiplier still counts N runs — the Builder never
  multiplies and never collapses your sweep.
- Try `examples/eps-test-prompt-builder.json` (copy
  `examples/eps-cross-test-prompts.md` into your library first, same file the
  Run Multiplier demo uses).

**Nested subgraphs (v1.2.0).** The Notebook dropdown finds every Prompt Notebook
in the whole workflow, including ones inside subgraphs (listed as `Subgraph
name › Notebook title — file.md`), wherever the builder itself sits.

## EPS Universal State Controller (shipped)

- **Search matches several words now, in any order.** Typing `7 state`
  finds "State 7". Previously only one literal run of characters matched
  here — word order mattered in this node and nowhere else in the pack.

- **Making a group is easy to find now.** The `Group:` dropdown beside the
  search box has a `＋ New group…` option — pick it, type a name, press
  Enter. With a state selected it moves that state straight into the new
  group; with nothing selected it just creates the group. Previously that
  dropdown was greyed out until you selected a state and only ever offered
  "(ungrouped)", so there was no visible way in at all.
- **`# name` works reliably too.** Typing `# Portraits` into the name field
  and clicking **New State** creates a group. It used to depend on whether
  you pressed Enter first — the same bug fixed in the Lora Loader State
  Controller in v0.90.0, which had never been ported here.

`EPSNodes → EPS Universal State Controller`: the Lora State Controller's
big sibling. One node that captures a named snapshot of **every EPS node's
settings** in the workflow — which prompts are selected, which models are
ticked, the picker's stack, resolution, distributor toggles, bypass
switches, multiplier modes, save prefixes — and applies it back later, or in
another session.

- **Looks and works like the Lora State Controller**: grouped states
  (`# name` makes a group; Option/Alt-click a group header to open or close
  every group at once, v1.14.0), search, Save/Apply/Delete, instant-feel
  saves with loud failures. States live in your library folder
  (`library/states/`), so they share across machines the same way your
  lora sets do.
- **The Included-nodes page**: a second tab lists every state-bearing node
  on the canvas, grouped by type, each with a checkbox (and per-type master
  checkboxes). Untick what a state shouldn't touch — the choice saves with
  the workflow. Everything is included by default; new nodes join
  automatically.
- **States carry between computers (v0.86.0).** Applying a state matches
  your nodes by id first, then by node **name**, then by type — so a state
  saved on one machine applies on another even though every node id there
  is different. The report tells you how it matched ("Applied 4 of 4 (3 by
  name)"), so a positional guess is never silent.
- **Double-click a state to apply it** — same as clicking it and pressing
  Apply State.
- **New State vs Save State** work like the Lora State Controller's: *New
  State* captures a new one, *Save State* overwrites the selected state in
  place (renaming it if you edited the name), so re-saving never forks a
  duplicate.
- **Applying is honest**: values are validated before they're written
  (a state can never corrupt a node), and every apply ends with a report —
  "Applied 7 of 9 · 1 not found · 1 skipped". Nothing partial ever happens
  silently.
- Every EPS node with settings is covered (EPS Bypass's on/off switch joined
  in v0.99.0 — applying a state really unplugs and re-plugs its wire; EPS
  Group Bypass's `enabled` and `mute` switches in v1.14.0 — applying a state
  switches the group, but never changes which group it points at); the
  grid's server buffer, provenance pins and the solo token are deliberately
  excluded (each would corrupt or surprise). The Lora State Controller keeps its specialized job — your
  existing lora states are untouched.
- Under the hood every EPS node now **declares its own state** in a small
  registry (`GET /eps/state_registry`) — the piece that lets this node (and
  future tools) read and write any node's settings without guessing at
  formats.

**Nested subgraphs (v1.2.0).** Capture and Apply reach every state-bearing node
in the workflow, including nodes inside subgraphs at any depth. They are listed
on the Nodes page as `#3:2` (node 2 inside subgraph node 3); hover the id to
see which subgraph. A state applied on another machine still finds nested nodes
by title when the subgraph node's number differs.

## EPS Lora Loader State Controller (shipped; requires rgthree-comfy)

- **Search your states.** A search box sits above the list, the same as the
  Notebook and the LoRA Picker. Type to filter; several words narrow it
  further and every word has to match, in any order. Escape clears it. A
  match inside a collapsed group opens that group, so search never looks
  broken — and while you're searching, dragging to reorder is switched off
  so a partial view can't shuffle the real order.

- **`# name` reliably makes a group now.** Typing `# Portraits` in the name
  field and clicking **New State** creates a group. It used to depend on
  whether you pressed Enter first: on the classic canvas renderer the typing
  happens in a little pop-up that only hands its text over on Enter or OK,
  so clicking the button straight after typing left the old text in place
  and quietly made a state instead. The button now reads what you actually
  typed either way, and every outcome says what happened.

**v0.81.0 consistency round (your reports):** creating a group with `# name`
now paints the new group instantly (it used to wait out the NAS save — up to
a second of "nothing happened") and any failed save toasts loudly instead of
vanishing silently; **closed groups are remembered per workflow** (they
reload collapsed, same as the Notebook's sections); **Delete State is
instant** — the row disappears the moment you confirm with a "Deleting…"
notice, and only reappears (with a loud error) if the NAS write actually
fails. No more ten-second frozen panel mid-run.

`EPSNodes → LoRA → EPS Lora Loader State Controller`: a small panel node that
drives a genuine, untouched
[Power Lora Loader (rgthree)](https://github.com/rgthree/rgthree-comfy) —
or an [EPS LoRA Picker](#eps-lora-picker-shipped) — elsewhere in your graph;
the loader stays the loader, this node just moves whole configurations
("states") in and out of it (only Power Lora Loader targets need rgthree):

- **Where your states live, and how to share them (v0.74.0):** the bottom of the state list says where the state files are. Unlike the Notebook's per-node `.md` file, states live in the pack's Library folder (`<library>/sets`), so they are shared between computers only when every machine's Library folder points at the same NAS folder. Never set it? The line reads "States: this machine only (default library folder)" with the fix right under it (Settings → EPSNodes → Library folder); once it is a shared folder it shows the path (hover for the full one) with **Browse…** and **Open folder** buttons (on the machine running ComfyUI). Browse… picks the Library folder for that machine right there — the same setting as Settings (gear) → EPSNodes → Library → Library folder, which a remote browser can only view (v0.74.1).
- **Targets both loader families, anywhere in the workflow** (since
  v0.64.0): the `target` dropdown lists every Power Lora Loader (rgthree)
  AND every [EPS LoRA Picker](#eps-lora-picker-shipped) — including ones
  nested inside subgraphs, shown with their nested id (`#3:2`). Capture
  reads a picker's current selection, Apply writes a state into it (its
  folder scope is left alone), and `All loaders (N)` spans both kinds.
  Picker targets don't even need rgthree installed.
- **Two-pane layout** (like the EPS Prompt Notebook): a scrolling list of all
  your saved states on the left, the buttons stacked on the right.
- **Group your states like Notebook prompts** (since v0.65.0): type a
  `#`-prefixed name (say `# Portraits`) and press **New State** to create a
  group. Drag states between groups or drop one on a group's header; drag a
  header to reorder whole groups; tap a header to collapse it (▸ shows the
  count), or Option/Alt-click it to open or close every group at once
  (v1.14.0). Hover a header for a ✕ that removes just the group — its states
  move back to the ungrouped list, nothing is deleted. Groups and order are
  saved in your shared library folder, so every machine sees the same
  arrangement. **Double-click a group header to rename it** (since v0.68.1) — type the new name, Enter saves, Escape cancels; the group keeps its states and its open/collapsed state. Dropping a state back where it already was changes (and saves) nothing. Creating a group toasts a confirmation, clicking a state keeps the list where you scrolled it (v0.73.0), and group changes show up in your other open State Controllers right away, and saving, renaming or deleting a state no longer triggers a full node-definition reload — the `/object_info` round trip and its two toasts are gone, so Save responds immediately.
- **The Apply Set dropdown shows state names now** — a state named
  "State 1" reads as `State 1`, not its `state-1` file slug (what executes
  is unchanged).
- **One click selects, a second click applies.** A single click just
  *selects* a state (highlights it, loads its name) — it does **not** touch
  your loaders, so you can safely rename or delete a state without rewriting
  every wired loader. Clicking the already-selected state again applies it:
  the target's rows snap to it — count, order, toggles, strengths. (Reloading
  a saved workflow never re-applies; only that second click does.)
- **New State** captures the loader's current rows into a named state
  file — it's the only button that creates a new entry; **Save State**
  overwrites the selected state with the current rows — **and if you've
  typed a different name in the field, it renames that same state in
  place** (no duplicate entry; saved workflows keep working because the
  internal id never changes); **Delete State** removes it (two-click "Are
  you sure?" confirm — the armed button turns red; it's deliberately the
  last button in the stack).
- **Multi-loader targeting:** with two or more loaders in the graph —
  Power Lora Loaders and/or EPS LoRA Pickers (WAN high/low noise, for
  example) — the target dropdown offers `All loaders (N)`. With `All`
  selected, a state stores **each loader's OWN config** (a "composite"
  state): New/Save State captures every
  loader distinctly, and picking that state restores each loader to its own
  rows — so one state file holds your whole WAN high+low setup. To feed those
  distinct configs into the standalone `EPS Apply LoRA Set` loaders, give each
  Apply node a `loader_slot` (0 = first loader, 1 = second, …; revealed via
  right-click → Properties → `Show loader slot`). Single-loader states are
  unchanged and fully backward-compatible.
- **Push State** points your `EPS Apply LoRA Set` nodes at the selected
  state in one click — it sets each one's dropdown and re-reads it, so one
  controller keeps any number of Apply nodes in step (and it doubles as an
  explicit re-apply). Which Apply nodes it reaches follows the controller's
  `target` and each Apply node's `mirrors loader` tag: a specific loader as
  target pushes only to Apply nodes tagged to that loader (a toast tells you
  if none are); `All loaders` pushes to every Apply node; an Apply tagged
  `(any)` is included in every push. The toast reports the count.
- A debug `status` line is hidden by default — right-click the node →
  Properties → `Show status` to reveal it.
- **If a saved state ever disagrees with what you set on the loader**, the
  capture now reads the loader's own serialized row values (the same source
  your saved workflows use) and every New/Save State leaves a compact
  per-row trace in the browser console. Right-click → Properties →
  `Debug capture` adds a full table of each row's raw values — paste that
  with any bug report and the cause is pinpointed.
- It's a frontend-only virtual node: it never executes and can't block a
  queue. If rgthree isn't installed (or its internals ever drift), Power Lora
  Loader targets disable themselves with a message that points you at
  `EPS Apply LoRA Set`, which needs no dependencies — EPS LoRA Picker targets
  keep working without rgthree at all.
- Every `EPS Apply LoRA Set` dropdown refreshes automatically after any state
  change — no page reload.

**Nested subgraphs (v1.2.0).** The controller sees loaders, pickers and Apply
nodes at any subgraph depth (shown as `#3:2`), and keeps noticing new loaders
after you have entered and left a subgraph (previously it could go deaf after
the first trip into one). A loader inside a subgraph that is copied to several
places counts once.

## EPS LoRA Picker (shipped)

`EPSNodes → LoRA → EPS LoRA Picker`: browse your lora collection **by
folder**, right on the node, and build a selection to apply. It fixes
three everyday pains at once: the flat everything-in-one-dropdown lora
list, no way to scope a workflow to one folder and its subfolders, and no
favorites or recently-used anywhere in the ecosystem.

- **The panel, top to bottom:** the **Selected** rows — a ≡ drag handle,
  on/off toggle, name, strength, ✕ remove per row (the section grows with
  your picks so the full list is always visible — the node makes the room,
  nothing crops or scrolls); the **Link to** row; then the **browser** — a
  breadcrumb you drill down through (with a ✕ at its right edge to clear
  a pinned scope — and the folder you drilled into stays put until you
  navigate back or change the scope; since v0.67.2 a background refresh
  never bounces you to the root), the search box, `★ Favorites` and `🕘 Recent`
  pseudo-folders at the top, every folder with a lora count and a
  **Scope** pin, every lora with a ★ star and `＋ Add`. A selected or
  starred lora that isn't installed on this machine shows a dimmed ⚠ row
  — visible, never silently dropped. Your library's total lora count
  lives in right-click → Properties (`library_loras`) and the breadcrumb
  root's tooltip.
- **Your height sticks (v0.73.0).** A fresh picker grows per selected row
  as before; the moment you drag the node's corner yourself it stops
  growing — the Selected list scrolls within about half the panel and the
  browser keeps the rest, so a State Controller applying a big state never
  stretches the node. Right-click → Properties → `Auto-grow with selection`
  turns growth back on.
- **Click a lora once to select it, again to load it** — the second click
  does exactly what ＋ Add does, and the just-added lora stays
  highlighted. Added loras always arrive enabled.
- **Drag to reorder the Selected list (v0.97.0).** Grab a row by its ≡
  handle to move it — the order is what applies and what gets emitted, so
  reordering changes patching order, not just how the list looks. Works
  in both the classic node view and Vue nodes; dragging near the top or
  bottom of a scrolled list auto-scrolls.
- **Works with the State Controller and saved states** (since v0.64.0):
  the [EPS Lora Loader State Controller](#eps-lora-loader-state-controller-shipped-requires-rgthree-comfy)
  lists pickers in its target dropdown right next to Power Lora Loaders —
  including pickers nested inside subgraphs — so you can capture a
  picker's selection as a named state, apply states back into it, and
  Push to Apply Set nodes tagged to it. Name a picker in Apply Set's
  `mirrors loader` and that node applies the picker's loras directly, no
  wire needed.
- **Scope is per-workflow.** Pin a folder and the browser shows only it
  and its subfolders — the pin saves **into the workflow file**, so the
  character workflow opens scoped to `characters/`, the style workflow to
  `styles/`. It's pure view state: re-scoping never re-runs the graph.
- **Favorites and recents follow you across machines:** one file,
  `lora_picker.json`, in the same shared library folder as your notebooks
  and sets — point the library at a NAS and every machine sees the same
  stars. `＋ Add` is what stamps a lora recent.
  If a star can't be saved you always get an error toast and that star
  flips back — only that one star, even when you clicked several in quick
  succession.
- **Outputs — Apply LoRA Set's exact five, so it drops in anywhere that
  node does:** `lora_stack` wires straight into the [EPS LoRA
  Iterator](#eps-lora-iterator-shipped) or any stack-consuming node;
  `model`/`clip` pass through patched — the same loader path [EPS Apply
  LoRA Set](#eps-apply-lora-set-shipped) uses, and chaining through an
  Apply node combines your picked loras with a saved set;
  `trigger_words` is read from the sidecar `.txt` next to each lora file
  (the ecosystem's activation-text convention), ready to concatenate into
  a prompt; `loras_text` names what was applied, for a Save Image
  `filename_prefix`. An empty or all-off selection just passes through —
  never an error. A selection saved on Windows resolves on macOS/Linux
  (same separator-insensitive matching as saved sets).
- **Link to loader — entirely optional, and now automatic (v0.97.0):** the
  picker **applies its loras itself** — wire `model`/`clip` through it (or
  use `lora_stack`) and you're done; "no loader in graph" on the Link row
  is not a problem to fix. Pick a loader in the row's dropdown and every
  later change — add, remove, on/off, strength, reordering — pushes to it
  automatically, no button to click. It targets any
  [rgthree Power Lora Loader](https://github.com/rgthree/rgthree-comfy)
  **or [DaSiWa Advanced LoRA
  Loader](https://github.com/darksidewalker/ComfyUI-DaSiWa-Nodes)** in
  the graph and writes your picked loras straight in — on/off and
  strengths included. Neither pack is required; with neither installed
  the row just says so. The link is saved with the workflow and it never
  guesses a target: only picking one in the dropdown links it (a lone
  loader in the graph is no longer linked automatically), and deleting
  the linked loader leaves the link in place (status says so; undo brings
  it back) rather than silently retargeting. Linking a picker with
  nothing selected never touches the loader's existing rows; once
  anything has synced, clearing the selection back to empty mirrors that
  too. No toast on every sync — the status line under the row says what
  happened — but a failure or a DaSiWa lossy edge still toasts. DaSiWa
  specifics, always said out loud, never silent: it stores ONE strength
  per lora (a row whose clip strength differs sends the model strength,
  named in the status), strengths clamp to its ±5 range (also named), and
  re-syncing preserves the video/audio (`vs`/`as`) multipliers you've
  tuned in DaSiWa's own UI for loras already in the loader.
- **Already-works-by-wire:** stackers that take a `LORA_STACK` input —
  Efficiency's LoRA Stacker, Easy-Use's loraStack, Comfyroll's CR LoRA
  Stack — need no loader link at all: wire this node's `lora_stack`
  output straight in.
- **Search, thumbnails, trigger words, ordering:** the search field under
  the breadcrumb filters as you type (debounced, and a very long result
  list caps at 200 rows with a "keep typing" hint — v0.68.1) — it searches
  **the folder you're in** (and its subfolders; drill into `characters/`
  and you search just
  that, back out to the library root and you search everything; every
  word must match somewhere in the path, Escape clears); loras with a
  sidecar image (`mylora.png` / `mylora.preview.png` next to the file)
  show a small thumbnail; the 📋 button copies a lora's sidecar trigger
  words to the clipboard; the Recent view has a two-click **Clear
  recents**; and the Favorites view supports drag-reordering by the ≡
  handle — the order is shared across machines like the stars themselves.

- **Drag the divider to split the panel (v0.78.0).** A grab bar between the
  Selected list and the browser below it — drag to give either side more
  room. The split saves with the workflow. Grabbing it while *Auto-grow
  with selection* is on switches that off first (your hand is on the
  height now), same as a corner drag.
- **The divider follows your mouse (v0.100.1).** It now stays under the
  pointer at any canvas zoom, and a long folder in the browser no longer
  squeezes the Selected list down to two rows — drag it as far as you
  like, until either side is down to its last usable row. The grab bar
  is a little taller, with a visible grip in the middle.
- **The link row lives at the bottom (v0.78.0).** It moved below the
  browser, so the panel reads top-to-bottom: Selected, divider, browse,
  link.

**Nested subgraphs (v1.2.0).** The "Link to" list shows loaders anywhere in the
workflow, including inside subgraphs (`#3:2`), and stays accurate after entering
and leaving subgraphs.

## EPS Apply LoRA Set (shipped)

`EPSNodes → LoRA → EPS Apply LoRA Set`: pick a saved state from the dropdown and every
enabled lora in it is applied **in order** to the `model`/`clip` you wire
through — it *is* a loader, no Power Lora Loader involved. (For WAN-style
dual-model workflows: two Apply nodes, one in the HIGH branch, one in the
LOW branch, each with its own state.) Outputs:

- **Pinned from an image (v0.72.0):** drop an EPS Save Image file and the node shows a `📌 Pinned state: … — captured from image …` badge with the LoRA rows as they were, says whether they match or differ from the current state (or that the state no longer exists), and ignores the dropdown until you click **Unpin**.
- `model`, `clip` — patched (or passed through untouched on `"None"`).
- `lora_stack` — a `LORA_STACK` list compatible with stack-consuming nodes
  from other packs.
- `trigger_words` — the state's stored trigger words, ready to concatenate
  into a prompt.
- `loras_text` — what was applied, as normalized filename-friendly tokens:
  `detailer_0.8 film_grain_1` (a dual clip strength appends too:
  `detailer_0.8_0.4`; values reflect `strength_scale`). Wire it into
  captions, filenames, or notes.

`strength_scale` multiplies every applied strength (quick global A/B) — an
edge-case override that's **hidden by default** so the node passes the set's
own strengths straight through; reveal it with right-click → Properties →
`Show strength scale`.
The **`mirrors loader`** dropdown on the node (default `(any)`) names one
loader in the workflow:

- **An EPS LoRA Picker (v1.51.0): the node applies that picker's current
  loras**, with no wire between them. Change a lora in the picker and the next
  run uses it. It works when the two are at the same level, when the node is
  inside a subgraph and the picker outside, and the other way round. The
  picker wins over a state chosen in `set` (which then reads `set (ignored:
  using the picker)`), an empty picker applies no loras, and muting the picker
  does not stop it from being used. `strength_scale` still applies, and
  `trigger_words` come from the picker's loras. Set it back to `(any)` to use
  the saved state. A state pinned from an image still wins until you Unpin.
  Moving the picker into or out of a subgraph gives it a new id: the node
  tells you it lost its picker, and you choose it again.
- **A Power Lora Loader:** only a grouping tag for the State Controller's
  **Push State**. A controller targeting that loader pushes only to Apply nodes
  tagged to it, while `(any)` follows every push. The loras still come from the
  state in `set`.

States are JSON files in `<library folder>/sets/` — captured from a Power
Lora Loader by the State Controller, created via the API, or hand-edited. Loras
referenced by a set resolve **separator-insensitively** with a unique-
basename fallback, so a set written on Windows applies on macOS and vice
versa; anything that can't resolve is skipped with a logged warning rather
than failing the run. States created outside the graph (another machine, a script) show up the next time you open the dropdown — it refreshes itself in the background — or press `R` (refresh node definitions).

The weight math is covered by a permanent numeric regression test
(`tests/test_nodes_sets_weight_math.py`): it drives this node against real
ComfyUI patching machinery and asserts the patched model AND clip weights
equal the first-principles `base + strength × (alpha/rank) × (up·down)`
expectation — including stacked rows, a dual clip strength, a disabled row,
and `strength_scale`. It needs `torch` plus an importable ComfyUI (set
`EPS_COMFYUI_ROOT=/path/to/ComfyUI` if `comfy` isn't already on the path)
and skips cleanly where those are absent.

**Nested subgraphs (v1.2.0).** `mirrors loader` lists loaders inside subgraphs
(`#3:2`) and still resets to `(any)` when one is deleted, even after you have
been inside a subgraph.

## EPS LoRA Iterator (shipped)

Since v0.68.1 each lora file is loaded once per run of the node (not once per strength step), so long sweeps over big loras start faster.

*Renamed from "EPS LoRA Sweep" in v0.48.4 (display name only — saved
workflows keep working unchanged, and nodes already placed in an old
workflow keep showing the name they were saved with).*

`EPSNodes → LoRA → EPS LoRA Iterator`: audition a lora (or several) by strength —
wire in a `LORA_STACK`, set `min` / `max` / `increment`, queue once, and
the rest of your workflow runs at every step.

- **Wire `EPS Apply LoRA Set`'s `lora_stack` output straight in**, alongside
  the `model` (and `clip`) you'd normally pass through the loader — EPS LoRA
  Iterator does its own applying internally, so no separate "apply the stack"
  node sits between them. Any other `LORA_STACK` producer works too.
- **`clip` is optional.** Models without a text encoder (or any workflow
  where you only want to patch the model) can leave `clip` unwired — the
  sweep then patches the **model only** (the lora's clip-side weights, if
  any, are skipped, exactly like ComfyUI's own model-only lora loader) and
  the `clip` output passes through empty. `model` is still required — a
  strength tester needs a model to patch.
- **Two modes:** `Each lora independently` (the default) sweeps one lora at
  a time across the range while every other active lora holds its own
  saved strength; `All together` moves every active lora to the same value
  at once. **Watch the run count** — independent mode is `n_loras ×
  n_steps`, so 3 active loras swept 0.0→1.0 at 0.1 is **33 runs**; all-
  together mode is just `n_steps` (11, same range) no matter how many
  loras are active. **Both endpoints are inclusive** — 0.0 to 1.0 at a 0.1
  increment is 11 steps, not 10.
- **Outputs:** `model`, `clip`, and `label`, one triple per run, all fanned
  out together — plug them straight into a sampler chain and it runs once
  per step automatically, no extra wiring needed. `label` names exactly the
  lora and strength that run swept — `my_great_lora_0.5` (in "all together"
  mode, `all_0.5`) — with a consistent decimal so the files line up and
  sort. Wire it into a `SaveImage` `filename_prefix` and every image names
  itself by the lora value under test.
- **Same seed every run, on purpose:** whatever seed you wire downstream
  repeats identically across the whole sweep — that's what turns it into a
  clean side-by-side strength comparison instead of 11 unrelated random
  images. Want per-step variation too? Wire an explicit per-run seed list
  instead.
- Changing **any** setting (even just the mode) re-renders the **whole**
  sweep on the next queue — there's no partial re-render of only the new
  steps.
- `min`/`max` go from −10 to 10 and are **not clamped** to the usual 0–1
  range, for deliberately testing over- or under-strength.

## EPS Image Switcher (shipped)

*Renamed from "EPS Switcher" in v0.49.2 — every other switcher says what it
switches (Model, CLIP, VAE, Checkpoint), so the original now does too.
Display name only: saved workflows keep working, and nodes already placed
keep showing the name they were saved with.*

`EPSNodes → Switchers → EPS Image Switcher`: wire in **any number of images**, flip each one
on or off, and the enabled ones flow out as a list — so the rest of the
workflow **runs once per enabled image**. Four images in with one turned
off means three runs.

- **Grows as you wire:** connect the last image socket and a fresh empty one
  appears; a connected socket never renumbers, so your wires stay put.
- **A toggle on every row**, plus a **Toggle All** header (tri-state: all
  on / all off / a dash for mixed, with a live `enabled/total` count) — the
  same one-click-everything control as rgthree's Power Lora Loader.
- **Fan-out, not pick-one:** unlike a normal switch that forwards a single
  chosen input, EPS Image Switcher forwards *all* the enabled ones and lets
  ComfyUI iterate. (A scalar wired downstream — e.g. a seed — repeats
  identically across the runs; use a per-image list for per-image
  variation.)
- **A list-producing input (like EPS Image Grid) counts every image it
  holds:** wiring a grid into a slot merges its whole buffer into the run
  count element-by-element, same as if each image were wired in
  separately — three grid images + one ordinary image enabled means four
  runs, not two.
- **Disabled branches don't run at all:** toggle a slot off and whatever
  feeds it — even a slow loader or another grid — never executes for that
  queue, not just gets dropped from the output afterward. (One quirk to
  know: an *enabled* slot fed by an *empty* grid with nothing wired into
  the grid skips the whole switcher branch for that queue — toggle the
  empty grid off, or put something in it. Since v0.52.0 a Collect-mode grid
  in that state raises a warning toast naming those fixes, so the skip is
  no longer silent.)
- **All off is allowed:** toggle everything off (or wire nothing) and the
  queue still succeeds — the image branch simply doesn't run that time. No
  error, no downstream crash.
- **Double-click a row to rename it:** the label is display-only (wires,
  toggles, and the backend still see `image_N`), persists with the
  workflow, and an empty name resets it.
- **The checkboxes line up in one straight column — across every switcher
  in the workflow**, not just within a node (since v0.62.0). Rename rows to
  whatever you like and the boxes still form a single vertical line at the
  furthest-right one, so a stack of Image/Model/CLIP/VAE/Latent Switchers reads as
  a tidy column instead of a ragged stagger. If one node's names are too
  long for its width, widen that node — its box has to stay clear of the
  socket to remain clickable.
- Toggle states save with the workflow and survive reload.
- **An off row stays off, whatever happens to its wire** (since
  v0.100.3). Unplug a row's wire and plug it back in, swap its loader, or
  delete the loader and add a new one: if the row was off, it is still off.
  Before, any of those could quietly turn the row back on, so the next
  queue made an extra run (five models wired, only model 1 on, two videos
  out). Only a click on the row or on Toggle All changes it. Workflows and
  videos saved before the fix still load with that row on, because that is
  what they recorded.
- **Copy and paste keeps the wires** (since v0.100.4). Ctrl+Shift+V (paste
  with connections) of a wired switcher used to come back with only the
  first row wired. Now every wire, every on/off state and every renamed
  row comes along, high/low pairs included. Plain Ctrl+V still gives a
  clean, unwired copy with the same on/off states.
- **Pass the masks along too** (`pass_masks`, off by default, v0.103.0). Turn the
  toggle on and every image row gets a `mask_N` socket right under it, and
  a `masks` output appears next to `images` — one mask per enabled image,
  in the same order — so a node that takes an image and its mask runs once
  per image with the right pair. A row with no mask wired sends an empty,
  all-black mask the size of its image (what Load Image gives you for a
  picture with no alpha), so the two lists always line up. The row's one
  checkbox switches image and mask off together. A wired mask socket, or a
  wired `masks` output, refuses the toggle until you unwire it. Off,
  nothing changes: images only, no mask memory spent, and a mask wired
  into a row is simply ignored. Feeding a Run Multiplier? Wire `masks`
  into its `mask` input rather than around it — see that section.

## EPS Model / CLIP / VAE Switcher (shipped)

`EPSNodes → Switchers → EPS Model Switcher / EPS CLIP Switcher / EPS VAE Switcher`: the
[EPS Image Switcher](#eps-image-switcher-shipped), one per data type. Wire in any number
of models (or CLIPs, or VAEs), tick them on and off, and the enabled ones
fan out in slot order — three enabled models means the rest of the workflow
runs three times, once per model. Built for "try the same prompt across
several models/VAEs in one queue".

- **WAN-style high/low pairs** (Model Switcher only, since v0.66.0): flip
  `High/low pairs` on in right-click → Properties and every row gains a
  `model_N_low` socket under its high model, plus a `models_low` output
  that stays perfectly index-aligned with `models`. One checkbox still
  governs the whole pair — toggle a row off and neither model loads. Rows
  where the two sides' counts disagree fail the queue loudly instead of
  silently mispairing; a row with no low wired simply skips whatever
  consumes `models_low`.
- **Everything the image Switcher does, identically:** growing sockets (wire
  the last one and a new one appears), per-row toggles, Toggle All,
  double-click rename, all-off is valid (queue succeeds, downstream skips),
  an off row stays off when you re-plug or swap its model (v0.100.3), and
  Ctrl+Shift+V keeps every wire (v0.100.4).
- **All rows off now looks and acts unplugged (v0.108.0).** With every row
  off (or nothing wired), the switcher's output wires draw dimmed, and the
  EPS nodes that can work without that input act as if it were not wired:
  the Run Multiplier runs its text-only sweep instead of being skipped with
  everything after it, EPS Resolution gives its typed size, the Image Grid
  behaves as with nothing wired. The same goes for an EPS Checkpoint
  Switcher with no checkpoint ticked.
- **…and for other nodes' optional inputs, the wire is really unplugged
  (v0.110.0).** Turn every row off and a wire into an *optional* input of
  any other node — Text Encode Qwen Image's `image`, say — is taken off, so
  that node runs as it would with nothing connected, and the whole workflow
  keeps going; the moment you turn a row back on (or Toggle All), the same
  wires plug themselves back in. Wires into *required* inputs stay and turn
  grey: that node can't run without its image, so it is skipped silently,
  as before. A wire you drag from an all-off switcher stays where you put it
  (grey) until the next toggle, load, undo/redo or tab switch, which takes it
  off like the others (it comes back when you turn a row on). A workflow saved
  all-off with such wires before this version is tidied once on load, which
  marks it modified.
- **A toggled-off branch never runs at all.** Wire three Load Checkpoint
  nodes into a Model Switcher, tick one off, and that checkpoint is never
  even loaded — not loaded-then-discarded. Verified against a real loader.
- **One switcher = one axis.** ComfyUI pairs two fanned lists index-by-index
  (it does NOT multiply them): a 3-model switcher plus a 2-VAE switcher into
  the same sampler gives **3 runs** — (m1,v1), (m2,v2), (m3,v2) — not 6. To
  actually multiply axes, run them through [EPS Run
  Multiplier](#eps-run-multiplier-shipped), or use the [EPS Checkpoint
  Switcher](#eps-checkpoint-switcher-shipped) which keeps model+CLIP+VAE
  aligned as one axis by construction.
- Loading several checkpoints in one queue is heavy on disk and RAM/VRAM;
  ComfyUI offloads between runs, but start with two or three, not ten.


## EPS Audio Switcher (shipped)

`EPSNodes → Switchers → EPS Audio Switcher` *(v1.8.0)*: the [EPS Image
Switcher](#eps-image-switcher-shipped) for audio. Wire in any number of audio
clips — Load Audio nodes, a text-to-speech or music generator, anything with
an `AUDIO` output — tick them on and off, and the enabled ones fan out in
slot order: three enabled clips means the rest of the workflow runs three
times, once per clip. Built for "try the same video with several soundtracks
or voice takes in one queue".

- **Everything the other switchers do, identically:** growing sockets (wire
  the last one and a new one appears), per-row toggles, Toggle All,
  double-click rename, and the Universal State Controller saves and recalls
  which rows are on.
- **A toggled-off clip never runs at all.** A Load Audio feeding a switched-off
  row never even reads its file, and a speech or music generator feeding one
  never generates — not made-then-discarded.
- **All off is valid:** the queue succeeds and whatever the switcher feeds
  simply doesn't run. If you instead want a video node with an *optional*
  audio input to render **silent**, use [EPS Bypass](#eps-bypass-shipped) —
  switched off, it makes that input look unplugged.
- **One switcher = one axis**, exactly like the others: two fanned lists into
  the same node pair up index-by-index rather than multiplying. The
  [Run Multiplier](#eps-run-multiplier-shipped)'s run count counts an Audio
  Switcher upstream as its enabled rows.
- **Nodes 2.0:** like the other switchers, its per-row toggles are drawn on
  the classic canvas, so in the Nodes 2.0 look only Toggle All responds for
  now (the switchers' Nodes 2.0 rework is planned).
## EPS Latent Switcher (shipped)

- **The image Switcher's exact mechanism for latents (v0.109.0).** Any
  number of `latent_N` inputs, each with its own on/off row; the enabled
  ones fan out in slot order, so N enabled latents make the rest of the
  workflow run N times. Wire anything that makes a latent: an Empty
  Latent, a VAE Encode, a sampler's latent output, a Load Latent.
- **Everything the other Switchers do, identically:** growing sockets, Toggle
  All, double-click rename, an off row's upstream never runs (a VAE Encode
  or a whole sampler chain feeding a disabled row is never executed), an
  off row stays off when you re-plug it, all-off is valid (the queue
  succeeds; a core sampler can't run without its latent, so it is skipped
  silently), and the output wires draw grey while every row is off.
- **One switcher = one axis.** Wired next to a Model Switcher into the same
  sampler, ComfyUI pairs the two lists index by index (3 latents × 2 models
  = 3 runs, not 6); to cross them, go through the EPS Run Multiplier.

## EPS Node Audit (shipped)

`EPSNodes → EPS Node Audit`: a plain-language look at what your *other*
installed node packs can reach — their web routes, where they've called out
to since ComfyUI started, and a scan of their source for a few recurring
patterns worth knowing about.

- **Green, yellow or red per pack,** plus one overall verdict. Green means
  the scan didn't flag anything about that pack — not that it has been
  checked and found safe. Yellow and red mean something is worth a look, and
  the report always says what was noticed, what it would mean if it turned
  out to matter, and what to do, in plain words.
- **These are patterns worth checking, not proof of anything.** It's a text
  search, not an understanding of what the code does, so ordinary harmless
  code trips it — on a normal install a red mark often turns out to be
  exactly that. Red means "look at this one first", nothing stronger.
  Nothing here ever suggests removing or distrusting a pack; the suggested
  action is always to look, or to ask the author.
- **Going through a folder's own files isn't a false alarm any more.** Code
  that lists a folder and builds each file's path from that same folder is
  not flagged, because the names came from the folder itself. The exception
  covers only the loop doing the listing. A risky path built anywhere else in
  the same file, even with the same variable name, is still reported.
- **Things most packs simply do** — starting another program, accepting a
  filename over the network — are listed for each pack as *what it can do*,
  and deliberately don't move the colour. Otherwise everything would be red
  and the colour would tell you nothing.
- **`verbose`** (off by default) swaps the summary for the full technical
  report: every route, every outbound destination, and every match with its
  exact file and line.
- **`include_this_pack`** (on by default) scans EPSNodes' own code too — it
  gets the same scrutiny as anyone else's.
- **Each outbound call is listed under the pack that made it.** Earlier
  versions filed every call under EPSNodes itself, whichever pack it came
  from. That was a mistake in how the report was labelled, not a sign that
  anything was calling out unexpectedly: the hosts and counts were right and
  only the pack name was wrong. If you kept an older report, trust its list
  of hosts but not which pack each belonged to. `(not a custom node)` means
  the call didn't come from any installed pack's code.
- Observe-only: it never blocks, patches or changes any pack.

<a id="eps-number-controller-shipped"></a>

## EPS Value Controller (shipped)

`EPSNodes → EPS Value Controller`: **every hand-typed value your workflow
uses, kept in one place.** Instead of hunting across a big graph for the steps
here, the CFG there and the sampler somewhere else, you keep them as named rows
on one node and wire each one to where it belongs. The Universal State
Controller can then save and recall the whole set at once — which is the point
of it.

> **Renamed in v1.49.0.** This node was **EPS Number Controller** until it
> learned to hold text. Nothing else changed: saved workflows open as before,
> and searching the node menu for "Number Controller" still finds it.

- **Rows hold text as well as numbers (v1.49.0).** Wire a row into a text
  input (a filename prefix, a prompt) or a dropdown (sampler, scheduler,
  checkpoint) and it becomes a text row, marked `TEXT`. What you type is sent
  exactly as typed.
  - **Wiring a blank row changes nothing.** A row whose value is still `0`
    (named or not), wired into a text input or a dropdown, takes over what
    that input already held, so the workflow runs the same until you type
    something else.
  - **A number is sent as text.** A row holding `30`, wired into a text input,
    sends `"30"`.
  - **You can type text before wiring.** Type `portrait` into an unwired row
    and it is kept as text. That row then refuses a number input (it has no
    number to send) and says so. An on/off input takes it only when the text
    is an on/off answer (`true`, `off`, `yes`, `1`).
  - **A row is one kind.** A row that feeds a number input cannot also feed a
    text input or an on/off input, or the other way round. A wired row also settles on one type
    of input, as number rows always have: several text inputs, or several
    dropdowns, but not a mix of the two. Use another row.
  - **Dropdowns need an exact match.** ComfyUI does not check a value that
    arrives over a wire against the dropdown's list. Some nodes then stop the
    run with an error (a misspelled checkpoint name does); others quietly use
    a different option (KSampler does for a misspelled sampler or scheduler)
    and the run looks fine. To catch it earlier, the box gets a
    red edge, its tooltip lists some of the valid options, and a warning pops
    up once when you leave the box.
  - **One line.** The box is a single line; long text scrolls sideways. Long
    prompts belong in the Prompt Notebook.

- **Several values in one row run every combination.** Separate them with
  commas in a number or dropdown row. With `2.0, 4.0` in `Upscale Factor` and
  `4.0, 6.0, 8.0` in `Creativity`, one click on Run queues six jobs:
  2.0/4.0, 4.0/4.0, 2.0/6.0, 4.0/6.0, 2.0/8.0, 4.0/8.0.
  - **The node says how many first.** The line above the rows reads
    `Runs: 6 (2 × 3)` before you queue anything. Two Value Controllers in one
    workflow multiply each other, and each shows only its own count.
  - **Each combination is its own job.** Its files are saved as soon as it
    finishes, and you can cancel the rest from the queue. An image it saved
    reopens with that run's single values. Several images feeding the
    same step are all run at every combination.
  - **What doesn't change isn't redone.** If the sampler doesn't depend on the
    rows with several values, it runs once and all six upscales use its result.
    All six share one seed, even with the seed set to randomize.
  - **The top row changes fastest.** Put anything slow to switch, such as a
    checkpoint, in the lowest of these rows, so it loads as few times as possible.
  - **Text rows keep their commas.** A prompt like `moody, 35mm` is sent whole.
  - **On/off rows take one value.** `0, 1` is not accepted there.
  - **A comma is not a decimal point.** `2,5` means 2 and then 5.
  - **Only wired, ticked rows count,** and only the Run button does this. An
    API script that sends a list gets the first number, with a warning in the
    server log; a dropdown list is sent whole and will not match an option.
- **Put a row's value in a filename.** In a text row, `{Row Name}` becomes that
  row's value. Wire a row holding `up_{Upscale Factor}_c{Creativity}` into a
  save node's `filename_prefix` and the files are named `up_2.0_c4.0`,
  `up_4.0_c4.0` and so on. An unticked row reads `off`. Braces that don't match
  a row's name are left as they are.

- **The name and the value share the row equally.** Each takes half of the
  width, and both grow as you widen the node.

- **A row is a name and a value.** Type a name (`steps`, `cfg`, `upscale`) so
  the wires are readable and so saved states match up across your PC, Mac and
  the Linux box by name rather than by position. There is always one blank row
  waiting at the bottom, and the node grows as you fill it, up to sixteen.

- **Copy and paste is safe.** When you untick a row, the node remembers which
  sockets it was plugged into so ticking it again can plug them back. That
  memory is stamped with the node that made it, so a pasted copy ignores the
  original's and can never grab its wires. A copy never inherits the memory
  at all: a pasted or Alt-dragged copy starts with none, even when you paste
  it into another workflow where it happens to get the same node number as
  the original. (Save As and Duplicate keep every node's number, so there the
  memory is kept and still plugs the wires back.) The same goes for EPS
  Bypass and for an all-off switcher's unplugged wires. Inside a subgraph
  the memory is also stamped with that subgraph, so pasting a subgraph (which
  renumbers the nodes inside it) never carries the remembered wires over,
  while reloading, Save As, Duplicate and undo keep them. A workflow saved
  before this stamp existed keeps working: the first node to open it takes
  the memory over and stamps it.

- **A socket becomes the right kind of value by itself.** Rows start untyped.
  Plug one into `steps` and it sends a whole number; plug another into `cfg`
  and that one sends a decimal — each row decides for itself. If you typed
  `2.5` into a row and then wire it somewhere that only takes whole numbers, it
  rounds to `3` the way school arithmetic says it should, and the box updates
  so it shows you what it is actually sending. Wires to things that are
  neither numbers nor text — a model, an image — are simply refused.

- **Drive an on/off switch with a 1 or a 0 (v1.7.0).** Wire a row into any true/false
  input — the "use this" toggle on a node, an optional on/off socket — and the
  row becomes an on/off row: a small `BOOL` tag appears and a `true` or `false`
  word shows beside the box, so you can read it at a glance. Type `1` for on and
  `0` for off. If you'd rather type a word, `true`/`false`, `on`/`off` and
  `yes`/`no` work too (in any capitalisation) and turn into 1 or 0; any other
  number counts as on unless it is `0` — the same way a whole-number row rounds a
  fraction. Something that isn't a number or one of those words is ignored, and
  the box goes back to its last good value when you click away. A new row you
  haven't wired yet is still a plain number box, so type your `1` or `0` in it
  as a number, then wire it. **One row is one kind of thing:** a row that feeds
  an on/off input can't also feed a number input, and the other way round — the
  wire won't connect. Use another row. (Whole-number versus
  decimal behaves exactly as it always did — that rule only separates on/off
  from numbers.)
  *Opened on an older EPSNodes?* The workflow loads, but the on/off rows show as
  plain untyped numbers and send `1`/`0` instead of `true`/`false` — fine for an
  ordinary toggle. Open it on a current version and the rows pick their on/off
  type up again from the wires.
- **Switch whole groups on and off (v1.14.0).** Wire an on/off row into an
  [EPS Group Bypass](#eps-group-bypass-shipped)'s `enabled` switch and the row
  turns a whole group on (`1`) or bypasses it (`0`) — the group changes as you
  type, before you run.

- **Untick a row to hand control back.** The checkbox switches a row off, which
  unplugs its wire, and **whatever it was connected to goes back to using its
  own value** — the value that was sitting there all along, untouched. Tick it
  again and the wire goes back exactly where it was. It's the quickest way to
  A/B a number against whatever the node had before, without rewiring anything
  or losing your figure.

- **Saved states include the switches.** Because a row's on/off state lives with
  its number, a Universal State can turn numbers on and off as well as change
  them — and applying that state really does unplug and re-plug the wires, not
  just repaint the ticks.

- **Switching a row off doesn't spawn new ones.** Unticking the empty row at
  the bottom used to add another empty row each time you did it. It now stays
  put — and a row you've actually named or given a number to still keeps its
  place when switched off.
- **Drag it taller for more room.** The node is always tall enough to show every
  row, and you can make it taller. Your chosen height sticks — adding a row or switching workflows
  won't snap it back.

- **Nothing resets when you switch workflows.** Names, numbers, which rows are
  off, and where the off rows were plugged in all survive tabbing away and back
  — and a field you are actively typing in is never overwritten underneath you.

**Nested subgraphs (v1.2.0).** A row wired into a subgraph works like any other
wire, and a Value Controller sitting *inside* a subgraph whose number leaves
through the subgraph's own output now switches that wire off and back on with
its checkbox too (before, the row read off while the number still flowed out).

## EPS Distributor (shipped)

`EPSNodes → EPS Distributor`: the **mirror of EPS Image Switcher**. Where the
Switcher gathers many toggleable inputs into one flow, the Distributor takes
**one value — an image or a text — and fans it out to up to sixteen outputs,
each independently on or off**. Wire the same picture into an upscale branch, a
restyle branch and a straight-to-save branch (or the same prompt into three
CLIP Text Encodes), then turn any of them off from this one node — no
rewiring, no dragging bypass boxes around groups.

- **Images or text, one type per node (v0.75.0).** The input socket starts
  as `any` and becomes `image` or `text` with the first thing you wire — into
  the input or into any output — and every socket on the node takes that type.
  After that, only matching wires connect: a text-carrying Distributor won't
  accept an IMAGE, and vice versa (the usual red-X refusal). Disconnect
  everything and it goes back to `any`. Other kinds of values (MODEL, CLIP,
  VAE, LATENT…) are refused with a short message for now — say the word and
  the list grows. Existing image workflows load and run unchanged. Try
  `examples/eps-test-distributor-text.json` (one prompt, three Preview-as-Text
  branches, nothing to download).

- **Sockets come back when you unplug them.** Wiring the last output reveals a
  spare, and unwiring hides it again — the node grows and shrinks with your
  wiring instead of only ever getting bigger. If you'd rather fix a number of
  sockets, set `Outputs` in the node's properties and it's treated as a
  minimum you always get, whatever you unplug. A socket that's still wired is
  never taken away.

- **A toggle on every output,** plus a tri-state **Toggle All** header (all
  on / all off / a dash for mixed, with a live `enabled/total` count — the
  same control the Switchers have). Click a toggle off and the branch wired
  to that socket is skipped for that queue; the branches on the sockets still
  turned on see the real image and run normally.
- **One run, not many.** This is the important difference from the Switcher.
  The Switcher's fan-out makes the rest of your workflow run *N times*; the
  Distributor's branches are **parallel paths inside a single run**. Use the
  Switcher to iterate over images, the Distributor to route one image several
  ways at once.
- **Skipped, not "sent an empty image."** A disabled branch doesn't execute
  at all — the sampler, upscaler, or save node on it never runs, so you don't
  pay for it and it can't write a file.
- **All off is allowed, and it skips the work too:** turn every output off
  and the queue still succeeds with no error — and nothing *upstream* of the
  node runs either. Put a Distributor at the end of a graph, switch
  everything off, and the sampler feeding it never fires. (With even one
  output still on, the upstream runs normally.)
- **Name your outputs:** double-click an output — the socket or anywhere in
  its row — and give it a real name like `upscale branch`. It's display-only,
  so wires and toggles are unaffected, and clearing the field resets it to
  `out_N`.
- **The outputs grow as you use them,** the same way EPS Image Switcher's inputs do:
  the node starts with three, and wiring the last one reveals another, so
  there is always one spare socket waiting. Sixteen is the ceiling (a
  ComfyUI limit, not a preference — see below).
- **Want fewer?** Right-click the node → Properties → `Outputs` and set the
  number by hand. A socket that still has a wire on it refuses to hide, with the number snapping back
  and a message telling you which one. Only *trailing* sockets are ever added
  or removed, so the wires you already have never shift to a different
  output.
- **Why sixteen and not unlimited?** The Switcher's inputs can grow forever
  because ComfyUI matches inputs by *name*. Outputs are matched by *position*
  in a list the node declares once when ComfyUI starts, so they have to exist
  up front. Sixteen is simply where that list is set; if you need more, say
  so and the number can be raised safely — raising it never disturbs a saved
  workflow.
- An output with nothing wired to it doesn't care either way — leave it on
  or off, it changes nothing.
- Toggle states and the visible-output count save with the workflow and
  survive reload.
- **A resized node now stays the size you dragged it to.** Drag a
  Distributor taller, switch to another open workflow tab and back — it used
  to silently snap back to its default height. It doesn't anymore.

## EPS Bypass (shipped)

`EPSNodes → Utilities → EPS Bypass` *(v0.99.0)*: **a pass-through you can switch
off, so that whatever it feeds behaves as if nothing were connected.** Plug
anything into it — audio, an image, a model, a mask — and wire its output where
the original wire used to go. Switch it off and the wire to the node it feeds
is taken out; switch it on and the wire comes back, to exactly the same place.

The case it was made for: **Load Audio → EPS Bypass → Create Video → Save
Video.** With the Bypass on, the video gets your audio. Switch it off and
Create Video *still runs* — it just makes a silent video, the same as if you'd
never connected any audio. (Create Video's `audio` input is optional, which is
what makes that possible.)

- **Why not just block it?** A node that blocks its output makes ComfyUI skip
  everything that depends on it — the video node too, not just the sound. The
  only way to make the next node run *without* an input is for the wire not to
  be there, so that is what this node does: switching off unplugs it, switching
  on plugs it back.
- **It only works into optional inputs — and says so.** If something it feeds
  needs the input to run (a Save Audio node, say), switching off is **refused**:
  the switch snaps back on and a message names the node, so you never queue a
  run that would fail with "Required input is missing". If several nodes hang
  off it and even one needs the input, none of them are unplugged — a
  half-switched-off node would just skip that one silently.
- **Anything can go through it.** The input starts as `any` and becomes
  `audio`, `image`, `model`… with the first thing you wire; after that only
  matching wires connect. A wire to an input that has its own value (like a
  KSampler's `cfg`) is fine too — switching off hands back that node's own
  number.
- **Several outputs are fine.** Everything the Bypass fed is remembered and
  put back. If something has changed while it was off — a node deleted, an
  input renamed, or you plugged something else into that socket yourself — that
  one is skipped (your own wire is never replaced) and a message says how many
  came back.
- **You can see it's off.** The toggle reads *off — sends nothing* and so does
  the output socket.
- **Wiring something new onto an off Bypass turns it back on** — connecting it
  is taken as meaning it.
- **Saved states include the switch.** The Universal State Controller records
  whether each Bypass is on, and applying a state really unplugs or re-plugs
  the wire, exactly as clicking the toggle does (and the same refusal applies).
- **Survives switching workflows, undo and reload.** Which wires were unplugged
  is kept with the node, so tabbing away and back, undoing, or reopening the
  workflow leaves an off Bypass off and still able to reconnect. Just opening a
  workflow never rewires anything.
- **Copy and paste is safe.** A pasted copy of an off Bypass doesn't remember
  the original's wires, so switching the copy on can't reach into the nodes the
  original was feeding.
- **Works with subgraphs (v1.2.0):** a wire going into a subgraph is switched
  off like any other — it checks the nodes *inside* the subgraph (an optional
  input, or one with its own value, is fine; a required one refuses and the
  message names it, e.g. `Looks › Save Audio (audio)`). A Bypass sitting
  *inside* a subgraph whose output leaves through the subgraph's own output
  works too, checking everything the subgraph feeds outside.
- **Not supported (it refuses rather than lose a wire):** an output wired to a
  legacy Reroute *node* (its input has no name to remember it by). Switching
  off also removes any curved reroute points you added on that wire, so
  switching on reconnects it straight.

## EPS Group Bypass (shipped)

`EPSNodes → Utilities → EPS Group Bypass` *(v1.14.0)*: **an on/off switch for
a whole group of nodes**, which a boolean wire can drive.

- **Pick a group, flip the switch.** The `group` dropdown lists every group in
  the graph the node sits in. Switch `enabled` off and every node inside the
  group is **bypassed** (its inputs pass straight through, like Ctrl+B). Turn
  `mute` on first and switching off **mutes** them instead (they, and
  anything that needs them, don't run, like Ctrl+M). Switch back on and they
  all run again.
- **Drive it from the Value Controller.** Wire an EPS Value Controller row
  into the `enabled` socket (the small dot beside the switch): the row becomes
  an on/off row, `1` is on and `0` is off. The switch greys out and reads
  `enabled ← on` / `enabled ← off`, so you can see what's driving it. The same
  works for the `mute` socket, and for core's Boolean primitive or any node
  with a `value` toggle — through Reroutes and subgraphs too.
- **It happens on the canvas, before you run.** ComfyUI decides which nodes
  are bypassed before a run starts, so a value worked out *during* a run can't
  switch a group in that same run. This node therefore reads the value sitting
  on the canvas at the other end of the wire. Flip the row and the group
  changes straight away — what you see is what runs. If the wire comes from
  something that only has a value once a run happens (a compare or math
  node), the switch reads `enabled ← ? (not readable before the run)` and the
  group is left as it is.
- **Renaming is safe; duplicate names are told apart.** The node remembers
  the group itself, not its title: rename the group and the dropdown follows.
  Two groups with the same title show as `Upscale [#1]` and `Upscale [#2]`.
- **It never switches itself off**, even when it sits inside its own group —
  and neither does the node driving it (the Value Controller), so you can
  always turn the group back on.
- **It only acts when the switch moves.** Bypass or un-bypass a single node
  inside the group by hand and it keeps your setting until the switch next
  changes. Loading, pasting, undoing or switching tabs never rewrites any
  modes — the workflow opens exactly as it was saved. A flip is one undo
  step, together with the Value Controller change that caused it.
- **Changing the group while it's off** switches the old group back on before
  switching the new one off.
- **Saved states include both switches.** The Universal State Controller
  records `enabled` and `mute` (not which group — that's part of the layout).
- **Known limit:** a node you drag *into* the group while it's off isn't
  switched off until the switch next changes. A node belongs to a group when
  its centre is inside it — ComfyUI's own rule.
- **Works the same in both node designs** (classic and Nodes 2.0).

## EPS Splat Placement (shipped)

`EPSNodes → Utilities → EPS Splat Placement` *(v0.100.0)*: **get an image of a
gaussian splat that matches the 3D preview, in the same run.** ComfyUI's own
**Render Splat** node turns a splat into an image, and it can take the camera
from **Save Splat**, **Preview Splat** or **Load 3D** — but on its own the
result can come out as a tiny dot in the middle of the frame.

**Why the dot happens.** The 3D viewer's **Fit to viewer** button (and the
move/rotate/scale handles) don't move the camera — they enlarge and move the
*model*, then frame the camera on the enlarged model. Render Splat gets that
camera, but draws the splat at its original size. On the test rig, Fit to
viewer scaled a splat 15×, and Render Splat alone drew it as a few pixels.

**The wiring:**

1. Your splat → **Save Splat** (as before).
2. Save Splat's `model_3d` → core **Get Splat** → **EPS Splat Placement** → core **Render Splat**'s `splat`.
3. Save Splat's `model_3d_info` → EPS Splat Placement's `model_3d_info`.
4. Save Splat's `camera_info`, `width` and `height` → Render Splat.

EPS Splat Placement applies the viewer's move, rotation and scale to the splat
itself, so Render Splat's camera and the splat agree again. Everything Render
Splat offers still works — turntable `frames`, clay/depth/normal styles,
background, mask.

- **It reads the viewer as it is when you press Run.** Set up the preview the
  way you want it, then run.
- **It's a re-render, not a screenshot.** Render Splat draws on the server, so
  the look can differ slightly from the browser preview (its `sharpen` default
  of 2.0 is crisper than the viewer; 1.0 is closer). Position, size and angle
  match: on the rig, each part of a test splat overlapped the viewer's own
  capture by 85–92%, within 4 pixels of 512.
- **Safe to leave in.** With nothing wired into `model_3d_info`, or a preview
  that hasn't been moved, the splat passes straight through.

## EPS Checkpoint Switcher (shipped)

`EPSNodes → Switchers → EPS Checkpoint Switcher`: a checkbox list of every checkpoint
ComfyUI can see. Tick the ones you want, wire `model`/`clip`/`vae` where a
Load Checkpoint's outputs would go, and one queue runs the rest of the
workflow **once per ticked checkpoint** — each run using that checkpoint's
own model, CLIP, and VAE together, plus a `label` (the filename stem, no
extension) you can
wire into save paths so results land in folders named by model.

- **Ticks travel between Windows and Linux/macOS (v0.71.0).** A selection saved on the other OS still shows the right rows ticked and loads the right files; with the heal setting on, the saved names are rewritten to this machine's spelling on load so a re-save is clean.
- **Why this beats three separate switchers for model testing:** a
  checkpoint's model/CLIP/VAE can never drift out of alignment (they travel
  as a group), there's nothing to wire up per checkpoint, and the label
  gives every run a name.
- **The list is searchable and grouped by folder;** a ticked file that has
  since been deleted shows with a ⚠ so you can untick it. A run skips it,
  shows a message naming it, and carries on with the others; put the file back
  and the next run includes it. The run-count line still counts every tick.
- **Ticking nothing is valid:** the queue succeeds and downstream simply
  doesn't run. If files are ticked but none of them is on this machine, the
  run is refused with a message naming them.
- **Go easy on the count.** Every ticked checkpoint really loads: three or
  four is a sweep; ten is a disk-churning afternoon. ComfyUI unloads between
  runs, but start small.
- Selections save with the workflow and survive reload.

## EPS Resolution (shipped)

- **Scale an image by a factor instead of to a size (v0.101.0).** A new
  `scale_multiplier` box, `0` = off. Set it to `2` and the wired image comes
  out at twice its own size, `0.5` halves it, `1.5` is one and a half — each
  side rounded to whole pixels, resampled with whatever `interpolation` you
  picked. Wire several images and **every one scales from its own size**, so
  a 1000×500 and a 300×300 stay different sizes (`width`/`height` report the
  first one's result). While the multiplier is on and an image is wired, the
  typed width/height, `multiple_of`, `ratio` (and its `custom…` typing box),
  `resize_method`, the preset dropdown with Save/Delete, *copy from image*,
  *rotate* and the drag pad are all
  **greyed out** — they don't apply, and ticked presets no longer fan out
  (one Run, and the Run Multiplier's count says so). Your numbers are kept:
  set the multiplier back to `0` and everything comes back exactly as it
  was. The readout under the pad shows what will actually come out —
  `out 3840 x 2160 (2x)` — or says `out mixed sizes` when a switcher
  upstream feeds differently-sized images, instead of guessing. If a result
  would pass 16384 on either side the Run fails with a message naming the
  image size, the multiplier and the result, rather than clamping quietly.
  - **Negative numbers divide (v1.14.0).** The box now goes down to `-2.0`:
    `-2` halves the image (the same as `0.5`), `-1.5` divides by one and a
    half, mirroring `2` and `1.5` on the way up. The readout shows it as
    `÷2`. `0` is still off.
  - **With no image wired** the multiplier scales the size you typed instead
    (then `multiple_of` rounds it): `1024 × 1024` at `1.3` with
    `multiple_of` 64 gives `1344 × 1344`, and the readout shows
    `1344 x 1344 (1.3x of 1024 x 1024)`. The fields stay editable here.
  - **`original_width`/`original_height` with no image wired** now report
    the size you typed (after the ratio lock, before `multiple_of`
    rounding) instead of `0` — so a pure size-source node tells you both
    what you asked for and what it will emit. A `0` axis still reports `0`.
  - *copy from image* is now greyed out whenever nothing is wired in, rather
    than clickable with a "wire an image first" message; its other two
    messages (image not loaded yet, mixed sizes) are unchanged.
  - Works in both the classic canvas and the new Nodes 2.0 look. Old
    workflows load with the multiplier at `0` and run exactly as before.
- **`multiple_of` now drives the width and height boxes as well.** Set it to
  8 and the little arrows step by 8; type any number and it snaps to the
  nearest multiple as soon as you commit it — while you're still typing, it
  leaves you alone. Change `multiple_of` itself and the current numbers
  re-snap straight away, so the boxes never show a size the run won't
  actually use. If you also have a ratio locked and the two can't both be
  satisfied, the multiple wins and the ratio gives by a few pixels.

- **Type your own ratio, plus `3:4` and `4:3`, a `rotate` button and tidier
  buttons (v1.6.0).** The `ratio` dropdown now also offers `4:3` and `3:4`, and its last
  entry, **`custom…`**, opens a box where you type any ratio you like —
  `21:9`, `2.39:1`, `1.85:1`. Decimals are fine, and `21x9` or `21/9` work too
  (it tidies them to `21:9`). Type something that isn't a ratio and the node
  says so and keeps what you had; Cancel keeps it too. While it's your current
  ratio it also shows in the dropdown next to the presets, and it works
  everywhere a preset ratio does — typing a width or height, the drag pad, *copy from image*,
  size presets, and saved Universal States (a state with `2.39:1` in it
  captures and applies like any other). A ratio the Run can't read is refused
  at Queue time with a message telling you what to type. **`rotate`** sits
  next to *copy from image* and swaps width and height in one click — with a
  ratio locked, the ratio flips too (`16:9` becomes `9:16`, `2.39:1` becomes
  `1:2.39`), and any size preset you had picked un-selects itself like any
  other hand edit. (With a ratio that isn't a whole-number pair, such as
  `2.39:1`, a rotate can land one pixel off, e.g. `1000 x 418` becomes
  `418 x 999`: that is exactly what the Run makes of `418` at `1:2.39`, so
  the panel shows the size you will really get.) **Save** and **Delete** now sit side by side on one row
  (and *copy from image* / *rotate* on another) instead of stacking. Your
  existing workflows load exactly as before.
- **The ratio lock keeps the number you typed (v1.6.0).** Previously, with a ratio
  locked, typing a width could nudge it by a pixel (`1000` at `16:9` became
  `1001`) because the lock re-worked the width from the height it had just
  worked out. It now keeps the field you edit exactly and works out the other
  one, and the panel rounds the same way the Run does, so the size you see is
  the size you get.

`EPSNodes → EPS Resolution`: one image-first node for the everyday
"resize this and tell me the sizes" job — set a target width/height, pick a
mode, and get back the resized image **and** the original, plus both sets of
dimensions. It replaces a resize node + a reroute + a get-image-size node.

- **See what you're resizing FROM:** wire an image in and a second line
  appears under the readout — `in 1920 x 1080 16:9 2.07 MP` — the incoming
  image's own size, ratio and megapixels, in the same format as your target
  above it. It shows up as soon as the image loads (no Run needed), and the
  panel returns to one line if you unplug the input.
- **The size grid:** a full-width square drag pad right on the node — drag
  anywhere and `width`/`height` follow, snapping to `multiple_of` (or 64 when
  it's off). The pad is locked to the node's left and right edges (no wasted
  space beside it), and it's a true square, so a 1:1 target sits on the
  diagonal. **Make it bigger by dragging the node wider** — the square (and the
  node's height) grow to match; narrow the node and it shrinks back. Hold
  **Shift** for a 1:1 square, **Ctrl/Cmd** to keep the aspect ratio the box had
  when you started dragging. The crosshair is drawn only up to the dot — the
  lines don't run past it, so the marked-out rectangle reads as the image
  you're sizing. The typed fields and the grid stay in sync (edit either); a
  one-line readout under the pad shows `W x H` with the ratio (3:2) right next
  to it and the megapixels right-aligned, and right-click Properties offers
  `Grid max` (range) and `Show grid` (hide the pad
  entirely if you only want the numbers).
- **Four resize modes:** `stretch`, `keep aspect (fit)`, `crop to fill`,
  and `pad` (black), with a choice of interpolation. `multiple_of` snaps the
  result to a multiple (e.g. 64) for latent-friendly sizes.
- **Set one axis to `0`** to derive it from the other and the image's aspect.
- **`copy from image`** (since v0.63.0): a button above the size fields (it
  shares a row with `rotate`, which swaps width and height) that
  fills `width`/`height` with the wired image's own pixel size in one click
  — no reading the numbers off the panel and retyping them. If you've
  set `multiple_of`, the copied size is rounded to it straight away, so the
  fields always show the size the Run will use. If the image you wired hasn't
  loaded a preview yet, it says so instead of doing nothing.
- **`height` sits above `width`** (since v0.61.0) so the fields read in the
  same H-before-W order most model cards use. Old workflows load with their
  saved values intact — the values follow the field *names*, not the rows.
- **Resize several images to one size:** wire your first image and an
  `image_2` socket appears; wire that and `image_3` appears, up to
  `image_9`. Every wired image is resized to the same target in one Run,
  each coming out on its own `resized_2` … `resized_9` output (revealed as
  you wire the inputs — sockets and outputs both tidy themselves back up
  when you unplug, but an output that still has a wire on it stays, along
  with the ones below it, so nothing ever re-points to a different image). In this mode `resized_image` still carries the first
  image and `width`/`height` report the shared target; the passthrough and
  original-size outputs are single-image concepts, so anything wired to
  them is skipped cleanly for that Run. With `width` or
  `height` at `0`, the missing axis derives from the **first** wired
  image's aspect and that one target applies to every image. Multi-image
  composes with multi-preset ticks: 3 images x 2 presets = every image at
  every size. With `keep aspect (fit)` every image fits inside the one shared box (a 0 width/height derives that box from the first image), so a wide first image never shrinks the others (v0.68.1).
- **Size presets, shared across machines:** the `preset` dropdown (with
  **Save** and **Delete** side by side right under it, above the pad) saves all five
  fields — width, height, mode, interpolation, `multiple_of` — as a named
  preset. Pick one to apply it; **Shift-click the dropdown to tick
  several**, and one Run then resizes once per preset (2 presets → the same
  image at 2 sizes, like the Prompt Notebook's multi-select). **Edit any
  of the five fields by hand and the preset un-selects itself** (v0.67.1)
  — the dropdown drops back to `(none)` and the numbers you typed are what
  runs; a preset is only ever "applied" while it's showing in the
  dropdown. Presets live
  in one small JSON file in the same shared library folder as the Prompt
  Notebook (local or NAS), so your other machines — and a browser on
  another machine — all see the same list, and edits made anywhere are
  picked up on the next Run. Save with exactly one preset chosen pre-fills
  its name (that's "update"); Delete only lights up with exactly one
  chosen. A preset renamed or deleted elsewhere shows as `name (missing)`
  and **fails the Run with a clear error** naming it — never a silent
  substitute. Don't want presets on a node? Right-click → Properties →
  `Presets` off hides the whole cluster.
- **Outputs:** `resized_image`, `width`, `height` out of the box —
  `width`/`height` report the actual resized dimensions, and with no image
  wired the node still emits your target size, so it doubles as a pure size
  source. The untouched `image` passthrough and `original_width`/
  `original_height` outputs are **hidden by default**: right-click →
  Properties → `Show passthrough image` / `Show original size` to reveal
  them (it won't hide one that's still wired).
- Deliberately thin — pipe `width`/`height` into a heavier resize node for
  anything fancier.

### Ratio lock and seeing through switchers (v0.87.0)

- **Lock to a ratio**: the `ratio` dropdown — `none`, `1:1`, `5:4`, `4:5`,
  `4:3`, `3:4`, `16:9`, `9:16`, or `custom…` to type your own (`21:9`,
  `2.39:1`) — keeps width and height locked together. Edit either and
  the other follows; picking a ratio recalculates height from the current
  width. `multiple_of` still rounds the recalculated side afterward. A lock
  beats a preset or *copy from image* too — width kept, height
  recalculated — and the node tells you when it did, naming both the size
  you picked and the size applied. Locking never un-selects a preset, and
  picking a preset never unlocks the ratio.
  - **Your number stays put (v1.50.0).** Picking a ratio or typing a width
    keeps the width exactly as it was and only moves the height. Typing a
    height keeps it whenever the ratio and `multiple_of` allow; when they
    don't, the box moves to the height the run will actually produce.
    Changing `multiple_of` now leaves both boxes showing the size that runs.
- **See past a switcher**: the incoming-size readout and *copy from image*
  now look through an EPS Switcher, EPS Distributor or Reroute to the real
  loaders. If a switcher has several differently-sized images enabled at
  once, the readout says so (`in mixed: 717x1600, 839x1200`) and *copy from
  image* refuses to guess rather than picking one at random.

**Nested subgraphs (v1.2.0).** The incoming-size readout and *copy from image*
see through subgraphs: they read the real source across a subgraph boundary,
and say so honestly (`mixed`) when copies of a subgraph are fed differently.

## EPS Image Grid (shipped)

- **Copy (Clipspace) always gives you the full-size image.** Right-click →
  Copy (Clipspace) now copies the original at full resolution whether you
  copy from the grid or from the enlarged single-image view. The grid still
  *displays* small thumbnails so it stays fast — that's what used to get
  copied when you grabbed one straight from the grid.

Since v0.69.0 the on-node thumbnails are real downscaled previews served by the pack (disk-cached per frame, keyed by each frame's own timestamp), so a big buffer no longer re-downloads every picture after each run and the canvas draws small images, not full-resolution ones.

`EPSNodes → EPS Image Grid`: a node that **collects images across separate
Runs** into a buffer and then fans them out — wire a loader in, run it a few
times to gather images, then send the whole set through a workflow at once.

- **Skipped runs say so.** If something wired into the grid was blocked
  upstream (for example one image of a list was blocked), ComfyUI skips the
  whole grid for that run. The grid now shows a warning toast naming itself
  ("Skipped this run: something wired into it was blocked upstream, so
  nothing was collected or emitted") instead of silently doing nothing. A
  grid fed by another grid in Collect only mode also toasts, by design. Only runs queued from this browser tab are checked, and a dropped
  connection to the server cancels the check for that run rather than guess.
- **Flow-through, always (in Collect/Emit):** whatever's wired into the node
  continues downstream. **Collect** mode ALSO records it into the buffer
  (only that Run's own image(s) continue downstream — Collect doesn't
  replay the whole buffer). Switch to **Emit** and Run once to send the
  WHOLE buffer downstream instead, with whatever's currently wired appended
  as the final image(s) (10 buffered + 1 wired → 11 runs).
- **Collect only (v0.98.0):** just want to gather a batch without re-running
  the rest of the workflow on every single image? Switch to **Collect
  only** — it records to the buffer exactly like Collect, but nothing goes
  downstream at all: every node past the grid is skipped, silently, no
  error. The node's three output wires (image/width/height) draw DIM while
  this mode is active — a visual cue that everything past them is paused,
  the same idea as unticking a row on the EPS Value Controller, but
  without actually unplugging anything (an image input can't fall back to
  a typed-in value the way a number can). Switch back to Collect or Emit
  and the wires return to normal and downstream runs again.
- **Wire a switcher (or any list of images) straight in:** the grid takes
  the whole list as the images arriving in ONE run. Collect records all of
  them, Emit sends the buffer then all of them, and Emit All sends the
  buffer plus all of them as a single batch (buffer `A` + switcher rows
  `B`, `C` → one batch `A, B, C`, the rest of the workflow runs once).
- **Emit All (v0.104.0):** sends the same images as Emit, but **all at once
  as one batch**, so the rest of the workflow runs once instead of once per
  image. Use it for a node that wants the whole set together, like a video
  combine or a batch edit. `width` and `height` give the batch's size. A
  batch needs one size, so images of another size are resized and
  center-cropped to the first image's size, the same as core's Batch Images,
  and a warning toast says how many changed. A focused frame doesn't narrow
  it: Emit All always means all of them. Use Emit to send just one.
- **Navigable grid:** the collected images show as a clickable thumbnail grid
  right on the node (ComfyUI's own image viewer — click to enlarge, arrow
  through them). **Adding an image keeps you on the full grid** — a new
  arrival (a Collect run, a paste, a drop) shows up as one more thumbnail
  *in* the grid instead of taking over the view, and if you've enlarged one
  image to inspect it, re-running the queue won't yank you back out.
- **Fan-out outputs (Emit mode):** `image`, `width`, `height` — wire them
  downstream in **Emit** mode and the workflow runs once per buffered image,
  plus once more for anything currently wired (10 images → 10 runs, e.g. to
  put a logo on 10 models' shirts). Nothing to send (Collect with nothing
  wired, or Emit with an empty buffer and nothing wired) is skipped cleanly,
  never a crash — and since v0.52.0, when something downstream actually
  consumes a Collect grid in that state you also get a warning toast naming
  the two real fixes (wire an image in, or switch to Emit to send the
  buffer). Runs no longer re-list the whole buffer in the generated
  output panel — only newly collected images show up there.
- **Survives restarts:** the buffer lives on disk (under ComfyUI's output
  folder, keyed to that node), so it's still there after you close and reopen
  ComfyUI. A **Clear** button wipes it; deleting the node abandons it. No cap.
- Each node keeps its own independent buffer, even after copy/paste.
- **Safe to use while it runs (v0.107.0).** Paste, delete, clear or copy images in a grid while a queued
  run is still collecting into it, and nothing is lost. In earlier versions two changes landing
  at the same moment could silently drop one image.
- **Copy/paste:** right-click a collected image → Copy image (to the OS
  clipboard, for Photoshop/etc.) or Copy (Clipspace) (into the mask editor or
  another node). Five ways to ADD images: the **Add images… button** (a
  real file picker — select as many as you want at once); the **Add folder…
  button** (pick a folder and every image in it, subfolders included, is
  added); with the node
  selected, **Ctrl+V**; **right-click → Paste (Clipspace)**; or **drag
  files (or an assets-panel image) straight onto the node** — and yes,
  dragging thirty files as one drop adds all thirty. Every path appends to
  the buffer without losing what's already there.
- **Delete one image without starting over:** right-click any thumbnail →
  **Delete this image**. A stray duplicate no longer means wiping the whole
  buffer — remove just that tile and keep going. (Only the grid's own copy
  is deleted; your original file is untouched.)
- **Built for real batches (20–100 images):** files ingest in
  filename-numeric order (`img2` before `img10`, whatever order your OS
  hands them over); the button shows progress and becomes **Cancel** while
  a batch runs; and when it finishes you get one summary (added / skipped /
  failed) instead of silence. Thumbnails load as compressed previews so a
  big grid stays snappy — Copy image still copies the full-resolution
  original.
  - *Viewing ComfyUI on another machine over plain `http://` (e.g. a Mac
    pointed at a PC's LAN address)?* Browsers block writing an image to the OS
    clipboard outside a "secure context", so **Copy image** can't reach the OS
    clipboard there — it falls back to copying the image's link and opening it
    in a new tab (right-click → Copy Image there for a true copy), and tells
    you so. **Copy (Clipspace)** works everywhere. For real OS image-copy, use
    the ComfyUI desktop app or open ComfyUI via `localhost`/`https`.

- **Focus a frame, emit only it (v0.77.0).** Click a frame in the
  grid to enlarge it — while it's focused, **Emit sends only that one
  image** (the `mode` widget's label says so: "1 focused, emitting only
  it"), and the Run Multiplier counts exactly 1 image for it. Click the ✕ in
  its corner, or press Escape, to go back to the grid and the whole buffer. A focused frame
  that no longer exists (deleted elsewhere, another machine) falls back to
  the full buffer with a logged warning — never a failed queue.
- **The enlarged frame now stays enlarged across a tab switch.** Focus a
  frame, switch to another open workflow tab and back, and it's still that
  one frame — not the whole buffer — so Emit keeps sending just the image
  you focused instead of quietly reverting.
- **…and across undo (v0.105.0).** Focusing a frame is now its own undo
  step, like any other widget change: focus a frame, move a node, press
  Ctrl+Z, and the node move is undone while the frame stays enlarged (one
  more Ctrl+Z undoes the focus itself; Ctrl+Y brings it back). Before,
  the focus was folded into whatever you did next, so undoing that one
  thing also quietly dropped you back to the whole grid — and a run then
  emitted every image instead of the one you had picked. The same fix
  stops ComfyUI's own preview re-render from un-focusing the grid a moment
  after an undo or a tab switch (it used to win the race on a LAN, where
  its full-size image loads land after the grid has restored itself). The
  grid also comes back instantly now instead of after a server round trip.
  Classic node look only — the new node design never draws the canvas
  hooks this runs on.

**Nested subgraphs (v1.2.0).** Image Grid works inside subgraphs: copy/paste
identity collisions, the refresh after a run and the Collect-only wire dimming
all reach across subgraph boundaries.

## EPS Run Multiplier (shipped)

- **An all-off switcher no longer stops the sweep (v0.108.0).** If the
  Image, Model, CLIP, VAE or Checkpoint Switcher feeding one of this node's
  optional inputs has every row off (or nothing ticked), that input now
  counts as not wired: the multiplier runs with the axes it does have (a
  text-only sweep, say) instead of being skipped along with everything
  after it. The run-count readout counts the same way.

- **A switched-off Distributor output counts as zero runs.** Wire one of an
  EPS Distributor's outputs into this node and untick that output: the
  Distributor sends nothing down it, so this node is skipped, and the
  run-count readout now says 0 instead of 1.

- **Dropping a saved image runs first time.** An image saved by EPS Save
  Image carries the exact run that made it, and the workflow inside it is
  trimmed down to just that one run. Its `solo_run` box still names the
  original coordinate from the bigger set, which no longer matches anything
  — so it used to fail on the first queue until you cleared the box by hand.
  Now, when the workflow only has one run in it anyway, that run just goes,
  and with several models or images still in it, the box picks the right one.
  A genuine multi-run set with a mistyped token still refuses, so a typo
  can't quietly produce nothing.

*Renamed from "EPS Cross Sweep" in v0.48.4 (display name only — saved
workflows keep working unchanged, and nodes already placed in an old
workflow keep showing the name they were saved with).*

**One node, up to four axes.** The sweep side
(`model`/`clip`/`label`/`vae`) is **optional**: wire none of it and the
node is a pure image × text multiplier (it fully replaced the old EPS
Cross Product node, removed in v0.50.0). A `pair_mode` switch controls
the pair side: **`multiply`** (the default — the dropdown itself, like
`sweep_mode`, stays hidden until you flip `Show mode options` in
right-click → Properties) crosses every image with every text right on
this node — wire an Image Grid and a multi-select Prompt Notebook straight
in, names riding along per text; **`paired`** runs image/text as
index-aligned pairs you wired elsewhere. With a sweep wired too that's a
genuine three-axis batch — checkpoints × images × prompts from one Run —
and with `sweep_mode: multiply` (also the default) `vae` becomes a fourth
axis crossed against the model axis; `label` is optional as well (no label
wired → folders fall back to `step_01, step_02, …`). **Sweep inputs must
agree on length**:
a length-1 input (one constant VAE for a whole sweep) repeats for every
step, but two fanned sweep lists of different lengths fail the Run with
an error naming them — that's always a miswire, usually a leftover wire
into `label` from something unrelated.

**Know the run count BEFORE an overnight run (v0.59.0).** The node shows
a live **`Runs: N — S sweep steps × P pairs`** line computed from your
graph before you ever queue: switcher ticks, Checkpoint Switcher
selections, Notebook multi-select, Iterator step math, an Image Grid run
through an EPS Resolution (or through a switcher and then a Resolution —
v0.67.1), even chained multipliers — all counted the way ComfyUI will
actually execute them (fanned lists through loaders included). It is honest about limits:
ordinary third-party nodes in the chain (a model enhancer, a CLIP
tweak — anything ComfyUI maps over a list) count through too, since
v0.68.0; only a node that emits a list of its own choosing or a saved
set's file turns the line into **`≥ N`** and names which input is
unknowable; a
wiring that will *fail* the queue (mismatched sweep lengths, an empty
Notebook) paints red with the reason, and a wiring that will silently run
*zero* times says "nothing to run" and names the empty input. Then, the
moment a queue starts, the node announces the **definitive** count as a
toast ("EPS Run Multiplier: 8 runs") — the multiplier executes in the
first seconds, long before samplers, so a wrong number is cancellable
while it's still free. That readout used to creep a little taller every
time you switched to another workflow tab and back and never shrank down
again — fixed; it now only grows when the message actually needs the room.

**Every file names its exact run — and can be re-run alone (v0.67.0).**
Each save path now ends with a short **run token** built from the run's
indices: `m2` = 2nd sweep step, `_v1` = 1st VAE (only when VAEs are
their own axis in `sweep_mode: multiply`), then the pair — `p1`
(paired), `i2_t3` (image 2 × text 3), or `t1` (text-only). A filename
like `lora_0.5/Portrait_m2_i1_t3_00001_.png` identifies its run even
after the file leaves its folders. To **re-run just that one image**,
paste the token (`m2_i1_t3`) into the node's new **`solo_run`** box and
queue: the node emits exactly that single run out of the whole set —
the readout switches to `Solo m2_i1_t3 — 1 of 24 runs` so you can't
forget it's on, and a mistyped token fails the queue immediately with a
real example token to copy (never a silent zero-run "success"). Clear
the box to run the full set again. This is milestone M1 of the
provenance roadmap (`docs/plan/ROADMAP-run-provenance.md`); later milestones
bake per-image workflows so a dropped file loads pre-soloed.

**Both modes default to `multiply` (v0.66.1)** — images × texts crossed,
and the vae axis crossed against the model axis — because that's almost
always what you want; the two mode dropdowns are hidden until you flip
`Show mode options` in right-click → Properties. Set them to
`paired`/`aligned` for the index-aligned cases below. Workflows that
saved an explicit mode keep it; very old saves from before the modes
existed now load as multiply.

**`sweep_mode` — every model × every VAE (v0.57.0).** In `aligned` the
sweep side is one *aligned* set: step 3 runs model 3 with VAE 3 (what an
EPS LoRA Iterator or Checkpoint Switcher emits, where they belong
together). **`sweep_mode: multiply`** — the default since v0.66.1 (reveal
the dropdown via `Show mode options` to pick `aligned`) — treats `vae` as
its own axis instead: a 4-model Model Switcher × a 2-VAE VAE Switcher =
**8 runs**,
model-major (each model loads once and runs both VAEs before the next
model), with folders like `modelname_vae01/`, `modelname_vae02/`.
`model`/`clip`/`label` still travel together as one axis. Guard rail:
wiring more than one VAE from the *same* node as `model` (one Checkpoint
Switcher feeding both) while in multiply mode fails the Run with an
explanation —
those lists are already matched per checkpoint, and crossing them would
pair one checkpoint's model with another's VAE.

`EPSNodes → EPS Run Multiplier`: run a **whole lora sweep across a whole set
of image/prompt pairs** — 11 strengths × 8 pairs = 88 runs, grouped by
strength, each landing in its own folder.

**Model iteration:** wire the [EPS Checkpoint
Switcher](#eps-checkpoint-switcher-shipped)'s `model`/`clip`/`vae`/`label`
into this node's sweep side, and **a multi-select Prompt Notebook's
`text`** (leave `image` unwired for txt2img, or add images — the default
`pair_mode: multiply` crosses them)
on the other — every ticked checkpoint runs against every prompt, each run
with its checkpoint's own VAE, saving into a folder named by checkpoint.
The `vae` output only means something when the sweep side supplies VAEs:
leaving the `vae` input unwired is fine as long as nothing downstream
consumes the `vae` output, but wiring that output somewhere without a VAE
source feeding the input **fails the Run with an error naming the miswire**
(since v0.51.0 — a dead wire that would silently skip part of the graph is
always a mistake; the same rule covers `model`/`clip`/`image`/`label`).


- **WAN high/low sweeps** (since v0.66.0): wire the Model Switcher's
  `models` → `model` and `models_low` → `model_low`, and every run carries
  its high+low pair welded together — `model_low` is never a new axis, so
  run counts (and the readout) don't change. In `sweep_mode: multiply`
  each VAE runs the same high+low pair. Mismatched lengths fail the queue
  naming `model_low`, never a silent wrong pairing.
- **Masks ride with their images** (`mask` input, `mask` output, v0.103.0). Wire the
  Image Switcher's `masks` into `mask` next to `images` → `image`, and
  every run's `mask` output is the mask of that run's image — across
  texts, sweep steps and `solo_run` alike. It never adds runs. Don't run
  the `masks` wire *around* this node: its `image` output is longer than
  the switcher's list (images × texts × steps), and ComfyUI would pair the
  leftover runs with the last mask. Lengths must agree, or be a single mask
  used for every image; `mask` wired without `image`, or the `mask` output
  consumed with nothing wired into `mask`, fails the queue with a message
  that says so. The run-count readout checks the same things before you
  queue.
- **Why you need it:** ComfyUI's own list pairing ZIPS index-by-index —
  two fanned lists into one sampler give you max(11, 8) = 11 runs, not
  11 × 8. This node is the pack's one true multiplier: sweep group ×
  images × texts, each group internally matched.
- **How to wire it:** EPS LoRA Iterator `model`/`clip`/`label` → the same
  inputs here; an image source → `image`, a Notebook's `text`/`name` →
  likewise (the default `pair_mode: multiply` crosses them). Use this node's
  outputs downstream. **Strength-grouped:** all pairs at the first
  strength, then all pairs at the next.
- **Folders for free:** wire `save_prefix` into SaveImage's
  `filename_prefix` and every run lands at
  `output/<base_folder>/<sweep label>/<pair name>_<run token>_00001_.png`
  (e.g. `Portrait_m2_i1_t3_00001_.png`) — one folder per strength, files
  named by prompt entry plus the run token. `base_folder` is a text field
  on the node (nesting with `/` works); the pair name comes from the
  notebook's `name` output, with a clean `pair_01` fallback.
- **Mind the multiplication:** steps × pairs × (loras, in the sweep's
  independent mode). 2 loras × 11 steps × 8 pairs = 176 generations in one
  queue — deliberate-use / overnight territory, exactly as intended. A
  fixed seed repeats across every run, so strength and pair are the only
  variables moving.

**Nested subgraphs (v1.2.0).** The `Runs: N` readout counts sources and chained
multipliers inside subgraphs (and sees outside a subgraph from within one),
refreshes when anything changes in any subgraph, and shows a `≥` floor with a
note when a subgraph used several times gets different counts.

### Broadcast (v1) — stop wiring the same outputs over and over

The Run Multiplier can wire itself into your workflow. Its outputs
(`model`, `clip`, `vae`, `save_prefix`, `run_info`, and `model_low` for WAN
pairs) are the ones you used to drag by hand into every sampler, text
encoder, VAE decode and save node — and again whenever you added another.
**Broadcast** makes those connections for you, as **ordinary, real wires**:
exactly the wires you would have dragged, so everything else keeps working
(the run-count readout, EPS Bypass, Save Image provenance, saving and sharing
the workflow, an API export). **It does nothing until you ask** — an old
workflow loads exactly as it did, and nothing is ever wired by loading,
pasting, undoing or switching tabs.

- **Wire now.** Press **Wire now** on the new 📡 row at the bottom of the
  node (or right-click → *Broadcast: wire now…*). A preview lists every
  connection it would make, grouped by output (`model → KSampler #12`,
  `vae → VAE Decode #20`, `save_prefix → Save Image #22`), plus everything it
  skipped and why. Untick anything you don't want and press **Connect**.
  **One Ctrl+Z undoes the whole batch.** Unticked rows are remembered as
  "leave alone" (you can tick them again later from the same preview).
- **What it will and won't connect.**
  - It only ever fills **empty** inputs. Your own wires always win; it never
    replaces one.
  - `model`, `clip`, `vae` (and `model_low`) go only to **required** inputs of
    that type. An optional input is a deliberate "use it if you want" — and
    nodes that grow a new empty slot for every wire (the Switchers, Compose)
    would otherwise grow forever — so optional inputs are listed as skipped,
    never filled.
  - `save_prefix` goes to any text input named exactly `filename_prefix` (Save
    Image, EPS Save Image, video savers); `run_info` goes to any text input named
    exactly `run_info` (EPS Save Image).
  - It never feeds the multiplier itself or anything **upstream** of it (that
    would be a loop), and never another Run Multiplier's inputs.
  - An output only broadcasts while it is **live**: `vae` needs the
    multiplier's `vae` input wired, `model` needs `model`, and so on. A wire
    from an output with nothing behind it would fail the run (the v0.51.0 check),
    so it is never made.
  - Two multipliers that could feed the same input means **neither does** —
    shown in the preview as a conflict. Switch an output off on one of them
    (⋯ menu) or wire it by hand.
  - **WAN high/low pairs:** with `model_low` wired, `model_low` goes to the
    model input of a node whose **title has the word "low"** in it (any case,
    e.g. *KSampler (low noise)* or *low_noise* — but not *Flow* or *Slow*), and
    `model` skips those. If no node is titled that way it tells you and
    connects nothing — it never guesses which sampler is which. Titles are the
    whole rule, so give your low-noise sampler a title with "low" in it.
- **`text`, `image`, `mask` and `label` — off by default.** These connect only to
  an input with **exactly the same name and type** (a CLIP Text Encode's
  `text` box, an Image Scale's `image`), and only when you turn on **Settings →
  EPSNodes → Run Multiplier → Broadcast: "Run Multiplier broadcast: also
  connect text, image, mask and label to inputs with the same name"**. With it on they
  behave like the others (they appear in the preview and Keep wired feeds
  them). `text` also never feeds a text box whose encoder goes to a sampler's
  `negative` input — a plain CLIP Text Encode names its positive and negative
  boxes the same, so without that guard it would overwrite your negative
  prompt. The guard keeps watching, too: if `text` was wired into a fresh
  encoder (Keep wired does this the moment you add one) and you then wire that
  encoder into a `negative` input, the multiplier takes its text back off with
  a toast and leaves that box alone from then on. The setting is saved per ComfyUI user, so turn it on once on each
  machine; it only changes what gets *proposed* — the wires it makes are
  ordinary wires and behave the same on a machine with it off.
- **Keep wired** (⋯ menu or right-click, off by default, per multiplier). New
  and pasted nodes get wired as you add them — a toast names what was
  connected ("EPS Run Multiplier wired KSampler #31 (model, vae)"). **A wire you
  unplug stays unplugged**; your own wires are never replaced. Only nodes
  added *after* you turned it on are touched (inputs that were already empty
  are **Wire now**'s job), and undo, reload or switching tabs never re-wires
  anything. If you unwire the multiplier's `vae` input, its `vae` broadcast
  wires are paused with a toast (they would fail the run), and they come
  back when you rewire it.
- **Remove broadcast wires** (⋯ menu or right-click) deletes only the wires the
  multiplier made and that still run from it — never yours — and the subgraph
  inputs it added, if nothing else uses them. One Ctrl+Z brings them back.
- **Tucked wires — a clean canvas.** Broadcast wires are real, but a workflow
  with a dozen samplers and savers would be buried in spaghetti, so by default
  they are **tucked**: the wire itself is not drawn. Each input the multiplier
  feeds shows a short stub with a small 📡 instead, so you can still see *which*
  inputs are fed. A tucked wire comes back — drawn like any other wire — when
  you **select the multiplier**, when you **select a node it feeds**, or when you
  right-click empty canvas and choose **Broadcast: show all wires** (a switch for
  this browser session only; it is not saved, and a fresh page tucks again). The
  wires are still there the whole time, so nothing about running, saving, undoing
  or sharing the workflow changes — only what is drawn. Choose **Wires** in the ⋯
  menu: **Tucked** (the default), **Dim** (drawn very faintly, and at full
  strength when you select the multiplier or a node it feeds), or **Normal**
  (exactly as before). It works the same in ComfyUI's classic canvas and in the
  new node design. A tucked wire is not clickable where it used to be. If your
  ComfyUI is ever too different for the hide to install, the wires simply show —
  the canvas gets busy, nothing breaks.
- **Reach — whole workflow or just my group.** In the ⋯ menu, **Reach** decides
  which nodes the multiplier may feed. **Whole workflow** (the default) is what
  broadcast has always done. **Only my group** feeds only nodes inside a *group*
  (a coloured box on the canvas — select nodes and press Ctrl+G) that also
  contains the multiplier, and it is judged by where the middle of each node sits
  — what you see. Put two multipliers in two groups and each one wires only its
  own pipeline, with no "two multipliers" conflict. A node inside a subgraph
  counts if the *subgraph node* sits in the group; a subgraph that is used both
  inside and outside the group is listed as "wire by hand" rather than half-wired.
  If the multiplier is not in a group at all, Wire now says "not inside a group"
  and connects nothing. Changing Reach never removes a wire that already exists
  (use **Remove broadcast wires** for that), and dragging a node into or out of a
  group changes nothing by itself — press **Wire now** to see what the groups now
  allow.
- **Inside subgraphs.** Broadcast reaches targets inside subgraphs, at any depth
  below the multiplier's graph. If a subgraph already has an empty input that
  feeds a valid target, the multiplier simply wires to that input (nothing in
  the subgraph changes). Otherwise it can **add an input** to the subgraph
  (named after the output, e.g. `model`) and wire every copy of the subgraph —
  but only when *every* use of that subgraph in the workflow sits in the
  multiplier's own graph (or in a subgraph it is also feeding); otherwise the
  preview says "subgraph used elsewhere — wire by hand" and does nothing, because
  a copy left without the new input would fail its run. Adding an input to a
  subgraph is never automatic: Keep wired will wire a new copy of a subgraph
  through an input that already exists, but anything that changes a subgraph is
  only done from **Wire now**, behind the preview.
- **If you also have Use Everywhere installed.** The Run Multiplier asks Use
  Everywhere not to feed its optional `model`, `clip`, `vae`, `label` and
  `model_low` inputs (Use Everywhere's documented opt-out), so a broadcaster
  elsewhere can't silently switch the sweep side on at queue time. Our wires
  are real, so Use Everywhere sees them as connected and leaves those inputs
  alone.
- **Limits worth knowing.** The preview and the toasts are the
  record of what was wired; the node keeps a small record of its wires in its
  own properties (`Broadcast`) so it can remove them later. A workflow saved with
  broadcast opens fine on an older EPS — the wires are ordinary wires and the
  record is ignored. If you have a multiplier inside a subgraph that is used
  more than once, the loop check is made for the copy you clicked from.


## EPS Save Image (shipped)

`EPSNodes → EPS Save Image`: a drop-in for the core **Save Image** node —
same `images` + `filename_prefix`, same files, same counter — that bakes
**provenance** into every PNG. Wire **EPS Run Multiplier's `run_info`
output** into its `run_info` input (and `save_prefix` into
`filename_prefix`, as before) and each saved file carries its own copy of
the workflow with `solo_run` **already set to the run that made it**. Drop
the image onto the canvas: the whole workflow loads, the Run Multiplier's
readout reads `Solo m2_i1_t3 — 1 of 24 runs`, and queueing recreates
exactly that one image (the multiplier is found even inside a subgraph).
Leave `run_info` unwired and it behaves exactly like Save Image.

**Preview without saving — no node swap (v1.1.0).** Flip the **preview_only**
switch (the last row on the node: off by default, which saves as always) on
and EPS Save
Image stops writing to your output folder and just shows the images on the
node, exactly like the core **Preview Image** node. Flip it back and it saves
again — same node, same wires, no swapping.
- **Nothing else changes.** Same inputs, same pass-through `images` output,
  and the file names still start from your `filename_prefix` (subfolders and
  the run token included) — with the little `_temp_xxxxx` tag Preview Image
  adds. The workflow is still embedded in the image, so a preview you
  right-click and save, then drop on the canvas, recreates its run just like a
  saved file does.
- **Where previews live.** In ComfyUI's temporary folder, which ComfyUI empties
  every time it starts — they are for looking, not keeping. To keep one, flip
  the switch back off and run again.
- **One switch for every saver.** The switch is part of the Universal State
  Controller's capture, so a "draft" state with previews on and a "final"
  state with previews off flip every EPS Save Image in the workflow at once.
- **Old and new workflows.** A workflow saved before this switch existed loads
  with it on **save** — nothing about your existing graphs changes. A workflow
  saved with the switch on still opens on an older EPSNodes, which just ignores
  the switch and saves as before.

**Formats — png, exr, avif; bit depth; color space (v1.5.0).** The **format** row (right
under `preview_only`) picks what kind of file gets written. Leave it on **png**
and nothing changes: the same files, byte for byte, as before — every older
workflow opens on it. The other choices come from the core **Save Image
(Advanced)** node, built right in:

| format | what it is | bit depth | input color space |
|--------|------------|-----------|-------------------|
| **png** (default) | what you always had | 8-bit (default), or 16-bit | sRGB |
| **exr** | 32-bit float, for compositing and grading | 32-bit float | sRGB, linear, or HDR (HLG) |
| **avif** | small, high-quality files; HDR-capable | 8-bit, or 10-bit | sRGB, HDR (HLG), or HDR PQ |

- **Under *Show advanced inputs*:** `bit_depth`, `input_color_space` and
  `avif_crf` (AVIF quality: **lower = better and bigger**, 18 is a good
  everyday value). Leave `bit_depth` on **auto** and you get png 8-bit, exr
  32-bit float, avif 8-bit (10-bit when the input is HDR). In the older
  "classic" canvas view those rows may simply stay visible all the time.
- **Input color space says what your pixels *are*** — it does not convert them.
  Ordinary pictures are **sRGB**. Pick **linear** for renderer/compositor output
  that is already linear light (exr only). An exr is always written as linear
  light, so sRGB or HDR (HLG) pictures are converted on the way out; linear is
  written untouched. For anything else, change the pixels first with core's
  *Convert Image Color Space* node.
- **A choice the format doesn't have is refused when you press Queue**, with the
  valid choices in the message (for example "bit_depth '8-bit' isn't available
  for exr -- valid for exr: auto, 32-bit float") — so an overnight batch is
  rejected immediately instead of failing on its first image.
- **AVIF needs a newer ComfyUI** (about 0.35 or later, with the AV1 encoder that
  ships with it). On an older ComfyUI the node says so before it runs — "your
  ComfyUI doesn't have this encoder yet; update ComfyUI or pick png 8-bit" — and
  never quietly saves a different format. 16-bit png and exr need ComfyUI 0.28 or
  later; both are standard in anything recent.
- **The workflow still travels with every file.** Drop a **png** or an **avif**
  on the canvas and the whole workflow loads, soloed to that run, exactly as
  above. **An exr cannot be dropped** — ComfyUI's current frontend can't read a
  workflow out of an exr — but the workflow, prompt and run record *are* inside
  the file's header (attributes named `workflow`, `prompt`, `eps_run`) for tools
  that read them. If you want to recreate a run from a file by dropping it, keep
  a png or avif of it.
- **Preview only always shows a plain png**, whatever format you picked — nothing
  is saved, and a format your ComfyUI can't write never stops a preview.
- **File names** are the same as ever (`name_00001_.png`, `name_00002_.exr`,
  `name_00003_.avif` …); the counter just keeps going across formats.
- **One switch for every saver.** The four rows are part of the Universal State
  Controller's capture, so a "draft" state that previews and a "final" state that
  saves an exr can flip every EPS Save Image at once.

**Recreate one image — exactly (v0.72.0).** Beyond the solo, EPS Save Image
now pins the **Prompt Notebook text** and the **Apply LoRA Set rows** at
save time into each file's workflow. Drop the image, queue — you get that
one image back byte-for-byte, even if you have since rewritten the prompt
or re-tuned the set. Pinned nodes show a **📌 Pinned — captured from
image** badge with the OLD values readable right on the node, say whether
they still match the current library or differ, and one click **Unpin**
puts you back on the live library.
- **Existing images** (saved through the core Save Image since v0.67.0, so
  their names carry the run token): dropping one still helps — the pack
  reads the token off the file name and, when the loaded workflow has one
  Run Multiplier with an empty `solo_run`, fills it in with a toast (with
  several multipliers it tells you the token to paste instead of guessing).
  Images from before the token update have no per-run identity and load
  the full workflow as always.
- **Caveat:** the file must keep its PNG metadata (re-encoding, stripping
  or converting to JPEG loses it), and the filename fallback needs the name
  intact. The image also carries the Prompt Notebook text and Apply LoRA Set rows as they were (M3 pinning, v0.72.0) — the nodes show them pinned with a drift badge and an Unpin button.
- **Turn the image output off (`image_output`, v0.102.0):** switch it off and the
  node still saves and shows the images, but whatever is wired to its
  `images` output — and everything after that — is skipped instead of run,
  with no error; the wire goes grey while it's off. Handy for saving a
  batch without re-running an upscale or a video pass downstream. Switch
  it back on and the wire comes back to life.

**Nested subgraphs (v1.2.0).** A Prompt Notebook, an Apply LoRA Set or the Run
Multiplier inside a subgraph (at any depth) is pinned and soloed in the saved
image like one at the top level. Dropping an older image whose file name carries
the run token also finds the multiplier inside a subgraph.

## EPS Frame Saver (shipped)

- **Upload a video from the computer you're sitting at.** Click **Upload…**
  (or drag a video onto the node) to send a file from *your* machine — say,
  a Mac driving a ComfyUI PC over the network — into ComfyUI. Browse only
  shows the ComfyUI machine's own folders, so from another computer this is
  the way in. You get a progress bar and a Cancel, and the video then
  previews, scrubs and runs exactly like one from the ComfyUI machine. It
  also appears in core's own Load Video list.
- **Big videos and the upload limit.** ComfyUI refuses uploads over 100 MB
  unless you raise its limit. The node reads your server's actual limit and
  warns before a too-large upload even starts. On ComfyUI Desktop, raise it
  in **Settings → Server-Config → Network → Maximum Upload Size** and
  restart; from a command line, use `--max-upload-size <MB>`. Use that field,
  not Desktop's free-text “Server launch” box — mistyped flags there have
  stopped Desktop from starting.

`EPSNodes → EPS Frame Saver`: load a video and pull a single frame out of it
as an image.

- **Point at a video by path** — click **Browse…** to pick a file (nothing is
  copied; it reads your file in place, NAS included). Host-machine only, like
  the other pickers. **Or paste a path:** copy a video file's path (Finder's
  "Copy as Pathname" / Explorer's "Copy as path"), select the node, and press
  **Ctrl/Cmd+V** — it loads that video. (Quotes and `file://` wrappers are
  handled; pasting into a text field still pastes normally.)
- **Or wire a video in (v0.60.0):** the optional `video` input takes any
  `VIDEO` output already in your workflow — and the wire wins over the
  browsed path. Wire from a **Load Video** node and the scrubber works
  exactly as for a browsed file (including from another machine's browser —
  those files live in ComfyUI's input folder, which is already shared).
  Wire from anything else (Video Slice, a generated video) and the preview
  honestly says the video arrives when the workflow runs — type the frame
  number instead; a number past the end clamps to the last frame, and a
  Video Slice's trim is respected (frame 0 is the slice's first frame).
- **Scrub to the frame you want:** the node shows the video with a transport
  strip — **jump to start**, **−5**, **−1**, **play/pause**, **+1**, **+5** —
  plus a frame-number box and a live **Frame X / N** counter (total frames
  included). **Hold** any of the step buttons and it keeps moving through the
  timeline instead of making you click repeatedly; it stops the moment you
  release, slide off the button, or switch away from the window.
- **Typing a frame number while the video plays no longer gets overwritten.**
  Click into the frame box and start typing a jump-to frame — playback used
  to stomp your keystrokes several times a second; now it waits until you're
  done.
- **The video's size is on the preview.** As soon as a video is picked, its
  pixel size (for example `1920 × 1080`) shows in the top-right corner of the
  preview, so you can read it without running anything. It is the same size
  the `width` and `height` outputs give. A video wired in from a node other
  than Load Video only exists once the workflow runs, so it shows no size
  until then.
- **A wired Load Video is followed.** Pick a different file in a Load Video
  that is wired into the Frame Saver and the preview, the frame count and the
  size switch to the new file straight away. Before v0.110.26 they kept
  showing the old file until you re-wired, although Run already used the new
  one.
- **Outputs** `image`, `width`, `height` for the selected frame. The on-screen
  preview is best-effort (browser video seeking isn't always frame-perfect);
  the frame extracted on Run is exact (decoded server-side with PyAV).
- Common codecs (H.264 mp4, webm) play and scrub smoothly; an exotic codec the
  browser can't decode still extracts correctly on Run, it just won't preview.

**Nested subgraphs (v1.2.0).** The Frame Saver follows its `video` wire across
subgraph boundaries, so a Load Video inside (or outside) a subgraph still
previews.

## The library folder

Everything lives in one folder — `*.md` prompt notebooks (`loras.md` is
just the default one), `sets/*.json` (saved lora states),
`resolution_presets.json` (saved size presets), `lora_picker.json` (the
LoRA Picker's favorites and recents), and `lora_sets_layout.json` (the
State Controller's groups and order) — configured
in **Settings → EPSNodes → Library folder** (server-side, so every
browser sees the same value). Point it at a shared/NAS path to use the same
library from multiple machines. This pack's HTTP routes (library browse/
read/write, the checkpoint-list, size-preset, LoRA-picker and list-flags
feeds, plus the image-grid and frame-saver helpers) carry no auth layer
of their own, so exposing ComfyUI beyond localhost (`--listen`) exposes them
too — the same trust model as ComfyUI's own routes. Details:
[docs/FORMAT.md §1](docs/FORMAT.md) (layout) and [§2](docs/FORMAT.md)
(security posture).


## Library on a NAS

Pointing the library at a network share works (it's the design center),
and since v0.74.0 it stays responsive when the share is slow: the server
never waits on the share while serving other requests, a notebook that
hasn't changed re-loads with a single stat instead of a full read (and the
panel paints instantly from what it last showed while it checks), and the
State Controller's 15-second sets poll costs one stat instead of re-reading
every state file. What to expect: a state saved from another machine
through EPSNodes shows up on the next poll; a state file you hand-edit in
place on the share shows within 30 seconds; an unmounted share makes the
affected panel report the folder as unreachable instead of freezing
ComfyUI. The State Controller shows where your states live, with Browse… (pick the Library folder for that machine) and Open folder buttons on the machine running ComfyUI. **To share states,
groups, favorites and presets between computers, point every machine's
Settings → EPSNodes → Library folder at the same share** — notebooks can
also point at absolute share paths per node, which is why they may already
look "shared" while states are not.

## Sharing workflows between machines

ComfyUI lists subfoldered models with the saving machine's path separator
— `styles\film_grain.safetensors` on Windows, `styles/film_grain.safetensors`
on Linux/macOS — so a workflow saved on one and opened on the other shows
every model as missing and the queue rejects it. Since v0.71.0 EPSNodes
heals this on load: for every model/file combo (core Load Checkpoint /
UNET / CLIP / VAE / LoRA / ControlNet / upscale loaders, Load Image
folders, third-party loaders) a saved value that is missing here but
matches **exactly one** local file once `\`/`/` are normalized is
re-pointed at that file, and one toast reports how many were healed. It
never guesses (zero or several candidates are left alone), never changes
case, and fires for workflow loads, image/JSON drops, templates, undo/redo
and paste. Toggle it in **Settings → EPSNodes → Workflows → Heal model
paths across operating systems on load** (on by default; the setting is
per server, so set it on each machine). The pack's own LoRA nodes already
store forward-slash names and resolve either way; the Checkpoint
Switcher's ticks travel the same way. Keep the folder layout under each
machine's `models/` mirrored and the chore is gone — a model that truly
lives somewhere else on the other machine stays red for you to re-pick.

## Versioning

Backend and frontend each carry the pack version and it is shown in
**Settings → EPSNodes**; a mismatch means you pulled an update but
haven't restarted the server (or need a hard refresh). Every push bumps the
version and is tagged.

## License

MIT — see [LICENSE](LICENSE).
