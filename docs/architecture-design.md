---
id: rimeoptics-architecture
type: architecture-design
title: RimeOptics 系统架构设计
status: draft
parent: rimeoptics-goals
references:
  - rimeoptics-opensci-audit
covers:
  - src/main/index.ts
  - src/main/engine.ts
  - src/main/runtime-state.ts
  - src/main/science.ts
  - src/main/science-export.ts
  - src/main/desktop-updater.ts
  - src/main/operation-history.ts
  - src/main/task-registry.ts
  - src/main/optimization.ts
  - src/preload/index.ts
  - src/shared/contracts.ts
  - src/main/tolerance.ts
  - src/shared/prototype-layout.ts
  - src/shared/tolerance.ts
  - src/main/engineering-suite.ts
  - src/shared/engineering-ledger.ts
  - src/shared/wave-aberration.ts
  - src/main/design-tree.ts
  - src/main/task-path.ts
  - src/main/workspace.ts
  - src/shared/design-tree.ts
  - src/shared/p2-wave-field.ts
  - src/shared/glb-solid-scene.ts
  - scripts/bundle-offline-runtime.mjs
---
# 系统架构设计

本文件保留完整架构待评审提案（draft），并记录已有实现边界；除明确标为当前实现的部分外，下文为待实现设计，不因首个闭环取消。产品范围见 [产品需求](goal-and-requirements.md)，交互见 [界面设计](ui-design.md)，上游证据状态见 [集成设计](upstream-integration.md)。

## 当前实现与验证边界

模型/配置编辑、资源导入及可移植目录包的当前精确契约见 [模型编辑与资源契约](model-editing.md)。普通编辑仍是原生 JSON + sidecar；新增目录包是显式导入/导出格式，不是完整 revision 数据库。

已实现安全 Electron main/preload/renderer、原生 JSON 创建/打开/原字节保存、绝对 XYZ 位姿正逆校验编辑及真实 run。JSON 为权威，旁置 `.rimeoptics/tasks/<uuid>/` 保存输入、元数据、实际命令、日志和报告/产物散列；不是下文目录项目或完整 revision/environment 身份模型。成功项目操作清空当前计算；已实现受支持模型/设置编辑、Undo/Redo、真实科学图和目录级最近两个固定分析的持久比较（非通用历史浏览器）。固定结果保留身份，非当前任务明确历史状态。完整 revision/environment 模型仍未实现。

开发运行时在 cwd/.runtime，发布布局在可执行文件旁 runtime，uv 在资源 tools 下。基础 Python 3.12、核心三包（Engine 0.19.0 / Kit 0.10.0 / Lens 0.4.0）与可选扩展包 `os-optics-lc 0.3.0` 使用传递依赖散列锁同步（`Engine.doctor()` 与 `RuntimeState` 仅强制要求核心三包，`os-optics-lc` 作为可选液晶盒物理推导扩展探测披露）；当安装包内置 `resources/offline-runtime/`（经 `scripts/bundle-offline-runtime.mjs` 打包的 `manifest.json`、wheelhouse、受管 Python 3.12 与种子 `catalog`）时，`Engine.setup()` 自动通过 `--no-index --find-links` 执行零联网离线初始化。`-I` 和继承配置清理隔离系统环境；缺 uv/锁或目录不可写报错，不回退系统 Python/userData。旁置 `.rimeoptics/tasks/<uuid>/` 与 `.rimeoptics/design-tree/<slug-hash>/`（`os-optics-kit node` 多方案分支设计树）统一经 `src/main/task-path.ts` 校验祖先无符号链接与 `realpath` 归属。

用户要求继续全部设计功能，首个闭环不是停止点或产品完成；优化、Lens 等仍待实现，CODE V 约束已取消。已有 Windows 新运行时验证和原生桌面冒烟的证据、对话框测试桩及未覆盖边界见 [文档索引](README.md)。

当前 main 用 spawn 参数数组、shell:false 直接调用隔离 Python Engine CLI；没有常驻 Python adapter/JSONL 服务、worker 调度或取消通道。实际窄 IPC 为 create/createImaging/open/save/saveAs/edit/editModel/undo/redo/resources/run/analyze/history/pin/exportAnalysis/environment/setup 及进度/项目变更事件；busy 门闩拒绝并发，不提供排队或运行中编辑。下文进程图、完整实体模型、revision/environment 身份、重放导出和生命周期协议仍是提案。

