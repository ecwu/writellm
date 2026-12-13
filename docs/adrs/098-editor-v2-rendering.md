# ADR 098: Isolated compilation and PDF publication for Editor V2

Status: Proposed, 2026-12-12. Compiler execution remains prohibited in the product pending acceptance and platform qualification.

Scope: [PRD](../prds/editor-v2.md), [source authority](097-editor-v2-manuscript.md) and [review](099-editor-v2-workflow.md).

## Decision under review

Compile only application-assembled V2 snapshots in an isolated local process. Publish the exact PDF the author reviewed.
If a platform cannot enforce isolation, disable compilation there. Keep source recovery available without a compiler.

## Context

[Offline experiments](../audits/2026-12-12-editor-v2-latex.md) demonstrated cold compilation with a local bundle.
[Desktop experiments](../audits/2026-12-12-editor-v2-desktop.md) covered synthetic documents on macOS arm64 in a hidden window.
Missing glyphs and unresolved references can return success. A file limit left partial output. The strict read policy stopped the system loader.
These results support a prototype. They do not qualify a production sandbox or any installer.

## Proposed decision

Use a pinned Tectonic executable, a signed local resource bundle and one application-owned ctexart profile.
Pin fonts, packages, engine and profile together. Support offline provisioning. Never discover tools through PATH, fetch missing packages during compilation or silently change engines.
Keep XeLaTeX as the compatibility baseline. Treat SyncTeX as a separately reviewed executable or library.
Tested versions belong in the studies. Release versions require a dependency, license, signature and inventory review.

### Narrow exceptions

| Existing decision | V2 scope if accepted |
| --- | --- |
| [ADR 030](030-xelatex-publication-profile.md) | Allow only the approved local compiler for assembled V2 snapshots. Generate a main file and section files. Keep the V1 single-file converter, escaping and compiler prohibition. |
| [ADR 070](070-stable-bibliographic-reference-workflow.md) | Limit the exception to TeX compilation. Keep application-formatted references, verified metadata exports and evidence rules. No BibTeX or Biber execution. |
| [ADR 031](031-main-owned-chromium-pdf-publication.md) | V2 publishes the approved preview bytes. V1 keeps Chromium. Both retain Main preflight, inventory, staging and atomic publication. |
| [ADR 032](032-session-bound-manuscript-import-staging.md), [033](033-isolated-inert-latex-import.md), [034](034-contained-latex-project-import.md) | No exception. Import plans remain inert and session-bound. Never compile an imported tree, preamble, archive or original file. After user confirmation, assemble only validated fragments and registered resources in new staging. |
| [ADR 001](001-cp19.5-boundaries.md), [011](011-security-boundary-remediation.md) | Add only a disposable compilation and mapping process boundary. No new durable job, general worker permission, arbitrary file capability or shell tool. |

### Snapshot and lifecycle

1. Main captures accepted revisions, outline, references, style, locale, assets, template, options and toolchain under the existing barrier.
   Apply only the requested proposal or submitted draft to this immutable copy. Never include unrelated drafts.
2. Bind the request to the active project session and a unique generation. Include the proposal or draft identity, base and generation when applicable.
3. Hash the exact assembled source, ordered assets, references, rendering options and toolchain versions.
   Keep session, base revision and request generation outside the reusable digest. A cache hit never authorizes a write.
4. Serialize compilation per project. Coalesce obsolete requests. Run outside transactions. For a cache miss, compile the whole document. Skip empty outlines.
5. Cap passes, runtime, memory, process count, output bytes and file count. Require convergence. Stop on errors, revocation or cancellation.
6. Require a successful exit and inspect the final TeX log even after success.
   Validate expected regular files, sizes, digests and PDF readability. Reject missing glyphs, assets, unresolved references and unstable numbering. Report overflow as a warning.
7. Publish the result only to the matching live request. Drop late results. Revoke handles and clean private directories on close, cancellation and restart.

Keep PDF bytes, their digest and the input digest in a bounded project cache. Exclude cached files from backups.
Bind sanitized location maps to their revision and fragment IDs. Rebuild stale maps even when the PDF bytes still match.
After an authorized commit, Main binds the PDF to the resulting revision only if all render inputs still match.
If the approved PDF is missing or corrupt, rebuild and show the new preview before PDF export. Never substitute a stale PDF.
The source package contains a controlled main file, sections, figures, references and a toolchain manifest with offline instructions.
Exclude private maps, credentials, drafts, comments from review threads and Agent history.

### Trust boundary

Treat manual input, generated source, imported fragments and compiler outputs as untrusted. Validate supported syntax and registered resources before assembly.
Reject arbitrary file commands, macro definitions, user preambles, external loads and shell escape. Syntax filtering alone cannot isolate TeX.
Main provides immutable inputs and verified runtime resources. Allow only necessary system loader resources. Give each run a fresh private writable directory.
Deny other project data, user files, inherited credentials, network access, user startup files and unapproved processes.
Require operating-system enforcement and process-tree cleanup. Parse bounded logs and SyncTeX inside isolation. Reject paths outside the snapshot inventory.
Use shared diagnostics with safe counts, hashes, error codes and durations. Keep original errors under protected logging rules. Never forward raw compiler output.

Use [ADR 091](091-issue-19-endpoint-authority-and-compatibility.md) for typed, sender-authorized, session-bound endpoints.
Give the Renderer a revocable read-only preview handle. Do not copy entire PDFs through IPC as the experiment did.
Use PDF.js with a local Worker, packed character maps, a canvas and selectable text. Disable document scripts, attachments and automatic external actions.
Render visible pages and their neighbors. Release old tasks and canvases. Replace the visible page only after its successor is ready.

## Alternatives and migration

The XeLaTeX comparison reused auxiliary files. It does not establish a general speed advantage.
Prefer Tectonic for controlled offline distribution. Revisit this choice if required templates fail or resource licenses prevent distribution.
Chromium and KaTeX cannot guarantee the same page layout. Remote compilation adds manuscript transfer and service availability requirements.
No V1 export or preset changes. Keep caches disposable. If a resource fails verification, block compilation and keep source recovery available.

## Verification and release

Run [PRD scenarios V2-02, V2-04, V2-06 and V2-07](../prds/editor-v2.md#首版端到端验收清单).
Meet the [PRD acceptance targets](../prds/editor-v2.md#验收预算与发布证据). Test cold offline runs, resource corruption, limits, cancellation, stale completions and final-log classification.
Test signed resource provenance, license notices, isolation and recovery in each packaged platform build. Include dense multilingual templates and a compatible external rebuild.
Compare the approved PDF digest with the exported file. A stale map, truncated output or missing final log fails its respective validation.
If the compiler is unavailable, label recovered source as unverified. Never claim that it passed publication preflight.
