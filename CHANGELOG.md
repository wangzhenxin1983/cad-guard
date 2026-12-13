# 变更记录

## 1.9.5 - 2026-12-13（Cloudflare Pages 公开生产）

### 全模块缺陷修复、3D 导出与可加工性评估完善

- **3D 导出与交互修复**（`core/renderer.js`）：
  - 新增无副作用临时导出组 `buildExportGroup()`，修复导出 OBJ 重挂载导致场景模型清空及返回 `res.output === undefined` 的崩溃；修复导出 STL 传数组导致 `scene.traverse is not a function` 崩溃
  - 重写 `exportSTEP()` 为标准 ISO-10303-21 AP214 `FACETED_BREP_SHAPE_REPRESENTATION` 结构，已通过 OCCT 回读验证
  - 导出下拉 `#c3dExportSel` 移除单选禁用联动并增加默认占位项，修复默认首项 GLB 无法直接触发导出的问题
  - 补齐 `.brep` / `.brp` 解析分支；退出 3D（`hide()`）时暂停 WebGL 渲染循环并同步 `cad3dMode`；全局快捷键过滤表单输入；补齐改色撤销与撤销栈溢出显存释放；修复专有格式引导弹窗
- **3D-only 可加工性审查打通与审图加固**（`review/rule-engine.js`、`review/difficulty-model.js`）：
  - `collectMfgEvidence()` 采集 3D `meshCount` / `triCount` / `brepFaceCount`，解决 3D-only 模型置信度仅 35% 永远「暂不可评分」的缺陷
  - 标记误报后按当前审查模块重跑（不再重置为混合全量）；3D 审查会话与 HTML 报告优先读取 3D 文件名及 WebGL 截图；修复结构化字段定位 Toast 反转；`csvCell()` 新增 CSV 公式注入转义
- **AI / PDF / 2D / 体验与反馈修复**：
  - `ai/model-gateway.js`：修复 `reviewIssues()` 中 `opts.scope` 运算符优先级 BUG；修复取消「仅本次会话保存 Key」刷新后仍被清空的问题；同步 3D 文件名及 AI 2D 插入后隐藏欢迎卡
  - `core/pdf-viewer.js`：新增 `openSeq`/`renderSeq` 并发保护、损坏 PDF 不残留遮罩、导出 `CADPDF.fit()`
  - `core/drawing-model.js`：`CAD_APP_VERSION` 改为动态读取版本 meta；修复圆形/圆弧包围盒漏算左下角；等待 DWG 异步转换完成后再关闭加载进度条；空画布新建图层判空保护；清理重复旧反馈代码
  - `core/experience.js` & `core/feedback.js`：恢复桌面端 `←/→` 问题导航快捷键；修复加载标题双重转义；移除欢迎页误导性的「图片类」标签；修复反馈提交竞态、PDF 扩展名识别、3D 状态检测与公开包 `sharecode` 静态门禁误报
- **在线合规页脚与文档同步**：
  - `build_online_split.cjs` 将 `#cadguard-legal-footer` 注入 `#app` 底部使其在 100vh 视口内可见；修正 `licenses.html` 联系邮箱与依赖许可说明
  - `package.json` 的 `build:online` 与 `test:full` 默认切为 `--public-split`；同步更新 `README.md`、`ARCHITECTURE.md`、`KNOWN-LIMITATIONS.md`
  - 回归测试补充 3D 多格式导出与 STEP 回读、3D-only 可加工性评估、CSV 防注入、PDF 异常恢复、在线页脚可见性等断言；`npm run test:full` 全量通过

## 1.9.4 - 2026-11-14（已发布 · Cloudflare Pages 公开生产）

### 发布可追溯性与公开版合规收口