### 当前科学结果与 IPC 契约

preload 的 ProjectBridge 是现行契约，以下不是下文 JSONL/worker 提案的实现：

| 方法 | 请求与返回（ServiceResult） | 边界 |
|---|---|---|
| analyze | AnalysisRequest：taskId、kind（含 `describe`、`power-budget`、`targets`、`readings`、`rays`、`wavefront`、`sensor-imaging`、`chromatic-aberration`、`imaging`、`ray-fans`、`ghosts`）及该种类允许的 monitor/path/crossing 或 sensor/chromatic 设置；ok.value 为分析 envelope | 仅当前 main 会话已登记 run ID；未知字段、无效采样/设置拒绝。显式调用真实 Engine `results` 或 Kit `fans` 子命令（`imaging` 在主进程对 `> 64×64` 二维 PSF 核做能量守恒分块均值降采样并保留 `native_samples`），不是廉价读表 |
| history | 无参数；ok.value 为受验证固定分析数组 | 当前项目目录 `.rimeoptics/tasks/history/pins.json`，最多最近两个 ID；不扫描任意历史任务 |
| pin | analysis UUID；返回更新后的固定数组 | main 从当前目录重新验证分析后原子写 ID 列表，不信任 renderer 传来的科学值 |
| exportAnalysis | `{id, format: 'json' / 'svg'}` 或 `{kind: 'layoutSvg' / 'toleranceSvg' / 'sweepSvg', ...}`；ok.value.exported 表示未取消 | main 重新读盘验证；支持分析 JSON、MTF/CA/衍射成像/扇形像差/鬼像风险 SVG、真比例 Prototype/Multi-Config 剖面 SVG、公差/灵敏度 SVG 及 1D/2D 参数扫描 SVG；目的地由原生对话框决定 |
| optimize | `OptimizeRequest`（含 `load/run/read/adopt`、`study*`、`toleranceDefault/sensitivityRun/toleranceRun/toleranceRead` 及 `dfxRun/sweepRun/sweepRead/genericOptimizeRun/genericOptimizeRead/genericOptimizeAdopt`） | 在保持冻结窄 Preload 39 键不变的前提下统一承载有界优化（兼容既有夹具与通用多变量目标优化）、批次研究、第一性原理实体与 DFX 筛查、1D/2D 参数扫描及双模（`kit-targets` / `sensor-mtf`）灵敏度与蒙特卡洛公差持久任务 |

ServiceResult 为 `{status:'ok',value}` 或 `{status:'error',message,code?}`，并发门闩返回 `code:'BUSY'`，没有排队。固定历史读取在组件内按 bridge + opaque sessionId 合并未完成请求，StrictMode replay 不发第二次读取；BUSY 只在当前挂载/会话重试，清理后停止，错误可见。不持有全局已完成结果缓存。main ProjectSnapshot 的 sessionId 为随机 opaque 身份，load/save 生成新身份，不以 basename、文本或 hash 作为 UI 会话身份；renderer 不获得任意路径权限。相同目录共享固定历史是当前存储契约，不是每个 JSON 独立项目清单。

分析保存在 `.rimeoptics/tasks/<analysis UUID>/analysis.json`：analysisId、taskId、inputSha256、request、settings、environment、实际 CommandRecord、data/error。main 的 analysisById 在 history/pin/export 时限制文件体积和结构、验证 UUID/任务/设置一致性、CommandRecord 与 result envelope、已知绘图种类字段，并验证 task input.json 实际 SHA256 与分析及 metadata.json 的 inputSha256 一致；坏 pin 跳过并诊断。路径经 task-directory/文件链接防护，不能借 ID 访问任意路径。散列验证是内容一致性检查，不是签名或对恶意本地可写者的认证。

科学 JSON 单文件上限 8 MiB、180000 nodes、深度 48；拒绝不静默截断科学文档。界面数据表限 2500 scalar 字段；射线显示限 2000 点，布局有独立显示上限，省略不代表物理不存在。缺失/无效量保留 null、状态、原因、model/value_basis 和收敛信息，进程退出、计算完整性、物理量有效性、目标满足互不替代。Sensor MTF 仅绘有限原生 value，缺失是断点而非零；数值检查未通过/未做不得认证，频率间连线不是插值物理预测。远物折射模型不含 ghosts/scattering。

