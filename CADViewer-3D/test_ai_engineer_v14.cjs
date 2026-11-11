'use strict';
// AI 工程助手回归：默认入口、审图上下文、工艺边界、技术要求文字范围、Beta 生成切换
const { resolvePlaywright, resolveEdge, pageUrl, fixture } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
const DXF = fixture('minimal.dxf');
let pass = 0, fail = 0;
function chk(name, ok, extra){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + String(extra).slice(0, 240) : '')); ok ? pass++ : fail++; }
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
function body(content){ return JSON.stringify({ id:'mock', object:'chat.completion', choices:[{ index:0, message:{ role:'assistant', content }, finish_reason:'stop' }], usage:{ total_tokens:1 } }); }

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/chat/completions', route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    try { requests.push(JSON.parse(req.postData() || '{}')); } catch (_e) { requests.push({}); }
    return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: body('=== 已确认事实 ===\n当前问题需要人工复核。\n\n=== 修改建议 ===\n1. 按规则逐项确认。') });
  });
  await page.goto(PAGE, { waitUntil: 'load' });
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('cad3d_ai_')) localStorage.removeItem(k); });
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(500);

  chk('工具栏入口已改为 AI 工程助手', /AI 工程助手/.test(await page.textContent('#btnAI')));
  await page.click('#btnAI');
  chk('默认进入工程助手', await page.evaluate(() => window.CADAI.mode === 'assist'));
  chk('工程助手快捷任务完整', await page.evaluate(() => ['aiTaskExplain','aiTaskDesign','aiTaskProcess','aiTaskList','aiTaskRequirements','aiTaskCustom'].every(id => !!document.getElementById(id))));
  chk('参数化草图与 3D 生成标记 Beta', await page.evaluate(() => /Beta/.test(document.getElementById('aiMode2d').textContent) && /Beta/.test(document.getElementById('aiMode3d').textContent)));

  await page.fill('#aiBase', 'https://mock.local/v1');
  await page.fill('#aiModel', 'engineer-mock');
  await page.evaluate(() => { const el = document.getElementById('aiBase'); el.onchange(new Event('change')); const m = document.getElementById('aiModel'); m.onchange(new Event('change')); });
  await page.check('#aiConsent');
  await page.setInputFiles('#fileInput', DXF);
  await page.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, null, { timeout: 30000 });
  await page.evaluate(() => window.CADReview.setProcesses(['cnc','sheet']));

  await page.click('#aiTaskExplain');
  await page.waitForFunction(() => /已生成/.test(document.getElementById('aiStatus').textContent), null, { timeout: 20000 });
  const first = requests[requests.length - 1];
  const firstUser = JSON.parse(first.messages[1].content);
  chk('解释问题使用工程助手系统提示词', /资深机械设计/.test(first.messages[0].content));
  chk('默认上下文包含审图命中摘要', Array.isArray(firstUser.reviewIssues) && firstUser.reviewIssues.length > 0, 'issues=' + (firstUser.reviewIssues || []).length);
  chk('工艺上下文只来自用户明确选择', firstUser.processes.includes('cnc') && firstUser.processes.includes('sheet'), JSON.stringify(firstUser.processes));
  chk('普通任务不发送可读文字正文', Array.isArray(firstUser.readableTexts) && firstUser.readableTexts.length === 0);
  chk('上下文版本为证据链 v2', firstUser.evidenceSchemaVersion === 2, firstUser.evidenceSchemaVersion);
  chk('问题包含 IssueId/RuleId/标准依据', !!firstUser.reviewIssues[0].issueId && !!firstUser.reviewIssues[0].ruleId && 'standardReference' in firstUser.reviewIssues[0], JSON.stringify(firstUser.reviewIssues[0]));
  chk('问题包含工艺范围和整改状态', Array.isArray(firstUser.reviewIssues[0].processScope) && !!firstUser.reviewIssues[0].disposition, JSON.stringify(firstUser.reviewIssues[0]));
  chk('建议结果展示在工程助手区域', await page.evaluate(() => document.getElementById('aiAdviceWrap').classList.contains('show') && document.getElementById('aiAdvice').textContent.length > 10));

  await page.click('#aiTaskRequirements');
  await page.waitForFunction(() => document.getElementById('aiAdviceTitle').textContent.includes('解析技术要求'), null, { timeout: 20000 });
  const reqTask = requests[requests.length - 1];
  const reqUser = JSON.parse(reqTask.messages[1].content);
  chk('技术要求解析包含可读文字数组', Array.isArray(reqUser.readableTexts));
  chk('技术要求解析明确 200 条文字上限', /200/.test(reqUser.privacy), reqUser.privacy);
  chk('技术要求上下文含结构化字段', Array.isArray(reqUser.structuredFields), typeof reqUser.structuredFields);
  chk('技术要求上下文含分条结果', reqUser.techReqSections && Array.isArray(reqUser.techReqSections.items), JSON.stringify(reqUser.techReqSections));

  await page.evaluate(() => window.CADReview.setProcesses([]));
  const noProc = await page.evaluate(() => window.CADAI._test.buildEngineeringContext('process'));
  chk('未选择工艺时不推断加工方式', noProc.processes.length === 0 && /未选择加工工艺/.test(noProc.processSummary), noProc.processSummary);

  await page.click('#aiTaskCustom');
  await page.fill('#aiPrompt', '这个零件的关键尺寸应该如何复核？');
  await page.click('#aiGen');
  await page.waitForFunction(() => /已生成/.test(document.getElementById('aiStatus').textContent) && document.getElementById('aiAdviceTitle').textContent.includes('自定义'), null, { timeout: 20000 });
  const custom = JSON.parse(requests[requests.length - 1].messages[1].content);
  chk('自定义工程问题进入请求上下文', custom.question === '这个零件的关键尺寸应该如何复核？', custom.question);

  await page.evaluate(() => window.CADAI.setMode('2d'));
  chk('草图生成 Beta 保留原功能入口', await page.evaluate(() => window.CADAI.mode === '2d' && document.getElementById('aiGeometryHelp').style.display !== 'none' && document.getElementById('aiGen').textContent === '生成草图'));
  await page.evaluate(() => window.CADAI.setMode('3d'));
  chk('3D 生成 Beta 保留原功能入口', await page.evaluate(() => window.CADAI.mode === '3d' && document.getElementById('aiGen').textContent === '生成模型'));
  chk('页面运行无 JS 错误', errors.length === 0, errors.join(' || '));

  await browser.close();
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(2); });
