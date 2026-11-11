# 架构说明

## 单一模块清单

`CADViewer-3D/modules.cjs` 是模块加载顺序唯一真源：

- `sync_html.cjs` 生成开发 HTML 的脚本块。
- `build_single_all.cjs` 按清单把全部模块内联为离线单文件。
- `build_online_split.cjs` 将 `lazy3D=true` 的模块打包成在线 3D 运行时。

修改模块加载顺序时只修改 `modules.cjs`，不要手工编辑开发 HTML 的 `MODULES:START/END` 区块。

## 离线版

`CADViewer-全能版.html` 内联业务模块、DWG 运行时、Three.js、OCCT 和 WASM，可在 `file://` 下运行。

## WorkBuddy 在线版

生产部署使用 B 方案分包版：根级 `3d-runtime.<hash>.js`，加载器从入口 URL 提取 `sharecode` 并追加到 runtime 请求。单文件版保留为回退方案。

- `online/index.html`：2D 首屏，不包含 3D 依赖。
- `online/3d-runtime.<hash>.js`：根级 3D runtime，首次进入 3D 时由 `CADLoad3D()` 加载，并传播 sharecode。
- `online/release-info-online.json`：版本、构建时间和资源哈希。

`scripts/stage_workbuddy.cjs` 将在线产物组装到 `release/workbuddy-stage/site/`，供 WorkBuddy 云上传。

## 审图与 AI

- `review/rule-engine.js`：确定性规则判定。
- `review/rule-registry.js`：规则 ID、类别、严重度、标准依据和允许 AI 操作。
- `ai/title-block-extractor.js`：结构化字段及其原文、位置和置信度。
- `ai/model-gateway.js`：AI 上下文构建、模型调用和受控生成。
- `ai/knowledge-base.js`、`ai/process-capability.js`：当前为本地原型，企业多用户版本需要服务端持久化和权限隔离。

工艺规则必须由用户明确选择后执行，AI 不得猜测加工方式。

## 平台占位模块

`CADViewer-3D/platform/*` 当前是本地原型，尚未进入发布包，也不构成生产后端。接入 WorkBuddy 云身份、数据库和审计前，不应在 UI 中宣称具备企业协同能力。