布局同时支持两层真实几何投影：① **`Prototype 2D` / `Multi-Config` 真比例子午剖面**（`src/shared/prototype-layout.ts` + 计算后 Engine `opensci.optical_section` 1.0 与 `inspect_optical_solids` 1.0 实体厚度核验，精确求解球面/圆锥/高阶偶次非球面矢高曲线、止口平台、光阑挡板、`TTL`/`BFL` 与多构型共享像面 $Z=0$ 叠排）；② **scene v3 原生追迹点与 XY/XZ/3D 正交线框**（观察面矩形/圆与偏心、单体组件半径/半宽/实体线框、`OPTICAL_UNIT` 默认展开内部成员并可按需叠加外包络；缺形状标 placeholder）。几何 ray crossings 与 pupil OPD/wavefront 不冒充 diffraction PSF；`results imaging` 衍射分析使用 `model_dump(mode='json', by_alias=True)` 提取标准 `opensci.analysis_result` 并对非 `KNOWN` 物理量严格省略不绘。公差与灵敏度任务（`src/main/tolerance.ts`）以及 DFX 筛查、1D/2D 参数扫描（`kit-targets` 采用 `--evaluator session`、`objective.sense: minimize|maximize` 及无量纲参数单位省略）和通用多变量有界优化（`src/main/engineering-suite.ts`，多构型项目自动绑定 `configuration`，采纳前校验 `REPRODUCED` + `dense` 验证门及 `os-optics project check --pattern-dir`）均持久化于 `.rimeoptics/tasks/<uuid>/`，通过句柄身份校验读取产物，严格保留 `0/N` 零良率（退出码 `1`）与越界/异常样本分母。固定比较保留各自环境/输入/设置，异任务标历史，不自动相减；JSON/SVG 由 main 生成。细节与当前采样上限见 [界面设计](ui-design.md)。

## 1. 进程与责任边界

采用 Electron + TypeScript + React 作为桌面应用。界面采用适合专业光学工程的参数表和分析面板，但不受 CODE V 数据模型、术语、外观或文件格式兼容约束；围绕原生 Project 组织多组件、模型与任务。Electron main 是项目文件、任务、环境和系统对话框的唯一代理；renderer 只负责编辑与展示。preload 通过 contextBridge 暴露类型明确的窄接口，关闭 renderer 的 Node integration，开启 context isolation 与 sandbox，限制导航和新窗口。

main 启动 Python adapter 子进程；adapter 对接上游 CLI 或公开 Python API。优先采用能获得稳定结构化输入输出、版本可识别且便于取消的接口，不因 GUI 方便而依赖未公开内部符号。计算使用独立 worker，不阻塞 main 或 adapter 的控制通道。

```mermaid
flowchart LR
  UI[React 界面] --> PRE[Preload 类型化 IPC]
  PRE --> MAIN[Electron Main]
  MAIN --> FS[项目与结果存储]
  MAIN --> ENV[环境管理器]
  MAIN --> AD[Python Adapter 控制进程]
  AD --> WK[任务 Worker]
  ENV --> SNAP[不可变环境快照]
  SNAP --> WK
  WK --> UP[上游引擎与资源]
  WK --> OUT[结果及产物]
  OUT --> MAIN
```

Engine 已提供 `os_optics.local.json_api.call_method` 与 capabilities 方法注册表，优先以该公开桥执行结构化调用；Kit 通过各自公开工具接口或 CLI 接入。上游 JSON 方法桥不提供常驻 JSONL 服务，本文协议由 RimeOptics 实现；返回的 binary-files map 转成产物引用，不塞入普通 JSON。

初始只允许可信注册的任务种类。自由 Python 脚本明确表现为本机代码执行，独立工作目录、非管理员权限、限定继承环境变量；进程隔离本身不构成 Python 安全沙箱。普通处方编辑与分析不要求执行任意脚本。

## 2. 数据所有权

原生 `opensci.project` schema 2.0 是权威设计：包含带位姿的组件、光学模型、观察面、目标与配置。底层追迹不是强制顺序镜面列表。处方表只投影可无歧义编辑的选定模型/路径，不展平折叠、多配置或任意组件工程。模型共享时编辑前明确“修改所有实例”还是“复制后修改当前实例”；配置覆盖与基准值分开显示。

