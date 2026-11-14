# 机械图纸设计及工艺审查平台

单文件离线版 + WorkBuddy 分享码在线版的 CAD 查看、编辑、审图与 AI 工程助手。

## 当前版本

V1.9.4

## 主要能力

- 2D：DXF/DWG、图层、捕捉、绘图、标注、编辑、撤销/重做、DXF 导出。
- PDF：打开即查看，分页/缩放/平移/翻页、导出当前页 PNG（查看型，纯本地解析）。
- 3D：STEP/IGES/STL/OBJ/GLB/PLY/DAE/3MF/FBX，编辑、测量、截图和多格式导出。
- 审查会话：保存审图版本、Issue 状态和整改历史，支持新增/已修复/持续存在/重新检出差异
- 审图：70 条本地硬规则，显式选择钣金、激光、CNC、3D 打印或模具工艺后执行对应规则。
- 模块：图纸规范性审查与可加工性审查独立运行、独立评分、独立出报告（共用图纸解析与审查会话）；支持报告、CSV、Markdown、标记和误报管理。
- 双入口：主页面工具栏「📐 图纸规范性审查」「⚙️ 可加工性审查」点击即直接运行对应模块并打开结果侧栏；3D 覆盖层提供同名两个入口；不再有全量审图按钮。审查中心侧栏不重复放置模块入口卡片，仅保留「⚙ 配置制造上下文」与「合并导出」。
- 可加工性审查 MVP：先在侧栏「配置制造上下文」确认加工方式 / 材料 / 批量，未确认时审查不可运行；确认后输出 D1～D5 难度等级、置信度、缺失信息、相对成本指数与成本驱动（**估算，不是报价，不输出金额**）。
- AI：解释问题、设计/工艺风险汇总、整改清单、技术要求和标题栏解析。
- 受控生成：2D 草图和 3D 基本体生成为 Beta，必须预览确认后插入。
- WorkBuddy 在线版：当前使用 split 生产，入口 sharecode 会传播到 3D/PDF runtime。
- 模型按需加载：2D 首屏不加载 Three.js、OCCT 和 WASM；可选 public-split 仅作为未来迁移公开托管时使用。

## 源码结构

- `CADViewer-3D/modules.cjs`：模块加载顺序唯一真源。
- `CADViewer-3D/core/drawing-model.js`：2D 解析、编辑、渲染和导出。
- `CADViewer-3D/core/renderer.js`：3D 场景和模型操作。
- `CADViewer-3D/ai/model-gateway.js`：AI 工程助手与模型调用。
- `CADViewer-3D/review/rule-engine.js`：70 条审图规则。
- `CADViewer-3D/review/rule-registry.js`：规则元数据唯一运行时来源。
- `CADViewer-3D/review/manufacturing-context.js`：制造上下文与工艺必选门禁。
- `CADViewer-3D/review/difficulty-model.js`：D1～D5 确定性难度模型。
- `CADViewer-3D/review/economics-model.js`：相对成本指数（估算）。
- `CADViewer-3D/ai/title-block-extractor.js`：标题栏和技术要求结构化。
- `CADViewer-3D/ai/knowledge-base.js`：本地知识库原型。
- `CADViewer-3D/ai/process-capability.js`：工艺能力配置原型。

## 构建

```powershell
npm run build
npm run build:online
```

输出：

- 离线版：`CADViewer-全能版.html`
- 离线归档：`release/CADViewer-全能版-1.9.4.html`
- 在线分包入口：`online/index.html`
- 在线 3D runtime：`online/3d-runtime.<hash>.js`
- 在线 PDF runtime：`online/pdf-runtime.<hash>.js`

## WorkBuddy 发布（当前生产）

当前继续发布到 WorkBuddy，并使用平台分享码访问。生产包采用 split：2D 首屏只加载核心模块，首次进入 3D/PDF 时再加载对应 runtime，并由加载器把入口 `sharecode` 传播到 runtime 请求。当前线上已实测 3D/PDF 请求成功。

```powershell
npm run publish:online
```

WorkBuddy 上传目录：

```text
release/workbuddy-stage/split/site/
├── index.html
├── 3d-runtime.<hash>.js
├── pdf-runtime.<hash>.js
└── release-info-online.json
```

发布约定：

- WorkBuddy 分享码只出现在访问 URL 和 runtime 请求中，不写入源码、文档、构建元数据或 Git。
- `check_online_bundle` 会模拟入口分享码，验证 3D/PDF runtime 收到同一个 `sharecode`。
- AI 默认关闭；WorkBuddy 平台模型仅用于受控测试，也可切换自定义 API 或本地 Ollama。
- 平台当前不支持自定义安全响应头、Cache-Control 和 Brotli/Gzip，残余风险继续按既有清单跟踪。

单文件版保留为兼容回退：

```powershell
npm run publish:online:single
```

### 本地生产包镜像

`npm run publish:online` / `npm run stage:workbuddy` 会把 WorkBuddy split 的 4 个根级文件同步到
`工作/CAD编辑器在线版/`，作为 `test:online:app` 的 SHA-256 比对基准。

```powershell
npm run sync:prod-mirror:check
npm run sync:prod-mirror
```

## 可选公开静态分包（暂不启用）

该模式不使用分享码，公开 AI 强制为 BYOK / 本地 Ollama。它只在未来迁移到支持公开静态访问的托管时使用，不是当前 WorkBuddy 生产方案。

```powershell
npm run publish:online:public-split
```

输出目录：

```text
release/workbuddy-stage/public-split/site/
```

可生成 Cloudflare Pages、Nginx、Caddy 专用包：

```powershell
npm run stage:public:cloudflare
npm run stage:public:nginx
npm run stage:public:caddy
```

> WorkBuddy 当前无分享码访问返回 `403 Forbidden`，因此 public-split 不能直接部署到当前 WorkBuddy 网关。详见 `deploy/public-static/README.md`。

## 测试

```powershell
npm test
npm run test:full
```

- `npm test`：规则注册表、语法、发布指纹和冒烟测试。
- `npm run test:full`：2D/3D、AI、WorkBuddy、BYOK、审图、PDF/3D 和可选公开分包门禁。
- `npm run test:online`：部署后的平台安全能力、版本、懒加载和移动端检查。

真实企业图纸、分享码和模型密钥不得进入仓库。

## 免费 Beta 文档

- `PRIVACY.md`
- `TERMS-OF-USE.md`
- `KNOWN-LIMITATIONS.md`
- `BETA-TESTING.md`
