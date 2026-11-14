'use strict';
// 恶意 CAD 输入 XSS 回归（2026-11-14）
// 场景：图纸文本实体（TEXT/MTEXT）与图层名携带 HTML/JS 载荷 —— 公开 Beta 下这是最现实的输入面攻击。
// 断言：载荷不得以元素形式注入 DOM、不得执行（onerror/onload/script）、不得新增 <script>、全程无 JS 错误。
// 运行：node CADViewer-3D/test_xss_regression.cjs（npm run test:xss）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolvePlaywright, resolveEdge, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();

let pass = 0, fail = 0;
const chk = (n, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (extra != null && extra !== '' ? ' | ' + String(extra).slice(0, 260) : ''));
  ok ? pass++ : fail++;
};

// 构造恶意 DXF：TEXT/MTEXT 载荷 + 恶意图层名（图层表同步注册，保证可解析）
function buildMaliciousDxf(){
  const PAYLOADS = [
    '<img src=x onerror="window.__xssIMG=1">',
    '<script>window.__xssScript=1<\/script>',
    '<svg onload="window.__xssSVG=1"></svg>',
    '"><iframe src="javascript:window.__xssIFrame=1"></iframe>',
    "' onmouseover='window.__xssMouse=1' data-x='",
    'javascript:window.__xssHref=1//',
  ];
  const EVIL_LAYER = '<img src=y onerror="window.__xssLayer=1">';
  const L = [];
  L.push('0','SECTION','2','HEADER','9','$ACADVER','1','AC1015','0','ENDSEC');
  L.push('0','SECTION','2','TABLES','0','TABLE','2','LAYER','70','3');
  const layer = (name, color) => L.push('0','LAYER','2',name,'70','0','62',String(color),'6','CONTINUOUS');
  layer('0', 7);
  layer('DIM', 1);
  layer(EVIL_LAYER, 3);
  L.push('0','ENDTAB','0','ENDSEC');
  L.push('0','SECTION','2','ENTITIES');
  L.push('0','LINE','8','0','10','0','20','0','11','100','21','0');
  PAYLOADS.forEach((p, i) => {
    const y = 10 + i * 15;
    L.push('0','TEXT','8','0','10','10','20',String(y),'40','8','1',p);
    L.push('0','MTEXT','8','0','10','60','20',String(y),'40','8','71','1','1',p);
  });
  L.push('0','ENDSEC','0','EOF');
  return { text: L.join('\n') + '\n', payloads: PAYLOADS, evilLayer: EVIL_LAYER };
}

(async () => {
  const mal = buildMaliciousDxf();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-xss-'));
  const dxfPath = path.join(dir, 'xss-malicious.dxf');
  fs.writeFileSync(dxfPath, mal.text, 'utf8');

  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1360, height: 900 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('dialog', d => { global.__dialogSeen = true; d.dismiss(); });
  try {
    await p.goto(PAGE, { waitUntil: 'load' });
    await p.waitForFunction(() => window.CADReview && window.CADAI, null, { timeout: 30000 });
    const scriptsBefore = await p.evaluate(() => document.querySelectorAll('script').length);

    // 反馈入口 sanity（同页面顺带覆盖：正式反馈通道必须存在且指向约定邮箱）
    const fb = await p.evaluate(() => ({
      btn: !!document.getElementById('btnFeedback'),
      email: (window.CADFeedback && window.CADFeedback.FEEDBACK_EMAIL) || '',
      diag: window.CADFeedback ? window.CADFeedback.collect().includes('CAD Guard 反馈诊断信息') : false,
    }));
    chk('反馈入口存在且收集函数可用', fb.btn && fb.diag, JSON.stringify(fb));
    chk('反馈邮箱与安全记录一致', fb.email === '53667636@qq.com', fb.email);

    // 加载恶意 DXF
    await p.setInputFiles('#fileInput', dxfPath);
    await p.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0,
      null, { timeout: 30000 });
    const loaded = await p.evaluate(() => state.drawables.length);
    chk('恶意 DXF 可正常解析（文本作为数据进入渲染）', loaded > 0, '实体=' + loaded);

    // 触发 HTML 渲染路径：规范性审查（70 规则报告 + 侧栏渲染）
    await p.click('#btnReviewStandard');
    await p.waitForFunction(() => {
      const sb = document.getElementById('rvSidebar');
      return !!sb && !sb.classList.contains('hidden');
    }, null, { timeout: 30000 });
    await p.waitForTimeout(500);

    // 断言 1：任何 onerror/onload 执行标志均未置位
    const flags = await p.evaluate(() => ({
      img: window.__xssIMG, script: window.__xssScript, svg: window.__xssSVG,
      iframe: window.__xssIFrame, mouse: window.__xssMouse, href: window.__xssHref, layer: window.__xssLayer,
    }));
    chk('载荷执行标志全部未置位', Object.values(flags).every(v => v === undefined), JSON.stringify(flags));

    // 断言 2：DOM 中无以元素形式注入的恶意节点
    const injected = await p.evaluate(() => ({
      imgOnerror: document.querySelectorAll('img[onerror]').length,
      svgOnload: document.querySelectorAll('svg[onload]').length,
      iframe: document.querySelectorAll('iframe').length,
      evilImgX: document.querySelectorAll('img[src="x"]').length,
      evilImgY: document.querySelectorAll('img[src="y"]').length,
    }));
    chk('无恶意元素注入 DOM',
      injected.imgOnerror === 0 && injected.svgOnload === 0 && injected.iframe === 0
      && injected.evilImgX === 0 && injected.evilImgY === 0, JSON.stringify(injected));

    // 断言 3：<script> 数量未增加（无动态脚本注入）
    const scriptsAfter = await p.evaluate(() => document.querySelectorAll('script').length);
    chk('script 元素数量未增加', scriptsAfter === scriptsBefore, scriptsBefore + ' → ' + scriptsAfter);

    // 断言 4：审图侧栏如包含载荷文本，必须为转义形态（&lt;img 而非原始 <img）
    const escaped = await p.evaluate(() => {
      const sb = document.getElementById('rvSidebar');
      const html = sb ? sb.innerHTML : '';
      return { raw: /<img src=[xy]\b/i.test(html), hasEscaped: html.includes('&lt;img') || html.indexOf('<img') < 0 };
    });
    chk('审图侧栏无未转义 img 标记', !escaped.raw, JSON.stringify(escaped));

    // 断言 5：全程无 pageerror、无 alert 弹窗（javascript: URL 被拦截的旁证）
    chk('全程无 JS 错误且无对话框触发', errs.length === 0 && !global.__dialogSeen, errs.join('; ').slice(0, 200));
  } finally {
    await b.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e){}
  }
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(2); });
