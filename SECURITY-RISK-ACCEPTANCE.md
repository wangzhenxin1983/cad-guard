# 安全风险接受记录

日期：2026-11-14（V1.9.4 公开发布复核）

适用范围：`https://cad-guard.pages.dev/`（Cloudflare Pages，`public-split`，公开访问、无分享码）

> 本记录取代 2026-11-12 版。旧版按「WorkBuddy 托管不支持自定义安全响应头 / 压缩 / 邀请制 Beta 5～20 人」撰写，与现行公开部署形态不符，不得再作为审计依据。

## 1. 平台能力复核（已实测，非假设）

线上平台门禁 `npm run test:online:platform` **7/7 全通过**：

| 能力 | 实现方式 | 实测 |
|---|---|---|
| HTTPS / HSTS | Cloudflare Pages 强制 HTTPS + `Strict-Transport-Security` | 已下发 |
| 自定义安全响应头 | 根目录 `_headers`（nosniff / Referrer-Policy / Permissions-Policy / X-Frame-Options / CSP） | 已下发 |
| CSP frame-ancestors | `frame-ancestors 'none'` | 已下发 |
| 缓存策略 | `_headers` 对入口 no-cache、内容哈希 runtime immutable | 已下发 |
| 文本压缩 | 平台管理 Brotli（`content-encoding: br`） | 已启用 |
| 版本化回滚 | Cloudflare Pages 每次部署保留不可变版本 URL | 可回滚 |

发布元数据 `release-info-online.json` 的 `platformSecurity.customHeadersSupported` / `compressionManagedByPlatform` 对 `public-split` 记为 `true`，与上述实测一致；WorkBuddy `split` 产物仍记为 `false`。

## 2. 已实施控制

- 应用门禁 `npm run test:online:app`：规则 70 条、双审查入口、3D/STEP、PDF、移动端、页面零运行错误全通过。
- 入口 SHA-256 双重校验：线上 `index.html` 既与本地部署包比对，也与线上 `release-info-online.json` 自声明比对；基准按 `deploymentMode` 自动选择。
- 3D/PDF runtime 为根级内容哈希文件，公开包不含 `wbpk_` / `sharecode=` / `wbc_sdk.global.js`。
- AI 仅 BYOK：用户自填 OpenAI 兼容 API 或本地 Ollama，密钥只存本机浏览器会话，不上传服务端。
- 图纸在浏览器本地解析，不上传服务器；发布包为纯静态文件，无后端接口。
- 合规页面（隐私说明 / 使用条款 / 已知限制 / Beta 测试说明 / 第三方许可）随包发布。

## 3. 残余风险与接受结论

| 风险 | 说明 | 接受措施 |
|---|---|---|
| CSP 含 `'unsafe-eval'` | WASM 几何内核胶水层使用 `eval()`；只加 `'wasm-unsafe-eval'` 会报 `EvalError` 导致 3D/STEP 不可用 | 接受，但限定 `script-src 'self' 'unsafe-inline' blob:`，不引入任何第三方脚本源；前后端均无可执行用户输入通道 |
| 公开可访问 | 无分享码、无邀请制，任何人可打开页面 | 接受；页面不含企业数据，图纸仅在访问者本机内存处理 |
| BYOK 密钥自管 | 密钥存于访问者浏览器，若本机被入侵可能泄露 | 在使用说明中提示使用专用/限额密钥，不提供平台代管 |
| AI 输出非审图结论 | 模型可能给出错误工艺/成本判断 | 产品边界写明「不评价设计意图 / 不猜测工艺 / 估算≠报价」，AI 默认关闭且仅 sessionStorage |
| 公开 Beta 无 SLA | 无可用性承诺、无专人值守 | 明确为免费公开 Beta，禁止用于涉密或正式审图结论 |

**禁止上传**：涉密图纸、客户未授权图纸、含第三方知识产权且未脱敏的图纸、可作为正式审图结论依据的核心图纸。

## 4. 责任（已落实）

四个角色均由 **史塔克（Stark）** 兼任；统一对外联络邮箱 **53667636@qq.com**。

- 安全事件请邮件主题标注 **「[安全]」** 以便优先分诊；反馈 / Beta 风险 / 下线回滚亦可使用该邮箱。
- 项目仓库 Issue 仍作为公开反馈的辅助通道（安全事件勿在公开 Issue 披露细节，请走邮箱）。

| 角色 | 责任人 | 职责 |
|---|---|---|
| Beta 风险负责人 | 史塔克（Stark） | 审批本记录、判定残余风险是否可接受、每次发布前复核平台门禁 |
| 反馈处理负责人 | 史塔克（Stark） | 收集并分诊公开反馈，区分产品缺陷 / 安全报告 / 使用咨询，跟踪至关闭 |
| 安全事件联系人 | 史塔克（Stark） | 接收安全报告，判定影响面，协调 CSP / 依赖 / 部署配置修复 |
| 下线与回滚负责人 | 史塔克（Stark） | 决定暂停公开访问，用 Cloudflare Pages 历史版本回滚，并发布下线说明 |

- 复核日期：2026-11-14（V1.9.4 发布复核）；下次复核不晚于公开 Beta 首批反馈处理完成后一周，或任何 CSP / 托管平台变更后。
- 复核触发条件：平台门禁不再 7/7、`_headers` 变更、部署地址或项目名变更、第三方依赖（含 WASM 内核）升级。
- 严格门禁：`npm run test:online:platform:strict`（平台安全头缺失时阻断，不绕过）。

## 5. 发布与回滚

- 生产地址固定为 `https://cad-guard.pages.dev/`，项目 `cad-guard`、分支 `main`，**不得更改目录名、入口名或域名**。
- 发布前必须：工作区干净 → 干净 Tag → 从干净工作区重建 → `release-info-online.json` 的 `gitDirty=false` → 线上门禁全绿。
- 回滚：在 Cloudflare Pages 部署历史中选择上一个可用版本重新提升为生产，并将 `gitTag` / `gitCommit` 与回滚版本一并记录在 CHANGELOG。