- **P0-1 发布包来自脏工作区**：全部源码/文档改动先提交到干净工作区并打 tag `v1.9.4`，再从该干净提交重建 `public-split`，`release-info-online.json` 的 `gitDirty=false`、`gitTag=v1.9.4`、`gitCommit` 与 tag 一致；生产地址固定 `https://cad-guard.pages.dev/`
- **P0-2 `check_online` SHA 基准错误**：不再固定比对 WorkBuddy split 镜像；按线上 `deploymentMode` 自动选择本地基准（`public-split` → `release/public-host/cloudflare-pages/site/index.html`，`split` → `工作\CAD编辑器在线版\index.html`），`CAD_LOCAL_PKG` 保留最高优先级；新增「线上 index SHA === 线上 release-info 声明 sha256」独立校验，应用门禁 25→26 项
- **P0-3 风险负责人未指定**：重写 `SECURITY-RISK-ACCEPTANCE.md` 为 Cloudflare Pages 公开版前提（平台门禁实测 7/7），落实 Beta 风险负责人 / 反馈处理负责人 / 安全事件联系人 / 下线与回滚负责人四角色（均由史塔克兼任），并记录 `'unsafe-eval'` 的功能必要性与接受措施
- **P0-4 发布元数据不符**：`build_online_split.cjs` 与 `stage_workbuddy.cjs` 的 `platformSecurity` 按部署模式如实生成；`public-split` 的 `customHeadersSupported` / `compressionManagedByPlatform` 改为 `true`，附 `headerSource='_headers'`、`compression='br'` 与验证命令；`deploy/public-static/README.md` 去掉「暂不启用」旧结论
- 合规页面（隐私 / 使用条款 / 已知限制 / Beta 说明 / 第三方许可）与 CSP 的 `blob:` `'wasm-unsafe-eval'` `'unsafe-eval'` 三条指令一并纳入本版本
- 审查引擎 `MODULE_VERSION` 保持 `0.21.0`；3D/PDF runtime hash 未变

## 1.9.3 - 2026-11-13（已发布 · WorkBuddy split 生产）

### 修复制造上下文向导文字看不清

- 根因：`.rvCtxRow input,.rvCtxRow select` 使用半透明背景 `rgba(128,128,128,.08)` + `color:inherit`；深色主题下浏览器原生 `<select>` 弹出层按系统浅色底渲染，浅色文字落在浅底上不可读（仅系统高亮的选中项可见）
- 表单控件改为不透明 `var(--panel2,#2b313a)` 背景 + `var(--txt,#e6e9ef)` 文字，并加 `color-scheme:dark`；`option` 显式深底浅字，数字输入框 spinner 同步适配深色
- 同步提升标签（opacity .75→.92）、底部说明（.62→.8）、输入 placeholder 与配置按钮/摘要的对比度
- `test_mfg_assessment.cjs` 新增 5 项对比度断言（5 个 select 深色配色、option 文字/背景 WCAG 对比度 ≥ 4.5、浅字深底、标签/说明亮度、placeholder 显式浅色），专项 64→69 项
- tag `v1.9.3`；审查引擎 `MODULE_VERSION` 保持 `0.21.0`，3D runtime hash 未变，域名与分享码不变

## 1.9.2 - 2026-11-13（已发布 · WorkBuddy split 生产）

### 精简审查中心侧栏入口

- 移除审查中心侧栏顶部的两张模块卡片 `#rvRunStandard` / `#rvRunMfg`（容器 `#rvModuleCards`）及其 CSS、点击绑定与 `renderReport()` 高亮逻辑；模块运行统一由主页面工具栏与 3D 覆盖层双入口承担
- 保留「⚙ 配置制造上下文」向导、`#rvMfgGate` / `#rvMfgForm` 工艺必选门禁，以及「合并导出」「导出评估」等全部导出能力
- 帮助弹窗、README、ARCHITECTURE 文案同步；`review_e2e.cjs` / `test_review_entries.cjs` 断言改为「卡片下线 + 配置向导/合并导出保留」，用例数不变（118 / 8）
- `check_online.cjs` 的组合断言附加源码级卡片下线校验（仍 19 项）；侧栏为懒创建，故用响应体文本而非 DOM 查询，避免假 PASS
- tag `v1.9.2`；审查引擎 `MODULE_VERSION` 保持 `0.21.0`（未改规则集 / 会话 schema），域名与分享码不变

