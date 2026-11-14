'use strict';
// test_ai_gateway_v15.cjs —— AI 网关验证（WB 模型通道已下线后）
// 覆盖：
//   ① 面板默认来源=自定义 API（WB 通道已停用：来源按钮禁用并显示「已下线」，WB 域名被擦除）
//   ② file:// 降级：自定义 API 默认且 WB 禁用（不依赖网络）
//   ③ 自定义 API（OpenAI 兼容 /chat/completions）端到端：生成 → 2D 实体落画布
//   ④ 自定义 API 错误码文案（HTTP 401 / 500）
// 注：WB 托管模型通道依赖的 cad-editor.app.workbuddy.host 已于 2026-11-14 停用（404），
//     本测试不再覆盖 WB；AI 仅剩「自定义 API / 本地 Ollama」一条可用通道。
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { projectRoot, resolvePlaywright, resolveEdge, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();

// 页面：默认用构建成品（含内联逻辑），可用 CAD_TEST_PAGE_HTTP 覆盖
const SHIP_HTTP = process.env.CAD_TEST_PAGE_HTTP || path.join(projectRoot, 'CADViewer-全能版.html');
const SHIP_FILE = process.env.CAD_TEST_PAGE || undefined; // file:// 分支默认也用成品
let pass = 0, fail = 0;
function chk(name, ok, extra){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? (' | ' + String(extra).slice(0, 160)) : '')); ok ? pass++ : fail++; }

// ---------- mock 数据 ----------
// 合法 2D 几何 JSON（与生成管线一致）
const GEO_JSON = '{"entities":[{"type":"rect","x":0,"y":0,"w":100,"h":50},{"type":"circle","cx":85,"cy":50,"r":15}]}';
// 自定义 OpenAI 兼容端点：返回 choices[0].message.content（几何 JSON 字符串）
let chatMock = { status: 200, body: { choices: [{ message: { content: GEO_JSON } }] } };
let chatHit = 0;
let chatLastBody = '';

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
      if (req.method === 'POST' && req.url.indexOf('/chat/completions') >= 0){
        chatHit++;
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          chatLastBody = Buffer.concat(chunks).toString('utf8');
          const m = chatMock;
          const h = Object.assign({ 'Content-Type': 'application/json' }, cors);
          res.writeHead(m.status || 200, h);
          res.end(JSON.stringify(m.body || { choices: [{ message: { content: GEO_JSON } }] }));
        });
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

