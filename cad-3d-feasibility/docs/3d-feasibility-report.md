# 「CAD 查看器支持 3D 图纸」可行性评估报告（架构层面）

> 评估人：软件架构师 高见远 ｜ 评估对象：CADViewer-V2 单文件 HTML 应用 ｜ 结论先行，依据均为已确认的系统事实 + 开源组件公开资料。

---

## 0. 结论先行（TL;DR）

**可行，但要选对路线。**

1. **现有管线（dwgdxf/acadrust → DXF → 2D drawable → Canvas 2D）不可能"顺路"升级出 3D 能力**——它是纯 2D 转换器，引擎中 3DSOLID/3DFACE/MESH 出现 0 次，不解析任何 3D 几何。
2. **3DSOLID（ACIS 数据）解析是深坑，建议明确不做**（估 3~6 人月起，且受 ACIS 格式授权与文档缺失制约）。
3. **最务实路径：绕开 DWG，从源头 SolidWorks 直接导出中性格式**。MVP 用 **STL/glTF + three.js 独立 3D 视图**（约 8~12 人日）；完整版再加 **STEP/IGES（occt-import-js，WASM 约 13MB）**（累计约 18~28 人日）。
4. **架构上采用"双视图共存"**：2D 模式一行代码不动（13 套 Playwright 回归零影响），3D 模式为独立的 WebGL 画布 + 独立加载器，单 HTML 内按需切换。
5. **主要工程风险不在渲染，而在分发**：file:// 协议下 WASM/Worker 加载受限 + 单文件 base64 内联 13MB 体积膨胀——有解，但需要 1~2 天技术验证（spike）。

---

## 1. 需求澄清：「打开 3D 图」的三种含义

| 含义 | 场景描述 | 技术实质 | 可行性判断 |
|---|---|---|---|
| **(A) 打开含 3D 实体的 DWG** | AutoCAD 内建的 3D 建模产物：文件里含 3DSOLID / 3DFACE / MESH / POLYFACE 实体 | 3DFACE/MESH 是显式网格（可直接读坐标）；3DSOLID 内嵌 **ACIS B-rep 二进制数据**（SAT/SAB），DXF 里只是一段编码文本 | 部分可行：网格类实体可解析（路线 1）；3DSOLID 是深坑（路线 2）。**且注意：用户现有图纸源是 SolidWorks 导出的 2D 工程图，大概率根本不含这些实体** |
| **(B) 打开 SolidWorks 导出的 3D 中性格式**（STEP/IGES/STL/glTF/OBJ） | 从 SolidWorks 另存为标准交换格式，查看零件/装配体 3D 模型 | STEP/IGES 是 B-rep（精确曲面），需 OCCT 级内核解析；STL/OBJ/glTF 是已三角化的网格，three.js 直接加载 | **完全可行且成本低**。这是与企业现有工具链（SolidWorks 是源头）最契合的路径，**推荐主攻** |
| **(C) 2D 图纸伪 3D 展示** | 给平面图加立体观感 | 纯视觉噱头，无工程价值 | 不认为用户要这个，不建议投入（如需仅是特效层，1~2 人日） |

**关键判断依据**：SolidWorks 工程图导出 DWG 时，3D 模型信息**不会**随 DWG 走——导出的是投影视图线条。所以场景 (A) 对该用户大概率是"伪需求"；真正的"3D 图"应该是 SolidWorks 里的模型本身 → 即场景 (B)。

---

## 2. 技术路线对比