## 1.9.1 - 2026-11-13（已发布 · WorkBuddy split 生产）

### 主页面 / 3D 双审查入口

- 取消运行时注入的全量「🔍 审图」按钮（`#btnReview`），主页面改为两个独立入口：`#btnReviewStandard`（📐 图纸规范性审查）与 `#btnReviewMfg`（⚙️ 可加工性审查），点击即直接运行对应模块并打开结果侧栏
- 3D 视图覆盖层同步拆分：`data-act="review-standard"` / `"review-mfg"`，不再有全量审图入口；保留侧栏 `zIndex=10001` 强制显示，并补 `classList.remove('hidden')`
- 侧栏两张模块卡片 `#rvRunStandard` / `#rvRunMfg` 与「合并导出」保持不变
- 修复冷启动点击可加工性入口时门禁提示不可见：`runManufacturing()` 与 `run()` 的工艺门禁分支补 `styleOnce()` + `ensureSidebar()` + `remove('hidden')` 三件套（`.hidden` 是 `transform:translateX(100%)`，门禁 `return null` 不经过 `renderReport()`）
- 门禁断言同步：`check_online.cjs` 改为组合断言（仍 19 项，校验新入口存在且旧按钮下线）；`review_e2e.cjs` 改为两入口 + 旧按钮下线两项
- 新增 `test_review_entries.cjs` 专项（双入口、门禁可见性、卡片保留、3D 入口、移动端无溢出），挂入 `test:full`
- `core/renderer.js` 属 `lazy3D`，改动后重建 `online/3d-runtime.<hash>.js`；审查引擎 `MODULE_VERSION` 保持 `0.21.0`（未改规则集 / 会话 schema）
- tag `v1.9.1`；域名与分享码不变

## 1.9.0 - 2026-11-13（已发布 · WorkBuddy split 生产）

### 第二阶段：可加工性审查 MVP

- 新增三个独立模块：`review/manufacturing-context.js`、`review/difficulty-model.js`、`review/economics-model.js`（均挂入 `modules.cjs`，须早于 `rule-engine.js`）
- 制造上下文向导：加工方式 / 材料及牌号 / 批量必填，另含毛坯形式、板厚规格、公差等级、表面粗糙度、表面处理、热处理、企业能力配置、4 项可选费率；**工艺绝不自动猜测**，未知字段与非法枚举一律清洗
- **工艺必选门禁**：未确认上下文时点击「⚙️ 可加工性审查」不运行规则、不评分、不写会话，明确提示「请先确认加工方式」并自动展开向导；`run({module:'manufacturability'})` 入口同样校验，返回 `null`
- 可加工性审查只执行用户确认工艺的规则范围（`processScope=[process]`）；「📐 图纸规范性审查」无需上下文，仍可独立运行
- 难度 D1～D5：7 维权重（25/20/15/15/10/10/5）、0～100 分、置信度 = 已获取权重 / 全部权重、逐维证据、缺失信息、降难建议；置信度 <60% 返回「暂不可评分」，缺失维度风险为 `null` 而非 0（不默认低风险）；纯函数确定性
- 相对成本：7 项构成占比、0～100 相对指数、低 / 基准 / 偏高三档、主要驱动项、降本敏感项、报价准备度、模型版本与输入参数快照；**不输出金额**（`currency/amount` 恒为 `null`），明确标注「估算、不能替代供应商报价」；批量变化通过固定成本摊销体现；难度不可评分时同步暂停成本结论
- 会话升级 `VERSION 2.1.0` / `schemaVersion 3`：保存 `manufacturingContext` / `difficulty` / `economics`；旧 v1/v2 会话懒迁移补 `null`，**不改写历史 localStorage**
- 报告新增「可加工性评估」段（合并报告不混入）、CSV 新增「模块」列、侧栏新增评估面板与「导出评估」JSON（含完整输入快照）
- 审查引擎 `MODULE_VERSION 0.21.0`；新增回归 `test_mfg_assessment.cjs`（`npm run test:mfg`），并入 `test:full`
- **发布**：WorkBuddy split 生产包，tag `v1.9.0`；线上由 V1.8.0（R6 修复版）升级，域名与分享码不变
- 本阶段不做：工艺专项权重（CNC / 钣金 / 激光 / 3D 打印 / 模具）、企业费率金额化、多工艺方案比较、批量敏感性分析、AI 解释与历史项目对比（属第三～四阶段）

