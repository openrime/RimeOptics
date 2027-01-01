<p align="left">
  <img src="docs/images/rimeoptics-icon.png" alt="RimeOptics icon" width="256" height="256" />
</p>

# RimeOptics

本地优先的智能光学设计与物理仿真桌面工作台（基于 [opensci-optics.com](https://opensci-optics.com) 工具链构建）。

<p align="center">
  <img src="docs/images/screenshots-00.jpg" alt="RimeOptics screenshots-00" width="800" />
  <img src="docs/images/screenshots-01.jpg" alt="RimeOptics screenshots-01" width="800" />
</p>

面向 Windows 平台的 Electron + React + TypeScript 桌面应用，围绕权威原生格式 `opensci.project` 2.0 构建，直接驱动本地私有 `os-optics`、`os-optics-kit`、`os-optics-lens` 与内置 `RimeAgent` 协同引擎完成光学选型、建模编辑、真实物理追迹与像质分析。

---

## 核心特性

- **原生精确建模与可逆事务**：支持 11 款内置光学模板、全局三维位姿与 `SURFACE_SEQUENCE` / `COMPOUND` 表面（曲率半径、厚度、圆锥与高阶非球面系数、材料）编辑；每次修改均经引擎正逆校验并自动保留 `.backup-<uuid>` 与 `Ctrl+Z` 撤销/重做栈。
- **真实物理追迹与科学分析**：调用 `os-optics project run`、`results` 与 `paraxial` 生成 2D/3D 光路布局、功率预算、点列光线、瞳面波前 OPD、多视场多波长传感器 MTF 曲线、F-Tanθ 畸变率曲线与 2D 网格畸变图、相对照度曲线以及色差分析（轴向色差 Longitudinal CA + 倍率色差 Lateral CA），配备光学分析 SVG 快捷图标切换栏并支持 JSON / SVG 导出与历史对比。
- **离线处方库与格式互操作**：内置 **2,803 份** `os-optics-lens` 镜头处方检索（支持中英同义词、焦距/光圈/总长/像圆筛选）与 **21 个** `os-optics-kit` 工程案例，支持审计级 `.zmx` / `.seq` / `.len` 导入导出及 `.notices.json` 归属存证。
- **内置 RimeAgent AI 协同面板**：右侧 **AI 协同** 集成 `openrime/RimeAgent`，支持 BYOK（OpenAI 兼容接口、Anthropic、本地 Ollama）；可自动检索处方库、落地与等比缩放光学方案、自动触发追迹与分析并实时同步至中央设计/光路/分析视图，所有项目写入均通过可视化差异审批卡由用户确认。
- **程序内安全自动升级**：正式发布包内嵌只读分发元数据（`rimeopticsReleaseAdvisory`），启动时自动检查 `latest.json`（亦可从 **更新** 页或 **帮助 → 关于 RimeOptics / 检查更新…** 手动检查）；由主进程校验安装包字节大小与 SHA-256，确认升级前自动保存当前项目，并通过带 PID 握手与二次哈希校验的 PowerShell 升级助手完成 NSIS 静默升级或便携版原子替换，升级过程完整保留已初始化的私有 `runtime/` 环境。

---

## 安装与本地开发

### 1. 环境前置要求

- **操作系统**：Windows 10 / 11 x64（工作目录需具备读写权限）
- **Node.js**：`22.12+`（推荐 Node.js 22 LTS）
- **Python**：**无需预装全局 Python**（应用会在项目旁置 `.runtime/` 内自动创建隔离的托管 Python 3.12 环境，不修改系统 PATH 或注册表）

### 2. 安装依赖与启动开发模式

在仓库根目录（PowerShell）执行：

```powershell
# 1. 安装锁定的 Node / Electron 依赖
npm ci

# 若本地 npm 配置禁用了 install 脚本导致提示 Electron 未安装，可执行一次：
# node node_modules/electron/install.js

# 2. 启动桌面开发调试窗口（支持热重载与 DevTools）
# 首次运行会自动下载并按 SHA-256 校验引导 resources/tools/uv.exe
npm run dev
```

> **代理环境提示**：若下载 Electron 二进制需要走本地 HTTP 代理，请在运行 `node node_modules/electron/install.js` 前设置 `ELECTRON_GET_USE_PROXY=1` 以及 `GLOBAL_AGENT_HTTP_PROXY` / `GLOBAL_AGENT_HTTPS_PROXY`。

### 3. 初始化私有光学运行时（首次使用）

桌面窗口打开后（首次需联网拉取官方校验包）：

- **方式 A（在对话中一键完成）**：切至右侧 **AI 协同** 发送设计或检索指令，点击弹出的 **“批准并一键准备环境”** 卡片即可自动完成初始化并继续对话；
- **方式 B（在环境页初始化）**：点击顶部导航 **环境 → 准备环境**，将自动在项目目录 `.runtime/`（打包版为程序目录 `runtime/`）安装托管 Python 3.12 及哈希锁定的 `os-optics`、`os-optics-kit`、`os-optics-lens`、`os-optics-lc`。

### 4. 常用开发、测试与打包命令

| 命令 | 用途说明 |
| :--- | :--- |
| `npm run dev` | 启动本地 Electron 开发窗口（自动按需引导 `uv.exe`） |
| `npm run typecheck` | 运行 TypeScript 全量类型检查 |
| `npm test` | 运行 Vitest 单元测试与 `.runtime` 引擎集成测试 |
| `npm run test:shell` | 运行沙箱隔离、深浅主题与桌面外壳冒烟测试（无需 Python 运行时） |
| `npm run test:i18n` | 运行中英双语切换与持久化桌面冒烟测试 |
| `npm run test:desktop` | 运行完整 Electron + 真实私有 Python 引擎端到端桌面测试 |
| `npm run build` | 类型检查并构建生产产物至 `out/main`、`out/preload`、`out/renderer` |
| `npm run preview` | 本地预览已构建的生产版 Electron 应用 |
| `npm run dist:win` | 引导 `uv`、构建源码并打包 Windows x64 NSIS 安装包与便携版至 `release/`（`*-win-x64-setup.exe` 与 `*-win-x64-portable.exe`） |

---

## 桌面发布与自动升级流水线

[Desktop Release](.github/workflows/desktop-release.yml) 采用提交指纹标签 `release-YYYYMMDD-abcdef`（UTC 日期 + `main` 分支唯一 6 位提交 SHA 前缀），同时生成并发布 `*-win-x64-setup.exe`、`*-win-x64-portable.exe`、对应 `.sha256` 校验文件及 `latest.json` 自动升级清单，且绝不篡改已存在的历史 Release。本地未注入发布元数据的源码开发构建默认禁用在线升级（`unsupported`），不会在后台发起更新请求。

---

## 架构与安全边界

- **主进程隔离与窄 Preload 桥**：Electron `main` 独占文件对话框、项目字节、子进程（`shell: false` 参数数组）与网络流请求；Renderer 启用 `sandbox: true`、`contextIsolation: true` 及严格 `connect-src 'self'` CSP。
- **凭据与旁置数据隔离**：AI 模型 API Key 经系统 `safeStorage`（Windows DPAPI）加密存于 `userData`，绝不落入项目目录或暴露给渲染层；计算任务与项目关联的 AI 会话分别保存在项目同目录 `.rimeoptics/tasks/` 与 `.rimeoptics/agent/` 下。
- **科学诚实性边界**：进程退出码（`0/1/2/3`）严格区分执行状态与设计目标判定；处方导入采用 `--unknown-glass refuse` 拒绝未知玻璃静默替换，不做第三方商业光学软件的兼容性认证声明。

更多模块契约详见 [docs/README.md](docs/README.md)（包含 [UI 设计](docs/ui-design.md)、[模型编辑](docs/model-editing.md)、[资源库与互操作](docs/resources-interop.md)、[RimeAgent 协同面板](docs/agent-dock.md)）。
