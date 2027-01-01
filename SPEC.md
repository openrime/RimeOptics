---
id: rimeoptics
type: goal-and-requirements
title: RimeOptics 系统总规格与架构边界
status: active
covers: [src/main, src/preload, src/renderer, src/shared, scripts, resources]
tags: [desktop, electron, optics, os-optics, rimeagent]
references:
  - rimeoptics-goals
  - rimeoptics-architecture
  - rimeoptics-opensci-audit
---

# RimeOptics 系统总规格与架构边界

## Responsibility

RimeOptics 是面向光学工程师与研究人员的本地优先（Local-First）、Windows 优先桌面光学设计与物理仿真工作台，基于 Electron、React 与 TypeScript 构建，围绕上游权威的 `opensci.project`（Schema `2.0`）原生多组件空间光学工程格式运行。

应用通过受控主进程桥接应用目录内完全隔离的私有 Python 3.12 光学运行时（`uv` 散列锁定的 `os-optics`、`os-optics-kit`、`os-optics-lens`、`os-optics-lc`）以及内置的 `openrime/RimeAgent` 协同智能体运行时，在同一桌面闭环内组织光学选型、原生模型与处方事务编辑、物理光线追迹、多维像质与色差分析、有界局部优化、格式互操作以及安全的应用内自动更新。

## Boundaries

### 1. 进程隔离与安全边界

- **Main 进程唯一特权代理**（`src/main/index.ts`、`src/main/security.ts`）：Electron `main` 独占原生文件对话框、项目字节与旁置文件读写、`shell: false` 参数数组子进程派发（`src/main/engine.ts`）、进程树终止回收（`src/main/quit-coordinator.ts`）以及继承系统代理的 `electron.net` 流式网络请求。所有 IPC 调用均强制校验发送方 `webContents`、主 frame 身份与冻结 URL。
- **窄 Preload 类型桥与沙箱 Renderer**（`src/preload/index.ts`、`src/shared/contracts.ts`）：Renderer 启用 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true` 及严格 `connect-src 'self'` CSP（Vite 开发模式采用单次启动动态密码学 nonce 注入样式，绝不开放 `unsafe-inline`）。Renderer 仅接收不透明会话/任务/预览令牌与脱敏元数据，绝不持有任意本地文件系统路径或通用命令执行入口。
- **凭据与旁置数据隔离**（`src/main/agent-backend.ts`、`src/main/agent-store.ts`、`src/main/task-path.ts`）：BYOK 模型供应商 API Key 通过系统级 `safeStorage`（Windows DPAPI）加密存储于应用 `userData/agent-providers.json`（不支持加密时仅驻留当次主进程内存），绝不写入项目目录或回传 Renderer。计算任务记录存储于 `<projectDir>/.rimeoptics/tasks/<uuid>/`，AI 协同会话/Checkpoint/Artifact/幂等 Ledger 按项目独立 `scopeId` 分片（单分片 `<= 4 MiB`，单文件硬上限 `<= 16 MiB`，含 API Key 泄漏扫描与祖先重解析点/符号链接拒绝校验）持久化于 `<projectDir>/.rimeoptics/agent/projects/<slug-hash>/`。

### 2. 原生数据所有权与无损事务边界

- **原生 `opensci.project` 2.0 权威性**（`src/main/project-store.ts`、`src/main/model-editor.ts`）：项目包含带全局右手系毫米位姿 `position_mm` 与四元数 `quaternion_wxyz` 的组件、共享或复合（`SURFACE_SEQUENCE` / `COMPOUND`）光学模型、观察面、目标与多构型覆盖（`configurations`）。非变更打开与保存逐字节保留 BOM、十进制字面量精度及未知字段；编辑事务采用十进制字符串与 `preserveNativeOmissions` 保持上游语义散列一致。
- **正逆双向引擎验证与备份恢复**（`src/main/workspace.ts`、`src/main/native-edit.ts`）：所有 GUI 或 AI 提交的模型/位姿修改均须通过真实 `os-optics project check` 与 `os-optics project update --expect-hash --require-check` 的正向校验及精确逆操作往返校验，写盘前生成 `.backup-<uuid>` 并维护精确字节级 `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做栈；检测到外部磁盘篡改时拒绝覆盖。
- **外部声明资源与来源存证同步**（`src/main/project-resources.ts`、`src/main/portable-project.ts`、`src/main/resource-notices.ts`）：声明的 `FILE` 资源强制执行相对路径安全校验与 SHA-256 精确匹配修复；`Save As` 与便携目录导入/导出（`project.rimeoptics.json`）在应用层事务化维护 `.resources.json` 与不可变来源归属旁置文件 `<project>.notices.json`。

