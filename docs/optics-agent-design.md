---
id: rimeoptics-optics-agent-design
type: architecture-design
title: OS Optics Connect / Harness / Agent 对标分析与 RimeAgent 下一代演进设计方案
status: draft
parent: rimeoptics-architecture
references: [rimeoptics-agent-dock, rimeoptics-opensci-audit, rimeoptics-upstream]
covers: [src/main/agent-service.ts, src/main/agent-tools.ts, src/main/agent-backend.ts, src/main/agent-store.ts, src/renderer/agent-dock.tsx, src/shared/agent.ts, src/shared/agent-context.ts]
tags: [rimeagent, os-optics-harness, os-optics-agent, connect, multi-agent, evaluation, roadmap]
---

# OS Optics Connect / Harness / Agent 对标分析与 RimeAgent 下一代演进设计方案

## Responsibility

本设计规格（`status: draft`）系统梳理 [`https://opensci-optics.com/connect/`](https://opensci-optics.com/connect/) 接入指南、[`JunLin615/os-optics-harness`](https://github.com/JunLin615/os-optics-harness)（智能体工作台与运行时控制层）及 [`JunLin615/os-optics-agent`](https://github.com/JunLin615/os-optics-agent)（独立光学设计智能体发行版、Issue 12 多智能体团队宪章、FAREMA 消融实验框架与 C1/C2 自动化基准评测）的核心工程机制，与当前 **RimeAgent 双层体系**——即领域中立内核 [`openrime/RimeAgent`](https://github.com/openrime/RimeAgent)（`0.9.0`）和 RimeOptics 桌面光学智能体宿主层（`src/main/agent-*.ts`、`src/renderer/agent-dock.tsx`）——进行逐层对标，并给出保持既有安全/事务优势的下一代演进架构与分阶段实施方案。

## Boundaries

1. **领域中立内核与光学宿主职责严格二分**：
   - `openrime/RimeAgent`（独立仓库）仅下沉**与领域无关**的通用智能体原语：父子 Subagent 委派与整树级联取消、并发槽位门控（`CallGate`）、运行中即时用户纠偏队列（`runtime.steer`）、小模型死循环/纯文本伪工具调用防呆（`LoopWatch` / `writtenCall`）、短上下文自适应压缩策略、场景感知长程耐心退避（`ModelPatience`）及被动微秒因果观测回调（`RuntimeObserver`）；绝不引入任何光学概念、Electron API 或文件系统假设。
   - `RimeOptics`（本仓库 `src/main/agent-*.ts`、`src/renderer/agent-dock.tsx`、`src/shared/agent*.ts`）承载**光学领域策略与桌面产品体验**：三步模型连接探针、局域网 `NO_PROXY` 与 `LAN-only` 模式、`Autonomous / User-Directed` 双设计模式、`user` vs `assumed` 需求溯源、基于 `.rimeoptics/design-tree/` 隔离分支的多路线并行寻优与双阶段反锚定盲审、机器可核验 `outcome.v2` 终端交付卡、三级 `SKILL.md` 经验库、外部 AI 编程助手一键桥接导出器以及无界面确定性光学基准评测。
2. **只增不破的安全与科学不变量**：
   - **Preload 零膨胀**：严格保持 `Object.keys(window.project)` 冻结的 39 项顶层方法契约，所有新增智能体动作（连接测试、设计模式切换、运行中即时纠偏 `steer`、整树停止、技能管理、外部助手接入导出）统一复用 `window.project.agent(request)` 判别联合通道与精确键校验。
   - **零本地 HTTP 回环攻击面**：不引入 `os-optics-harness` 的 `@deepseek-ai/dsh` 外部 Web 服务或本地回环端口 iframe Viewer 池；继续依托 Electron `main` 直接驱动原生 React 双主题交互式 SVG 与二进制 `optical_scene.glb` 视图同步。
   - **强类型工具与正逆事务优先于裸 Shell**：不向模型开放不受控的通用 `bash`/`powershell` 任意命令执行器，从而从根源上消除 `os-optics-harness` 中通过正则解析 Shell 命令字符串及无法限制子进程外联的局限；全部写事务继续通过 `HostSnapshot`（`<projectSha256>@<envId>`）、真实 `os-optics project check` 正逆双校验、`.backup-<uuid>` 与 `Ctrl+Z` 字节级撤销栈闭环。

---

## 1. 三大外部参考源核心机制拆解

### 1.1 `opensci-optics.com/connect/`：通用 AI 助手接入协议与包职责红线

官网 `/connect/` 页面定义了面向 Claude Code、Codex、Cursor、DeepSeek Harness、WorkBuddy、Trae、Kimi、GLM 与 Qwen 等主流编码智能体的标准化本地光学工具链装载协议：

1. **三步授权装载闭环**：
   - **核心包与离线目录同步**：在 Python 3.11+ 环境安装 MIT 开源核心三件套 `os-optics`、`os-optics-kit`、`os-optics-lens`，执行 `os-optics catalog sync`，并以 `os-optics doctor`、`os-optics-kit skills list`、`os-optics-lens info` 三条命令完成引擎、技能清单与 2,805 份处方库自检。
   - **宿主规范化技能分发**：按不同智能体的技能目录规范（如 `.claude/skills`、`.dsh/skills`、`.agents/skills`），调用 `os-optics-kit skills install --dest <技能目录>` 安装内置 `optical-design` 权威技能包。
   - **经用户显式确认的记忆写入**：**先向用户披露拟写入的全局记忆/规则文件路径并获确认**（如 `~/.claude/CLAUDE.md`、`AGENTS.md`、`.cursor/rules`），再登记光学任务默认调用本地 OS Optics 工具链并以物理引擎返回结果为准的路由偏好。
2. **明确的包路由与物理建模边界（防误用纪律）**：
   - **镜头设计起点**：`os-optics-lens` 检索 → 导出原生 Project → `os-optics` + `os-optics-kit` 调优与公差验证。
   - **空间光调制器（已知相位 LUT 的 LCOS 与 DMD）**：仅使用 `os-optics` + `os-optics-kit`（`os-optics-kit modulator`、`modulator.lcos_phase`、`modulator.dmd_tilt`）。
   - **DMD 与 `os-optics-lc` 硬红线**：明确规定 **DMD 靠微镜机械偏转、不含液晶，绝不使用 `os-optics-lc`**；已标定 LUT 的 LCOS 同样永远不需要 `os-optics-lc`；仅当任务要求从液晶材料、盒厚、指向矢、驱动电压、电光效应或偏振第一性原理推导调制器响应时，才按需启用可选扩展包 `os-optics-lc`。

### 1.2 `os-optics-harness`：运行时组合、模型韧性、团队观测器与交互治理

`os-optics-harness` 在固定版本的 DeepSeek Harness（`@deepseek-ai/dsh`）之上构建了 `@os-optics/dsh-plugin-os-optics` 插件与分层 `cordis.patch.yml` 组合层，展现出极高水准的 Agent Harness 工程实践：

1. **双设计模式与无人值守硬门禁（`policy.ts` + `autonomy-guard.ts`）**：
   - 与 `os-optics-kit mode` 共用单一持久化配置（`settings.json` `design_mode`），提供 **`Autonomous`（自主设计，默认）** 与 **`User-Directed`（用户主导）** 双模式。
   - 在 `Autonomous` 模式下，运行时在 `tools/pre-execute` 与 `user-questions/request` 最前置拦截器上对**主智能体、所有子智能体及嵌套代码调用**一律拒绝提问工具与权限弹窗，返回结构化错误码 `USER_INPUT_UNAVAILABLE`，并在错误提示中明确告知模型“这是系统自主策略而非用户拒绝，请按工程判断做最合理选择、记入假设并继续推进”，从而在运行时层面保证**从提交设计简报到交付结果零人工阻塞**。
2. **小模型/本地推理防呆与长程耐心机制（`weak-model.ts`、`model-context.ts`、`model-patience.ts`、`connection-check.ts`）**：
   - **死循环检测器 `LoopWatch`**：对每步 `(toolName, args, resultContent)` 计算 SHA-256 摘要；排除耗时 `>= 5s` 的真实等待与后台运行作业，在上下文压缩（历史被折叠后重读合理）或新用户消息到达时清零；连续 `12` 步无任何新调用/新结果时主动以 `REPEATED_CALLS` 终止轮次，避免本地小模型无限空转。
   - **纯文本伪工具调用识别 `writtenCall` 与大小写纠偏 `meantTool`**：识别因 vLLM/Ollama/SGLang 未开启 `--tool-call-parser` 而被模型直接当正文输出的 `<tool_call>`、`[TOOL_CALLS]`、`<|python_tag|>`、`<function=...>` 或代码块 JSON 工具调用，拒绝将其静默当作正常回复结束，而是转为 `INVALID_TOOL_ARGUMENTS`（`CALL_AS_TEXT` -> `no-tool-calls`）触发重试与精确诊断；对仅大小写不一致的唯一工具名自动归一化。
   - **短上下文（32K/64K）自适应压缩策略 `shortPolicy`**：针对本地模型 `32,768` 上下文在大模型默认 `32K headroom` 规则下“永远无法触发压缩或每步都压缩”的缺陷，动态按 `window / 8` 缩放最小摘要预算与输出预留，并补充识别 vLLM（`decoder prompt ... longer than the maximum model length`）与 Ollama 的上下文溢出报错。
   - **场景感知的长程等待 `installModelPatience`**：严格区分**用户刚发消息等待首轮响应**（保持 ~15 秒快速失败以便用户立即知晓故障）与**已在运行中的多步无人值守任务/子智能体汇报**（对限流 429、5xx、超时、断流但非欠费/日配额耗尽的瞬态故障，按 `15s → 30s → 60s → 120s` 附 `±20%` 抖动与 `Retry-After` 持续等待最长 **30 分钟**，UI 单行显示下次重试倒计时；一旦用户发新消息则提前唤醒，点击停止则立即中断）。
   - **三步连接探针与 18 类双语故障分类**：由主进程执行 `路由校验 → 模型列表与本地服务真实上下文探测（对比配置值与 Ollama num_ctx / vLLM max_model_len，强制校验 >= MIN_CONTEXT_TOKENS 19,096）→ 携带单测试工具的真实微请求（校验模型是否真正返回 tool_calls）`，精确区分 `missing-key`、`auth`、`unknown-model`、`wrong-address`、`proxy`、`tls`、`no-tool-calls`、`context`、`cut-off` 等 18 类原因并给出中英文修复指引。
   - **局域网 `NO_PROXY` 豁免与 `LAN-only` 模式**：对 `127.0.0.1`、RFC1918 私网段（`10.x`、`172.16-31.x`、`192.168.x`）、`*.local`/`*.lan`/`*.internal` 及 `lan-model-hosts.txt` 自动绕过系统代理；开启 `LAN-only` 时彻底卸载联网搜索/抓取工具，并在 CI 中用 `netlog.mjs` Socket/DNS 预加载钩子证明零非回环外联。
3. **事件驱动的多智能体设计团队与双阶段反锚定评审（`team-observer.ts`、`delivery-review.ts`、`review-view.ts`）**：
   - **四角色职责与权限隔离**：`Lead`（主智能体：掌控目标、策略与方案集）、`Tactical Commander`（战术指挥官：独立推进单条设计分支路线）、`Staff`（参谋：仅只读与验证命令，无文件编辑、无再委派权，且被 `autonomy-guard` 强制禁止访问共享任务板 `STAFF_BOARD_DENIED` 以防先入为主锚定）、`Secretary`（智能秘书：整理团队记录但不垄断原始账本访问）。
   - **无硬编码步数阈值的事件观测器 `TeamObserver`**：不设“满 N 步必须组队”的机械配额，而是从真实执行结果提取五类**实质设计信号（Design Signals）**——开辟第二分支/路线（`routes`）、确立评价准则/启动架构与优化（`criteria`）、优化或扫描后仍有指标未达标（`unmet-after-optimisation`）、进入公差/灵敏度/DFX 制造阶段（`manufacturing`）以及写出最终结果（`terminal`）：
     1. 首次出现非终态实质信号时，向 Lead 注入**单次组织检查点通知**（委派路线 / 安排独立评审 / 记录独自继续的策略理由）；
     2. 若 Lead 忽略检查点且未记录策略决定、又继续执行高成本设计步骤，宿主自动通过真实 Kit 与 Subagent 通道补发**单次独立光学评审（Corrective Review）**；
     3. 在 Lead 结束轮次前（`delivery-review` & `review-coverage`），核查已完成评审与最新处方哈希（`project_changes_since_start`、`head_is_reviewed_project`）及需求变更（`mandate_changes_since_start`）的覆盖关系；若评审已因后续改处方而过期或从未评审，则在输出最终答复前提示补审或强制将未评审范围与物理指标分开如实声明。
   - **双阶段冻结盲审机制（Two-Stage Independent Review）**：使命评审（`mission`）第一阶段（`initial`）在全新上下文中仅接收**逐字原始用户需求**与按摘要中立命名的**原始实测读数（`case-0`、`case-1`）**，严禁读取 `.os-optics/team/` 历史、团队自定权重、解释与排名；直至第一阶段初判哈希封存（`sealed`）后，第二阶段（`disclosure`）才披露团队准则、排名与演化历史进行复核。
4. **并发会话隔离、运行中纠偏与整树急停**：
   - **需求与方案工作目录绑定（`design-binding.ts`）**：每个对话显式绑定 `(requirement d-<12hex>, solution <branch>, working folder)`，多会话或多分支共享同一工作区时结果、评审与交付物互不串扰。
   - **运行中排队消息即时注入 `Send now`（`WaitingMessage.tsx`）**：长任务运行中用户发出补充修正（如“波长改为 1550 nm”）时，无需杀死正在跑的仿真，一键 `Send now` 即可在下一步模型推理前插入引导。
   - **整棵会话树自底向上急停（`design-stop.ts`）**：先按最深子智能体优先顺序逐级中断全部 Helper 及超时转后台的子进程，再停止 Lead，并落盘停止标记在 `pre-step` 门禁拦截迟到的后台唤醒，直至用户主动发消息恢复。

### 1.3 `os-optics-agent`：终端交付契约、溯源防漂移纪律与零信任评测体系

`os-optics-agent` 仓库沉淀了自治光学工程在**交付物结构化、科学溯源纪律和实验可复现评测**上的完整方法论：

1. **机器可核验终端结果契约（`outcome.v2.schema.json` + `outcome.py`）**：
   - 每次设计任务结束必须生成经一致性校验的 `deliverable/outcome.json`：
     - **物理状态三态闭环**：`DELIVERED`（交付工程文件存在、内容哈希与首个保存运行 `runs[0].project_hash` 完全一致、全部需求均为 `MET` 或 `NOT_APPLICABLE`，且工程内不含任何 `assumed_*` 临时目标）、`INFEASIBLE`（物理极限或约束冲突，至少一项 `UNMET`/`INDETERMINATE` 且逐项附实测最优点与物理原因，同时保留最佳工程与运行证据）、`BLOCKED`（缺少不可替代的核心能力，写明 `blocker`）。
     - **正交独立的 `review` 审计块**：记录 `status`（`REVIEWED | PARTIAL | UNREVIEWED | NOT_REQUIRED | WAIVED`）、触发评审的原因 `required_because`、每份评审的发起者/评审者身份证明与基准节点 `basis`（`branch` + `node` + `project_hash`）、评审后处方/需求变更计数及 `unreviewed_scope`。**缺少评审绝不篡改物理达标结论，但也绝不允许智能体把未评审工作宣称为已评审**。
2. **需求来源溯源与防目标漂移纪律（Issue 12 宪章 & `workspace-instructions.md`）**：
   - **`user` vs `assumed` 严格标签化**：凡用户明确指定的起点、玻璃、方法、限值均标为 `user`，优先级高于一切技能手册与默认流程；凡智能体自行补充的寻优权重、扫描截断阈值、工作公差均标为 `assumed`（在工程目标中强制使用 `assumed_*` 前缀并在最终交付前剥离），防止前序会话的临时启发式假设在后续会话或交接中被误当作用户硬需求（Goal Drift）。
   - **`Fact` vs `View` 证据硬约束**：没有可重新打开的 `--evidence REF`（设计树节点、运行目录或文件散列）支撑的陈述一律只能记为可推翻的 `View`（观点），严禁记为 `Fact`（事实）；容量耗尽时的交接笔记（Handoff Note）明确打上“仅供方向导览（orientation only）”标签，继任实例必须从原始运行账本与设计树读取事实。
   - **单次工具输出 `<4 KB` 上下文预算纪律**：严禁向模型上下文倾倒完整 `ray_data.json`、`simulation_result.json`、`.glb` 或完整 Project JSON；评测器对超过 `4 KB` 的工具输出按每次扣 `2%`（上限 `20%`）施加 `tool_output_penalty`。
3. **三级私有技能沉淀与带反例退役（Principle 14）**：
   - 支持将实战验证过的设计方法按 `task -> project -> user` 三级提炼为 `SKILL.md`（包含适用条件、实测证据引用与已知反例）；淘汰失效方法时**标记为 `retired` 并保留失败原因与反例**而非直接删除，避免后续团队重复踩坑；查找优先级保证项目私有技能绝不静默覆盖官方核心技能。
4. **零信任确定性评测（`benchmarks/` + `oseval`）与 FAREMA / `runtime_trials`**：
   - 16 个覆盖顺序成像、自由空间高斯光束、光纤耦合、公差良率、三工位变焦、空间滤波、衍射极限不可行（`INFEASIBLE`）、商业软件专属报告受阻（`BLOCKED`）、渐晕、双分支优选、坏起点恢复与 CSV 供应商处方 DFX 改造的基准任务。
   - **完全不信任智能体自述的评分器 `oseval/scorer.py`**：强制用锁定的 `oseval/glasses.json` 权威 Sellmeier 参数替换模型提交的材料数据、重置 `20 °C / 101325 Pa` 标准空气环境、施加 `1.4×` 光束半径最小通光口径下限（防止靠缩光阑裁光斑作弊），独立重跑引擎核验每项物理指标；配合 `audit_trace.py` 审计零人工交互、配合 `check_contamination.py`（8-gram / 5-gram 与特征数字查重）严防基准题与内置案例数据污染；并提供 `FAREMA`（`L0` 单智能体 / `L1` 常规多智能体 / `L2` 双阶段盲审团队 / `L3` 全历史评审消融）与 `runtime_trials` 多并发团队显存/KV-cache/CPU 定标工具。

---

## 2. 全景架构对标：OS Optics Harness/Agent vs RimeAgent

### 2.1 RimeAgent（`openrime/RimeAgent` + `RimeOptics` 宿主）已有的五大领先壁垒（必须坚定保留）

在借鉴之前必须明确：RimeAgent 并非落后子集，而是在**桌面原生架构、状态一致性与安全边界**上显著优于基于通用 CLI + Web 服务拼装的 `os-optics-harness`：

| 维度 | `os-optics-harness` + `os-optics-agent` 做法 | `RimeAgent` + `RimeOptics` 现有实现优势 | 架构结论 |
| :--- | :--- | :--- | :--- |
| **1. 运行时宿主形态与本地攻击面** | 依赖外部 `@deepseek-ai/dsh` Web/Host 进程 + 最多 4 个 `127.0.0.1:<port>` 本地 HTTP Viewer 子进程 + 双层 `credentialless` iframe 与 HMAC 握手 | `openrime/RimeAgent` 纯 TypeScript 内核直接运行在 Electron `main` 进程内，**零本地监听端口**；计算产物直驱原生 React 双主题交互式 SVG 与纯 TS `optical_scene.glb` 三维渲染器 | **保留 RimeOptics 内嵌架构**，绝不退回本地 Web 端口 + iframe 方案 |
| **2. 工具执行契约 vs Shell 字符串刮取** | 智能体通过 `bash`/`pwsh` 调 CLI；宿主不得不写数千行正则（`shell-rules.ts`、`powershell-line.ts`、`verdict-exit.ts`）去猜模型跑了什么命令，且无法阻止脚本绕过规则或联网 | 提供 **26 个强类型 `DurableAgentTool`**（`run_simulation`、`analyze_simulation`、`edit_optical_model`、`search_glass_catalog`、`export_design_deliverable`、`manage_design_tree` 等），`shell: false` 参数数组调用，输入参数与退出码语义 100% 结构化可判定 | **保留强类型工具体系**；用强类型工具事件直接驱动团队观测器，比正则刮取 Shell 精确一个数量级 |
| **3. 状态链一致性与可逆编辑事务** | 直接覆写工作区磁盘上的 `project.json`，无字节级格式保留，无宿级正逆引擎双校验与 `Ctrl+Z` 撤销栈联动 | `HostSnapshot`（`<projectSha256>@<envId>`）乐观绑定 + `ExecutionReceipt` 连续 `before → after` 状态链 + 正逆双向 `os-optics project check` + `.backup-<uuid>` + `Ctrl+Z` 撤销栈 + 可切换可视化 Diff 审批卡 | **完整保留**，并扩展至多分支子智能体检出门禁 |
| **4. 凭据加密与分片持久化** | API Key 明文存于 `$DSH_HOME/.credentials.yaml` 或 `.env` | Windows DPAPI 系统级异步 `safeStorage` 加密 + `.rimeoptics/agent/` `4 MiB` 自动分片持久化 + 序列化期实时 API Key 泄漏扫描拦截 | **完整保留** |
| **5. Windows 企业代理与流式恢复韧性** | 依赖 Node `undici` 环境变量代理；断流后依靠通用重试 | `electron.net` 自动继承系统 PAC 代理 → TLS/断流无缝回退 Node OpenSSL `CONNECT` 代理隧道 + 已提交写事务状态链核验后的断流自动续接 + `read_context_artifact` 大产物按需分页回读 | **完整保留**，并融合 `ModelPatience` 与三步连接探针 |

### 2.2 十大高价值借鉴差距与分层落点矩阵

| 编号 | 值得借鉴的核心能力 | 来源依据 | 当前 RimeAgent 现状与短板 | 建议归属层 | 优先级 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **G1** | **三步模型连接探针（含 `tool_calls` 实测与本地服务真实上下文核验）+ LAN `NO_PROXY` / `LAN-only` 模式** | `harness/src/connection-check.ts`, `server-context.ts`, `docs/model-access.md` | `AgentDock` 保存供应商配置后无“测试连接”按钮；用户选了不支持工具调用或 `num_ctx=4096` 的本地 Ollama 模型、或局域网 vLLM 被系统 HTTP 代理劫持时，要等正式跑设计失败才暴露原始网络报错 | `RimeOptics` 宿主层（`agent-backend.ts` + `agent-dock.tsx`） | **P0** |
| **G2** | **小模型防呆三件套（`LoopWatch` 重复调用熔断、`writtenCall` 纯文本工具调用拦截、`shortContextPolicy` 短窗口自适应压缩）与 `ModelPatience` 长程等待** | `harness/src/weak-model.ts`, `model-context.ts`, `model-patience.ts` | `RimeOptics` 虽已拦截完全空响应，但尚未识别本地模型把 `<tool_call>{...}` 当正文打印（会被误判为已输出最终总结！），无相同工具参数+结果连续死循环熔断，`maxRetries=4` 短退避尚不支持长程无人值守 15–30 分钟耐心等待，且 16K–32K 小窗口下 `reserveOutputTokens` 易挤压有效历史 | `openrime/RimeAgent` 内核层 + `RimeOptics` Backend 配置 | **P0** |
| **G3** | **运行中排队消息即时纠偏（`runtime.steer` / `Send now`）** | `harness/src/client/WaitingMessage.tsx` | `AgentService.send()` 在 `hasActiveExecution()` 为真时直接报错拒绝；用户在长耗时公差/优化途中发现参数口误，只能点击 `Stop` 强杀整轮再重发 | `openrime/RimeAgent` 内核层 + `RimeOptics` UI | **P0** |
| **G4** | **`Autonomous` vs `User-Directed` 显式双设计模式 + `lensGuidance` 开关** | `harness/src/policy.ts`, `autonomy-guard.ts`, `agent/docs/zh-CN/workspace.md` | 仅有 `autoApprove: boolean`（控制写盘是否弹 Diff 卡），未区分“全程零打扰自主拍板并记录假设”与“遇到多路线分歧主动向工程师提问确认（`ask_design_question`）”，也无“禁止查库强制从零一阶推导（`lensGuidance: off`）”开关 | `RimeOptics` 宿主层（`agent-service.ts` + `agent-dock.tsx`） | **P1** |
| **G5** | **`user` vs `assumed`（`assumed_*`）需求来源溯源与防目标漂移纪律** | `agent/templates/workspace-instructions.md`, `outcome.py`, Issue 12 #9 | `DesignBrief` 与 `summarizeCompactedContext` 将用户硬约束与模型对话中自拟的中间目标混入同一 `constraints`/`decisions` 列表；模型为引导 `os-optics-kit optimize` 写入的辅助 target 可能残留在交付工程中被误认为用户需求 | `RimeOptics` 宿主层（`agent-context.ts` + `agent-tools.ts`） | **P1** |
| **G6** | **机器可核验终端交付契约（`outcome.v2` 兼容存证 + 交付前自检门禁 + UI 交付总结卡）** | `agent/workspace/schemas/outcome.v2.schema.json`, `scripts/outcome.py` | 仅靠 System Prompt 第 7 条软约束要求模型用中文总结达标情况，且 `endedWithoutFinalSummary` 只检查是否有非空文本；模型可能在修改工程后未重跑 `run_simulation`（快照 `STALE`）或残留 `UNMET` 目标时仍在自然语言中口头宣称“已达标” | `RimeOptics` 宿主层（新增 `finalize_design_outcome` 工具 + 交付门禁 + UI 卡片） | **P1** |
| **G7** | **父子 Subagent 委派内核、并发槽位门控（`CallGate`）与整棵会话树急停（`abortTree`）** | `harness/src/team-control/`, `design-stop.ts` | `openrime/RimeAgent` 目前是纯单智能体循环（`SWITCH_ROLE_TOOL_NAME` 仅在同一上下文内原地切角色），不支持隔离上下文的子智能体派生、按角色裁剪工具集、限制总并发推理路数及整树级联停止 | `openrime/RimeAgent` 内核层（`runtime/subagent.ts`） | **P1–P2** |
| **G8** | **事件驱动光学设计团队与双阶段反锚定独立盲审（`Lead / Branch Commander / Blind Staff Reviewer`）** | `harness/src/team-observer.ts`, `delivery-review.ts`, `review-view.ts`, Issue 12 | 单智能体自己设计、自己评估、自己写总结，容易陷入单一构型局部极小值与确认偏误（Confirmation Bias）；`.rimeoptics/design-tree/` 虽已落地但仅由单智能体串行调用 | `RimeOptics` 宿主层（基于 G7 Subagent + 既有 `DesignTreeService`） | **P2** |
| **G9** | **三级 `SKILL.md` 经验沉淀/反例退役 + 对标 `/connect/` 的「外部 AI 编程助手一键桥接导出器」** | `opensci-optics.com/connect/`, `harness/src/project-skills.ts`, Issue 12 #7/#14 | `consult_optical_skill` 仅只读查询 `.runtime` 官方静态技能，不支持项目级/用户级经验沉淀与失败反例归档；同时 RimeOptics 已内置完整校验版 `.runtime`，却未向用户本机的 Claude Code / Codex / Cursor 开放一键接入桥 | `RimeOptics` 宿主层（`agent-skills.ts` + 互操作/环境面板） | **P2** |
| **G10** | **被动因果观测流（`RuntimeObserver`）+ 16 题零信任自动基准评测与 FAREMA 消融套件** | `harness/src/run-observation/`, `agent/benchmarks/`, `oseval/scorer.py` | 现有 `agent.test.ts` 与集成测试验证状态机与工具正确性，但缺少端到端自然语言光学设计能力评分卡（锁定玻璃库重算、防裁光瞳作弊、`>4 KB` 输出惩罚、零交互审计与单/多智能体消融对比） | `openrime/RimeAgent`（观测钩子）+ `RimeOptics`（`scripts/eval-agent-benchmarks.ts`） | **P3** |

---

## 3. 分层架构设计方案（Core Engine 层 × RimeOptics 光学宿主层）

### 3.1 总体演进拓扑图

```mermaid
flowchart TB
  subgraph UI["Renderer (Sandbox + connect-src 'self' + 冻结 39 键 Preload)"]
    DOCK["AgentDockPanel\n• 设计模式切换 (Autonomous / User-Directed)\n• 三步连接诊断卡 & LAN-only 开关\n• 运行中排队消息 + Send Now 即时纠偏\n• 子智能体活动状态条 & 整树急停\n• 结构化 Outcome 交付验收卡"]
    CONNECT_UI["环境/互操作页：连接外部 AI 助手\n(一键生成 Claude Code / Codex / Cursor 接入提示词与规则)"]
  end

  subgraph HOST["RimeOptics Electron Main 光学智能体宿主层 (src/main/agent-*.ts)"]
    SVC["AgentService & ModePolicy\n(Autonomous 零提问门禁 / User-Directed 交互卡 / lensGuidance)"]
    PROBE["ConnectionProbe & LanProxyBypass\n(Route -> Models & Real Context -> Micro Tool Call -> 18 类双语诊断)"]
    OBS["OpticalTeamObserver (强类型工具信号驱动)\n• routes / criteria / unmet / manufacturing 信号分类\n• 组织检查点 & projectHash+mandateDigest 双基准评审覆盖核查"]
    OUTCOME["OutcomeVerifier & Store\n(项目旁置 outcomes/ 或未建项内存 InMemoryOutcomeStore\n按状态分级核验、1:1 需求与机器证据绑定、禁残留 assumed_*、独立记录 review)"]
    SKILLS["LayeredSkillProvider & ConnectBridge\n(Official Kit Skills + User Skills + Project Skills 含 retired 反例)"]
    TOOLS["28 个强类型 DurableAgentTool\n(既有 26 工具 + ask_design_question + finalize_design_outcome)"]
  end

  subgraph CORE["openrime/RimeAgent 领域中立内核层 (0.9.x -> 0.10.0)"]
    RT["AgentRuntime\n• runtime.steer() 即时队列注入\n• LoopWatch (12 步重复熔断) + writtenCall / meantTool\n• ShortContextPolicy (16K-64K 自适应预算)\n• ContextualPatience (首轮快败 vs 后台 30min 抖动退避)"]
    SUB["SubagentCoordinator & CallGate\n• spawn(fresh | fork) + per-role filterTools 硬白名单\n• maxDepth / maxActiveSubagents / maxConcurrentCalls\n• abortTree() 自底向上急停 + late-wake 门禁"]
    SINK["RuntimeObserver (可选零副作用微秒因果事件流)"]
  end

  subgraph ENGINE["私有受管 Python 3.12 光学运行时 (.runtime)"]
    PY["os-optics 0.19 + os-optics-kit 0.10 + os-optics-lens 0.4 (+ 可选 os-optics-lc 0.3)"]
    DT[".rimeoptics/design-tree/<slug-hash>/\n(多方案分支沙箱：Commander 仅写独立分支，Lead 复核后事务检出)"]
  end

  DOCK <-->|"window.project.agent / onAgentEvent"| SVC
  CONNECT_UI <-->|"window.project.interop / agent"| SKILLS
  SVC --> PROBE
  SVC --> OBS
  SVC --> OUTCOME
  SVC --> SKILLS
  SVC --> RT
  RT --> SUB
  RT --> SINK
  RT --> TOOLS
  SUB --> TOOLS
  TOOLS --> PY
  TOOLS --> DT
```

---

### 3.2 模块 A（`openrime/RimeAgent` 内核层）：运行中即时纠偏（`steer`）、父子委派与整树急停

在不引入任何领域概念的前提下，为 `openrime/RimeAgent` 扩展以下四项内核契约：

1. **运行中即时用户纠偏队列（`runtime.steer`）**：
   - 在 `AgentRuntime` 接口新增 `steer(userMessage: string, metadata?: { id?: string }): Promise<{ queuedSeq: number }>` 与 `discardSteer(id: string): boolean`。
   - **执行语义**：当 `runtime` 正在等待耗时工具（如 `run_tolerance_study` 或 `run_kit_optimization`）或处于流式生成阶段时，调用 `steer()` 不会中止当前在途工具事务（保障 `ExecutionReceipt` 状态链完整落盘），而是在当前工具批次完成、进入下一轮 `iteration.ts` 模型请求投影前，将排队的 `user_message` 原子写入 `sessionStore` 并触发 `run_steered` 事件。若当前处于 `ContextualPatience` 退避等待中，调用 `steer()` 立即唤醒等待并进入下一步推理。
2. **轻量级隔离 Subagent 协调器与并发门控（`SubagentCoordinator` & `CallGate`）**：
   - 新增领域中立 `createSubagentCoordinator({ maxDepth: 3, maxActiveSubagents: 8, maxConcurrentModelCalls: 4 })`：
     - **上下文模式**：支持 `contextMode: 'fresh'`（全新空白 `sessionId`，仅接收父级传入的 `brief` 与宿主按角色生成的 `authoritativeContext`，用于参谋独立盲审）与 `contextMode: 'fork'`（只读复制父级最新安全 Checkpoint 之前的已确认消息前缀）。
     - **角色工具硬白名单（Structural Role Isolation）**：子智能体实例化时由宿主按 `rolePreset` 注入不可越权的 `tools` 子集（例如 `reviewer` 预设物理上不挂载任何写操作工具、不挂载委派工具、不读取父级推理草稿），杜绝提示词级软限制被越界绕过。
     - **统一推理并发门控 `CallGate`**：父智能体、所有活跃子智能体及上下文摘要调用共享同一个 `CallGate(maxConcurrentModelCalls)` 信号量，单实例同一时刻至多 1 路在途请求，防止多路线并行打爆本地 vLLM/Ollama 显存或触发云端 API 瞬时 429 雪崩。
3. **整棵会话树自底向上急停（`abortTree`）与迟到唤醒门禁**：
   - `coordinator.abortTree(reason)` 按拓扑深度**最深子节点优先（deepest-first）**依次调用子 `runtime.abort()`、等待在途工具取消收束（上限 5s），最后中止根 `runtime`；同时置位持久化 `treeStopped` 门禁，任何迟到返回的子任务回执仅静默记入父会话收件箱而不自动触发父级新一轮模型请求，直至用户发送下一条消息或点击 `resume`。

---

### 3.3 模块 B（`openrime/RimeAgent` 内核层）：小模型防呆、短窗口自适应压缩与场景感知耐心退避

将 `os-optics-harness` 验证成熟的三项模型韧性机制提炼为 `rimeagent` 内置可选策略：

1. **`WeakModelGuard`（集成于 `runtime/iteration.ts` 与 `request-attempt.ts`）**：
   - **`LoopWatch`**：维护单轮内已见 `SHA-256(canonicalJson([toolName, args, result]))` 集合；耗时 `< 5000 ms` 且摘要已存在计为一次 `idleStep`，发生 `compaction` 或收到 `steer` 用户消息时清零；连续达到 `maxIdleRepeatSteps`（默认 `12`）时抛出 `NormalizedError({ category: 'model_output', code: 'REPEATED_TOOL_LOOP', retryable: false })` 并附明确诊断说明。
   - **`detectWrittenToolCall(text, offeredToolNames)`**：当模型返回 `finish_reason: stop` 且 `toolCalls` 为空时，扫描代码块外及单一 JSON 代码块内是否匹配 `<tool_call>`、`[TOOL_CALLS]`、`<|python_tag|>`、`<function=NAME>` 或 `{ "name": "<offeredTool>", "arguments": {...} }`；命中时拒绝伪正常完成，转为 `NormalizedError({ category: 'model_output', code: 'TOOL_CALL_AS_TEXT', retryable: true })`（首次附系统纠偏提示重试一次，仍失败则在 UI 精准提示“模型服务端未开启工具调用解析器 `--tool-call-parser`”）。
   - **`resolveMeantToolName(rawName, offeredToolNames)`**：当请求的工具名未精确命中但忽略大小写（或连字符/下划线互换）在当前可用工具集中有**唯一无歧义匹配**时自动归一。
2. **`ShortContextPolicy`（增强 `runtime/context-budget.ts`）**：
   - 当配置 `contextTokens <= 65_536` 时，若 `reserveOutputTokens` 占比超过 `contextTokens * 0.35`，自动按 `min(reserveOutputTokens, floor(contextTokens * 0.25))` 钳制单次请求输出预留，并将最小有效历史预算保底为 `max(2048, floor(contextTokens / 8))`，确保 `16K / 32K` 本地 Ollama/vLLM 模型既不会在首轮因预留过大报错，也不会在长对话中无法找到安全压缩切点。
   - 在 `isProviderContextOverflowError` 中增补 vLLM（`decoder prompt (length ...) is longer than the maximum model length`）与 Ollama（`prompt is longer than the context length`）特征匹配。
3. **`ContextualPatiencePolicy`（增强长程运行恢复）**：
   - 区分两类调用点：
     - **交互首步（`stepIndex === 0 && !isResumed && !isSubagent`）**：保持当前快速退避（4 次重试约 10–15s），让守在屏幕前的用户立刻看到配置/网络错误。
     - **自主运行中途或子智能体步骤（`stepIndex > 0 || isSubagent`）**：若该供应商本进程内曾成功响应过，且错误属于可自愈瞬态（`429 Rate Limit`、`502/503/504`、连接中断/超时，且错误正文**不含** `余额不足 / 欠费 / quota exceeded / daily limit` 等永久配额耗尽词），自动进入长程耐心等待（`15s → 30s → 60s → 120s`，附 `±20%` 随机抖动并尊重服务端 `Retry-After`，累计上限 `20–30 分钟`），期间通过流事件向 UI 推送 `{ kind: 'waiting_for_model', reason, nextRetryAtMs }`，支持用户发新消息提前唤醒或点击停止立即终止。

---

### 3.4 模块 C（`RimeOptics` 宿主层）：三步模型连接探针、真实上下文探测与局域网 `LAN-only` 治理

在 [src/main/agent-backend.ts](../src/main/agent-backend.ts)、[src/shared/agent.ts](../src/shared/agent.ts) 与 [src/renderer/agent-dock.tsx](../src/renderer/agent-dock.tsx) 中扩展模型接入体验（复用 `window.project.agent({ kind: 'testProvider', ... })`）：

1. **主进程三步连接自检（`RimeOpticsLLMBackend.testConnection`）**：
   - **Step 1（地址与代理解析）**：校验 Base URL 格式与当前生效代理路径（直连 vs 系统 HTTP `CONNECT` 代理），API Key 全程驻留 `main` 进程，回包严格经 `redactDiagnostics` 脱敏并截断至 `<= 300` 字符。
   - **Step 2（模型列表与本地服务真实上下文核验）**：探测 `<baseUrl>/models`（及本地 HTTP Ollama `/api/show` 或 vLLM 模型元数据中的 `max_model_len` / `num_ctx`）；若服务端实际加载上下文长度小于面板配置的 `contextTokens` 则返回黄色配置失配告警（提示在 Ollama 设置 `OLLAMA_CONTEXT_LENGTH`），若小于光学工具集最低启动门槛（`MIN_OPTICS_CONTEXT_TOKENS = 16,384`）则直接判定不通过。
   - **Step 3（真实微工具调用往返）**：发送一条极简请求并挂载唯一无副作用测试工具 `rimeoptics_connection_check`，验证模型与网关是否真正支持流式 `tool_calls` 返回（直接抓出“模型不支持工具调用”、“vLLM 漏加 `--enable-auto-tool-choice --tool-call-parser`”或“把工具写成纯文本”）。
   - **18 类双语故障归类**：将自检错误与对话中途 `run_failed` 统一映射至结构化 `AgentFailureClass`（`missing_key`、`auth_rejected`、`quota_exhausted`、`unknown_model`、`wrong_address`、`unreachable`、`proxy_failed`、`tls_failed`、`timeout`、`no_tool_calls`、`context_too_short`、`stream_cut_off`、`repeated_loop`、`rate_limit`、`server_error` 等），在失败气泡内直接提供“一键测试连接”与中英文修复建议。
2. **局域网模型自动 `NO_PROXY` 豁免与 `LAN-only` 模式**：
   - 在 `agent-backend.ts` 的 `parseElectronProxyRules` 前置判断中，对回环地址（`127.0.0.1`、`localhost`、`[::1]`）、RFC1918 私网地址（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、链路本地 `169.254.0.0/16`）及内网域名后缀（`*.local`、`*.lan`、`*.internal`）默认强制走 `DIRECT` 直连，并支持在供应商卡片配置自定义“内网直连免代理主机列表”，彻底解决企业开启系统代理后无法连接局域网 GPU 节点 vLLM/SGLang 的痛点。
   - 在设置中新增 **`仅局域网/离线安全模式（LAN-Only Mode）`** 开关：开启后拒绝向任何公网非私网域名发起模型请求，并在主进程同时禁止在线 `uv` 下载与在线更新检查，适配研究所/企业内网涉密光学设计环境。

---

### 3.5 模块 D（`RimeOptics` 宿主层）：双设计模式（`Autonomous / User-Directed`）与需求溯源防漂移契约

将当前单一的 `autoApprove` 升级为与 `os-optics-kit mode` 理念对齐的完整设计策略模型：

1. **双设计模式状态机（持久化于 `userData/agent-providers.json`）**：

| 策略维度 | `Autonomous`（自主设计模式，默认） | `User-Directed`（用户主导模式） |
| :--- | :--- | :--- |
| **交互提问工具 `ask_design_question`** | **运行时拒绝调用**（返回 `USER_INPUT_UNAVAILABLE`，指示智能体按光学工程惯例择优拍板、登记为 `assumed` 假设并在多解显著时用设计树开分支） | **开放调用**：遇到玻璃体系取舍、成本 vs 体积权衡或模糊指标时，在面板渲染单选/多选澄清卡片挂起等待工程师拍板 |
| **项目写操作审批门禁** | 默认免弹卡自动执行（每次写盘仍强制经 `os-optics project check` 正逆双校验、生成 `.backup-<uuid>` 并压入 `Ctrl+Z` 撤销栈） | 可选“逐项可视化 Diff 审批卡”或“仅检出/覆盖主项目时审批” |
| **多路线与独立盲审编排** | 遇到复杂任务信号时可自动在 `.rimeoptics/design-tree/` 派生分支探索并在交付前触发双阶段独立评审 | 不自动派生后台团队，完全按用户指令步进或由用户手动点选“发起独立光学评审” |
| **镜头库引导 `lensGuidance`** | 默认 `on`（优先检索 `os-optics-lens` 2,805 处方与 21 个 Kit 案例）；用户可切为 `off`（除显式指定外禁止查库，强制走一阶光焦度分配从零构建） | 同左，严格服从用户单次指令覆盖 |

2. **宿主权威需求台账（`AuthoritativeRequirementLedger`）、`user` vs `assumed` 溯源与 `assumed_*` 临时目标隔离**：
   - 升级 [src/shared/agent-context.ts](../src/shared/agent-context.ts)、`AgentService` 与 `summarizeCompactedContext`：由宿主统一维护不可被模型单方面删改的**权威用户需求集合 `userRequirements`**（从用户初始简报、运行中 `steer` / 后续消息的新增、替换或显式撤销指令，以及用户编辑的 `DesignBrief` 结构化字段确定性登记），为每条有效用户需求分配稳定 `requirementId`（如 `req-brief-efl`、`req-msg-2-mtf`）并计算单调版本 `mandateVersion` 与规范化摘要 `mandateDigest = SHA-256(canonicalJson(activeUserRequirements))`；智能体自行设定的默认视场权重、玻璃候选池、公差档位或扫描边界则单独记入可修订的 `agentAssumptions`，绝不混入 `userRequirements`。
   - 在 `apply_native_project_design` 与 `edit_optical_model` 工具说明及校验器中规定：智能体为驱动局部优化或参数扫描而临时添加的辅助引导目标，其 `target_id` 必须以 `assumed_` 开头；交付验证时，`finalize_design_outcome` 会自动检查活动工程——若仍残留 `assumed_*` 目标则拒绝标记为 `DELIVERED` 并提示先行清理重算，彻底杜绝智能体自设的中间垫脚石污染正式工程需求。

---

### 3.6 模块 E（`RimeOptics` 宿主层）：强类型信号驱动的光学设计团队与双阶段反锚定盲审

相比 `os-optics-harness` 依靠正则解析 Shell 文本，`RimeOptics` 可以直接在 `DurableAgentTool` 执行完成边界构建 **100% 确定性的 `OpticalTeamObserver`**：

1. **强类型设计信号分类器（零硬编码步数阈值）**：
   - `routes` 信号：`manage_design_tree` 创建第 2 个 `solution` 分支，或 `compare_library_lenses` 并排评估多条异构构型路线。
   - `criteria` 信号：调用 `run_kit_optimization` 或 `run_parameter_sweep`。
   - `unmet_after_optimisation` 信号：`run_kit_optimization` 返回 `NO_FEASIBLE` / 验证门未过，或优化采纳后 `run_simulation` 仍返回退出码 `1`（目标未满足）/ `2`（不确定）。
   - `manufacturing` 信号：调用 `screen_dfx_manufacturability`、`run_sensitivity_analysis`、`run_tolerance_study` 或 `export_design_deliverable`。
2. **基于 `.rimeoptics/design-tree/` 沙箱的无冲突多路线并行探索**：
   - **关键安全设计**：当 `Lead` 在 `Autonomous` 模式下派生 `Branch Commander` 子智能体并行探索不同构型（例如“路线 A：全球面双胶合+弯月” vs “路线 B：单片模压非球面”）时，**所有 `Commander` 均严禁直接修改主界面活动 `ProjectStore`**！
   - 每个 `Commander` 绑定 `.rimeoptics/design-tree/<slug-hash>/` 下的独立 `solution` 分支沙箱目录（拥有各自隔离的候选 `project.json` 与任务评估子目录），可并发执行构型编译、有界 `optimize`、追迹与 DFX/公差快筛，并将验证通过的节点 `commit` 入设计树；最后由唯一持有活动工作台写权限的 `Lead` 对比各分支节点指标，调用 `checkout_design_tree_node` 经原子事务（带 `Ctrl+Z` 撤销栈）将最优方案检出同步至中央工作台。
3. **双阶段反锚定独立盲审（`Optical Reviewer` & `Mission Reviewer`）**：
   - 当会话触发过实质设计信号并准备收尾交付时，宿主启动两个 `contextMode: 'fresh'` 的只读 `Staff Reviewer` 子智能体（仅挂载只读探查与分析工具，无任何编辑/检出工具，也看不到 `Lead` 的对话推理过程与 `agentAssumptions`）：
     - **Stage 1（`initial` 无锚定初判）**：宿主在启动评审瞬间同时冻结**复合评审基准 `basis: { projectHash, mandateDigest, mandateVersion, branch?, nodeId? }`**，直接从当前 `ProjectStore` 权威字节与最新匹配 `inputSha256 === projectHash` 的任务产物目录提取中立数据包（对应 `mandateDigest` 的逐字权威用户需求 `userRequirements` + 当前工程客观结构摘要 + 最新实测物理读数 `targets / MTF / RMS / DFX / Tolerance`），令评审智能体独立出具初判（`accept | reject | indeterminate` + 物理缺陷清单），由宿主计算 SHA-256 封存初判记录。
     - **Stage 2（`disclosure` 历史披露复核）**：初判封存后，向评审智能体披露 `Lead` 记录的 `agentAssumptions`、设计树其他放弃分支的对比数据与取舍理由，确认是否存在“错把可放宽的内部假设当成物理不可行”或“遗漏了某项用户原始指标”的问题，输出最终评审结论。
     - **工程哈希与需求版本双基准失效控制**：一旦后续发生工程字节变更（`currentSha256 !== basis.projectHash`）**或**仅发生不改变工程字节的权威需求变更（`currentMandateDigest !== basis.mandateDigest`，例如用户通过 `steer`、后续消息或修改 `DesignBrief` 新增玻璃禁用要求、替换约束或收紧 MTF 门槛），宿主立即重算覆盖度并将旧评审降级为失效，在收尾前触发补审通知或如实标注未评审的新增需求范围。

---

### 3.7 模块 F（`RimeOptics` 宿主层）：机器可核验终端交付契约（`finalize_design_outcome` & 交付验收卡）

借鉴 `os-optics-agent` 的 `outcome.v2.schema.json` 与 `outcome.py`，把原本依赖模型自觉的自然语言收尾升级为**主进程硬核验的结构化交付事务**：

1. **新增免写工程文件的终态存证工具 `finalize_design_outcome`**：
   - 模型在完成设计闭环或判定不可行/受阻后调用该工具，提交 `{ status: 'DELIVERED' | 'INFEASIBLE' | 'BLOCKED', summary, requirements, assumptions, recommendedRelaxations?, blocker? }`。
   - **主进程按终态分级与完备需求绑定的确定性校验（Fail-Closed）**：
     - **按 `status` 分级核验项目与运行前置条件**（绝不在区分 `status` 前无条件要求活动项目或 `run_simulation`）：
       - **`status === 'DELIVERED'`**：
         1. **工程与运行新鲜度硬门禁**：必须存在已加载的活动项目及最新已完成 `run_simulation`（退出码不为 `3` 预算截断不完整），且活动项目字节 `currentSha256` 与该次运行 `inputSha256` 严格一致（`CURRENT`；若改完参数未重跑仿真则直接拒绝并要求先运行 `run_simulation`）；同时活动工程原生 `targets` 中**不得残留任何 `assumed_*` 临时寻优目标**，且全部原生 `targets` 在该次运行中均评估为 `MET` 或 `NOT_APPLICABLE`。
         2. **宿主权威 `userRequirements` 1:1 完备覆盖门禁**：提交的 `requirements` 清单必须按稳定 `requirementId` 与宿主 `AuthoritativeRequirementLedger` 当前全部有效用户需求**精确双射对齐**——存在任何**遗漏需求、重复 `requirementId` 或未知伪造 ID** 一律拒绝（防止模型通过删减未达标如 MTF 等需求绕过校验骗取 `DELIVERED`）。
         3. **机器可核验计算证据硬绑定**：每项申请判定为 `MET` 的需求必须关联 `inputSha256 === currentSha256` 的真实机器证据 `evidenceRef`（原生 `target` 由主进程直接核对最新 `run_simulation` 权威结果；指定频率 MTF、畸变、DFX 心厚/边厚/禁用玻璃或公差良率等扩展指标由主进程直接读取对应 `analysisId`/`taskId` 落盘 JSON 核验阈值）；**凡无确定性机器验证器覆盖的定性/外部要求，主进程强制保留为 `INDETERMINATE` 而不采信模型自报的 `MET`**，且只要存在任何 `UNMET` 或未经用户显式豁免的 `INDETERMINATE` 需求，一律拒绝 `DELIVERED`。
       - **`status === 'INFEASIBLE'`**：强制核验提交的 `requirements` 完整覆盖宿主有效 `userRequirements` 且至少存在一项 `UNMET` 或 `INDETERMINATE` 需求、写明物理冲突根源并给出至少一条可量化约束放宽建议（`recommendedRelaxations`）；凡引用仿真/优化/公差实测数据作为不可行证据时，对应候选或活动项目必须具备哈希一致的已保存运行/任务记录（建项前即由精确一阶光学/衍射极限不等式证伪的场景，须保存定量输入参数与理论极限计算证据）。
       - **`status === 'BLOCKED'`**：**允许活动项目与 `run_simulation` 均不存在**（覆盖私有 `.runtime` 初始化失败、所需引擎或机械件目录处于 `NOT_OFFERED`、要求第三方商业软件专有格式或在创建工程前即受阻等场景）；强制要求非空 `blocker` 明确指明缺失能力或环境错误码，并完整归档截至受阻时已执行的诊断回执与可用中间证据（若已打开项目或已有历史运行则按实际快照如实记录，不强制要求 `CURRENT` 仿真）。
   - **双基准评审新鲜度注入与已建项/未建项双路径存证**：
     - 主进程自动根据 `OpticalTeamObserver` 记录注入正交的 `review` 块（`REVIEWED | PARTIAL | UNREVIEWED | NOT_REQUIRED | WAIVED`），**同时校验 `basis.projectHash === currentSha256` 与 `basis.mandateDigest === currentMandateDigest`**：无论是评审后修改了工程处方，还是在不改动工程字节的情况下通过 `steer` / 新消息 / 编辑 `DesignBrief` 新增、替换或撤销了用户需求，旧评审均自动失效降级为 `PARTIAL` 或 `UNREVIEWED`，并在 `unreviewed_scope` 中明确列出 `project_changed_since_review` 或 `mandate_changed_since_review`。
     - **存证位置**：已打开项目（`scopeMode === 'project'`）时持久化至 `<projectDir>/.rimeoptics/agent/projects/<slug-hash>/outcomes/<runId>.outcome.json`；尚未创建或打开项目（`scopeMode === 'workbench'`，如建项前即 `BLOCKED`）时，与 `InMemorySessionStore` 对齐写入内存级 `InMemoryOutcomeStore`（供当次会话即时渲染 `<OutcomeSummaryCard />` 并支持一键导出审计报告，不向磁盘写孤立目录；若后续同一会话成功建项落盘，则随工作台会话迁移事务一并无损迁入新项目的 `.rimeoptics/agent/projects/<slug-hash>/outcomes/`）。
2. **交付前收尾检查与右侧面板 `<OutcomeSummaryCard />`**：
   - 若智能体在本轮执行过项目修改或优化工具、准备结束轮次但未调用 `finalize_design_outcome`，`AgentService`（复用现有 `endedWithoutFinalSummary` 续接钩子位）自动注入一次轻量收尾提醒，引导其完成实测核验与结构化交付。
   - `AgentDockPanel` 将已核验的 `outcome` 渲染为醒目的结构化交付验收卡片：顶部展示物理状态徽章（`已验证交付 DELIVERED` / `物理约束冲突 INFEASIBLE` / `能力受阻 BLOCKED`）与独立的评审覆盖徽章（`独立双盲评审通过` / `未经独立评审`），中部展示逐项指标实测值 vs 目标阈值对照表及明确标注 `assumed` 的工程假设列表，支持一键导出审计 JSON/Markdown 报告。

---

### 3.8 模块 G（`RimeOptics` 宿主层）：三级 `SKILL.md` 经验库与外部 AI 编程助手一键桥接（Connect Bridge）

1. **三级光学技能检索与反例退役机制（`src/main/agent-skills.ts`）**：
   - 保持严谨的查找优先级（高优先级永不被低优先级同名覆盖）：
     1. **官方运行时权威技能**（只读，随 `.runtime` 升级替换）：`os-optics-kit skills list/show`（含 `optical-design` 核心页、`commands.md`、`workflows/design-tree.md` 等）；
     2. **用户全局自定义技能**：`<userData>/agent-skills/<name>/SKILL.md`（跨项目复用）；
     3. **项目私有经验技能**：`<projectDir>/.rimeoptics/agent/skills/<name>/SKILL.md`（仅当前项目可见，强制路径边界与符号链接防逃逸校验）。
   - 提供 `manage_optical_skill` 工具（写操作受审批策略保护）：支持将某次成功攻克的构型经验（如“大视场反望远前组负弯月防全反射初值经验”）提炼保存为带前置元数据（`name`, `description`, `status: active | retired`, `applicable_when`, `evidence_refs`, `counterexamples`）的 `SKILL.md`；当某条经验在后续实测中被证伪时，支持将其标记为 `status: retired` 并记录反例节点散列，避免后续会话重复踩入同一死胡同。
2. **对标 `opensci-optics.com/connect/` 的「连接外部 AI 编程助手」一键桥接器**：
   - RimeOptics 自身已经维护了一套**经过 SHA-256 校验、完全隔离且支持全离线自举的受管 Python 3.12 + `os-optics` + `os-optics-kit` + `os-optics-lens`（及可选 `os-optics-lc`）运行时**，这天然消除了官网 `/connect/` 要求外部助手在用户全局 Python 里现场 `pip install` 可能遇到的环境冲突与断网失败！
   - 在顶部 **环境（Environment）/ 互操作（Interop）** 视图新增 **「连接外部 AI 助手（Connect External Agents）」** 面板：
     - **一键复制定制化授权提示词**：自动填入当前机器已就绪的 RimeOptics `.runtime` Python/CLI 可执行文件精确路径（不污染系统 `PATH`），附带官网 `/connect/` 的完整包职责路由规范（含镜头库起点路线、SLM LCOS/DMD 路线以及 **“DMD 与已知 LUT 的 LCOS 绝不使用 `os-optics-lc`”** 硬规则），可直接粘贴给 Claude Code、Codex、Cursor、DeepSeek Harness、Trae、Kimi、GLM 或 Qwen。
     - **经用户显式选定目录的一键技能装载**：用户通过原生目录选择器确认目标工作区后，主进程可调用私有 `.runtime` 的 `os-optics-kit skills install --dest <选定目录>` 一键导出官方 `optical-design` 技能包（绝不在未经用户确认路径前静默修改 `~/.claude` 或其他全局配置，严格恪守 `/connect/` 的“先确认路径再写入偏好”原则）。
     - **双向协同工作流**：外部 Claude Code / Codex 在终端编辑并运行生成的 `opensci.project` 2.0 `.json` 工程，可直接拖入或在 RimeOptics 中打开，立即获得真比例 2D 光学剖面、3D GLB 半透明实体、蒙特卡洛公差直方图与高阶波动像质可视化。

---

### 3.9 模块 H（`RimeOptics` 评测层）：无界面零信任基准评测与 FAREMA 消融套件

借鉴 `os-optics-agent/benchmarks/` 与 `oseval/`，在 `scripts/eval-agent-benchmarks.ts`（开发期 CLI，不打入发行包体积）建立面向 `RimeAgent` 的自动化回归基准：

1. **典型评测集覆盖（12–16 题，与内置 21 个 Kit 案例严格执行 n-gram 与特征数字去重防泄漏）**：
   - 覆盖激光扩束（含可行 `DELIVERED` 与物理衍射极限不可行 `INFEASIBLE` 双变体）、光纤准直、可见光消色差双胶合、大孔径非球面成像、蒙特卡洛公差良率达标、三工位变焦、空间滤波器、固定 MTF 下限物镜、渐晕受限离轴物镜、双分支方案优选（设计树）、坏初值恢复、供应商 CSV 处方 DFX 可制造性改造，以及商业软件专属格式能力边界拒绝（`BLOCKED`）。
2. **零信任物理重算评分器（Deterministic Scorer）**：
   - 完全不采信智能体在聊天或 `outcome.json` 中自填的指标文本；评分脚本读取交付的 `project.json`，将材料折射率强制替换为锁定标准玻璃表（`N-BK7`, `N-SF11`, `N-F2`, `CAF2`, `SILICON`, `ZNSE` 等）、重置 `20 °C / 101325 Pa` 环境并检查 `1.4×` 通光口径防裁切下限，直接调用 `.runtime` 引擎重新计算所有指标。
   - 同时审计会话记录：**零人工阻塞交互门禁**（在 `Autonomous` 评测协议下出现任何未决审批或提问即判 0 分）、**工具输出体积纪律**（单次工具返回序列化超过 `4 KB` 计小额扣分，督促工具层保持紧凑摘要 + `artifactStore` 卸载）以及 **FAREMA 分组开关**（支持 `--arm L0|L1|L2` 定量对比单智能体、多分支并行与双阶段反锚定盲审在真实光学难题上的达标率与 Token/CPU 开销比）。

---

## 4. 分阶段实施路线图与验收门禁

建议分四个可独立交付、独立验证的里程碑推进：

### Phase A1（P0 · 连接诊断、小模型韧性与运行中即时纠偏）

- **代码范围**：
  - `openrime/RimeAgent`：`runtime.steer()`、`LoopWatch`（12 步重复工具调用熔断）、`detectWrittenToolCall` / `resolveMeantToolName`、`ShortContextPolicy`（16K–64K 窗口自适应预留）与 `ContextualPatiencePolicy`（首轮快败 vs 中途长程抖动等待）。
  - `RimeOptics`：`agent-backend.ts`（三步连接自检 `testConnection`、18 类双语故障归类、私网/局域网 `NO_PROXY` 自动直连、`lanOnly` 离线安全开关）、`shared/agent.ts`、`renderer/agent-dock.tsx`（供应商卡片“测试连接”诊断视图、运行中消息排队条与 `立即发送 Send Now` 按钮、模型离线等待倒计时条）。
- **验收门禁**：
  - 单测与回环桩覆盖 18 类故障（401、404 模型不存在 vs 地址错误、407 代理失败、TLS 错误、上下文过短、无工具解析器纯文本伪工具调用、429 瞬态限流 vs 余额耗尽、连续 12 步相同工具死循环）；
  - 在运行耗时仿真期间发送补充约束并点击 `Send Now`，验证在途工具不被强杀、`ExecutionReceipt` 状态链不断裂且下一步模型请求准确收到新约束。

### Phase A2（P1 · 双设计模式、需求溯源防漂移与结构化 `Outcome` 交付卡）

- **代码范围**：
  - `RimeOptics`：`shared/agent.ts` & `agent-context.ts`（`designMode: 'autonomous' | 'user-directed'`、`lensGuidance: 'on' | 'off'`、带稳定 `requirementId` 与 `mandateDigest` 的宿主 `AuthoritativeRequirementLedger` 及 `userRequirements` vs `agentAssumptions` 分层）、`main/agent-store.ts`（项目旁置 `outcomes/` 存储与未建项内存 `InMemoryOutcomeStore` 迁移）、`main/agent-tools.ts`（新增 `ask_design_question` 与 `finalize_design_outcome` 工具；`Autonomous` 模式下硬拦截 `ask_design_question` 返回 `USER_INPUT_UNAVAILABLE`；按 `DELIVERED / INFEASIBLE / BLOCKED` 分级校验项目/运行前置条件、强制 1:1 覆盖全部 `userRequirements` 并绑定机器计算证据、将无机器验证器覆盖项保留为 `INDETERMINATE`、拦截残留 `assumed_*` 目标或快照 `STALE` 的伪 `DELIVERED`）、`renderer/agent-dock.tsx`（顶部设计模式切换器、交互提问卡、`<OutcomeSummaryCard />` 结构化交付验收卡片）。
- **验收门禁**：
  - `Autonomous` 模式下端到端运行可行需求、衍射极限不可行需求与能力受阻需求，均零人工点击直达经主进程核验的 `DELIVERED / INFEASIBLE / BLOCKED` 卡片；
  - **负向与边界门禁测试**：(1) 无活动项目且私有运行时准备失败（或建项前触发缺失能力）时调用 `finalize_design_outcome(BLOCKED)` 仍能成功存入 `InMemoryOutcomeStore` 并生成 `BLOCKED` 卡片；(2) 用户要求多项指标（如焦距 + 指定频率 MTF），模型删除/遗漏其中一项用户需求或缺少匹配 `currentSha256` 的机器分析证据而自填 `MET` 提交 `DELIVERED` 时，必须 100% 被主进程拒绝；(3) 篡改工程参数未重跑仿真或残留 `assumed_*` 目标时，`finalize_design_outcome(DELIVERED)` 100% 拒绝并引导自纠。

### Phase A3（P2 · 隔离分支多智能体协同、双阶段盲审、三级技能库与 `/connect/` 外部助手桥接）

- **代码范围**：
  - `openrime/RimeAgent`：`SubagentCoordinator`（`fresh` / `fork` 派生、角色级工具硬白名单、`CallGate` 并发限制、`abortTree` 自底向上急停与迟到唤醒门禁）。
  - `RimeOptics`：`main/agent-team-observer.ts`（基于强类型工具信号的单次组织检查点、`.rimeoptics/design-tree/` 分支沙箱 `Commander` 隔离探索、绑定 `basis: { projectHash, mandateDigest }` 的双阶段初判封存盲审 `Staff Reviewer` 与处方/需求双维度评审覆盖新鲜度追踪）、`main/agent-skills.ts`（三级 `SKILL.md` 加载与带反例 `retired` 归档）、环境/互操作面板「连接外部 AI 助手」一键提示词与受确认目录技能安装器。
- **验收门禁**：
  - 验证 `Staff Reviewer` 在 Stage 1 物理上无法读取 `agentAssumptions` 与团队历史、初判哈希封存后才进入 Stage 2；且后续无论是修改处方改变 `projectHash`，**还是仅通过 `steer` / 新消息 / 编辑 `DesignBrief` 修改需求改变 `mandateDigest` 而不改动工程字节**，均自动使旧评审在 `outcome.review` 中失效降级为 `PARTIAL/UNREVIEWED` 并触发覆盖变更提醒；
  - 验证多分支 `Commander` 并发运行时活动 `ProjectStore` 零抖动、点击“停止当前会话全部工作”在 5s 内自底向上干净终止全部子智能体与子进程且无迟到唤醒；
  - 验证「连接外部 AI 助手」生成的命令与导出技能可在本地 `.runtime` 下一次性通过 `doctor` / `skills list` / `lens info` 三步自检并包含完整 SLM/DMD vs `os-optics-lc` 路由红线。

### Phase A4（P3 · 被动因果观测流与 16 题自动化基准评测 / FAREMA 消融）

- **代码范围**：
  - `openrime/RimeAgent`：`RuntimeObserver` 微秒级因果事件回调与脱敏序列化器。
  - `RimeOptics`：`scripts/eval-agent-benchmarks.ts` 及独立评测夹具（锁定玻璃库重算评分器、`>4 KB` 输出体积审计、零交互轨迹审计、防案例泄漏查重与 `L0/L1/L2` FAREMA 消融报告生成器）。
- **验收门禁**：
  - 使用确定性脚本化回环模型跑通全套正向与负向控制测试（含伪造达标、光阑裁切作弊、隐藏提问弹窗、超时强杀等负向用例均被评分器准确拦截），为后续真实云端大模型与本地 32B 模型选型提供统一定量标尺。
