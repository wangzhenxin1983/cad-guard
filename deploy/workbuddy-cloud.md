# WorkBuddy 云发布（历史留档 · 已停用）

> ⚠️ **已停用 / 历史留档**：本文件描述的 WorkBuddy 分享码发布（`cad-editor.app.workbuddy.host`，appId `wbapp_REMOVED`）已于 2026-11 下线（404）。当前生产已切换为 Cloudflare Pages 公开版 `https://cad-guard.pages.dev/`（public-split，无分享码，AI 仅 BYOK/Ollama）。本文档不再适用，仅作留档，请勿再按文中命令发布。

## 生产模式

当前继续使用 WorkBuddy 分享码发布。生产包采用 split：入口携带 `sharecode`，加载器把同一个分享码传播到 3D/PDF runtime。当前线上已实测 runtime 请求返回成功。

```powershell
npm run publish:online
```

上传目录：

```text
release/workbuddy-stage/split/site/
├── index.html
├── 3d-runtime.<hash>.js
├── pdf-runtime.<hash>.js
└── release-info-online.json
```

## 分享码

- 分享码只放在 WorkBuddy 生成的完整访问 URL 中。
- runtime 请求会由加载器自动追加 `sharecode`，这是当前 WorkBuddy 分包运行所必需的。
- 不把真实分享码写入源码、文档、发布元数据、日志或 Git。
- `test:online` 的日志会对 `sharecode` 脱敏。

## AI 与平台能力

- AI 默认关闭，必须主动勾选数据发送确认。
- WorkBuddy 平台模型继续用于受控测试，存在平台配额和不可用风险。
- 用户也可以切换自定义 OpenAI 兼容 API 或本地 Ollama。
- 平台当前不支持自定义安全响应头、Cache-Control 和 Brotli/Gzip，继续按风险接受清单跟踪。

## 单文件回退

```powershell
npm run publish:online:single
```

输出 `release/workbuddy-stage/single/site/`，用于 split 临时故障时回退。

## 可选公开静态分包

`public-split` 不带分享码，只能在支持公开静态访问的托管上部署；当前 WorkBuddy 无分享码访问返回 403，不适用。

## 部署后检查

```powershell
$env:CAD_ONLINE_URL='https://cad-editor.app.workbuddy.host/?sharecode=<分享码>'
npm run test:online:app
npm run test:online:platform
```

检查输出会脱敏完整 URL。
