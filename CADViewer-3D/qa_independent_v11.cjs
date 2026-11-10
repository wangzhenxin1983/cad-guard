// QA 独立抽测（Edward）—— 真实 UI 交互路径，不复用工程师断言
// 覆盖：三角面数(3格式) / 真实点选+gizmo拖动+Ctrl+Z / 坏文件容错 / DWG↔STEP 往返 / 3MF·FBX 性能 / 运行时 fetch 监控
const {resolvePlaywright,resolveEdge,pageUrl,fixture}=require('./test_helpers.cjs');
const {chromium}=resolvePlaywright();
const fs = require('fs');
const os = require('os');
const path = require('path');
const EDGE=resolveEdge();
const PAGE=pageUrl();
const DIR=path.join(__dirname,'samples')+path.sep;
const DWG=process.env.CAD_TEST_DWG||fixture('minimal.dxf');
const SHOTS=path.join(os.tmpdir(),'cad_shots')+path.sep;
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
function chk(name, ok, extra) {
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? (' | ' + extra) : ''));
  ok ? pass++ : fail++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [], consoleErrors = [];
  p.on('pageerror', e => pageErrors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  // 运行时 fetch / 动态 import 监控（单文件承诺的运行时验证）
  await p.addInitScript(() => {
    window.__qaNet = { fetch: [], importErr: [] };
    const of = window.fetch;
    if (of) window.fetch = function (...a) { window.__qaNet.fetch.push(String(a[0]).slice(0, 120)); return of.apply(this, a); };
    window.addEventListener('unhandledrejection', e => window.__qaNet.importErr.push(String(e.reason).slice(0, 120)));
  });

  async function d() { return p.evaluate(() => window.CAD3D && window.CAD3D.debug()); }
  async function load(file, waitFn, timeout) {
    await p.setInputFiles('#fileInput', file);
    await p.waitForFunction(waitFn, { timeout: timeout || 90000 });
    await sleep(300);
  }
  const trisReady = () => window.CAD3D && CAD3D.debug && CAD3D.debug().tris > 0;
  // 模型中心 + 世界X方向投到屏幕像素
  async function screenProj() {
    return p.evaluate(() => {
      const c = CAD3D.debug();
      // 通过 canvas 逆推相机投影：直接用内部 scene 不可达，改用两射线法
      return null;
    });
  }

  await p.goto(PAGE, { waitUntil: 'load' });
  await sleep(800);

  // ============ A. 三角面数（3 格式）============
  await load(DIR + 'cube.stl', trisReady);
  let info = await d();
  chk('STL: 1 模型 12 三角面', info.meshes === 1 && info.tris === 12, JSON.stringify(info).slice(0, 90));
  await p.screenshot({ path: SHOTS + 'qa_stl.png' });

  await load(DIR + 'cube.obj', trisReady);
  info = await d();
  chk('OBJ: 1 模型 12 三角面', info.meshes === 1 && info.tris === 12, JSON.stringify(info).slice(0, 90));

  await load(DIR + 'cube.stp', trisReady, 120000);
  info = await d();
  chk('STEP: 1 模型 12 三角面', info.meshes === 1 && info.tris === 12, JSON.stringify(info).slice(0, 90));

  // ============ B. 真实 UI 点选 + gizmo 拖动 + Ctrl+Z ============
  await load(DIR + 'cube.stl', trisReady);
  await sleep(300);
  // B1 真实鼠标点击画布中心选中
  const vp = { width: 1280, height: 800 };
  const cx = vp.width / 2, cy = vp.height / 2 + 21; // +21: 顶部工具栏42px的一半偏移
  await p.mouse.move(cx, cy); await sleep(120);
  await p.mouse.down(); await sleep(60); await p.mouse.up();
  await sleep(250);
  info = await d();
  chk('真实点击画布中心 → 选中模型', info.sel === 0, 'sel=' + info.sel + ' name=' + info.selName);
  await p.screenshot({ path: SHOTS + 'qa_pick.png' });

  // B2 按 G(=M 快捷键语义验证用 M) 进入移动模式（任务书要求 G 或「移动」按钮，此处点真实「移动」按钮）
  const btnMove = await p.$('#c3dOverlay .c3d-btn[data-act="gmove"]');
  chk('「移动」按钮存在', !!btnMove);
  await btnMove.click();
  await sleep(200);
  info = await d();
  chk('点「移动」按钮 → translate 模式', info.gmode === 'translate', 'gmode=' + info.gmode);

  // B3 真实拖动 gizmo 箭头：把模型中心与 +X 方向点投影到屏幕
  const posBefore = info.selPos.slice();
  const scr = await p.evaluate(() => {
    // 投影辅助：利用相机 + 一个临时 Object3D（借用全局 THREE）
    const cam = null; // 闭包不可达 → 用射线两参数法替代：直接返回 canvas rect，方向由 X 轴世界向量投影近似
    return null;
  });
  // 通过可见性试探：从模型中心沿 +X 屏幕方向拖动。先求模型中心的屏幕坐标：
  const centerPx = await p.evaluate(() => {
    // canvas 内部 THREE 对象不可达，改用 raycast 逆推：由 CAD3D 不暴露 → 用图像中心近似（fitView 后模型居中）
    const r = document.getElementById('c3dGl').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  // +X 世界方向在屏幕上的指向：拖动试探——先小幅拖动并检测 gizmo 是否捕获（position.x 变化即成功）
  // 步骤：down 在中心右侧 36px（X 箭头方向随相机而定，先取水平向右，若失败再试其他方向）
  async function tryDrag(dirX, dirY, dist) {
    const sx = centerPx.x + dirX * 36, sy = centerPx.y + dirY * 36;
    await p.mouse.move(sx, sy); await sleep(150);
    await p.mouse.down(); await sleep(80);
    for (let i = 1; i <= 6; i++) { await p.mouse.move(sx + dirX * dist * i / 6, sy + dirY * dist * i / 6); await sleep(40); }
    await p.mouse.up(); await sleep(300);
    const cur = await d();
    return cur.selPos;
  }
  let after = null, hitKind = '';
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -0.08], [1, 0.08], [-1, -0.08], [0.8, 0.6], [0.6, -0.8]];
  for (const [dx, dy] of dirs) {
    after = await tryDrag(dx, dy, 90);
    const dd = after ? after.map((v, i) => Math.abs(v - posBefore[i])) : [0, 0, 0];
    const moved = dd.filter(v => v > 1e-4);
    if (moved.length === 1 && Math.max(...dd) > 0.5) { hitKind = 'axis-arrow(单轴)'; break; }
    if (moved.length >= 1) { hitKind = 'plane-handle(多轴,仍为gizmo真实拖动)'; break; }
    after = null;
    // 撤销可能产生的意外变换，恢复原位再试下一个方向
    await p.keyboard.press('Control+z'); await sleep(200);
  }
  if (after) chk('真实拖动 gizmo 箭头 → 模型 position 变化', true, hitKind + ' before=[' + posBefore.map(v => v.toFixed(2)) + '] after=[' + after.map(v => v.toFixed(2)) + ']');
  else chk('真实拖动 gizmo 箭头 → 模型 position 变化', false, '9 个方向均未拖动成功, pos=' + JSON.stringify(await d()).slice(0, 120));
  await p.screenshot({ path: SHOTS + 'qa_gizmo_drag.png' });

  // B4 Ctrl+Z 回原位
  await p.keyboard.press('Control+z');
  await sleep(300);
  info = await d();
  const back = info.selPos;
  const okUndo = Math.abs(back[0] - posBefore[0]) < 1e-6 && Math.abs(back[1] - posBefore[1]) < 1e-6 && Math.abs(back[2] - posBefore[2]) < 1e-6;
  chk('Ctrl+Z 后回到原位', okUndo, 'before=[' + posBefore.map(v => v.toFixed(4)) + '] after=[' + back.map(v => v.toFixed(4)) + ']');

  // ============ C. 坏文件容错 ============
  fs.writeFileSync(DIR + '_bad.step', 'ISO-10303-21;~~~CORRUPTED GARBAGE~~~\x00\x01\x02 not a step file at all {{\uffff');
  const errCount0 = pageErrors.length;
  await p.setInputFiles('#fileInput', DIR + '_bad.step');
  await sleep(4000); // occt 解析报错需要时间
  const toastInfo = await p.evaluate(() => {
    const t = document.getElementById('c3dToast');
    return t ? { shown: t.style.display !== 'none', text: t.textContent } : { shown: false, text: '' };
  });
  chk('坏文件 → 弹明确错误提示', toastInfo.shown && /解析出错|失败/i.test(toastInfo.text), JSON.stringify(toastInfo).slice(0, 160));
  chk('坏文件 → 无未捕获异常', pageErrors.length === errCount0, '新增 pageerror=' + (pageErrors.length - errCount0));
  await p.screenshot({ path: SHOTS + 'qa_badfile.png' });
  // 画布仍可交互：再加载合法 STL 成功
  await load(DIR + 'cube.stl', trisReady);
  info = await d();
  chk('坏文件后画布仍可交互（重新加载成功）', info.meshes === 1 && info.tris === 12, 'meshes=' + info.meshes + ' tris=' + info.tris);
  fs.unlinkSync(DIR + '_bad.step');
  chk('坏文件测试后已删除 _bad.step', !fs.existsSync(DIR + '_bad.step'));

  // ============ D. DWG↔STEP 往返 ============
  await load(DWG, () => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, 120000);
  const dwgN = await p.evaluate(() => state.drawables.length);
  chk('往返: DWG 打开', dwgN > 0, dwgN + ' 实体');

  await load(DIR + 'cube.stp', trisReady, 120000);
  // 真实 UI 改色：选中 → 颜色 input 改 #ff0000
  await p.mouse.move(cx, cy); await sleep(120);
  await p.mouse.down(); await sleep(60); await p.mouse.up(); await sleep(250);
  await p.$eval('#c3dColor', el => { el.value = '#ff0000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(200);
  info = await d();
  chk('往返: 3D 内改色 #ff0000', info.selColor === 0xff0000, 'selColor=' + info.selColor);

  // 真实点击「返回 2D」
  const btnBack = await p.$('#c3dOverlay .c3d-btn[data-act="back"]');
  await btnBack.click(); await sleep(400);
  const back2d = await p.evaluate(() => ({
    ov: (document.getElementById('c3dOverlay') || {}).style ? document.getElementById('c3dOverlay').style.display : 'absent',
    n: state.drawables.length,
  }));
  chk('往返: 返回 2D 后状态保留', back2d.ov === 'none' && back2d.n === dwgN, 'overlay=' + back2d.ov + ' drawables=' + back2d.n + '/' + dwgN);

  // 再开 STEP：编辑不残留
  await load(DIR + 'cube.stp', trisReady, 120000);
  info = await d();
  chk('往返: 重新加载 STEP 后编辑不残留', info.meshes === 1 && info.selColor !== 0xff0000 && info.undo === 0,
    'meshes=' + info.meshes + ' color=' + info.selColor + ' undoStack=' + info.undo);
  await p.screenshot({ path: SHOTS + 'qa_roundtrip.png' });

  // ============ E. 性能抽查 3MF / FBX ============
  for (const f of ['cube.3mf', 'cube.fbx']) {
    const t0 = Date.now();
    await load(DIR + f, trisReady, 120000);
    const wall = Date.now() - t0;
    const perf = await p.evaluate(() => {
      const st = document.getElementById('c3dStTime'), stt = document.getElementById('c3dStT'), stm = document.getElementById('c3dStM');
      const edgesBtn = document.querySelector('#c3dOverlay .c3d-btn[data-act="edges"]');
      return { parseMs: st ? st.textContent : '?', tris: stt ? stt.textContent : '?', models: stm ? stm.textContent : '?', edgesOn: edgesBtn ? edgesBtn.classList.contains('on') : null };
    });
    chk('性能 ' + f + ' 解析完成（未崩溃）', true, '解析=' + perf.parseMs + ' (墙钟' + wall + 'ms) 模型=' + perf.models + ' 三角面=' + perf.tris + ' 边线auto-off=' + !perf.edgesOn);
  }

  // ============ F. 运行时网络监控汇总 ============
  const net = await p.evaluate(() => window.__qaNet);
  chk('运行时无 fetch / 无 unhandled rejection', net.fetch.length === 0 && net.importErr.length === 0,
    'fetch=' + JSON.stringify(net.fetch).slice(0, 120) + ' rejections=' + net.importErr.length);
  chk('全程无 pageerror', pageErrors.length === 0, pageErrors.join('; ').slice(0, 150));
  chk('全程无 console.error', consoleErrors.length === 0, consoleErrors.join('; ').slice(0, 150));

  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SCRIPT_ERROR: ' + (e && e.stack || e)); process.exit(2); });
