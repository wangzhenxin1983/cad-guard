// E2E: 全能版 = 2D DWG 加载 → 3D STEP 分流切换 → 返回 2D
const os = require('os');
const path = require('path');
const { resolvePlaywright, resolveEdge, pageUrl, sample, fixture } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
const DWG = process.env.CAD_TEST_DWG || fixture('minimal.dxf');
const STEP = process.env.CAD_TEST_STEP || sample('cube.stp');
let fails = 0;
function check(name, cond){ console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name); if (!cond) fails++; }

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForTimeout(800);
  check('页面加载无 JS 错误', errors.length === 0);
  check('CAD3D 模块已注入', await p.evaluate(() => !!(window.CAD3D && CAD3D.is3D('a.step') && !CAD3D.is3D('a.dwg'))));
  check('fileInput accept 含 3D 扩展名', await p.evaluate(() => document.getElementById('fileInput').accept.includes('.step')));

  // ---- 2D: DWG ----
  await p.setInputFiles('#fileInput', DWG);
  await p.waitForFunction(() => typeof state !== 'undefined' && state && state.drawables && state.drawables.length > 0, { timeout: 120000 });
  await p.waitForTimeout(1500);
  const d2 = await p.evaluate(() => ({ n: state.drawables.length, layers: Object.keys(state.model.layers).length }));
  console.log('2D:', JSON.stringify(d2));
  check('2D 图纸解析', d2.n > 0);
  check('2D 图层已加载', d2.layers >= 1);
  check('3D 覆盖层未激活', await p.evaluate(() => !CAD3D.isActive()));
  await p.screenshot({ path: path.join(os.tmpdir(), 'cad_all_2d.png') });

  // ---- 3D: STEP 分流 ----
  await p.setInputFiles('#fileInput', STEP);
  await p.waitForFunction(() => window.CAD3D && CAD3D.isActive(), { timeout: 120000 });
  await p.waitForFunction(() => {
    const el = document.getElementById('c3dStM');
    return el && el.textContent !== '-' && el.textContent !== '0';
  }, { timeout: 120000 });
  await p.waitForTimeout(600);
  const d3 = await p.evaluate(() => ({ ov: CAD3D.isActive(), dbg: CAD3D.debug(),
    stM: document.getElementById('c3dStM').textContent,
    file: document.getElementById('c3dFile').textContent }));
  console.log('3D:', JSON.stringify(d3));
  check('3D 覆盖层激活', d3.ov);
  check('STEP 解析成功（1 模型 12 面）', d3.dbg.meshes === 1 && d3.dbg.tris === 12);
  check('3D 状态栏/文件名更新', d3.stM === '1' && d3.file === 'cube.stp');
  await p.screenshot({ path: path.join(os.tmpdir(), 'cad_all_3d.png') });

  // ---- 返回 2D，2D 状态完好 ----
  await p.click('.c3d-btn[data-act="back"]');
  await p.waitForTimeout(300);
  check('返回 2D 后覆盖层关闭', await p.evaluate(() => !CAD3D.isActive()));
  check('2D 状态未受影响', await p.evaluate(() => state.drawables.length > 0));
  // 2D 交互仍可用：适应视图
  await p.evaluate(() => fitView());
  await p.waitForTimeout(300);
  check('2D fitView 可用', true);

  // ---- 再次进入 3D ----
  await p.evaluate(() => CAD3D.show());
  await p.waitForTimeout(400);
  check('再次进入 3D（模型保留）', await p.evaluate(() => CAD3D.isActive() && CAD3D.debug().meshes === 1));
  await p.evaluate(() => CAD3D.hide());

  check('全程零 JS 错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 6).join(' | '));
  console.log(fails === 0 ? 'ALL-PASS' : 'HAS-FAILURES:' + fails);
  await b.close();
  process.exit(fails === 0 ? 0 : 1);
})().catch(e => { console.error('E2E-ERR:', e.message); process.exit(1); });
