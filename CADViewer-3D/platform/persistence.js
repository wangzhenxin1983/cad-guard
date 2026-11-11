// platform/persistence.js — 审查会话与整改状态持久化（Phase 0 占位：localStorage）
// Phase 3 切换到 WorkBuddy 云数据库；离线模式始终本地、不上传图纸。
(function () {
  const KEY = 'cad_review_sessions_v1';
  const Persistence = {
    provider() { return 'local'; },
    list() { return JSON.parse(localStorage.getItem(KEY) || '{}'); },
    save(session) {
      const all = this.list();
      all[session.id] = session;
      localStorage.setItem(KEY, JSON.stringify(all));
      return session;
    },
    get(id) { return this.list()[id] || null; },
    remove(id) { const all = this.list(); delete all[id]; localStorage.setItem(KEY, JSON.stringify(all)); },
    async syncCloud() { throw new Error('persistence.syncCloud 待 Phase 3 接入 WorkBuddy 云'); }
  };
  window.Platform = window.Platform || {};
  window.Platform.persistence = Persistence;
})();
