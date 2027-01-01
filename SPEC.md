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

应用通过受控主进程桥接应用目录内完全隔离的私有 Python 3.12 光学运行时（`uv` 散列锁定的 `os-optics`、`os-optics-kit`、`os-optics-lens`、`os-optics-lc`）以及内置的 `openrime/RimeAgent` 协同智能体运行时（支持按需查阅运行时内置 `os-optics-kit skills` 权威知识库），在同一桌面闭环内组织光学选型、即时真比例 2D 光学剖面与多构型叠排预览、第一性原理光学实体回转体积/净重台账与 `dfx check` 可制造性筛查、原生模型与处方事务编辑、物理光线追迹、几何与波动衍射像质/色差/扇形像差/二次反射鬼像分析、1D/2D 参数扫描、确定性蒙特卡洛公差良率与有限差分灵敏度分析、通用及夹具有界局部优化、格式互操作以及安全的应用内自动更新。

## Boundaries

### 1. 进程隔离与安全边界

- **Main 进程唯一特权代理**（`src/main/index.ts`、`src/main/security.ts`）：Electron `main` 独占原生文件对话框、项目字节与旁置文件读写、`shell: false` 参数数组子进程派发（`src/main/engine.ts`）、进程树终止回收（`src/main/quit-coordinator.ts`）以及继承系统代理的 `electron.net` 流式网络请求（当 Chromium BoringSSL 遇到 `net::ERR_CONNECTION_CLOSED` / TLS 握手失败时按 `session.resolveProxy` 自动回退至 Node.js OpenSSL 传输，其中 HTTPS HTTP 代理场景经独占单次 `https.Agent` 接管 `CONNECT` TLS 隧道并在流结束/中止时确定性清理，同时按 origin 短时缓存回退选择）。所有 IPC 调用均强制校验发送方 `webContents`、主 frame 身份与冻结 URL。
- **窄 Preload 类型桥与沙箱 Renderer**（`src/preload/index.ts`、`src/shared/contracts.ts`）：Renderer 启用 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true` 及严格 `connect-src 'self'` CSP（Vite 开发模式采用单次启动动态密码学 nonce 注入样式，绝不开放 `unsafe-inline`）。Renderer 仅接收不透明会话/任务/预览令牌与脱敏元数据，绝不持有任意本地文件系统路径或通用命令执行入口。
- **凭据与旁置数据隔离**（`src/main/agent-backend.ts`、`src/main/agent-store.ts`、`src/main/task-path.ts`）：BYOK 模型供应商 API Key 通过系统级异步 `safeStorage`（Windows DPAPI）加密存储于应用 `userData/agent-providers.json`（同时持久化 AI 协同默认 `autoApprove: true` 权限模式；不支持加密时密钥仅驻留当次主进程内存），绝不写入项目目录或回传 Renderer。计算任务记录存储于 `<projectDir>/.rimeoptics/tasks/<uuid>/`，AI 协同会话/Checkpoint/Artifact/幂等 Ledger 在已打开项目时按项目独立 `scopeId` 分片（单分片 `<= 4 MiB`，单文件硬上限 `<= 16 MiB`，含 API Key 泄漏扫描与祖先重解析点/符号链接拒绝校验）持久化于 `<projectDir>/.rimeoptics/agent/projects/<slug-hash>/`，未打开项目时使用内存级工作台临时存储支撑多轮迭代（单次上限 `999` 轮）与断流自动恢复并在项目落盘后无损迁移。

### 2. 原生数据所有权与无损事务边界

- **原生 `opensci.project` 2.0 权威性**（`src/main/project-store.ts`、`src/main/model-editor.ts`）：项目包含带全局右手系毫米位姿 `position_mm` 与四元数 `quaternion_wxyz` 的组件、共享或复合（`SURFACE_SEQUENCE` / `COMPOUND`）光学模型、观察面、目标与多构型覆盖（`configurations`）。非变更打开与保存逐字节保留 BOM、十进制字面量精度及未知字段；编辑事务采用十进制字符串与 `preserveNativeOmissions` 保持上游语义散列一致，且 `planModelEdit` / `validateMedium` 在拒绝非法编辑意图时明确披露期望/缺失/多余字段、有效 `gap` 索引与已声明材料列表。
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
  - **蒙特卡洛公差分母完整性、参数定位校验与补偿边界门禁**：公差与灵敏度分析严格区分「规范拒绝（退出码 `4`）」与「零良率完成（`os-optics-kit tolerance` 退出码 `1`，即 `0/N` 样本达标）」或「局部域偏导缺失（`sensitivity` 退出码 `2`）」；直方图强制披露完整请求分母（`plotted K of M values`）并单独列出 `ERROR` / `OUT_OF_MODEL` 异常样本计数槽，绝不静默剔除失败样本虚增良率；`sensor-mtf` 公差模式强制采用双密度瞳面采样收敛校验对评价全视场最低复色 MTF，非跨零后焦垫片行程（`focusShimBoundsMm`）仅在允许区间内搜索补偿解（保留零位移仅用于 `As-Built` 基准）；所有公差参数按自由度类别强制校验必需定位字段（表面参数必含 `modelId`/`surfaceIndex`/`nominalValue`，组件位姿参数必含 `instanceId`）并生成无冲突的 `<= 64` 字符安全标识符；前端公差/灵敏度状态严格按项目会话 `sessionId` 隔离，并为良率直方图与灵敏度龙卷风图分别提供独立 SVG 导出入口。
  - **真比例 2D 光学剖面弦差上界与旋转局部折射一致性**：`Prototype 2D` 与 `Multi-Config` 光学剖面在计算后优先采用 Engine `opensci.optical_section` 1.0 的 `CLEAR_APERTURE` / `RIM` 精确点列，计算前预览及离轴排除元件采用弦差 `<= 0.002 mm` 自适应递归细分，并在元件局部旋转三维坐标系内完成预览光线曲面求交与三维矢量 Snell 折射；画布与导出 SVG 的物理比例尺均依据实际几何 `px/mm` 严格选档绘制，绝不独立钳制像素长度破坏 1:1 比例参照。
  - **波动衍射成像、扇形像差与二次反射鬼像的物理量资格隔离**：`results imaging` 衍射分析严格校验每个标量与数组物理量的 `state === 'KNOWN'`（对 `OUT_OF_MODEL_SCOPE` 等非有效状态项绝不绘图并显式披露原因；多视场二维 PSF 核在主进程采用能量守恒分块均值降采样至 `<= 64×64` 显示矩阵并保留原始 `native_samples`，确保多路径分析永不触碰 `180,000` 节点结构上限）；`os-optics-kit fans` 明确区分真实瞳面采样光线（`sampled: true`）与完整光瞳环傅里叶级数拟合点；`results ghosts` 如实披露二次反射表面对、焦点相对像面距离 $\Delta z$、辐照度比以及 `completeness.not_followed` 追迹完备性边界。
  - **第一性原理回转体积/质量基准区分、参数扫描会话求值与通用优化边界**：镜片裸片体积与毛坯圆柱体积由精确矢高（球面/圆锥/偶次非球面）加机械止口平台的复合辛普森旋转积分求得，材料密度同时检索 `model_materials` 与 `materials` 声明并严格区分实测密度（`DECLARED_DENSITY`）与类别参考估算密度（`CATEGORY_REFERENCE_ESTIMATE`，绝不冒充目录实测值）；`os-optics-kit dfx check` 明确标识为 `PUBLIC_SCREENING` 公开规则筛查，不替代特定供应商工艺能力签核。1D/2D 参数扫描在 `kit-targets` 模式下严格绑定上游 `objective.sense`（`minimize` / `maximize`）并使用 `--evaluator session` 单会话求值器核验全网格目标与实体合法性，完整保留 `OUT_OF_MODEL` / `ERROR` 越界网格点，对圆锥系数等无量纲参数（`unit === '1'`）省略物理单位字段而不伪造量纲，并禁止曲率半径扫描或优化边界跨越 $R = 0\text{ mm}$ 奇点或侵入超半球极限；通用多变量有界优化（`os-optics-kit.optimize-spec` v1）在多构型项目上显式绑定活动 `configuration` 供上游扁平化求值，且与既有扩束器夹具同样强制要求通过 `REPRODUCED` + `dense` 双重验证门并在当前项目资源目录（`--pattern-dir`）下通过真实 `os-optics project check` 复核后，方可作为可逆原生事务采用。

## 已实现子系统与代码覆盖矩阵

| 子系统 | 核心职责与已交付能力 | 主要代码路径 | 归属规格 |
| :--- | :--- | :--- | :--- |
| **桌面壳层、国际化与通用交互** | 单窗口三栏布局（左侧「项目资源管理器 / 属性」双标签复用边栏、中央「原生组件 / 光路 / 分析」标签页、右侧「AI 协同」独立常驻边栏、底部命令任务抽屉与全局状态栏）、浅色/深色主题、中英双语切换（`zh-CN` 默认，原生字段与科学状态保持原文）、无损默认折叠 `JsonFold`、11 款内置模板与规格简报新建向导 | `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src.tsx`, `src/renderer/new-project-modal.tsx`, `src/renderer/json-fold.tsx`, `src/renderer/i18n.tsx`, `src/shared/i18n.ts`, `src/main/native-i18n.ts` | `rimeoptics-ui`, `rimeoptics-architecture` |
| **原生模型编辑与可移植资源** | 全局 XYZ 位姿表、`SURFACE_SEQUENCE` 表面曲率/顶点 Z/口径/圆锥系数/偶次非球面 A4–A18/介质材料、插删表面、共享模型 `all` vs `instance` 克隆隔离、目录件转声明模型（`model-from-catalog`）、多构型（`configurations`）叠加编辑、声明资源校验修复、便携目录导入导出 | `src/main/workspace.ts`, `src/main/model-editor.ts`, `src/main/native-edit.ts`, `src/main/project-store.ts`, `src/main/project-resources.ts`, `src/main/portable-project.ts`, `src/renderer/model-editor.tsx`, `src/renderer/pose-projection.tsx` | `rimeoptics-model-editing` |
| **私有光学运行时与任务治理** | 按需引导 SHA-256 校验版 `uv.exe`（`0.14.0`），隔离安装受管 Python 3.12 与散列锁定的 `os-optics 0.19.0`、`os-optics-kit 0.10.0`、`os-optics-lens 0.4.0`、`os-optics-lc 0.3.0`；固定 `runtime/catalog`；候选环境下载、多维冒烟验证、空闲原子切换与回退；持久任务登记、进程树取消与脱敏诊断导出 | `src/main/engine.ts`, `src/main/runtime-state.ts`, `src/main/operation-history.ts`, `src/main/task-registry.ts`, `src/main/task-execution.ts`, `src/main/quit-coordinator.ts`, `scripts/bootstrap-runtime.mjs`, `resources/runtime/requirements.lock` | `rimeoptics-architecture`, `rimeoptics-upstream` |
| **物理追迹、真比例剖面与科学分析** | 多构型 `project run` 场景、Engine `opensci.optical_section` 1.0 与 `inspect_optical_solids` 实体心厚/边厚提取；真比例 2D 光学剖面（`Prototype 2D`）与共享像面 $Z=0$ 多构型对齐叠排（`Multi-Config`）；`OPTICAL_UNIT` 成员展开与外包络可选投影的 XY/XZ/3D 正交线框光路图（支持三维旋转/平移模式切换、光标锚点滚轮无上限缩放、枢轴深度对齐与一键「聚焦光组」）；光学分析快捷图标栏；`describe` / `power-budget` / `targets` / `readings` / `rays` / `wavefront` / `sensor-imaging`（多视场复色 MTF、F-Tanθ 畸变、1×/10×/50× 2D 网格畸变、相对照度）/ `chromatic-aberration`（轴向色差 Δz + 倍率色差 Δhr）/ `imaging`（衍射 2D PSF 热力图、Strehl 比、衍射 vs 衍射极限 MTF、圈入能量 $D_{80}$）/ `ray-fans`（子午与弧矢横向光线像差及波前 OPD 扇形图）/ `ghosts`（二次反射鬼像焦点位置与辐照度风险分布图及完备性台账）；第一性原理光学实体回转体积/净重/陡度台账与 `os-optics-kit dfx check`（`PUBLIC_SCREENING`）可制造性筛查；目录级双固定结果对比与 JSON/出版级 SVG 导出 | `src/main/science.ts`, `src/main/science-export.ts`, `src/renderer/science-view.tsx`, `src/renderer/prototype-layout-view.tsx`, `src/renderer/sensor-view.tsx`, `src/renderer/chromatic-view.tsx`, `src/renderer/wave-aberration-view.tsx`, `src/renderer/dfx-sweep-view.tsx`, `src/renderer/optical-icons.tsx`, `src/renderer/science-history.ts`, `src/shared/prototype-layout.ts`, `src/shared/wave-aberration.ts`, `src/shared/engineering-ledger.ts`, `src/shared/sensor.ts`, `src/shared/science-shapes.ts` | `rimeoptics-ui`, `rimeoptics-architecture`, `rimeoptics-opensci-audit` |
| **离线处方库与格式互操作** | 离线 SQLite + 双语同义词检索 `os-optics-lens` 处方库（分面、数值区间、目标焦距邻近排序、游标分页、`UNCONFIRMED` 显式开关）与 21 个 `os-optics-kit` 案例检索；预览面板内置即时真比例 2D 光学剖面与多构型叠排页签（无需先行落盘或追迹）；带审计与来源 `.notices.json` 存证的新项目复制；`.zmx`/`.seq`/`.len` 审计导入；`.zmx` 子集、`manufacturing` 制造表及 `tolerance-report` 公差良率报告审计导出 | `src/main/interop.ts`, `src/main/resource-notices.ts`, `src/renderer/resource-panel.tsx`, `src/renderer/resource-preview.tsx`, `src/shared/interop.ts` | `rimeoptics-resources-interop` |
| **公差良率、参数扫描、DFX 与有界优化** | 双模公差与灵敏度工作流（原生声明目标 `os-optics-kit tolerance / sensitivity` + 成像镜头 `sensor-mtf` 双密度收敛复色最差视场 MTF + PCG64 固定种子 + `Standard / Precision / Alignment` 三档自动预算生成 + `As-Built → Focus-Shim Compensated` 后焦垫片补偿对比）；原生 SVG 良率直方图与灵敏度龙卷风图；1D 响应曲线与 2D 热力图参数扫描（支持 `kit-targets` `--evaluator session` 单会话网格求值与 `sensor-mtf` 双密度收敛最差视场 MTF 双模式，及 `sweepSvg` 出版级导出）；第一性原理光学实体回转体积/质量台账与 `os-optics-kit dfx check` 筛查；支持多构型显式 `configuration` 绑定的通用多变量有界 `os-optics-kit optimize` 与既有扩束器夹具优化及 `study` 双重验证门 + `project check` 采纳事务 | `src/main/tolerance.ts`, `src/main/engineering-suite.ts`, `src/main/optimization.ts`, `src/renderer/tolerance-view.tsx`, `src/renderer/dfx-sweep-view.tsx`, `src/renderer/optimization-panel.tsx`, `src/shared/tolerance.ts`, `src/shared/engineering-ledger.ts`, `src/shared/optimization.ts` | `rimeoptics-architecture`, `rimeoptics-opensci-audit`, `rimeoptics-upstream` |
| **内置 RimeAgent AI 协同面板** | 右侧独立常驻边栏，Main 托管 `openrime/RimeAgent`（`0.9.0`，单轮工具迭代上限 `maxIterations = 999`）、BYOK（`openai_compatible`/`anthropic`/`ollama`）、流式连接韧性（`Accept: text/event-stream`、`net::ERR_CONNECTION_CLOSED` / TLS 握手失败自动回退 Node OpenSSL 并经专用单次 `https.Agent` 复用系统 HTTP `CONNECT` 代理隧道、输出前断流与缺失终止标记 EOF 自动重试、输出后断流/截断 EOF 自动续接与一键继续运行）、按需只读查阅私有运行时 `os-optics-kit skills` 权威手册（`consult_optical_skill`）、乐观状态链绑定（`<projectSha256>@<envId>`）、长会话领域摘要压缩、中断会话恢复与回退续接、一键环境初始化、处方库等比缩放落地与 `.zmx` 审计编译落地、仿真/几何与波动衍射像质/鬼像分析、DFX 可制造性筛查（`screen_dfx_manufacturability`）、1D/2D 参数扫描（`run_parameter_sweep`）、灵敏度与蒙特卡洛公差（`run_sensitivity_analysis` / `run_tolerance_study`）实时联动中央视图、`edit_optical_model` 参数规范化（兼容 snake_case / 简写字段 / `surface.medium` 自动转为 `medium` / `surfaceIndex` 解析，并严格保留共享模型对 `surface`/`medium`/`asphere`/`surfaceStructure` 的显式 `scope` 门禁）以及默认免弹卡自动执行写事务（每次修改均经 Engine 正逆校验、自动备份并支持 `Ctrl+Z` 撤销，可随时在面板切换回“逐项审批”差异卡模式） | `src/main/agent-service.ts`, `src/main/agent-tools.ts`, `src/main/agent-store.ts`, `src/main/agent-backend.ts`, `src/renderer/agent-dock.tsx`, `src/shared/agent.ts`, `src/shared/agent-context.ts` | `rimeoptics-agent-dock` |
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

## 当前已知差距与后续演进边界（Phase P0 & Phase P1 核心工程套件已落地）

对照 `https://opensci-optics.com/` 工程生态审计（完整路线图见 [docs/opensci-audit.md](docs/opensci-audit.md)），**Phase P0（真比例 2D Prototype Layout 光学剖面、多构型共享像面叠排、资源库即时 2D 剖面预览、灵敏度龙卷风图、固定种子蒙特卡洛公差良率直方图、`tolerance-report` 导出）与 Phase P1 核心工程套件（第一性原理光学实体回转体积/净重/陡度台账与 `dfx check` 可制造性筛查、`results imaging` 衍射 PSF/MTF/圈入能量、`os-optics-kit fans` 光线与波前扇形像差、`results ghosts` 二次反射鬼像风险图、1D/2D 参数扫描与通用多变量有界优化、以及 `RimeAgent` 动态查阅 `os-optics-kit skills` 与 DFX/扫描联动工具）均已完成交付**；后续 P2–P3 待演进边界如下：

