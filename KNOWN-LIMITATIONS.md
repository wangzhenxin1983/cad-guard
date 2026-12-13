# 已知限制

- 现行公开生产部署于 Cloudflare Pages（`https://cad-guard.pages.dev/`，`public-split`）；无可用性 SLA，不建议用于涉密或正式审图结论。
- 原 WorkBuddy 分享码版与平台内置 AI 通道已于 2026-11-14 下线；AI 仅支持用户自备 OpenAI 兼容 API（BYOK）或本地 Ollama。
- CSP 因 WASM 几何内核胶水层限制保留 `'unsafe-eval'`（详见 `SECURITY-RISK-ACCEPTANCE.md`）。
- PDF 当前仅支持查看、翻页、缩放和当前页 PNG 导出，不进行完整规则审图。
- AI 3D 生成仍是 Beta，只支持基础几何，不支持完整布尔特征。
- 知识库和工艺能力当前主要保存在浏览器本地。
- 移动端和 Safari 仍需扩大真实设备测试覆盖。