### 3. 科学诚实性不变量（Scientific Honesty Invariants）

- **五维状态解耦**：严格分离「子进程退出码」「仿真执行完整性」「单项物理量有效性与数值收敛」「光学目标达成判定」与「输入 SHA-256 新鲜度（`CURRENT` vs `HISTORICAL/STALE`）」。`os-optics project run` 的退出码 `0/1/2/3` 分别表达目标满足（或无目标）、目标未满足、不确定/不适用与预算截断不完整，绝不把进程退出成功或文件存在等同于光学设计达标。
- **拒绝静默近似与零值伪造**：
  - 科学 JSON 解析（上限 `8 MiB` / `180,000` 节点 / 深度 `48`）绝不静默截断，界面所有 JSON 树默认折叠且支持无损展开检视（`src/renderer/json-fold.tsx`）。
  - `sensor-imaging` 的 MTF、F-Tanθ 畸变、2D 网格畸变与相对照度仅绘制经校验的有限数值，缺失量或轴上 `ON_AXIS` 原点保持断点/语义标记，未检查或未收敛项绝不标为已认证；几何光线交点（`rays`）与瞳面波前光程差（`wavefront`）绝不冒充衍射 PSF。
  - `os-optics-lens` 处方检索中的 `UNCONFIRMED` 代表索引缺失该指标证据，默认过滤排除且绝不当作 `0`。
  - `.zmx` / `.seq` / `.len` 处方导入强制开启 `--audit --unknown-glass refuse`，拒绝未知玻璃牌号的静默替换；导出 `.zmx` 同轴子集或制造表必附 `loss-log.json`，不做第三方商业软件兼容性认证宣称。
  - `os-optics-kit optimize` 候选方案必须同时通过 `verification.reproduction.status === 'REPRODUCED'` 与 `verification.dense` 有效性/可行性门禁，方可标记为已验证并允许采用。

## 已实现子系统与代码覆盖矩阵

