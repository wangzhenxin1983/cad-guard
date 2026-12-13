// review/difficulty-model.js — 第二阶段：加工难度 D1～D5（确定性模型）
// 铁则：
//   1. 纯函数：同一制造上下文 + 同一图纸证据 ⇒ 同一结果（无 Date / Math.random / 外部状态）；
//   2. 每个维度都有权重、风险值、证据与「是否有数据」标记；
//   3. 置信度 = 已获取输入权重 / 全部输入权重；缺失维度不按 0 分（不默认低风险）；
//   4. 置信度不足时返回「暂不可评分」，绝不输出 D 等级或分数。
(function(){
  'use strict';
  const MODEL_VERSION = '1.0';
  const MIN_CONFIDENCE = 0.6;
  const DIMENSIONS = [
    { key: 'geometry',    label: '几何与特征复杂度',   weight: 0.25 },
    { key: 'tolerance',   label: '公差与精度要求',     weight: 0.20 },
    { key: 'material',    label: '材料与工艺约束',     weight: 0.15 },
    { key: 'tooling',     label: '装夹、刀具和可达性', weight: 0.15 },
    { key: 'surface',     label: '表面及后处理',       weight: 0.10 },
    { key: 'inspection',  label: '检测与质量风险',     weight: 0.10 },
    { key: 'batch',       label: '批量与稳定性风险',   weight: 0.05 },
  ];
  const LEVELS = [
    { id: 'D1', max: 20,  label: '常规',   desc: '标准工艺即可稳定加工' },
    { id: 'D2', max: 40,  label: '简单',   desc: '少量特殊要求' },
    { id: 'D3', max: 60,  label: '中等',   desc: '需要专门工艺安排' },
    { id: 'D4', max: 80,  label: '较难',   desc: '高精度、复杂装夹或高报废风险' },
    { id: 'D5', max: 101, label: '专家级', desc: '超出普通能力，需要特殊设备或供应商' },
  ];
  const SUGGESTIONS = {
    geometry:   ['简化非功能特征、合并同类孔位，降低特征数量与编程量'],
    tolerance:  ['将非关键公差由 IT6 放宽至 IT8，减少精加工与检测工序'],
    material:   ['评估替代材料或预调质毛坯，降低切削/成形难度'],
    tooling:    ['合并装夹方向、增加刀具可达性，评估三轴加工后拼装'],
    surface:    ['合并表面处理/热处理工序，避免多次周转与二次装夹'],
    inspection: ['统一基准体系，减少关键配合与形位公差的检测项'],
    batch:      ['大批量前先做工艺验证批，固化装夹与刀具参数'],
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(Number(v)) ? Number(v) : a));
  const r2 = (v) => Math.round(Number(v) * 100) / 100;
  function num(v){ const n = Number(v); return Number.isFinite(n) ? n : 0; }

  function emptyEvidence(e){
    const x = (e && typeof e === 'object') ? e : {};
    const n = (k) => Math.max(0, num(x[k]));
    return {
      entityCount: n('entityCount'), dimCount: n('dimCount'), textCount: n('textCount'),
      holeCount: n('holeCount'), loopCount: n('loopCount'), layerCount: n('layerCount'),
      meshCount: n('meshCount'), triCount: n('triCount'), brepFaceCount: n('brepFaceCount'),
      toleranceMentions: n('toleranceMentions'), geoTagCount: n('geoTagCount'), datumCount: n('datumCount'),
      tightTolHits: n('tightTolHits'), issueCount: n('issueCount'), mfgIssueCount: n('mfgIssueCount'),
      minRa: (x.minRa != null && Number.isFinite(Number(x.minRa))) ? Number(x.minRa) : null,
      itGrade: (x.itGrade != null && Number.isFinite(Number(x.itGrade))) ? Number(x.itGrade) : null,
      materialHint: String(x.materialHint || '').slice(0, 60),
      surfaceHint: String(x.surfaceHint || '').slice(0, 60),
      heatHint: String(x.heatHint || '').slice(0, 60),
      riskHits: Object.assign(
        { deepHole: 0, thinWall: 0, sharpCorner: 0, undercut: 0, smallHole: 0, overhang: 0 },
        (x.riskHits && typeof x.riskHits === 'object') ? x.riskHits : {}
      ),
    };
  }

  function evaluate(ctx, evidence){
    const C = (ctx && typeof ctx === 'object') ? ctx : {};
    const E = emptyEvidence(evidence);
    const process = String(C.process || '');
    const material = String(C.material || '');
    const batch = String(C.batchSize || '');
    const ctxIt = /^IT(\d{1,2})$/.exec(String(C.toleranceGrade || '').toUpperCase());
    const itGrade = E.itGrade != null
      ? (ctxIt ? Math.min(E.itGrade, Number(ctxIt[1])) : E.itGrade)
      : (ctxIt ? Number(ctxIt[1]) : null);
    const R = E.riskHits;
    const rh = (k) => Math.max(0, num(R[k]));

    // 各维度：hasData=false 的维度不参与评分，也不按 0 计入（避免「缺失=低风险」）
    const calc = {
      geometry: (() => {
        const has2D = E.entityCount > 0 || E.dimCount > 0;
        const has3D = E.meshCount > 0 || E.triCount > 0;
        const hasData = has2D || has3D;
        const risk = has2D
          ? clamp(0.10 + E.entityCount / 800 + E.dimCount / 160 + E.holeCount / 60 + E.loopCount / 120, 0, 1)
          : clamp(0.12 + E.meshCount / 40 + E.brepFaceCount / 120 + E.triCount / 80000, 0, 1);
        const ev = [];
        if (has2D) ev.push('图元 ' + E.entityCount + ' 个、尺寸标注 ' + E.dimCount + ' 处、孔特征 ' + E.holeCount + ' 处、轮廓环 ' + E.loopCount + ' 个');
        if (has3D) ev.push('3D 模型 ' + E.meshCount + ' 个实体、' + E.triCount + ' 个三角面' + (E.brepFaceCount ? '、' + E.brepFaceCount + ' 个 B-Rep 特征面' : ''));
        return { hasData, risk, ev, missing: '缺少可识别的几何/尺寸数据' };
      })(),
      tolerance: (() => {
        const hasData = E.toleranceMentions > 0 || itGrade != null || E.minRa != null || !!C.toleranceGrade;
        let risk = 0.14 + Math.min(E.toleranceMentions, 20) * 0.02 + E.tightTolHits * 0.08;
        if (itGrade != null) risk += Math.max(0, 12 - itGrade) * 0.07;
        if (E.minRa != null && E.minRa <= 1.6) risk += 0.15;
        else if (E.minRa != null && E.minRa <= 3.2) risk += 0.08;
        const ev = [];
        if (itGrade != null) ev.push('最严公差等级 IT' + itGrade);
        if (E.toleranceMentions) ev.push('公差标注 ' + E.toleranceMentions + ' 处');
        if (E.tightTolHits) ev.push('高精度/紧公差规则命中 ' + E.tightTolHits + ' 条');
        if (E.minRa != null) ev.push('最小表面粗糙度 Ra ' + E.minRa);
        if (C.toleranceGrade) ev.push('用户确认公差等级 ' + C.toleranceGrade);
        return { hasData, risk: clamp(risk, 0, 1), ev, missing: '缺少公差等级、公差标注或粗糙度数据' };
      })(),
      material: (() => {
        const hasData = !!material;
        let risk = 0.16;
        let cls = '常规材料';
        if (/钛|tc4|ti-6|高温合金|inconel|硬质合金|不锈钢|304|316|淬火钢/i.test(material)){ risk += 0.34; cls = '难加工材料'; }
        else if (/铝|6061|6063|铜|塑料|abs|pla|尼龙|45#?|q235/i.test(material)){ risk += 0.05; cls = '易加工材料'; }
        else { risk += 0.16; cls = '材料可加工性未确认'; }
        if (process === 'print' && !/塑料|abs|pla|尼龙|树脂|粉末/i.test(material)) risk += 0.10;
        return { hasData, risk: clamp(risk, 0, 1),
          ev: hasData ? ['用户确认材料：' + material + '（' + cls + '）', (E.materialHint ? '标题栏抽取：' + E.materialHint : '标题栏未提供材料证据')] : [],
          missing: '缺少用户确认的材料及牌号' };
      })(),
      tooling: (() => {
        const hasData = !!process || E.issueCount > 0;
        let risk = 0.10 + rh('deepHole') * 0.18 + rh('thinWall') * 0.14 + rh('sharpCorner') * 0.12 +
                   rh('undercut') * 0.16 + rh('smallHole') * 0.08;
        if (process === 'cnc') risk += 0.08;
        if (process === 'mold' || process === 'sheet') risk += 0.10;
        const ev = [];
        if (process) ev.push('用户确认加工方式：' + process);
        const hitNames = [['deepHole','深孔/深腔'],['thinWall','薄壁'],['sharpCorner','尖角/清角'],['undercut','倒扣/拔模'],['smallHole','小孔'],['overhang','悬垂/支撑']];
        for (const [k, label] of hitNames) if (rh(k)) ev.push(label + '风险规则命中 ' + rh(k) + ' 条');
        if (!ev.length) ev.push('未命中装夹/刀具可达性专项风险规则');
        return { hasData, risk: clamp(risk, 0, 1), ev, missing: '缺少加工方式与工艺规则命中证据' };
      })(),
      surface: (() => {
        const hasData = !!(C.surfaceFinish || C.surfaceTreatment || C.heatTreatment || E.minRa != null || E.surfaceHint || E.heatHint);
        let risk = 0.10;
        const ev = [];
        if (C.surfaceFinish){ risk += 0.12; ev.push('表面粗糙度要求：' + C.surfaceFinish); }
        if (C.surfaceTreatment){ risk += 0.12; ev.push('表面处理：' + C.surfaceTreatment); }
        if (C.heatTreatment){ risk += 0.16; ev.push('热处理：' + C.heatTreatment); }
        if (E.minRa != null && E.minRa <= 0.8){ risk += 0.20; ev.push('镜面级粗糙度 Ra ' + E.minRa); }
        if (E.surfaceHint) ev.push('图纸技术要求：' + E.surfaceHint);
        if (E.heatHint) ev.push('图纸热处理线索：' + E.heatHint);
        if (!ev.length) ev.push('未提供表面/后处理要求');
        return { hasData, risk: clamp(risk, 0, 1), ev, missing: '缺少表面粗糙度、表面处理或热处理信息' };
      })(),
      inspection: (() => {
        const hasData = E.geoTagCount > 0 || E.datumCount > 0 || E.toleranceMentions > 0;
        let risk = 0.10 + Math.min(E.geoTagCount, 10) * 0.06 + Math.min(E.datumCount, 8) * 0.04;
        if (itGrade != null && itGrade <= 6) risk += 0.20;
        const ev = [];
        if (E.geoTagCount) ev.push('形位公差标注 ' + E.geoTagCount + ' 处');
        if (E.datumCount) ev.push('基准标记 ' + E.datumCount + ' 处');
        if (E.toleranceMentions) ev.push('尺寸公差标注 ' + E.toleranceMentions + ' 处');
        if (!ev.length) ev.push('未提供检测基准/形位公差数据');
        return { hasData, risk: clamp(risk, 0, 1), ev, missing: '缺少基准、形位公差或检测要求数据' };
      })(),
      batch: (() => {
        const qty = { single: 1, small: 10, medium: 100, large: 1000 }[batch] || 0;
        const risk = ({ single: 0.15, small: 0.30, medium: 0.55, large: 0.75 })[batch];
        return { hasData: !!batch, risk: clamp(risk == null ? 0 : risk, 0, 1),
          ev: batch ? ['用户确认批量：' + batch + '（参考件数 ' + qty + '）'] : [],
          missing: '缺少用户确认的批量' };
      })(),
    };

    const totalWeight = DIMENSIONS.reduce((s, d) => s + d.weight, 0);
    const gotWeight = DIMENSIONS.reduce((s, d) => s + (calc[d.key].hasData ? d.weight : 0), 0);
    const confidence = r2(totalWeight ? gotWeight / totalWeight : 0);
    const dimensions = DIMENSIONS.map(d => {
      const c = calc[d.key];
      return {
        key: d.key, label: d.label, weight: d.weight,
        risk: c.hasData ? r2(c.risk) : null, hasData: c.hasData,
        evidence: c.ev.slice(), missing: c.hasData ? '' : c.missing,
        contribution: c.hasData ? r2(d.weight * c.risk / (gotWeight || 1)) : null,
      };
    });
    const missingInputs = dimensions.filter(d => !d.hasData).map(d => d.label + '：' + d.missing);

    const base = {
      modelVersion: MODEL_VERSION,
      confidence, totalWeight: r2(totalWeight), acquiredWeight: r2(gotWeight),
      dimensions, missingInputs,
      inputSnapshot: {
        context: Object.assign({}, C),
        evidence: E,
        weights: DIMENSIONS.map(d => ({ key: d.key, weight: d.weight })),
        minConfidence: MIN_CONFIDENCE,
      },
    };
    if (confidence < MIN_CONFIDENCE){
      return Object.assign(base, {
        scorable: false, level: null, levelLabel: '暂不可评分', score: null,
        reason: '信息不足（置信度 ' + Math.round(confidence * 100) + '% < ' + Math.round(MIN_CONFIDENCE * 100) + '%），暂不可评分；缺失项不会被当作低风险',
        suggestions: [],
      });
    }
    const score = Math.round(100 * DIMENSIONS.reduce((s, d) => s + (calc[d.key].hasData ? d.weight * calc[d.key].risk : 0), 0) / gotWeight);
    const lv = LEVELS.find(x => score < x.max) || LEVELS[LEVELS.length - 1];
    const suggestions = [];
    for (const d of dimensions.slice().filter(x => x.hasData).sort((a, b) => (b.risk * b.weight) - (a.risk * a.weight)).slice(0, 2)){
      for (const s of (SUGGESTIONS[d.key] || [])) if (!suggestions.includes(s)) suggestions.push(s);
    }
    return Object.assign(base, {
      scorable: true, level: lv.id, levelLabel: lv.label, levelDesc: lv.desc,
      score, reason: '', suggestions: suggestions.slice(0, 4),
    });
  }

  const API = { MODEL_VERSION, MIN_CONFIDENCE, DIMENSIONS, LEVELS, evaluate, _emptyEvidence: emptyEvidence };
  if (typeof window !== 'undefined') window.CADReviewDifficulty = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
