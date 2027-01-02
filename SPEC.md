---
id: rimeoptics
type: goal-and-requirements
title: RimeOptics 系统总规格与架构边界
status: active
covers:
  - src/main
  - src/preload
  - src/renderer
  - src/shared
  - scripts
  - resources
  - build
  - package.json
tags: [desktop, electron, optics, os-optics, rimeagent]
references:
  - rimeoptics-goals
  - rimeoptics-architecture
  - rimeoptics-opensci-audit
---

# RimeOptics 系统总规格与架构边界

## Responsibility

RimeOptics 是面向光学工程师与研究人员的本地优先（Local-First）、Windows 优先桌面光学设计与物理仿真工作台，基于 Electron、React 与 TypeScript 构建，围绕上游权威的 `opensci.project`（Schema `2.0`）原生多组件空间光学工程格式运行。

应用通过受控主进程桥接应用目录内完全隔离的私有 Python 3.12 光学运行时（`uv` 散列锁定的核心三包 `os-optics`、`os-optics-kit`、`os-optics-lens` 与可选液晶物理扩展包 `os-optics-lc`，并支持零联网预置 `resources/offline-runtime/` 全离线一体式包初始化）以及内置的 `openrime/RimeAgent` 协同智能体运行时（支持按需查阅运行时内置 `os-optics-kit skills` 权威知识库与沙箱设计树分支探索），在同一桌面闭环内组织光学选型与最多 10 处方并排对比、即时真比例 2D 光学剖面/多构型叠排与本地 `optical_scene.glb` 三维半透明实体查看、第一性原理光学实体回转体积/净重台账与 `dfx check` 可制造性筛查及 `assembly plan` 光机装配 BOM 规划、原生模型与处方事务编辑（含 `.zmx`/`.seq`/`.len` 与 `csv-surface-table/1` CSV 处方审计导入）、物理光线追迹、几何与波动衍射像质/离焦 MTF/高 NA 矢量衍射焦场/场曲畸变/实景 2D PSF 卷积成像/光束交接/色差/扇形像差/二次反射鬼像分析、1D/2D 参数扫描、支持 `physical_groups` 物理耦合分组与 `--intervene` 误差归因的确定性蒙特卡洛公差良率与有限差分灵敏度分析、通用及夹具有界局部优化、`os-optics-kit node` 多方案分支设计树、跨学科科学联用与线性光学网络导出（`project network` / `modulator`）以及安全的应用内自动更新。

## Boundaries

### 1. 进程隔离与安全边界