### 第一阶段：审查中心模块拆分（随 1.9.0 一并发布）

- 将混合审查拆为两个独立模块：**图纸规范性审查**（`drawing-standard`）与**可加工性审查**（`manufacturability`）；停止使用「设计审图」名称
- 新增 `reviewModule` 作为唯一模块标识，由既有 `category` 派生（design→drawing-standard / manufacturing→manufacturability）；**70 条规则归属不变**，历史报告口径保持可比
- `review-session.js` 升至 `VERSION 2.0.0` + `schemaVersion 2`；STORE_KEY 不变，旧 v1 会话读取时懒迁移（按 issues 的 category 推导，混合→all），**不改写历史 localStorage**
- `rule-engine.run(options)` 支持 `module`；不传参数时保持原全量行为（兼容既有回归）；分流后各自排序编号，实现独立计数
- 审查中心新增两张功能卡片，各自独立运行；报告标注模块名，默认按当前模块导出，另提供「合并导出」（报告内按模块分区）
- 全局术语改名（标签、报告、CSV、AI 提示词、HTML meta、帮助弹窗、package/README），并给 AI 加「不评价设计意图 / 不猜测工艺 / 估算≠报价」边界
- `verify_rule_registry.cjs` 解析式兼容带参 `run()`，校验断言不变
- 回归：review_e2e **117/0**（新增 6 项模块隔离）、test_review_session **21/0**（新增 5 项旧数据迁移）
- **本阶段不做**：制造上下文向导、工艺必选门禁、D1～D5 难度模型、经济性分析、规则重新归类（属第二～四阶段）
- 已知限制：未选择加工工艺时，工艺专项规则仍按既有 `filterIssuesByProcess` 过滤，可加工性审查可能得到空结果；制造上下文引导将在第二阶段补齐

## 1.8.0 后续维护（2026-11-12 ~ 11-13，已随重发布上线）

### WorkBuddy split 生产回归与可选公开分包

- 在线构建切换为 `public-split`，3D/PDF runtime 不再读取或传播 `sharecode`
- 公开包移除 WorkBuddy SDK 和 publishable key，公开 AI 强制 BYOK / 本地 Ollama
- 新增公开入口、runtime 查询参数、AI 策略和敏感字符串门禁
- 暂存目录迁移为 `release/workbuddy-stage/public-split/site`
- 确认 WorkBuddy 无分享码访问返回 403，公开版需迁移到支持公开静态访问的托管
- 新增 Cloudflare Pages、Nginx、Caddy 公开托管配置与专用暂存包生成脚本
- CI 增加公开静态托管制品上传
- 记录 Cloudflare Pages 大陆可达性和企业内网 Nginx/Caddy 备选边界
- 明确当前生产继续使用 WorkBuddy 分享码 split；single 保留为回退，public-split 仅保留为未来可选方案

### 审图规则 R6 材料牌号误报修复（2026-11-12 用户截图）

