<p align="left">
  <img src="docs/images/rimeoptics-icon.png" alt="RimeOptics icon" width="256" height="256" />
</p>

# RimeOptics desktop workbench

A local-first agentic optical design and physical simulation workbench based on opensci-optics.com.

<p align="center">
  <img src="docs/images/screenshots-00.jpg" alt="RimeOptics screenshots-00" width="800" />
  <img src="docs/images/screenshots-01.jpg" alt="RimeOptics screenshots-01" width="800" />
</p>

Windows-first Electron + React + TypeScript workspace around the native `opensci.project` 2.0 format. Uses actual `os-optics project example`, `project check`, `project update` and `project run` subprocesses, not simulated results.

## Current implementation and acceptance boundary

The first implemented loop is **pose-only**, not the whole product: native JSON create/open → absolute component XYZ edit with Engine-validated inverse → save/backup → real calculation and task evidence. Native JSON plus adjacent `.rimeoptics/tasks/<uuid>/` is implemented; the directory-project manifest in [the architecture proposal](docs/architecture-design.md) is not.

Continue **all designed functionality toward one final acceptance**; this verified loop is not a stop or completion claim. Optimization, four-component updates/rollback, richer editing, analyses, command workflows and the remaining design stay pending, not cancelled. CODE V constraints have been cancelled. Technical drafts remain draft; see [docs](docs/README.md).

Latest recorded Windows native Electron smoke: `2026-12-30T15-33-41-980Z`, `passed: true`, no recorded failures. It covers real create/run, L2 pose edit/backup/re-run, stale-result clearing, byte-exact unknown-JSON saves and both themes. Evidence: `.thinkrail/context/_gui-smoke/2026-12-30T15-33-41-980Z/result.json` and `events.json`. Native OS dialogs were stubbed; packaged deployment, DPI/accessibility, full numerical acceptance and pending capabilities are not certified.

## Common commands (Windows / PowerShell)

Use Node.js 22.12+ (supported LTS recommended) from the repository root:

```powershell
npm ci                         # Install the locked Node/Electron dependencies
npm run dev                    # Debug/development desktop app (hot reload + DevTools)
npm run typecheck              # TypeScript checks only
npm test                       # Vitest unit/integration suite
npm run test:shell             # Source Electron shell, isolation and theme smoke (no Python runtime)
npm run test:dev-style         # Vite development CSS/CSP loading and reload in Electron
npm run test:desktop           # Full source Electron + private Python/real Engine workflow
npm run build                  # Production-optimized app files; does not create an EXE
npm run preview                # Preview the built Electron app locally
npm run dist:win               # Build Windows x64 portable executable
```

### Where are the outputs?

- `npm run dev` launches the **debug version directly**. It is not a standalone executable; use the running Electron window and its DevTools. Stop with `Ctrl+C` in the terminal.
- `npm run build` writes compiled app files to `out/main`, `out/preload`, and `out/renderer`. These are not directly runnable as a Windows EXE.
- `npm run dist:win` writes the portable Windows executable under `release/` (configured artifact name `RimeOptics-0.1.0-win-x64-portable.exe`). Packaging/runtime relocation still needs release acceptance; do not treat a successful source build as a verified distributable.

Browser-only preview cannot access the desktop bridge. Integration outputs remain in `.thinkrail/context/_mvp-validation/`.

### Native Electron GUI smoke test

With the private `.runtime` already prepared, run on a Windows desktop:

```sh
npm ci
npm run test:desktop
```

`test:desktop` builds/typechecks, then uses Playwright's `_electron.launch` with the installed Electron executable and this app root. No Playwright browser download is required. If Electron's executable is missing because npm install scripts were disabled, run `node node_modules/electron/install.js` first. On a host whose downloads require an HTTP proxy, Electron's installer also needs `ELECTRON_GET_USE_PROXY=1`, `GLOBAL_AGENT_HTTP_PROXY` and `GLOBAL_AGENT_HTTPS_PROXY` set to the host's proxy URL.

The test requires a working display and `.runtime/venv/Scripts/python.exe`; it fails explicitly if these are unavailable. It removes inherited `ELECTRON_RUN_AS_NODE`, renderer URL and development-runtime overrides, uses an isolated Electron profile, and exercises the real private Engine without installing a runtime. Native save/open dialogs are stubbed only in the test harness through Electron main-process evaluation; product IPC/security is unchanged. The OS dialog widgets themselves are not tested.

