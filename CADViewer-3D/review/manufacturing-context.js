// review/manufacturing-context.js — 第二阶段：制造上下文（可加工性审查的启动门禁）
// 设计铁则：
//   1. 工艺绝不由几何或文字自动猜测，必须由用户明确选择；
//   2. 未确认制造上下文时不产生任何工艺规则、不评分、不出成本结论；
//   3. 纯本地持久化，不含网络请求；所有输出可序列化，供确定性模型作为输入快照。
(function(){
  'use strict';
  const VERSION = '2.0';
  const LS_KEY = 'cad_mfg_context_v2';

  // id 与 rule-engine 的 PROCESS_DEFS 保持一致，避免两套工艺口径
  const PROCESSES = [
    { id: 'cnc',   label: 'CNC 加工',       focus: '刀具可达性、深腔、薄壁、装夹次数与五轴需求' },
    { id: 'sheet', label: '钣金/冲压',      focus: '孔到折弯距离、最小折弯半径、最小翻边与排样利用率' },
    { id: 'laser', label: '激光切割',       focus: '板厚、最小孔径、割缝、热变形与毛刺' },
    { id: 'print', label: '3D 打印',        focus: '摆放方向、支撑、悬垂、最小壁厚与成形尺寸' },
    { id: 'mold',  label: '注塑/模具',      focus: '拔模角、倒扣、壁厚均匀性、分型面与浇口' },
  ];
  const BATCHES = [
    { id: 'single', label: '单件',   qty: 1 },
    { id: 'small',  label: '小批量', qty: 10 },
    { id: 'medium', label: '中批量', qty: 100 },
    { id: 'large',  label: '大批量', qty: 1000 },
  ];
  const BLANKS = [
    { id: '',       label: '未指定' },
    { id: 'plate',  label: '板料' },
    { id: 'bar',    label: '棒料' },
    { id: 'profile',label: '型材' },
    { id: 'cast',   label: '铸件毛坯' },
    { id: 'forge',  label: '锻件毛坯' },
    { id: 'powder', label: '粉末/丝材' },
    { id: 'other',  label: '其他' },
  ];
  const TOL_GRADES = ['', 'IT5', 'IT6', 'IT7', 'IT8', 'IT9', 'IT10', 'IT11'];
  const REQUIRED = ['process', 'material', 'batchSize'];
  // 可选成本参数：只用于「报价准备度」与相对指数，永不输出金额
  const RATE_KEYS = ['materialUnitPrice', 'hourlyRate', 'setupFee', 'toolingFee'];

  function clip(v, n){
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  }
  function allowed(v, list){ return list.indexOf(v) >= 0 ? v : ''; }
  function finitePos(v){
    const n = Number(v);
    return (v !== '' && v != null && Number.isFinite(n) && n > 0) ? Math.round(n * 100) / 100 : null;
  }
  function defaults(){
    return {
      process: '', material: '', batchSize: '',
      blankForm: '', stockSpec: '', toleranceGrade: '',
      surfaceFinish: '', surfaceTreatment: '', heatTreatment: '',
      capabilityProfileId: 'default',
      costParams: { materialUnitPrice: null, hourlyRate: null, setupFee: null, toolingFee: null },
      confirmedByUser: false,
    };
  }
  // 白名单清洗：任何未知字段、越界枚举、非法数值都不会进入确定性模型
  function normalize(raw){
    const r = (raw && typeof raw === 'object') ? raw : {};
    const d = defaults();
    const rates = (r.costParams && typeof r.costParams === 'object') ? r.costParams : {};
    return {
      process: allowed(clip(r.process, 20), PROCESSES.map(p => p.id)),
      material: clip(r.material, 60),
      batchSize: allowed(clip(r.batchSize, 20), BATCHES.map(b => b.id)),
      blankForm: allowed(clip(r.blankForm, 20), BLANKS.map(b => b.id)),
      stockSpec: clip(r.stockSpec, 60),
      toleranceGrade: allowed(clip(r.toleranceGrade, 10).toUpperCase(), TOL_GRADES),
      surfaceFinish: clip(r.surfaceFinish, 60),
      surfaceTreatment: clip(r.surfaceTreatment, 60),
      heatTreatment: clip(r.heatTreatment, 60),
      capabilityProfileId: clip(r.capabilityProfileId, 60) || 'default',
      costParams: RATE_KEYS.reduce((o, k) => { o[k] = finitePos(rates[k]); return o; }, {}),
      confirmedByUser: !!r.confirmedByUser,
    };
  }
  function load(){
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch(_e) { raw = null; }
    return normalize(raw || {});
  }
  function save(patch){
    const next = normalize(Object.assign({}, load(), (patch && typeof patch === 'object') ? patch : {}));
    next.confirmedByUser = !!(next.process && next.material && next.batchSize);
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch(_e) {}
    return next;
  }
  function reset(){
    try { localStorage.removeItem(LS_KEY); } catch(_e) {}
    return defaults();
  }
  // 门禁：三项必需，缺任一即不可运行；文案在未选工艺时必须明确显示「请先确认加工方式」
  function validate(ctx){
    const c = normalize(ctx || {});
    const missing = [];
    if (!c.process) missing.push('加工方式');
    if (!c.material) missing.push('材料及牌号');
    if (!c.batchSize) missing.push('批量');
    const head = !c.process ? '请先确认加工方式' : '请先确认制造上下文';
    return {
      valid: missing.length === 0,
      missing,
      message: missing.length ? head + '（缺少：' + missing.join('、') + '）' : '',
    };
  }
  function labelOf(list, id){ const hit = list.find(x => x.id === id); return hit ? hit.label : ''; }
  function processLabel(ctx){ return labelOf(PROCESSES, (ctx || {}).process); }
  function batchLabel(ctx){ return labelOf(BATCHES, (ctx || {}).batchSize); }
  function batchQty(ctx){
    const hit = BATCHES.find(b => b.id === (ctx || {}).batchSize);
    return hit ? hit.qty : 0;
  }
  function summary(ctx){
    const c = normalize(ctx || {});
    if (!validate(c).valid) return '未确认制造上下文（请先确认加工方式）';
    return [processLabel(c), c.material, batchLabel(c)].filter(Boolean).join(' · ');
  }
  // 企业能力配置只读取已确认条目；模块缺失时回退通用默认，不猜测能力
  function capabilityProfiles(){
    const out = [{ id: 'default', label: '通用默认（未指定企业能力）' }];
    try {
      const PC = (typeof window !== 'undefined') ? window.CADProcessCapability : null;
      const list = PC && PC.listVerified ? PC.listVerified() : [];
      for (const item of (Array.isArray(list) ? list : [])){
        const id = clip(item && (item.processKey || item.id), 60);
        if (id && !out.some(o => o.id === id)) out.push({ id, label: '已确认：' + id });
      }
    } catch(_e) {}
    return out;
  }
  // 供难度/经济模型写入结果：稳定快照（无时间、无随机数）
  function snapshot(ctx){
    return Object.assign({ contextVersion: VERSION }, normalize(ctx || {}));
  }

  const API = {
    VERSION, LS_KEY, PROCESSES, BATCHES, BLANKS, TOL_GRADES, REQUIRED, RATE_KEYS,
    defaults, normalize, load, save, reset, validate, summary, snapshot,
    processLabel, batchLabel, batchQty, capabilityProfiles,
  };
  if (typeof window !== 'undefined') window.CADManufacturingContext = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
