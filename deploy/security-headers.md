# 在线部署安全头与压缩配置

> 当前公开生产（`https://cad-guard.pages.dev/`，`public-split`，Cloudflare Pages）通过根目录 `_headers` 下发自定义安全响应头与 Brotli 压缩；下方三套配置与线上 `_headers` 保持口径一致，可直接用于自托管。

在线公开版采用 `public-split` 多文件结构。安全边界必须由静态托管或反向代理负责，前端 meta 标签不能替代响应头。

可直接使用：

- `deploy/public-static/cloudflare-pages/_headers`
- `deploy/public-static/nginx/nginx.conf`
- `deploy/public-static/caddy/Caddyfile`

## 目标响应头

```http
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
X-Frame-Options: DENY
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
```

> 关于 `script-src` 的决策：保留 `'unsafe-inline'`（当前 HTML 含内联脚本），新增 `blob:`（Worker 脚本加载）和 `'wasm-unsafe-eval'`（WebAssembly 编译所需）。**`'unsafe-eval'` 为 WASM 几何内核胶水层所必需**——仅加 `'wasm-unsafe-eval'` 会触发 `EvalError` 导致 3D/STEP 不可用（已实测）。该指令已随 `SECURITY-RISK-ACCEPTANCE.md` 接受，限定 `script-src` 仅含 `'self' 'unsafe-inline' blob:`，不引入任何第三方脚本源；前后端均无可执行用户输入通道。HTML meta CSP 与三套托管配置现均已统一为含 `'unsafe-eval'`。

`index.html` 与 `release-info-online.json` 应使用 `no-cache` / `no-store`；hash runtime 使用长缓存和 immutable。

当前页面含内联脚本，因此 CSP 仍需 `unsafe-inline`。这只能限制外部脚本、对象、框架嵌套和越权连接，不能宣称已消除内联脚本风险。

## 验收

```powershell
$env:CAD_ONLINE_URL='https://你的公开域名/'
npm run test:online:app
npm run test:online:platform
```

检查会验证 HSTS、nosniff、Referrer-Policy、Permissions-Policy、CSP `frame-ancestors`、runtime 请求无查询参数以及页面运行错误。