- 现象：`A6061-T6`（JIS 铝及铝合金牌号，A 前缀 + 6061 + T6 状态）报「未识别为已知材料牌号」
- 根因：`GRADE_RULES` 铝合金条目以 `^` 锚定纯四位数字，只认 `6061-T6`；JIS 条目只列钢种（SS/SUS/SCM 等）无铝；`normGrade` 不归一 `A`/`AA` 前缀。文字提取本身正常
- 连带缺口：`A6061P-T6`（JIS 形状后缀）、`AA6061-T6`、`A5052-H32`、`A7075-T651`、`6061-O`、`5052-H32` 均误报（状态只支持 `-T`）
- 修复：铝合金条目支持 `AA` 前缀 + JIS 形状后缀 + `T/H/O/F/W` 状态；新增「JIS 铝合金」条目支持 `A` 前缀。**不改全局 `normGrade`**，避免影响 AISI/JIS 钢等其他规则
- 元数据：R6 `standards` 由 `GB/T 714`（桥梁用结构钢，与本规则无关）改为 GB/T 700 / 699 / 3190 / JIS H 4000
- 回归：`review_e2e.cjs` 新增 JIS 铝正例与拼错牌号负例，防止修成「全放行」

### 审图规则 R33 误报修复（2026-11-12 用户截图）

- 现象：法兰图（中心大孔 Ø81 + PCD 上 Ø10 螺栓孔）报「孔间距偏小：48.00mm（≈0.59×Ø）／较小孔直径 81.00mm」
- 根因一：大圆排除用 top-15% 阈值，孔数多时退化为取第 2 大半径，全部圆都靠 `r*3` 文字豁免判定；中心大孔豁免半径 121.5mm，被任意含 Ø/M 的引线标注救回当螺栓孔
- 根因二：`minDia` 误用 `Math.max(a.r,b.r)*2`（较大孔），与文案「较小孔直径」相反
- 根因三：缺同规格约束，中心孔与分布孔被配对比较
- 修复：按孔组中位半径做离群排除（>2.5× 直接排除）并给文字豁免加 40mm 上限；配对要求 `rRatio ≥ 0.8`；`minDia` 改用较小孔
- 回归：`review_e2e.cjs` 新增 4 项（截图复现 / 多引线 / 异径不互比 / 等径正例保护），108 pass 0 fail

## 1.8.0 - 2026-11-12

### 免费 Beta 基线

- AI 数据发送确认改为默认关闭并仅会话有效
- 新增隐私说明、免费 Beta 条款和已知限制
- 新增诊断反馈入口
- PDF 本地测试纳入完整回归
- 在线应用门禁增加真实 PDF 和 pdf-runtime 校验
- 状态栏标记免费 Beta

## 1.7.2 - 2026-11-12

### 查看型 PDF 图纸支持

- 打开/拖入 `.pdf` 即进入 PDF 查看模式（纯本地解析，文件不离开浏览器）
- 分页渲染、上一页/下一页、缩放（按钮 / Ctrl+滚轮）、平移（拖拽 / 滚动）
- 一键导出当前页为 PNG，便于截图纳入审图会话
- PDF.js（legacy UMD 2.16.105）随包内置：worker 源码内联、Blob URL 注入，离线 `file://` 与在线分包版均可用
- 在线分包版把 PDF.js 抽成根级 `pdf-runtime.<hash>.js`，首次打开 PDF 时懒加载并传播 sharecode
- 打开 DXF/DWG/3D 文件时若 PDF 正显示则自动关闭

## 1.7.1 - 2026-11-12

### 平台风险接受

- WorkBuddy 不支持自定义安全响应头时，平台门禁改为非阻断诊断
- 保留 `test:online:platform:strict` 严格模式
- 发布清单记录 customHeadersSupported=false 和风险接受状态
- 新增 `SECURITY-RISK-ACCEPTANCE.md`
- 审查会话与应用发布门禁保持阻断能力

## 1.7.0 - 2026-11-12

### 审图整改闭环

