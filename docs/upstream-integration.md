---
id: rimeoptics-upstream
type: module-design
title: 上游来源、能力映射与兼容边界
status: draft
parent: rimeoptics-architecture
covers:
  - resources/runtime/requirements.in
  - resources/runtime/requirements.lock
  - scripts/bootstrap-runtime.mjs
  - scripts/validate-runtime.ts
---
# 上游来源、能力映射与兼容边界

## 1. 调研方式与证据身份

通过 `gh repo clone` 获取四仓，以下身份以本地 `git rev-parse HEAD` 为准。这些修订用于早期静态源码、配置、许可证及文档核实；当前已安装并执行发布版 Engine/Kit 的限定闭环，但未完成全部能力、数值及四包组合测试。网页工具受 fake-IP 限制不再是源码调研阻塞；官网网页本身未读取。

| 组件 | 固定修订 | 源码声明版本 | Python / 接口 |
|---|---|---|---|
| os-optics | `edf7a9e28d51be02d736c5dc08bbd1c3da8c2996` | 0.19.0 | ≥3.11；CLI、Python、JSON 方法桥 |
| os-optics-kit | `ae19bdeef0a2907d310009717015ca1d9e341420` | 0.10.0 | ≥3.11；CLI 与 Python 工具 |
| os-optics-lens | `36473ef79affe547d9e698f35fc82fcb94021011` | 0.4.0 | ≥3.10；CLI 与 Python 检索，无运行时依赖 |
| os-optics-lc | `fa6ce19e0e9566a2868807d45358653381184bc0` | 0.3.0 | ≥3.11；Python API，无 console script |