Coverage: visible window and sandbox/context-isolation/Node restrictions; narrow frozen preload bridge; environment check; UI creation of `beam_expander`; real calculation, persisted snapshots/commands/report and manifest/GLB content and SHA-256 hashes; L2 X edit to 153 mm and original backup; fresh calculation; stale-result clearing after edit/open; source view and byte-exact Save/Save As of unknown JSON with BOM, CRLF and a high-precision decimal; light/dark rendering; renderer console errors, page errors and crashes. Operations and the whole test have bounded timeouts, and Electron is closed in `finally`.

Finished screenshots are `.thinkrail/context/screenshots/desktop-<timestamp>-light.png` and `desktop-<timestamp>-dark.png`. Timestamped `.thinkrail/context/_gui-smoke/` runs retain `result.json`, `events.json`, isolated profile, project files, task reports/CLI logs and artifacts; failed runs also attempt a diagnostic screenshot. This test uses Node's test runner and a `.desktop.ts` filename, so `npm test` continues to run only the Vitest suite. Validated with a real Windows Electron window and the prepared `.runtime`; this does not cover packaged installation or native dialog interaction.

## GitHub Actions CI and desktop releases

[CI](.github/workflows/ci.yml) runs on pull requests and pushes to `main`, using Windows and Node.js 22. It installs locked npm dependencies, bootstraps official uv, prepares and validates a fresh app-private Python/Engine environment, runs the Vitest suite, builds/typechecks, and checks the sandboxed Electron shell, themes, language switching/persistence, and development CSS loading. Legacy fixture-specific tests still skip when their separate fixture is absent; this CI is not full numerical acceptance.