- **Main 进程唯一特权代理**（`src/main/index.ts`、`src/main/security.ts`）：Electron `main` 独占原生文件对话框、项目字节与旁置文件读写、`shell: false` 参数数组子进程派发（`src/main/engine.ts`）、与直接子进程退出解耦的跨平台进程组/进程树有界强制终止回收（`src/main/quit-coordinator.ts`：Windows `taskkill /t /f`，POSIX `-pid` 进程组 `SIGTERM -> SIGKILL` 升级与存活轮询）以及继承系统代理的 `electron.net` 流式网络请求（当 Chromium BoringSSL 遇到 `net::ERR_CONNECTION_CLOSED` / TLS 握手失败时按 `session.resolveProxy` 自动回退至 Node.js OpenSSL 传输，其中 HTTPS HTTP 代理场景经独占单次 `https.Agent` 接管 `CONNECT` TLS 隧道并在流结束/中止、重定向跳转或 101/204/205/304 无响应体状态时确定性清理、捕获响应构造异常、按 Fetch 语义执行最多 10 跳 301/302/303/307/308 重定向——307/308 保留方法与请求体、跨 origin 剥离敏感凭据并按目标 URL 重解析代理——并按 origin 短时缓存回退选择；SSE 流在收到终止事件、错误或消费端提前退出时经 `teardownSSEStream` 先非阻塞取消 `reader` 并中止请求 `AbortController`，再释放流锁与解绑调用方信号）。所有 IPC 调用均强制校验发送方 `webContents`、主 frame 身份与冻结 URL。
- **窄 Preload 类型桥与沙箱 Renderer**（`src/preload/index.ts`、`src/shared/contracts.ts`）：Renderer 启用 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true` 及严格 `connect-src 'self'` CSP（Vite 开发模式采用单次启动动态密码学 nonce 注入样式，绝不开放 `unsafe-inline`）。`Object.keys(window.project)` 严格冻结为 39 项顶层方法契约，所有新增分析、互操作（`compareLenses`、`interopCatalog`、`modulatorCatalog`）、公差干预（`toleranceIntervene`）、设计树（`designTree`）、光机装配（`assemblyPlan`）与线性光学网络导出（`linearNetwork`）均通过既有判别联合通道（`analyze`、`interop`、`optimize`、`exportAnalysis`）精确键校验复用，绝不扩大 Renderer 特权攻击面；Renderer 仅接收不透明会话/任务/预览令牌与脱敏元数据，绝不持有任意本地文件系统路径或通用命令执行入口。
- **凭据与旁置数据隔离**（`src/main/agent-backend.ts`、`src/main/agent-store.ts`、`src/main/task-path.ts`、`src/main/design-tree.ts`）：BYOK 模型供应商 API Key 通过系统级异步 `safeStorage`（Windows DPAPI）加密存储于应用 `userData/agent-providers.json`（同时持久化 AI 协同默认 `autoApprove: true` 权限模式；不支持加密时密钥仅驻留当次主进程内存），绝不写入项目目录或回传 Renderer。计算任务记录存储于 `<projectDir>/.rimeoptics/tasks/<uuid>/`，`os-optics-kit node` 多方案设计树隔离存储于 `<projectDir>/.rimeoptics/design-tree/<slug-hash>/`（强制执行 `assertSafeRimeopticsSubdirectory` / `assertSafeRimeopticsWrite` 祖先符号链接与 `realpath` 边界校验），AI 协同会话/Checkpoint/Artifact/幂等 Ledger 在已打开项目时按项目独立 `scopeId` 分片（单分片 `<= 4 MiB`，单文件硬上限 `<= 16 MiB`，含 API Key 泄漏扫描与祖先重解析点/符号链接拒绝校验）持久化于 `<projectDir>/.rimeoptics/agent/projects/<slug-hash>/`，未打开项目时使用内存级工作台临时存储支撑多轮迭代（单次上限 `999` 轮）与断流自动恢复并在项目落盘后无损迁移。

### 2. 原生数据所有权与无损事务边界

- **原生 `opensci.project` 2.0 权威性**（`src/main/project-store.ts`、`src/main/model-editor.ts`）：项目包含带全局右手系毫米位姿 `position_mm` 与四元数 `quaternion_wxyz` 的组件、共享或复合（`SURFACE_SEQUENCE` / `COMPOUND`）光学模型、观察面、目标与多构型覆盖（`configurations`）。非变更打开与保存逐字节保留 BOM、十进制字面量精度及未知字段；编辑事务采用十进制字符串与 `preserveNativeOmissions` 保持上游语义散列一致，且 `planModelEdit` / `validateMedium` 在拒绝非法编辑意图时明确披露期望/缺失/多余字段、有效 `gap` 索引与已声明材料列表。
- **正逆双向引擎验证、设计树检出事务与备份恢复**（`src/main/workspace.ts`、`src/main/native-edit.ts`、`src/main/design-tree.ts`）：所有 GUI 或 AI 提交的模型/位姿修改均须通过真实 `os-optics project check` 与 `os-optics project update --expect-hash --require-check` 的正向校验及精确逆操作往返校验；`os-optics-kit node` 设计树目录通过逐级防链接创建的 `createRimeopticsSubdirectory` 杜绝祖先符号链接/junction 越界建目录，审批前预览（`previewCheckout`）与正式检出（`checkoutToActiveProject`）均先在临时克隆的 `.os-optics` 上执行只读检出与 `--pattern-dir` 下 `os-optics project check` 预检，并在正式检出时先提交 `ProjectStore.replaceFromEngine`（确保外部磁盘篡改拒绝写入、校验失败或取消时真实设计树 `HEAD` 与当前分支保持不变），提交成功后再推进真实 `HEAD`（若推进失败则自动回滚活动项目字节），写盘前生成 `.backup-<uuid>` 并维护精确字节级 `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做栈；检测到外部磁盘篡改时拒绝覆盖。
- **外部声明资源与来源存证同步**（`src/main/project-resources.ts`、`src/main/portable-project.ts`、`src/main/resource-notices.ts`）：声明的 `FILE` 资源强制执行相对路径安全校验与 SHA-256 精确匹配修复；`Save As` 与便携目录导入/导出（`project.rimeoptics.json`）在应用层事务化维护 `.resources.json` 与不可变来源归属旁置文件 `<project>.notices.json`。

