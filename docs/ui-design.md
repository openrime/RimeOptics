---
id: rimeoptics-ui
type: module-design
title: RimeOptics 界面与交互设计
status: draft
parent: rimeoptics-architecture
covers:
  - src/renderer/src.tsx
  - src/renderer/science-view.tsx
  - src/renderer/sensor-view.tsx
  - src/renderer/chromatic-view.tsx
  - src/renderer/optical-icons.tsx
  - src/renderer/new-project-modal.tsx
  - src/renderer/optimization-panel.tsx
  - src/renderer/about-dialog.tsx
  - src/renderer/json-fold.tsx
  - src/renderer/i18n.tsx
  - src/shared/i18n.ts
  - src/renderer/prototype-layout-view.tsx
  - src/renderer/tolerance-view.tsx
  - src/renderer/style.css
  - src/renderer/wave-aberration-view.tsx
  - src/renderer/dfx-sweep-view.tsx
  - src/renderer/p2-wave-field-view.tsx
  - src/renderer/design-tree-view.tsx
  - src/renderer/glb-solid-viewer.tsx
  - src/renderer/interop-modulator-view.tsx
---
# 界面与交互设计

用户已确认默认布局、应用内分屏与标签、浅色和深色双主题；本文件其余细节为待评审提案。原型在工作区 `.thinkrail/context/mockups/rimeoptics-workbench.html`，文档以本文件为持久交互说明；原型不是实现，也不构成上游计算能力证据。示例处方、光线、曲线与指标全部为示意。

## 当前实现边界

已有原生 Electron 工作台、左侧“项目资源管理器 / 属性”双标签复用边栏、设计页内分“原生组件 / 光路 / 分析”三个标签页的工作区、右侧独立常驻“AI 协同”边栏（内置基于 `openrime/RimeAgent` 的流式对话助手：汇集当前项目、选中对象、固定的参考处方/案例与光学设计简报，支持 BYOK 模型配置、自动触发仿真与像质分析、修改项目前展示前后差异审批卡，并将项目会话持久化于 `.rimeoptics/agent/`；详细契约见 [Agent Dock 设计](agent-dock.md)）、新建光学项目向导弹窗（覆盖 11 款内置原生模板及按光学规格匹配处方库起点）、保留切页状态的自然关键词与可视化镜头/案例检索页、外部声明 FILE 资源状态与校验导入卡片、多配置运行构型切换、可折叠命令/任务区、位于整个窗口底部的状态栏及持久双主题。界面提供简体中文（默认）与英文切换，语言偏好保存在应用级设置；原生字段名、ID、命令、报告及 Engine 日志保持原文，详细边界见 i18n 任务说明。顶层导航集中进入设计、资源、优化、源文件、环境、更新和任务；新建/打开/保存/计算位于上下文工具栏，其余项目动作收纳于更多菜单。Project Explorer 按组件、模型、观察面、配置和结果组织，不将未知 JSON 顶层键作为导航。Inspector 与 Project Explorer 复用左侧面板，只显示已明确识别的对象上下文与字段，不将原始文档 JSON 作为默认属性面板；完整源文件仍可只读查看。source 为只读原文；受支持的绝对 XYZ、模型几何及原生设置可作校验后保存的事务编辑，支持 Undo/Redo 和共享模型影响选择，不代表任意处方均可编辑。Calculate 显示真实报告、输入及产物散列，并从受验证的原生产物绘制科学视图；没有数据不补画示意结果。Tasks / History 可重载 run/analyze 任务、检查 argv 和日志、导出诊断；活动 run 显示 Cancel。取消仅保证 Engine 子进程树终止边界；当前优化/研究/环境操作尚未完整接入持久任务登记。

### 已实现科学视图与固定比较

