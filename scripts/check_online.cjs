'use strict';
// WorkBuddy 线上门禁：拆分为「应用门禁」与「平台门禁」两条独立链路。
//   node scripts/check_online.cjs            # 默认双门禁全量
//   node scripts/check_online.cjs --app      # 仅应用门禁（平台 backlog 不阻断应用回归）
//   node scripts/check_online.cjs --platform # 仅平台门禁（独立列出安全头/压缩/缓存缺失）
// 应用门禁：版本 / SHA-256 / 部署模式 / 70 条规则 / AI·规范性与可加工性双入口·侧栏卡片下线·知识库 / 单文件 3D / 移动端 / 控制台错误
// 平台门禁：HSTS / CSP / nosniff / Referrer-Policy / Permissions-Policy / 压缩 / 缓存
const { resolvePlaywright, resolveEdge } = require('../CADViewer-3D/test_helpers.cjs');
const { chromium } = resolvePlaywright();
const edge = resolveEdge();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeTempPDF } = require('./pdf_fixture.cjs');

const target = process.env.CAD_ONLINE_URL || '';
const argv = process.argv.slice(2);
const runApp = argv.includes('--app') || (!argv.includes('--platform'));
const runPlatform = argv.includes('--platform') || (!argv.includes('--app'));
const STRICT_PLATFORM = argv.includes('--strict-platform');

const MODE = {
  app: { pass: 0, fail: 0, warn: 0 },
  platform: { pass: 0, fail: 0, warn: 0 },
};
function redact(value){ return String(value == null ? '' : value).replace(/([?&]sharecode=)[^&\s]+/gi, '$1***'); }
function chk(gate, name, ok, detail){
  const m = MODE[gate];
  const d = redact(detail);
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (d ? ' | ' + d.slice(0, 240) : ''));
  ok ? m.pass++ : m.fail++;
}
function wst(gate, name, detail){
  const m = MODE[gate];
  const d = redact(detail);
  console.log('WARN | ' + name + (d ? ' | ' + d : ''));
  m.warn++;
}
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
        hasPDF: !!window.CADPDF, pdfLazy: typeof window.CADLoadPDF === 'function',
        publicAiMode: window.CAD_PUBLIC_AI_MODE || '',
        byokOnly: !!(window.CADAI && window.CADAI._test && window.CADAI._test.BYOK_ONLY),
        provider: window.CADAI && window.CADAI._test ? window.CADAI._test.provider : '',
        effectiveProvider: window.CADAI && window.CADAI._test ? window.CADAI._test.effectiveProvider() : '',
        hasWbSdk: !!window.WorkBuddyCloud,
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
async function waitFor(page, timeout, fn){
  const start = Date.now();
  while (Date.now() - start < timeout){
    try{ if (await page.evaluate(fn)) return true; }catch(_){}
    await delay(500);
  }
  return false;
}

// ---------- 平台门禁 ----------
async function platformGate(res){
  console.log('=== PLATFORM GATE (平台门禁) ===');
  const headers = res.headers;
  const csp = headers.get('content-security-policy') || '';
  chk('platform','HSTS', !!headers.get('strict-transport-security'), headers.get('strict-transport-security'));
  chk('platform','nosniff', (headers.get('x-content-type-options') || '').toLowerCase() === 'nosniff', headers.get('x-content-type-options'));
  chk('platform','Referrer-Policy', !!headers.get('referrer-policy'), headers.get('referrer-policy'));
  chk('platform','Permissions-Policy', !!headers.get('permissions-policy'), headers.get('permissions-policy'));
  chk('platform','CSP frame-ancestors', /frame-ancestors\s+'none'/.test(csp), csp ? '已下发 CSP' : '未下发 CSP');
  chk('platform','Cache-Control', !!headers.get('cache-control'), headers.get('cache-control'));
  const encoding = headers.get('content-encoding') || '';
  if (/gzip|br/i.test(encoding)) chk('platform','文本压缩', true, encoding);
  else wst('platform','文本压缩未在响应头体现', 'WorkBuddy 云应启用 Brotli/Gzip');

  // 法律页一致性：线上 5 个法律静态页必须与本地 online/ 逐字节一致。
  // 背景：2026-11-14 曾因 stage_public_host.cjs 清理集合硬编码遗漏导致法律页被误删，
  // 线上落入 SPA 兜底返回 index.html（伪 200）。此门禁防止该类问题复发。
  const LEGAL_PAGES = ['privacy.html','terms.html','licenses.html','known-limitations.html','beta-testing.html'];
  const base = safeTarget(target);
  for (const name of LEGAL_PAGES){
    try{
      const localPath = path.resolve(__dirname, '..', 'online', name);
      if (!fs.existsSync(localPath)){ wst('platform','法律页本地基准缺失: ' + name, localPath); continue; }
      const r = await fetch(new URL(name, base).toString(), { redirect: 'follow' });
      if (!r.ok){ chk('platform','法律页线上可用: ' + name, false, 'HTTP ' + r.status + ' ← ' + r.url()); continue; }
      const remote = Buffer.from(await r.arrayBuffer());
      const local = fs.readFileSync(localPath);
      const same = remote.length === local.length
        && crypto.createHash('sha256').update(remote).digest('hex') === crypto.createHash('sha256').update(local).digest('hex');
      chk('platform','法律页与本地一致: ' + name, same, remote.length + 'B vs 本地 ' + local.length + 'B');
    }catch(e){
      chk('platform','法律页与本地一致: ' + name, false, e.message);
    }
  }
}

