'use strict';
// P0 修复专项回归（2026-12-10）：加载定时器竞态 / 3D 异步等待 / 拖放生命周期 / 反馈脱敏。
const { resolvePlaywright, resolveEdge, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
let pass = 0, fail = 0;
function check(name, ok, extra){
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + JSON.stringify(extra) : ''));
  ok ? pass++ : fail++;
}
(async()=>{
  const browser = await chromium.launch({ executablePath: resolveEdge(), headless: true, args: ['--allow-file-access-from-files'] });

  // ---- A. 脱敏（URL 参数 / 文件名 / 路径 / 图面文字）----
  const p1 = await browser.newPage();
  const e1 = [];
  p1.on('pageerror', e => e1.push(e.message));
  await p1.goto(pageUrl() + '?sharecode=SECRET_SHARE_123&token=SECRET_TOKEN', { waitUntil: 'load' });
  await p1.waitForTimeout(300);
  await p1.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'ParseError: C:\\secret\\机密图纸.dwg 标题栏客户A 的标注异常' }));
  });
  const d1 = await p1.evaluate(() => CADFeedback.collect('加载太慢', '打开 订单图纸.step 客户B', 'ERR-77'));
  check('反馈不含分享码/token 查询参数', !/SECRET_SHARE_123|SECRET_TOKEN|sharecode=/.test(d1) && /页面: file:\/\/[^?]*\s/.test(d1), { hit: /SECRET/.test(d1) });
  check('反馈不含文件路径与文件名', !/C:\\secret|机密图纸\.dwg|订单图纸\.step/.test(d1) && /\[文件名\]/.test(d1));
  const errPart = d1.split('最近报错')[1] || '';
  check('反馈报错仅保留错误类型', !/客户A|标题栏/.test(errPart) && /ParseError:/.test(errPart) && /\[详情已省略\]/.test(errPart));
  check('反馈保留分类/错误代码', /加载太慢/.test(d1) && /ERR-77/.test(d1));
  check('脱敏流程无 JS 错误', e1.length === 0, e1.slice(0,2));

  // ---- B. 加载序号防竞态 ----
  const p2 = await browser.newPage();
  const e2 = [];
  p2.on('pageerror', e => e2.push(e.message));
  await p2.goto(pageUrl(), { waitUntil: 'load' });
  await p2.waitForTimeout(300);
  const seqRes = await p2.evaluate(() => {
    CADExperience.beginLoad({ name: 'old.dxf' });
    const s2 = CADExperience.beginLoad({ name: 'new.dxf' });
    const el = document.getElementById('cvLoad');
    CADExperience.loadDone(1);  // 模拟旧加载的迟到完成信号
    const afterOld = el.style.display !== 'none';
    CADExperience.loadDone(s2); // 当前加载完成
    return { s2, afterOld, afterNew: el.style.display === 'none' };
  });
  check('旧加载的完成信号不关闭当前进度', seqRes.s2 > 1 && seqRes.afterOld && seqRes.afterNew, seqRes);
  // 旧阶段定时器不改动当前进度（3s 后标题应指向最后一次加载）
  await p2.evaluate(() => { CADExperience.beginLoad({ name: 'final.dxf' }); });
  await p2.waitForTimeout(3300);
  const title = await p2.evaluate(() => document.getElementById('cvLoadTitle').textContent);
  check('旧定时器不改写当前加载标题', /final\.dxf/.test(title) && !/old\.dxf|new\.dxf/.test(title), { title });
  await p2.evaluate(() => CADExperience.loadDone());
  // 抽屉文案与交互一致（先加载图纸，确保审查侧栏确实创建）
  await p2.locator('#cvSampleBtn').click();
  await p2.waitForTimeout(600);
  await p2.evaluate(() => window.CADReview && CADReview.run && CADReview.run());
  await p2.waitForTimeout(300);
  const handle = await p2.evaluate(() => document.getElementById('cvDrawerHandle') && document.getElementById('cvDrawerHandle').textContent);
  check('抽屉把手文案为点击展开/收起', !!handle && /点击展开 \/ 收起/.test(handle) && !/拖动/.test(handle), { handle });
  check('竞态流程无 JS 错误', e2.length === 0, e2.slice(0,2));

  // ---- C. 拖放与文件选择共用生命周期（含大小限制）----
  const p3 = await browser.newPage();
  const e3 = [];
  p3.on('pageerror', e => e3.push(e.message));
  await p3.goto(pageUrl(), { waitUntil: 'load' });
  await p3.waitForTimeout(300);
  const dropRes = await p3.evaluate(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File([CADExperience.SAMPLE_DXF], 'drop-sample.dxf', { type: 'application/dxf' }));
    const stage = document.getElementById('stage');
    stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const shown = document.getElementById('cvLoad') && document.getElementById('cvLoad').style.display !== 'none';
    await new Promise(r => setTimeout(r, 600));
    return {
      shown,
      hidden: document.getElementById('cvLoad').style.display === 'none',
      n: (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0,
      file: document.getElementById('stFile').textContent
    };
  });
  check('拖放文件启动阶段进度并在完成后关闭', dropRes.shown && dropRes.hidden && dropRes.n > 0 && /drop-sample\.dxf/.test(dropRes.file), dropRes);
  // 拖放超大文件应被大小拦截（与文件选择入口一致）
  // 文件选择与拖放共用 window.CADFileEntry；直接调用它验证 250MB 硬限制确实生效
  const guard = await p3.evaluate(async () => {
    const hasApi = typeof window.CADFileEntry;
    await window.CADFileEntry({ name: 'huge.dxf', size: 300 * 1024 * 1024 });
    return { title: document.getElementById('mTitle').textContent, shown: document.getElementById('modal').classList.contains('show'), hasApi };
  });
  check('拖放入口复用文件选择的大小限制', /文件过大/.test(guard.title), guard);
  check('拖放流程无 JS 错误', e3.length === 0, e3.slice(0,2));

  // ---- D. localStorage 异常兜底 ----
  const p4 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const e4 = [];
  p4.on('pageerror', e => e4.push(e.message));
  await p4.addInitScript(() => {
    try { Storage.prototype.setItem = function(){ throw new Error('storage blocked'); }; } catch(_e){}
  });
  await p4.goto(pageUrl() + '?onboard=1', { waitUntil: 'load' });
  await p4.waitForTimeout(400);
  check('localStorage 不可用时页面与引导仍正常启动', await p4.locator('#cvOnboard').count() === 1 && e4.length === 0, e4.slice(0,2));

  await browser.close();
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
