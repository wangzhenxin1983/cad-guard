# 安全说明

## AI 配置

- API Key 默认只存储在 `sessionStorage`，关闭页面即清除。
- 仅当用户取消勾选“仅本次会话保存”时才明文写入 `localStorage`。
- 旧版本持久化的 API Key 会在首次启动时自动迁移到会话存储并删除持久化副本。
- 接口仅允许 HTTPS；本地 Ollama 可使用 `http://localhost` 或 `http://127.0.0.1`。
- Base URL 不允许内嵌用户名或密码。
- 发送提示词或审图摘要前必须勾选数据发送确认。

企业环境建议使用本地安全代理，浏览器不直接保存供应商密钥。

## AI 数据范围

- 工程助手默认只发送审图命中摘要、所选工艺和文件名称，不发送图形实体或原始文件。
- “解析技术要求和标题栏”会额外发送最多 200 条可读文字，界面会明确提示该范围。
- 工艺相关 AI 分析只使用用户明确选择的加工方式，不根据图纸内容自动猜测。
- AI 输出仅用于辅助审查，不能替代设计、工艺和授权人员的最终确认。

## 文件处理

- 文件默认在浏览器本地解析，不上传服务器。
- 2D 和 3D 均有文件大小上限与超限提示。
- 3D 加载支持取消，并释放 geometry、material、texture。
- 大型模型自动降低边线和渲染质量。

## 报告问题

如发现安全问题，请记录：

- 应用版本和发布 SHA-256
- 浏览器版本
- 复现步骤
- 是否包含真实图纸或密钥

不要在报告中粘贴完整 API Key 或企业敏感图纸。

## 在线版本

当前线上版由 WorkBuddy 云托管。平台侧能力、响应头、压缩、分享码鉴权和回滚要求见 `deploy/workbuddy-cloud.md`。前端 meta 标签不能替代 HSTS、nosniff、Permissions-Policy 或 frame-ancestors。

- 在线网关必须配置 HSTS、CSP、nosniff、Referrer-Policy、Permissions-Policy 和防嵌入策略，详见 `deploy/security-headers.md`。
- 分享码通过环境变量传给线上检查脚本，不写入源码、文档、日志或发布元数据。
- WorkBuddy 模型接口的服务端权限、配额、审计和 key 轮换要求见 `docs/workbuddy-llm-security-checklist.md`。
- 单文件当前仍需内联脚本；在完成 DOM 安全渲染改造前，不应把 CSP 中的 `unsafe-inline` 当作已解决风险。

## 平台风险接受

WorkBuddy 当前不支持自定义安全响应头。平台残余风险和补偿措施记录于 `SECURITY-RISK-ACCEPTANCE.md`。
