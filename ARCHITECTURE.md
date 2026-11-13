# 架构说明

## 单一模块清单

`CADViewer-3D/modules.cjs` 是模块加载顺序唯一真源：

- `sync_html.cjs` 生成开发 HTML 的脚本块。
- `build_single_all.cjs` 按清单把全部模块内联为离线单文件。
- `build_online_split.cjs` 将 `lazy3D=true` 的模块打包成在线 3D 运行时。

修改模块加载顺序时只修改 `modules.cjs`，不要手工编辑开发 HTML 的 `MODULES:START/END` 区块。

## 离线版

`CADViewer-全能版.html` 内联业务模块、DWG 运行时、Three.js、OCCT 和 WASM，可在 `file://` 下运行。

## WorkBuddy 在线版（当前生产）

当前 WorkBuddy 生产包使用 split：`index.html`、`3d-runtime.<hash>.js`、`pdf-runtime.<hash>.js`、`release-info-online.json`。

- 入口由 WorkBuddy 分享码鉴权。
- `CADLoad3D()` / `CADLoadPDF()` 从入口 URL 读取 `sharecode` 并追加到 runtime 请求。
- 2D 首屏不加载 Three.js、OCCT 和 PDF 引擎。
- 平台 AI 和自定义 API / Ollama 通道保留。

- 暂存：`scripts/stage_workbuddy.cjs --split`
- 上传目录：`release/workbuddy-stage/split/site/`
- 单文件回退：`npm run publish:online:single`

## 可选公开静态分包（暂不启用）

`build_online_split.cjs` 仍保留无分享码 `public-split`：根级 3D/PDF runtime，入口与 runtime 均不携带查询参数，AI 强制 BYOK / 本地 Ollama。

- 生成：`npm run publish:online:public-split`
- 暂存：`release/workbuddy-stage/public-split/site/`
- 托管适配：`scripts/stage_public_host.cjs`

该模式不能在当前 WorkBuddy 网关公开使用，因为无分享码入口返回 403。

## 审图与 AI

- `review/rule-engine.js`：确定性规则判定；主页面与 3D 覆盖层均为「图纸规范性审查 / 可加工性审查」双模块入口，不再提供全量审图按钮；审查中心侧栏只保留结果列表、制造上下文向导与导出能力，不重复放置模块入口卡片。`core/renderer.js` 属 `lazy3D`，改动后必须重建 `online/3d-runtime.<hash>.js`。
- `review/rule-registry.js`：规则 ID、类别、严重度、标准依据和允许 AI 操作。
- `ai/title-block-extractor.js`：结构化字段及其原文、位置和置信度。
- `ai/model-gateway.js`：AI 上下文构建、模型调用和受控生成。
- `ai/knowledge-base.js`、`ai/process-capability.js`：当前为本地原型，企业多用户版本需要服务端持久化和权限隔离。

工艺规则必须由用户明确选择后执行，AI 不得猜测加工方式。WorkBuddy split 可受控使用平台模型；可选 public-split 设置 `CAD_PUBLIC_AI_MODE=byok-only`，只允许自定义 API 或本地 Ollama。

## 平台占位模块

`CADViewer-3D/platform/*` 当前是本地原型，尚未进入发布包，也不构成生产后端。接入 WorkBuddy 云身份、数据库和审计前，不应在 UI 中宣称具备企业协同能力。
