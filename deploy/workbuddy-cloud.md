# WorkBuddy 云发布（当前生产）

## 生产模式

当前继续使用 WorkBuddy 分享码发布。生产包采用自包含单文件版，原因是 WorkBuddy 要求入口携带 `sharecode`，但浏览器加载 `3d-runtime` / `pdf-runtime` 子资源时不会自动继承入口查询参数。

```powershell
npm run publish:online
```

上传目录：

```text
release/workbuddy-stage/single/site/
├── index.html
└── release-info-online.json
```

## 分享码

- 分享码只放在 WorkBuddy 生成的完整访问 URL 中。
- 不把真实分享码写入源码、文档、发布元数据、日志或 Git。
- `test:online` 的日志会对 `sharecode` 脱敏。

## AI 与平台能力

- AI 默认关闭，必须主动勾选数据发送确认。
- WorkBuddy 平台模型继续用于受控测试，存在平台配额和不可用风险。
- 用户也可以切换自定义 OpenAI 兼容 API 或本地 Ollama。
- 平台当前不支持自定义安全响应头、Cache-Control 和 Brotli/Gzip，继续按风险接受清单跟踪。

## 可选公开静态分包

`public-split` 已保留，但暂不用于 WorkBuddy：

```powershell
npm run publish:online:public-split
```

该模式不带分享码且 AI 仅允许 BYOK / 本地 Ollama，只能在支持公开静态访问的托管上部署。当前 WorkBuddy 无分享码访问返回 403，不适用。

## 部署后检查

```powershell
$env:CAD_ONLINE_URL='https://cad-editor.app.workbuddy.host/?sharecode=<分享码>'
npm run test:online:app
npm run test:online:platform
```

检查输出会脱敏完整 URL。
