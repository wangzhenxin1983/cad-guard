# 公开静态托管（可选，暂不启用）

> 当前生产仍使用 WorkBuddy 分享码单文件版。本目录仅在以后迁移公开静态托管时使用。

公开版使用 `public-split`：入口和 3D/PDF runtime 都不需要分享码。公开版 AI 只允许 BYOK 或本地 Ollama。

## 1. 生成通用公开包

```powershell
npm run publish:online:public-split
```

源目录：

```text
release/workbuddy-stage/public-split/site/
```

## 2. Cloudflare Pages（首选免费方案，需实测目标地区可达性）

```powershell
npm run stage:public:cloudflare
```

输出：

```text
release/public-host/cloudflare-pages/site/
```

该目录会包含根级 `_headers`。可直接在 Cloudflare Pages 控制台上传该目录，或使用：

```powershell
npx wrangler pages deploy "release/public-host/cloudflare-pages/site" --project-name <项目名>
```

之后绑定自定义域名，并用公开 URL 运行：

```powershell
$env:CAD_ONLINE_URL='https://你的域名/'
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