### 3. 科学诚实性不变量（Scientific Honesty Invariants）

- **五维状态解耦**：严格分离「子进程退出码」「仿真执行完整性」「单项物理量有效性与数值收敛」「光学目标达成判定」与「输入 SHA-256 新鲜度（`CURRENT` vs `HISTORICAL/STALE`）」。`os-optics project run` 的退出码 `0/1/2/3` 分别表达目标满足（或无目标）、目标未满足、不确定/不适用与预算截断不完整，绝不把进程退出成功或文件存在等同于光学设计达标。
- **拒绝静默近似与零值伪造**：
  - 科学 JSON 解析（上限 `8 MiB` / `180,000` 节点 / 深度 `48`）绝不静默截断，界面所有 JSON 树默认折叠且支持无损展开检视（`src/renderer/json-fold.tsx`）。
  - `sensor-imaging` 的 MTF、F-Tanθ 畸变、2D 网格畸变与相对照度仅绘制经校验的有限数值，缺失量或轴上 `ON_AXIS` 原点保持断点/语义标记，未检查或未收敛项绝不标为已认证；几何光线交点（`rays`）与瞳面波前光程差（`wavefront`）绝不冒充衍射 PSF。
  - `os-optics-lens` 处方检索中的 `UNCONFIRMED` 代表索引缺失该指标证据，默认过滤排除且绝不当作 `0`。
  - `.zmx` / `.seq` / `.len` 处方导入强制开启 `--audit --unknown-glass refuse`，拒绝未知玻璃牌号的静默替换；`csv-surface-table/1`（`.csv`）表面表处方导入通过 `os-optics project import-prescription --format csv-surface-table/1 --glass-source catalog` 解析玻璃牌号并组装经真实 `os-optics project check` 验证的原生工程，附审计记录存入 `.notices.json`；导出 `.zmx` 同轴子集、`opensci-linear-optical-network/v1` 线性光学网络或制造表必附审计/损失报告，不做第三方商业软件兼容性认证宣称。
  - `os-optics-kit optimize` 候选方案必须同时通过 `verification.reproduction.status === 'REPRODUCED'` 与 `verification.dense` 有效性/可行性门禁；采纳（`adoptGenericOptimize`）时不仅校验录制时记录的 `bestCandidateSha256`，还通过受核验的 `input.json` + `request.json` 与 `result.json` 中已验证的 `best.candidate` 参数向量在引擎内确定性重放重建候选项目，并强制执行 `assertEquivalent` 语义等价比对与 `--pattern-dir` 下真实 `os-optics project check` 复核，彻底杜绝旁置 `best-project.json` 被篡改后绕过性能验证门写入活动项目。
  - **蒙特卡洛公差分母完整性、物理分组完备划分、精确补偿区间与干预归因**：公差与灵敏度分析严格区分「规范拒绝（退出码 `4`）」与「零良率完成（`os-optics-kit tolerance` 退出码 `1`，即 `0/N` 样本达标）」或「局部域偏导缺失（`sensitivity` 退出码 `2`）」；直方图强制披露完整请求分母（`plotted K of M values`）并单独列出 `ERROR` / `OUT_OF_MODEL` 异常样本计数槽；当 `config.compensation.enabled` 开启时，即使全部补偿评价因光瞳裁切或越界返回 `OUT_OF_MODEL`（有效补偿样本数为 `0`），`sensor-mtf` 与 `kit-targets` 归一化报告与直方图仍强制保留 `compensated` 阶段（`passFraction: 0`、完整请求分母与异常计数），绝不静默回退展示 `As-Built` 基准良率；后焦垫片行程 `focusShimBoundsMm: [lo, hi]` 保留完整双精度浮点边界并严格钳制于 `[lo, hi]` 内（不做 6 位小数舍入越界，窄非跨零亚微米区间如 `[1e-7, 4e-7]` 绝不舍入塌缩为 `0.0`）；启用 `physical_groups` 时构建覆盖全部活动自由度的完备划分（同批次折射率 `shared`、二维圆盘联合偏心/倾斜 `radial`、表面面形 `surface_pv`），`validateToleranceConfig` 与 `resolvePhysicalGroupsPartition` 严格拒绝同组跨通道、单通道内及跨组的重复参数引用并校验每个活动自由度恰好出现一次，同时支持基于已完成公差目录的 `os-optics-kit sensitivity --intervene` 固定误差组良率归因。
  - **真比例 2D 光学剖面弦差上界、反射后向延伸、倾斜光阑与延迟指针捕获**：`Prototype 2D` 与 `Multi-Config` 光学剖面在计算后优先采用 Engine `opensci.optical_section` 1.0 的 `CLEAR_APERTURE` / `RIM` 精确点列，计算前预览及离轴排除元件采用弦差 `<= 0.002 mm` 自适应递归细分，并在元件局部旋转三维坐标系内完成预览光线曲面求交、矢量 Snell 折射与反射（含无观察面单平面反射镜 `traced: 'REFLECTED'` 时按射线自身方向余弦 `dzProj < 0` 向 `-Z` 真实反射延伸，绝不反向穿透镜面）；倾斜孔径光阑（`APERTURE_STOP` `tiltRad !== 0`）在画布与导出 SVG 中均按局部旋转后的真实上下挡片端点绘制（且前置倾斜光阑不劫持下游共轴光具座基准轴）；`PrototypeSectionCanvas` 采用 `3px` 拖拽阈值延迟指针捕获并在真实拖动后抑制合成 `click`，完整保留剖面镜片/光阑/靶面/引线的普通单击选中与属性面板联动；本地 `optical_scene.glb` 二进制 glTF 2.0 解析器严格按 XYZW 四元数与节点层级矩阵还原三维半透明光学实体网格，且 `OpticalLayout` 的 GLB 加载 `useEffect` 与自身写入的加载缓存状态解耦（避免首次切至 `3D GLB` 时因 `loading: true` 触发 cleanup 自取消）。
  - **波动衍射成像、离焦曲线、高 NA 矢量焦场、实景卷积、断续扇形像差与鬼像完备性**：`results imaging`、`through-focus-imaging` 与 `focal-field`（Richards-Wolf 高 NA 矢量衍射焦场，披露纵向 $|E_z|^2$ 占比与 Parseval 能量残差）严格校验每个物理量的 `state === 'KNOWN'` 并对二维数组做能量守恒分块均值降采样（`<= 64×64`）；`ThroughFocusResult` 与 `FieldAberrationsResult` 均按连续有效区间（`splitValidPolylineSegments`）分段绘制独立 `<polyline>` 与孤立点 `<circle>`，绝不跨 `null`/非 `KNOWN` 缺口桥接伪连续曲线；UI 分析表单（`buildAnalysisQueryRequest`）与 `RimeAgent` `analyze_simulation` schema/规范化器统一严格对齐 `validateAnalysis` 契约（`throughFocus.focus_offsets_mm`、`focalField` `mode: 'uniform'|'handoff'` 与 `LINEAR_X`/`CIRCULAR_RIGHT`/`UNPOLARIZED`、`imageSim` `preset`/`resolution_px`/`field_width_deg`/`field_height_deg`/`pixel_pitch_mm`/`launch_grid`/`exposure`，以及 `handoff` 保留必选 `monitor` 并以可选 `element` 附加元件通光孔径）；`image-simulate` 在三谱线及以上多色光源上调用完整三色 `os_optics_kit.image_simulation.simulate`，在单/双谱线激光源上严格按已配置真实谱线调用 `trace_geometric_psf_grid` 与 `render_geometric_image` 并标注 `spectral_mode`（配纯 Python 标准库 RFC 2083 PNG 编码，免除可选 `Pillow` 依赖，绝不虚构未声明波长）；`os-optics-kit fans` 渲染器与 SVG 导出器在遇到 `null` 瞳面截断/遮拦采样点时严格按连续有效区间分段绘制独立 `<polyline>`（绝不跨遮拦空隙桥接伪连线）；`results ghosts` 准确读取 `completeness.complete` 与 `completeness.not_followed` 披露二次反射追迹完备性。
  - **第一性原理三维旋转空气净隙、显式构型校验、参数扫描与设计树可逆检出**：第一性原理工程台账在计算相邻元件轴向空气间隔（`airGaps`）时完整合成组件与 `COMPOUND` 子成员的三维 `quaternion_wxyz` 旋转变换（正确处理 180° 翻转安装镜片），并对折叠/非共轴光路显式标记 `airGapsApplicable: false` 而不给出伪造负净隙；`runDfx` 等多构型筛查入口在调用方显式传入不存在的 `configuration` 时立即在建任务前报错拒绝，绝不静默回退至首个构型；`os-optics-kit node` 设计树检出（`checkoutToActiveProject`）与预览（`previewCheckout`，在临时副本执行只读检出不移动真实 `HEAD`）均强制通过真实 `os-optics project check` 复核并写入带 `.backup-<uuid>` 的可逆 `Ctrl+Z` 撤销栈。

