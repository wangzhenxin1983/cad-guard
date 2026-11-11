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

  const display = await page.evaluate(() => {
    const model = {
      header: {}, layers: { '0': { color: 7, flags: 0, linetype: 'CONTINUOUS' } },
      dimstyles: { STANDARD: { lineColor: 0, extColor: 0, textColor: 0 }, 'ISO-25': { lineColor: 0, extColor: 0, textColor: 6 } },
      blocks: { DATUM: [
        { type: 'TEXT', groups: [[1, 'B'], [10, 0], [20, 0], [40, 2.5]] },
        { type: 'LWPOLYLINE', groups: [[70, 1], [10, -2], [20, -2], [10, 2], [20, -2], [10, 2], [20, 2], [10, -2], [20, 2]] },
      ] },
      entities: [ { type: 'DIMENSION', groups: [[0, 'DIMENSION'], [8, '0'], [3, 'ISO-25']] } ],
    };
    const hatch = { type: 'HATCH', groups: [[0, 'HATCH'], [2, 'ANSI31'], [70, 0], [91, 1], [92, 1], [72, 1], [93, 4], [10, 0], [20, 0], [42, 0], [10, 10], [20, 0], [42, 0], [10, 10], [20, 10], [42, 0], [10, 0], [20, 10], [42, 0]] };
    const solidHatch = { type: 'HATCH', groups: [[0, 'HATCH'], [2, 'SOLID'], [70, 1], [91, 1], [92, 3], [72, 0], [73, 1], [93, 4], [10, 0], [20, 0], [10, 4], [20, 0], [10, 4], [20, 4], [10, 0], [20, 4]] };
    const tol = { type: 'TOLERANCE', groups: [[0, 'TOLERANCE'], [8, '0'], [3, 'STANDARD'], [10, 0], [20, 0], [11, 1], [21, 0], [1, '{\\Fgdt;j}%%v{\\Fgdt;n}0.1%%v%%vA']] };
    const datum = { type: 'INSERT', groups: [[0, 'INSERT'], [2, 'DATUM'], [10, 0], [20, 0], [8, '基准']] };
    const oldH = state.showHatch, oldG = state.showGdt;
    const defaults = { hatch: oldH, gdt: oldG };
    state.showHatch = false; state.showGdt = false;
    const hidden = [hatch, tol, datum].map(e => drawablesForEnt(e, model).length);
    state.showHatch = true; state.showGdt = true;
    const shown = [hatch, tol, datum].map(e => drawablesForEnt(e, model).length);
    const hatchDraw = drawablesForEnt(hatch, model)[0];
    const solidDraw = drawablesForEnt(solidHatch, model)[0];
    const hatchInfo = { verts: hatchDraw ? hatchDraw.rings[0].length : 0, pattern: hatchDraw ? hatchDraw.hatchPattern : '', solid: hatchDraw ? hatchDraw.hatchSolid : null, solidFill: solidDraw ? solidDraw.hatchSolid : null };
    const tolDraw = drawablesForEnt(tol, model)[0];
    const tolInfo = { symCode: tolDraw && tolDraw.fcf ? tolDraw.fcf.symCode : '', textColor: tolDraw && tolDraw.fcf ? tolDraw.fcf.textColor : '', height: tolDraw ? tolDraw.height : 0, hasVector: typeof drawGdtVector === 'function' };
    state.showHatch = oldH; state.showGdt = oldG;
    refreshDisplayButtons();
    return { defaults, hidden, shown, hatchInfo, tolInfo };
  });
  check('剖面线默认显示', display.defaults.hatch === true && display.shown[0] > 0, JSON.stringify(display));
  check('HATCH 凸度组解析与 SOLID 区分正确', display.hatchInfo.verts >= 4 && display.hatchInfo.pattern === 'ANSI31' && display.hatchInfo.solid === false && display.hatchInfo.solidFill === true, JSON.stringify(display.hatchInfo));
  check('形位公差保留原始符号编码并启用矢量绘制', display.tolInfo.symCode === 'j' && display.tolInfo.hasVector === true, JSON.stringify(display.tolInfo));
  check('形位公差文字继承 DIMCLRT 且框格按图纸高度缩放', display.tolInfo.textColor === '#ff00ff' && display.tolInfo.height >= 2.5, JSON.stringify(display.tolInfo));
  check('形位公差框格默认显示', display.defaults.gdt === true && display.shown[1] > 0, JSON.stringify(display));
  check('基准符号默认显示', display.defaults.gdt === true && display.shown[2] > 0, JSON.stringify(display));
  check('显示控制按钮存在且默认激活', await page.evaluate(() => !!document.getElementById('btnHatchVis') && !!document.getElementById('btnGdtVis') && state.showHatch && state.showGdt && document.getElementById('btnHatchVis').classList.contains('active') && document.getElementById('btnGdtVis').classList.contains('active')));
  await page.click('#btnHatchVis');
  const hatchOff = await page.evaluate(() => !state.showHatch && !document.getElementById('btnHatchVis').classList.contains('active'));
  await page.click('#btnHatchVis');
  await page.click('#btnGdtVis');
  const gdtOff = await page.evaluate(() => !state.showGdt && !document.getElementById('btnGdtVis').classList.contains('active'));
  await page.click('#btnGdtVis');
  check('显示控制按钮可切换隐藏/显示', hatchOff && gdtOff, JSON.stringify({ hatchOff, gdtOff }));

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
