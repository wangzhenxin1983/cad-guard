'use strict';
// 在线分包本地门禁：验证 2D 首屏不加载 3D 运行时，首次进入 3D 后才请求运行时。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { writeTempPDF } = require('./pdf_fixture.cjs');
const { projectRoot, resolvePlaywright, resolveEdge, fixture } = require('../CADViewer-3D/test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const ONLINE = path.join(projectRoot, 'online');
const INFO = JSON.parse(fs.readFileSync(path.join(ONLINE, 'release-info-online.json'), 'utf8'));
const HTML_SRC = fs.readFileSync(path.join(ONLINE, 'index.html'), 'utf8');
const PUBLIC_SPLIT = INFO.deploymentMode === 'public-split';
let pass = 0, fail = 0;
function chk(name, ok, detail){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + String(detail).slice(0, 260) : '')); ok ? pass++ : fail++; }
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.wasm':'application/wasm', '.png':'image/png' };
function serve(){
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.resolve(ONLINE, '.' + rel);
    if (!file.startsWith(ONLINE + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}
(async () => {
  if (!INFO.lazy3D) throw new Error('在线发布信息未声明 lazy3D=true');
  if (PUBLIC_SPLIT){
    chk('发布模式为 public-split', INFO.publicAccess === true && INFO.shareCodeAssetSupport === false, JSON.stringify({mode:INFO.deploymentMode,publicAccess:INFO.publicAccess,shareCodeAssetSupport:INFO.shareCodeAssetSupport}));
    chk('公开版 AI 为 BYOK-only', INFO.aiMode === 'byok-only', INFO.aiMode);
    chk('公开入口不含 WorkBuddy key', !HTML_SRC.includes('wbpk_'), 'wbpk_');
    chk('公开入口不含分享码注入', !HTML_SRC.includes('sharecode'), 'sharecode');
    chk('公开入口未引用 WorkBuddy SDK', !HTML_SRC.includes('wbc_sdk.global.js'), 'wbc_sdk.global.js');
  } else {
    chk('发布模式为 WorkBuddy split', INFO.deploymentMode === 'split' && INFO.shareCodeAssetSupport === true && INFO.publicAccess !== true, JSON.stringify({mode:INFO.deploymentMode,publicAccess:INFO.publicAccess,shareCodeAssetSupport:INFO.shareCodeAssetSupport}));
    chk('WorkBuddy split 保留平台 AI', INFO.aiMode === 'platform-and-byok' && INFO.workBuddySdkIncluded === true, INFO.aiMode);
    chk('WorkBuddy split 含分享码传播代码', /sharecode/.test(HTML_SRC), 'sharecode');
  }
  const server = serve();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = 'http://127.0.0.1:' + port + '/' + (PUBLIC_SPLIT ? '' : '?sharecode=local-test');
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  let pdfFixture = null;
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    const errors = [], runtimeRequests = [], pdfRequests = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ': ' + r.url()); });
    page.on('request', r => { if (/3d-runtime\.[0-9a-f]+\.js/.test(r.url())) runtimeRequests.push(r.url()); if (/pdf-runtime\.[0-9a-f]+\.js/.test(r.url())) pdfRequests.push(r.url()); });
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.CADAI && window.CADReview && typeof window.CADLoad3D === 'function', null, { timeout: 30000 });
    const initial = await page.evaluate(() => ({
      has3D: !!window.CAD3D,
      hasKB: !!window.CADKB,
      hasPC: !!window.CADProcessCapability,
      hasStructured: !!window.CADStructured,
      rules: Object.keys(window.CADReview._rules || {}).length,
      version: document.querySelector('meta[name="cad-viewer-version"]')?.content || '',
      byokOnly: window.CADAI._test.BYOK_ONLY === true,
      provider: window.CADAI._test.provider,
      effectiveProvider: window.CADAI._test.effectiveProvider(),
      hasWorkBuddyCloud: !!window.WorkBuddyCloud,
      wbHidden: getComputedStyle(document.getElementById('aiSrcWb')).display === 'none',
      publicAiNotice: document.getElementById('aiPublicAiState')?.textContent || '',
    }));
    chk('在线首屏不加载 CAD3D', !initial.has3D);
    chk('首屏未请求 3D 运行时', runtimeRequests.length === 0, runtimeRequests.join(', '));
    chk('首屏未请求 PDF 运行时', pdfRequests.length === 0, pdfRequests.join(', '));
    chk('在线版包含知识库、工艺能力和结构化抽取', initial.hasKB && initial.hasPC && initial.hasStructured, JSON.stringify(initial));
    chk('在线版规则 >= 70', initial.rules >= 70, initial.rules);
    chk('在线版本元数据', initial.version === INFO.version, initial.version + ' / ' + INFO.version);
    const footerBox = await page.evaluate(() => {
      const f = document.getElementById('cadguard-legal-footer');
      if (!f) return { exists: false };
      const r = f.getBoundingClientRect();
      return { exists: true, h: Math.round(r.height), bottom: Math.round(r.bottom), vh: window.innerHeight };
    });
    chk('在线合规页脚在视口内可见', footerBox.exists && footerBox.h > 0 && footerBox.bottom <= footerBox.vh + 1, JSON.stringify(footerBox));
    if (PUBLIC_SPLIT){
      chk('公开版无 WorkBuddy SDK 运行时', !initial.hasWorkBuddyCloud);
      chk('公开版 AI 默认且仅允许自定义 API/Ollama', initial.byokOnly && initial.provider === 'custom' && initial.effectiveProvider === 'custom', JSON.stringify(initial));
      chk('公开版隐藏平台模型入口并显示 BYOK 提示', initial.wbHidden && /平台 AI 未公开提供/.test(initial.publicAiNotice), JSON.stringify({wbHidden:initial.wbHidden,notice:initial.publicAiNotice}));
    } else {
      chk('WorkBuddy SDK 已加载', initial.hasWorkBuddyCloud);
      chk('WorkBuddy AI 默认来源=平台模型', !initial.byokOnly && initial.provider === 'wb' && initial.effectiveProvider === 'wb', JSON.stringify(initial));
      chk('WorkBuddy 模型入口可见且无公开提示', !initial.wbHidden && !initial.publicAiNotice, JSON.stringify({wbHidden:initial.wbHidden,notice:initial.publicAiNotice}));
    }

    await page.setInputFiles('#fileInput', fixture('minimal.dxf'));
    await page.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, null, { timeout: 30000 });
    chk('2D 图纸可在未加载 3D 时打开', runtimeRequests.length === 0, 'runtime=' + runtimeRequests.length);

    await page.click('#btn3D');
    await page.waitForFunction(() => window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().glReady === true, null, { timeout: 60000 });
    chk('首次进入 3D 后动态加载运行时', runtimeRequests.length >= 1, runtimeRequests.length);
    const threeQueryOk = PUBLIC_SPLIT ? runtimeRequests.every(u => !new URL(u).search) : runtimeRequests.every(u => new URL(u).searchParams.get('sharecode') === 'local-test');
    chk(PUBLIC_SPLIT ? '3D runtime 请求不带查询参数' : '3D runtime 传播 sharecode', runtimeRequests.length > 0 && threeQueryOk, runtimeRequests.join(', '));
    chk('动态加载后 CAD3D 初始化', await page.evaluate(() => !!window.CAD3D && window.CAD3D.debug().glReady === true));
    pdfFixture = writeTempPDF();
    await page.setInputFiles('#fileInput', pdfFixture.file);
    const pdfOk = await page.waitForFunction(() => {
      const ov = document.getElementById('pdfOverlay');
      return !!ov && ov.style.display !== 'none' && /第\s*1\s*\/\s*3\s*页/.test(document.querySelector('#pdfOverlay > div')?.textContent || '');
    }, null, { timeout: 60000 }).then(() => true).catch(() => false);
    chk('真实 PDF 在线加载', pdfOk);
    chk('PDF runtime 懒加载请求成功', pdfRequests.length >= 1, pdfRequests.join(', '));
    const pdfQueryOk = PUBLIC_SPLIT ? pdfRequests.every(u => !new URL(u).search) : pdfRequests.every(u => new URL(u).searchParams.get('sharecode') === 'local-test');
    chk(PUBLIC_SPLIT ? 'PDF runtime 请求不带查询参数' : 'PDF runtime 传播 sharecode', pdfRequests.length > 0 && pdfQueryOk, pdfRequests.join(', '));
    chk('运行过程无 JS/HTTP 错误', errors.length === 0, errors.join(' || '));

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(url, { waitUntil: 'load', timeout: 60000 });
    await mobile.waitForFunction(() => window.CADAI && window.CADReview, null, { timeout: 30000 });
    const mb = await mobile.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth, body: document.body.scrollWidth, toolbar: document.getElementById('toolbar')?.scrollWidth || 0 }));
    chk('在线分包移动端无页面横向溢出', mb.scroll <= mb.inner + 1 && mb.body <= mb.inner + 1, JSON.stringify(mb));
  } finally {
    await browser.close();
    if (pdfFixture){ try { fs.rmSync(pdfFixture.dir, { recursive: true, force: true }); } catch(_e){} }
    await new Promise(resolve => server.close(resolve));
  }
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(2); });