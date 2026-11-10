// E2E: file:// 打开单文件版 3D 查看器 → 加载 cube.stp → 断言 + 截图
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolvePlaywright, resolveEdge, pageUrl, sample } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl('CADViewer-3D/CADViewer-3D.html');
const STEP = sample('cube.stp');
const SHOT = path.join(os.tmpdir(), 'cad3d_cube.png');
let fails = 0;
function check(name, cond){ console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name); if (!cond) fails++; }

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForTimeout(600);
  check('页面加载无 JS 错误', errors.length === 0);

  await p.setInputFiles('#fileInput', STEP);
  // 等待 toast 出现（加载完成标志）
  await p.waitForFunction(() => {
    const t = document.getElementById('toast');
    return t && t.classList.contains('show') && t.textContent.includes('已加载');
  }, { timeout: 120000 });
  const info = await p.evaluate(() => ({
    meshes: document.getElementById('stMeshes').textContent,
    tris: document.getElementById('stTris').textContent,
    size: document.getElementById('stSize').textContent,
    time: document.getElementById('stTime').textContent,
    fname: document.getElementById('fileName').textContent,
    rows: document.querySelectorAll('.mesh-row').length,
    panelVisible: document.getElementById('meshPanel').classList.contains('show'),
  }));
  console.log('状态栏:', JSON.stringify(info));
  check('解析成功（模型数=1）', info.meshes === '1');
  check('三角面=12', info.tris === '12');
  check('状态栏尺寸非占位', info.size.includes('×') && !info.size.includes('-'));
  check('文件名显示', info.fname === 'cube.stp');
  check('模型列表已自动展开且 1 行', info.panelVisible && info.rows === 1);
  check('按钮全部解锁', await p.evaluate(() => ['btnFit','btnEdges','btnGrid','btnWire','btnList'].every(id => !document.getElementById(id).disabled)));

  await p.waitForTimeout(500);
  await p.screenshot({ path: SHOT });

  // 交互回归：关边线 / 线框 / 关网格 / 适应视图
  await p.click('#btnEdges'); await p.click('#btnEdges');
  await p.click('#btnWire');
  await p.waitForTimeout(300);
  const wireOn = await p.evaluate(() => {
    const g = THREE; // 全局存在性
    return document.getElementById('btnWire').classList.contains('on');
  });
  check('线框模式可切换', wireOn);
  await p.click('#btnWire');
  await p.click('#btnGrid');
  await p.waitForTimeout(200);
  await p.keyboard.press('f');
  await p.waitForTimeout(300);
  check('交互后仍无 JS 错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5).join(' | '));
  await p.screenshot({ path: SHOT.replace('.png', '_wire.png') });

  console.log(fails === 0 ? 'ALL-PASS' : 'HAS-FAILURES:' + fails);
  await b.close();
  process.exit(fails === 0 ? 0 : 1);
})().catch(e => { console.error('E2E-ERR:', e.message); process.exit(1); });
