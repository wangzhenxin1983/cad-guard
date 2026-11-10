// 探针：STEP 分流后 3D 内部状态
const { resolvePlaywright, resolveEdge, pageUrl, sample } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
const STEP = process.env.CAD_TEST_STEP || sample('cube.stp');
(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForTimeout(800);
  await p.setInputFiles('#fileInput', STEP);
  for (let i = 0; i < 8; i++){
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => ({
      hasCAD3D: !!window.CAD3D,
      ovDisplay: document.getElementById('c3dOverlay') ? document.getElementById('c3dOverlay').style.display : 'NO-OVERLAY',
      dbg: window.CAD3D ? CAD3D.debug() : null,
      loadText: document.getElementById('c3dLoadText') ? document.getElementById('c3dLoadText').textContent : null,
      loadShow: document.getElementById('c3dLoading') ? document.getElementById('c3dLoading').style.display : null,
      toast: document.getElementById('c3dToast') ? document.getElementById('c3dToast').textContent : null,
      glW: document.getElementById('c3dGl') ? document.getElementById('c3dGl').width : null,
    }));
    console.log(i, JSON.stringify(st));
    if (st.dbg && st.dbg.meshes > 0) break;
  }
  console.log('ERRORS:', errors.slice(0, 6).join(' | ') || 'none');
  await b.close();
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