- 新增 ReviewSession 审查会话与本地持久化
- 每次审图自动保存版本、问题、工艺范围、结构化字段和规则版本
- 支持新增、已修复、持续存在、重新检出和状态变化差异
- 扩展整改状态：已接受、待复核、已关闭、不处理
- 已修复或已关闭问题再次检出时自动重新打开
- 审图侧栏显示会话编号、历史次数和版本差异摘要
- 新增审查会话 JSON 导出
- 新增审查会话专项回归测试
- 平台安全头缺失登记为已知平台残余风险，默认诊断不阻断应用发布
- 新增 `test:online:platform:strict` 供未来平台能力升级后启用

## 1.6.4 - 2026-11-11

### B 方案生产收口

- 分包版正式成为默认 WorkBuddy 生产发布模式
- 3D runtime 固定为根级文件并传播 sharecode
- 单文件版保留为回退模式
- 发布脚本和暂存目录语义同步更新
- 线上检查日志对 sharecode 脱敏
- 更新平台安全响应头待办文档

## 1.6.2 - 2026-11-11

### WorkBuddy 发布模式收口

- 生产在线发布默认改为单文件版，兼容 sharecode 网关
- 单文件暂存目录调整为 `release/workbuddy-stage/single/site`
- 分包版改为 `split-preview`，明确标记不可部署
- `check_online` 自动识别单文件与分包模式
- 移除线上检查对分包懒加载的硬编码依赖
- 增加部署模式元数据和发布清单字段

## 1.6.1 - 2026-11-11

### AI 证据链

- AI 上下文升级为 evidenceSchemaVersion=2
- 每条问题提供 IssueId、RuleId、严重度、标准依据、工艺范围、置信度和整改状态
- 技术要求任务增加结构化标题栏字段和技术要求分条
- 低置信度字段标记为待人工确认
- 新增证据链和结构化上下文回归测试

## 1.6.0 - 2026-11-11

### 模块化与在线生产化

- 修复模块化重构后的语法和发布门禁
- 新增 `modules.cjs` 单一模块顺序真源
- 单文件版和在线版共用同一模块清单
- 在线版将 Three.js、OCCT、WASM 和渲染器合并为 3D 懒加载运行时
- 2D 首屏不再请求 3D 运行时
- 修复在线版缺失知识库和工艺能力模块的问题
- 新增规则注册表一致性校验
- 新增 WorkBuddy 云暂存包和平台能力审计文档
- 新增在线分包本地门禁和部署后线上门禁

## 1.5.2 - 2026-11-11

### AI 产品转向

- AI 主入口调整为“AI 工程助手”，优先解释审图问题、汇总设计/工艺风险和生成整改清单
- 新增技术要求/标题栏结构化解析，最多发送 200 条可读文字，不发送图形实体或原始文件
- 工艺相关 AI 分析严格使用用户明确选择的加工方式，不自动猜测
- 原有 2D/3D 生成降级为 Beta，并保留预览确认与受控 JSON 校验
- 审图侧栏 AI 入口统一为“AI 审图”，与工程助手共享模型配置

### 发布与安全

- 默认构建不再覆盖外部在线目录，新增显式 `publish:online` 命令
- 发布元数据增加 Git commit/tag、构建时间、SHA-256 和部署目标
- 新增线上门禁脚本，检查安全响应头、运行错误、核心模块和移动端横向溢出
- 增加安全响应头与 WorkBuddy 模型服务复核文档
- 修复移动端工具栏导致页面横向溢出
- 增加内联 favicon 和 no-referrer 策略
- WorkBuddy 通道测试纳入 `test:full`
- 隔离本地个人工具、临时诊断脚本和真实企业 DWG 派生文件

## 1.4.0 - 2026-11-10

### 审图工艺范围