// ---------- 应用门禁 ----------
async function appGate(buf, res){
  console.log('=== APP GATE (应用门禁) ===');

  // 读取线上发布元数据：既用于自洽校验，也用于按部署模式选择本地基准
  let onlineMeta = null;
  try {
    const metaUrl = new URL('release-info-online.json', safeTarget(target)).toString();
    const metaRes = await fetch(metaUrl, { redirect: 'follow' });
    if (metaRes.ok) onlineMeta = JSON.parse(Buffer.from(await metaRes.arrayBuffer()).toString('utf8'));
  } catch (_e) {}
  // 元数据不可用时回退到入口 HTML 的部署模式 meta
  const htmlMode = (buf.toString('utf8').match(/<meta\s+name="cad-viewer-deployment"\s+content="([^"]+)"/i) || [])[1] || '';
  const deployMode = (onlineMeta && onlineMeta.deploymentMode) || htmlMode || '';

  // SHA-256 与本地生产包比对（线上 HTML 须与本地生产包逐字节一致）
  const onlineSha = crypto.createHash('sha256').update(buf).digest('hex');

  // 独立自洽校验：线上入口 SHA 必须与线上元数据自声明一致（与本地基准无关）
  const declaredSha = onlineMeta && onlineMeta.sha256;
  chk('app','线上 index SHA 与 release-info 声明一致',
    !!declaredSha && declaredSha === onlineSha,
    declaredSha ? (onlineSha.slice(0, 16) + ' / 声明 ' + String(declaredSha).slice(0, 16)) : 'release-info-online.json 不可读或缺少 sha256');

  // 本地基准按 deploymentMode 自动选择：public-split 与 WorkBuddy split 是不同产物，不能互比
  // CAD_LOCAL_PKG 保留最高优先级，便于临时比对任意候选包
  const LOCAL_BASELINE = {
    'public-split': path.resolve(__dirname, '..', 'release', 'public-host', 'cloudflare-pages', 'site', 'index.html'),
    'split': path.resolve(__dirname, '..', '..', 'CAD编辑器在线版', 'index.html'),
  };
  let localPkg = process.env.CAD_LOCAL_PKG || LOCAL_BASELINE[deployMode] || LOCAL_BASELINE['split'];
  if (!fs.existsSync(localPkg)){
    const alt = path.resolve(__dirname, '..', 'release', 'workbuddy-stage', 'single', 'site', 'index.html');
    if (fs.existsSync(alt)) localPkg = alt;
  }
  let shaOk = false, shaDetail = '';
  if (fs.existsSync(localPkg)){
    const localSha = crypto.createHash('sha256').update(fs.readFileSync(localPkg)).digest('hex');
    shaOk = onlineSha === localSha;
    shaDetail = (shaOk ? onlineSha.slice(0, 16) : (onlineSha.slice(0, 16) + ' vs ' + localSha.slice(0, 16)))
      + ' | mode=' + (deployMode || 'unknown') + ' | 基准=' + path.basename(path.dirname(localPkg)) + '/' + path.basename(localPkg);
  } else {
    shaDetail = '本地生产包不存在: ' + localPkg + ' (mode=' + (deployMode || 'unknown') + ')';
  }
  chk('app','SHA-256 与本地生产包一致', shaOk, shaDetail);

  chk('app','HTTP 状态', res.ok, res.status);

  const browser = await chromium.launch({ executablePath: edge, headless: true });
  const errors = [];
  try{
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ': ' + redact(r.url())); });
    const runtimeRequests = [], pdfRequests = [];
    page.on('request', r => { if (/3d-runtime\.[0-9a-f]+\.js/.test(r.url())) runtimeRequests.push(redact(r.url())); if (/pdf-runtime\.[0-9a-f]+\.js/.test(r.url())) pdfRequests.push(redact(r.url())); });
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const meta = await waitApp(page, 45000);
    const mode = meta.mode || (meta.lazy ? 'split' : (meta.has3D ? 'single-file' : 'unknown'));
    const isSplit = mode === 'split' || mode === 'public-split';
    console.log('MODE | ' + mode);
    chk('app','版本元数据', !!meta.version, meta.version);
    chk('app','构建时间元数据', !!meta.build, meta.build);
    chk('app','部署模式可识别', mode !== 'unknown', mode);
    chk('app','审图规则 >= 70', meta.rules >= 70, meta.rules);
    const entries = await page.evaluate(() => ({
      ai: !!document.getElementById('btnAI'),
      std: (document.getElementById('btnReviewStandard') || {}).textContent || '',
      mfg: (document.getElementById('btnReviewMfg') || {}).textContent || '',
      old: !!document.getElementById('btnReview'),
    }));
    // 侧栏为懒创建，DOM 查询无法区分新旧版本；改用响应体源码文本校验模块卡片是否下线
    const noCardsInSource = !/rvModuleCards|rvModuleCard/.test(buf.toString('utf8'));
    chk('app','AI/双审查入口/侧栏卡片下线', entries.ai && /图纸规范性审查/.test(entries.std)
        && /可加工性审查/.test(entries.mfg) && !entries.old && noCardsInSource,
        JSON.stringify(Object.assign({}, entries, { noCardsInSource })));
    chk('app','知识库/工艺能力/结构化抽取可用', meta.hasKB && meta.hasPC && meta.hasStructured, JSON.stringify(meta));
    chk('app','PDF 查看器入口可用', meta.hasPDF, JSON.stringify({hasPDF:meta.hasPDF,pdfLazy:meta.pdfLazy}));
    if (mode === 'public-split'){
      chk('app','公开入口不含 WorkBuddy key', !buf.includes('wbpk_'), 'wbpk_');
      chk('app','公开入口不依赖分享码', !buf.includes('sharecode'), 'sharecode');
      chk('app','公开版 AI 为 BYOK-only', meta.publicAiMode === 'byok-only' && meta.byokOnly && meta.provider === 'custom' && meta.effectiveProvider === 'custom' && !meta.hasWbSdk, JSON.stringify(meta));
      await page.click('#btnAI');
      const publicAi = await page.evaluate(() => ({
        wbHidden: getComputedStyle(document.getElementById('aiSrcWb')).display === 'none',
        notice: document.getElementById('aiPublicAiState')?.textContent || '',
      }));
      chk('app','公开版隐藏平台模型并显示 BYOK 提示', publicAi.wbHidden && /平台 AI 未公开提供/.test(publicAi.notice), JSON.stringify(publicAi));
      await page.click('#aiClose');
    }

    if (mode === 'single-file'){
      chk('app','单文件版首屏已包含 3D', meta.has3D && !meta.lazy, JSON.stringify({ has3D: meta.has3D, lazy: meta.lazy }));
      chk('app','单文件版无 3D 子资源请求', runtimeRequests.length === 0, runtimeRequests.join(', '));
      // 单文件 3D：先点击 #btn3D 激活渲染上下文，再等待 glReady
      await page.click('#btn3D');
      const initOk = await wait3D(page, 60000);
      chk('app','单文件版 3D 初始化', initOk);
      // 加载 cube.stp 样例，断言至少 1 个模型与三角面
      let stepOk = false, stepDetail = '';
      try{
        const stepPath = process.env.CAD_TEST_STEP || path.resolve(__dirname, '..', 'CADViewer-3D', 'samples', 'cube.stp');
        // 文件输入为隐藏元素，Playwright 的 setInputFiles 可直接作用于隐藏 input；
        // 仅等待其挂载（attached），不等待可见，避免 hidden 超时。
        await page.waitForSelector('#fileInput', { state: 'attached', timeout: 15000 });
        await page.setInputFiles('#fileInput', stepPath);
        stepOk = await waitFor(page, 60000, () => {
          try{ const d = window.CAD3D.debug(); return d.meshes >= 1 && d.tris >= 1; }catch(_){ return false; }
        });
        const d = await page.evaluate(() => window.CAD3D.debug().meshes + '/' + window.CAD3D.debug().tris).catch(() => 'n/a');
        stepDetail = 'meshes/tris=' + d;
      }catch(e){ stepDetail = 'EXC: ' + e.message; }
      chk('app','单文件版真实 STEP 加载', stepOk, stepDetail);
    } else if (isSplit){
      chk('app','分包版首屏未加载 3D', meta.lazy && !meta.has3D, JSON.stringify({ has3D: meta.has3D, lazy: meta.lazy }));
      chk('app','分包版首屏未请求 3D 运行时', runtimeRequests.length === 0, runtimeRequests.join(', '));
      await page.click('#btn3D');
      chk('app','首次进入 3D 后运行时加载成功', await wait3D(page, 60000));
      chk('app','分包 runtime 请求成功', runtimeRequests.length >= 1, runtimeRequests.join(', '));
      if (mode === 'public-split') chk('app','公开分包 runtime 请求不带查询参数', runtimeRequests.length > 0 && runtimeRequests.every(u => !new URL(u).search), runtimeRequests.join(', '));
      // 加载 cube.stp 样例，断言真实 STEP 加载（与单文件版对称）
      let stepOk = false, stepDetail = '';
      try{
        const stepPath = process.env.CAD_TEST_STEP || path.resolve(__dirname, '..', 'CADViewer-3D', 'samples', 'cube.stp');
        await page.waitForSelector('#fileInput', { state: 'attached', timeout: 15000 });
        await page.setInputFiles('#fileInput', stepPath);
        stepOk = await waitFor(page, 60000, () => {
          try{ const d = window.CAD3D.debug(); return d.meshes >= 1 && d.tris >= 1; }catch(_){ return false; }
        });
        const d = await page.evaluate(() => window.CAD3D.debug().meshes + '/' + window.CAD3D.debug().tris).catch(() => 'n/a');
        stepDetail = 'meshes/tris=' + d;
      }catch(e){ stepDetail = 'EXC: ' + e.message; }
      chk('app','分包版真实 STEP 加载', stepOk, stepDetail);
    }
    let pdfFixture = null;
    try{
      pdfFixture = writeTempPDF();
      await page.setInputFiles('#fileInput', pdfFixture.file);
      const pdfOk = await waitFor(page, 60000, () => {
        const ov = document.getElementById('pdfOverlay');
        return !!ov && ov.style.display !== 'none' && /第\s*1\s*\/\s*3\s*页/.test(document.querySelector('#pdfOverlay > div')?.textContent || '');
      });
      chk('app','真实 PDF 加载', pdfOk);
      if (isSplit){
        chk('app','PDF runtime 懒加载请求成功', pdfRequests.length >= 1, pdfRequests.join(', '));
        if (mode === 'public-split') chk('app','公开分包 PDF runtime 请求不带查询参数', pdfRequests.length > 0 && pdfRequests.every(u => !new URL(u).search), pdfRequests.join(', '));
      } else {
        chk('app','单文件版无 PDF 子资源请求', pdfRequests.length === 0, pdfRequests.join(', '));
      }
    }catch(e){ chk('app','真实 PDF 加载', false, e.message); }
    finally{ if(pdfFixture){ try{ fs.rmSync(pdfFixture.dir,{recursive:true,force:true}); }catch(_e){} } }

    // DWG 加载（验证线上内联的 acadrust WASM 转 DXF 链路真实可用——这是公开版 DWG 能力的核心风险点）
    try{
      const dwgPath = process.env.CAD_TEST_DWG || path.resolve(__dirname, '..', 'CADViewer-3D', 'tests', 'fixtures', 'jinghuan-120.dwg');
      if (fs.existsSync(dwgPath)){
        await page.waitForSelector('#fileInput', { state: 'attached', timeout: 15000 });
        await page.setInputFiles('#fileInput', dwgPath);
        const dwgOk = await waitFor(page, 90000, () => {
          try { return typeof state !== 'undefined' && !!state.drawables && state.drawables.length > 0; } catch (_) { return false; }
        });
        const info = await page.evaluate(() => ({
          n: (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0,
          layers: (typeof state !== 'undefined' && state.model && state.model.layers) ? Object.keys(state.model.layers).length : 0,
        })).catch(() => ({ n: 0, layers: 0 }));
        chk('app','真实 DWG 加载（acadrust WASM 转 DXF）', dwgOk, '实体=' + info.n + ' 图层=' + info.layers);
      } else {
        wst('app','DWG 门禁样例缺失（可用 CAD_TEST_DWG 指定）', dwgPath);
      }
    }catch(e){ chk('app','真实 DWG 加载（acadrust WASM 转 DXF）', false, e.message); }
    chk('app','页面无运行错误', errors.length === 0, errors.join(' || '));

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitApp(mobile, 45000);
    const mb = await mobile.evaluate(() => ({ innerWidth, scrollWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth, toolbarClient: document.getElementById('toolbar')?.clientWidth || 0, toolbarScroll: document.getElementById('toolbar')?.scrollWidth || 0 }));
    chk('app','移动端页面无横向溢出', mb.scrollWidth <= mb.innerWidth + 1 && mb.bodyWidth <= mb.innerWidth + 1, JSON.stringify(mb));
    chk('app','移动端工具栏独立横向滚动', mb.toolbarScroll >= mb.toolbarClient, JSON.stringify(mb));
    // 审查入口可发现性（2026-11-14）：小屏工具栏横向滚动时，审查组用 CSS order 前移，必须不滚动即可见
    const mrev = await mobile.evaluate(() => ['btnReviewStandard','btnReviewMfg'].map(id => {
      const el = document.getElementById(id);
      if (!el) return { id, missing: true };
      const r = el.getBoundingClientRect();
      return { id, x: Math.round(r.x), right: Math.round(r.right),
        visible: r.width > 0 && r.x >= 0 && r.right <= window.innerWidth + 1 };
    }));
    chk('app','移动端审查入口无需滚动即可见', mrev.every(m => !m.missing && m.visible), JSON.stringify(mrev));
  } finally { await browser.close(); }
}

