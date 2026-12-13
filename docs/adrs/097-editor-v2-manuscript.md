# ADR 097: Editor V2 manuscript authority and conversion

Status: Proposed, 2026-12-12. No current rule changes until acceptance.

Scope: [Editor V2 PRD](../prds/editor-v2.md), [compilation](098-editor-v2-rendering.md) and [editing](099-editor-v2-workflow.md).

## Decision under review

Use one authoritative section history per project. A V2 conversion creates an independent project and leaves V1 writable.
Reject any design that needs two writable body formats or rewrites old revision hashes.

## Context

The [architecture](../architecture.md#blocknote-source-of-truth) gives BlockNote JSON authority over each section body. Markdown loses structure during interchange.
[Migration 0038](../../src/main/project/migrations/0038-native-block-math-diagram-schema-v5.ts) requires a JSON array and limits the content schema to versions 1 through 5.
A raw TeX string cannot satisfy this contract. The publication converter also escapes content and reports losses. It cannot round-trip source edits.

## Proposed decision

Select one manuscript format per project. Existing projects default to V1. Only explicit creation or conversion selects V2.
Main must reject unsupported formats and inconsistent manifest, database and revision versions before opening a writable session.
Use the normal project compatibility gate to prevent older clients from writing V2. Prove refusal with an older client before release.

Keep one authoritative revision chain in `.writellm/project.sqlite`. Extend the revision schema with a distinct version for ordered LaTeX fragments.
Each fragment contains a stable ID and exact UTF-8 source with LF endings. Concatenation preserves whitespace, comments and supported syntax.
Keep titles and order in the outline. Main generates section headings once. Main assigns IDs and preserves unambiguous identities across edits.
Visual wrapping preserves identity. Ambiguous splits or merges allocate new IDs and retain unresolved comment anchors.
Normalize only line endings before comparing source. Preserve TeX whitespace and comments.
If the source matches, keep the revision and fragment IDs. Otherwise, hash the versioned payload deterministically.

Keep [ADR 089](089-section-write-authority.md) as the sole shared revision writer. Add format-specific validation, asset extraction, counts and serialization before its writes.
A syntax tree, searchable text, position maps, materialized TeX files and PDFs are rebuildable. Never read a changed mirror as an edit.
Only rebuildable search data belongs in `index.sqlite`. Store no absolute paths in project records.

A draft is recoverable work outside the accepted revision chain. Persist its section, base revision, generation, content and digest in the project database.
Protect bases required by drafts, pending proposals and Undo from pruning. Protect referenced assets until their last retained dependency expires.
Backups include drafts. Search, publication and default Agent context exclude them. [ADR 007](007-managed-project-version-history.md) still governs explicit checkpoints. Draft saves create no Git commits.

## Compatibility and exceptions

| Existing decision | V2 scope if accepted |
| --- | --- |
| [ADR 057](057-native-inline-math.md), [060](060-native-block-math-and-application-owned-diagram.md), [066](066-agent-table-authoring-and-publication.md) | Their BlockNote encodings and block operations stay in V1. V2 stores math and bounded rectangular tables as source. Keep structural limits and validation. Report lossy conversions of diagrams, spans and unsupported formatting. |
| [ADR 027](027-figure-semantics-and-schema-v3.md), [028](028-manuscript-asset-workspace-and-safe-deletion.md) | Preserve figure identity, captions, alternative text and deletion protection. Resolve only registered asset IDs. Generate package paths from verified bytes. |
| [ADR 020](020-configurable-citation-presentation.md), [070](070-stable-bibliographic-reference-workflow.md) | Preserve project citation keys, cluster boundaries, locators, readable legacy references and evidence rules. Resolve supported citation commands through Main. Never infer keys from numbers or titles. Use the same formatter snapshot for PDF and source export. |
| [ADR 021](021-manuscript-find-and-offset-source-map.md), [022](022-safe-manuscript-wide-replacement.md) | Map search results back to exact revision ranges. V2 initially offers only local source replacement in a draft. Disable manuscript-wide Replace until the full preview and atomicity rules hold. |
| [ADR 036](036-independent-project-clone.md), [037](037-bounded-project-template-catalog.md) | Ordinary Save As preserves its copy policy. Format conversion is a separate command. Project templates gain no executable TeX authority. |

## Alternatives

Keeping BlockNote and projecting LaTeX preserves V1 tools but loses user source edits on regeneration.
Two writable representations require conflict resolution after every edit. A writable external folder bypasses revision, approval and recovery checks.

## Migration and recovery

A schema upgrade enables the format. Only an explicit conversion changes the manuscript representation in a new project.
Use a reviewed forward migration under [ADR 087](087-native-sql-and-schema-contract.md). Never edit earlier migrations.
Back up first. Preserve original V1 payloads, hashes, revision IDs and parent links. Test constraints, foreign keys, restoration and interrupted migration.
Update every reader, including materialization repair, history, counts, indexing, export, backup and clone. Fail closed on unknown versions.

For conversion, capture a verified source snapshot after the authorized flush. Build a new project in private sibling staging with a fresh project identity.
Copy the current outline, accepted text, Brief, Writing Rules, managed references, project knowledge and required assets. Preserve evidence links through an explicit ID map.
Carry comment threads with their messages. Preserve unresolved threads for relinking. Leave old revisions, conversations, pending proposals, live work and Git history in V1.
Never resume external jobs in the copy. If required source material is incomplete, block conversion and identify the dependency.
Compare counts, ordering, asset hashes, citation targets and losses. Require explicit acceptance of each permitted loss.
Publish only after compilation, database integrity and inventory checks pass. Use a create-only atomic rename.
Cancellation removes staging. Recovery reopens the original or restores a verified backup. No reverse synchronization or schema downgrade occurs.

## Verification

Use [PRD scenarios V2-01, V2-03, V2-07 and V2-08](../prds/editor-v2.md#首版端到端验收清单).

| Exercise | Required result |
| --- | --- |
| Upgrade and reopen V1, then attempt an incompatible open | V1 payloads and hashes remain unchanged. Unsupported readers refuse writes before opening a session. |
| Save an incomplete draft, restore a backup and rebuild missing mirrors | The draft survives. Search and export still use the accepted revision. No-op edits preserve IDs. |
| Delete an asset or remap a comment during an edit | Retained dependencies prevent deletion. Ambiguous comments remain available for relinking. |
| Interrupt conversion before publication, then retry | No partial project appears. The completed copy edits independently. Ordinary Save As preserves its original behavior. |

Update the accepted architecture before implementing this proposal.