- 新增钣金/冲压、激光切割、CNC 加工、3D 打印（FDM）、模具/注塑五类工艺选择
- 未选择任何工艺时只运行通用图纸规范，不自动猜测加工方式
- CNC、3D 打印、激光切割、钣金/冲压、注塑规则按所选工艺分别启用
- 支持多工艺组合并在本地持久化
- 审图报告显示本次实际工艺范围
- 增加工艺规则启停和界面回归测试
- 新增视图/图框识别 V1：几何聚类为视图、标注归属最近视图、重复标注/文本/孔间距/孔阵列按视图隔离
- 审图结果新增“设计审图 / 加工审图”分类、分类筛选和分类导出
- 剖面线、形位公差框格和基准符号默认显示，增加工具栏隐藏开关\n- 修复 HATCH 顶点之间 42 凸度组码导致 ANSI31 边界解析中断的问题\n- 区分 ANSI31 图案填充与 SOLID 填充\n- 形位公差改用 Canvas 矢量符号，避免字体缺字显示为豆腐块\n- 形位公差框格高度结合实体 40 组与 DIMTXT，并随整体视图同步缩放\n- 解析 DIMSTYLE：框线使用尺寸线颜色，形位公差文字和矢量符号使用 DIMCLRT 文字色

### 2D 与规则优化

- 图层和实体支持 DXF 真彩色
- 增加 HATCH 基础边界解析与剖面填充显示
- 增加 ANSI/ASME 默认公差表识别
- 扩充非金属、板材和复合材料名称识别
- 孔间距规则按图层区分不同视图并排除极小中心标记
- 最小边距规则暂缓执行，等待正式视图识别模型后再重写

## 1.3.3 - 2026-11-10

### 审图修复

- 修复“规范-重复文本”仅按文字内容全图归并的问题
- 重复文本现同时比较内容、位置、图层和所属块
- 豁免方括号引用标签，如 [SEE DETAIL B]、[JHY 20140509]、[(CHROME)]
- 不同视图或不同位置的相同标注不再误报
- 新增位置、图层、方括号标签和真实同位置重复文本回归测试

## 1.3.2 - 2026-11-10

### 审图修复

- 修复“重复标注”仅比较尺寸端点、不同尺寸线位置被误判为同一位置的问题
- 重复/矛盾标注判定现同时比较测量区间、尺寸线位置、文字位置和图层
- 保留同一视觉位置的真实重复标注与矛盾标注检测
- 新增水平/垂直尺寸偏移、不同图层和真实重复标注回归测试

## 1.3.1 - 2026-11-10

### 审图修复

- 修复“规范-最小边距”把中心线、标注线和隐藏线误当零件外轮廓的问题
- 排除穿过孔内部的线，避免圆心距恒为 0.00mm 的批量误报
- 边距改用“孔边到有效轮廓的净距”，不再用圆心距代替孔边距
- 补全 LWPOLYLINE 闭合边并让问题项可定位回对应圆实体
- 新增中心线、靠近孔边的中心线图层、净距过小、净距充足和定位回链回归测试

## 1.3.0 - 2026-11-10

### 发布与测试

- 增加统一版本元数据、构建时间和发布元数据
- 构建自动生成版本化归档，强制三份成品哈希一致
- 新增发布校验、语法检查和便携冒烟测试
- 测试默认使用项目内样例，移除固定 D 盘和旧成品依赖

### 稳定性

- 2D/3D 文件大小上限和超限提示
- 3D 加载支持取消
- 优化 3D 资源释放、纹理释放和 WebGL 上下文恢复
- 大型模型自适应 DPR、边线自动关闭

### AI

- API Key 默认仅会话保存，旧持久化 Key 自动迁移
- AI 接口限制为 HTTPS 或本机地址
- 增加数据发送确认
- AI 生成改为预览确认后插入

### 3D 与审图

- 主工具栏增加 2D/3D 切换
- 增加等轴测及前/后/左/右/俯标准视图
- 增加 3D PNG 截图
- 增加 3D 两点距离测量与测量标记清空
- 审图支持忽略误报、持久化忽略规则和恢复
- 2D 主逻辑拆分为 `cad2d_module.js`，发布时仍内联为单文件