- 光路面板（`OpticalLayout`）同时支持 **`Prototype 2D` 真比例光学剖面**（含计算前弦差 `<= 0.002 mm` 自适应曲面细分与元件局部三维坐标系旋转曲面精确求交/矢量 Snell 折射预览，以及计算后优先采用 Engine `opensci.optical_section` 1.0 `CLEAR_APERTURE`/`RIM` 点列 + `inspect_optical_solids` 心厚/边厚校验：精确绘制球面、圆锥面与偶次非球面矢高闭合截面、机械止口平台与通光刻度、双胶合无缝贴合面、冕牌/火石/聚合物/平板盖片/反射镜/运动群组语义双主题着色、标准孔径光阑 T 型挡板、靶面真实半高、按视场分色子午光线束、顶部防重叠折线引线标注、严格按实际 `px/mm` 无独立像素钳制的物理毫米比例尺以及 `TTL`/`BFL` 双箭头尺寸线，并对离轴/倾斜元件按全局子午面如实投影并显式提示）、**`Multi-Config` 多构型对齐叠排视图**（当 `configurations.length > 1` 时按共享传感器像面 $Z=0$ 对齐叠排，自动高亮位移变焦/对焦群组）以及 Engine scene v3 原生 chief/pupil 追迹点的 **XY/XZ 等比例投影与支持旋转及三维空间平移的 3D 正交线框**：三维视图提供工具栏「旋转 / 平移」模式切换，同时支持鼠标右键、中键及 `Shift`+左键直接拖拽平移，支持以鼠标光标为锚点的滚轮动态高倍率缩放（自动按场景尺度放宽最大倍率上限），并在平移或局部放大后将三维旋转枢轴深度无跳变对齐至当前视口内的可视光学元件/光束截面，且提供一键「聚焦光组」忽略远距离平行光源与长入射光束直接居中框选光学元件与观察面；拖拽交互采用 `3px` 阈值延迟指针捕获、默认行为拦截、`selectstart`/`user-select: none` 双重隔离以及 `window` 级监听自愈回收，杜绝拖拽文本框选并保留单击元件选中属性面板能力。资源库预览面板（`ResourcePreview`）同步内置即时 `2D 光学剖面` 预览卡片与独立标签页。
- 显式分析包含 describe、power-budget、targets、readings、rays、wavefront、sensor-imaging、chromatic-aberration、imaging（波动衍射成像：Strehl 比、像方 NA、2D 衍射 PSF 热力图、衍射 vs 衍射极限 MTF、圈入能量 $R_{50}/D_{80}$ 曲线，严格过滤省略非 `KNOWN` 物理量并展示原因）、through-focus-imaging（离焦衍射 MTF 曲线与最佳焦面偏移）、focal-field（高 NA 矢量衍射焦场 XY/XZ 辐照度截面与纵向 $|E_z|^2$ 占比）、field-aberrations（`os-optics-kit field` 子午/弧矢场曲、像散与畸变曲线）、image-simulate（2D 几何 PSF 靶标卷积成像前后对比视图）、handoff（外部物理光学光束交接包默认折叠检视）、ray-fans（`os-optics-kit fans` 子午与弧矢横向光线像差 µm 及波前 OPD λ 扇形图，按 `null` 瞳面遮拦缺口严格切分独立折线，绝不跨缺失区间伪连线）与 ghosts（`results ghosts` 二次反射鬼像相对像面焦点偏移 $\Delta z$ 与辐照度风险分布图、反射表面对台账、`completeness.complete` 完备标志及 `completeness.not_followed` 边界）；光路面板除 `Prototype 2D`（`3px` 拖拽阈值延迟指针捕获 + 真实拖拽后抑制合成 `click` 以保留单击元件选中、倾斜孔径光阑旋转挡片与单反射镜 `-Z` 后向反射预览光线）、`Multi-Config` 与 `XY/XZ/3D` 正交线框外，新增基于 `optical_scene.glb` 的 **`3D GLB Solid` 半透明实体查看器**（`GlbSolidViewer`）。同时在分析、资源与优化工作区集成按 `sessionId` 会话隔离的**蒙特卡洛公差良率（含 `physical_groups` 物理耦合分组与 `--intervene` 误差归因）工作台**（`ToleranceWorkbench`）、**第一性原理光学实体（含组件与复合模型三维四元数旋转轴向空气净隙）与 DFX / 光机装配规划工作台**（`SolidsAndDfxWorkbench` & `ScientificInteropAndAssemblyWorkbench`）、**多处方并排对比矩阵**（`LensCompareMatrix`）、**1D/2D 参数扫描与通用多变量有界优化工作台**（`GenericSweepAndOptimizeWorkbench`）以及 **`os-optics-kit node` 多方案分支设计树工作台**（`DesignTreeWorkbench`）。monitor/path 来自当前有效 scene，切换报告后无效选择回退；crossing 必须为 0–100 整数；射线图是几何交点（mm），wavefront 是 pupil 采样与 OPD waves、RMS/PV，不称为衍射 PSF。
- sensor-imaging 提供远物多视场（含径向 5 视场与 3×3 二维网格 9 视场快捷预设）、多波长及权重、频率网格、递增 pupil 密度、可选收敛容差与可选玻璃内部体吸收开关（`bulk_loss` 默认关闭以兼容不含吸收率表的专利模型玻璃）编辑；当前工作台上限为 16 视场、8 光谱线、32 频率、4 密度（16–257）。支持按子视图筛选或同时显示原生 meridional/sagittal MTF 曲线、F-Tanθ 畸变率曲线、2D 视场网格畸变图（支持 1×/10×/50× 偏移矢量放大检视）、已收敛认证的相对照度曲线，以及焦距、F-number 和每量状态、原因与数值收敛信息。缺失值或轴上 `ON_AXIS` 参考原点不当作零测值；未通过/未检查的数值不宣称已认证。曲线只连接请求采样点，不补插物理预测；模型限直接远物折射，不包括 ghosts/scattering。
- chromatic-aberration 在单一受管引擎进程内联合执行多波长近轴后焦偏移计算（轴向色差 Longitudinal CA Δz vs 波长）与孔径光阑中心主光线单色追迹（倍率色差 Lateral CA Δhr vs 视场角，多方位角采样按方位截面独立成线）。默认严格遵守引擎共轴容差，无焦或非共轴超差系统返回 `UNAVAILABLE` 及原始拒绝原因；仅当用户显式开启放宽共轴容差设置时才执行近似近轴计算，并在持久化结果、界面横幅与导出 SVG 中明确标注 `APPROXIMATE_COAXIAL` 及容差范围。
- 每次 query 保留 analysis/task ID、input SHA256、设置、环境、实际 CommandRecord、data/error。Pin result 将 main 所有的分析 ID 固定为最近两个，在当前项目目录保存；compare 显示各自身份、单位/有效性和设置差异，不自动相减。非当前 task（包括当前计算已清空）标 HISTORICAL / NOT CURRENT，不冒充当前设计结果。相同目录项目共享目录级 pins；不同目录不会因同名同字节串用。
- Source/Environment 离开 Workspace 再返回及重新打开后重新读取固定结果。读取以 main 发放的 opaque sessionId 隔离；StrictMode effect replay 共享同会话未完成读取，不缓存全局历史；BUSY 自动重读，离开/换会话取消后续重试和旧响应展示。其他读取错误写状态/日志。
- JSON 导出完整受验证分析 envelope；SVG 导出由 main 验证并生成，覆盖 `sensor-imaging` MTF、`chromatic-aberration`、`imaging`（衍射 MTF + 圈入能量双联图）、`ray-fans`（子午/弧矢扇形像差双联图）、`ghosts`（二次反射鬼像焦点与辐照度风险图）、`Prototype 2D` / `Multi-Config` 出版级光学剖面（`kind: 'layoutSvg'`）、公差良率直方图 / 灵敏度龙卷风图（`kind: 'toleranceSvg'`）以及 1D 响应曲线 / 2D 热力图参数扫描（`kind: 'sweepSvg'`），带输入散列与元数据签名；文件目的地只通过原生保存对话框选择。图表及数据表均保留原生量资格，不将进程成功等同科学有效或目标满足。