权威 payload 的十进制字符串、缺省、组件顺序与上游 hash 由 Python adapter 保持；RimeOptics revision 仅是编辑历史，不能替代上游 content hash。右手坐标 mm、四元数 wxyz、组件局部观察面与世界坐标需要显式变换。

设计状态、编辑草稿、执行快照、分析产物必须分开。界面未提交的单元格不写入执行快照；一次成功提交产生新的递增 revision。计算绑定 revision、输入内容散列、环境 ID、适配器版本以及分析设置散列。结果是否过期按这些身份比较，不能只比较运行时间。

| 实体 | 关键字段（RimeOptics 自有契约提案） | 约束 |
|---|---|---|
| Project | id, formatVersion, activeDesignId, resourceManifest | 不包含可执行反序列化对象 |
| DesignRevision | designId, revision, nativeProject, upstreamContentHash, editMetadata | 原生 Project 权威；处方行为模型/路径投影，地址与 ID 显式映射 |
| Quantity | value, unit, specialValue | Infinity、缺省与数值 0 分开表示，禁止依赖 JSON Infinity |
| ExecutionSnapshot | revision, inputHash, environmentId, adapterVersion, settings | 创建后不可修改 |
| Task | id, snapshotId, kind, state, progress, artifacts | 任务状态由 main 管理，进度未知时不伪造百分比 |
| Result | taskId, inputHash, environmentId, producerVersion, schemaVersion | 原始产物与 GUI 规范化结果同时保留 |
| Environment | id, manifestHash, pythonIdentity, components, validation | 不在原环境执行就地升级 |

上游字段通过有版本约束的映射转换；未知字段保留在原始导入快照，不假定可编辑。上游必需但当前编辑器不支持的字段存在时，相关编辑或运行被阻止并展示原因。

## 3. 项目格式与保存

**当前活动编辑不是目录项目**：原生 JSON 文件加 `.rimeoptics/tasks/`，不使用包装清单。编辑前保留唯一 `.backup-<uuid>`，同目录临时文件校验/sync 后 rename；外部磁盘变化拒绝编辑/保存。原字节保存保留 BOM、格式和未知字段；编辑比较十进制 token 语义，拒绝无关变化或精度丢失。Engine 0.19.0 拒绝未知 schema 字段时仍可检视/原样保存，但不允许编辑/运行。

**完整目录项目仍为待评审提案**，采用目录项目，扩展清单文件为 `project.rimeoptics.json`，旁边保存 designs、resources、runs、exports 目录。具体文件名不是上游格式。项目清单记录格式版本、相对资源路径、内容散列和依赖环境身份；不保存本机 Python 的绝对路径作为可移植依据。

设计保存先写同目录临时文件并验证，再原子替换，保留恢复副本。每个任务目录保存输入快照、执行计划、stdout/stderr、退出状态、原始产物和规范化清单。大产物经显式清理策略删除；保留历史目录不等于永久保留所有产物。导出为带清单的归档时校验路径穿越、软链接与解压大小；导入外部资源必须明确复制或引用，并展示缺失资源状态。

打开新格式项目时不自动降级写回；迁移创建副本并展示迁移影响。撤销只作用于设计事务，不反向执行外部命令或删除既有任务。

## 4. GUI 与命令的双向可追溯

规范路径为 `GUI intent → 校验 → 设计事务 → 执行快照 → adapter 计划 → 上游执行 → 产物规范化`。GUI intent 是应用内部行为，不能冒充 os-optics 命令。执行计划保留实际解释器身份、argv 数组、受控环境变量名称、工作目录策略和输入资源身份。路径参数通过 spawn 参数数组传递，禁止 shell 字符串拼接。

导出包包含输入、执行清单、环境锁定文件和经过平台引用规则生成的启动入口；只有在干净环境重放成功后才标为“已验证可复现”。凭据、用户名路径和敏感环境变量不进入默认导出。复制出的命令仅为所选平台形式，另提供不依赖 shell 转义的 argv 清单。

反向输入分三类：

1. 注册且可解析的声明式命令：预览结构化差异，校验后作为一次可撤销事务提交。
2. 支持运行但无法反向解析的命令：独立任务执行，产物允许查看；不修改当前处方。
3. 任意脚本：明确展示本机代码执行提示与实际内容；不宣称可被安全沙箱化或自动同步。