| 子系统 | 核心职责与已交付能力 | 主要代码路径 | 归属规格 |
| :--- | :--- | :--- | :--- |
| **桌面壳层、国际化与通用交互** | 单窗口三栏布局（左侧「项目资源管理器 / 属性」双标签复用边栏、中央「原生组件 / 光路 / 分析」标签页、右侧「AI 协同」独立常驻边栏、底部命令任务抽屉与全局状态栏）、浅色/深色主题、中英双语切换（`zh-CN` 默认，原生字段与科学状态保持原文）、无损默认折叠 `JsonFold`、11 款内置模板与规格简报新建向导 | `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src.tsx`, `src/renderer/new-project-modal.tsx`, `src/renderer/json-fold.tsx`, `src/renderer/i18n.tsx`, `src/shared/i18n.ts`, `src/main/native-i18n.ts` | `rimeoptics-ui`, `rimeoptics-architecture` |
| **原生模型编辑与可移植资源** | 全局 XYZ 位姿表、`SURFACE_SEQUENCE` 表面曲率/顶点 Z/口径/圆锥系数/偶次非球面 A4–A18/介质材料、插删表面、共享模型 `all` vs `instance` 克隆隔离、目录件转声明模型（`model-from-catalog`）、多构型（`configurations`）叠加编辑、声明资源校验修复、便携目录导入导出 | `src/main/workspace.ts`, `src/main/model-editor.ts`, `src/main/native-edit.ts`, `src/main/project-store.ts`, `src/main/project-resources.ts`, `src/main/portable-project.ts`, `src/renderer/model-editor.tsx`, `src/renderer/pose-projection.tsx` | `rimeoptics-model-editing` |
| **私有光学运行时与任务治理** | 按需引导 SHA-256 校验版 `uv.exe`（`0.14.0`），隔离安装受管 Python 3.12 与散列锁定的 `os-optics 0.19.0`、`os-optics-kit 0.10.0`、`os-optics-lens 0.4.0`、`os-optics-lc 0.3.0`；固定 `runtime/catalog`；候选环境下载、多维冒烟验证、空闲原子切换与回退；持久任务登记、进程树取消与脱敏诊断导出 | `src/main/engine.ts`, `src/main/runtime-state.ts`, `src/main/operation-history.ts`, `src/main/task-registry.ts`, `src/main/task-execution.ts`, `src/main/quit-coordinator.ts`, `scripts/bootstrap-runtime.mjs`, `resources/runtime/requirements.lock` | `rimeoptics-architecture`, `rimeoptics-upstream` |
| **物理追迹、光路投影与科学分析** | 多构型 `project run` 场景加载；`OPTICAL_UNIT` 成员展开与外包络可选投影的 XY/XZ/3D 正交线框光路图（支持三维旋转/平移模式切换、右键/中键与 `Shift`+左键平移、以光标为锚点的滚轮无上限物理尺度缩放、平移后自动对齐可视元件深度的三维枢轴旋转、忽略远距离平行光源的一键「聚焦光组」，以及覆盖捕获前移出画布/失焦终止闭环的拖拽防文本框选隔离）；光学分析快捷图标栏；`describe` / `power-budget` / `targets` / `readings` / `rays` / `wavefront` / `sensor-imaging`（多视场复色 MTF、F-Tanθ 畸变、1×/10×/50× 2D 网格畸变、相对照度）/ `chromatic-aberration`（轴向色差 Δz + 倍率色差 Δhr）；目录级双固定结果对比与 JSON/SVG 导出 | `src/main/science.ts`, `src/main/science-export.ts`, `src/renderer/science-view.tsx`, `src/renderer/sensor-view.tsx`, `src/renderer/chromatic-view.tsx`, `src/renderer/optical-icons.tsx`, `src/renderer/science-history.ts`, `src/shared/sensor.ts`, `src/shared/science-shapes.ts` | `rimeoptics-ui`, `rimeoptics-architecture` |
| **离线处方库与格式互操作** | 离线 SQLite + 双语同义词检索 `os-optics-lens` 处方库（分面、数值区间、目标焦距邻近排序、游标分页、`UNCONFIRMED` 显式开关）与 21 个 `os-optics-kit` 案例检索预览；带审计与来源 `.notices.json` 存证的新项目复制；`.zmx`/`.seq`/`.len` 审计导入；`.zmx` 子集与 `manufacturing` 制造表审计导出 | `src/main/interop.ts`, `src/main/resource-notices.ts`, `src/renderer/resource-panel.tsx`, `src/renderer/resource-preview.tsx`, `src/shared/interop.ts` | `rimeoptics-resources-interop` |
| **有界局部优化与批次研究** | 对接 `os-optics-kit optimize`（`trf`/`slsqp`，当前受限于 `interop-optimization` 扩束器夹具边界）及 `study candidates/run/status/aggregate`；强制执行重现与加密采样双重验证门后方可采纳为设计事务 | `src/main/optimization.ts`, `src/renderer/optimization-panel.tsx`, `src/shared/optimization.ts` | `rimeoptics-architecture`, `rimeoptics-upstream` |
| **内置 RimeAgent AI 协同面板** | 右侧独立常驻边栏，Main 托管 `openrime/RimeAgent`（`0.9.0`）、BYOK（`openai_compatible`/`anthropic`/`ollama`）、乐观状态链绑定（`<projectSha256>@<envId>`）、长会话领域摘要压缩、中断会话恢复与回退续接、一键环境初始化审批、处方库等比缩放落地与 `.zmx` 审计编译落地、仿真/分析实时联动中央视图、全部写操作经可视化 Diff 审批卡确认 | `src/main/agent-service.ts`, `src/main/agent-tools.ts`, `src/main/agent-store.ts`, `src/main/agent-backend.ts`, `src/renderer/agent-dock.tsx`, `src/shared/agent.ts`, `src/shared/agent-context.ts` | `rimeoptics-agent-dock` |
| **桌面发行版与安全应用内自更新** | 基于 commit 指纹标签 `release-YYYYMMDD-abcdef` 发布 NSIS 安装包、Portable 便携单文件及 `latest.json` 清单；应用内自动/手动检查更新、重定向协议校验、流式字节长度与 SHA-256 校验、更新前自动保存活动项目、独立 PowerShell Helper 进程句柄握手与二次哈希核验静默升级/原子替换（完整保留私有 `runtime/`） | `src/main/desktop-updater.ts`, `src/main/install-update.ps1`, `src/renderer/desktop-updater.ts`, `src/renderer/about-dialog.tsx`, `src/shared/release-advisory.ts`, `scripts/desktop-release.mjs`, `.github/workflows/desktop-release.yml` | `rimeoptics-architecture`, `rimeoptics-ui` |

## Spec-Graph 规格拓扑

本仓库已启用以根文件 `SPEC.md`（`id: rimeoptics`）为顶点的层级 `spec-graph`：

```mermaid
flowchart TD
  ROOT["rimeoptics (SPEC.md)"] --> GOALS["rimeoptics-goals (docs/goal-and-requirements.md)"]
  GOALS --> ARCH["rimeoptics-architecture (docs/architecture-design.md)"]
  ARCH --> UI["rimeoptics-ui (docs/ui-design.md)"]
  ARCH --> EDIT["rimeoptics-model-editing (docs/model-editing.md)"]
  ARCH --> INTEROP["rimeoptics-resources-interop (docs/resources-interop.md)"]
  ARCH --> AGENT["rimeoptics-agent-dock (docs/agent-dock.md)"]
  ARCH --> UPSTREAM["rimeoptics-upstream (docs/upstream-integration.md)"]
  ARCH --> AUDIT["rimeoptics-opensci-audit (docs/opensci-audit.md)"]
```

