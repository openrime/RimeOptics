---
id: rimeoptics-opensci-audit
type: architecture-design
title: OpenSci (opensci-optics.com) 对标审计与 Prototype Layout / 公差分析借鉴方案
status: active
parent: rimeoptics-architecture
references: [rimeoptics-goals, rimeoptics-ui, rimeoptics-model-editing, rimeoptics-resources-interop, rimeoptics-agent-dock, rimeoptics-upstream]
tags: [audit, opensci-optics, prototype-layout, tolerance-analysis, roadmap]
covers:
  - src/shared/prototype-layout.ts
  - src/shared/tolerance.ts
  - src/main/tolerance.ts
  - src/renderer/prototype-layout-view.tsx
  - src/renderer/tolerance-view.tsx
  - src/main/engineering-suite.ts
  - src/shared/engineering-ledger.ts
  - src/shared/wave-aberration.ts
  - src/renderer/wave-aberration-view.tsx
  - src/renderer/dfx-sweep-view.tsx
  - src/shared/p2-wave-field.ts
  - src/renderer/p2-wave-field-view.tsx
  - src/shared/design-tree.ts
  - src/main/design-tree.ts
  - src/renderer/design-tree-view.tsx
  - src/shared/glb-solid-scene.ts
  - src/renderer/glb-solid-viewer.tsx
  - src/renderer/interop-modulator-view.tsx
  - scripts/bundle-offline-runtime.mjs
---

# OpenSci (opensci-optics.com) 对标审计与 Prototype Layout / 公差分析借鉴方案

## Responsibility

