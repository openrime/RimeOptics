---
id: rimeoptics-resources-interop
type: module-design
status: active
title: Resource library and prescription interoperability contract
parent: rimeoptics-architecture
references: [rimeoptics-upstream, rimeoptics-model-editing]
covers:
  - src/main/interop.ts
  - src/main/resource-notices.ts
  - src/renderer/resource-panel.tsx
  - src/renderer/resource-preview.tsx
  - src/shared/interop.ts
  - src/renderer/interop-modulator-view.tsx
---

## Responsibility

管理 RimeOptics 对应用私有运行时内离线镜头处方库（`os-optics-lens`，含最多 10 份处方并排对比 `compareLenses`）与可复现工程案例库（`os-optics-kit cases`）的只读发现、多维检索、含即时真比例 2D 光学剖面（`2D optical layout`）的安全暂存预览及带归属存证（`.notices.json`）的新项目落地，并提供带审计与损失日志的顺序处方及 CSV 表面表导入（`.zmx` / `.seq` / `.len` / `csv-surface-table/1` `.csv`）、受限子集导出（`zmx` / `manufacturing` / `tolerance-report`）、外部科学计算包联用目录（`os-optics interop list/show --json`）与空间光调制器档案目录（`os-optics-kit modulator profiles/profile`）。

## Boundary

Renderer 仅传递受严格键模式约束的筛选条件与不透明预览令牌，绝不传递本地路径或命令行参数；未知玻璃牌号强制拒收（`--unknown-glass refuse`），索引缺失证据严格保留 `UNCONFIRMED` 语义（绝不折算为零），且所有导入导出均不覆盖当前已打开的活动项目文件，也不做第三方商业光学软件的兼容性认证宣称。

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

Discovery auto-loads on opening Resources and remains persisted in workspace state across tab switches. Lens search combines read-only SQLite keyword matching (record ID, title, patent/source metadata, attribution corpus and bilingual optical synonyms), visual facet dropdowns, numeric range filters (`first_order.effective_focal_length_mm`, `aperture.entrance_pupil_f_number`, `first_order.total_track_mm`, `first_order.back_focal_length_mm`, `spectrum.primary_wavelength_nm`, `image_format.image_circle_diameter_mm`), target focal-length proximity ranking (`starting_point`), sort preferences, cursor pagination, and an optional advanced drawer accepting up to eight `FACET=VALUE` and eight `FACT OP VALUE` clauses (normalizing comparison symbols like `<=`/`>=` and common field aliases like `efl`, `f_number`, `ttl`, `bfl`). `UNCONFIRMED` outcomes are excluded by default so sparse indexed fields return only verified `MATCH` candidates, with an explicit toggle to include `UNCONFIRMED`. Missing evidence stays `UNCONFIRMED`, never zero. Upstream evaluates criteria together on one candidate configuration; project handoff copies the complete native project (all configurations), and multi-configuration `project run` / `results` resolve `configurations/<id>/` outputs. Package version and license metadata are resolved dynamically via `importlib.metadata` rather than hardcoded version paths. Candidates and Kit cases can be pinned to the right-side AI Agent context dock without mutating the active project.

Search results expose one explicit “Inspect & preview native project” action per candidate. Search, case and audited-import previews share one 2D optical layout / native JSON / metrics-and-evidence / source-and-notices viewer: valid `opensci.project` optical designs render an instant true-scale 2D Prototype Layout cross-section (and Multi-Config stack for zoom prescriptions) without requiring file copy or full Engine trace, while complete native JSON remains directly readable (collapsed by default in `JsonFold`) and SHA-256 is visible. Preview tokens remain main-owned and are validated by renderer only for expected envelope shape. A user can save an exact native JSON copy plus its immutable notices sidecar (without switching the active project), or separately request explicit consent and a new destination to copy/open it as the active project. Busy, cancellation, malformed preview, bridge errors and copied/opened state are displayed inline; new searches clear stale candidates/previews. Lens inspect includes metrics, evidence, source, original record and applicable record-specific attribution + exact referenced notice texts. Native `project --revision --out` bytes must match inspect's SHA-256. Kit uses actual cases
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
loss entries; `export tolerance-report` exports completed Monte Carlo tolerance
studies (`os-optics-kit export tolerance-report` for declared target studies, or
audited `tolerance-report.json`/`.md`/`samples.csv`/`tolerance-histogram.svg`/`loss-log.json`
for `sensor-mtf` studies, bound to the current project's `inputSha256`). None is a commercial CODE V/OpticStudio compatibility claim.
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