[Desktop Release](.github/workflows/desktop-release.yml) uses commit-suffixed tags: `release-YYYYMMDD-abcdef` (UTC date plus the commit's first six SHA characters). Manually dispatch the workflow from `main` without inputs to build and release the latest `main` commit automatically, or push an existing matching `release-YYYYMMDD-abcdef` tag. The six-character prefix must identify exactly one commit reachable from `main`, and any existing tag must point to that commit; ambiguous or mismatched releases fail closed. The Windows x64 EXE and SHA-256 artifact include the package version and release suffix. Actions creates the matching `release-YYYYMMDD-abcdef` tag when absent and publishes a **GitHub Release** with the portable executable and SHA-256 checksum without mutating existing releases.

The application package includes official uv, runtime dependency locks, licenses and examples. **Python, Python packages and the optical catalog are not preinstalled.** Put the application in a writable directory, then explicitly prepare its private environment from the Environment page; initial setup requires network access. This is not a complete offline distribution. The EXE is currently unsigned.

## Environment

Open **Environment → Check environment**. Runtime follows the **software directory**, never Electron userData: development uses `process.cwd()/.runtime`; packaged apps use `runtime` beside the application executable. Python installations, uv cache and environment are private under that root. An unwritable software directory is an actionable error: move/install the software somewhere writable or grant access. No silent fallback is used. Setup is always user-initiated.

Run `npm run runtime:bootstrap` on Windows x64 to download official uv **0.14.0** into ignored `resources/tools/uv.exe`. The script uses normal verified HTTPS, verifies ZIP SHA-256 `4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f` **before** PowerShell `Expand-Archive`, checks executable identity, and retrieves MIT/Apache licenses from the official release source tag. Downloads/provenance remain project-local. Development prefers this app-relative tool; `.thinkrail/context/_tools/uv-bin/uv.exe` is only a legacy fallback when it is absent. To explicitly reuse the existing test fixture without installing over it, set `RIMEOPTICS_DEV_RUNTIME` to the absolute `.thinkrail/context/_py-runtime` path before `npm run dev`. Packaged apps ignore this override. Integration tests explicitly select this fixture and skip if unavailable.

For deployment, supply official uv at `resources/tools/uv.exe` (`process.resourcesPath/tools/uv.exe`; non-Windows: `tools/uv`) and copy both `resources/runtime/requirements.in` and `resources/runtime/requirements.lock` to the packaged resources' `runtime/` directory. There is no installer configuration yet; these are required packaging inputs, not embedded interpreter binaries. Bootstrap supplies uv licenses and checksum provenance alongside the executable; redistribution review/signing remain packaging responsibilities. Missing uv or lock is an error, never a PATH fallback.

Setup runs managed Python 3.12 installation with `--no-bin --no-registry` (no global executable/registry modification), then `uv pip sync --require-hashes --only-binary=:all:` against the bundled transitive lock from official PyPI. The lock was generated with official uv `pip compile --generate-hashes --universal --python-version 3.12 --index-url https://pypi.org/simple` from exact roots `os-optics==0.19.0`, `os-optics-kit==0.10.0`, `os-optics-lens==0.4.0`, and `os-optics-lc==0.3.0`. It pins package artifacts, not the CPython patch download or upstream catalog. Setup validates doctor and package versions and records setup logs/resolved versions. All Python CLI and metadata calls use isolated `-I`; inherited Python import and uv/pip configuration overrides are removed. Explicit project creation initializes the official optical catalog under `.runtime/catalog` (release: `runtime/catalog`); environment checks and calculations do not silently sync. The catalog store is fixed app-relatively and automatic checks/updates are disabled (`OPENSCI_CATALOG_CHECK_INTERVAL=0`); inherited upstream catalog configuration is removed. This pins location/policy, not catalog content or release.

### Actual fresh setup acceptance

After bootstrap, with **no existing `.runtime` directory**, run `npm run runtime:validate`. This opt-in TypeScript runner imports the actual Engine and Workspace, installs managed Python with `--no-bin --no-registry`, syncs the hashed wheel-only lock, checks doctor/package identities, initializes the app-relative catalog, creates a beam expander and runs it once. It refuses an existing runtime rather than deleting/reusing it and ignores fixture overrides. Project/task evidence, setup/doctor records and artifact hashes go to `.thinkrail/context/_fresh-runtime-validation/<timestamp>/`; no user project or supplied fixture is used. Another fresh attempt requires explicitly moving the previous `.runtime` aside.

Validated on Windows x64: uv 0.14.0, managed CPython 3.12.16, Engine 0.19.0 and Kit 0.10.0; actual fresh setup/create/run produced `manifest.json` and `optical_scene.glb`. Python patch downloads and upstream catalog content are not pinned by this bootstrap.

## Project workflow

1. New Project Wizard (`新建` / `+`): verifies the private Python runtime **before** opening the OS Save dialog, suggests a non-colliding filename, and lets you choose among 11 native templates (`sensor_imaging` plus all 10 `os-optics project example` designs: `beam_expander`, `focus`, `folded`, `folded_expander`, `relay_4f`, `dichroic_routing`, `dichroic_combiner`, `two_color_dichroic`, `polarization`, `two_beam_interference`) or specify an optical Design Brief to match library starting points and populate the right-side AI Agent collaboration dock. Creation checks destination non-existence upfront without writing orphan `.rimeoptics/tasks/` entries and refuses existing filenames with an explicit localized message.
2. Open (Ctrl+O): dialog-selected UTF-8 JSON, 8 MiB limit. Syntax inspection is available without Python. Native validation is performed by the Engine before edits/runs, not invented by the UI.
3. Edit absolute component XYZ positions in millimetres in the native design frame. These are **not local-axis spacing**. Apply & save emits `set_component_pose`, obtains the Engine's project hash and uses `project update --expect-hash --require-check` on an isolated snapshot. It validates the inverse operation too. No shared models, radii, rotations or catalog definitions are editable.
4. Calculate: invokes `project run` with explicit requirements status contract, JSON stderr progress and a unique output directory. Inspect raw actual execution, targets and diagnostics in Latest calculation. Exit 0/1/2/3 means targets met/unmet/undetermined/incomplete, not a universal success/failure flag. Scene/GLB artifact paths and SHA-256 hashes are included; there is no fabricated optical plot or 3D viewer.
5. Save (Ctrl+S) verifies the on-disk file still matches; edits are already transactional saves. Save As (Ctrl+Shift+S) copies exact current bytes. Save As can explicitly copy declared hash-verified FILE resources and carries origin notices; portable packages include them. See [resource contracts](docs/model-editing.md).

The native JSON file is the authority, not a wrapper or renderer object. `.rimeoptics/tasks/<uuid>/` beside it contains task records plus run reports/artifacts. Tasks / History lists persisted run/analyze records scoped to the active project; nonterminal entries reload as interrupted. Run cancellation uses an AbortSignal and on Windows terminates the subprocess tree with `taskkill /t /f`; completed engine output can win the final race. Cancellation does not promise interruption of synchronous native work beyond the subprocess boundary. Diagnostic export is main-owned, uses the native save dialog, masks project/session/environment identities and redacts paths/secrets; it contains metadata/logs only, not artifact contents. Candidate optimization/study/setup task instrumentation and complete artifact hashes remain limited.

Unchanged saves preserve BOM, whitespace, unknown fields and decimal spellings byte-for-byte. Engine edits may change formatting, but a lossless decimal-token comparison refuses **any unrelated semantic change or precision loss**. Engine 0.19.0 rejects unknown schema fields: these documents can still be inspected and saved exactly, but editing/running is refused rather than silently dropping fields. A real integration test verifies this behavior. Before a successful edit an exact uniquely named `.backup-<uuid>` file is retained; writes use a verified, synced same-directory temporary followed by rename. External disk changes refuse editing/save. Original backups are recovery copies; no Undo UI exists yet.

## Security and boundaries

Main owns dialogs, project bytes, task paths and runtime. Renderer has no Node imports, generic filesystem, shell or arbitrary command interface. Narrow preload operations enforce trusted sender/main-frame/exact URL, argument counts and edit schemas; subprocesses use `spawn` argument arrays with `shell:false`. Navigation/popups/webviews/permissions are blocked. Progress and stdout/stderr are bounded; exact task paths are shown for local diagnostics and are not a privacy-redacted export. Only open trusted local native Projects/resources: the Engine is a local executable, not a security sandbox.

Light/dark theme is persistent. Native View menu exposes zoom/fullscreen. Tasks / History exposes persisted run/analyze details, diagnostic export, and Cancel only while a run is active. Optimization/update high-level operations do not yet all have complete persisted task records. Closing the app during a calculation is recovered as interrupted on next task reload. Windows native-dialog widgets, DPI/accessibility and packaged deployment still require interactive/release testing. The separate `npm run test:desktop` validates the source-built native Electron window and real Engine workflow described above; a successful source build alone is not that evidence.

## Resources and format interoperability

The Resources page auto-loads the installed Lens wheel index and Kit cases, retains search/preview state across workspace tab switches, and provides plain-language keyword search (bilingual Chinese/English optical synonyms, titles, brands, patents), quick presets, visual dropdowns, numeric focal-length/F-number/total-track range filters, target focal-length ranking, cursor pagination, and an optional advanced `FACET=VALUE` / `FACT OP VALUE` drawer (supporting `<=`/`>=` shorthand). By default `UNCONFIRMED` records are excluded so sparse fields do not return unrelated designs, with an explicit toggle to include `UNCONFIRMED`. Kit's 21 cases are browsable as searchable cards with titles, summaries, and category filters. Candidates and cases can be pinned directly into the right-side AI Agent collaboration context dock, previewed as native JSON with SHA-256 verification, or copied to a NEW project with hashed record-specific notices. Multi-configuration calculations and analyses resolve `configurations/<id>/` run directories, and declared `FILE` resources expose inline status and verified file import.

Owning boundary, actual coverage and limitations: [Resources/interop contract](docs/resources-interop.md). 69 tests and extended native desktop smoke passed; no final acceptance is claimed. Latest Resources smoke: `2026-12-30T18-10-04-915Z` (native OS dialogs stubbed).

## Built-in RimeAgent collaboration dock

The right-side **AI Agent (`AI 协同`)** dock embeds [`openrime/RimeAgent`](https://github.com/openrime/RimeAgent) inside the Electron `main` process so the renderer retains `connect-src 'self'` isolation and never holds API credentials:

- **Project-adjacent history (`.rimeoptics/agent/`)**: conversations, checkpoints, tool artifacts and replay ledgers persist beside the open native JSON project (isolated per project file, with symlink/traversal checks and active-secret write refusal) for archiving and audit; pre-project selection chats stay in memory.
- **BYOK providers**: supports OpenAI-compatible endpoints, Anthropic official/compatible `/v1/messages` endpoints and local Ollama (`http://127.0.0.1:11434/v1`) using Electron `safeStorage` credential encryption and `net.fetch` proxy-aware streaming.
- **Execution & diff-approval boundary**: read-only inspections (`inspect_project`, `inspect_optical_model`, 2,803-lens search, 21 Kit cases, task history) and non-mutating calculations/analyses (`run_simulation`, `analyze_simulation`, `run_kit_optimization`) can be triggered automatically by the agent; any project-mutating operation (`edit_component_pose`, `edit_optical_model`, `adopt_optimization_candidate`) suspends with a `before → after` proposal card bound to the active project SHA-256 and fails closed if the file changes externally. See [RimeAgent dock contract](docs/agent-dock.md).
