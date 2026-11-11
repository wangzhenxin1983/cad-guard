// platform/auth.js — 用户与鉴权接口（Phase 0 占位：localStorage 实现）
// Phase 3 将切换为 WorkBuddy 云服务鉴权（__WB_AUTH__ 注入），接口签名保持不变，调用方无感。
(function () {
  const KEY = 'cad_platform_auth_v1';
  const Auth = {
    provider() { return 'local'; },
    getCurrentUser() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } },
    isAuthenticated() { return !!this.getCurrentUser(); },
    setLocalUser(u) { localStorage.setItem(KEY, JSON.stringify(u || { id: 'local', name: '本地用户' })); },
    signOut() { localStorage.removeItem(KEY); },
    // 占位：Phase 3 接入 WorkBuddy 云身份
    async signInWithCloud() { throw new Error('auth.signInWithCloud 待 Phase 3 接入 WorkBuddy 云'); }
  };
  window.Platform = window.Platform || {};
  window.Platform.auth = Auth;
})();
