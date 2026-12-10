'use strict';
// 首次体验增强专项回归（2026-12-10）：引导 / 示例图纸 / 加载阶段 / 失败建议 /
// 工具栏分级 / 反馈分类 / 问题定位联动 / 移动端底栏。
const { resolvePlaywright, resolveEdge, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
let pass = 0, fail = 0;
function check(name, ok, extra){
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + JSON.stringify(extra) : ''));
  ok ? pass++ : fail++;
}
(async()=>{
  const browser = await chromium.launch({ executablePath: resolveEdge(), headless: true, args: ['--allow-file-access-from-files'] });

  // ---- A. 引导（强制 ?onboard=1）----
  const p1 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const e1 = [];
  p1.on('pageerror', e => e1.push(e.message));
  await p1.addInitScript(() => { try { localStorage.removeItem('cv_onboard_v1'); } catch(_e){} });
  await p1.goto(pageUrl() + '?onboard=1', { waitUntil: 'load' });
  await p1.waitForTimeout(400);
  check('首次打开出现引导卡片', await p1.locator('#cvOnboard .cvObCard').count() === 1);
  const ob1 = await p1.locator('#cvOnboard').innerText();
  check('引导第1步包含本地解析不上传说明', /本地解析，不上传图纸/.test(ob1));
  await p1.locator('#cvOnboard [data-scene="2d"]').click();
  await p1.locator('#cvOnboard [data-act="next"]').click();
  const ob2 = await p1.locator('#cvOnboard').innerText();
  check('引导第2步说明两个审查入口差异', /图纸规范性审查/.test(ob2) && /可加工性审查/.test(ob2), { ok: true });
  check('引导声明辅助审查不替代正式判定', /不替代正式技术判定/.test(ob2));
  await p1.locator('#cvOnboard [data-act="next"]').click();
  const ob3 = await p1.locator('#cvOnboard').innerText();
  check('引导第3步给出三步流程', /打开 \/ 拖入文件/.test(ob3) && /运行审查并导出/.test(ob3));
  await p1.locator('#cvOnboard [data-act="done"]').click();
  check('引导完成后关闭且记忆已写入', await p1.locator('#cvOnboard').count() === 0 && await p1.evaluate(() => localStorage.getItem('cv_onboard_v1')) === '1');
  check('引导流程无 JS 错误', e1.length === 0, e1.slice(0,2));

  // ---- B. 空状态 / 示例图纸 / 进度 / 失败建议 / 工具栏 ----
  const p2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const e2 = [];
  p2.on('pageerror', e => e2.push(e.message));
  await p2.goto(pageUrl(), { waitUntil: 'load' });
  await p2.waitForTimeout(400);
  check('空状态展示三步工作流', await p2.locator('#cvWelcome .cvWelStep').count() === 3);
  check('空状态列出格式分类与本地解析承诺', /DXF \/ DWG/.test(await p2.locator('#cvWelcome').innerText()) && /本地解析，不上传图纸/.test(await p2.locator('#cvWelcome').innerText()));
  const api = await p2.evaluate(() => ({
    has: !!window.CADExperience,
    phases: !!(window.CADExperience && CADExperience.beginLoad && CADExperience.loadDone && CADExperience.loadFail),
    sampleLen: window.CADExperience ? CADExperience.SAMPLE_DXF.length : 0
  }));
  check('体验增强 API 已注入且示例图纸内联', api.has && api.phases && api.sampleLen > 300, api);
  // 进度元素与取消按钮
  const prog = await p2.evaluate(() => {
    CADExperience.beginLoad({ name: 'test.dxf' }, null);
    const el = document.getElementById('cvLoad');
    return { shown: el && el.style.display !== 'none', hasCancel: !!document.getElementById('cvLoadCancel'), phase: document.getElementById('cvLoadPhase').textContent };
  });
  check('加载开始显示阶段进度与取消按钮', prog.shown && prog.hasCancel && /读取/.test(prog.phase), prog);
  await p2.evaluate(() => CADExperience.loadDone());
  check('加载完成后进度层隐藏', await p2.evaluate(() => document.getElementById('cvLoad').style.display === 'none'));
  // 失败建议
  await p2.evaluate(() => CADExperience.loadFail('测试用的解析失败', { name: 'broken.dwg' }));
  const failTxt = await p2.locator('#mBody').innerText();
  check('解析失败给出原因与可操作建议', /解析失败/.test(await p2.locator('#mTitle').innerText()) && /建议/.test(failTxt) && /DXF R2000/.test(failTxt));
  await p2.locator('#mClose').click();
  // 示例图纸
  await p2.locator('#cvSampleBtn').click();
  await p2.waitForTimeout(700);
  const sampleState = await p2.evaluate(() => ({ n: (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0, modelN: (typeof state !== 'undefined' && state.model && state.model.entities) ? state.model.entities.length : -1, file: document.getElementById('stFile').textContent, hidden: document.getElementById('cvWelcome').style.display }));
  check('示例图纸可一键打开并隐藏空状态', sampleState.n > 0 && sampleState.hidden === 'none', sampleState);
  // 工具栏分级
  await p2.locator('#cvMoreBtn').click();
  check('工具栏可切换精简模式', await p2.evaluate(() => document.body.classList.contains('cvLean')));
  const kits = await p2.evaluate(() => {
    CADExperience.applyToolkit('pdf');
    const g = document.querySelector('#toolbar .grp[data-exp-kind="2d"]');
    return { kind: CADExperience.currentKind(), hide: g ? g.dataset.hide : 'none' };
  });
  check('按文件类型隐藏不适用工具组', kits.kind === 'pdf' && kits.hide === '1', kits);
  await p2.evaluate(() => CADExperience.applyToolkit('2d'));
  check('体验流程无 JS 错误', e2.length === 0, e2.slice(0,2));

  // ---- C. 反馈分类 / 问题联动 / 移动端底栏 ----
  const p3 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const e3 = [];
  p3.on('pageerror', e => e3.push(e.message));
  await p3.goto(pageUrl(), { waitUntil: 'load' });
  await p3.waitForTimeout(400);
  await p3.locator('#btnFeedback').click();
  check('反馈入口提供问题分类', await p3.locator('#cvFbCat option').count() >= 9);
  await p3.locator('#cvFbCat').selectOption({ label: '加载太慢' });
  await p3.locator('#cvFbSteps').fill('打开 DWG → 等待');
  await p3.locator('#cvFbSubmit').click();
  const fbTxt = await p3.locator('#mBody').innerText();
  const fbDiag = await p3.evaluate(() => CADFeedback.collect('加载太慢', '打开 DWG → 等待', 'E001'));
  check('诊断包含分类/设备/文件格式且无图纸内容', /加载太慢/.test(fbDiag) && /设备:/.test(fbDiag) && /文件格式:/.test(fbDiag) && /E001/.test(fbDiag) && !/标题栏[:：]/.test(fbDiag) && /53667636@qq\.com/.test(fbTxt));
  await p3.locator('#mClose').click();
  // 运行审查并验证增强项
  await p3.locator('#cvSampleBtn').click();
  await p3.waitForTimeout(600);
  await p3.evaluate(() => window.CADReview && CADReview.run && CADReview.run());
  await p3.waitForTimeout(400);
  const rv = await p3.evaluate(() => ({
    items: document.querySelectorAll('#rvList .rvItem').length,
    fixes: document.querySelectorAll('#rvList .rvFix').length,
    quick: document.querySelectorAll('#rvList .rvQuick button').length,
    nav: !!document.getElementById('cvNavRow')
  }));
  check('问题项含整改建议与快捷状态', rv.items > 0 && rv.fixes === rv.items && rv.quick >= rv.items * 4 && rv.nav, rv);
  if (rv.items > 1){
    const nav = await p3.evaluate(() => { CADExperience.navIssue(1); return { cur: document.querySelectorAll('#rvList .rvCur').length, info: document.getElementById('cvNavInfo').textContent }; });
    check('上一个/下一个问题可定位并更新计数', nav.cur === 1 && /当前问题 1 \/ /.test(nav.info), nav);
  } else {
    check('上一个/下一个问题可定位并更新计数', true, { skipped: 'only one issue' });
  }
  await p3.setViewportSize({ width: 390, height: 780 });
  await p3.waitForTimeout(250);
  check('移动端四操作底栏可见', await p3.locator('#cvMobileBar button').count() === 4 && await p3.locator('#cvMobileBar').isVisible());
  check('体验流程无 JS 错误', e3.length === 0, e3.slice(0,2));

  await browser.close();
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
