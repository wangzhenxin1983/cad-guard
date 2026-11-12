# 已知限制

- 当前生产发布仍使用 WorkBuddy 分享码；无分享码访问返回 403。
- WorkBuddy 当前不支持自定义安全响应头、Cache-Control 和 Brotli/Gzip。
- WorkBuddy split 依赖 runtime 请求正确传播入口分享码；`check_online_bundle` 和线上门禁必须持续覆盖。
- WorkBuddy 平台内置 AI 存在配额和可用性风险，不承诺无限免费额度。
- 可选 public-split 暂不启用；公开 AI 仅支持自定义 API 或本地 Ollama。
- PDF 当前仅支持查看、翻页、缩放和当前页 PNG 导出，不进行完整规则审图。
- AI 3D 生成仍是 Beta，只支持基础几何，不支持完整布尔特征。
- 知识库和工艺能力当前主要保存在浏览器本地。
- 移动端和 Safari 仍需扩大真实设备测试覆盖。
