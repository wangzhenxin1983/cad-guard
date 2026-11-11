'use strict';
// 线上门禁：不内嵌分享码。运行前设置 CAD_ONLINE_URL 为完整访问地址。
// PowerShell: $env:CAD_ONLINE_URL='https://.../?sharecode=...'; npm run test:online
const { resolvePlaywright, resolveEdge } = require('../CADViewer-3D/test_helpers.cjs');
const { chromium } = resolvePlaywright();
const edge = resolveEdge();
const target = process.env.CAD_ONLINE_URL || '';
let pass = 0, fail = 0, warn = 0;
function chk(name, ok, detail){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + String(detail).slice(0, 240) : '')); ok ? pass++ : fail++; }
function wst(name, detail){ console.log('WARN | ' + name + (detail ? ' | ' + detail : '')); warn++; }
function safeTarget(raw){
  const u = new URL(raw);
  u.search = '';
  u.hash = '';
  return u.toString();
}
(async () => {
  if (!target) throw new Error('请先设置 CAD_ONLINE_URL 环境变量');
  const u = new URL(target);
  if (u.protocol !== 'https:') throw new Error('线上检查仅允许 HTTPS 地址');
  const display = safeTarget(target);
  console.log('TARGET | ' + display);

  const resp = await fetch(target, { redirect: 'follow' });
  chk('HTTP 状态', resp.ok, resp.status);
  const headers = resp.headers;
  const csp = headers.get('content-security-policy') || '';
  chk('HSTS', !!headers.get('strict-transport-security'), headers.get('strict-transport-security'));
  chk('nosniff', (headers.get('x-content-type-options') || '').toLowerCase() === 'nosniff', headers.get('x-content-type-options'));
  chk('Referrer-Policy', !!headers.get('referrer-policy'), headers.get('referrer-policy'));
  chk('Permissions-Policy', !!headers.get('permissions-policy'), headers.get('permissions-policy'));
  chk('CSP frame-ancestors', /frame-ancestors\s+'none'/.test(csp), csp ? '已下发 CSP' : '未下发 CSP');
  const encoding = headers.get('content-encoding') || '';
  if (/gzip|br/i.test(encoding)) chk('文本压缩', true, encoding); else wst('文本压缩未在响应头体现', '页面约 13 MB，建议开启 Brotli/Gzip');

  const browser = await chromium.launch({ executablePath: edge, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ': ' + r.url()); });
    await page.goto(target, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.CAD3D && window.CADAI && window.CADReview, null, { timeout: 30000 });
    const meta = await page.evaluate(() => ({
      version: document.querySelector('meta[name="cad-viewer-version"]')?.content || '',
      build: document.querySelector('meta[name="cad-viewer-build"]')?.content || '',
      rules: Object.keys(window.CADReview._rules || {}).length,
      hasAI: !!document.getElementById('btnAI'),
      hasReview: !!document.getElementById('btnReview'),
      title: document.title,
    }));
    chk('版本元数据', !!meta.version, meta.version);
    chk('构建时间元数据', !!meta.build, meta.build);
    chk('审图规则 >= 70', meta.rules >= 70, meta.rules);
    chk('AI 入口', meta.hasAI, meta.hasAI);
    chk('审图入口', meta.hasReview, meta.hasReview);
    chk('页面无运行错误', errors.length === 0, errors.join(' || '));

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(target, { waitUntil: 'load', timeout: 60000 });
    await mobile.waitForFunction(() => window.CAD3D && window.CADAI && window.CADReview, null, { timeout: 30000 });
    const mb = await mobile.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      toolbarClient: document.getElementById('toolbar')?.clientWidth || 0,
      toolbarScroll: document.getElementById('toolbar')?.scrollWidth || 0,
    }));
    chk('移动端页面无横向溢出', mb.scrollWidth <= mb.innerWidth + 1 && mb.bodyWidth <= mb.innerWidth + 1, JSON.stringify(mb));
    chk('移动端工具栏独立横向滚动', mb.toolbarScroll >= mb.toolbarClient, JSON.stringify(mb));
  } finally {
    await browser.close();
  }
  console.log('RESULT | pass=' + pass + ' fail=' + fail + ' warn=' + warn);
  if (fail) process.exitCode = 1;
})().catch(e => {
  console.error('FAIL | 线上检查异常 | ' + (e && e.message ? e.message : e));
  process.exitCode = 1;
});