| | 路线 1：DXF 网格实体 + three.js | 路线 2：ACIS SAT 解析 | 路线 3：occt-import-js（STEP/IGES） | 路线 4：STL/OBJ/glTF 直接加载 | 路线 5：双视图集成架构 |
|---|---|---|---|---|---|
| **适用前提** | DWG 内确有 3DFACE/POLYFACE/MESH 实体 | DWG 内有 3DSOLID | 用户能从 SolidWorks 导出 STEP/IGES | 用户能导出 STL/glTF（SolidWorks 原生支持，零门槛） | 不独立成立，是 1/3/4 的**交付形态** |
| **技术方案** | 现有自写 DXF 解析器增加 3 类实体解析 → 生成 mesh drawable → three.js 渲染 | 自研 ACIS B-rep 解析器（拓扑、曲面求交、三角化） | occt-import-js（WASM 版 OpenCascade，**~13MB**）解析 B-rep → 内置三角化 → 输出 three.js 兼容 JSON → three.js 渲染边线+网格 | three.js 官方 STLLoader/OBJLoader/GLTFLoader，FileReader 读文件（file:// 友好） | 2D Canvas 与 3D WebGL 双画布共存，模式切换；3D 只读 |
| **工作量** | **5~8 人日**（解析 3 人日 + 渲染/交互 2~5 人日） | **60~120 人日**（3~6 人月）起步，不封顶 | **8~12 人日** MVP（WASM 加载 2~3 + 场景渲染 3~4 + 边线/剖切等 2~4 + 打包验证 1~2） | **3~5 人日** | **3~5 人日** 架构切换 + **2~3 人日** 构建脚本改造 |
| **渲染质量** | 中（只有别人存进来的网格面） | 理论最高 | 高（精确 B-rep + 受控三角化 + 边线提取，机械件观感专业） | 中高（网格即所见，无精确边线；可加 EdgesGeometry 近似） | — |
| **体积代价** | ~0（复用现有解析器） | 巨大（自研代码） | **+13MB WASM**（base64 后 ~17MB） | three.js 本体 ~700KB（minified，本地无 gzip） | ~0 |
| **风险** | 中：**数据可得性风险**——用户图纸可能根本没有这类实体 | 极高：格式私有、版本碎片化、无完整开源实现、Spatial 商业授权壁垒 | 中低：LGPL-2.1 许可需注意（应用本身不分发源码修改版则可用）；超大装配体内存压力 | 低 | 低 |
| **裁决** | **待定**——先让用户提供 1~2 个"打不开的 3D DWG"样例确认数据是否存在，存在才做 | **不做**（明确排除） | **完整版做** | **MVP 首选** | **必做**（它是所有路线的容器） |

### 路线 2 为什么是深坑（展开说明）

3DSOLID 在 DXF 中的实体数据是 **ACIS SAT/SAB**——Spatial（达索子公司）的私有 B-rep 内核格式：
1. **无公开规范**：只有逆向工程资料和零星开源解析器（均不完整、不支持现代 ACIS 版本，SolidWorks 2020+ 导出的记录格式更复杂）；
2. **解析只是第一步**：拿到 B-rep 拓扑后还要做曲面求值、布尔容差处理、三角化（相当于重写半个 OpenCascade），这是 OCCT 几百人年工作的子集；
3. **授权风险**：完整实现需对标 Spatial ACIS 商业授权，开源路线不存在捷径；
4. **量级结论**：60 人日是"能转出勉强可看的网格"的下限，工程上无性价比——**这正是"应该换格式而不是啃格式"的教科书案例**。

---

## 3. 与现有架构的兼容性

### 3.1 单文件分发约束（最硬的约束）

| 项 | 影响 | 对策 |
|---|---|---|
| occt-import-js WASM ~13MB，base64 后 **~17.3MB** | 单 HTML 膨胀到 ~19MB；`build_single_v2.cjs` 内联时间与双副本分发体积均受影响；浏览器 wasm 编译冷启动 1~2s | 方案甲：**3D WASM 作为可选伴生文件**（`CADViewer-3D.occt.wasm` 与 HTML 同目录），运行时检测存在才启用 STEP，STL/glTF 不依赖它——2D 单文件承诺完全保留；方案乙：全内联（接受 19MB）。**推荐方案甲** |
| three.js ~700KB minified | 全内联后 HTML 从 1.27MB → ~2MB，可接受 | three.js 支持 UMD 全局构建，可直接内联进现有 `<script>` 结构，**无需引入打包器**，与 build_single_v2.cjs 兼容 |
| occt-import-js 是 ESM/CJS 双发 + 运行时 fetch 自己的 .wasm | file:// 下 fetch 失效，默认加载路径必挂 | spike：改造加载逻辑——读伴生文件改用 `XMLHttpRequest`/input[type=file]，或用户手动选择 wasm 文件后 `WebAssembly.instantiate` 直接喂字节。emscripten 胶水支持 `wasmBinary` 参数，技术上可行，**需 1~2 人日验证** |

