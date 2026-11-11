'use strict';
// WorkBuddy 线上门禁：支持 single-file 和 split 两种部署模式。
const { resolvePlaywright, resolveEdge } = require('../CADViewer-3D/test_helpers.cjs');
const { chromium } = resolvePlaywright();
const edge = resolveEdge();
const target = process.env.CAD_ONLINE_URL || '';
let pass = 0, fail = 0, warn = 0;
function chk(name, ok, detail){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + String(detail).slice(0, 240) : '')); ok ? pass++ : fail++; }
function wst(name, detail){ console.log('WARN | ' + name + (detail ? ' | ' + detail : '')); warn++; }
function safeTarget(raw){ const u = new URL(raw); u.search = ''; u.hash = ''; return u.toString(); }
const delay = ms => new Promise(r => setTimeout(r, ms));
async function waitApp(page, timeout){
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout){
    try{
      last = await page.evaluate(() => ({
        ready: !!window.CADAI && !!window.CADReview,
        version: document.querySelector('meta[name="cad-viewer-version"]')?.content || '',
        build: document.querySelector('meta[name="cad-viewer-build"]')?.content || '',
        mode: document.querySelector('meta[name="cad-viewer-deployment"]')?.content || '',
        has3D: !!window.CAD3D,
        lazy: typeof window.CADLoad3D === 'function',
        rules: window.CADReview ? Object.keys(window.CADReview._rules || {}).length : 0,
        hasKB: !!window.CADKB, hasPC: !!window.CADProcessCapability, hasStructured: !!window.CADStructured,
      }));
      if (last.ready) return last;
    }catch(_e){}
    await delay(500);
  }
  throw new Error('应用未在 ' + timeout + 'ms 内就绪；最后状态=' + JSON.stringify(last));
}
async function wait3D(page, timeout){
  const start = Date.now();
  while (Date.now() - start < timeout){
    const ok = await page.evaluate(() => !!window.CAD3D && !!window.CAD3D.debug && window.CAD3D.debug().glReady === true).catch(() => false);
    if (ok) return true;
    await delay(500);
  }
  return false;
}
(async () => {
  if (!target) throw new Error('请先设置 CAD_ONLINE_URL 环境变量');
  const u = new URL(target);
  if (u.protocol !== 'https:') throw new Error('线上检查仅允许 HTTPS 地址');
  console.log('TARGET | ' + safeTarget(target));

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
  if (/gzip|br/i.test(encoding)) chk('文本压缩', true, encoding); else wst('文本压缩未在响应头体现', 'WorkBuddy 云应启用 Brotli/Gzip');

  const browser = await chromium.launch({ executablePath: edge, headless: true });
  try{
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    const errors = [], runtimeRequests = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ': ' + r.url()); });
    page.on('request', r => { if (/dist\/3d-runtime\..*\.js/.test(r.url())) runtimeRequests.push(r.url()); });
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const meta = await waitApp(page, 45000);
    const mode = meta.mode || (meta.lazy ? 'split' : (meta.has3D ? 'single-file' : 'unknown'));
    console.log('MODE | ' + mode);
    chk('版本元数据', !!meta.version, meta.version);
    chk('构建时间元数据', !!meta.build, meta.build);
    chk('部署模式可识别', mode !== 'unknown', mode);
    chk('审图规则 >= 70', meta.rules >= 70, meta.rules);
    chk('AI/审图入口', !!await page.$('#btnAI') && !!await page.$('#btnReview'));
    chk('知识库/工艺能力/结构化抽取可用', meta.hasKB && meta.hasPC && meta.hasStructured, JSON.stringify(meta));

    if (mode === 'single-file'){
      chk('单文件版首屏已包含 3D', meta.has3D && !meta.lazy, JSON.stringify({ has3D:meta.has3D, lazy:meta.lazy }));
      chk('单文件版无 3D 子资源请求', runtimeRequests.length === 0, runtimeRequests.join(', '));
      chk('单文件版 3D 内核可用', await wait3D(page, 30000));
    } else if (mode === 'split'){
      chk('分包版首屏未加载 3D', meta.lazy && !meta.has3D, JSON.stringify({ has3D:meta.has3D, lazy:meta.lazy }));
      chk('分包版首屏未请求 3D 运行时', runtimeRequests.length === 0, runtimeRequests.join(', '));
      await page.click('#btn3D');
      chk('首次进入 3D 后运行时加载成功', await wait3D(page, 60000));
      chk('分包 runtime 请求成功', runtimeRequests.length >= 1, runtimeRequests.join(', '));
    }
    chk('页面无运行错误', errors.length === 0, errors.join(' || '));

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitApp(mobile, 45000);
    const mb = await mobile.evaluate(() => ({ innerWidth, scrollWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth, toolbarClient: document.getElementById('toolbar')?.clientWidth || 0, toolbarScroll: document.getElementById('toolbar')?.scrollWidth || 0 }));
    chk('移动端页面无横向溢出', mb.scrollWidth <= mb.innerWidth + 1 && mb.bodyWidth <= mb.innerWidth + 1, JSON.stringify(mb));
    chk('移动端工具栏独立横向滚动', mb.toolbarScroll >= mb.toolbarClient, JSON.stringify(mb));
  } finally { await browser.close(); }
  console.log('RESULT | pass=' + pass + ' fail=' + fail + ' warn=' + warn);
  if (fail) process.exitCode = 1;
})().catch(e => { console.error('FAIL | 线上检查异常 | ' + (e && e.message ? e.message : e)); process.exitCode = 1; });