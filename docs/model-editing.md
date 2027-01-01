---
id: rimeoptics-model-editing
type: module-design
title: Current native model editing and portable resource contracts
status: active
parent: rimeoptics-architecture
covers:
  - src/main/workspace.ts
  - src/main/model-editor.ts
  - src/main/native-edit.ts
  - src/main/project-store.ts
  - src/main/project-resources.ts
  - src/main/portable-project.ts
  - src/renderer/model-editor.tsx
  - src/renderer/pose-projection.ts
  - src/shared/model-editor.ts
---
# Current native model editing and resource contracts

This documents implemented boundaries, not completion of the full product design.
Engine evidence is the installed PyPI Engine 0.19.0 public `project update --help`,
`schema project`, `capabilities`, and public `os_optics.local.project_ops` docstring.
No upstream private schema implementation is copied.

## Transactions and preservation

Renderer sends an allowlisted intent, never arbitrary operations, file paths or
addresses. Main issues actual `project check` and `project update --expect-hash
--require-check` commands. Every edit must pass a whole-document lossless semantic
comparison and a real inverse Engine update before publishing. Newly inserted
observation aperture zero-offset defaults are accounted for explicitly. Unknown
fields remain inspectable/saveable byte-for-byte; if Engine rejects or rewrites
them, editing is refused, not silently lossy. Undo/redo restores the exact saved
bytes; external disk changes refuse writes. Failed updates retain task diagnostics.

## Supported editing

- SURFACE_SEQUENCE: radius, local vertex Z, circular clear radius, conic; existing
  material references by gap; even-asphere A4–A18 (1–8 decimal coefficients).
- Scalar geometry/material edits require explicit edit-all or direct-instance
  clone choice. Compound children cannot be isolated by the direct clone option.
  Asphere/structural edits currently require explicit edit-all; user list is shown.
- Insert a plane inside an existing gap at its axial midpoint, splitting that
  medium unchanged. Circular clear aperture only, maximum 16 surfaces. Delete a
  surface, never the only surface; interior deletion requires equal adjacent media.
  Engine requires S1..Sn relabelling. Preview discloses this; detected external
  surface-ID references refuse relabelling rather than retargeting them. Full
  Engine solid checks may refuse midpoint planes intersecting curved surfaces.
- Catalog detachment copies native physics/materials/coatings through actual
  `model-from-catalog`; release mismatch refuses. Detached part is not orderable.
- Single-line existing source wavelength/power, observation XYZ/aperture dimensions,
  existing system aperture value/entrance-pupil Z/primary wavelength.
- Source/observation creation copies a selected existing native entity with a new
  explicit ID, then allows supported scalar edits. Removal uses registered ops.
  No references/targets/configurations are silently cascaded. Order-changing or
  otherwise non-invertible removals refuse. No from-scratch arbitrary source wizard.

## Configuration selection

Base edits remain refused whenever configurations exist. Explicit selector resolves
selected source_models, observation_poses, component_poses and system_aperture over
base values for display and editing. Main independently resolves and validates.
Supported configuration edits create/update only that selected configuration block
using registered `set_value` stable-ID addressing; full inverse is Engine-verified.
Base components/models/observations and other configurations must remain identical.

Engine ProjectConfigurationV1 has **no geometry/material, observation aperture,
entity creation/removal, or general field-table overlay**. Those edits are explicitly
read-only in configuration mode. Configuration component XYZ is available in the
model/settings panel; old base pose table is still refused by main. No invented
field-angle table: fields can be represented by native source poses, with selected
configuration XYZ support, but quaternion/field-angle and polychromatic spectral-line
editing are not implemented. Source creation/removal in a configured project refuses.

## Resource import and Save As

Main OS file selection plus explicit copy consent maps selected bytes to an existing
native relative file_name/SHA-256 identity (FILE patterns and hashed subpixel files).
Import can repair missing/corrupt bytes only when the declared hash matches; it does
not rebind arbitrary new content or change native JSON. Different-hash replacement
needs a future supported native resource-reference transaction. References, hashes,
size limits, case aliases, Windows reserved names, links and path escapes are checked.

Save As copies only referenced resources, never a directory scan; existing different
resource bytes refuse. Sidecar binds exact native SHA-256 and relative resource
identities. Opening a sidecar-bearing JSON validates it before activating the project.
Final-save failure removes newly copied resources and restores the previous sidecar.
This is application-level rollback, not a multi-file filesystem crash transaction;
empty created directories may remain. Resource replacement is atomic and separate
from design undo. Existing resource bytes are not deleted by undo/redo.

## Portable directory export/import

`Export portable` publishes a NEW standalone directory by staged-directory rename:
`project.rimeoptics.json`, exact `design/project.json`, referenced resources under
`design/`, and bounded run `metadata.json`/`commands.json` copies under `runs/<uuid>/`.
Manifest lists byte lengths/SHA-256. No overwrite/merge, symlinks, traversal or unsafe
relative mappings. Native bytes and file-name mappings are unchanged. Explicit copy
consent warns that commands/metadata can contain local paths. Export is not redaction.

`Import portable` validates format/version, bounded manifest entries, hashes, native
input and all declared resources before opening its native JSON in place. It does
not execute package content or restore run IDs into the current-session run registry.
Results, arbitrary task artifacts, environment locks and replay launchers are NOT
included; this is a design/resource package plus run metadata, not a certified
reproducible run archive. Hashes provide consistency, not authenticity. Normal
JSON+sidecars remains the active editing format, not the proposed full revision DB.

## Verification

67 Vitest tests passed, including installed Engine configurations (source/observation/
component overrides), asphere, insertion/deletion, source/observation lifecycle,
unknown-field refusal and exact byte undo. Filesystem tests cover package native byte
preservation, resource matching, malformed portable paths/hashes and rollback after
injected final-save failure. Typecheck/build passed. Native desktop smoke passed
with expanded narrow bridge; existing desktop smoke does not yet exercise new
configuration/package dialogs interactively. Full product/science acceptance remains
separate.

A Save As sidecar is maintained transactionally across native edits and undo/redo
when the exact resource identities remain unchanged and every referenced resource
still verifies. A reference change or invalid resource set is refused while a sidecar
is present; this prevents a project-byte hash update from blessing unapproved external
resource changes. A manifest write failure restores both the previous native bytes
and previous manifest, and does not advance undo/redo state. The existing sidecar binding is validated
before any native write, so an invalid sidecar cannot be silently refreshed. If
filesystem failures also prevent rollback, both restorations are attempted and an
explicit incomplete-rollback error is reported rather than hiding recovery failure.

The rc_d8306611 regressions exercise resource-bearing Save As through trusted
Engine replacement, save, fresh-store reopen and manifest validation after each
undo/redo. Filesystem rename injection covers manifest failure before and after
publication for edit/undo/redo, exact native/sidecar rollback and unchanged history
contents, plus incomplete-recovery reporting. Declared-hash changes, external
resource corruption and sidecar hash tampering cannot refresh the manifest.
Full typecheck, all 67 tests, production build and native desktop smoke passed;
the desktop smoke still does not interactively exercise resource-bearing dialogs.