Optimization、Lens library 和 Updates 已实现受限子集，具体能力与边界以各自模块说明为准；下文完整页面、处方交互、分析比较扩展和反向命令仍非完整实现。用户要求继续全部设计功能直至最终统一验收。Windows 原生窗口冒烟的实际范围及未覆盖项见 [文档索引](README.md)，不以原型或截图替代完整验收。

## 1. 设计原则与布局

采用适合光学工程的清晰表格、专业单位和键盘编辑；以 os-optics 原生 Project 的多组件与光学模型为信息组织基础。用户已取消 CODE V 约束，不要求复刻其术语、处方模型、外观或文件格式；为避免限制原生模型表达，RimeOptics 使用自有界面和概念。

主窗口：顶部单层工作区导航；上下文工具栏提供新建、打开、保存和计算，低频项目操作收纳至更多菜单；左侧边栏复用切换 native Project Explorer（显示组件、模型、观察面、配置和结果）与 Inspector 属性视图（显示已识别对象的分组属性）；中央“设计”分页内再设“原生组件”、“光路”和“分析”三个标签页，使每个面板独占中央区域而不拥挤；右侧边栏仅承载内置 AI 协同面板；可折叠命令/任务面板位于工作区下方，状态栏固定在整个窗口最底部（不置于菜单下方）。窄窗口优先隐藏右侧 AI 协同边栏，再按需隐藏左侧项目边栏，保留当前活动标签页的完整操作空间。分析视图采用用户已确认的应用内标签与固定比较。不纳入独立多屏分析窗口。Resources/format handoff 使用离线 wheel corpus；缺失 metrics/evidence 明确显示 UNCONFIRMED（绝非零），发现过滤不是经过认证的约束。Lens 对同一候选配置联合评价所有条件；preview 不替换当前活动项目。