- [产品目标与需求](docs/goal-and-requirements.md)（`rimeoptics-goals`）：用户画像、关键顺序成像与自由空间场景、成功判据与非功能约束。
- [系统架构设计](docs/architecture-design.md)（`rimeoptics-architecture`）：进程边界、数据所有权、科学结果 IPC、四包环境治理与验证体系。
- [界面与交互设计](docs/ui-design.md)（`rimeoptics-ui`）：工作台布局、分屏标签、科学图表、双主题与中英文本地化契约。
- [原生模型编辑与可移植资源契约](docs/model-editing.md)（`rimeoptics-model-editing`）：已实现表面/模型/构型编辑事务、外部资源校验与便携目录包边界。
- [资源库与处方互操作契约](docs/resources-interop.md)（`rimeoptics-resources-interop`）：`os-optics-lens` 检索、Kit 案例预览复制、ZMX/SEQ/LEN 审计导入导出与 `.notices.json` 溯源契约。
- [RimeAgent 协同面板与持久化执行契约](docs/agent-dock.md)（`rimeoptics-agent-dock`）：内置 AI 光学工程师运行时、分片旁置存储、审批门禁与中断恢复契约。
- [上游来源、能力映射与兼容边界](docs/upstream-integration.md)（`rimeoptics-upstream`）：上游四仓源码证据、命令映射、退出码语义与许可证边界。
- [OpenSci 对标审计与 Prototype Layout / 公差分析借鉴方案](docs/opensci-audit.md)（`rimeoptics-opensci-audit`）：对照 `https://opensci-optics.com/` 全站生态与 30 组工程案例的系统化差距审计、真比例光学剖面图（Prototype Layout）与蒙特卡洛公差/灵敏度分析图落地架构及分阶段路线图。

## 当前已知差距与演进边界（2027-01 OpenSci 对标审计摘要）

对照 `https://opensci-optics.com/` 最新公开生态与工程案例实证，当前工作台明确记录以下待演进边界（完整设计见 [docs/opensci-audit.md](docs/opensci-audit.md)）：

1. **光路可视化精度边界**：当前 `OpticalLayout`（`src/renderer/science-view.tsx`）仅投影 `optical_scene.json` 的圆柱/盒体/口径线框与追迹折线，尚未调用 `.runtime` 已具备的 `opensci.optical_section`（0.002 mm 精确曲面矢高剖面、止口与胶合面、光阑 T 型挡板、比例尺与尺寸标注）或渲染 `optical_scene.glb` 实体，也尚未提供变焦/对焦多构型同比例并排剖面与处方库 2D 结构缩略图。
2. **制造公差与灵敏度分析缺口**：`.runtime` 中的 `os-optics-kit tolerance`（固定种子蒙特卡洛采样、物理误差组与主动调焦/偏心补偿求解）、`os-optics-kit sensitivity`（有限差分一阶/二阶灵敏度排序与干预分析）及 `os-optics-kit export tolerance-report` 尚未在 GUI、IPC 或 `RimeAgent` 工具集中暴露，缺少带目标验收区间（`target bounds`）与样本完整性计数的公差良率直方图和灵敏度龙卷风图。
3. **可制造性（DFX / 实体几何 / 玻璃质量账单）与通用优化缺口**：`os-optics project solids`（矢高体积、心厚/边厚/气隙干涉检查）、`os-optics-kit dfx check`（DFM/DFA/DFT 工艺能力筛查）尚未接入；`OptimizationPanel` 仍锁定于 `interop-optimization` 扩束器单变量演示，尚未推广至通用多片成像镜头局部优化、参数扫描（`sweep`）与设计树分支管理（`os-optics-kit node`）。
4. **高阶波动/杂光分析与开箱离线分发差距**：Engine 原生 `results imaging`（衍射 PSF/MTF/包围能量）、`through-focus-imaging`、`focal-field`（高 NA 矢量衍射）、`ghosts`（多次反射鬼像账本）、`exposures`（激光损伤阈值）及 `os-optics-kit fans / field / image` 尚未接入分析面板；桌面安装包首次运行仍需联网通过 `uv` 拉取 Python 与光学 wheel（可选引入离线预置包策略，并澄清 `os-optics-lc` 仅在液晶物理推导时按需启用）。
