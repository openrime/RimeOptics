# RimeOptics 详细设计

当前已有首个可运行桌面闭环；完整设计保留，未实现部分仍为待评审提案。用户已确认顺序光学优先、命令双向可追溯、Windows 优先，以及四个官方依赖提示后手动更新。默认界面布局、应用内分屏与标签及浅色/深色双主题已经用户确认；技术提案仍待评审。

建议阅读顺序：

1. [产品目标与需求](goal-and-requirements.md)：范围、关键场景与成功条件。
2. [界面与交互设计](ui-design.md)：页面、处方编辑、分析、命令和更新交互。
3. [系统架构设计](architecture-design.md)：进程、数据、执行、保存、更新及验证。
4. [上游来源与集成边界](upstream-integration.md)：四仓来源、候选能力映射、未核实项和许可边界。

浅色原型保存在工作区 `.thinkrail/context/mockups/rimeoptics-workbench.html`，深色原型为 `.thinkrail/context/mockups/rimeoptics-workbench-dark.html`，可在当前会话的 Outputs 中打开。该原型不进入项目运行时；全部图形和数值均为示意。持久交互规范以本目录界面文档为准。

已通过 gh 获取四仓固定修订，静态核实包配置、主要入口、Project 数据契约与许可声明；证据链接见集成文档。关键修订：原生 Project 是空间组件/模型，顺序处方仅作可逆投影；Kit 已有固定布局局部优化；Lens 标准 wheel 带离线索引；LC 通过 Python API 集成；任务退出码和科学判定分离。

## 当前实现与验证边界

已有 Electron + React/TypeScript 原生桌面闭环：创建 beam_expander、打开/原字节保存/另存原生 JSON、组件绝对 XYZ（mm，原生设计坐标系而非局部间隔）编辑、Engine hash 校验的正逆操作、备份与真实 project run。原生 JSON 是权威，旁置 `.rimeoptics/tasks/<uuid>/` 保存输入快照、元数据、实际 argv/cwd/executable、日志、退出码及报告/产物散列；目录项目清单仍是提案。Save As 可经同意复制声明资源；支持精确字节 Undo/Redo、固定历史比较及显式可移植目录包。当前模型/配置/资源的支持范围与明确拒绝边界见 [模型编辑与资源契约](model-editing.md)。成功项目操作清空当前结果；不宣称完整历史浏览器。

软件目录内私有 uv 运行时采用基础 Python 3.12、Engine 0.19.0、Kit 0.10.0；传递依赖锁定并以散列校验官方 PyPI wheel。Python 使用 `-I`，清理继承 Python/uv/pip/OPENSCI 配置；缺 uv/锁或目录不可写直接报错，不回退系统 Python/userData。catalog store 固定为 runtime/catalog，自动检查/更新禁用（`OPENSCI_CATALOG_CHECK_INTERVAL=0`），仅显式创建时按需初始化。此为路径/策略固定，目录内容/release 及 CPython 补丁下载未锁定，不能宣称完全可复现。Lens 0.4.0 / LC 0.3.0 已安装到实际 .runtime；资源互操作见下述契约，不代表全部四包联合认证。

Windows x64 新运行时验证 `2026-12-30T15-17-27-634Z` 记录 passed（uv 0.14.0、managed CPython 3.12.16），生成真实 manifest/GLB；证据在 `.thinkrail/context/_fresh-runtime-validation/2026-12-30T15-17-27-634Z/validation.json`。最新原生 Electron 冒烟 `2026-12-30T15-33-41-980Z` 的 result.json/events.json 记录 passed、无失败，覆盖实际创建/运行、L2 位姿编辑与备份/重算、旧结果清除、未知 JSON 精确保存及双主题。证据目录为 `.thinkrail/context/_gui-smoke/2026-12-30T15-33-41-980Z/`。原生文件对话框用测试桩替代；不等于安装包、DPI/无障碍、完整数值或四包组合验收。

用户要求不在首个闭环停止，继续全部设计功能直至最终统一验收。优化、更新/回退、完整处方、分析图、命令反向输入、取消、历史及其余已设计功能仍待实现，未取消；CODE V 约束已取消。当前闭环不代表产品完成，也不把 draft 技术提案自动转为已评审。详细运行方法及限制见 [根 README](../README.md)。

已读取并完成 [`https://opensci-optics.com/`](https://opensci-optics.com/) 全站及案例图谱对标审计（详见根规格 [../SPEC.md](../SPEC.md) 与 [OpenSci 对标审计与借鉴方案](opensci-audit.md)）。静态原型中的处方与曲线仍是示意，不是运行证据。

- [Root system specification (`SPEC.md`)](../SPEC.md): enabled workspace `spec-graph` root covering process/security boundaries, scientific honesty invariants, implemented subsystem matrix and known capability gaps.
- [Resources and format interop contract](resources-interop.md): installed four roots, Lens/cases preview/copy, audited import/export, origin notices and actual coverage/remaining boundaries.
- [RimeAgent collaboration dock contract](agent-dock.md): Main-hosted `openrime/RimeAgent` runtime, `.rimeoptics/agent/` sidecar session/artifact/ledger persistence, BYOK (`openai_compatible` / `anthropic` / `ollama`) `safeStorage` boundary, auto-triggered simulations/analyses and diff-proposal approval gates.
- [OpenSci (`opensci-optics.com`) benchmark audit & borrowing blueprint](opensci-audit.md): ecosystem gap matrix, true-scale `opensci.optical_section` Prototype Layout rendering architecture, seeded Monte Carlo Tolerance & Sensitivity SVG workflow, and P0–P3 implementation roadmap.
- [OS Optics Connect / Harness / Agent comparative audit & RimeAgent evolution design](optics-agent-design.md) (`draft` proposal): source-level comparison against `opensci-optics.com/connect/`, `os-optics-harness`, and `os-optics-agent`, splitting reusable primitives between `openrime/RimeAgent` core runtime and `RimeOptics` optical agent host across Phases A1–A4.
