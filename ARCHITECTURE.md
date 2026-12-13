# 架构说明

## 单一模块清单

`CADViewer-3D/modules.cjs` 是模块加载顺序唯一真源：

- `sync_html.cjs` 生成开发 HTML 的脚本块。
- `build_single_all.cjs` 按清单把全部模块内联为离线单文件。
- `build_online_split.cjs` 将 `lazy3D=true` 的模块打包成在线 3D 运行时。

修改模块加载顺序时只修改 `modules.cjs`，不要手工编辑开发 HTML 的 `MODULES:START/END` 区块。

## 离线版

`CADViewer-全能版.html` 内联业务模块、DWG 运行时、Three.js、OCCT 和 WASM，可在 `file://` 下运行。

## 公开静态分包在线版（当前生产）

现行生产部署于 Cloudflare Pages（`https://cad-guard.pages.dev/`），使用 `public-split`：`index.html`、`3d-runtime.<hash>.js`、`pdf-runtime.<hash>.js`、`release-info-online.json` 及合规静态页。

- 公开访问、无需分享码，入口与 runtime 均不携带查询参数。
- 2D 首屏不加载 Three.js、OCCT 和 PDF 引擎；首次进入 3D/PDF 时由 `CADLoad3D()` / `CADLoadPDF()` 按需加载。
- 公开包移除 WorkBuddy SDK 与平台模型通道，设置 `CAD_PUBLIC_AI_MODE=byok-only`，仅允许自定义 OpenAI 兼容 API 或本地 Ollama。
- 构建与暂存：`npm run publish:online:public-split`、`scripts/stage_public_host.cjs`（支持 Cloudflare Pages / Nginx / Caddy）。

> 原 WorkBuddy 分享码在线版及平台模型通道已于 2026-11-14 下线停用。

## 审图与 AI

- `review/rule-engine.js`：确定性规则判定；主页面与 3D 覆盖层均为「图纸规范性审查 / 可加工性审查」双模块入口，不再提供全量审图按钮；审查中心侧栏只保留结果列表、制造上下文向导与导出能力，不重复放置模块入口卡片。`core/renderer.js` 属 `lazy3D`，改动后必须重建 `online/3d-runtime.<hash>.js`。
- `review/rule-registry.js`：规则 ID、类别、严重度、标准依据和允许 AI 操作。
- `ai/title-block-extractor.js`：结构化字段及其原文、位置和置信度。
- `ai/model-gateway.js`：AI 上下文构建、模型调用和受控生成。
- `ai/knowledge-base.js`、`ai/process-capability.js`：当前为本地原型，企业多用户版本需要服务端持久化和权限隔离。

工艺规则必须由用户明确选择后执行，AI 不得猜测加工方式。WorkBuddy 平台模型通道已于 2026-11-14 停用，当前离线单文件版与 `public-split` 公开版均仅允许自定义 API 或本地 Ollama（`public-split` 额外通过 `CAD_PUBLIC_AI_MODE=byok-only` 强制锁定）。

## 平台占位模块

`CADViewer-3D/platform/*` 当前是本地原型，尚未进入发布包，也不构成生产后端。接入 WorkBuddy 云身份、数据库和审计前，不应在 UI 中宣称具备企业协同能力。
