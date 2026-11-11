# 在线部署安全头与压缩配置

在线版是单文件应用，但安全边界仍必须由网关负责。前端不能替代以下响应头。

## 目标响应头

```http
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
X-Frame-Options: DENY
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
```

当前单文件内联脚本依赖 `'unsafe-inline'`，因此 CSP 只能先做到“禁止外部脚本、对象、框架嵌套和越权连接”，不能声称已消除内联脚本风险。后续应将 `innerHTML` 渲染改为 `textContent`/DOM 节点构造，再收紧脚本策略。

## Nginx 示例

```nginx
location = / {
  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
  add_header X-Content-Type-Options "nosniff" always;
  add_header Referrer-Policy "no-referrer" always;
  add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
  add_header X-Frame-Options "DENY" always;
  add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; worker-src 'self' blob:; child-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" always;
  add_header Cache-Control "no-cache" always;
  gzip on;
  gzip_vary on;
  gzip_types text/html text/css application/javascript application/json image/svg+xml;
  brotli on;
  brotli_types text/html text/css application/javascript application/json image/svg+xml;
  try_files $uri /index.html;
}
```

若平台自动设置 `X-Frame-Options`，以平台配置为准；不要配置互相冲突的两个值。

验收：`npm run test:online` 会检查 HSTS、nosniff、Referrer-Policy、Permissions-Policy 和 CSP `frame-ancestors`。