专业密度优先，但表头始终带单位。支持浅色与深色主题，提供显式切换并保存偏好；首次采用系统主题（默认规则为待评审提案）。光路、曲线、选择与状态分别使用语义颜色，曲线配合线型，在两种主题中校验对比度，导出图片允许选择适合报告的浅色背景。状态不能只靠颜色区分。常用动作保留文字，窄窗口折叠侧栏而非把表格字体无限缩小。

## 2. 页面清单

| 页面 | 主要内容 | 关键动作 |
|---|---|---|
| 启动页 | 最近项目、资源缺失提示、环境状态 | 新建、打开、导入、配置环境 |
| 系统设置 | 单位、孔径定义、视场、波长及权重 | 校验、应用、撤销 |
| 镜头处方 | 表面编号/稳定身份、类型、半径、间隔、材料、口径及受支持扩展字段 | 表格编辑、插入/删除、变量标记、来源查看 |
| 分析配置 | 有能力支持的分析类型、采样、场点、波长 | 查看执行计划、启动、固定配置 |
| 分析结果 | 布局、曲线、数值、警告、输入与环境身份 | 放大、比较、导出、定位相关表面 |
| 优化设置 | 变量、边界、目标、停止条件 | 验证、运行、比较候选、显式采用 |
| 镜头与案例库 | 基于离线 wheel corpus 的筛选、实际证据、许可/来源、案例输入 | 预览、明确同意后复制到新项目、查看 handoff evidence |
| 命令与任务 | 执行计划、历史、日志、独立命令输入 | 复制、导出、运行、取消、查看差异 |
| 环境与更新 | 四组件身份、兼容性、候选环境、回退记录 | 检查、手动安装、空闲切换、回退 |

## 3. 表格编辑规则

源码核实后明确：原生工程是带位姿组件及光学模型，处方表不是所有工程的无损表示。表格上方展示当前组件、模型、路径与配置；只对可逆映射字段开放编辑。不能展平的工程在原布局内显示“此模型暂不支持处方表编辑”及组件/原始数据详情，不改变已确认布局。共享模型修改前选择影响所有实例或复制模型；配置覆盖与基准字段区分。详见上游集成文档。

单击选中单元格，双击或 Enter 编辑，Tab 提交并移动；Esc 放弃当前草稿，Ctrl+Z 撤销已提交设计事务。快捷键需避免与输入法、Electron 系统菜单冲突；提供菜单对应入口。复制包含单位信息；粘贴矩形范围先预览差异，任一值不合法时整批不提交。

曲率半径、曲率及无穷平面之间转换必须显式显示表示方式。空白不等于零；无穷用特定值输入且保留语义。变量、固定与求解状态的确切集合以引擎支持为准，不把只读推导值当普通输入框。校验包括单位、范围、表面类型和材料可用性，错误就地显示，保留未提交值供修正。

选中表面时左侧属性视图显示字段说明、单位、变量边界、原始来源及受限原因；光路高亮同一稳定 ID。删除被约束或目标引用的表面先列出影响，不静默断开引用。导入未知字段展示原始值与只读说明，是否允许编辑和重算由能力判定。

## 4. 计算与结果交互

修改提交后只改变设计修订，原结果保留并标“过期”；不会让旧图看起来是新处方的结果。默认显式运行分析；自动预览若需要，应由用户另行启用并限制为低成本任务。

点击运行先显示输入校验错误或形成任务；配置、任务和结果都显示 revision 与环境身份。运行期间可继续编辑，任务固定原快照。取消有“正在取消”反馈，不立刻伪报取消成功。失败保留可复制诊断与局部产物，局部产物不能作为有效完整分析。

比较视图显示两个结果各自的输入与设置，采样/单位不同先提示，禁止直接相减误导。优化结果作为候选设计打开，只有用户点击采用才创建新的设计事务；取消和失败不覆盖当前处方。已确认 Kit 提供固定布局局部优化；变量从受支持 edit ops 映射，MTF 只能作约束，停止/无可行解与收敛分别展示。模块不可用或 spec 不受支持时保留说明而非伪造收敛曲线。候选文件存在或 CONVERGED 不代表验证通过：显示 reproduction、dense 验证与完整性，未验证/验证失败候选可查看但不标“已验证方案”；采用前展示对应警告。

