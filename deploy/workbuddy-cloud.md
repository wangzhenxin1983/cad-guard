# WorkBuddy 云发布适配

当前生产方案为 B 方案分包模式：

- 根级 `index.html`
- 根级 `3d-runtime.<hash>.js`
- 根级 `release-info-online.json`
- 加载 3D 时从入口 URL 读取 `sharecode` 并追加到 runtime URL

## 生产发布

```powershell
npm run publish:online
```

上传目录：

```text
release/workbuddy-stage/split/site/
```

## 回退发布

```powershell
npm run publish:online:single
```

上传目录：

```text
release/workbuddy-stage/single/site/
```

## 平台侧限制

WorkBuddy 当前不支持自定义安全响应头、Cache-Control 和压缩。默认平台门禁为诊断模式，不阻断应用发布；严格门禁保留给未来网关能力。

- HSTS
- X-Content-Type-Options: nosniff
- Referrer-Policy
- Permissions-Policy
- CSP 响应头 / frame-ancestors
- Cache-Control
- Brotli/Gzip

应用层 CSP meta 已启用，但不能替代网关响应头。

## 部署后检查

```powershell
$env:CAD_ONLINE_URL='完整线上访问地址'
npm run test:online:app
npm run test:online:platform
```

检查输出会对 sharecode 做脱敏。