### 4. 运行时分层与全离线环境自举设计

- **核心三包与可选扩展分层**（`src/main/engine.ts`、`src/main/runtime-state.ts`）：`Engine.doctor()` 与候选环境冒烟校验将 `os-optics`（`0.19.0`）、`os-optics-kit`（`0.10.0`）与 `os-optics-lens`（`0.4.0`）列为强制就绪核心包，而将 `os-optics-lc`（`0.3.0`）降级为可选液晶物理建模扩展（在环境状态页与 `capabilities` 中如实披露安装状态，确保已知 LUT 的 LCOS 与 DMD 衍射调制工作流仅依赖核心三包即可运行）。
- **零外网全离线 Bundle 自举**（`scripts/bundle-offline-runtime.mjs`、`build/electron-builder.offline.json`、`src/main/engine.ts`）：离线打包脚本通过随附 `uv` 基于 `.runtime/python` 受管 CPython 3.12 临时创建独立 `--seed` 下载虚拟环境（不假设干净 `.runtime/venv` 预装 `pip`），执行 `--only-binary=:all: --require-hashes` 哈希校验下载并生成 `rimeoptics.offline_runtime_bundle`（`schemaVersion: 1`）清单，归档离线 wheelhouse、受管 Python 3.12 与种子 `catalog` 至 `resources/offline-runtime/`；`Engine.setup()` 探测到有效离线清单后，直接从本地受管 Python 创建隔离虚拟环境，以 `uv pip install --no-index --find-links` 离线安装锁定依赖并原子复制种子 `catalog`，全程不发起任何外部网络请求。

