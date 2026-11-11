'use strict';
// test_wb_v13.cjs —— V1.5.2「WorkBuddy 模型」通道自测（Playwright + Edge）
// 覆盖：
//   ① 面板模型来源切换与默认值（https 下默认 WorkBuddy 模型，可切回自定义 API 并持久化）
//   ② file:// 下 WorkBuddy 选项置灰 + 提示文案（不依赖网络）
//   ③ 本地 https 模拟在线版：SDK 的 /.cloud/llm/* 请求经 route.continue 重写到本地 mock ——
//      - V1.5.2 锁定：WB 通道下拉固定 Hy3（单选项/禁选/刷新隐藏/LS 写回 hy3/残留旧选择被覆盖）
//      - chat/completions 请求体 model==='hy3' 且 stream:true；SSE 流 → 2D 生成落画布
//      - 各错误码（auth_/quota_/gateway_/request_/internal_）→ 对应文案（含 x-request-id / retry-after 头）
//   ④ 空模型目录 → 锁定不受影响，仍可正常生成
// 注：本地服务器必须走 HTTPS —— SDK 请求为 https，route.continue 要求同协议；
//     且 x-request-id / retry-after 必须在真实响应头中下发（route.fulfill 在本版本会丢弃自定义头）。
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const { projectRoot, resolvePlaywright, resolveEdge, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();

// 页面：默认用构建成品（含内联 SDK），可用 CAD_TEST_PAGE_HTTP 覆盖
const SHIP_HTTP = process.env.CAD_TEST_PAGE_HTTP || path.join(projectRoot, 'CADViewer-全能版.html');
const SHIP_FILE = process.env.CAD_TEST_PAGE || undefined; // file:// 分支默认也用成品
let pass = 0, fail = 0;
function chk(name, ok, extra){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? (' | ' + String(extra).slice(0, 160)) : '')); ok ? pass++ : fail++; }

// ---------- mock 数据 ----------
// 合法 2D 几何 JSON（分 4 个 delta 下发）
const GEO_JSON = '{"entities":[{"type":"rect","x":0,"y":0,"w":100,"h":50},{"type":"circle","cx":85,"cy":50,"r":15}]}';
function sseFor(text, chunkSize){
  const size = chunkSize || 12;
  let out = '';
  for (let i = 0; i < text.length; i += size){
    out += 'data: ' + JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + size) } }] }) + '\n\n';
  }
  out += 'data: [DONE]\n\n';
  return out;
}
const MODELS_OK = {
  data: [
    { id: 'heavy-model', name: '重量级模型' },
    { id: 'auto', name: '自动', isDefault: true },
    { id: 'fast-model', name: '快速模型' },
    { id: 'disabled-model', name: '已下线', disabled: true },
  ],
};
let modelsMock = { body: MODELS_OK };       // 可改：{ body } 或 { empty:true }
let chatMock = { mode: 'sse', body: GEO_JSON }; // sse | err
let modelsHit = 0, chatHit = 0;
let chatLastBody = '';                      // 最近一次 chat/completions 请求体（锁定断言用）

// mock 直接做进本地 http 服务器（本版本 Playwright route.fulfill 会丢弃自定义响应头，
// 而 x-request-id / retry-after 是 SDK 解析 requestId / retryAfterMs 的来源，必须在真实响应头中下发）
// 自签证书（openssl 现生成，临时文件放项目内——沙箱 /tmp 不可写）
function resolveOpenSSL(){
  const candidates = [
    process.env.CAD_TEST_OPENSSL,
    'C:/Program Files/Git/usr/bin/openssl.exe',
    'openssl',
  ].filter(Boolean);
  for (const bin of candidates){
    if (bin !== 'openssl' && !fs.existsSync(bin)) continue;
    try { execFileSync(bin, ['version'], { stdio: 'ignore' }); return bin; } catch (_e) {}
  }
  throw new Error('找不到 openssl；请设置 CAD_TEST_OPENSSL');
}
const OPENSSL = resolveOpenSSL();
function selfSignedCert(){
  const dir = fs.mkdtempSync(path.join(projectRoot, 'CADViewer-3D', '_wbcert_'));
  const key = path.join(dir, 'key.pem'), crt = path.join(dir, 'crt.pem');
  execFileSync(OPENSSL, ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', crt,
    '-days', '2', '-nodes', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'],
    { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(crt), dir };
}

function startServer(html){
  return new Promise(resolve => {
    const handler = (req, res) => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (req.url.indexOf('/.cloud/llm/models') >= 0 && req.method === 'GET'){
        modelsHit++;
        res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
        res.end(JSON.stringify(modelsMock.empty ? { data: [] } : modelsMock.body));
        return;
      }
      if (req.url.indexOf('/.cloud/llm/chat/completions') >= 0 && req.method === 'POST'){
        chatHit++;
        const m = chatMock;
        if (m.mode === 'err'){
          const h = Object.assign({ 'Content-Type': 'application/json' }, cors);
          if (m.requestId) h['x-request-id'] = m.requestId;
          if (m.retryAfter != null) h['retry-after'] = String(m.retryAfter);
          res.writeHead(m.status || 500, h);
          res.end(JSON.stringify({ error: { code: m.code, message: m.message || 'mock error', type: 'server_error', param: null } }));
          return;
        }
        res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream' }, cors));
        res.end(sseFor(m.body || GEO_JSON));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    const { key, cert, dir } = selfSignedCert();
    const srv = https.createServer({ key, cert }, handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: 'https://127.0.0.1:' + srv.address().port + '/', certDir: dir }));
  });
}