Engine 默认 run 非零码也可能代表目标不满足或不确定，UI 分开展示“执行完成”“仿真完整性”“物理量有效性”“目标判定”和“是否过期”。Spot/Ray Fan 是候选可视化，不虚构同名 CLI；sensor-imaging 收敛未检查值不伪装成已认证结果。

## 5. 命令与脚本交互

底部默认展示最近一次 GUI 操作意图与执行状态，可展开真实 argv/输入文件清单。没有实际执行计划时明确“尚未生成”，不显示猜测的 os-optics 子命令。

粘贴可解析命令后先展示“将修改哪些字段”；用户确认后提交。无法解析但可执行的命令打开独立任务，标注不会自动同步处方。自由脚本单独显示本机代码执行性质、内容与工作目录；脚本运行后的输出只有通过显式导入才能成为当前设计。

## 6. 环境页交互

每个组件显示当前版本/commit、上游版本、来源、分发类型、许可与兼容性。Engine 额外显示 schema/API/build，Lens 显示 corpus/index 身份和适用资源声明；LC 显示 Python adapter 能力而不是不存在的 CLI。检查失败保留旧信息并标检查时间，不写“已是最新”。同一更新计划显示四组件最终组合，允许保留未更新组件，但组合必须作为整体验证。

状态依次为未检查、可用更新、待安装、安装中、验证中、可切换、已激活，另有失败/未验证状态。用户点击安装才下载候选依赖；有任务时切换按钮说明阻塞任务。回退前显示环境差异与项目格式风险。更新不会自动改变当前项目处方或替换既有分析结果。

## 开发模式样式加载

Vite 开发模式通过带 nonce 的 style 标签注入 CSS；开发服务器每次启动生成 nonce，并同时写入 HTML CSP 的 style-src 和 Vite 的 cspNonce。生产构建继续使用外部 CSS 与原有严格 CSP，不开放 unsafe-inline。源码构建的 file 页面测试不能替代开发服务器样式回归。

## 7. 空白、异常及无障碍

空项目引导添加系统/导入处方，不展示看似真实的默认分析图；没有引擎引导配置环境；缺资源指向资源清单；不支持能力展示所需版本/组件或“尚未验证”。只读项目允许另存为；保存失败保留内存修改并显示恢复路径。

所有表格编辑与主操作可通过键盘完成；焦点、选择和错误采用文字与图标同时表示。分析图提供数据表和文字摘要，颜色区分之外辅以线型。缩放与高 DPI 下验证表头、单位与操作可见性。

## 8. 本轮确认记录与剩余边界

用户已确认“左侧边栏复用项目资源管理器与属性、中央设计分页内拆分为原生组件/光路/分析三个标签页、右侧面板仅放 AI 协同、底部命令面板，状态栏置于整个窗口最底部”的布局，分析内部采用应用内子标签，并要求浅色、深色双主题。深色原型在工作区 `.thinkrail/context/mockups/rimeoptics-workbench-dark.html`。

主要入口与数据模型已由四仓源码核实，已有受限位姿编辑/真实计算桌面闭环及 Windows 冒烟。完整数值、安装和其余功能仍待实现与验收；技术架构及未确认交互仍为 draft，首个闭环不代表整套设计已评审或产品完成。

Tasks/History provides reloadable run/analysis task rows, detail metadata and native sanitized diagnostic JSON export. The renderer receives task identities and metadata, never filesystem paths.

## Renderer localization contract

Renderer application copy in the workspace, model editor, resources, optimization,
science/sensor views, inspector, tasks, environment and updates uses semantic typed
`src/shared/i18n.ts` keys. `zh-CN` is the default; `en` is selectable through the
existing provider without adding locale-dependent workspace keys or remounts.
Dynamic application messages use named parameters checked against the dictionary.
Native field names, identifiers, command values/argv, user data, exact project
source, JSON/evidence, native scientific status/cause/reason and Engine logs stay
verbatim. Display labels may describe native options but never change their values.
Units and necessary optical abbreviations remain recognizable in both locales.
There is no DOM translation or arbitrary-data string replacement. Main-owned
messages/dialogs/progress and exported documents are separate localization
boundaries; renderer displays supplied diagnostics as received.
