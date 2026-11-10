'use strict';
const fs = require('fs');
const path = require('path');
const { resolvePlaywright, resolveEdge, pageUrl, sample, fixture } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
let pass = 0, fail = 0;
function check(name, ok, extra){
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : ''));
  ok ? pass++ : fail++;
}
(async()=>{
  const browser = await chromium.launch({ executablePath: resolveEdge(), headless: true, args: ['--allow-file-access-from-files'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  await page.goto(pageUrl(), { waitUntil: 'load' });
  await page.waitForTimeout(500);
  check('页面加载无 JS 错误', errors.length === 0, errors.slice(0, 2).join('; '));
  const meta = await page.evaluate(() => ({
    version: document.querySelector('meta[name="cad-viewer-version"]')?.content || '',
    has3D: !!window.CAD3D,
    hasAI: !!window.CADAI,
    hasReview: !!window.CADReview,
    reviewRules: window.CADReview ? Object.keys(CADReview._rules || {}).length : 0,
    title: document.title
  }));
  check('版本元数据存在', !!meta.version, meta.version);
  check('3D 模块注入', meta.has3D);
  check('AI 模块注入', meta.hasAI);
  check('审图模块注入', meta.hasReview);
  check('审图规则数量', meta.reviewRules >= 70, String(meta.reviewRules));
  check('主工具栏提供 3D 视图入口', await page.locator('#btn3D').count() === 1);

  const sizeGuard = await page.evaluate(async () => {
    let called = false;
    await CAD3D.open({ name: 'huge.stl', size: 300 * 1024 * 1024, arrayBuffer(){ called = true; return new ArrayBuffer(0); } });
    return { called, message: document.getElementById('c3dToast').textContent };
  });
  check('3D 超大文件读取前拦截', !sizeGuard.called && /文件过大/.test(sizeGuard.message), JSON.stringify(sizeGuard));

  await page.setInputFiles('#fileInput', fixture('minimal.dxf'));
  await page.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length >= 4, { timeout: 15000 });
  const dxf = await page.evaluate(() => ({ drawables: state.drawables.length, entities: state.model.entities.length, type: state.model.entities[0]?.type }));
  check('最小 DXF 可加载', dxf.drawables >= 4 && dxf.entities >= 4, JSON.stringify(dxf));

  const step = sample('cube.stp');
  if (fs.existsSync(step)) {
    await page.setInputFiles('#fileInput', step);
    await page.waitForFunction(() => window.CAD3D && CAD3D.isActive() && CAD3D.debug().meshes > 0, { timeout: 120000 });
    const d3 = await page.evaluate(() => CAD3D.debug());
    check('STEP 样例可加载', d3.meshes > 0 && d3.tris > 0, JSON.stringify(d3));
    await page.click('[data-act="measure"]');
    const canvasBox = await page.locator('#c3dGl').boundingBox();
    await page.mouse.click(canvasBox.x + canvasBox.width * 0.50, canvasBox.y + canvasBox.height * 0.50);
    await page.mouse.click(canvasBox.x + canvasBox.width * 0.58, canvasBox.y + canvasBox.height * 0.50);
    await page.waitForTimeout(200);
    const measured = await page.evaluate(() => ({ dbg: CAD3D.debug(), toast: document.getElementById('c3dToast').textContent }));
    check('3D 两点测量可生成标记', measured.dbg.measureMode && measured.dbg.measureItems >= 3 && /测量距离/.test(measured.toast), JSON.stringify({ items: measured.dbg.measureItems, toast: measured.toast }));
    await page.evaluate(() => CAD3D.clearMeasurements());
    check('3D 测量标记可清空', await page.evaluate(() => CAD3D.debug().measureItems === 0));
    await page.click('[data-act="measure"]');
    await page.click('[data-act="back"]');
    check('3D 返回 2D 正常', await page.evaluate(() => !CAD3D.isActive()));
    await page.click('#btn3D');
    await page.waitForFunction(() => CAD3D.isActive(), { timeout: 15000 });
    check('2D 可切回现有 3D 模型', await page.evaluate(() => CAD3D.debug().meshes > 0));
    const view = await page.evaluate(() => { CAD3D.setView('front'); return { hasApi: typeof CAD3D.setView === 'function', current: document.getElementById('c3dViewSel').value }; });
    check('标准视图功能可用', view.hasApi && view.current === 'front', JSON.stringify(view));
    await page.click('[data-act="back"]');
  } else {
    check('STEP 样例存在', false, step);
  }
  check('整个流程无 JS 错误', errors.length === 0, errors.slice(0, 3).join('; '));
  await browser.close();
  console.log('SUMMARY | PASS=' + pass + ' FAIL=' + fail);
  if (fail) process.exitCode = 1;
})().catch(e => { console.error('FATAL | ' + (e && e.stack || e)); process.exit(1); });