对不支持命令展示其原因与当前环境身份。不能猜测未知命令的语义，也不能从日志文本静默推断设计状态。

## 5. IPC 与任务协议

renderer 到 main 的提案 API：`project.open/save`、`design.commitTransaction`、`task.plan/start/cancel/get`、`environment.check/prepare/switch/rollback`、`resource.search/import`。每项校验 schema、参数长度、项目归属和调用权限；文件操作使用 main 发放的资源引用，不接受 renderer 任意路径。

main 与 adapter 使用 UTF-8 JSON Lines 控制协议，日志走 stderr。请求带 protocolVersion、requestId、method、params；响应带 requestId 和 result 或 error；事件带 taskId、递增 sequence、type、payload。取消不能被长计算阻塞，worker 的生命周期由主控维护。大数组和图片通过产物文件传递，IPC 仅传受验证的相对路径、大小与散列。

任务状态：queued → validating → running → succeeded / failed；排队取消直接 cancelled；运行取消经 cancelling → cancelled。任务进程终态与科学判定分离：分别记录 exitCode、executionCompleteness、quantityValidity、targetAssessment、freshness。Engine 默认 run 的 1/2/3 可为需求不满足、不确定和不完整，Kit optimize 的 2 为 STOPPED；适配器按命令解释，不以统一 exitCode==0 判有效。UI 的 succeeded 只表示执行完成且产物契约可读，不能暗示目标满足；不完整计算单独醒目标记。正常取消超时则终止进程树，取消期间完成的竞态采用 main 中的单一终态裁决。崩溃或失联标为 interrupted，保存诊断与部分产物但不当成有效结果。

Engine CLI 的 `--progress json` 由 stderr 输出进度，stdout 为最终 JSON；正常日志与结构化事件需按版本识别。每任务使用新 out-dir，避免旧 run 产物被误认作新运行。evaluation handle 属于进程内会话，重启即失效；采用独立控制通道才能在长计算中响应取消。

初期调度提案为一个活动计算任务，其他排队；更新验证使用独立环境且限制资源，不抢占计算。并发数量在真实引擎线程安全性和性能核实后决定。

## 6. 四依赖更新与回退

四个官方仓库均有 Python 包配置，优先标准 wheel；源码开发模式固定 commit 并标 dirty 状态。Kit 0.10.0 约束 Engine ≥0.19,<0.20；LC engine extra 为 ≥0.15,<0.20，部分功能要求 ≥0.19。Engine 同包版本 main 可能改变 schema，锁定版本号之外还需 commit/build、schema 与 API 身份。Kit CAD/绘图/渲染等依赖按平台和 extras 探测。

Lens 代码、corpus、SQLite index 一起更新；标准 wheel 自带索引，源码/editable 需显式构建或提供匹配索引。切换前关闭旧索引 reader，不在 Windows 上覆盖打开的数据库。Engine 目录 release/store 与自动检查策略显式固定，目录迁移需要单独确认，避免包不变但资源悄然变化。桌面应用更新与这四个组件更新分开处理。

用户已确认“提示后手动更新”。自动检查仅取元数据，不自动执行安装；无网络继续使用已验证本地环境。更新前展示版本或 commit、来源、许可变化、下载量、兼容性结论和项目影响。未知组合显示“未验证”，不能呈现为兼容。

流程：发现版本 → 形成精确锁定计划 → 用户安装 → 创建候选环境 → 校验下载与依赖 → schema/能力探测 → 冒烟计算与基准对比 → 标为可切换 → 用户在无活动任务时切换。Engine 使用实际 `os-optics capabilities`、schema 和 JSON 注册表探测；Kit、Lens 与 LC 采用各自接口及版本专用测试，不假定四者共享同一 capabilities 命令。

候选环境包含 Python 身份、四组件版本/提交、包散列、传递依赖锁定、资源身份与适配器版本。资源不原地覆盖；同名 tag 指向变化必须重新核查。验证失败仅废弃候选状态，保留诊断，原环境继续可用。活动指针原子切换；旧环境由显式清理操作释放，任何项目/任务仍引用时先提示影响。

回退切换完整环境，不混搭部分组件，不回退项目数据。项目已迁移时以迁移前副本配合旧环境打开；引擎回退不能保证新格式项目可读。重放需要原环境或明确接受有记录的替代组合。

