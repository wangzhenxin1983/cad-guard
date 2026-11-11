// platform/audit.js — AI 建议审计（接受/拒绝留痕）
// 支撑安全原则：所有 AI 建议必须允许人工接受或拒绝，且可追溯。
(function () {
  const KEY = 'cad_audit_log_v1';
  const Audit = {
    provider() { return 'local'; },
    record(entry) {
      const all = JSON.parse(localStorage.getItem(KEY) || '[]');
      all.push(Object.assign({ ts: Date.now() }, entry));
      if (all.length > 500) all.splice(0, all.length - 500);
      localStorage.setItem(KEY, JSON.stringify(all));
      return entry;
    },
    decision(suggestionId, decision, by) {
      return this.record({ type: 'ai_decision', suggestionId, decision, by });
    },
    list() { return JSON.parse(localStorage.getItem(KEY) || '[]'); }
  };
  window.Platform = window.Platform || {};
  window.Platform.audit = Audit;
})();