// SDK 使用绝对 endpoint（https://cad-editor.app.workbuddy.host），route.fulfill 在本版本
// 会丢弃自定义响应头 → 用 route.continue 把 /.cloud/llm/* 重写到本地 mock 服务器（保留响应头）
function rerouteToMock(ctx, baseUrl){
  ctx.route('**/.cloud/llm/**', route => {
    const u = new URL(route.request().url());
    if (u.pathname.indexOf('/chat/completions') >= 0) chatLastBody = route.request().postData() || '';
    route.continue({ url: baseUrl.replace(/\/$/, '') + u.pathname + u.search });
  });
}

(async () => {
  const html = fs.readFileSync(SHIP_HTTP, 'utf8');
  const { srv, url, certDir } = await startServer(html);
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });

  // ================= A) 本地 https 模拟在线版 =================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    rerouteToMock(ctx, url);
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(url, { waitUntil: 'load' });
    await p.waitForFunction(() => window.CADAI, { timeout: 20000 });
    await p.waitForTimeout(500);
    chk('A0 页面加载无JS错误（含内联SDK）', errs.length === 0, errs.join('; ').slice(0, 100));

    // A1) 默认来源：WorkBuddy 模型（http 下）
    const a1 = await p.evaluate(() => ({
      provider: window.CADAI._test.provider,
      wbOn: document.getElementById('aiSrcWb').classList.contains('on'),
      wbCfgVisible: document.getElementById('aiWbCfg').style.display !== 'none',
      customCfgHidden: document.getElementById('aiCustomCfg').style.display === 'none',
      fileFlag: window.CADAI._test.IS_FILE,
    }));
    chk('A1 http 默认来源=WorkBuddy 模型', a1.provider === 'wb' && a1.wbOn && a1.wbCfgVisible && a1.customCfgHidden && a1.fileFlag === false, JSON.stringify(a1));

    // A2) 切到自定义 API 再切回（持久化）
    await p.evaluate(() => window.CADAI.open());   // 打开面板（构建时面板隐藏）
    await p.waitForTimeout(200);
    await p.click('#aiSrcCustom');
    const a2 = await p.evaluate(() => ({
      provider: window.CADAI._test.provider,
      saved: localStorage.getItem('cad3d_ai_provider'),
      customVisible: document.getElementById('aiCustomCfg').style.display !== 'none',
      wbHidden: document.getElementById('aiWbCfg').style.display === 'none',
    }));
    chk('A2 切换到自定义 API 并写入 localStorage', a2.provider === 'custom' && a2.saved === 'custom' && a2.customVisible && a2.wbHidden, JSON.stringify(a2));
    await p.click('#aiSrcWb');
    const a2b = await p.evaluate(() => window.CADAI._test.provider);
    chk('A2b 切回 WorkBuddy 来源', a2b === 'wb', String(a2b));

    // A3) V1.5.2 锁定：下拉固定 Hy3（单选项/禁选/刷新隐藏/持久化）
    await p.waitForFunction(() => {
      const s = document.getElementById('aiWbModel');
      return s && s.options.length === 1 && s.value === 'hy3' && s.disabled;
    }, { timeout: 15000 });
    const a3 = await p.evaluate(() => {
      const s = document.getElementById('aiWbModel');
      return {
        vals: Array.from(s.options).map(o => o.value),
        selected: s.value,
        disabled: s.disabled,
        refreshHidden: document.getElementById('aiWbRefresh').style.display === 'none',
        saved: localStorage.getItem('cad3d_ai_wbmodel'),
        state: document.getElementById('aiWbState').textContent,
      };
    });
    chk('A3 WB 通道锁定 Hy3（单选项/禁选/刷新隐藏/持久化）',
      a3.vals.length === 1 && a3.selected === 'hy3' && a3.disabled && a3.refreshHidden
      && a3.saved === 'hy3' && /锁定/.test(a3.state), JSON.stringify(a3));

    // A3b) 本地残留的旧选择（auto）被锁定值覆盖
    await p.evaluate(() => localStorage.setItem('cad3d_ai_wbmodel', 'auto'));
    await p.evaluate(() => window.CADAI._test.loadWBModels());
    await p.waitForFunction(() => localStorage.getItem('cad3d_ai_wbmodel') === 'hy3', { timeout: 15000 });
    const a3b = await p.evaluate(() => ({
      sel: document.getElementById('aiWbModel').value,
      saved: localStorage.getItem('cad3d_ai_wbmodel'),
    }));
    chk('A3b 残留旧模型选择(auto)被锁定值覆盖', a3b.sel === 'hy3' && a3b.saved === 'hy3', JSON.stringify(a3b));

    // A4) SSE 流式生成 → 2D 落画布（走现有 JSON 容错管线）
    await p.check('#aiConsent');
    await p.evaluate(() => window.CADAI.setMode('2d'));
    await p.fill('#aiPrompt', '画一个 100×50 的矩形，右上角放一个半径 15 的圆');
    await p.click('#aiGen');
    await p.waitForFunction(() => /已生成 2 个 2D 实体/.test(document.getElementById('aiStatus').textContent), { timeout: 20000 });
    await p.click('#aiApply');
    await p.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, { timeout: 15000 });
    const a4 = await p.evaluate(() => ({
      n: state.drawables.length,
      layer: Object.keys(state.model.layers),
      reqBodyHeader: true,
    }));
    chk('A4 SSE 生成 → 插入 → 2D 实体落画布（AI_GEN 图层）',
      a4.n === 2 && a4.layer.includes('AI_GEN'), JSON.stringify(a4));
    const rawOk = await p.evaluate(() => (document.getElementById('aiRaw').textContent || '').includes('"rect"'));
    chk('A4b 原始返回展示（调试用）', rawOk, '');

    // A4c) 请求体：model 锁定为 hy3 且 stream:true（目录 mock 里根本没有 hy3，证明与目录解耦）
    const a4c = JSON.parse(chatLastBody || '{}');
    chk('A4c 请求体 model=hy3 且 stream:true（与模型目录解耦）',
      a4c.model === 'hy3' && a4c.stream === true, chatLastBody.slice(0, 120));

    // A5) 错误分级文案（网络层）——本版本 Playwright 拦截层会剥离自定义响应头，
    // 依赖 x-request-id / retry-after 的附加信息（requestId、retryAfterMs）在 A5b 用合成错误对象单测
    const cases = [
      { key: 'auth_required', mock: { mode: 'err', status: 401, code: 'auth_required', message: 'no session' }, expect: /在线版/ },
      { key: 'gateway_network_error', mock: { mode: 'err', status: 502, code: 'gateway_network_error', message: 'bad gateway' }, expect: /暂不可用.*请重试/s },
      { key: 'request_invalid', mock: { mode: 'err', status: 400, code: 'request_invalid', message: 'bad param' }, expect: /请求参数问题.*不会自动重试/s },
      { key: 'quota_rate_limited', mock: { mode: 'err', status: 429, code: 'quota_rate_limited', message: 'slow down' }, expect: /配额受限/ },
      { key: 'internal_error', mock: { mode: 'err', status: 500, code: 'internal_error', message: 'boom' }, expect: /服务内部错误.*internal_error/s },
    ];
    for (const c of cases){
      chatMock = c.mock;
      await p.click('#aiGen');
      await p.waitForFunction(() => document.getElementById('aiStatus').classList.contains('err'), { timeout: 20000 });
      const msg = await p.evaluate(() => document.getElementById('aiStatus').textContent);
      chk('A5 错误分级 ' + c.key, c.expect.test(msg), msg.slice(0, 120));
    }
    chatMock = { mode: 'sse', body: GEO_JSON };

    // A5b) wbErrorText 附加信息单测（合成 CloudOpenAIError：retryAfterMs / requestId）
    const U = await p.evaluate(() => {
      const T = window.CADAI._test;
      const mk = (code, extra) => Object.assign(new Error('boom'), {
        name: 'CloudOpenAIError',
        error: { code, message: 'boom', type: 'server_error', param: null },
      }, extra || {});
      return {
        quota: T.wbErrorText(mk('quota_rate_limited', { retryAfterMs: 30000 })),
        internal: T.wbErrorText(mk('internal_error', { requestId: 'req-abc-123' })),
      };
    });
    chk('A5b quota_rate_limited + retryAfterMs → 30 秒后可重试', /30 秒后可重试/.test(U.quota), U.quota);
    chk('A5b internal_error + requestId → 展示 requestId', /requestId: req-abc-123/.test(U.internal), U.internal);

    // A6) 空模型目录：锁定不受影响，仍可正常生成
    modelsMock = { empty: true };
    await p.evaluate(() => window.CADAI._test.loadWBModels());
    await p.waitForFunction(() => {
      const s = document.getElementById('aiWbModel');
      return s && s.options.length === 1 && s.value === 'hy3' && s.disabled;
    }, { timeout: 15000 });
    const a6 = await p.evaluate(() => ({
      state: document.getElementById('aiWbState').textContent,
      disabled: document.getElementById('aiWbModel').disabled,
    }));
    chk('A6a 空模型目录：锁定 Hy3 渲染不受影响',
      a6.disabled === true && /锁定/.test(a6.state), JSON.stringify(a6));
    // A6b) 空目录下仍可生成（锁定模型不依赖目录）
    chatMock = { mode: 'sse', body: GEO_JSON };
    await p.click('#aiGen');
    await p.waitForFunction(() => /已生成 2 个 2D 实体/.test(document.getElementById('aiStatus').textContent), { timeout: 20000 });
    chk('A6b 空模型目录下生成成功（锁定模型与目录解耦）', true, '');

    // A7) 请求确实只由用户操作触发（面板打开/切来源/目录拉取/生成时才打 /.cloud/llm/*）
    // models=3（切回 wb 初始拉取 1 次 + A3b 重拉 1 次 + A6 重拉 1 次），chat=7（A4 成功 1 + A5 五种错误码 + A6b 1）
    chk('A7 LLM 请求计数（models=3, chat=7）', modelsHit === 3 && chatHit === 7, 'models=' + modelsHit + ' chat=' + chatHit);

    await ctx.close();
  }

  // ================= B) file:// 降级 =================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(pageUrl(SHIP_FILE || 'CADViewer-全能版.html'), { waitUntil: 'load' });
    await p.waitForFunction(() => window.CADAI, { timeout: 20000 });
    await p.evaluate(() => window.CADAI.open());
    await p.waitForTimeout(300);
    const b1 = await p.evaluate(() => ({
      isFile: window.CADAI._test.IS_FILE,
      provider: window.CADAI._test.provider,
      wbDisabled: document.getElementById('aiSrcWb').disabled,
      wbText: document.getElementById('aiSrcWb').textContent,
      wbTitle: document.getElementById('aiSrcWb').title,
      wbHidden: document.getElementById('aiWbCfg').style.display === 'none',
      customVisible: document.getElementById('aiCustomCfg').style.display !== 'none',
      saved: localStorage.getItem('cad3d_ai_provider'),
    }));
    chk('B1 file:// WorkBuddy 置灰 + 文案 + 强制自定义 API',
      b1.isFile === true && b1.provider === 'custom' && b1.wbDisabled === true
      && b1.wbText.includes('仅在线版可用') && b1.wbTitle.includes('cad-editor.app.workbuddy.host')
      && b1.wbHidden && b1.customVisible, JSON.stringify(b1));
    chk('B2 file:// 无新增 LLM 网络请求（file:// 会话 0 请求）', modelsHit === 3 && chatHit === 7, 'models=' + modelsHit + ' chat=' + chatHit);
    chk('B3 file:// 页面无JS错误', errs.length === 0, errs.join('; ').slice(0, 100));
    await ctx.close();
  }

  await browser.close();
  srv.close();
  try { fs.rmSync(certDir, { recursive: true, force: true }); } catch (_e) {}
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message); process.exit(2); });
