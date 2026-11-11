# WorkBuddy 云发布适配

当前线上版由 WorkBuddy 云发布。HSTS、CSP、缓存、压缩和分享码鉴权不能继续按自建 Nginx 假设处理。

## 必须先确认的平台能力

| 能力 | 要求 | 当前状态 |
|---|---|---|
| 多文件部署 | 支持 `index.html + dist/` | 待确认 |
| 自定义安全头 | HSTS、CSP、nosniff、Permissions-Policy | 待确认 |
| 压缩 | HTML/JS/WASM 支持 Brotli 或 Gzip | 待确认 |
| 缓存 | 哈希资源长缓存，index 不缓存 | 待确认 |
| WASM MIME | `.wasm` 返回 `application/wasm` | 待确认 |
| 分享码鉴权 | 服务端校验，而非仅前端参数 | 待确认 |
| 模型接口 | 来源、配额、并发和审计控制 | 待确认 |
| 回滚 | 保留历史部署或版本快照 | 待确认 |

## 本地发布门禁

```powershell
npm run publish:online
```

门禁完成后生成：

```text
release/workbuddy-stage/
├── site/
│   ├── index.html
│   ├── dist/3d-runtime.<hash>.js
│   └── release-info-online.json
└── deploy-manifest.json
```

只上传 `site` 目录内容。`deploy-manifest.json` 用于本地审计和平台配置确认。

## 云部署步骤

1. 确认平台支持多文件目录和 JavaScript MIME。
2. 配置安全响应头和压缩；无法配置时记录平台接受风险。
3. 上传 `site` 目录。
4. 设置 `CAD_ONLINE_URL`。
5. 运行 `npm run test:online`。
6. 验证首屏未加载 `dist/3d-runtime.*.js`。
7. 首次进入 3D 后确认运行时成功加载。
8. 保留上一版本用于回滚。

## 验收标准

- 线上版本和构建时间与暂存清单一致。
- 分享 URL 不泄露到第三方 Referer。
- 2D 首屏不加载 3D 运行时。
- 首次进入 3D 时只加载一次运行时。
- 安全头检查全 PASS，或存在书面平台风险接受记录。
- 移动端无横向溢出。
- 发布包可以由 Git commit 完整重建。
