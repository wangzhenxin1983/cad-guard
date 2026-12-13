'use strict';
// 第二阶段专项：制造上下文向导 / 工艺必选门禁 / D1～D5 难度 / 相对成本指数 / 会话与报告
// 运行：node test_mfg_assessment.cjs（需先 npm run build）
const { resolvePlaywright, resolveEdge, pageUrl, fixture, sample } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
let pass = 0, fail = 0;
const chk = (n, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (extra != null && extra !== '' ? ' | ' + String(extra).slice(0, 260) : ''));
  ok ? pass++ : fail++;
};

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1360, height: 900 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('dialog', d => d.dismiss());
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForFunction(() => window.CADManufacturingContext && window.CADReviewDifficulty &&
    window.CADReviewEconomics && window.CADReview && window.CADReviewSession, null, { timeout: 30000 });

  // ---------- A. 模块与常量 ----------
  const meta = await p.evaluate(() => {
    const C = window.CADManufacturingContext, D = window.CADReviewDifficulty, E = window.CADReviewEconomics;
    C.reset(); window.CADReviewSession.clearAll();
    return {
      procIds: C.PROCESSES.map(x => x.id).join(','), batchIds: C.BATCHES.map(x => x.id).join(','),
      weights: D.DIMENSIONS.reduce((s, x) => s + x.weight, 0),
      dimCount: D.DIMENSIONS.length, compCount: E.COMPONENTS.length,
      defaultProcess: C.load().process, version: window.CADReview.version,
      reviewProcs: window.CADReview.getProcesses().length,
    };
  });
  chk('三个第二阶段模块已注入', !!meta.version && meta.dimCount === 7, 'CADReview v' + meta.version);
  chk('加工方式提供 5 类且与审图工艺口径一致', meta.procIds === 'cnc,sheet,laser,print,mold', meta.procIds);
  chk('批量提供 4 档', meta.batchIds === 'single,small,medium,large', meta.batchIds);
  chk('难度 7 维权重合计 1', Math.abs(meta.weights - 1) < 1e-9, String(meta.weights));
  chk('成本构成 7 项', meta.compCount === 7, String(meta.compCount));
  chk('默认制造上下文为空（不自动猜测工艺）', meta.defaultProcess === '', meta.defaultProcess);

  // ---------- B. 门禁（未选择加工方式时不可运行） ----------
  const gate = await p.evaluate(() => {
    const C = window.CADManufacturingContext, CR = window.CADReview, S = window.CADReviewSession;
    const v0 = C.validate(C.load());
    const v1 = C.validate(C.normalize({ process: 'cnc', material: '', batchSize: '' }));
    const before = S.list().length;
    const r0 = CR.run({ module: 'manufacturability' });
    const gateEl = document.getElementById('rvMfgGate');
    return {
      v0: v0.valid, msg0: v0.message, v1: v1.valid, msg1: v1.message,
      ret: r0, gateText: gateEl ? gateEl.textContent : '', gateShown: gateEl ? gateEl.style.display : '',
      formShown: (document.getElementById('rvMfgForm') || {}).style ? document.getElementById('rvMfgForm').style.display : '',
      sessionsBefore: before, sessionsAfter: S.list().length,
      assessment: CR.getAssessment(), ctxProcess: C.load().process,
    };
  });
  chk('空上下文校验不通过且提示「请先确认加工方式」', gate.v0 === false && gate.msg0.includes('请先确认加工方式'), gate.msg0);
  chk('只选工艺、缺材料与批量仍不放行', gate.v1 === false && gate.msg1.includes('材料'), gate.msg1);
  chk('未确认时可加工性审查返回 null（不运行）', gate.ret === null, String(gate.ret));
  chk('未确认时明确显示门禁提示', gate.gateShown === 'block' && gate.gateText.includes('请先确认加工方式'), gate.gateText);
  chk('门禁自动展开制造上下文向导', gate.formShown === 'block', gate.formShown);
  chk('门禁不写入审查会话', gate.sessionsBefore === gate.sessionsAfter, gate.sessionsBefore + ' → ' + gate.sessionsAfter);
  chk('门禁不产生难度/成本结论', gate.assessment === null, String(gate.assessment));
  chk('门禁不会自动猜测加工方式', gate.ctxProcess === '', gate.ctxProcess);

  // ---------- C. 上下文向导与清洗 ----------
  const ui = await p.evaluate(() => ({
    cfg: !!document.getElementById('rvMfgCfg'),
    process: !!document.getElementById('rvCtxProcess'),
    material: !!document.getElementById('rvCtxMaterial'),
    batch: !!document.getElementById('rvCtxBatch'),
    rates: !!document.getElementById('rvCtxRateTooling'),
    requiredMarks: document.querySelectorAll('.rvCtxReq').length,
    assessBtn: !!document.getElementById('rvExpAsm'),
  }));
  chk('侧栏提供制造上下文配置入口与必填标记', ui.cfg && ui.process && ui.material && ui.batch && ui.requiredMarks >= 3, JSON.stringify(ui));
  chk('向导提供 4 项可选企业费率输入', ui.rates, String(ui.rates));
  chk('侧栏提供评估 JSON 导出', ui.assessBtn);

  const clean = await p.evaluate(() => {
    const C = window.CADManufacturingContext;
    const c = C.normalize({
      process: 'NOT_A_PROCESS', material: '  A6061-T6  ', batchSize: 'wrong',
      toleranceGrade: 'it7', costParams: { materialUnitPrice: '12.5', hourlyRate: -3, setupFee: 'abc', toolingFee: 0 },
      evilField: 'should-not-exist',
    });
    const full = C.normalize({ process: 'cnc', material: 'A6061-T6', batchSize: 'small', costParams: { materialUnitPrice: 12.5 } });
    C.save({ process: 'cnc', material: 'A6061-T6', batchSize: 'small', toleranceGrade: 'IT7' });
    const saved = C.load();
    const summary = C.summary(saved);
    const reset = C.reset();
    return {
      badProc: c.process, badBatch: c.batchSize, material: c.material, tol: c.toleranceGrade,
      rate: c.costParams.materialUnitPrice, negRate: c.costParams.hourlyRate, evil: 'evilField' in c,
      fullValid: C.validate(full).valid, summary, confirmed: saved.confirmedByUser,
      savedProcess: saved.process, resetProcess: reset.process,
    };
  });
  chk('非法工艺/批量枚举被清洗为空', clean.badProc === '' && clean.badBatch === '', JSON.stringify([clean.badProc, clean.badBatch]));
  chk('材料与公差等级规范化', clean.material === 'A6061-T6' && clean.tol === 'IT7', clean.material + '/' + clean.tol);
  chk('费率只保留有限正数、未知字段被丢弃', clean.rate === 12.5 && clean.negRate === null && !clean.evil, JSON.stringify(clean));
  chk('三项必需齐全即通过校验', clean.fullValid === true);
  chk('上下文摘要含工艺/材料/批量', /CNC 加工/.test(clean.summary) && /A6061-T6/.test(clean.summary) && /小批量/.test(clean.summary), clean.summary);
  chk('保存后标记已由用户确认', clean.confirmed === true && clean.savedProcess === 'cnc');
  chk('清空恢复未确认状态', clean.resetProcess === '', clean.resetProcess);

  // ---------- C2. 向导表单对比度（原生 select 弹出层「浅底浅字」回归） ----------
  const contrast = await p.evaluate(() => {
    const lum = (rgb) => {
      const m = String(rgb).match(/[\d.]+/g);
      if (!m || m.length < 3) return 0;
      const ch = m.slice(0, 3).map(Number).map(v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a, b) => {
      const l1 = lum(a), l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const sels = Array.from(document.querySelectorAll('#rvMfgForm select'));
    const sel = document.getElementById('rvCtxProcess');
    const opt = sel && sel.querySelector('option');
    const csOpt = opt ? getComputedStyle(opt) : null;
    const lab = document.querySelector('.rvCtxRow label');
    const hint = document.getElementById('rvCtxHint');
    const inp = document.getElementById('rvCtxMaterial');
    const ph = inp ? getComputedStyle(inp, '::placeholder') : null;
    return {
      selectCount: sels.length,
      allDark: sels.length > 0 && sels.every(s => {
        const c = getComputedStyle(s);
        return c.colorScheme === 'dark' && !/rgba\(0, 0, 0, 0\)|transparent/.test(c.backgroundColor);
      }),
      optColor: csOpt ? csOpt.color : '', optBg: csOpt ? csOpt.backgroundColor : '',
      optRatio: csOpt ? ratio(csOpt.color, csOpt.backgroundColor) : 0,
      optLum: csOpt ? lum(csOpt.color) : 0, optBgLum: csOpt ? lum(csOpt.backgroundColor) : 1,
      labelLum: lab ? lum(getComputedStyle(lab).color) : 0,
      labelOpacity: lab ? Number(getComputedStyle(lab).opacity) : 0,
      hintLum: hint ? lum(getComputedStyle(hint).color) : 0,
      hintOpacity: hint ? Number(getComputedStyle(hint).opacity) : 0,
      phLum: ph ? lum(ph.color) : 0, phOpacity: ph ? Number(ph.opacity) : 0,
    };
  });
  chk('向导 5 个 select 全部启用深色原生配色且背景不透明',
    contrast.selectCount === 5 && contrast.allDark,
    JSON.stringify({ count: contrast.selectCount, allDark: contrast.allDark }));
  chk('下拉选项文字/背景对比度 >= 4.5（WCAG AA）', contrast.optRatio >= 4.5,
    contrast.optRatio.toFixed(2) + ':1 ' + contrast.optColor + ' on ' + contrast.optBg);
  chk('下拉选项为浅色文字 + 深色不透明底', contrast.optLum >= 0.6 && contrast.optBgLum <= 0.1,
    contrast.optLum.toFixed(3) + ' / ' + contrast.optBgLum.toFixed(3));
  chk('标签与底部说明文字不再被压暗', contrast.labelLum >= 0.6 && contrast.hintLum >= 0.6 &&
    contrast.labelOpacity >= 0.9 && contrast.hintOpacity >= 0.75,
    JSON.stringify({ labelLum: contrast.labelLum, labelOpacity: contrast.labelOpacity, hintLum: contrast.hintLum, hintOpacity: contrast.hintOpacity }));
  chk('输入提示文字有显式浅色且保持可辨识透明度', contrast.phLum >= 0.6 && contrast.phOpacity >= 0.6,
    contrast.phLum.toFixed(3) + ' opacity=' + contrast.phOpacity);

  // ---------- D. 难度模型（确定性 / 置信度 / 缺失不按低风险） ----------
  const diff = await p.evaluate(() => {
    const C = window.CADManufacturingContext, D = window.CADReviewDifficulty;
    const ctx = C.normalize({ process: 'cnc', material: 'A6061-T6', batchSize: 'small', toleranceGrade: 'IT7', surfaceFinish: 'Ra1.6' });
    const ev = { entityCount: 420, dimCount: 35, holeCount: 8, loopCount: 12, toleranceMentions: 9,
      itGrade: 7, minRa: 1.6, geoTagCount: 3, datumCount: 2, issueCount: 14,
      riskHits: { deepHole: 2, thinWall: 1 } };
    const a = D.evaluate(ctx, ev), a2 = D.evaluate(ctx, ev);
    const sparse = D.evaluate(C.normalize({ process: 'cnc', material: '45', batchSize: 'single' }), { entityCount: 0, riskHits: {} });
    const hard = D.evaluate(C.normalize({ process: 'cnc', material: 'TC4 钛合金', batchSize: 'small', toleranceGrade: 'IT7', surfaceFinish: 'Ra1.6' }), ev);
    const bigBatch = D.evaluate(C.normalize({ process: 'cnc', material: 'A6061-T6', batchSize: 'large', toleranceGrade: 'IT7', surfaceFinish: 'Ra1.6' }), ev);
    const dimOf = (o, k) => (o.dimensions || []).find(d => d.key === k);
    return {
      deterministic: JSON.stringify(a) === JSON.stringify(a2),
      scorable: a.scorable, level: a.level, score: a.score, confidence: a.confidence,
      allEvidence: a.dimensions.every(d => Array.isArray(d.evidence)),
      gotWeight: a.acquiredWeight, suggestions: a.suggestions.length,
      sparseScorable: sparse.scorable, sparseLevel: sparse.level, sparseScore: sparse.score,
      sparseConfidence: sparse.confidence, sparseReason: sparse.reason,
      sparseMissing: sparse.missingInputs.length,
      sparseNullRisk: dimOf(sparse, 'geometry').risk === null && dimOf(sparse, 'geometry').hasData === false,
      materialHarder: dimOf(hard, 'material').risk > dimOf(a, 'material').risk,
      batchHarder: dimOf(bigBatch, 'batch').risk > dimOf(a, 'batch').risk,
      snapshot: !!a.inputSnapshot.context && !!a.inputSnapshot.evidence && a.inputSnapshot.weights.length === 7,
    };
  });
  chk('难度模型确定性（同输入同结果）', diff.deterministic);
  chk('可评分时输出 D1～D5 等级与 0～100 分', diff.scorable && /^D[1-5]$/.test(diff.level || '') && diff.score >= 0 && diff.score <= 100, diff.level + ' / ' + diff.score);
  chk('全维度有数据时置信度 100%', diff.confidence === 1 && diff.gotWeight === 1, String(diff.confidence));
  chk('每个难度维度都带证据', diff.allEvidence);
  chk('难度结果含输入参数快照与权重', diff.snapshot);
  chk('给出降低难度的具体建议', diff.suggestions > 0, String(diff.suggestions));
  chk('信息不足时标记暂不可评分', diff.sparseScorable === false && diff.sparseReason.includes('暂不可评分'), diff.sparseReason);
  chk('不可评分时不输出等级与分数', diff.sparseLevel === null && diff.sparseScore === null);
  chk('置信度按已获取权重计算', diff.sparseConfidence > 0 && diff.sparseConfidence < 0.6, String(diff.sparseConfidence));
  chk('缺失维度列出缺失信息且风险为 null（不按 0）', diff.sparseMissing > 0 && diff.sparseNullRisk, String(diff.sparseMissing));
  chk('难加工材料提高材料维度风险', diff.materialHarder);
  chk('大批量提高稳定性维度风险', diff.batchHarder);

  // ---------- E. 经济性（相对指数 / 估算 / 批量摊销） ----------
  const econ = await p.evaluate(() => {
    const C = window.CADManufacturingContext, D = window.CADReviewDifficulty, E = window.CADReviewEconomics;
    const ev = { entityCount: 420, dimCount: 35, holeCount: 8, loopCount: 12, toleranceMentions: 9,
      itGrade: 7, minRa: 1.6, geoTagCount: 3, datumCount: 2, issueCount: 14, riskHits: { deepHole: 2 } };
    const mk = (batch, costParams) => C.normalize({ process: 'cnc', material: 'A6061-T6', batchSize: batch,
      toleranceGrade: 'IT7', surfaceFinish: 'Ra1.6', costParams });
    const ctx = mk('small', null);
    const d = D.evaluate(ctx, ev);
    const e = E.evaluate(ctx, d, ev);
    const single = E.evaluate(mk('single', null), d, ev);
    const large = E.evaluate(mk('large', null), d, ev);
    const share = (o, k) => (o.breakdown.find(x => x.key === k) || {}).percent;
    const sparseD = D.evaluate(C.normalize({ process: 'cnc', material: '45', batchSize: 'single' }), { entityCount: 0, riskHits: {} });
    const blocked = E.evaluate(ctx, sparseD, ev);
    const rated = E.evaluate(mk('small', { materialUnitPrice: 10, hourlyRate: 80, setupFee: 200, toolingFee: 5000 }), d, ev);
    return {
      scorable: e.scorable, index: e.relativeIndex, range: e.range,
      shareSum: e.breakdown.reduce((s, x) => s + x.percent, 0), drivers: e.drivers.length,
      driverPct: e.drivers.every(x => Number.isFinite(x.percent)),
      amount: e.amount, currency: e.currency, isEstimate: e.isEstimate,
      disclaimer: e.disclaimer, readiness: e.quoteReadiness,
      reductions: e.costReduction.length,
      modelVersion: e.modelVersion, snapshot: !!e.inputSnapshot.context && !!e.inputSnapshot.difficulty && Number.isFinite(e.inputSnapshot.fixedCostFactor),
      setupSingle: share(single, 'setup'), setupLarge: share(large, 'setup'),
      toolingSingle: share(single, 'tooling'), toolingLarge: share(large, 'tooling'),
      blockedScorable: blocked.scorable, blockedIndex: blocked.relativeIndex,
      ratedAmount: rated.amount, ratedCurrency: rated.currency, ratedHasRates: rated.hasRates,
      ratedReadiness: rated.quoteReadiness, missingRates: e.missingInputs.length,
    };
  });
  chk('输出 0～100 相对成本指数与区间', econ.scorable && econ.index >= 0 && econ.index <= 100 && ['low', 'baseline', 'high'].includes(econ.range), econ.index + '/' + econ.range);
  chk('成本构成占比合计 100%', econ.shareSum === 100, String(econ.shareSum));
  chk('每个成本结果列出主要驱动项', econ.drivers === 3 && econ.driverPct, String(econ.drivers));
  chk('无企业费率时只给相对指数、不输出金额', econ.amount === null && econ.currency === null && econ.missingRates > 0, JSON.stringify([econ.amount, econ.currency]));
  chk('成本明确标注估算且声明不能替代报价', econ.isEstimate === true && /估算/.test(econ.disclaimer) && /报价/.test(econ.disclaimer), econ.disclaimer);
  chk('给出降本敏感项与报价准备度', econ.reductions > 0 && /不可用于报价/.test(econ.readiness), econ.readiness);
  chk('输出成本模型版本与输入参数快照', econ.modelVersion === '1.0' && econ.snapshot);
  chk('批量变化体现固定成本摊销（装夹/工装占比下降）', econ.setupSingle > econ.setupLarge && econ.toolingSingle > econ.toolingLarge,
    'setup ' + econ.setupSingle + '→' + econ.setupLarge + ', tooling ' + econ.toolingSingle + '→' + econ.toolingLarge);
  chk('难度不可评分时不输出成本结论', econ.blockedScorable === false && econ.blockedIndex === null);
  chk('录入费率后仍不输出金额（仅提升报价准备度）', econ.ratedHasRates === true && econ.ratedAmount === null && econ.ratedCurrency === null && /正式报价/.test(econ.ratedReadiness));

  // ---------- F. 真实图纸集成 ----------
  await p.setInputFiles('#fileInput', fixture('minimal.dxf'));
  await p.waitForFunction(() => typeof state !== 'undefined' && state.drawables && state.drawables.length > 0, null, { timeout: 30000 });
  const integrated = await p.evaluate(() => {
    const CR = window.CADReview, S = window.CADReviewSession;
    S.clearAll();
    CR.setManufacturingContext({ process: 'cnc', material: 'A6061-T6', batchSize: 'small', toleranceGrade: 'IT7', surfaceFinish: 'Ra1.6' });
    const issues = CR.runManufacturing();
    const a = CR.getAssessment();
    const s = S.getCurrent();
    const csv = CR._buildCSV(issues || []);
    const report = CR._buildReportHTML(issues || [], '', '可加工性审查', a);
    return {
      ran: Array.isArray(issues), count: issues ? issues.length : -1,
      module: CR.getCurrentModule(), scope: a ? a.processScope.join(',') : '',
      modulePure: (issues || []).every(i => i.reviewModule === 'manufacturability'),
      gateHidden: document.getElementById('rvMfgGate').style.display === 'none',
      asmShown: document.getElementById('rvAssessment').style.display === 'block',
      asmText: document.getElementById('rvAssessment').textContent,
      schema: s && s.schemaVersion, sessionCtx: s && s.manufacturingContext && s.manufacturingContext.process,
      sessionDiff: !!(s && s.difficulty && s.difficulty.modelVersion),
      sessionEcon: !!(s && s.economics && s.economics.modelVersion),
      sessionProcesses: s && s.processes.join(','),
      csvModuleCol: csv.includes('"模块"'),
      reportAssessment: report.includes('可加工性评估'),
      reportEstimate: report.includes('估算'),
      reportContext: report.includes('A6061-T6'),
    };
  });
  chk('确认上下文后可加工性审查正常运行', integrated.ran, 'issues=' + integrated.count);
  chk('只运行用户确认工艺的规则范围', integrated.module === 'manufacturability' && integrated.scope === 'cnc' && integrated.sessionProcesses === 'cnc', JSON.stringify([integrated.module, integrated.scope, integrated.sessionProcesses]));
  chk('结果列表只含可加工性问题（模块完全分开）', integrated.modulePure);
  chk('门禁提示在确认后自动隐藏', integrated.gateHidden);
  chk('侧栏展示难度等级与相对成本', integrated.asmShown && /D[1-5]|暂不可评分/.test(integrated.asmText) && /相对成本/.test(integrated.asmText), integrated.asmText.slice(0, 120));
  chk('会话 schemaVersion 升级到 3', integrated.schema === 3, String(integrated.schema));
  chk('会话保存制造上下文', integrated.sessionCtx === 'cnc', String(integrated.sessionCtx));
  chk('会话保存难度与相对成本结果', integrated.sessionDiff && integrated.sessionEcon);
  chk('CSV 增加模块列', integrated.csvModuleCol);
  chk('报告含可加工性评估段、估算声明与输入上下文', integrated.reportAssessment && integrated.reportEstimate && integrated.reportContext);

  // 向导真实交互：改工艺并重新审查
  await p.click('#rvMfgCfg');
  await p.selectOption('#rvCtxProcess', 'laser');
  await p.fill('#rvCtxMaterial', 'Q235');
  await p.selectOption('#rvCtxBatch', 'large');
  await p.click('#rvCtxSave');
  const wizard = await p.evaluate(() => {
    const C = window.CADManufacturingContext, CR = window.CADReview, S = window.CADReviewSession;
    return {
      process: C.load().process, material: C.load().material, batch: C.load().batchSize,
      scope: (CR.getAssessment() || {}).processScope ? CR.getAssessment().processScope.join(',') : '',
      sessionCtx: (S.getCurrent() || {}).manufacturingContext ? S.getCurrent().manufacturingContext.process : '',
      formHidden: document.getElementById('rvMfgForm').style.display === 'none',
    };
  });
  chk('向导保存后运行新上下文并刷新会话', wizard.process === 'laser' && wizard.scope === 'laser' && wizard.sessionCtx === 'laser', JSON.stringify(wizard));
  chk('保存后向导自动收起', wizard.formHidden);

  // 规范审查独立运行，不受制造上下文门禁影响
  const standard = await p.evaluate(() => {
    const CR = window.CADReview;
    window.CADManufacturingContext.reset();
    const issues = CR.run({ module: 'drawing-standard' });
    return { ran: Array.isArray(issues), module: CR.getCurrentModule(), assessment: CR.getAssessment(),
      pure: (issues || []).every(i => i.reviewModule === 'drawing-standard') };
  });
  chk('图纸规范性审查无需制造上下文即可独立运行', standard.ran && standard.module === 'drawing-standard', JSON.stringify([standard.ran, standard.module]));
  chk('规范审查不附带可加工性评估', standard.assessment === null && standard.pure);

  // 旧会话迁移：补 null 且不改写历史 localStorage
  const legacy = await p.evaluate(() => {
    const S = window.CADReviewSession;
    const raw = { L1: { id: 'L1', version: '1.0.0', drawingId: 'D-old', createdAt: '2025-01-01',
      issues: [{ issueId: 'X', category: 'design' }], summary: {} } };
    localStorage.setItem('cad_review_sessions_v2', JSON.stringify(raw));
    const s = S.get('L1');
    return { module: s.reviewModule, schema: s.schemaVersion,
      ctx: s.manufacturingContext, diff: s.difficulty, econ: s.economics,
      untouched: !localStorage.getItem('cad_review_sessions_v2').includes('difficulty') };
  });
  chk('旧 v1 会话仍可迁移并打开', legacy.module === 'drawing-standard' && legacy.schema === 1, JSON.stringify([legacy.module, legacy.schema]));
  chk('旧会话补齐三个 null 字段', legacy.ctx === null && legacy.diff === null && legacy.econ === null);
  chk('迁移不改写历史 localStorage', legacy.untouched === true);

  // CSV 公式注入防护（保留纯负坐标，转义公式前缀）
  const csvSec = await p.evaluate(() => {
    const csv = window.CADReview._buildCSV([
      { issueId: 'I1', ruleId: 'R1', level: 'warn', category: 'design', rule: '测试', title: '=CMD("calc")', detail: '+1+1', ent: null },
    ]);
    return { escapedEq: csv.includes("\"'=CMD"), escapedPlus: csv.includes("\"'+1+1\"") };
  });
  chk('CSV 导出对公式注入前缀进行转义', csvSec.escapedEq && csvSec.escapedPlus, JSON.stringify(csvSec));

  // 3D-only 模型可加工性审查（无 2D 图元时仍可采集 3D 几何证据并达到可评分置信度）
  await p.setInputFiles('#fileInput', sample('cube.stp'));
  await p.waitForFunction(() => window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().tris > 0, null, { timeout: 60000 });
  const mfg3d = await p.evaluate(() => {
    state.model = null;
    state.drawables = [];
    window.CADManufacturingContext.save({ process: 'cnc', material: 'A6061-T6', batchSize: 'small' });
    const issues = window.CADReview.runManufacturing();
    const asm = window.CADReview.getAssessment();
    window.CAD3D.hide();
    return {
      ran: Array.isArray(issues),
      meshCount: asm && asm.evidence ? asm.evidence.meshCount : 0,
      confidence: asm && asm.difficulty ? asm.difficulty.confidence : 0,
      scorable: !!(asm && asm.difficulty && asm.difficulty.scorable),
      level: asm && asm.difficulty ? asm.difficulty.level : null,
      econScorable: !!(asm && asm.economics && asm.economics.scorable),
    };
  });
  chk('3D-only 模型可加工性审查采集 3D 几何证据并成功评分',
    mfg3d.ran && mfg3d.meshCount > 0 && mfg3d.confidence >= 0.6 && mfg3d.scorable && /^D[1-5]$/.test(String(mfg3d.level)) && mfg3d.econScorable,
    JSON.stringify(mfg3d));

  chk('全程无 JS 错误', errs.length === 0, errs.slice(0, 3).join(' ; '));
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e && e.stack ? e.stack : e); process.exit(2); });
