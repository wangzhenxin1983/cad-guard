# 公开静态托管（现行生产）

> 现行公开生产为 `https://cad-guard.pages.dev/`（Cloudflare Pages，`public-split`，公开访问、无分享码）。WorkBuddy 分享码版已下线（域名返回 404），本目录是现行发布配置的唯一来源。

公开版使用 `public-split`：入口和 3D/PDF runtime 都不需要分享码。公开版 AI 只允许 BYOK 或本地 Ollama。

## 1. 生成通用公开包

```powershell
npm run publish:online:public-split
```

源目录：

```text
release/workbuddy-stage/public-split/site/
```

## 2. Cloudflare Pages（现行生产）

```powershell
npm run stage:public:cloudflare
```

输出：

```text
release/public-host/cloudflare-pages/site/
```

该目录包含根级 `_headers`（CSP 必须同时含 `'wasm-unsafe-eval'` 与 `'unsafe-eval'`，否则 3D/STEP 不可用）。部署到固定生产地址：

```powershell
npx wrangler pages deploy "release/public-host/cloudflare-pages/site" --project-name cad-guard --branch main
```

> 注意：本机上 `stage:public:cloudflare` 的 Node 暂存脚本可能静默崩溃（子进程 `0xC0000409`）并清空输出目录；此时改用系统 `cp` 从 `online/` 逐文件重建 `site/`，并复核 SHA、公开性与内联脚本语法。

用生产地址运行门禁（`check_online` 会按 `deploymentMode` 自动选择本地基准）：

```powershell
$env:CAD_ONLINE_URL='https://cad-guard.pages.dev/'
npm run test:online:app
npm run test:online:platform
```

## 3. Nginx

```powershell
npm run stage:public:nginx
```

输出：

```text
release/public-host/nginx/site/
release/public-host/nginx/nginx.conf
```

替换 `nginx.conf` 中的：

- `__SERVER_NAME__`
- `__SITE_ROOT__`
- `__TLS_CERT__`
- `__TLS_KEY__`

## 4. Caddy

```powershell
npm run stage:public:caddy
```

输出：

```text
release/public-host/caddy/site/
release/public-host/caddy/Caddyfile
```

替换 `Caddyfile` 中的：

- `__DOMAIN__`
- `__SITE_ROOT__`

## 验收条件

- 无分享码可直接访问 `/`。
- 3D/PDF runtime 请求无查询参数。
- 页面无 `wbpk_`、`sharecode=`、WorkBuddy SDK。
- HSTS、CSP、nosniff、Referrer-Policy、Permissions-Policy 正常下发。
- 3D、PDF、移动端和 AI BYOK 面板通过线上门禁。