### 3.2 file:// 协议限制

- **禁 `fetch()`/ES module 远程加载**：现有架构本就单文件自足，新增代码继续走内联/全局变量模式即可；
- **Worker**：file:// 下 `new Worker('file://…')` 被浏览器阻止；blob URL worker 在 Edge/Chrome 上通常可用但属灰色地带。对策：STEP 解析（秒级~十秒级）先在主线程跑 + 分块进度提示，若卡顿再 spike blob worker，不作为 MVP 依赖；
- **文件读取**：全部通过 `<input type="file">` → `FileReader`/`ArrayBuffer`，天然绕开 fetch 限制，且符合用户"双击打开、选文件"习惯。

### 3.3 Canvas 2D 与 WebGL 共存

- 无冲突：2D 用现有 `<canvas>`（CanvasRenderingContext2D），3D 新增独立 `<canvas>`（WebGL2）+ three.js WebGLRenderer，**互不占用句柄，切换时 display 切换**；
- 上下文上限（每页 ~16 个）远未触及；
- 3D 场景独立于 2D drawable 模型：**3D 模式只读查看**（旋转/缩放/平移/剖切/测量留待后续），不做乐观锁状态管理，编辑功能 100% 留在 2D 模式——避免把 12+ 轮打磨的 2D 编辑器拖入 3D 复杂度泥潭。

### 3.4 现有 13 套 Playwright 回归

- **零影响的前提**：2D 管线（dwgdxf → DXF 解析 → buildDrawables → Canvas 2D）**一行不改**；所有 3D 代码走新增文件 + 模式开关，默认 2D；
- 回归风险点仅两处：① 构建脚本改动（内联新资源）可能改变 HTML 结构 → 补 1 条"应用可启动 + 2D 模式渲染"冒烟断言即可；② 新增的 `file` input 与模式切换按钮不得改变现有 DOM 选择器 → 用新 id。
- 新增测试建议：3D 模式加载 STL 样例 + 截图比对，1 套即可，不必急于覆盖。

---

## 4. 工作量估算与里程碑（保守口径）

| 阶段 | 内容 | 人日 | 累计 | 风险 |
|---|---|---|---|---|
| **M0 技术验证 spike** | file:// 下 occt WASM 加载可行性 + three.js 内联冒烟 + STL 样例渲染 PoC | 2 | 2 | 低 |
| **M1 MVP（路线 4+5）** | 双视图架构 + three.js 集成 + STL/glTF/OBJ 加载 + 视觉样式（材质/背景/栅格）+ 构建脚本改造 + 1 条回归 | 8~12 | **10~14** | 低 |
| **M2 完整版·格式扩展** | occt-import-js 接入（STEP/IGES/BREP）+ 三角化参数 UI + 边线渲染 + 大文件内存保护（>100MB STEP 拦截提示） | 6~10 | **16~24** | 中低 |
| **M3 完整版·DWG 内 3D 实体（可选，取决于样例确认）** | DXF 解析器扩展 3DFACE/POLYFACE/MESH + three.js 渲染 | 5~8 | **21~32** | 中 |
| ~~路线 2 ACIS~~ | ~~3DSOLID B-rep 解析~~ | ~~60~120+~~ | 明确不做 | 极高 |

> 人日按 1 名熟悉该代码库的前端工程师计。若 spike（M0）失败（概率低），M2 换降级方案：提供 SolidWorks 侧"另存 glTF"操作指引文档替代 STEP 支持，M1 交付不变。

---

## 5. 推荐方案（分阶段）