## 7. 优化、分析与格式互操作

固定布局与通用多变量有界优化均接入 Kit 的 optimize spec v1，变量绑定 edit ops（模型字段可用 JSON pointer），支持 trf/slsqp、预算、验证与全历史。retained_dofs 不自动变成优化变量。MTF 只作为受支持约束；best-project 是搜索采样下的可行候选，会在验证前写出；RimeOptics 必须检查 reproduction 是否 REPRODUCED、验证是否完整和 dense 验证有效性/可行性，并在采纳（`adoptGenericOptimize`）前核对录制时 `bestCandidateSha256`、通过受核验 `input.json` + `request.json` 与 `result.json` 中已验证 `best.candidate` 参数向量在引擎内重放重建候选项目并断言 `assertEquivalent` 语义等价，再通过 `--pattern-dir` 下真实 `os-optics project check` 复核后方可写入当前项目。文件存在或 CONVERGED 均不替代验证；失败/未验证候选可查看但醒目标记。研究批次接 Kit study，多方案分支演进接入 `.rimeoptics/design-tree/<slug-hash>/` 下的 `os-optics-kit node`。

分析复用 engine 已有 imaging、sensor-imaging、geometric-psf、wavefront 等入口。每个量携带有效性和收敛状态；普通射线/Gaussian 包络不表述为通用波动传播。查询已有 run 的某些分析会重新追迹，UI 必须作为新任务而非无成本读表。Spot/Ray Fan 展示需用可解释的数据适配，不虚构同名命令。

处方导入导出保留损失报告和 EXACT/DEGRADED/REFUSED 判定；Kit export 的同轴子集与 engine 更细粒度导出契约分开注册。读回验证不是 CODE V 等原程序认证。镜头库副本附带记录 hash、来源及适用 notice。

## 8. 安装与故障体验

Windows 安装提案提供受管 Python 运行时及离线组件缓存，具体能否再分发以许可审计为前提。可选择现有 Python 时先验证版本和依赖，不修改系统环境。未安装引擎仍可进入项目浏览与环境设置，计算入口显示原因。

错误分类为输入无效、能力缺失、缺资源、环境不可用、上游失败、取消、存储失败。错误展示可操作说明、任务 ID 和可复制诊断。报告默认去除用户名、绝对路径和环境秘密；用户预览后再导出。

## 9. 验证方案

- 契约：真实代表性上游输入输出作为 fixture，验证字段、单位、特殊值、未知字段与版本拒绝行为。
- 数值：同一精确环境中 GUI 与直接上游执行比对；容差和物理基准由真实分析定义，不用截图一致代替数值正确。
- 项目：保存/重开往返、断电式中断、只读磁盘、缺失资源、迁移与恢复副本。
- 任务：取消与完成竞态、进程崩溃、无输出、巨量日志、产物缺失、应用重启。
- 更新：四组件不兼容、网络中断、候选验证失败、活动任务阻止切换、环境回退与历史重放。
- Windows：中文和空格路径、长路径、标准用户权限、安装/卸载与离线启动。
- 安全：IPC 非法参数、shell 元字符、恶意产物路径、归档穿越和超大文件。

上述为完整产品验收设计，不表示整份清单已执行。当前真实 CLI 集成、新私有运行时与 Windows 原生 Electron 冒烟仅覆盖已记录边界；其余测试仍待完成，最终统一验收。

### Implemented task registry note
The desktop persists main-owned records at `.rimeoptics/tasks/<UUID>/task.json`; run and analysis appear in Tasks/History, and nonterminal records reload as interrupted. Run cancellation is persisted as `cancelling` before AbortSignal termination (with guarded `before-quit` coordination aborting active work synchronously before persistence); Windows Engine subprocess trees are terminated with `taskkill /t /f` (tracked until helper exit), and POSIX subprocess groups (`-pid`) track group survival independently of direct child exit/pipe closure with bounded `SIGTERM -> SIGKILL` escalation, while work outside that process boundary is not claimed cancellable. Diagnostic export uses a native save dialog and masks identities and common path/token forms. Current instrumentation is limited: optimization/study/environment operations and complete artifact hash metadata are not yet uniformly recorded; task records are bounded and reject unsafe task directory/file links.