版本依据：[Engine 版本](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/_version.py#L263-L264)、[Kit 包配置](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/pyproject.toml#L5-L44)、[Kit 版本](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/tools/os_optics_kit/_version.py#L3)、[Lens 配置](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/pyproject.toml#L5-L44)、[LC 配置](https://github.com/JunLin615/os-optics-lc/blob/fa6ce19e0e9566a2868807d45358653381184bc0/pyproject.toml#L5-L45)、[LC 版本](https://github.com/JunLin615/os-optics-lc/blob/fa6ce19e0e9566a2868807d45358653381184bc0/src/os_optics_lc/_version.py#L3)。

Engine [schema 声明](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/_version.py#L309-L317)显示此 checkout 的数值 schema 为 1.15.0，而同版本号最近发布 schema 标为 1.14.0；Project schema 是另一层的 2.0，JSON API 为 1.9。不能仅凭包版本认为两个环境等价。此处列的是 main 快照，不是四个已发布 wheel 的联合认证组合。

## 当前运行证据与边界

当前安装的是 PyPI 发布版 Engine 0.19.0/Kit 0.10.0，基础 Python 3.12，并非上述 main checkout；Lens 0.4.0/LC 0.3.0 已按官方 PyPI 散列 wheel 锁安装；资源与格式互操作的当前实现、实际测试及未覆盖范围见 [resource/interop contract](resources-interop.md)。LC 尚无建模 UI。私有 app-relative uv 使用传递依赖散列锁、官方 PyPI wheel-only sync、Python `-I` 及继承配置清理。catalog store 固定 runtime/catalog，禁用自动检查/更新，仅显式创建按需初始化；目录内容/release 及 CPython 补丁下载未锁定。

已有原生 JSON 加任务 sidecar 的位姿正逆编辑/真实 run 闭环。Windows 新运行时验证及最新原生 Electron 冒烟均记录 passed，证据身份、覆盖和未覆盖范围见 [文档索引](README.md)。不代表四包联合认证或完整数值验收；优化、更新等仍待实现，未取消，最终统一验收。

上述 main 源码修订与当前安装的 PyPI 发布物须区分，不能以相同版本号假定 schema 完全相同。

## 2. 原生数据与 GUI 适配原则

原生 `opensci.project` / `project_schema_version: 2.0` 包含 components、poses、observations、targets、optical_models、model_materials、configurations 等。几何位置决定非顺序光线遇到的对象；光学模型内部可有顺序表面。它不是用户手接传播图，也不是单一顺序镜头表。

以原生 Project 为权威数据，GUI 顺序处方是选定模型/光学路径的受限投影。能无歧义回写的字段才开放编辑；多组件、折叠、偏心、共享模型、配置覆盖等不能静默展平。保留原始 payload、十进制字符串、字段缺省与组件顺序，由 adapter 的上游契约实现生成 payload/hash，不用 renderer 的浮点 JSON 往返重建权威 hash。坐标为右手系、长度 mm、四元数 wxyz；观察面附着组件时使用局部坐标。

证据：[Project 模型与 hash 规则](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/_vendor/shared_contracts/optical_design/project.py#L1-L154)、[公开本地接口](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/local/__init__.py#L126-L180)。

## 3. 已在源码确认的命令与映射

以下为源码/文档确认的能力映射，不代表全部已接入。当前已执行 doctor、catalog status/sync、project example/check/update/run；其余仍为候选，不能按此表宣称 GUI 已实现。路径、ID 和 JSON 内容需要真实 schema 校验，不能原样运行占位符。

| GUI 功能 | 实际上游入口模板 | 适配与限制 |
|---|---|---|
| 环境与契约发现 | `os-optics doctor`、`os-optics capabilities`、`os-optics schema project` | 保存 API/schema/方法注册表，不只检测包存在 |
| 检查、更新处方 | `os-optics project check P`；`os-optics project update P --ops OPS --expect-hash H -o NEW` | 编辑结构校验与可仿真检查不同；需要拒绝不可运行编辑时使用 `--require-check` |
| 运行与新鲜度 | `os-optics project run P --out-dir RUN`；`os-optics results freshness RUN --project P` | 每任务新目录；复用目录可能保留之前有效结果 |
| 查看与验证结果 | `os-optics project verify RUN`、`os-optics results describe RUN`、`os-optics view RUN` | viewer 是只读展示，不是处方编辑器 |
| 成像与分析 | `os-optics results imaging/through-focus-imaging/geometric-psf/field/ghosts ...`；`os-optics project sensor-imaging P --request R` | 每一子命令有独立参数；不是包含斜杠的字面命令；某些结果查询会重新计算 |
| 近轴分析 | `os-optics project paraxial P --components L1 L2 --wavelength-nm 532 --solve afocal` | 按上游范围使用，不能当完整优化器 |
| 有界局部优化 | `os-optics-kit optimize SPEC.json --out DIR --method trf` | 固定布局；trf 或 slsqp，MTF 是约束而非目标；best-project 仅表示搜索采样下的可行候选，验证结果另查 |
| 批量研究 | `os-optics-kit study candidates P1 P2 --out DIR`；`study run DIR --workers N --resume` | 恢复受引擎、目录与 evaluator 身份限制 |
| 外部处方导入 | `os-optics-kit import-prescription objective.zmx --out objective.json --audit` | 支持范围内的 zmx/seq/len 等；CSV 导入现有 Project 是 engine 的另一入口 |
| 外部处方导出 | `os-optics-kit export zmx P --out DIR`；`export compare P FILE.zmx --out DIR` | 同轴子集；记录损失/拒绝；同引擎读回不等于第三方软件认证 |
| 镜头检索 | `os-optics-lens info/facets/fields/search/compare/inspect ...`；`os-optics-lens project ID --out FILE` | 斜杠表示多个独立子命令；导出验证 hash，编辑副本 |
| LC | `os_optics_lc` 的 Material、Cell、solve_director、reflect、lookup_table；`os_optics_lc.engine` adapter | 没有统一 LC CLI；LCOS 扩展，不是顺序镜头设计必需项 |

源证据：[Engine CLI 总览](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/cli.py#L15-L70)、[编辑语义](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/cli_project.py#L73-L85)、[结果入口](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/cli_results.py#L1023-L1209)、[Kit 优化](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/skills/optical-design/tools/optimize.md#L25-L68)、[研究](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/skills/optical-design/tools/study.md#L21-L69)、[导入](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/skills/optical-design/tools/import-prescription.md#L18-L47)、[导出](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/skills/optical-design/tools/export.md#L19-L62)、[Lens 检索](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/docs/RETRIEVAL.md#L132-L154)、[LC API](https://github.com/JunLin615/os-optics-lc/blob/fa6ce19e0e9566a2868807d45358653381184bc0/README.md#L56-L75)。

Engine JSON 桥 `os_optics.local.json_api.call_method` 返回 `(JSON reply, binary-files map)`，capabilities 提供 json_api_methods 注册信息。它不是现成的 JSONL 常驻服务，RimeOptics 仍需自有 adapter 和二进制文件通道。实际 argv、方法及参数注册表都要按固定环境校验。

证据：[JSON bridge](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/local/json_api.py#L1-L20)、[方法执行](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/local/json_api.py#L514-L522)。

## 4. 分析有效性与任务状态

优化的 `best-project.json` 在验证前写出，文件存在或 CONVERGED 不代表验证成功。必须检查 `verification.reproduction.status` 是否 REPRODUCED、验证是否完整及 `verification.dense` 的有效性和可行性；未进行或失败时只展示带警告的候选，不标“已验证方案”。证据：[结果解读](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/skills/optical-design/tools/optimize/interpret.md#L5-L16)。

MTF、几何 PSF、多色 sensor-imaging 等有真实入口，但不能把所有功能统一包装成无条件有效的像质数字。Sensor imaging 的直接远物成像范围、采样收敛与 PHYSICAL/MODEL/NUMERICAL 状态必须呈现。普通几何射线加近轴 Gaussian 包络不等于一般波动传播。Spot/Ray Fan GUI 可基于可用数据设计，不虚构同名上游命令。

默认 run 退出码可表达需求判定：0 满足/无目标，1 不满足，2 不确定/不适用，3 不完整；不能把所有非零都当进程失败。另有 64/65/66/70 等错误及 130 取消。任务应分别记录进程完成、仿真完整性、物理量有效性、目标判定、新鲜度。Kit optimize 的 2 为 STOPPED，不可套用 Engine exit 映射。

`--progress json` 在 stderr 写进度，stdout 为最终 JSON；取消是协作式，并可能与已提交 manifest 竞态。按最新任务输入和 manifest 校验结果，不以目录内“存在结果文件”判成功。准备态 evaluation handle 依赖进程内 session，adapter 重启后不可恢复原 handle。

证据：[sensor-imaging 范围](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/docs/en/sensor-imaging.md#L31-L79)、[物理边界](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/docs/engine/KNOWN_LIMITATIONS.md#L9-L73)、[退出码](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/cli.py#L137-L145)、[进度与停止](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/src/os_optics/local/json_api.py#L1501-L1530)。

## 5. 四组件更新与资源一致性

四者都有 Python 包配置；优先验证标准 wheel，不以直接 git pull 覆盖运行环境。Kit 声明 engine ≥0.19,<0.20；LC engine extra 为 ≥0.15,<0.20，耦合/子像素功能需要 ≥0.19。联合依赖的候选范围含 0.19.x，但本快照的 schema 差异仍须测试，依赖解析通过不等于兼容认证。

Kit 依赖 ezdxf 与带平台 marker 的 CAD OCP；plot/image/render/media 是不同 extras，render 还需要浏览器。Python/OS 的 wheel 可用性纳入更新预检，不默认所有功能随基础包可用。LC adapter 使用 engine 私有 vendored contract，需更严格的逐版本能力测试。

Lens 标准 wheel 构建包含离线 SQLite 索引和 corpus；editable/sdist 本身不自带该索引。源码安装需显式构建并验证索引或提供独立 index。检索选择优先显式 index，再环境变量，再 wheel 内置 index；无静默工作目录回退。更新代码、语料、索引为同一快照，切换前关闭 reader；Windows 打开的索引不能原地覆盖。Lens 没有运行时网络 sync 子命令，更新由组件分发或受控索引快照完成。

Engine 目录资源不随包全量提供，可能在使用时下载并周期性检查。受管环境必须显式固定目录 store、release 与检查策略；目录升级属于可审查项目迁移，而不是包更新的隐式副作用。

证据：[Lens 构建](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/hatch_build.py#L3-L19)、[Lens 索引选择](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/docs/RETRIEVAL.md#L46-L49)、[不可变索引](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/src/os_optics_lens/store.py#L112-L145)、[目录生命周期](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/docs/engine/README.md#L115-L173)、[LC engine 边界](https://github.com/JunLin615/os-optics-lc/blob/fa6ce19e0e9566a2868807d45358653381184bc0/src/os_optics_lc/engine.py#L158-L226)。

## 6. 许可与仍需验证的内容

已读取四仓根 LICENSE，均为 MIT；保留版权及许可文本。但 Engine 品牌图标有独立约束，目录数据不能据代码 MIT 推断可分发。Lens 的 `licenses/attributions.json` 逐记录关联第三方 notice，包含额外处方许可/免责声明和材料数据署名；导出、复制、重新打包必须携带适用声明，专利引文不代表制造自由。Kit 案例与测试夹具也有各自来源声明。LC 提供合成示例，不应当作产品实测材料数据。

证据：[Engine LICENSE](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/LICENSE)、[品牌](https://github.com/JunLin615/os-optics/blob/edf7a9e28d51be02d736c5dc08bbd1c3da8c2996/TRADEMARK.md#L5-L17)、[Kit LICENSE](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/LICENSE)、[Lens LICENSE](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/LICENSE)、[Lens attribution](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/licenses/attributions.json)、[处方 permission](https://github.com/JunLin615/os-optics-lens/blob/36473ef79affe547d9e698f35fc82fcb94021011/licenses/notice-06.txt#L1-L22)、[Kit 案例来源](https://github.com/JunLin615/os-optics-kit/blob/ae19bdeef0a2907d310009717015ca1d9e341420/docs/case-format.md#L69-L90)、[LC LICENSE](https://github.com/JunLin615/os-optics-lc/blob/fa6ce19e0e9566a2868807d45358653381184bc0/LICENSE)。

仍需完成四组件发布物联合锁定及 capability/schema/help 探测、扩展 Project/资源往返、代表性分析、优化、索引导出、LC adapter（若纳入范围）与取消测试、GUI/CLI 数值基准及目标判定比对、标准用户 Windows 安装/离线资源及逐资源分发审计。已验证的原字节往返、位姿正逆编辑、真实 run、新环境安装和桌面冒烟仅覆盖当前闭环，不替代余下验收。

当前 Lens/cases/import/export 实现与覆盖以 [资源互操作契约](resources-interop.md) 为准；上文命令映射不再表示这些入口均未接入，也不表示所有上游功能已认证。