### 推荐架构：**"2D 主体不动 + 3D 旁路视图"的双引擎单应用**

```
CADViewer-V2.html（单文件）
├── 2D 模式（现状，零改动）：dwgdxf → DXF 解析 → drawables → Canvas 2D + 全部编辑功能
└── 3D 模式（新增，只读）：FileReader 读文件 → 按扩展名分流
    ├── .stl/.obj/.glb/.gltf → three.js 官方 Loader（MVP）
    ├── .step/.stp/.iges/.igs → occt-import-js（完整版，WASM 伴生文件按需加载）
    └── .dwg → 现有转换后检测 DXF 内 3D 实体（M3，可选）→ 提示"此 DWG 含 3D 网格，切换 3D 视图"
```

### 取舍理由

1. **MVP = 路线 4 + 路线 5（STL/glTF + 双视图），10~14 人日**：SolidWorks 另存 STL/glTF 是用户侧零学习成本的操作（导出对话框两次点击）；three.js 是该问题域事实标准、官方 Loader 开箱即用；不碰 OCCT 就完全规避 WASM 分发难题，单文件承诺原样保留。
2. **完整版 = MVP + 路线 3（STEP/IGES）**：STEP 保留装配层级与面颜色（AP214），是机械行业的正牌交换格式；occt-import-js 输出 three.js 兼容 JSON、内置三角化（linearDeflection 0.1mm 适合机械件），工程质量有保障；以**伴生 wasm 文件**方式交付，把 17MB 体积从"必选"变"可选"。
3. **明确不做 ACIS（路线 2）**：见 §2。用"从源头换格式"替代"在终端啃私有格式"——用户手里就有 SolidWorks，这是成本最低的杠杆点。
4. **3D 只读、不进编辑器**：2D 编辑器 12+ 轮打磨的资产不受污染；3D 查看（OrbitControls + 剖切 + 测量）作为独立演进线。
5. **分发建议**：维持单 HTML（MVP）；完整版为"HTML + 可选 wasm 伴生文件"两个文件，缺 wasm 时 STEP 按钮置灰并提示，不影响其余功能。

---

## 6. 待用户确认的问题清单

| # | 问题 | 影响的决策 |
|---|---|---|
| 1 | **"3D 图"具体指什么？**能否提供 2~3 个打不开的样例文件（含扩展名与来源）？ | 决定 (A)/(B) 真伪，决定 M3 是否立项 |
| 2 | SolidWorks 版本？设计人员能否配合统一"另存为 STL/glTF/STEP"的导出规范？ | 决定格式路径与是否需要写导出指引 |
| 3 | 3D 用途是**只读查看**，还是需要剖切/测量/装配爆炸等？ | 决定 M2 之后的功能优先级与人日 |
| 4 | 典型模型规模：单零件还是装配体？单个文件多大？ | 决定是否需要 Worker/内存保护/降精度策略 |
| 5 | **单文件分发是硬约束吗？**能否接受"HTML + 3D wasm 伴生文件"两文件形态？ | 决定完整版 STEP 支持的交付形态 |
| 6 | 是否需要在 3D 视图里反查/联动 2D 工程图（模型-图纸对照）？ | 若需要，属新需求，需单独评估（+15 人日级） |
| 7 | 车间/办公电脑的显卡与内存水平（有无独显、8GB/16GB）？ | 决定 three.js 渲染质量档位与 STEP 文件大小上限 |
| 8 | 含 3D 实体的 DWG 是否真实存在于企业图纸库中（AutoCAD 建模产物）？ | 决定路线 1 的数据可得性 |

---

*评估依据：现有系统架构事实（dwgdxf@2.0.1/acadrust MIT、R13~R2018、引擎无 3D 实体支持）、occt-import-js 公开资料（~13MB WASM、LGPL-2.1、STEP/IGES/BREP、three.js 兼容输出）、three.js 官方 Loader 能力、file:// 协议浏览器行为。所有估算为保守口径，实际以 spike（M0）结果校准。*
