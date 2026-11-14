'use strict';
// V1.9.1 建立 / V1.9.2 更新：主页面 / 3D 覆盖层双审查入口、原全量审图按钮下线、可加工性门禁可见性、侧栏卡片下线
// 运行：node CADViewer-3D/test_review_entries.cjs（需先 npm run build）
const { resolvePlaywright, resolveEdge, pageUrl, fixture } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
let pass = 0, fail = 0;
const chk = (n, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (extra != null && extra !== '' ? ' | ' + String(extra).slice(0, 260) : ''));
  ok ? pass++ : fail++;
};

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1360, height: 900 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('dialog', d => d.dismiss());
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForFunction(() => window.CADReview && window.CADReviewSession && window.CADManufacturingContext,
    null, { timeout: 30000 });

  // ---------- A. 主页面静态入口 ----------
  const dom = await p.evaluate(() => ({
    std: (document.getElementById('btnReviewStandard') || {}).textContent || '',
    mfg: (document.getElementById('btnReviewMfg') || {}).textContent || '',
    old: !!document.getElementById('btnReview'),
    coldSidebar: !!document.getElementById('rvSidebar'),
  }));
  chk('主页提供规范性与可加工性双入口',
    /图纸规范性审查/.test(dom.std) && /可加工性审查/.test(dom.mfg),
    JSON.stringify({ std: dom.std, mfg: dom.mfg }));
  chk('原全量审图按钮已移除', !dom.old);

  // ---------- B. 加载图纸 ----------
  await p.evaluate(() => {
    window.CADManufacturingContext.reset();
    window.CADReviewSession.clearAll();
  });
  await p.setInputFiles('#fileInput', fixture('minimal.dxf'));
  await p.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0,
    null, { timeout: 30000 });

  // ---------- C. 冷启动点击可加工性入口（门禁 + 侧栏可见性 + 卡片保留） ----------
  const before = await p.evaluate(() => window.CADReviewSession.list().length);
  await p.click('#btnReviewMfg');
  const mfg = await p.evaluate(() => {
    const g = document.getElementById('rvMfgGate');
    const f = document.getElementById('rvMfgForm');
    const sb = document.getElementById('rvSidebar');
    return {
      gate: g ? g.style.display : '', gateText: g ? g.textContent : '',
      form: f ? f.style.display : '',
      visible: !!sb && !sb.classList.contains('hidden'),
      hasStyle: !!document.getElementById('rvStyle'),
      assessment: window.CADReview.getAssessment(),
      module: window.CADReview.getCurrentModule(),
      sessions: window.CADReviewSession.list().length,
      cards: document.querySelectorAll('.rvModuleCard').length,
      cardsHost: !!document.getElementById('rvModuleCards'),
      mfgCfg: !!document.getElementById('rvMfgCfg'),
      merged: !!document.getElementById('rvExpMerged'),
    };
  });
  chk('未确认工艺时提示并展开向导，且侧栏可见（三件套生效）',
    mfg.gate === 'block' && /请先确认加工方式/.test(mfg.gateText) && mfg.form === 'block' &&
    mfg.visible && mfg.hasStyle && mfg.assessment === null && mfg.sessions === before,
    JSON.stringify({ gate: mfg.gate, visible: mfg.visible, hasStyle: mfg.hasStyle, sessions: mfg.sessions }));
  chk('侧栏模块卡片已移除，配置向导与合并导出保留',
    mfg.cards === 0 && !mfg.cardsHost && mfg.mfgCfg && mfg.merged,
    JSON.stringify({ cards: mfg.cards, cardsHost: mfg.cardsHost, mfgCfg: mfg.mfgCfg, merged: mfg.merged }));

  // ---------- D. 点击规范性入口直接出结果 ----------
  await p.click('#btnReviewStandard');
  const std = await p.evaluate(() => {
    const s = window.CADReviewSession.getCurrent();
    const sb = document.getElementById('rvSidebar');
    return {
      module: window.CADReview.getCurrentModule(),
      sessionModule: s && s.reviewModule,
      issues: window.CADReview.getIssues().length,
      sidebar: !!sb && !sb.classList.contains('hidden'),
      assessment: window.CADReview.getAssessment(),
    };
  });
  chk('点击规范性入口直接出结果且会话模块正确',
    std.module === 'drawing-standard' && std.sessionModule === 'drawing-standard' &&
    std.issues >= 0 && std.sidebar && std.assessment === null,
    JSON.stringify(std));

  // ---------- E. 移动端无横向溢出 ----------
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(200);
  const mobile = await p.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    win: window.innerWidth,
    barScroll: (document.getElementById('toolbar') || {}).scrollWidth || 0,
    barClient: (document.getElementById('toolbar') || {}).clientWidth || 0,
  }));
  chk('390px 视口下页面无横向溢出（工具栏自身可横向滚动）',
    mobile.doc <= mobile.win + 1 && mobile.body <= mobile.win + 1 && mobile.barScroll >= mobile.barClient,
    JSON.stringify(mobile));

  // ---------- F. 3D 覆盖层双入口 ----------
  await p.setViewportSize({ width: 1360, height: 900 });
  await p.waitForTimeout(150);
  await p.click('#btn3D');
  await p.waitForFunction(() => {
    const ov = document.getElementById('c3dOverlay');
    return ov && getComputedStyle(ov).display !== 'none';
  }, null, { timeout: 30000 });
  const c3d = await p.evaluate(() => ({
    std: !!document.querySelector('.c3d-btn[data-act="review-standard"]'),
    mfg: !!document.querySelector('.c3d-btn[data-act="review-mfg"]'),
    old: !!document.querySelector('.c3d-btn[data-act="review"]'),
  }));
  await p.click('.c3d-btn[data-act="review-standard"]');
  const after3D = await p.evaluate(() => {
    const sb = document.getElementById('rvSidebar');
    return { z: sb ? sb.style.zIndex : '', visible: !!sb && !sb.classList.contains('hidden'),
      module: window.CADReview.getCurrentModule() };
  });
  chk('3D 覆盖层双入口存在、旧审图入口下线且点击后侧栏可见',
    c3d.std && c3d.mfg && !c3d.old && after3D.z === '10001' && after3D.visible &&
    after3D.module === 'drawing-standard',
    JSON.stringify({ c3d, after3D }));

  // ---------- G. 移动端审查入口可发现性（≤720px：.rvGrp 用 CSS order 前移，无需滚动即可见） ----------
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(250);
  const mob = await p.evaluate(() => {
    const aiBtn = document.getElementById('btnAI');
    const aiRect = aiBtn ? aiBtn.getBoundingClientRect() : null;
    return ['btnReviewStandard','btnReviewMfg'].map(id => {
      const el = document.getElementById(id);
      if (!el) return { id, missing: true };
      const r = el.getBoundingClientRect();
      return { id, x: Math.round(r.x), right: Math.round(r.right),
        visible: r.width > 0 && r.x >= 0 && r.right <= window.innerWidth + 1,
        beforeAI: aiRect ? r.x < aiRect.x : null };
    });
  });
  chk('移动端审查入口无需滚动即可见且位于 AI 入口之前',
    mob.length === 2 && mob.every(m => !m.missing && m.visible && m.beforeAI === true), JSON.stringify(mob));
  await p.setViewportSize({ width: 1360, height: 900 });
  await p.waitForTimeout(150);

  chk('全程无 JS 错误', errs.length === 0, errs.join('; ').slice(0, 200));
  await b.close();
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(2); });
