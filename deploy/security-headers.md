# 在线部署安全头与压缩配置

> 当前 WorkBuddy 生产不支持自定义响应头；本文件中的配置用于未来可选 public-split 公开托管。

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
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
```

> 关于 `script-src` 的决策：保留 `'unsafe-inline'`（当前 HTML 含内联脚本），新增 `blob:`（Worker 脚本加载）和 `'wasm-unsafe-eval'`（WebAssembly 编译所需）。**故意不加 `'unsafe-eval'`** — 它能绕开所有脚本约束，风险过大。当前 HTML meta CSP 含 `'unsafe-eval'` 是历史遗留，网关层不跟随。

`index.html` 与 `release-info-online.json` 应使用 `no-cache` / `no-store`；hash runtime 使用长缓存和 immutable。

当前页面含内联脚本，因此 CSP 仍需 `unsafe-inline`。这只能限制外部脚本、对象、框架嵌套和越权连接，不能宣称已消除内联脚本风险。

## 验收

```powershell
$env:CAD_ONLINE_URL='https://你的公开域名/'
npm run test:online:app
npm run test:online:platform
```

检查会验证 HSTS、nosniff、Referrer-Policy、Permissions-Policy、CSP `frame-ancestors`、runtime 请求无查询参数以及页面运行错误。