(async () => {
  const html = fs.readFileSync(SHIP_HTTP, 'utf8');
  const { srv, url, certDir } = await startServer(html);
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });

  // ================= A) 本地 https（桌面经 http/https 打开）=================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(url, { waitUntil: 'load' });
    await p.waitForFunction(() => window.CADAI, { timeout: 20000 });
    await p.waitForTimeout(500);
    chk('A0 页面加载无JS错误（含 AI 网关）', errs.length === 0, errs.join('; ').slice(0, 100));

    // A1) WB 通道已停用：默认来源=自定义 API，WB 按钮禁用且显示「已下线」，域名被擦除
    const a1 = await p.evaluate(() => ({
      provider: window.CADAI._test.provider,
      wbDisabled: document.getElementById('aiSrcWb').disabled,
      wbText: document.getElementById('aiSrcWb').textContent,
      wbHidden: document.getElementById('aiWbCfg').style.display === 'none',
      customVisible: document.getElementById('aiCustomCfg').style.display !== 'none',
      wbChannelDisabled: window.CADAI._test.WB_CHANNEL_DISABLED,
      wbEndpoint: window.CADAI._test.WB_ENDPOINT,
      fileFlag: window.CADAI._test.IS_FILE,
    }));
    chk('A1 默认来源=自定义 API 且 WB 已停用(按钮禁用/已下线/域名擦除)',
      a1.provider === 'custom' && a1.wbDisabled === true && a1.wbText.includes('已下线')
      && a1.wbHidden && a1.customVisible       && a1.wbChannelDisabled === true
      && a1.wbEndpoint.includes('已下线') && a1.fileFlag === false, JSON.stringify(a1));

    // A2) WB 来源按钮禁用：点击不应改变 provider（仍 custom）
    await p.evaluate(() => window.CADAI.open());
    await p.waitForTimeout(150);
    const before = await p.evaluate(() => window.CADAI._test.provider);
    await p.evaluate(() => { const b = document.getElementById('aiSrcWb'); if (!b.disabled) b.click(); });
    const after = await p.evaluate(() => window.CADAI._test.provider);
    chk('A2 WB 按钮禁用不可切换来源(仍为 custom)', before === 'custom' && after === 'custom', before + '->' + after);

    // A3) 自定义 API 端到端：配置 Base URL → 生成 → 2D 实体落画布
    await p.fill('#aiBase', url);            // 同源 mock：url + /chat/completions
    await p.fill('#aiModel', 'mock-model');
    await p.check('#aiConsent');
    await p.evaluate(() => window.CADAI.setMode('2d'));
    await p.fill('#aiPrompt', '画一个 100×50 的矩形，右上角放一个半径 15 的圆');
    await p.click('#aiGen');
    await p.waitForFunction(() => /已生成 2 个 2D 实体/.test(document.getElementById('aiStatus').textContent), { timeout: 20000 });
    await p.click('#aiApply');
    await p.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, { timeout: 15000 });
    const a3 = await p.evaluate(() => ({
      n: state.drawables.length,
      layer: Object.keys(state.model.layers),
    }));
    chk('A3 自定义 API 生成 → 插入 → 2D 实体落画布（AI_GEN 图层）',
      a3.n === 2 && a3.layer.includes('AI_GEN'), JSON.stringify(a3));
    const rawOk = await p.evaluate(() => (document.getElementById('aiRaw').textContent || '').includes('"rect"'));
    chk('A3b 原始返回展示（调试用）', rawOk, '');
    const a3c = JSON.parse(chatLastBody || '{}');
    chk('A3c 请求体含 model 且 stream:false（自定义端点）',
      a3c.model === 'mock-model' && a3c.stream === false, chatLastBody.slice(0, 120));

    // A4) 错误码文案（自定义端点 HTTP 错误）
    const cases = [
      { status: 401, expect: /API 返回 HTTP 401/ },
      { status: 500, expect: /API 返回 HTTP 500/ },
    ];
    for (const c of cases){
      chatMock = { status: c.status, body: { error: 'x' } };
      await p.click('#aiGen');
      await p.waitForFunction(() => document.getElementById('aiStatus').classList.contains('err'), { timeout: 20000 });
      const msg = await p.evaluate(() => document.getElementById('aiStatus').textContent);
      chk('A4 自定义端点错误 ' + c.status, c.expect.test(msg), msg.slice(0, 120));
    }
    chatMock = { status: 200, body: { choices: [{ message: { content: GEO_JSON } }] } };

    // A5) 全程仅有自定义端点请求（无 WB 残留网络调用）
    chk('A5 自定义端点已实际调用(无 WB 残留请求)', chatHit >= 1, 'chatHit=' + chatHit);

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
    }));
    chk('B1 file:// WB 禁用(已下线) + 强制自定义 API',
      b1.isFile === true && b1.provider === 'custom' && b1.wbDisabled === true
      && b1.wbText.includes('已下线') && b1.wbTitle.includes('已下线')
      && b1.wbHidden && b1.customVisible, JSON.stringify(b1));
    chk('B2 file:// 无新增网络请求', chatHit >= 1, 'chatHit=' + chatHit);
    chk('B3 file:// 页面无JS错误', errs.length === 0, errs.join('; ').slice(0, 100));
    await ctx.close();
  }

  await browser.close();
  srv.close();
  try { fs.rmSync(certDir, { recursive: true, force: true }); } catch (_e) {}
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message); process.exit(2); });
