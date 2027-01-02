---
id: rimeoptics-agent-dock
type: module-design
status: active
title: RimeAgent collaboration dock and durable execution contract
parent: rimeoptics-architecture
references: [rimeoptics-ui, rimeoptics-model-editing, rimeoptics-resources-interop]
covers:
  - src/main/agent-service.ts
  - src/main/agent-tools.ts
  - src/main/agent-store.ts
  - src/main/agent-backend.ts
  - src/renderer/agent-dock.tsx
  - src/shared/agent.ts
  - src/shared/agent-context.ts
---

# RimeAgent 协同面板与持久化执行契约

## 职责与上游身份

RimeOptics 右侧独立常驻的 `AI 协同`（Agent Dock）面板内置智能体采用 [`openrime/RimeAgent`](https://github.com/openrime/RimeAgent) 领域中立运行时（`0.9.0`，固定修订 `d02c6744db72586b696a28ed93b7c6acda4edb34`，通过 HTTPS 不可变归档加 SHA-512 完整性锁定，并在 `electron-vite` 主进程构建中内联编译）。

- **Main 托管运行时**：`createAgentRuntime` 实例运行在 Electron `main` 进程（[agent-service.ts](../src/main/agent-service.ts)），直接同步读取 `ProjectStore` 的权威字节快照，不放宽 Renderer 的 `connect-src 'self'` CSP，也不向 Renderer 暴露 API 凭据或任意文件路径。
- **窄 Preload IPC**：Renderer 仅通过冻结的 `window.project.agent(request)`（经 [agent.ts](../src/shared/agent.ts) 严格精确键校验）发送受控动作，并通过 `window.project.onAgentEvent` 订阅流式文本增量、工具状态与会话视图快照。

## 会话存储与凭据边界

1. **项目旁置存储（`.rimeoptics/agent/`）**：
   - 已打开项目时，会话历史、Checkpoint、工具结果 Artifact 与幂等重放 Ledger 均保存在 `<projectDir>/.rimeoptics/agent/projects/<slug-hash>/` 下（[agent-store.ts](../src/main/agent-store.ts)）。
   - 同目录下多个原生 `.json` 项目各自拥有独立的 `scopeId`、会话索引与 Ledger，互不串用。
   - 所有目录与文件读写均做祖先符号链接/重解析点拒绝校验（`lstat` + `realpath`），在原子替换前严格校验序列化 `Buffer` 字节上限（单文件 `<= 16 MiB`），并对持续增长的 `entries`、`checkpoints` 与项目共享 `ledger` 提供 `4 MiB` 自动分片持久化（`<stem>.manifest.json` + `<stem>.part-NNNN.json`），同时扫描拒绝包含当前活动 API Key 的序列化内容。
   - 未打开项目（启动选型阶段）时使用内存级 `InMemorySessionStore` / `InMemoryArtifactStore` / `InMemoryLedger`，不向磁盘写孤立目录；一旦会话中通过 `load_library_resource_to_workspace` 或 `apply_native_project_design` 获批创建并打开新 `.json` 项目，当轮完成后经 `importSessionBatch` 一次性批量原子迁移该选型/设计会话的全部 `entries`、`checkpoints`、`ledger` 与 `artifacts` 至新项目的 `.rimeoptics/agent/` 旁置目录（避免长会话逐条重写磁盘导致的收尾卡顿），保持上下文不断裂。
2. **BYOK 模型接入与密钥保护**：
   - 首期支持三类 BYOK 接口（[agent-backend.ts](../src/main/agent-backend.ts)）：
     - `openai_compatible`（OpenAI 及各类兼容 `/v1/chat/completions` 的推理网关）
     - `anthropic`（Anthropic 官方及兼容 `/v1/messages` SSE 协议网关）
     - `ollama`（默认 `http://127.0.0.1:11434/v1`，免 API Key 本地推理）
   - 供应商配置保存在应用 `userData/agent-providers.json`，API Key 优先经 Electron 异步 `safeStorage`（`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`，Windows DPAPI）加密；若运行环境不支持系统凭据加密，密钥仅保留在主进程当次运行内存中，绝不明文落盘，也绝不进入 `.rimeoptics/agent/` 或回传给 Renderer（Renderer 仅见 `hasApiKey` 与掩码摘要）。
   - 主进程优先使用 `electron.net.fetch` 发起带 `Accept: text/event-stream` 与 `Cache-Control: no-cache` 头的流式 SSE 请求，自动继承操作系统网络代理配置；当 Chromium BoringSSL 遇到 TLS 握手失败或 `net::ERR_CONNECTION_CLOSED`（`net_error -100`）时，自动经 `session.defaultSession.resolveProxy` 解析系统 HTTP 代理规则并无缝回退至 Node.js 原生 OpenSSL 传输（HTTPS 代理场景通过独占单次 `https.Agent` 接管 `CONNECT` TLS 隧道并管理生命周期；支持最多 10 跳 Fetch 语义 `301`/`302`/`303`/`307`/`308` 重定向——`307`/`308` 保留方法与请求体、跨 origin 剥离 `Authorization`/`x-api-key`/`Cookie`/`Proxy-Authorization`、跳转前立即回收响应与代理隧道并按新 URL 重新解析代理；对 `101`/`204`/`205`/`304` 无响应体状态构造 `null` body 并立即回收连接，且在 `response` 事件中捕获任何 `Response` 构造异常转为 Promise rejection，避免未捕获异常逃逸至主进程，同时按 origin 短时缓存回退状态以避免重复握手超时）。
   - `RimeOpticsLLMBackend` 统一治理连接阶段与文本输出前的流式读取重试（默认最多 `4` 次指数退避，云端默认 `1M`（`1,000,000`）上下文窗口与 `32,768` 单次输出预算、本地 Ollama 默认 `128K`/`16K`，均可在设置面板按供应商配置并在 OpenAI 兼容接口拒收 `max_tokens` 时自动省略重发，覆盖 `net::ERR_CONNECTION_CLOSED` / `ERR_HTTP2_*` / 缺少协议终止标记的提前 EOF / 截断 `tool_calls` JSON / 仅含思考 token 或 `max_tokens` 耗尽导致的零文本零工具空响应），绝不将空响应静默视为 `done` 终止对话；将供应商返回的 HTTP 400/413/422 及 SSE 上下文超限错误归类为 `category: 'context_overflow', retryable: true` 以自动触发 `rimeagent` 的 `forceCompact` 摘要压缩、输出减半与 `filterTools` 三级上下文恢复；并在 OpenAI 兼容与 Anthropic 两条 SSE 生成器的全部退出路径（含收到终止事件后网关未关闭 HTTP 响应体、SSE 错误或消费端提前跳出）通过 `teardownSSEStream` 先以非阻塞方式执行 `reader.cancel()` 与 `controller.abort()`，再释放读取锁并解除调用方 `AbortSignal` 监听；`AgentService` 对单次运行配置 `AGENT_MAX_ITERATIONS = 999`（受上游 `RimeAgent` 严格要求 `Number.isSafeInteger(maxIterations)` 约束，拒绝 `Infinity`），以贯穿整次 `send`/`resume`/`resolveApproval` 执行、退避等待与异步会话轮换的 `runLifecycleAbortController` 确保任意恢复阶段点击停止均立即中止（同步调用 `operations.cancelActive()` 在写盘前立即中止活动子进程树，并在后端已空闲时立即回传并推送最新非 `running` `state` 快照以配合前端 `handleStop` 解除陈旧锁定状态）且绝不再发起后续模型请求或工具调用，并在输出后发生可重试断流、空响应或缺少终止标记的截断 EOF 时，先依据最新 checkpoint 与已提交 `tool_exec` 回执的 `stateChange` 链核验当前项目绑定（正确识别并放行本轮 Agent 自身已提交的合法写事务，同时对真正的外部越界修改保持 fail-closed 拦截），校验一致时自动执行最多 `2` 次保留历史上下文（含 `carriedSummary` 已压缩摘要而不重膨胀历史）的无缝续接；若工具执行后模型以 `run_completed` 结束但未输出任何最终总结，则自动触发一次续接交付提示；若仍未收束、触达迭代上限或重试耗尽，始终在会话流中展示显式告警/错误提示并暴露 `resumableRunId` 供一键继续运行（外部项目改动失配时在 UI 显式提示 `agent.interruptedStaleBanner`）。

## 状态链绑定、自动触发与差异审批契约

1. **`HostSnapshot` 与乐观状态链（Fail-Closed）**：
   - 活动项目的 `ExternalStateBinding` 为 `{ scopeId, version: "<projectBytesSha256>@<activeEnvId>" }`。
   - `authoritativeContext` 自动汇集当前项目结构、选中实体、固定的处方/案例参考（`pinnedResource`）、目标光学规格简报（`DesignBrief`）以及最新计算 `inputSha256` 与当前字节的一致性（`CURRENT` vs `STALE`）；长会话在 80% 预算阈值、供应商返回 `context_overflow` 或用户点击面板顶部一键 `压缩上下文`（`{ kind: 'compact' }`）时经 `rimeagent` `createContextManager` 与 `summarizeCompactedContext` 增量提取并持久化结构化摘要（保留用户原始光学约束、已完成工具结论、架构决策、失败工具与领域证据 ID 引用），同时将超长工具输出卸出至 `artifactStore` 供模型通过 `read_context_artifact` 按需分页加载；`AgentSessionView.contextStatus` 向面板实时回报已用估算 token、上限窗口、压缩次数与可加载产物计数。
   - 端到端交付纪律：系统提示词与续接引导要求智能体在承接设计任务后自主闭环完成落地、优化与仿真验证，并在结束前明确给出两类结论之一——交付经实测验证的完整可行设计，或基于实测光学证据明确判定约束不可同时达成并告知用户可量化的条件放宽/改型方案。
   - 常驻的顶层 `WorkspaceApp` 直接订阅 `calculation_completed`、`analysis_completed`、`tolerance_completed`、`dfx_completed` 与 `sweep_completed` 流事件，右侧 `AI 协同` 面板独占常驻，即使用户在 Agent 后台运行期间切至左侧“属性”视图或其他顶层导航页，最新光路、像质分析、实体/DFX 台账、1D/2D 参数扫描与公差/灵敏度图表仍实时同步至中央工作区；同时 `AgentService.consumeStreamAttempt` 在 `run_started`/`run_resumed`、含工具调用的 `message_end`、`tool_result` 与 `compaction_completed` 持久化边界即时推送运行态 `state` 快照（对最终纯文本 `message_end` 不提前推送 `running` 快照，避免在最终回复下方出现残留“正在思考”卡片），并在 `AgentService.handle` `finally` 与前端 `reconcileStateAfterFailure` 双向兜底确保异常退出时立即退出 `running` 态并恢复输入条；Renderer（`WorkspaceApp` 与 `AgentDockPanel`）统一经 `applyAgentStreamPacket` 消费 `tool_result` 与运行态 `state`（及时移出已完成工具、提交已落盘的助手轮次文本并保留全部历史 `⚙` 工具调用与 `✓`/`✕` 结果卡片），确保在默认免弹卡连续多轮工具调用期间每一步工具状态与结果均实时可见且不丢失。
   - 当用户在 GUI 手动编辑处方、执行 `Undo/Redo` 或外部修改文件导致 `version` 变化时，未决修改提案会自动标记 `staleBindingConflict` 并拒绝放行，防止覆盖人工修改。
2. **工具分级与审批策略**（[agent-tools.ts](../src/main/agent-tools.ts)）：
   - **自动执行（免审批）**：
     - 只读探查、对比、上下文产物加载与动态知识库：`inspect_project`（一并返回 `apertureStopFaceIds` 与 `trainFaceIds` 权威光路表面 ID）、`inspect_optical_model`（返回 `qualifiedFaceIds` 及 `APERTURE_STOP` 的 `opening_radius_mm`/`edge_radius_mm`/`plane_z_mm`）、`read_context_artifact`（按会话隔离列出并分页读取 `rimeagent` 上下文管理卸出的大工具产物 `artifactId` 与已压缩历史原始条目，支持 JSON 字符串产物解析、方括号索引语法，并在 `jsonPath` 命中失败时明确回报失败层级、数组有效下标范围或当前层级可用键列表）、`search_glass_catalog`（查询私有运行时 `os_optics.catalog` 真实公开玻璃/材料目录，经 Engine `design_index` 与 `ir_selection` 按名称、厂商、`nd`/`vd` 区间、玻璃图目标点 `(targetNd, targetVd)`、波段覆盖 `coversNm` 与指定波长透射率筛选，可选经 `copy_catalog_material` 返回可直接写入 `opensci.project` `model_materials` 的完整色散条目）、`consult_optical_skill`（按需只读查阅私有运行时内置 `os-optics-kit skills list/show` 权威光学工程参考手册，严格拦截路径穿越；当请求页返回 `PAGE_UNKNOWN` 时仅在 `known` 中存在唯一无歧义别名匹配时自动重定向，歧义或不存在页返回精简候选列表而不盲猜）、`search_lens_library`（离线处方库，保留 `UNCONFIRMED` 证据语义）、`compare_library_lenses`（调用 `os-optics-lens compare` 并排对比 `2..10` 份处方，保留 `comparable` 与 `differs_by` 口径提示）、`inspect_library_resource`（21 个 Kit 案例与处方详情）、`list_project_tasks`。
     - 非破坏性仿真、几何/波动/焦场/卷积/鬼像分析、DFX/光机规划、线性网络导出、参数扫描、公差干预、多目标优化、受控交付导出与沙箱设计树管理：`run_simulation`（发出 `calculation_completed` 事件，实时将工作台切换至“设计 → 光路”渲染真比例剖面与追迹光束）、`analyze_simulation`（支持 `describe` / `power-budget` / `targets` / `readings` / `rays` / `wavefront` / `sensor-imaging` / `chromatic-aberration` / `imaging` / `through-focus-imaging` / `focal-field` / `field-aberrations` / `image-simulate` / `handoff` / `glb-scene` / `ray-fans` / `ghosts`，发出 `analysis_completed` 事件；工具 schema 与 `src/main/science.ts` 严格对齐——含完整的 `sensor`/`chromatic` 嵌套字段定义、`throughFocus.focus_offsets_mm`、`focalField` `mode`/`wavelength_nm`/`numerical_aperture`/`focal_length_mm`/`polarization`、`imageSim` `preset`/`field_width_deg`/`field_height_deg`/`resolution_px`/`pixel_pitch_mm`/`launch_grid`/`exposure`、`handoff` 必选 `monitor` 与可选伴随 `element` 以及独立元件 `<instanceId>/<surfaceId>` / `COMPOUND` 复合体 `<instanceId>/<memberId>-<surfaceId>` 命名契约，并通过 `normalizeAgentAnalysisRequest` / `resolveStopSurfaceId` 提取顶层或嵌套 `stop_surface_id`/`observation_id`/`monitor`、规范化无歧义光阑别名以及 `sensor`/`chromatic`/`throughFocus`/`focalField`/`imageSim` 常见简写，对歧义或不存在的表面保持原值交由上游 Engine 返回权威 `STOP_UNKNOWN` 错误与恢复引导，并对非法 `sensor`/`chromatic` 键返回明确诊断）、`screen_dfx_manufacturability`（显式校验传入构型存在性，计算三维四元数旋转空气净隙/回转体积/质量台账与 `os-optics-kit dfx check` 筛查，发出 `dfx_completed` 事件）、`plan_optomechanical_assembly`（运行 `os-optics assembly plan` 并汇总设计/采购 BOM）、`export_linear_optical_network`（导出 `opensci-linear-optical-network/v1` 线性光学网络）、`run_parameter_sweep`（1D 响应曲线或 2D 热力图参数扫描，发出 `sweep_completed` 事件）、`run_sensitivity_analysis`、`run_tolerance_study`（支持 `physical_groups` 完备物理分组）与 `run_tolerance_intervention`（基于已完成公差任务的误差组固定干预良率归因）、`run_kit_optimization`（支持 `action="list_variables"` 发现可调变量/组件/观察面与 `action="run_generic"` 自定义变量集、上下界、`surface_asphere` 非球面系数及 `paraxial`/`solids`/`target` 多目标与 `mtf`/`solids`/`rays` 约束，无需预设 `targets` 即可优化成像/几何系统；写出候选并检验 `REPRODUCED` + `dense` 验证门，不覆盖当前项目文件）、`export_design_deliverable`（仅在 `<projectDir>/.rimeoptics/deliverables/<slug>/` 安全导出 `.zmx`、`manufacturing`、`tolerance-report` 或包含 `layout.svg`/分析 SVG/`loss-log.json`/`DELIVERABLE_MANIFEST.json` 的 `bundle` 交付包，强制 `createRimeopticsSubdirectory` / `assertSafeRimeopticsWrite` 防符号链接越界且不修改活动工程）、`manage_design_tree`（在 `.rimeoptics/design-tree/` 隔离沙箱内执行 `status` / `commit` / `startSolution` / `solutionStatus` / `mark` / `diff` / `reproduce`，不触碰活动工程文件）。上述工具记录 `ExecutionReceipt.operationId`，不改变项目 `stateChange`。
   - **默认免弹卡自动执行（可切换回“逐项审批”差异卡）**：
     - `AgentProviderConfigStore` 默认持久化 `autoApprove: true`（可在右侧 `AI 协同` 面板顶部一键切换 `自动执行（免弹卡）` / `逐项审批`），放开写操作工具权限不再反复弹卡打断协同设计；所有项目修改仍强制经过 `os-optics project check` 正逆校验、自动生成 `.backup-<uuid>` 并进入 `Ctrl+Z` 撤销栈。当用户手动切换为 `逐项审批`（`autoApprove: false`）时，下述工具恢复预检挂起并展示带 `proposalDigest` 的可视化 Diff 审批卡（其中预检阶段已判定参数非法的 `edit_optical_model` 不弹无效审批卡，直接向模型返回精确诊断自纠）：
     - 私有环境一键初始化：`prepare_private_runtime`（当 `.runtime` 尚未准备时，支持在线 `uv` 同步或内置 `offline-runtime` 零联网初始化并继续当前对话）。
     - 处方库/案例落地、CSV/ZMX 设计同步与设计树检出：`load_library_resource_to_workspace`（将 `os-optics-lens` 处方或 21 个 Kit 案例直接落地到当前工作台，支持按目标焦距 `scaleFactor` 等比缩放并保留 `.notices.json` 归属存证）、`apply_native_project_design`（支持 `.zmx`/`.seq` `--unknown-glass refuse` 审计编译、`csv-surface-table/1` CSV 处方目录玻璃编译、`os-optics-kit edit` 批量原子修改——经 `normalizeKitEditOps` 将纯有限十进制数字字符串自动规范为上游要求的 JSON 数字且不破坏非数字字段——及完整 `opensci.project` 2.0 JSON 写入）以及 `checkout_design_tree_node`（先在只读副本运行 `previewCheckout` 展示目标节点与当前项目的拓扑及 `project_hash` 前后对比，经真实 `os-optics project check` 验证后写入带 `.backup-<uuid>` 与 `Ctrl+Z` 撤销栈的原子事务）。
     - 权威项目细粒度写事务：`edit_component_pose`、`edit_optical_model`（通过 `normalizeAgentModelEdit` 规范化 snake_case 键名、数值字面量、简写属性、`surface.medium` 转 `medium`、`surfaceIndex` 解析与空 `configurationId`，仅通过 `isDirectlyMountedExclusiveModel` 对直接挂载于唯一组件且不存在任何 `COMPOUND` 成员引用的独占模型补齐默认 `scope="all"`，同时对多组件共享模型与全部 `COMPOUND` 子模型保留显式 `scope` 门禁与 `planModelEdit` / `validateMedium` 精确错误诊断）、`adopt_optimization_candidate`（强制重放 `best.candidate` 参数向量验证与待采纳候选项目语义等价后再通过 `os-optics project check` 复核提交）。