1. **三维自由空间实体渲染与光机装配（P3）**：二维真比例剖面与三维正交线框已完备，但 `project run` 产出的 `optical_scene.glb` 尚未接入本地 WebGL 半透明实体查看器与 `os-optics assembly plan` 光机支架碰撞预览。
2. **高阶物理公差分组与干预归因（P2）**：常规/精密/装调三档单自由度采样与后焦垫片补偿已接入；同炉玻璃批次折射率（`physical_groups: shared`）、二维圆盘径向偏心（`radial`）、面形 PV（`surface_pv`）以及 `os-optics-kit sensitivity --intervene` 误差组干预归因尚待图形化开放。
3. **设计树分支管理与沙箱自主迭代模式（P2）**：1D/2D 参数扫描与通用多变量有界优化已就绪，但 `os-optics-kit node` 多方案分支设计树（`solution` / `mark` / `diff` / `reproduce`）及沙箱分支多步自主寻优模式尚待接入。
4. **扩展物理场分析与全离线安装包（P2–P3）**：`results imaging`、`ray-fans` 与 `ghosts` 已接入分析工作台；`through-focus-imaging`、`focal-field`、`exposures`、`os-optics-kit field / image` 实景卷积成像与预置私有运行时的全离线一体式安装包尚待后续阶段演进。