本规格文档记录 RimeOptics（基线提交 `f54f9da`，私有运行时锁定 `os-optics 0.19.0`、`os-optics-kit 0.10.0`、`os-optics-lens 0.4.0`、`os-optics-lc 0.3.0`）全面对标 [`https://opensci-optics.com/`](https://opensci-optics.com/) 官方网站生态（含首页、`/cases/` 30 组旗舰/极限/基准工程案例、`/lenses/` 2,805 份处方库、`/yutong27/` 宇瞳杯设计树体验包、`/interop/` 科学联用目录、`/ai-optical-design/` 范式说明及 `/download/` OS Optics 1.2 桌面发行体系）的深度架构审计结论，并给出**案例 Prototype Layout 光学剖面/三维原型图**与**蒙特卡洛公差/灵敏度分析图**在 RimeOptics 中的可落地工程借鉴方案。

## Boundaries

- **只增不破原则**：借鉴方案完全建立在现有安全边界（Main 进程独占 I/O 与子进程、窄 Preload 桥、Renderer 严格沙箱与 `connect-src 'self'` CSP）、无损原生 `opensci.project` 2.0 正逆事务校验以及「五维科学状态分离」不变量之上，绝不牺牲科学诚实性去换取脱离物理内核的示意美化图。
- **优先盘活已安装私有运行时能力**：经对本地 `.runtime` 实测核验，`os-optics 0.19.0` 与 `os-optics-kit 0.10.0` **已原生内置**大量尚未被 RimeOptics 暴露的高价值接口（如 `opensci.optical_section` 0.002 mm 精确光学剖面、`inspect_optical_solids`、`os-optics-kit tolerance`、`sensitivity`、`dfx`、`fans`、`field`、`node`、`skills` 等），同时实测确认 `.runtime` 当前未打包 `matplotlib` 与 `playwright`，而已安装 `OCP` 与 `ezdxf`。图表借鉴优先采用**上游权威 JSON/CSV 计算产物 + RimeOptics 原生 React 双主题交互式 SVG 渲染 + 主进程受验 SVG 导出**路线，保持零重型浏览器依赖与毫秒级交互响应。

---

## 1. 全站对标审计总览：RimeOptics 现有优势与七大核心差距

### 1.1 RimeOptics 相较官网通用 CLI / 浏览器工作台的既有差异化优势（应坚定保留）

在审计差距前，对比官网 `/download/` 发布的 `OS Optics 1.2`（`os-optics-agent` + `os-optics-harness` 本地回环浏览器页面）与通用 CLI 智能体工作流，RimeOptics 已经建立起五项高价值工程壁垒：

1. **严格的桌面安全与凭据保护**：原生 Electron 沙箱隔离 + Windows DPAPI `safeStorage` 加密存储 BYOK 密钥 + 旁置 `.rimeoptics/agent/` 4 MiB 自动分片与密钥防泄漏扫描，无需暴露本地 HTTP 回环端口。
2. **可逆正逆双校验的模型编辑与字节级 Undo/Redo**：每次表面参数、位姿或构型覆盖均经过真实 Engine 正向与逆向 `project update --expect-hash --require-check` 验证，并保留 `.backup-<uuid>` 与 `.notices.json` 归属存证链。
3. **人机协同的可视化 Diff 审批门禁（Proposal Approval Cards）**：AI 智能体发起任何创建/修改项目或导入 `.zmx` 处方动作前，均在右侧面板展示字段级前后差异与 `--unknown-glass refuse` 审计警告，杜绝 AI 静默覆写工程文件。
4. **轻量零依赖的原生交互式科学 SVG 图表**：已在无 `matplotlib` 依赖下实现多视场复色 MTF、F-Tanθ 畸变曲线、支持 `1×/10×/50×` 矢量放大的 2D 网格畸变图、收敛认证相对照度以及联合轴向/倍率色差（CA）分析视图。
5. **经过二次哈希与进程句柄握手的 Windows 应用内自更新**：支持 NSIS 安装版与 Portable 便携版平滑升级且不破坏已初始化的私有 `runtime/`。

### 1.2 对标 `opensci-optics.com` 暴露的七大核心差距矩阵

| 审计维度 | `opensci-optics.com` 官网及案例标杆 | RimeOptics 当前方案现状 | `.runtime` 已具备但未接入的底层能力 | 借鉴优先级 |
| :--- | :--- | :--- | :--- | :--- |
| **① 光学布局图（Prototype Layout）** | 真比例精确曲面矢高剖面（球面/非球面/胶合界面/止口台阶）、材质/功能群组语义着色、标准光阑 T 型挡板、按视场/波长分色光线束、顶部防重叠引线标注、物理比例尺（`10 mm`）与 `TTL`/`BFL` 尺寸线；变焦/对焦 3–8 工况同基准轴对齐对比；处方库每条带 `layout-2d` 缩略图；3D 半透明实体渲染 | `OpticalLayout`（`src/renderer/science-view.tsx`）仅投影圆柱/盒体/口径平口线框（无曲面矢高 sag），单色/双线型光线，文字直接叠在元件中心，多构型仅能下拉单选切换，处方库检索卡片无结构预览图，忽略 `optical_scene.glb` | `os_optics.local.json_api.call_method('optical_section')`、`os-optics view RUN --section ALL --snapshot DIR`（输出 `opensci.optical_section` 1.0 JSON + SVG，精度 `0.002 mm`，**无需浏览器或 matplotlib**）、`optical_scene.glb`、`os-optics-kit figure` | **P0** |
| **② 公差良率与灵敏度分析** | 旗舰案例 1（18 mm f/2 128 次 MTF@40 蒙特卡洛良率直方图）、案例 3（Rb-87 24 次指向容差直方图）、宇瞳杯 396 项/500 件盲验及全部 6 组极限点菜案例均把「标称设计 × 公差良率（含常规/精密两档与主动调焦/偏心补偿，如实披露 `92/96` 或 `0/64`）」作为成对交付标准 | **完全空白**：GUI、IPC、`science-export.ts` 与 `RimeAgent` 均无公差或灵敏度入口；`Interop.exportProject` 仅允许 `zmx \| manufacturing`，漏掉 `tolerance-report` | `os-optics-kit tolerance`（PCG64 固定种子、`physical_groups`、三阶段 `nominal → as_built → compensated` 主动补偿求解）、`os-optics-kit sensitivity`（一阶/二阶有限差分与 `--intervene` 归因）、`os-optics-kit export tolerance-report` | **P0** |
| **③ 第一性原理工程账单与 DFX 可制造性筛查** | 极度强调物理诚实性：逐片曲面回转体积 × 目录玻璃密度积分**裸玻璃净重与毛坯重**（从 0.757 g 手机模组、20.74 g 内对焦动子双 VCM 推力预算到 1.287 吨米级折射镜）、最陡面倾角（$D/2R > 1$ 超半球警示）、最小心厚/边厚/运动净隙、三维 OBB 零碰撞校验 | 编辑器与分析页均不显示镜片中心厚度/边缘厚度、空气净隙、表面最大斜率或玻璃重量；未接入实体合法性与工艺筛查 | `os-optics project solids` / `json_api: inspect_optical_solids`、`os-optics-kit dfx check`（内置 `public-screening` DFM/DFA/DFT 规则集，输出 `PASS/ADVISORY/MANUAL_REVIEW/FAIL/NOT_EVALUATED`）、`os-optics assembly plan` | **P1** |
| **④ 优化、参数扫描与设计树（Design Tree）** | 通用多片镜头局部优化、1D/2D 参数扫描（`sweep` 曲线与热力图）、一阶架构生成（`architecture`）、双运动组变焦轨迹（`zoom`），以及宇瞳杯展示的 **`os-optics-kit node` 设计树**（多方案分支 `solution`、里程碑 `mark`、指标 `diff` 与一键 `reproduce`） | `src/main/optimization.ts` 硬编码锁死在单一 `interop-optimization` 激光扩束器 L2 位置夹具（`150–250 mm`），无法用于任何成像镜头或自由空间自定义项目的优化或参数扫描；无多方案分支树 | `os-optics-kit optimize`（通用 edit-ops 变量与 MTF 约束）、`os-optics-kit sweep`、`os-optics-kit zoom`、`os-optics-kit architecture`、`os-optics-kit node` | **P1** |
| **⑤ 高阶物理成像、鬼像与跨学科联用分析** | 案例广泛使用多波长**衍射 PSF / 衍射 MTF / 包围能量 $D_{80}$**（`results imaging`）、离焦曲线（`through-focus-imaging`）、高 NA **矢量衍射焦场**（`focal-field`，如 50mm F0.7 NA 0.712）、**双反射鬼像账本**（`results ghosts`）、**2D 场景卷积成像与焦外口径蚀仿真**（`kit image`，如道路实景与 85mm F1 焦外光斑）、光线扇形图（`kit fans`）、场曲（`kit field`）、激光面曝光损伤阈值（`results exposures`）及 `interop` 科学库交接（SciPy/LightPipes/ARC/QuTiP/grcwa） | 分析面板仅支持 `describe`、`power-budget`、`targets`、`readings`、`rays`、`wavefront`、`sensor-imaging` 与自定义 `chromatic-aberration`；缺少衍射 PSF/星点图、光线扇图（Ray Fan）、场曲图、鬼像分析、实景 PSF 成像仿真与 `interop` 交接向导 | Engine `results imaging` / `through-focus-imaging` / `focal-field` / `ghosts` / `exposures` / `irradiance` / `handoff` / `cavity` / `modulator`；Kit `fans` / `field` / `image` / `sfr`；Engine `interop list/show` & `project network` | **P1–P2** |
| **⑥ AI 智能体技能体系、自主模式与多智能体并行** | `os-optics-kit skills` 内置结构化双语 `optical-design` 技能知识库（`<900 tokens/页` 按需查阅）；`OS Optics 1.2` 提供**「自主设计（Autonomous）」与「用户主导（User-Directed）」双模式**；无状态内核支持多智能体并行探索（34.57 分钟并行完成 7 套极限镜头研究 + 协调层从 CSV 100% 独立重建审计）；处方库已更新至 **2,805 条记录 / 2,859 构型**，支持 CSV 处方直接导入 | `RimeAgent` 仅注入一段静态 System Prompt 与 11 个固定工具，未按需检索 `.runtime` 内置的 `os-optics-kit skills` 工具手册；每次写操作均强制阻塞等待人工点击，缺少沙箱分支内的「多步自主寻优模式」与并行多起点评估；界面文案与工具描述多处硬编码 `"2,803"`；未暴露 CSV 处方导入 | `os-optics-kit skills list/show`、`os-optics-kit mode` / `team`、`os-optics project import-prescription`（CSV 表面表导入）、`os-optics-lens compare`（最多 10 处方并排对比） | **P1–P2** |
| **⑦ 开箱即用离线分发与可选包边界** | `OS Optics 1.2` 安装包/便携包内嵌完整私有 Python 与离线资源，**启动与首次设计零联网**；官网明确界定日常 SLM（含已知 LUT 的 LCOS）与 DMD 仅需 `os-optics + os-optics-kit`，**DMD 绝不使用 `os-optics-lc`**，`os-optics-lc` 仅为从液晶盒物理推导相位响应时的可选包 | RimeOptics 首次运行必须联网下载 Python 3.12、PyPI wheels 与 `catalog sync`；`Engine.doctor()` 将 `os-optics-lc` 作为强制存活前置校验，却未暴露 `os-optics-kit modulator`；`.runtime` 打包了未使用的重量级 `OCP`/`ezdxf` 却未按需说明 `plot` extra 边界 | 构建全离线 Bundle 发行变体（预置 `.runtime` + 锁定版 `catalog`）；在 `doctor()` 与环境页将 `os-optics-lc` 降级为可选能力标签，补充 `modulator` 支持 | **P2–P3** |

---

## 2. 专题借鉴一：案例中的 Prototype Layout 图（光学剖面与三维原型图）

### 2.1 官网案例 Prototype Layout 图的七大视觉与工程设计语言拆解

通过对官网代表性布局图——包括首页与案例 1 的 **`18 mm f/2 prototype optical layout`**（`/images/case1-18mm-layout.webp`）、宇瞳杯 `D5R` 工程制图（`/images/yutong27/layout-d5r.webp`）与第二波三方案黑底横评图（`/images/yutong27/wave2-trio.webp`）、`28–70 mm F2` 八工况变焦/内对焦图（`/images/cases/extreme/28-70mm-f2-af/01_layout.webp`）、`1 英寸 9 mm F1.0` 2G+6P 玻塑混合高阶非球面剖面（`/images/cases/extreme/mobile-1inch-9mm-f1/01_layout.webp`）、Kit 基准案例 `section.webp` 以及 `Rb-87` 186 元件三维平台图（`/images/case3-rb87-platform.webp`）——与 RimeOptics 当前 `screenshots-01.jpg` 线框图逐像素对比，提炼出以下 **7 项核心可借鉴要素**：

| 视觉/工程要素 | `opensci-optics.com` 案例 Prototype Layout 做法 | RimeOptics 当前 `OpticalLayout` 现状 | 借鉴后工程价值 |
| :--- | :--- | :--- | :--- |
| **1. 真比例精确矢高（Sag）封闭剖面与止口细节** | 精确绘制球面、圆锥面与高阶偶次非球面（如手机镜片鸥翼反曲非球面）的真实矢高曲线 $z(r)$；区分通光口径（`CLEAR` 区段 + 清孔刻度短线 `clear_aperture_ticks`）与机械外缘平台/外径（`RIM` 区段 + 柱面外缘闭合线）；双胶合组（`Cemented groups` / `L5+L6`）共用中间折射面无缝贴合 | `opticBodyPolylines` 仅按 `edge_radius_mm` 和 `[z_min, z_max]` 画平底圆柱线框，凹凸透镜、弯月透镜、胶合组与鸥翼非球面在图上全部退化为完全相同的空心圆柱 | 工程师一眼即可识别正负光焦度分配、弯月方向、胶合界面、边缘厚度过薄/交叉干涉、非球面反曲拐点与超半球陡峭面（$D/2R > 1$） |
| **2. 语义化材质与功能群组着色** | ① **玻璃/塑料/盖片区分**：常规光学玻璃用半透明淡青蓝填充配深灰蓝描边，保护玻璃/IR-cut（`H-K9 cover` / `CG`）用冷灰绿薄板区分；玻塑混合方案（如 `1G6P` / `2G+6P`）用琥珀暖色标注模压/玻璃关键片，青蓝色标注树脂片（深浅双主题均高对比度）；<br>② **运动功能群组高亮**：如 `28–70 mm F2` 将 `20.74 g` 内对焦双胶合单独涂为醒目橙色（`Internal focus doublet` vs `Other glass`），`85 mm F1` 按四个浮动对焦群分四色编码 | 仅单一 `--text` 颜色单像素无填充 `polyline` 线框，无材质、胶合或运动群组语义区分 | 复杂 14–21 片镜头及玻塑混合/变焦系统中，结构层次、胶合关系与对焦动子一目了然 |
| **3. 标准孔径光阑（STOP）挡板与传感器靶面符号** | 孔径光阑在精确轴向位置绘制标准光学制图 **T 型挡光板符号**（上下对称内伸垂直挡片 + 横向止口端线），直观呈现边缘光线截光位置；像面绘制按传感器真实半高（如全画幅 `±21.63 mm`）裁切的加粗靶面竖线及虚线光轴中心线 | 光阑仅画同心圆环，传感器画三维投影矩形框，二维侧视时缺少标准光阑挡板与光轴基准线 | 符合专业光学制图直觉，直接看出光阑前后对称性（如双高斯 vs 反望远广角）及主光线穿光阑中心精度 |
| **4. 按视场/波长分色的子午光线扇与底部元数据条** | 追踪 3–5 个代表性视场（如 `0.0 field · 0.0°` 深灰蓝、`0.4 field · 24.7°` 翠绿、`0.8 field · 42.8°` 钢蓝、`1.0 field · 49.6°` 暗红），每视场绘制主光线 + 上下边缘/带光线，在每个真实折射曲面上精确折转汇聚至像面对应像高；底部固定标注波长、剖面类型与等比例声明（`587 nm / OpenSci meridional section / Equal scale on both axes`） | 仅绘制 `optical_scene.json` 默认激光束路径（轴上细光束），成像镜头未自动叠加多视场子午光线扇，且光线仅按单一 `chief` / `pupil` 样式区分 | 直观暴露渐晕（Vignetting）、口径蚀、后组主光线入射角（CRA）、场曲离焦与广角前组光线偏折负担 |
| **5. 顶部防碰撞引线标注、物理比例尺与 TTL/BFL 尺寸线** | 元件上方采用整齐等高水平基准 + 垂直/折线引线（Leader Lines）标注 `L1`、`L2`、`STOP`、`L5+L6`、`CG` 或功能名（`Aperture stop`、`Cemented groups`、`H-K9 cover`、`Sensor`），绝不遮挡镜片与光线；下方配物理比例尺（`10 mm` / `50 mm`）或毫米坐标轴，以及带双箭头延伸线的 **`TTL 28.21 mm`** 与 **`BFL 2.55 mm`** 工程尺寸标注 | `<text x={x+4} y={y-18}>` 直接把顶层 `element_id` 叠印在元件几何中心上方，密集镜片群中文字互相覆盖且无 `TTL`/`BFL`/比例尺 | 可直接导出用于技术评审、论文插图、竞赛报告与客户交付，无需二次修图 |
| **6. 多构型（变焦/浮动对焦）与多方案并排对齐剖面（Small Multiples）+ 处方库缩略图** | 多工位变焦（28/35/50/70 mm × ∞/1 m）与浮动对焦（∞ / 1.5 m / 1 m）统一以**传感器像面 $Z=0$ 为右对齐公共横轴**（`Axial position relative to sensor (mm)`）纵向堆叠或双列并排，直观呈现前组伸出与内对焦群滑移行程；`/lenses/` 处方库卡片直接展示 2D 剖面缩略图 | 多构型仅提供下拉框单张切换，无法同屏对比变焦凸轮位移；`ResourcePanel` 处方检索结果列表纯文字徽章，需逐一点开 JSON 预览再保存运行才能看到形状 | 选型效率与变焦/对焦结构审查效率数量级提升 |
| **7. 三维自由空间平台实体视图与光机净空状态着色** | `hero-dual-light`、`Rb-87` 与 `beam-expander/iso` 渲染三维半透明光学实体（带 `X/Y/Z` 坐标轴标识、`+Z up` 说明、主光束粗实线 vs 弱鬼像/漏光细虚线、按光源/透镜/反射镜/靶面分类图例与 `50 mm` 比例尺）；配合 `assembly plan` 按碰撞/净空检查结果（通过/警告/干涉失败）给元件着色 | 仅将 2D 轮廓点做简单正交旋转投影（3D Wireframe），完全未使用 `project run` 已经生成的 `optical_scene.glb` | 支撑百元件级折叠自由空间光路、偏振分合束与光机面包板干涉检查 |

### 2.2 RimeOptics 落地架构设计：基于已安装 `opensci.optical_section` 的双模渲染器

经实测验证，RimeOptics 当前锁定的 `os-optics 0.19.0` 已原生提供公开 JSON 方法 `optical_section` 及 CLI `os-optics view RUN_DIR --section ALL --snapshot DIR`，**无需安装 `matplotlib` 或外部浏览器**即可直接产出 `schema: "opensci.optical_section"`（`schema_version: "1.0"`, `chord_tolerance_mm: 0.002`）结构化剖面文档。

```mermaid
flowchart LR
  RUN["project run 产物目录\n(optical_scene.json + optical_scene.glb)"] --> SEC["Engine optical_section / view --section ALL\n(opensci.optical_section 1.0, 0.002 mm 矢高点列)"]
  RUN --> PUPIL["多视场子午采样追迹\n(project pupil / sensor_imaging 视场光线段)"]
  SEC --> MERGE["Main 进程受验归一化\n(截面闭合 + 材料分类 + TTL/BFL/口径提取)"]
  PUPIL --> MERGE
  MERGE --> SVG_UI["Renderer PrototypeLayoutView\n(双主题交互 SVG：矢高填充/光阑/分色光线/引线/比例尺)"]
  MERGE --> MULTI["多构型对齐叠排视图\n(共享像面 Z=0 横轴 Small Multiples)"]
  MERGE --> EXPORT["Main 进程导出出版级 SVG\n(浅色报告底 / 深色演示底 + 元数据签名)"]
```

具体实施要点：

1. **升级「设计 → 光路」标签页为三视图模式切换**（`src/renderer/science-view.tsx`）：
   - **模式 A：`Prototype Section (2D 真比例剖面)`（成像与共轴系统默认）**：
     - 由主进程调用 `optical_section` 提取每个元件各折射面的 `CLEAR` 与 `RIM` 精确 `[t, z]` 坐标段、`clear_aperture_ticks`、`APERTURE_STOP` 挡板线段与 `media` 材质标识；将同一单透镜前后表面与上下机械外缘闭合为 `<path>`，双胶合/三胶合按相邻 `media` 分段闭合填充。
     - 根据 `model_materials` 折射率/阿贝数或命名规则自动映射语义填充色（冕牌玻璃、火石高折射玻璃、聚合物/树脂 `POLYMER`、平板保护玻璃/滤光片、选定高亮组件），同时适配 Light（论文白底蓝灰玻璃）与 Dark（深蓝黑底青蓝/琥珀玻璃，对齐 `wave2-trio.webp`）双主题 CSS 变量。
     - 对定义了 `system_aperture` 与观察面的成像系统，可选一键叠加 3–5 个代表视场（如 `0°`, `0.4F`, `0.7F`, `1.0F`）的子午光线束，按视场分色并在画布底部渲染图例条与物理比例尺（自动吸附 `1 / 2 / 5 / 10 / 20 / 50 mm` 整刻度）。
     - 顶部自动布排防重叠折线引线（Leader Lines）显示组件/透镜组编号（`L1`, `STOP`, `L2+L3`, `Sensor`），底部可选开关显示 `TTL`（首面顶点至像面）与 `BFL`（末面顶点至像面）双箭头尺寸线。
     - **离轴/折叠元件诚实降级提示**：当 `opensci.optical_section` 返回 `excluded: [{ element_id, reason: "NOT_ON_AXIS" }]` 或多轴分段（`ALL`, `ALL-2`）时，在工具栏显示轴段切换器（`Axis 1`, `Axis 2`）并标注离轴元件列表，绝不静默丢弃偏心/折转元件。
   - **模式 B：`Multi-Config Stack (多构型变焦/对焦并排剖面)`（当 `configurations.length > 1` 时激活）**：
     - 以传感器观察面 $Z_{\text{sensor}} = 0$（或首元件基准面）对齐公共毫米横轴，同比例纵向堆叠或双列网格并排展示各 `configuration_id` 剖面，并对位置发生变化的组件（变倍组、补偿组、内对焦群）自动采用对比高亮色标出位移轨迹。
   - **模式 C：`3D Space & Wireframe / GLB`（自由空间与非共轴三维光路）**：
     - 保留现有轻量 3D 正交线框以支持低开销拖拽，同时新增受控 Three.js / WebGL 本地离线只读渲染层直接加载任务目录已生成的 `optical_scene.glb`（严格遵循 `connect-src 'self'`，通过主进程受验字节流或 ArrayBuffer 传入），补齐 `X/Y/Z` 方向轴标、元件类别图例、主光束/次级弱分支线型区分与物理比例尺。
2. **资源库预览与卡片内嵌 2D 光学剖面快速预览**（`src/renderer/resource-panel.tsx`、`src/renderer/resource-preview.tsx`）：
   - 在 `ResourcePreview` 预览面板新增 **`2D Layout` 首选标签页**（置于原始 `Native JSON` 之前）：对检视中的 `os-optics-lens` 候选处方或 `os-optics-kit` 案例直接由 `SURFACE_SEQUENCE` 表面几何快速计算真比例子午轮廓 SVG（无需完整重跑密集追迹即可在 10 ms 内呈现镜片排布、非球面形态、胶合组与光阑位置），解决当前只能面对几百行折叠 JSON 盲猜结构的痛点。
3. **主进程出版级光路 SVG 导出**（`src/main/science-export.ts`）：
   - 解除当前 `exportAnalysis` 仅限 MTF / CA 导出 SVG 的限制，支持将 `Prototype Section` 与 `Multi-Config Stack` 直接导出为独立自包含矢量 SVG（可选「白底论文/报告配色」或「深色演示配色」，底部附带项目 `inputSha256` 前缀、波长、等比例尺与引擎版本元数据）。

---

## 3. 专题借鉴二：案例中的公差分析图（蒙特卡洛良率直方图与灵敏度图）

### 3.1 官网案例公差分析图的六大统计与视觉设计范式拆解

官网在案例 1（`/images/case1-18mm-tolerance.webp`：`Tolerance trials at 40 lp/mm, precision budget (plotted 128 of 128 values)`）、案例 3（`/images/case3-rb87-tolerance-en.webp`：`position_u, in-model samples (plotted 24 of 24 values)`）以及 6 组极限验证与宇瞳杯盲验报告中，展示了一套**兼顾直观工程判读与极致统计诚实性**的公差可视化标准：

1. **标题显式声明样本分母完整性（`plotted N of M values`）**：
   - 图表标题强制写出 `plotted 128 of 128 values`（或当存在追迹失败/全反射脱靶/超模型域样本时写出 `plotted K of M in-model values; M-K failed/out-of-model`），绝不通过静默剔除崩溃样本来虚增良率均值。
2. **半透明目标规格验收带（`target bounds [min, max]`）与阈值虚线**：
   - 在直方图背景直接绘制淡蓝色半透明合格区间带（如 MTF@40 lp/mm 的 `[0.6, 1.0]` 单侧下限带，或自由空间光斑落点 `position_u` 的 `[-0.05, 0.05] mm` 双侧对称容差带），边界配醒目竖向虚线。
   - 柱状分布与合格边界的相对位置使工程师一眼看清：**整体分布中心裕量**、**左尾跌出边界的失败样本柱**，以及遇到物理极限时整簇样本落在合格带外的 **`0/64` 诚实挂零状态**。
3. **全视场最差指标归约（Worst-Field / Worst-Orientation Metric）与分位数看板**：
   - 成像镜头不止看轴上，横轴直接采用 `Lowest optical MTF across tested fields and orientations`（全测试视场及子午/弧矢方向最低 MTF）或最大 RMS 光斑半径，配套展示标称值（`Nominal`）、中位数（`Q50`）、5% 最差边界分位数（`Q05` / `Q95`）及总良率（`PASS / Total` 与可评估样本良率）。
4. **三阶段主动装调补偿对比（`Nominal` → `As-Built` 被动装调 → `Compensated` 主动补偿）**：
   - 对接 `os-optics-kit tolerance` 原生 `compensation` 求解器（如统一后截距调焦垫片 `refocus shim` + 高敏感镜组主动偏心调整座），同图或双叠层对比补偿前（`As-Built`）与补偿后（`Compensated`）分布右移效果，并如实列出补偿求解状态（`SOLVED`、`BOUNDS_HIT` 行程触顶、`NOT_CONVERGED`、`WORSE_THAN_AS_BUILT`）。
5. **常规公差 vs 精密公差双档位对标（Multi-Tier Budget Screening）**：
   - 支持在同一固定随机数种子（PCG64 `seed`）或 `--replay-samples` 下对比「常规商业加工档（Standard）」与「精密加工/主动装调档（Precision）」良率跃迁（例如 `28–70 mm F2` 的常规 `16/64 (25%)` vs 精密 `64/64 (100%)`），辅助成本与良率决策。
6. **前置灵敏度龙卷风图（Sensitivity Tornado）与物理误差组（`physical_groups`）**：
   - 在运行百次蒙特卡洛前，先由 `os-optics-kit sensitivity` 计算各参数在公差尺度 $s$ 下的一阶+二阶泰勒影响量 $\Delta_{\text{Taylor}} = |D|s + \frac{1}{2}|f''|s^2$，按降序绘制水平龙卷风条形图，并醒目标记 `NEAR_EXTREMUM`（极值点附近一阶导数为零但二阶敏感，如最佳焦面与对称光路偏心）和 `STEP_DEPENDENT`；同时支持同炉玻璃折射率批次误差（`shared`）、圆盘二维径向偏心（`radial`）与面形 PV（`surface_pv`）物理分组采样。

### 3.2 RimeOptics 落地架构设计：公差与灵敏度工作流（零 `matplotlib` 依赖）

鉴于 `.runtime` 已完整内置 `os-optics-kit tolerance`、`os-optics-kit sensitivity` 与 `os-optics-kit export tolerance-report`（仅 `os-optics-kit plot` 依赖未安装的 `matplotlib`），RimeOptics 应采用与现有 `sensor-view.tsx` 一致的**「Kit 权威数值引擎（`--no-plots`）+ Main 校验持久化 + Renderer 原生交互 SVG + Main 独立 SVG/报告导出」**架构：

```mermaid
flowchart TD
  UI_SPEC["公差/灵敏度配置器\n(预设档位 Standard/Precision + 参数分布 + 补偿器 + 固定 Seed)"] --> MAIN_TOL["Main ToleranceService\n(.rimeoptics/tasks/<uuid>/tolerance 或 sensitivity)"]
  MAIN_TOL --> KIT_SENS["os-optics-kit sensitivity SPEC.json --no-plots\n(产出 summary.json + sensitivity.csv)"]
  MAIN_TOL --> KIT_TOL["os-optics-kit tolerance SPEC.json --workers N --no-plots\n(产出 summary.json + samples.csv + sampling.json)"]
  KIT_SENS --> TORNADO["Renderer SensitivityTornadoPlot (SVG)\n(|D|s + |f''|s²/2 排序 + NEAR_EXTREMUM 徽章)"]
  KIT_TOL --> HIST["Renderer ToleranceYieldHistogram (SVG)\n(target bounds 阴影带 + plotted N/M + As-Built vs Compensated 叠层)"]
  HIST --> INSPECT_SAMPLE["点击最差/失败样本柱 -> 检视或另存 s00XX/project.json 复现诊断"]
  MAIN_TOL --> EXP_REP["os-optics-kit export tolerance-report\n(导出公差预算表 + 良率统计 + loss-log.json + 矢量 SVG)"]
```

具体实施要点：

1. **后端服务与 IPC 扩展**（新增 `src/main/tolerance.ts`、`src/shared/tolerance.ts`）：
   - 支持两类持久任务（纳入 `OperationHistory` / `TasksPanel` 统一管理，支持多进程 `--workers 1..4`、实时进度推送、`taskkill /t /f` 进程树取消以及 `--resume` 断点续跑）：
     - `sensitivity`：调用 `python -I -m os_optics_kit sensitivity SPEC.json --out DIR --base INPUT.json --no-plots`。
     - `tolerance`：调用 `python -I -m os_optics_kit tolerance SPEC.json --out DIR --base INPUT.json --workers N --no-plots`（支持 `--verify-seed` 种子可复现校验）。
   - 提供**内置公差模板生成器**（无需手写几百行原始 `ops` JSON）：自动扫描当前 `opensci.project` 2.0 的 `SURFACE_SEQUENCE` 表面与组件位姿，按预设档位（`常规公差 Standard` / `精密公差 Precision` / `自由空间指向 Alignment`）一键生成曲率半径、厚度/空气间隔、元件偏心/倾斜与后焦补偿器（`refocus` 观察面轴向位移）的规范化 `SPEC.json`，同时允许高级用户在 `JsonFold` 编辑器中精细微调。
   - 在 `src/main/interop.ts` 的 `exportProject` 中放开 `'tolerance-report'` 导出格式，串联 `os-optics-kit export tolerance-report`。
2. **前端可视化组件**（新增 `src/renderer/tolerance-view.tsx`，集成于顶层导航或优化/公差工作区及分析快捷栏）：
   - **`<ToleranceHistogramPlot />`**：
     - 顶部标题严格展示 `目标指标名称 · 档位 (已绘制 K / 总样本 M，Seed #YYYYMMDD)`；若存在 `ERROR` / `OUT_OF_MODEL` / `PARTIAL` 样本，在图表右侧单独渲染醒目的**异常/超限样本计数槽**，绝不遗漏分母。
     - 绘制带虚线边界的 `target bounds [min, max]` 半透明合格区间带；合格样本柱与越界失败样本柱采用语义色 + 斜线纹理双重区分（兼顾无障碍与黑白打印）。
     - 叠加垂直参考针：`Nominal`（标称值实线）、`Q50`（中位数点划线）、`Q05` / `Q95`（5% 风险分位线）。
     - 当启用 `compensation` 时，支持一键切换或半透明叠绘 `As-Built（补偿前）` 与 `Compensated（主动补偿后）` 双分布直方图，直观展示调焦垫片/偏心座带来的良率提升幅度及补偿行程分布。
     - **交互下钻**：点击最差样本或失败分箱，可查看该样本的具体参数扰动向量（来自 `samples.csv`），并支持经用户确认将其导出为独立诊断项目 JSON 在「光路 / 分析」页直接查看崩坏原因。
   - **`<SensitivityTornadoPlot />`**：
     - 按 `taylor_change_at_scale` 降序绘制水平双向/绝对值条形图，区分一阶线性项（`|D|·s`）与二阶非线性项（`|f''|·s²/2`），自动高亮 `NEAR_EXTREMUM` 与 `STEP_DEPENDENT` 警告标签，支持勾选 Top-K 敏感自由度一键导入公差研究或主动补偿器列表。
3. **内置 `RimeAgent` 工具协同**（`src/main/agent-tools.ts`）：
   - 新增免写盘审批的只读评估工具 `run_sensitivity_analysis` 与 `run_tolerance_study`（结果自动推送到中央公差图表视图，与现有 `run_simulation` / `analyze_simulation` 体验一致），使 AI 智能体在设计完镜头后能自动履行「标称达标 → 灵敏度排查 → 蒙特卡洛良率核验」的完整闭环。

---

## 4. 其他高价值借鉴项与分阶段实施路线图

结合开发成本、`.runtime` 现有成熟度与对用户体验的拉动效应，建议按 **P0 → P1 → P2 → P3** 四个阶段推进：

### Phase P0：补齐「真比例 Prototype Layout + 蒙特卡洛公差/灵敏度闭环」（已落地交付 ✅）

> [!IMPORTANT]
> 本阶段全部核心能力已在当前分支完成代码落地、单元/运行时集成测试与 `spec-graph` 同步：

1. **真比例 2D 光学剖面图（Prototype Layout）**（`src/shared/prototype-layout.ts`、`src/renderer/prototype-layout-view.tsx`、`src/main/workspace.ts`、`src/main/science-export.ts`）：已接入 Engine `opensci.optical_section` 1.0 与 `inspect_optical_solids` 1.0，并配套毫秒级纯 TypeScript 精确球面/圆锥面/偶次非球面矢高与子午 Snell 折射预览器；支持冕牌/火石/聚合物/平板盖片/反射镜/运动群组语义双主题着色、标准光阑 T 型挡板、靶面半高、按视场分色子午光线束、顶部防碰撞折线引线标注、随缩放联动物理比例尺、`TTL`/`BFL` 尺寸线、离轴元件如实投影提示以及主进程受验出版级 SVG 导出；`ResourcePreview` 已内置即时 `2D 光学剖面` 预览与专属页签。
2. **多构型（变焦/浮动对焦）同轴对齐并排剖面（Small Multiples）**（`MultiConfigStackCanvas`）：多构型项目统一按共享传感器像面 $Z=0$ 对齐叠排，自动识别并高亮位移运动镜组，支持独立导出多构型对齐 SVG。
3. **灵敏度与蒙特卡洛公差工作区**（`src/shared/tolerance.ts`、`src/main/tolerance.ts`、`src/renderer/tolerance-view.tsx`、`src/main/interop.ts`、`src/main/agent-tools.ts`）：支持原生声明目标（`os-optics-kit sensitivity / tolerance`）与成像镜头双密度收敛最差视场复色 MTF（`sensor-mtf`）双模式，内置 `Standard / Precision / Alignment` 三档自动预算生成与 `As-Built → Focus-Shim Compensated` 调焦垫片补偿对比；交付带 `target bounds` 合格区间阴影带、`plotted K of M` 异常样本独立分母槽及最差样本误差下钻的原生 SVG 直方图与灵敏度龙卷风图，打通 `tolerance-report` 审计导出，并向 `RimeAgent` 开放 `run_sensitivity_analysis` 与 `run_tolerance_study` 实时联动工具。

### Phase P1：解锁「第一性原理可制造性账单 + 通用镜头优化/扫描 + 核心像质扩展 + 动态技能知识库」（已落地交付 ✅）

1. **第一性原理工程账单与 DFX 筛查工作台**（`src/shared/engineering-ledger.ts`、`src/main/engineering-suite.ts`、`src/renderer/dfx-sweep-view.tsx`）：
   - 已接入复合辛普森旋转曲面数值积分裸片/毛坯圆柱体积与诚实质量基准（严格区分 `DECLARED_DENSITY` 与 `CATEGORY_REFERENCE_ESTIMATE`）、逐片中心厚度/边缘厚度/最小厚度、相邻轴向空气净隙、最陡面倾角与 $D/2R$ 陡度告警，并整合 Engine `inspect_optical_solids` 与 `os-optics-kit dfx check`（`public-screening` `PUBLIC_SCREENING` DFM/DFA/DFT 规则集）及 `RimeAgent` `screen_dfx_manufacturability` 联动工具。
2. **1D/2D 参数扫描与通用多变量有界优化**（`src/shared/engineering-ledger.ts`、`src/main/engineering-suite.ts`、`src/renderer/dfx-sweep-view.tsx`、`src/renderer/optimization-panel.tsx`）：
   - 在完整保留既有 `interop-optimization` 扩束器夹具向后兼容性的基础上，开放面向任意 `opensci.project` 2.0 的表面曲率半径、局部顶点 Z、圆锥系数及组件位姿自由度发现器，支持 `kit-targets`（`os-optics-kit sweep`）与 `sensor-mtf` 双密度收敛最差视场 MTF 的 1D 响应曲线与 2D 热力图扫描（含 `sweepSvg` 出版级导出，完整保留 `OUT_OF_MODEL` 网格点），以及面向任意含声明目标项目的通用多变量 `os-optics-kit optimize`（强制校验 `REPRODUCED` + `dense` 双重验证门与 `os-optics project check` 复核采纳）及 `RimeAgent` `run_parameter_sweep` / `run_kit_optimization(action="run_generic")` 工具。
3. **核心波动衍射像质、扇形像差与二次反射鬼像分析补齐**（`src/shared/wave-aberration.ts`、`src/renderer/wave-aberration-view.tsx`、`src/main/workspace.ts`、`src/main/science-export.ts`）：
   - 已在 `ScienceAnalysis` 快捷图标栏、`Workspace.analyze`、`analysisSvg` 导出与 `RimeAgent` `analyze_simulation` 中接入 Engine `results imaging`（Strehl 比、像方 NA、2D 衍射 PSF 热力图、衍射 vs 衍射极限 MTF、圈入能量 $R_{50}/D_{80}$ 曲线，严格省略非 `KNOWN` 量并分块均值降采样 PSF 核防止超节点上限）、`os-optics-kit fans`（子午与弧矢横向光线像差与波前 OPD 扇形图）以及 `results ghosts`（二次反射鬼像焦点偏移与辐照度风险分布图及反射对台账）；并为 `RimeAgent` 挂载只读 `consult_optical_skill` 工具以实时查阅 `.runtime` 内置 `os-optics-kit skills list/show` 手册。

### Phase P2：升级「设计树（Design Tree）、高阶公差分组、扩展物理场与并行多方案对比」（已落地交付 ✅）

1. **高阶物理耦合公差分组与干预归因**（`src/shared/tolerance.ts`、`src/main/tolerance.ts`、`src/renderer/tolerance-view.tsx`）：
   - 已开放完备划分的 `physical_groups`（同炉玻璃批次折射率 `shared`、`(dx, dy)` 与 `(tx, ty)` 二维圆盘径向联合偏心/倾斜 `radial`、单表面 `surface_pv`），同时在 `os-optics-kit tolerance` 与 `sensor-mtf` 双模式统一生效；新增 `ToleranceService.runIntervention`（`os-optics-kit sensitivity --intervene` / `sensor-mtf` 固定误差组重放归因）与 `RimeAgent` `run_tolerance_intervention` 工具；并加固非跨零亚微米后焦垫片边界精确钳制与全补偿失败样本零良率如实披露。
2. **扩展波动/焦场/实景卷积分析、CSV 处方导入与多处方并排对比**（`src/shared/p2-wave-field.ts`、`src/renderer/p2-wave-field-view.tsx`、`src/main/workspace.ts`、`src/main/interop.ts`、`src/renderer/interop-modulator-view.tsx`、`src/renderer/resource-panel.tsx`）：
   - 分析工作台与 SVG 导出已接入 `field-aberrations`（`os-optics-kit field` 场曲/像散/畸变）、`through-focus-imaging`（离焦衍射 MTF 曲线）、`focal-field`（Richards-Wolf 高 NA 矢量衍射焦场 XY/XZ 截面与纵向 $|E_z|^2$ 能量占比）、`image-simulate`（2D 几何 PSF 靶标卷积成像，兼容多谱线 RGB 与单/双谱线激光源并内置纯标准库 PNG 编码）及 `handoff`（外部物理光学交接包）；资源与互操作页已接入 `csv-surface-table/1`（`.csv` 目录玻璃查表 + `os-optics project check` 验证）处方导入及 `os-optics-lens compare`（`2..10` 份处方并排对比矩阵，完整保留 `comparable` 与 `differs_by`）。
3. **`os-optics-kit node` 多方案分支设计树**（`src/shared/design-tree.ts`、`src/main/design-tree.ts`、`src/renderer/design-tree-view.tsx`、`src/main/agent-tools.ts`）：
   - 在 `<projectDir>/.rimeoptics/design-tree/<slug-hash>/` 隔离沙箱内接入完整 `os-optics-kit node` 工作流（`commit` 自动挂载匹配的运行目录、`solution start/status` 多分支管理、`mark` 里程碑/交付标记、`diff` 节点对比、`reproduce` 独立复现、零副作用副本 `previewCheckout` 以及经 `os-optics project check` 验证并保留 `Ctrl+Z` 撤销栈的 `checkoutToActiveProject`），配套 `RimeAgent` 免审批沙箱分支管理 `manage_design_tree` 与需 Proposal Diff 审批卡确认的 `checkout_design_tree_node`。

### Phase P3：三维实体光机预览、跨学科交接、可选 `os-optics-lc` 与全离线安装包（已落地交付 ✅）

1. **3D `optical_scene.glb` 半透明实体查看器与 `assembly plan` 光机装配规划**（`src/shared/glb-solid-scene.ts`、`src/renderer/glb-solid-viewer.tsx`、`src/renderer/science-view.tsx`、`src/main/engineering-suite.ts`、`src/renderer/interop-modulator-view.tsx`）：
   - 光路面板新增 `3D GLB Solid` 投影模式，采用零第三方重型引擎依赖的纯 TypeScript 二进制 glTF 2.0 解析器读取 `optical_scene.glb`（完整还原节点层级矩阵、XYZW 四元数、`extras` 元件身份与 PBR 半透明材质），支持交互式轨道旋转、平移、滚轮缩放、深度排序半透明透镜着色与真实三维光束叠绘；实体/DFX 与互操作工作台接入 `os-optics assembly plan`（支持传入自定义 `opensci.public_mechanical_catalog` 1.0 JSON 并汇总设计/采购 BOM；当上游机械件目录处于 `NOT_OFFERED` 状态时清晰提示前置要求）。
2. **科学计算生态交接面板（`interop`）、线性光学网络与 SLM/LCOS 职责理顺**（`src/main/interop.ts`、`src/main/engineering-suite.ts`、`src/main/engine.ts`、`src/main/runtime-state.ts`、`src/renderer/interop-modulator-view.tsx`）：
   - 开放 `os-optics interop list/show --json` 科学计算库交接指南、`os-optics-kit modulator profiles/profile`（LCOS 相位调制与 DMD 衍射级次档案）以及 `os-optics project network`（`opensci-linear-optical-network/v1` 散射/琼斯线性光学网络导出）；在 `Engine.doctor()` 与 `RuntimeState` 中将 `os-optics-lc` 降级为可选液晶物理扩展包，核心三包就绪即放行全部几何/波动与 SLM/DMD 工作流。
3. **全离线一体式发行包变体（Full-Offline Bundle）**（`src/main/engine.ts`、`scripts/bundle-offline-runtime.mjs`、`build/electron-builder.offline.json`、`package.json`）：
   - 新增 `npm run runtime:bundle-offline` 离线资产归档脚本（校验打包 `manifest.json`、离线 wheelhouse、受管 Python 3.12 与种子 `catalog`）及 `npm run dist:win:offline` 打包配置；`Engine.setup()` 自动探测 `resources/offline-runtime/` 并以 `uv pip install --no-index --find-links` 与本地离线目录复制完成零外网环境初始化。
