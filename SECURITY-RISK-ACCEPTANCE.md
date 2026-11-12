# 安全风险接受记录

日期：2026-11-12

## 已知限制

WorkBuddy 当前托管环境不支持自定义 HTTP 安全响应头、Cache-Control 和 Brotli/Gzip 压缩。以下项目无法由前端代码关闭：

- Strict-Transport-Security
- X-Content-Type-Options: nosniff
- Permissions-Policy
- X-Frame-Options / CSP frame-ancestors
- Cache-Control
- Content-Encoding

## 已实施补偿

- HTML 设置 no-referrer 和 CSP meta，限制脚本、对象、连接和 Worker 范围。
- 发布文件使用内容哈希，JS runtime 为根级固定路径并带 SHA-256。
- 分享码从源码、文档和检查日志中脱敏。
- 在线检查拆分应用门禁与平台诊断，应用功能必须全部通过。
- 平台能力写入 WorkBuddy 发布 manifest。

## 残余风险

- 缺少 HSTS，首次 HTTP 请求存在降级风险。
- 缺少 nosniff，MIME 嗅探风险无法由前端消除。
- 缺少 frame-ancestors/X-Frame-Options，点击劫持风险无法完全消除。
- 缺少 Permissions-Policy，浏览器权限边界依赖应用不调用相关 API。
- 缺少 Cache-Control 和压缩，缓存及首屏性能由平台默认策略决定。

## 接受范围

仅适用于企业内部可信网络和受控分享场景。对外公开、第三方大规模访问、强合规或核心知识产权图纸场景，应迁移到支持安全响应头的自建网关、可控 CDN 或其他托管平台。

## 责任

- 风险负责人：待指定
- 复核日期：待定
- 严格门禁：`npm run test:online:platform:strict`