## 已实现子系统与代码覆盖矩阵

| 子系统 | 核心职责与已交付能力 | 主要代码路径 | 归属规格 |
| :--- | :--- | :--- | :--- |
| **桌面壳层、国际化与通用交互** | 单窗口三栏布局（左侧「项目资源管理器 / 属性」双标签复用边栏、中央「原生组件 / 光路 / 分析」标签页、右侧「AI 协同」独立常驻边栏、底部命令任务抽屉与全局状态栏）、浅色/深色主题、中英双语切换（`zh-CN` 默认，原生字段与科学状态保持原文）、无损默认折叠 `JsonFold`、11 款内置模板与规格简报新建向导 | `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src.tsx`, `src/renderer/new-project-modal.tsx`, `src/renderer/json-fold.tsx`, `src/renderer/i18n.tsx`, `src/shared/i18n.ts`, `src/main/native-i18n.ts` | `rimeoptics-ui`, `rimeoptics-architecture` |
| **原生模型编辑与可移植资源** | 全局 XYZ 位姿表、`SURFACE_SEQUENCE` 表面曲率/顶点 Z/口径/圆锥系数/偶次非球面 A4–A18/介质材料、插删表面、共享模型 `all` vs `instance` 克隆隔离、目录件转声明模型（`model-from-catalog`）、多构型（`configurations`）叠加编辑、声明资源校验修复、便携目录导入导出 | `src/main/workspace.ts`, `src/main/model-editor.ts`, `src/main/native-edit.ts`, `src/main/project-store.ts`, `src/main/project-resources.ts`, `src/main/portable-project.ts`, `src/renderer/model-editor.tsx`, `src/renderer/pose-projection.tsx` | `rimeoptics-model-editing` |
| **私有光学运行时、可选包与全离线治理** | 按需引导 SHA-256 校验版 `uv.exe`（`0.14.0`），隔离安装受管 Python 3.12 与散列锁定的核心包 `os-optics 0.19.0`、`os-optics-kit 0.10.0`、`os-optics-lens 0.4.0` 及可选扩展 `os-optics-lc 0.3.0`（`doctor()` 将 `os-optics-lc` 降级为可选液晶物理能力标签，不阻塞核心与 SLM/DMD 工作流）；支持从 `resources/offline-runtime/`（`manifest.json` + 离线 wheelhouse + 受管 Python + 种子 `catalog`）执行零联网 `uv pip install --no-index --find-links` 全离线初始化；候选环境下载、冒烟验证、空闲原子切换与回退；持久任务登记、进程树取消与脱敏诊断导出 | `src/main/engine.ts`, `src/main/runtime-state.ts`, `src/main/operation-history.ts`, `src/main/task-registry.ts`, `src/main/task-execution.ts`, `src/main/task-path.ts`, `src/main/quit-coordinator.ts`, `scripts/bootstrap-runtime.mjs`, `scripts/bundle-offline-runtime.mjs`, `build/electron-builder.offline.json`, `resources/runtime/requirements.lock` | `rimeoptics-architecture`, `rimeoptics-upstream` |
| **物理追迹、真比例剖面、3D GLB 实体与科学分析** | 多构型 `project run` 场景、Engine `opensci.optical_section` 1.0、`inspect_optical_solids` 与 `optical_scene.glb` 三维实体提取；真比例 2D 光学剖面（`Prototype 2D`，含 `3px` 延迟指针捕获单击选中、倾斜光阑挡片与反射后向光线）、共享像面 $Z=0$ 多构型对齐叠排（`Multi-Config`）、`3D GLB Solid` 半透明实体渲染器（纯 TS 二进制 glTF 2.0 网格解析 + 深度排序画家着色 + 追迹光束叠绘）及 XY/XZ/3D 正交线框；`describe` / `power-budget` / `targets` / `readings` / `rays` / `wavefront` / `sensor-imaging` / `chromatic-aberration` / `imaging` / `through-focus-imaging`（离焦衍射 MTF 曲线与最佳焦面偏移）/ `focal-field`（高 NA 矢量衍射焦场 XY/XZ 辐照度与 $|E_z|^2$ 纵向分量）/ `field-aberrations`（子午/弧矢场曲与畸变）/ `image-simulate`（2D 几何 PSF 靶标卷积成像）/ `handoff`（外部物理光学交接包）/ `ray-fans`（按 `null` 遮拦缺口严格分段的横向像差与 OPD 扇形图）/ `ghosts`（二次反射鬼像风险图与 `completeness.complete` 完备性台账）；第一性原理三维旋转空气净隙/回转体积/质量台账、`dfx check` 筛查与 `os-optics assembly plan` 光机装配 BOM 规划；JSON 与出版级 SVG 导出 | `src/main/science.ts`, `src/main/science-export.ts`, `src/renderer/science-view.tsx`, `src/renderer/prototype-layout-view.tsx`, `src/renderer/glb-solid-viewer.tsx`, `src/renderer/sensor-view.tsx`, `src/renderer/chromatic-view.tsx`, `src/renderer/wave-aberration-view.tsx`, `src/renderer/p2-wave-field-view.tsx`, `src/renderer/dfx-sweep-view.tsx`, `src/renderer/interop-modulator-view.tsx`, `src/renderer/optical-icons.tsx`, `src/renderer/science-history.ts`, `src/shared/prototype-layout.ts`, `src/shared/glb-solid-scene.ts`, `src/shared/wave-aberration.ts`, `src/shared/p2-wave-field.ts`, `src/shared/engineering-ledger.ts`, `src/shared/sensor.ts`, `src/shared/science-shapes.ts` | `rimeoptics-ui`, `rimeoptics-architecture`, `rimeoptics-opensci-audit` |
| **离线处方库、多处方对比、CSV 导入与科学联用** | 离线 SQLite + 双语同义词检索 `os-optics-lens` 处方库（分面、数值区间、目标焦距邻近排序、游标分页、`UNCONFIRMED` 显式开关）、`2..10` 份处方并排对比矩阵（`os-optics-lens compare`，完整保留 `comparable` 与 `differs_by` 口径告警）与 21 个 `os-optics-kit` 案例检索；预览面板内置即时真比例 2D 光学剖面与多构型叠排；`.zmx`/`.seq`/`.len`（`--unknown-glass refuse`）与 `csv-surface-table/1`（`.csv` 目录玻璃查表 + `project check` 校验）处方审计导入；`os-optics interop list/show` 外部科学包交接目录、`os-optics-kit modulator profiles/profile`（LCOS/DMD 空间光调制器档案）与 `os-optics project network`（`opensci-linear-optical-network/v1`）导出；`.zmx`、`manufacturing` 与 `tolerance-report` 审计导出 | `src/main/interop.ts`, `src/main/resource-notices.ts`, `src/renderer/resource-panel.tsx`, `src/renderer/resource-preview.tsx`, `src/renderer/interop-modulator-view.tsx`, `src/shared/interop.ts` | `rimeoptics-resources-interop` |
| **公差物理分组、干预归因、设计树与有界优化** | 双模公差与灵敏度工作流（原生声明目标 `os-optics-kit tolerance / sensitivity` + 成像镜头 `sensor-mtf` 双密度收敛复色最差视场 MTF + PCG64 固定种子 + `Standard / Precision / Alignment` 三档预算 + `physical_groups` 完备物理耦合划分：`shared` 同炉折射率、`radial` 二维圆盘偏心/倾斜、`surface_pv` 面形 + 精确不越界 `[lo, hi]` 后焦垫片补偿 + `sensitivity --intervene` 固定误差组良率归因）；1D 曲线与 2D 热力图参数扫描；带 `best.candidate` 重放等价校验与 `project check` 门禁的通用多变量有界 `os-optics-kit optimize`；隔离于 `.rimeoptics/design-tree/` 的 `os-optics-kit node` 多方案分支设计树（`commit`、`solution`、`mark`、`diff`、`reproduce`、只读预览与支持 `Ctrl+Z` 的可逆 `checkout`） | `src/main/tolerance.ts`, `src/main/engineering-suite.ts`, `src/main/design-tree.ts`, `src/main/optimization.ts`, `src/renderer/tolerance-view.tsx`, `src/renderer/dfx-sweep-view.tsx`, `src/renderer/design-tree-view.tsx`, `src/renderer/optimization-panel.tsx`, `src/shared/tolerance.ts`, `src/shared/design-tree.ts`, `src/shared/engineering-ledger.ts`, `src/shared/optimization.ts` | `rimeoptics-architecture`, `rimeoptics-opensci-audit`, `rimeoptics-upstream` |
| **内置 RimeAgent AI 协同面板** | 右侧独立常驻边栏，Main 托管 `openrime/RimeAgent`（`0.9.0`，单轮工具迭代上限 `maxIterations = 999`）、BYOK（`openai_compatible`/`anthropic`/`ollama`）、流式连接韧性（`Accept: text/event-stream`、`net::ERR_CONNECTION_CLOSED` / TLS 握手失败自动回退 Node OpenSSL 并经专用单次 `https.Agent` 复用系统 HTTP `CONNECT` 代理隧道、对 101/204/205/304 无响应体状态安全构造 `null` body 并捕获响应转换异常、`teardownSSEStream` 在所有 SSE 退出路径先非阻塞取消读取器并中止请求控制器再释放锁与解绑外部取消信号、输出后断流/截断 EOF 经 checkpoint 与已提交 `tool_exec` `stateChange` 链核验区分 Agent 自身合法写事务与外部修改后自动续接及一键继续运行）、多轮工具执行实时回显（`consumeStreamAttempt` 在 `run_started`/`run_resumed`、`message_end` 与 `tool_result` 持久边界同步推送运行态 `state` 快照，Renderer 统一通过 `applyAgentStreamPacket` 实时展示并保留每轮工具调用芯片与 `✓`/`✕` 执行结果，不在连续自动执行时丢失历史工具状态）、按需只读查阅 `os-optics-kit skills`（`consult_optical_skill`）、多处方并排对比（`compare_library_lenses`）、乐观状态链绑定（`<projectSha256>@<envId>`）、长会话领域摘要压缩、处方库等比缩放落地、`.zmx` 与 `csv-surface-table/1` CSV 处方审计编译落地、项目/模型探查直接披露权威光路表面 ID 与 `APERTURE_STOP` 开口参数（含 `COMPOUND` 复合体 `<instanceId>/<memberId>-<surfaceId>` 如 `LENS/STOP-stop`）、全谱系仿真与高阶波动/离焦/矢量焦场/实景卷积/光束交接分析（`analyze_simulation` 规范化无歧义 `stop_surface_id` 别名并提取嵌套 `stop_surface_id`/`observation_id`，歧义或不存在表面绝不猜测而交由 Engine 权威拒收，并附 `STOP_UNKNOWN`/`STOP_REQUIRED` 恢复引导）、DFX 筛查、光机装配规划（`plan_optomechanical_assembly`）、线性光学网络导出（`export_linear_optical_network`）、1D/2D 扫描、含 `physical_groups` 的公差与 `--intervene` 干预归因（`run_tolerance_intervention`）、`.rimeoptics/design-tree/` 沙箱设计树分支提交/对比/复现（`manage_design_tree`）及检出（`checkout_design_tree_node`）、`edit_optical_model` 参数规范化（兼容 snake_case / 简写字段 / `surface.medium` 自动转为 `medium` / `surfaceIndex` 解析，并保留共享模型显式 `scope` 门禁）以及默认免弹卡自动执行写事务（可随时切换回“逐项审批”可视化 Diff 审批卡模式） | `src/main/agent-service.ts`, `src/main/agent-tools.ts`, `src/main/agent-store.ts`, `src/main/agent-backend.ts`, `src/renderer/agent-dock.tsx`, `src/shared/agent.ts`, `src/shared/agent-context.ts` | `rimeoptics-agent-dock` |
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