(async () => {
  if (!target) throw new Error('请先设置 CAD_ONLINE_URL 环境变量');
  const u = new URL(target);
  if (u.protocol !== 'https:') throw new Error('线上检查仅允许 HTTPS 地址');
  console.log('TARGET | ' + safeTarget(target));

  const res = await fetch(target, { redirect: 'follow' });
  const buf = Buffer.from(await res.arrayBuffer());

  if (runPlatform) await platformGate(res);
  if (runApp) await appGate(buf, res);

  for (const g of ['app','platform']){
    if ((g === 'app' && runApp) || (g === 'platform' && runPlatform)){
      console.log('--- ' + (g === 'app' ? 'APP' : 'PLATFORM') + ' GATE: pass=' + MODE[g].pass + ' fail=' + MODE[g].fail + ' warn=' + MODE[g].warn + ' ---');
    }
  }
  const tPass = MODE.app.pass + MODE.platform.pass;
  const tFail = MODE.app.fail + MODE.platform.fail;
  const tWarn = MODE.app.warn + MODE.platform.warn;
  console.log('RESULT | pass=' + tPass + ' fail=' + tFail + ' warn=' + tWarn);

  let failed = false;
  if (runApp && MODE.app.fail > 0) failed = true;
  if (runPlatform && MODE.platform.fail > 0){
    if (STRICT_PLATFORM){
      failed = true;
    } else {
      console.warn('PLATFORM FAIL | 当前部署平台存在安全头/压缩缺失，明细见上方 FAIL 行；请勿沿用「WorkBuddy 平台不支持」的旧结论，Cloudflare Pages 已实测 7/7。');
      console.warn('STRICT MODE | 使用 --strict-platform 可将平台门禁改为阻断。');
    }
  }
  if (failed) process.exitCode = 1;
})().catch(e => { console.error('FAIL | 线上检查异常 | ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
