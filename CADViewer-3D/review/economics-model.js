// review/economics-model.js — 第二阶段：相对成本指数（估算，非报价）
// 铁则：
//   1. 首版不输出精确人民币金额；无企业费率时只给相对指数；currency/amount 恒为 null；
//   2. 必须标注「估算」+ 不能替代供应商报价；必须输出模型版本与输入参数快照；
//   3. 批量变化通过固定成本（装夹/工装）摊销体现；
//   4. 难度不可评分时，不输出任何成本结论（不默认低风险/低成本）；
//   5. 纯函数、确定性，每个结果都列出成本构成与主要驱动项。
(function(){
  'use strict';
  const MODEL_VERSION = '1.0';
  const COMPONENTS = [
    { key: 'material',   label: '材料成本' },
    { key: 'setup',      label: '装夹与准备成本' },
    { key: 'machine',    label: '设备工时成本' },
    { key: 'labor',      label: '人工和后处理成本' },
    { key: 'inspection', label: '检测成本' },
    { key: 'risk',       label: '报废与返工风险成本' },
    { key: 'tooling',    label: '模具/工装摊销' },
  ];
  const RATE_LABELS = {
    materialUnitPrice: '材料单价', hourlyRate: '工时费率', setupFee: '装夹费', toolingFee: '模具费',
  };
  const REDUCE_HINTS = {
    material:   ['评估替代材料或提高材料利用率，降低材料成本驱动'],
    setup:      ['合并装夹方向与准备工序，摊薄单件固定成本'],
    machine:    ['减少精加工工序与空行程，压缩设备工时'],
    labor:      ['合并表面处理/热处理周转，减少人工与后处理'],
    inspection: ['统一基准、减少非关键检测项，压缩检测成本'],
    risk:       ['先做验证批固化参数，降低报废与返工风险'],
    tooling:    ['扩大批量或复用工装，摊薄模具/工装固定成本'],
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(Number(v)) ? Number(v) : a));
  const r2 = (v) => Math.round(Number(v) * 100) / 100;
  const BATCH_QTY = { single: 1, small: 10, medium: 100, large: 1000 };

  function integerShares(raw){
    // 最大余数法：占比为整数且合计恰为 100
    const total = COMPONENTS.reduce((s, c) => s + Math.max(0, Number(raw[c.key]) || 0), 0) || 1;
    const exact = COMPONENTS.map(c => Math.max(0, Number(raw[c.key]) || 0) * 100 / total);
    const base = exact.map(Math.floor);
    let rest = 100 - base.reduce((s, v) => s + v, 0);
    const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < rest; k++) base[order[k % order.length].i]++;
    const out = {};
    COMPONENTS.forEach((c, i) => { out[c.key] = base[i]; });
    return out;
  }

  function evaluate(ctx, difficulty, evidence){
    const C = (ctx && typeof ctx === 'object') ? ctx : {};
    const D = (difficulty && typeof difficulty === 'object') ? difficulty : {};
    const qty = BATCH_QTY[String(C.batchSize || '')] || 1;
    const fixedFactor = r2(1 / Math.sqrt(qty));   // 批量↑ ⇒ 固定成本摊销↓
    const rates = (C.costParams && typeof C.costParams === 'object') ? C.costParams : {};
    const rateKeys = Object.keys(RATE_LABELS);
    const hasRates = rateKeys.every(k => Number.isFinite(Number(rates[k])) && Number(rates[k]) > 0);
    const missingInputs = rateKeys.filter(k => !(Number.isFinite(Number(rates[k])) && Number(rates[k]) > 0)).map(k => RATE_LABELS[k]);
    if (!C.capabilityProfileId || C.capabilityProfileId === 'default') missingInputs.push('企业工艺能力配置');

    const base = {
      modelVersion: MODEL_VERSION,
      isEstimate: true,
      currency: null, amount: null,      // 首版永不输出金额
      hasRates, missingInputs,
      quoteReadiness: hasRates
        ? '已录入企业费率，但本结果仍是相对指数估算，正式报价须由供应商确认'
        : '仅相对指数，不可用于报价（未录入企业费率）',
      disclaimer: '本结果为相对成本指数估算，不是人民币报价，不能替代供应商报价。',
      inputSnapshot: {
        context: Object.assign({}, C),
        difficulty: { modelVersion: D.modelVersion || null, level: D.level || null, score: D.score ?? null, confidence: D.confidence ?? null, scorable: !!D.scorable },
        evidence: (evidence && typeof evidence === 'object') ? evidence : {},
        costModelVersion: MODEL_VERSION, batchQty: qty, fixedCostFactor: fixedFactor,
      },
    };
    if (!D.scorable){
      return Object.assign(base, {
        scorable: false, relativeIndex: null, range: null, rangeLabel: '暂不可评估',
        breakdown: [], drivers: [], costReduction: [],
        reason: '制造上下文或图纸证据不足（难度暂不可评分），不输出成本结论',
      });
    }

    const score = clamp(D.score, 0, 100);
    const hardMaterial = /钛|tc4|ti-6|高温合金|inconel|硬质合金|不锈钢|304|316/i.test(String(C.material || ''));
    const toleranceRisk = (D.dimensions || []).find(d => d.key === 'tolerance');
    const postProcess = !!(C.surfaceTreatment || C.heatTreatment || C.surfaceFinish);
    const raw = {
      material:   18 + (hardMaterial ? 12 : 0),
      setup:      6 + 22 * fixedFactor,
      machine:    16 + score * 0.20,
      labor:      8 + (postProcess ? 6 : 0) + score * 0.05,
      inspection: 6 + (toleranceRisk && toleranceRisk.hasData ? toleranceRisk.risk * 10 : 0),
      risk:       4 + score * 0.24,
      tooling:    3 + ((C.process === 'mold' || C.process === 'sheet') ? 30 : 10) * fixedFactor,
    };
    const shares = integerShares(raw);
    const breakdown = COMPONENTS.map(c => ({ key: c.key, label: c.label, percent: shares[c.key] }));
    const drivers = breakdown.slice().sort((a, b) => b.percent - a.percent).slice(0, 3)
      .map(d => ({ key: d.key, label: d.label, percent: d.percent }));
    const relativeIndex = clamp(Math.round(score * 0.65 + (1 - fixedFactor) * 18 + shares.tooling * 0.3 + shares.risk * 0.2), 0, 100);
    const range = relativeIndex < 35 ? 'low' : (relativeIndex < 70 ? 'baseline' : 'high');
    const rangeLabel = { low: '低', baseline: '基准', high: '偏高' }[range];
    const costReduction = [];
    for (const d of drivers){
      for (const s of (REDUCE_HINTS[d.key] || [])) if (!costReduction.includes(s)) costReduction.push(s);
    }
    for (const s of (D.suggestions || [])) if (!costReduction.includes(s)) costReduction.push(s);

    return Object.assign(base, {
      scorable: true, relativeIndex, range, rangeLabel,
      breakdown, drivers, costReduction: costReduction.slice(0, 4),
      reason: '',
    });
  }

  const API = { MODEL_VERSION, COMPONENTS, RATE_LABELS, evaluate, _integerShares: integerShares };
  if (typeof window !== 'undefined') window.CADReviewEconomics = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