## OpenSci 对标路线图交付状态与外部边界（Phase P0–P3 全量落地）

对照 `https://opensci-optics.com/` 工程生态审计（完整架构记录见 [docs/opensci-audit.md](docs/opensci-audit.md)），**Phase P0、Phase P1、Phase P2 与 Phase P3 全部规划子系统均已完成代码交付、独立审查加固与实时 `.runtime` 集成验证**：

1. **Phase P0 & P1（真比例 Prototype Layout、蒙特卡洛公差/灵敏度、第一性原理实体/DFX 台账、核心波动/扇形/鬼像分析、1D/2D 扫描与通用优化）**：已交付并完成 10 项边界不变量加固（含 `best.candidate` 重放等价采纳绑定、未知显式 DFX 构型拒绝、亚微米非跨零补偿行程精确钳制、全失败补偿零良率保留、剖面 `3px` 延迟指针捕获单击选择、三维四元数旋转轴向空气间隔计算、单反射镜 `-Z` 反射预览射线、倾斜光阑挡片、鬼像 `completeness.complete` 完备性标志及扇形像差 `null` 缺口分段折线）。
2. **Phase P2（扩展波动/焦场/实景卷积、多处方对比与 CSV 导入、物理耦合公差分组与干预归因、`os-optics-kit node` 设计树）**：已接入 `through-focus-imaging`、`focal-field`、`field-aberrations`、`image-simulate`（兼容多谱线 RGB 与单/双谱线激光源，内置纯标准库 PNG 编码）、`handoff`、`os-optics-lens compare`（`2..10` 处方并排对比）、`csv-surface-table/1` 导入、`physical_groups`（`shared` / `radial` / `surface_pv`）完备划分、`sensitivity --intervene` 归因以及隔离在 `.rimeoptics/design-tree/` 下的多分支设计树工作台与 `RimeAgent` 协同工具。
3. **Phase P3（三维 `optical_scene.glb` 半透明实体查看器、光机装配规划、科学联用/调制器目录、可选 `os-optics-lc` 与全离线发行包）**：已在光路面板集成零外部引擎依赖的二进制 glTF 2.0 半透明实体渲染器（`glb` 投影模式），接入 `os-optics assembly plan`（支持自定义 `opensci.public_mechanical_catalog` 1.0 JSON 与设计/采购 BOM 汇总；当运行时机械件目录处于上游 `NOT_OFFERED` 状态时如实报告目录前置要求）、`os-optics interop list/show`、`os-optics-kit modulator profiles/profile`、`os-optics project network`（`opensci-linear-optical-network/v1`），将 `os-optics-lc` 调整为可选扩展包，并提供 `npm run runtime:bundle-offline` 与 `electron-builder.offline.json` 全离线一体式打包流水线（冻结的 `window.project` Preload 39 键契约保持零膨胀）。
