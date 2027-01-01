<p align="left">
  <img src="docs/images/rimeoptics-icon.png" alt="RimeOptics icon" width="256" height="256" />
</p>

# RimeOptics

Local-first intelligent optical design and physical simulation desktop workbench (built on the [opensci-optics.com](https://opensci-optics.com) toolchain).

<p align="center">
  <img src="docs/images/screenshots-00.jpg" alt="RimeOptics screenshots-00" width="800" />
  <img src="docs/images/screenshots-01.jpg" alt="RimeOptics screenshots-01" width="800" />
</p>

A Windows desktop application built with Electron, React, and TypeScript around the authoritative native `opensci.project` 2.0 format. It directly drives a local, isolated `os-optics`, `os-optics-kit`, and `os-optics-lens` runtime alongside the built-in `RimeAgent` copilot engine for optical selection, model editing, real physical ray tracing, and image-quality analysis.

---

## Key Features

- **Native Precision Modeling & Reversible Transactions**: Supports 11 built-in optical templates, global 3D component poses, and `SURFACE_SEQUENCE` / `COMPOUND` surface editing (radius of curvature, thickness, conic constant, higher-order aspheric coefficients, and materials). Every mutation undergoes forward and inverse engine validation while automatically preserving `.backup-<uuid>` files and a `Ctrl+Z` undo/redo stack.
- **Physical Ray Tracing & Scientific Analysis**: Invokes `os-optics project run`, `results`, and `paraxial` to produce 2D/3D optical layouts, power budgets, spot diagrams / ray crossings, pupil wavefront OPD, multi-field polychromatic sensor MTF curves, F-Tanθ distortion curves and 2D grid distortion maps, relative illumination curves, and chromatic aberration analysis (Longitudinal CA + Lateral CA), equipped with an SVG quick-switcher toolbar, JSON / SVG export, and pinned history comparison.
- **Offline Prescription Library & Format Interoperability**: Ships offline search across **2,803** `os-optics-lens` lens prescriptions (with English/Chinese synonym matching and focal length, aperture, total track, and image circle filters) and **21** `os-optics-kit` engineering cases, plus audited `.zmx` / `.seq` / `.len` import/export with `.notices.json` provenance sidecars.
- **Built-in RimeAgent AI Copilot Dock**: The right-side **AI Agent** dock integrates `openrime/RimeAgent` with BYOK support (OpenAI-compatible APIs, Anthropic, and local Ollama). It can search the prescription library, materialize and proportionally scale optical designs, automatically run ray tracing and analysis, and sync results live to the central Workspace / Optical path / Analysis views—with all project file writes gated by visual diff approval cards confirmed by the user.
- **Secure In-App Auto-Update**: Official release builds embed read-only distributor metadata (`rimeopticsReleaseAdvisory`) and automatically check `latest.json` on startup (or manually from the **Updates** view or **Help → About RimeOptics / Check for Updates…**). The main process verifies installer byte size and SHA-256, automatically saves the active project before confirmation, and executes a PowerShell update helper with PID handshake and secondary hash verification for silent NSIS upgrades or atomic portable executable replacement—fully preserving any initialized private `runtime/` environment.

---

## Installation & Local Development

### 1. Prerequisites

- **OS**: Windows 10 / 11 x64 (working directory must have read/write permissions)
- **Node.js**: `22.12+` (Node.js 22 LTS recommended)
- **Python**: **No global Python installation required** (the app automatically provisions an isolated, managed Python 3.12 environment inside `.runtime/` beside the workspace without modifying system `PATH` or the Windows Registry)

### 2. Install Dependencies & Start Development Mode

Run in the repository root (PowerShell):

```powershell
# 1. Install locked Node / Electron dependencies
npm ci

# If local npm config disables install scripts and Electron reports as uninstalled, run once:
# node node_modules/electron/install.js

# 2. Launch the desktop development window (with hot reload and DevTools)
# First run automatically downloads and SHA-256-verifies resources/tools/uv.exe
npm run dev
```

> **Proxy tip**: If downloading the Electron binary requires a local HTTP proxy, set `ELECTRON_GET_USE_PROXY=1` along with `GLOBAL_AGENT_HTTP_PROXY` / `GLOBAL_AGENT_HTTPS_PROXY` before running `node node_modules/electron/install.js`.

### 3. Initialize the Private Optical Runtime (First Run)

Once the desktop window opens (an internet connection is required on first setup to fetch official verified packages):

- **Option A (One-click from chat)**: Switch to the right-side **AI Agent** tab, send a design or library search prompt, and click **Approve & install runtime** on the approval card to initialize automatically and continue the conversation.
- **Option B (From the Environment tab)**: Click **Environment → Allow download & prepare** in the top navigation bar to install managed Python 3.12 and hash-locked `os-optics`, `os-optics-kit`, `os-optics-lens`, and `os-optics-lc` under `.runtime/` in development (or `runtime/` next to the packaged executable).

### 4. Common Development, Testing & Packaging Commands

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the local Electron development window (bootstraps `uv.exe` on demand) |
| `npm run typecheck` | Run full TypeScript type checking |
| `npm test` | Run Vitest unit tests and `.runtime` engine integration tests |
| `npm run test:shell` | Run sandbox isolation, light/dark theme, and desktop shell smoke tests (no Python runtime required) |
| `npm run test:i18n` | Run Chinese/English locale switching and persistence desktop smoke tests |
| `npm run test:desktop` | Run end-to-end Electron desktop smoke tests against the real private Python engine |
| `npm run build` | Typecheck and build production bundles into `out/main`, `out/preload`, and `out/renderer` |
| `npm run preview` | Preview the production-built Electron app locally |
| `npm run dist:win` | Bootstrap `uv`, build sources, and package Windows x64 NSIS installer and portable executables into `release/` (`*-win-x64-setup.exe` and `*-win-x64-portable.exe`) |

---

## Desktop Release & Auto-Update Pipeline

[Desktop Release](.github/workflows/desktop-release.yml) uses commit-fingerprinted tags `release-YYYYMMDD-abcdef` (UTC date + unique 6-character `main` commit SHA prefix) to build and publish `*-win-x64-setup.exe`, `*-win-x64-portable.exe`, their corresponding `.sha256` checksum files, and the `latest.json` auto-update manifest without ever mutating historical releases. Local source development builds without injected release metadata disable online updates (`unsupported`) by default and make no background update requests.

---

## Architecture & Security Boundaries

- **Main-Process Isolation & Narrow Preload Bridge**: Electron `main` exclusively owns file dialogs, project file bytes, child processes (`shell: false` argument arrays), and network streaming requests. The renderer enforces `sandbox: true`, `contextIsolation: true`, and a strict `connect-src 'self'` CSP.
- **Credential & Sidecar Data Isolation**: AI provider API keys are encrypted via OS `safeStorage` (Windows DPAPI) inside `userData` and are never written to project directories or exposed to the renderer. Compute tasks and project-scoped AI sessions are stored separately in `.rimeoptics/tasks/` and `.rimeoptics/agent/` beside the project file.
- **Scientific Honesty Boundaries**: Process exit codes (`0/1/2/3`) strictly distinguish execution status from optical target evaluation. Prescription imports enforce `--unknown-glass refuse` to reject silent substitutions of unknown glasses, and export workflows make no compatibility certification claims for third-party commercial optical software.

For detailed module contracts, see [docs/README.md](docs/README.md) (including [UI Design](docs/ui-design.md), [Model Editing](docs/model-editing.md), [Resources & Interoperability](docs/resources-interop.md), and [RimeAgent Dock](docs/agent-dock.md)).
