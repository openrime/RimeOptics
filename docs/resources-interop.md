---
id: rimeoptics-resources-interop
type: module-design
status: active
title: Resource library and prescription interoperability contract
parent: rimeoptics-architecture
references: [rimeoptics-upstream, rimeoptics-model-editing]
---

## Responsibility

## Boundary

## Installed identity and discovery

The actual application `.runtime` is synced from official PyPI hashed wheels:
Engine 0.19.0, Kit 0.10.0, Lens 0.4.0, LC 0.3.0. Engine/Kit roots remain
explicit exact pins. The supplied legacy test fixture is not modified; its
explicit fixture-only doctor still checks Engine/Kit. LC installation is not an
LC modeling UI or numerical adapter certification.

Installed `python -I -m os_optics_lens` and `os_optics_kit` help was executed,
including search/inspect/project/fields, cases, import-prescription and export
zmx/manufacturing. Fixed upstream Lens RETRIEVAL and Kit case-format snapshots
were consulted. Runtime uses wheel bundled corpus/index, not checkout rebuilding.
Inherited OS_OPTICS_* selectors are removed alongside OPENSCI/Python/uv selectors.

## Renderer/main boundary

Resources exposes one discriminated, exact-key IPC schema with bounded criteria,
IDs, opaque session preview tokens and export format/configuration selection.
Renderer cannot send filesystem paths, package roots, command names or arbitrary
CLI options. Main owns OS file/directory dialogs, isolated argument-array commands,
staging and publication. Normal sender/frame/URL and global busy checks apply.
No script, case workflow, verify, pattern-generation or arbitrary launcher executes.

## Search, preview and new project

Discovery displays actual facets and typed fact descriptions. Search supports up
to eight actual `--filter FACET=VALUE` and eight `--where FACT OP VALUE` clauses,
20 candidates and full bounded evidence. With criteria it uses specification mode;
without criteria starting_point browsing. MATCH and UNCONFIRMED are retained.
Discovery filtering is not proof; missing evidence stays UNCONFIRMED, never zero.
Upstream evaluates the criteria together on one candidate configuration. Inspect
receives that candidate configuration, while project handoff copies the complete
native project (all configurations), never a fabricated flattened selection.

Search results expose one explicit “Inspect & preview native project” action per candidate. Search, case and audited-import previews share one native JSON / metrics-and-evidence / source-and-notices viewer; complete native JSON is directly readable in the window and SHA-256 is visible. Preview tokens remain main-owned and are validated by renderer only for expected envelope shape. A user can save an exact native JSON copy plus its immutable notices sidecar (without switching the active project), or separately request explicit consent and a new destination to copy/open it as the active project. Busy, cancellation, malformed preview, bridge errors and copied/opened state are displayed inline; new searches clear stale candidates/previews. Lens inspect includes metrics, evidence, source, original record and applicable record-specific attribution + exact referenced notice texts. Native `project --revision --out` bytes must match inspect's SHA-256. Kit uses actual cases
list/show/copy; native hash must match the case index. CASE.md, native parameters,
case evidence text files and installed Kit license are previewed/preserved. Scripts
may exist in private Kit copy staging but are not executed or published.

Copy requires explicit main-process confirmation and a native Save dialog for a
NEW JSON filename. The active file is never overwritten; existing destinations or
sidecars refuse. Fully written same-volume stage files are exclusively hard-linked
into the new notices + JSON paths, with application rollback on failure, before
store activation. Saving a preview JSON copy publishes JSON before notices; on failure its rollback compares bigint device/inode identities against retained staging links before removing a destination. Missing or externally replaced paths are left untouched; unavailable identity fails closed by retaining the destination. The identity check is not an OS-level conditional unlink and does not provide protection against a hostile replacement between the check and unlink. This is not crash-atomic multi-file publication; filesystem hard
link support is required. Failed previews/copies do not mutate the active store.
Native FILE references are not auto-generated/repaired; missing case patterns must
be separately imported by the existing declared-resource/hash workflow.

## Format import and export

OS-selected ZMX/SEQ/LEN (8 MiB regular file) is copied into private staging, then
actual Kit `import-prescription --audit --unknown-glass refuse` runs. Missing
reader audit, unsupported prescriptions, unknown glasses and CLI failures refuse.
Successful reader warnings/approximations are displayed in full before explicit
accept-and-copy consent. No silent glass substitution or automatic activation.
The audit, source name/hash and provenance are retained in the origin sidecar.

Export chooses a NEW directory via OS dialog and an optional native configuration.
Kit `export zmx` writes its coaxial subset and surface-table.json; Kit `export
manufacturing` provides native manufacturing JSON/CSV/Markdown with missing-field
loss entries. Neither is a commercial CODE V/OpticStudio compatibility claim.
Exports snapshot exact loaded native bytes, preserve loss-log.json, source notices
and input SHA-256. REFUSED output contains evidence, never an invented ZMX.
Directories are staged then renamed as one publication. Active project is unchanged.
Manufacturing tolerances/specification authoring is not provided; unspecified facts
remain missing in the actual Kit audit.

## Provenance persistence

Adjacent `<project>.notices.json` is an immutable origin envelope: original native
SHA-256 and evidence, plus SHA-256 of the payload. Hashes are consistency checks,
not authenticity or rights certification. Later edits do not relabel the origin
hash as the current project hash. Open validates any present envelope. Save As
carries exact notice bytes and refuses conflicting destination notices; portable
export includes the sidecar as a manifest-hashed design file. This adds provenance
without changing scientific native files or resource identity schemas.

## Actual coverage and remaining boundaries

69 Vitest tests passed, including actual `.runtime` four-package doctor, bundled
index discovery/search, Lens revision/hash handoff + attribution, Kit case copy,
notices Save As/portable preservation, actual ZMX import/export/reimport audits,
unknown-glass refusal and non-coaxial export refusal. Typecheck and production
build passed (existing ineffective dynamic-import warnings remain).

Native Electron smoke passed at `2026-12-30T18-10-04-915Z`: real visible Resources
page discovery/search/inspect, explicit new-project copy and notices origin hash,
plus existing model/science/theme/security workflows. OS dialogs were harness
stubbed, not native-widget tested. Evidence lives in
`.thinkrail/context/_gui-smoke/2026-12-30T18-10-04-915Z/` and integration records in
`.thinkrail/context/_interop-validation/`. No final acceptance claim.

Not exhaustively covered: all 2,803 records, multi-configuration numeric baselines,
SEQ/LEN examples, every unsupported commercial construct, manufacturing numerical
validation, fault-injected notices publication, packaging/signing, native dialog
widgets, LC physics/UI. Preview tokens are capped to twelve in memory; private
staging/audit files persist under runtime/interop for diagnostics (no cleanup UI).
Search pagination, arbitrary JSON search requests and auto-executed examples are
intentionally not exposed by this bounded UI. Packaging must include the runtime
lock/tool resources; notices travel with projects/packages, not a directory scan.
