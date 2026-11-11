// platform/observability.js — 运行指标与健康上报（Phase 0 占位：console + 本地环形缓冲）
// Phase 3 切换为服务端埋点与 SLA 监控；离线模式仅本地缓冲。
(function () {
  const KEY = 'cad_observability_v1';
  const ring = [];
  const Obs = {
    provider() { return 'local'; },
    event(name, data) {
      ring.push({ name, data, ts: Date.now() });
      if (ring.length > 200) ring.splice(0, ring.length - 200);
      if (typeof console !== 'undefined') console.debug('[obs]', name, data || '');
    },
    health() { return { ok: true, provider: 'local', buffered: ring.length }; },
    flush() { localStorage.setItem(KEY, JSON.stringify(ring)); return ring.length; }
  };
  window.Platform = window.Platform || {};
  window.Platform.observability = Obs;
})();
