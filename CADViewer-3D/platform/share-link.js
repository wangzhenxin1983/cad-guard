// platform/share-link.js — 分享码创建与解析（Phase 0 占位：本地生成 + 可携带视图态）
// Phase 3 切换为服务端签发的一次性/带权限分享码，离线模式本地可用。
(function () {
  function gen() { return Math.random().toString(36).slice(2, 10).toUpperCase(); }
  const ShareLink = {
    provider() { return 'local'; },
    create(payload) {
      const code = gen();
      const store = JSON.parse(localStorage.getItem('cad_share_links_v1') || '{}');
      store[code] = { payload, createdAt: Date.now() };
      localStorage.setItem('cad_share_links_v1', JSON.stringify(store));
      return code;
    },
    resolve(code) {
      const store = JSON.parse(localStorage.getItem('cad_share_links_v1') || '{}');
      return store[code] || null;
    },
    async createCloud() { throw new Error('shareLink.createCloud 待 Phase 3 接入 WorkBuddy 云'); }
  };
  window.Platform = window.Platform || {};
  window.Platform.shareLink = ShareLink;
})();
