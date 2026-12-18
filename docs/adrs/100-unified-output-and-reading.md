# ADR 100: Unified Export, Section Copy, and Reading Surface

Status: Accepted, 2026-12-18.

Scope: Amends [ADR 030](030-xelatex-publication-profile.md), [ADR 031](031-main-owned-chromium-pdf-publication.md), [ADR 083](083-tabbed-docking-workbench.md), [ADR 084](084-macos-native-menu.md), [ADR 098](098-editor-v2-rendering.md), and [ADR 099](099-editor-v2-workflow.md).

## Decision

1. **One unified Export entry**: Replace the six separate export menu items and bottom-bar section export actions with one `Export…` command (`CommandOrControl+Shift+E`) across the macOS native menu, Windows/Linux Menubar, and V2 `Manuscript` toolbar.
   - V2 projects expose two deliverables inside the Export Dialog: **PDF** (exact approved compiled preview bytes) and **LaTeX Project** (ZIP archive or local folder, readable section/figure filenames, Overleaf-ready direct-compile mode with attached `references.bib`, optional submission `\cite{key}` mode, and optional single-file `main.tex` merge).
   - V1 projects expose **PDF**, **Word (.docx)**, and **Markdown (.md)** inside the same Export Dialog. Retire Native JSON and Pandoc citation package exports from the UI and menus.
2. **Project-level Manuscript Layout**: Remove the global Publication Presets CRUD UI from Settings. Store one bounded, project-local `ManuscriptLayout` (`pageSize`, `margins` preset, `includeTableOfContents`, `includeReferences`) in `.writellm/project.sqlite` (`project_meta`, migration `0055`). This layout drives both V2 TeX assembly/rendering and V1/V2 exports, and is editable directly in the Export Dialog and V2 layout controls. Existing `app.sqlite` preset tables remain untouched for backward compatibility.
3. **Retire the standalone `Preview` content tab**: Remove `Preview` from the Dockview content tabs, Activity Rail, and Layout menu in both V1 and V2. Saved layouts referencing `preview` are filtered cleanly on load without invalidating the remaining layout.
   - Replace Preview's read-only copy role with one-click **Section Copy** in the Outline panel, V1 section editor header, and V2 `Manuscript` view / Source drawer, plus direct `Copy all` controls inside the Brief dialog and Outline panel.
   - For V2 projects when no compiled PDF is available (such as platforms without a qualified local compiler), render a **Lightweight Reading View** inside the `Manuscript` tab using the validated TeX subset, KaTeX, resolved citations, and registered local assets. Label it explicitly as a non-TeX draft reading view; it never satisfies compiler preflight or unlocks PDF export.

## Context

The previous surface accumulated six flat export commands in the `Project` menu, duplicate section export actions, an orphaned global Publication Presets CRUD editor ignored by Editor V2, and a separate Markdown `Preview` tab containing a legacy nested sidebar. As WriteLLM shifts to LaTeX-first authoring under Editor V2, authors need a low-friction path from reading and copying sections to exporting either a verified PDF or an Overleaf/journal-ready LaTeX project.

## Implementation requirements

### Unified export and V2 LaTeX deliverables

- Keep Main-owned save/folder dialogs, create-only staging, atomic publication, session authorization, and revocation across every export path.
- Never include uncommitted drafts, pending Agent proposals, review comments, Agent history, or private SyncTeX maps in any export.
- When exporting V2 LaTeX:
  - Derive deterministic, traversal-safe filenames: `sections/01-<slug>.tex` and `figures/fig-01-<shortHash>.<ext>`.
  - Include `title`/`author` from the project Brief when non-empty, `geometry` margins and `a4paper`/`letterpaper` from `ManuscriptLayout`, optional `\tableofcontents`, and optional references.
  - Generate `references.bib` strictly from verified CSL metadata stored in `project.sqlite` (ADR 070); omit missing fields rather than fabricating them, and never execute BibTeX or Biber inside WriteLLM.
  - Support both **Direct-compile (default)** (pre-formatted inline citations + `references.tex` + optional `references.bib`) and **Submission (`\cite`)** (native `\cite{key}` + `references.bib` + `\bibliography{references}`), plus an optional **Single-file `main.tex`** merge.
  - Record SHA-256 inventory and honest verification status (`verified: true | false`) in `manifest.json` and `README.txt`.
- Folder export uses create-only staging inside the selected parent directory and atomic rename; it fails closed if the target path already exists.

### Project-level Manuscript Layout

- Add migration `0055-manuscript-layout` adding `manuscript_layout_json` to `project_meta` with a strict check and default (`A4`, `standard` 25mm margins, `includeTableOfContents: false`, `includeReferences: true`).
- Include `ManuscriptLayout` in V2 assembly input digests so layout changes invalidate stale PDF caches and keep live preview and exported LaTeX identical.
- Validate layout updates through typed, session-authorized IPC endpoints under ADR 091.

### Section Copy and V2 Lightweight Reading View

- Section copy reads accepted/saved manuscript state (or explicitly labels draft copy when invoked from an active V2 source draft) and writes to the clipboard with explicit status and error reporting.
- The V2 Lightweight Reading View renders strictly parsed V2 fragments (`parseTex`) with KaTeX math, formatted citations, and session-authorized `writellm-asset:` figures—never raw HTML injection and never unvalidated TeX execution.
- Selecting text in the Lightweight Reading View maps back to verified fragment offsets in Main before handing a passage to the Agent (preserving ADR 099).
- The Lightweight Reading View never produces an approved PDF digest and never enables `Export PDF`.

## Alternatives and migration

- Keeping a slimmed V1 Preview tab was considered; retiring it completely eliminates a duplicate surface while direct section/Brief/Outline copy and the V2 `Manuscript` reading view cover all real workflows.
- Keeping global Publication Presets in Settings was considered; moving four essential options to project-level `project_meta` makes layout portable with the project and directly coupled to V2 rendering.
- Migration `0055` is forward-only and additive; existing V1 and V2 projects receive default layout settings automatically, and legacy `workbenchLayout` entries with `preview` are ignored safely on restore.

## Verification

- Static gate (`check:fast`): Biome, error-handling guard, and Node/Renderer/E2E typechecks.
- Focused Electron unit/integration tests: migration `0055` + full migration suite, `assembly`, `bibtex`, `rendering-source`, `rendering`, `application-menu`, `content-tabs`, `tex-reading-projection`, `ReadingView`, `Manuscript`, and `UnifiedExportDialog`.
- Real Windows Electron E2E (`e2e/editor-v2.spec.ts`): verify unified `Export…` entry, absence of `Preview` tab, V2 Lightweight Reading View when compiler is unavailable, section copy, layout updates, and V2 LaTeX export.
