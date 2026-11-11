// ================================================================
// process-capability.js — 阶段 4：工艺能力配置（确定性）
//
// 设计铁则：
//   ✅ 工艺能力来自 JSON 配置，由用户/管理员手动确认（verified: true）
//   ✅ AI 不得根据零件几何自动声称适用某种工艺
//   ✅ 规则引擎（review/rule-engine.js）用此配置做工艺能力边界校验
//   ❌ 本模块不做任何几何判定或工艺猜测
//
// 使用：
//   const PC = window.CADProcessCapability;
//   PC.get('cnc');                     // 读取已确认的 CNC 能力
//   PC.set('cnc', { minHoleDiameter: 2, verified: true });   // 管理员写入
//   PC.list();                         // 列出全部（含未确认）
//   PC.isVerified('cnc');              // 是否已确认
// ================================================================

(function(){
  if (window.CADProcessCapability) return;

  const LS_KEY = 'cad_process_capability_v1';
  const LS_SCOPE = 'cad_process_cap_scope_v1';

  // ---------- 能力字段定义（schema） ----------
  const CAPABILITY_FIELDS = {
    minHoleDiameter:  { label: '最小孔径 (mm)',       type: 'number', unit: 'mm',  group: 'drilling' },
    maxPartThickness: { label: '最大板厚/壁厚 (mm)',  type: 'number', unit: 'mm',  group: 'size' },
    minFilletRadius:  { label: '最小内圆角 (mm)',     type: 'number', unit: 'mm',  group: 'corner' },
    maxFilletRadius:  { label: '最大外圆角 (mm)',     type: 'number', unit: 'mm',  group: 'corner' },
    toleranceIT:      { label: '公差能力 (IT级)',     type: 'string',              group: 'accuracy' },
    surfaceRoughnessRaMin: { label: '表面粗糙度 Ra 下限 (μm)', type: 'number', unit: 'μm', group: 'surface' },
    surfaceRoughnessRaMax: { label: '表面粗糙度 Ra 上限 (μm)', type: 'number', unit: 'μm', group: 'surface' },
    maxPartSizeX:     { label: '最大加工尺寸 X (mm)', type: 'number', unit: 'mm',  group: 'size' },
    maxPartSizeY:     { label: '最大加工尺寸 Y (mm)', type: 'number', unit: 'mm',  group: 'size' },
    maxPartSizeZ:     { label: '最大加工尺寸 Z (mm)', type: 'number', unit: 'mm',  group: 'size' },
    minWallThickness: { label: '最小壁厚 (mm)',       type: 'number', unit: 'mm',  group: 'thickness' },
    maxAspectRatio:   { label: '最大长径比',          type: 'number',              group: 'thickness' },
    undercutSupported:{ label: '支持倒扣',             type: 'boolean',             group: 'mold' },
    minDraftAngle:    { label: '最小拔模角 (°)',      type: 'number', unit: '°',   group: 'mold' },
    maxDraftAngle:    { label: '最大拔模角 (°)',      type: 'number', unit: '°',   group: 'mold' },
    bridgeSpanMax:    { label: '最大悬空桥跨距 (mm)', type: 'number', unit: 'mm',  group: '3dprint' },
    supportDensityLimit: { label: '支撑占比上限 (%)', type: 'number', unit: '%',   group: '3dprint' },
    bedMinArea:       { label: '最小底面接触面积 (mm²)', type: 'number', unit: 'mm²', group: '3dprint' },
    laserCuttingThicknessMax: { label: '激光切割最大厚度 (mm)', type: 'number', unit: 'mm', group: 'laser' },
    stampingMaxThickness:     { label: '冲压最大板厚 (mm)',   type: 'number', unit: 'mm', group: 'stamping' },
    stampingMinHoleToEdge:    { label: '冲压孔到边最小距 (mm)', type: 'number', unit: 'mm', group: 'stamping' },
    heatTreatCapable:         { label: '具备热处理能力',        type: 'boolean', group: 'process' },
    surfaceTreatments:        { label: '表面处理范围',          type: 'array',   group: 'surface' },
  };

  // ---------- 已识别的工艺类型 ----------
  const PROCESS_TYPES = {
    'cnc':        'CNC 数控加工',
    'cnc-3axis':  'CNC 三轴加工',
    'cnc-5axis':  'CNC 五轴加工',
    'laser':      '激光切割',
    'stamping':   '冲压/钣金',
    '3d-print':   '3D 打印（通用）',
    '3d-print-fdm': '3D 打印 FDM',
    '3d-print-sla': '3D 打印 SLA',
    '3d-print-sls': '3D 打印 SLS',
    'mold':       '注塑/模具',
    'weld':       '焊接',
  };

  // ---------- 状态 ----------
  let _caps = null;         // { enterprise: { processKey: { verified, values, scope, note, updatedAt } } }
  let _scope = { enterprise: '*', project: '*' };

  function load(){
    if (_caps) return _caps;
    try { _caps = JSON.parse(localStorage.getItem(LS_KEY) || 'null') || {}; }
    catch(e) { _caps = {}; }
    try {
      const raw = localStorage.getItem(LS_SCOPE);
      if (raw) _scope = JSON.parse(raw);
    } catch(e) {}
    return _caps;
  }
  function save(){
    try { localStorage.setItem(LS_KEY, JSON.stringify(_caps || {})); } catch(e) {}
    try { localStorage.setItem(LS_SCOPE, JSON.stringify(_scope)); } catch(e) {}
  }

  function entStore(enterprise){
    load();
    const ent = enterprise || _scope.enterprise || '*';
    _caps[ent] = _caps[ent] || {};
    return _caps[ent];
  }

  // ---------- 核心 API ----------

  // 获取某工艺的已确认能力（verified=true）。若未确认，返回 null —— 这是铁闸！
  function get(processKey, enterprise){
    const store = entStore(enterprise);
    const entry = store[processKey];
    if (!entry || !entry.verified) return null;   // 未确认 = 不返回
    return Object.assign({}, entry.values);
  }

  // 获取某工艺的配置（含未确认，用于 UI 展示确认状态）
  function getRaw(processKey, enterprise){
    const store = entStore(enterprise);
    return store[processKey] || null;
  }

  // 设置能力（管理员/用户确认后调用，verified 必须显式传入）
  function set(processKey, values, opts){
    opts = opts || {};
    load();
    const ent = opts.enterprise || _scope.enterprise || '*';
    _caps[ent] = _caps[ent] || {};
    const prev = _caps[ent][processKey] || { values: {} };
    // 只允许 schema 里定义的字段
    const filtered = {};
    for (const [k, v] of Object.entries(values || {})){
      if (CAPABILITY_FIELDS[k]){
        const def = CAPABILITY_FIELDS[k];
        if (def.type === 'number')   filtered[k] = Number(v);
        else if (def.type === 'boolean') filtered[k] = !!v;
        else if (def.type === 'array')   filtered[k] = Array.isArray(v) ? v.map(String) : [String(v)];
        else                              filtered[k] = String(v);
      }
    }
    _caps[ent][processKey] = {
      process: processKey,
      enterprise: ent,
      values: Object.assign({}, prev.values, filtered),
      verified: !!opts.verified,
      verifiedAt: opts.verified ? Date.now() : (prev.verifiedAt || null),
      verifiedBy: opts.verified ? (opts.verifiedBy || 'user') : (prev.verifiedBy || null),
      note: opts.note || prev.note || '',
      updatedAt: Date.now(),
      scope: { enterprise: ent, project: opts.project || '*' },
    };
    save();
    return _caps[ent][processKey];
  }

  function verify(processKey, enterprise, by){
    const store = entStore(enterprise);
    if (!store[processKey]) return null;
    store[processKey].verified = true;
    store[processKey].verifiedAt = Date.now();
    store[processKey].verifiedBy = by || 'user';
    save();
    return store[processKey];
  }

  function revoke(processKey, enterprise){
    const store = entStore(enterprise);
    if (!store[processKey]) return false;
    store[processKey].verified = false;
    save();
    return true;
  }

  function isVerified(processKey, enterprise){
    const store = entStore(enterprise);
    return !!(store[processKey] && store[processKey].verified);
  }

  function list(enterprise){
    const store = entStore(enterprise);
    return Object.values(store);
  }

  function listVerified(enterprise){
    return list(enterprise).filter(x => x.verified);
  }

  // 查询「企业是否声称自己能做某工艺」—— 只有 verified=true 才返回 true
  function claimsCapability(processKey, enterprise){
    return isVerified(processKey, enterprise);
  }

  function setScope(enterprise, project){
    _scope = { enterprise: enterprise || '*', project: project || '*' };
    save();
  }
  function getScope(){ return Object.assign({}, _scope); }

  // 删除未确认的条目（已确认的需要 revoke 先）
  function remove(processKey, enterprise){
    const store = entStore(enterprise);
    if (!store[processKey]) return 0;
    if (store[processKey].verified) return -1;   // 不能直接删已确认的
    delete store[processKey];
    save();
    return 1;
  }

  function exportAll(){ load(); return _caps; }

  // ---------- 通用工业参考默认值（非企业特定，verified=false 占位） ----------
  // 真正使用时必须由管理员确认并标记 verified=true
  const DEFAULT_REFERENCE = {
    'cnc': {
      values: {
        minHoleDiameter: 2.5, maxPartThickness: 150,
        minFilletRadius: 0.5, maxPartSizeX: 600, maxPartSizeY: 400, maxPartSizeZ: 300,
        toleranceIT: 'IT7-IT11', surfaceRoughnessRaMin: 1.6, surfaceRoughnessRaMax: 6.3,
      },
      note: '通用 CNC 参考值 — 必须由企业确认后才能用于规则判定',
      verified: false,
    },
    'laser': {
      values: {
        laserCuttingThicknessMax: 20, minHoleDiameter: 0.5,
        maxPartSizeX: 3000, maxPartSizeY: 1500,
      },
      note: '通用激光切割参考值 — 必须由企业确认后才能用于规则判定',
      verified: false,
    },
    '3d-print-fdm': {
      values: {
        minFilletRadius: 1, minWallThickness: 1.2,
        bridgeSpanMax: 30, supportDensityLimit: 40,
        bedMinArea: 20, minHoleDiameter: 2,
      },
      note: 'FDM 3D 打印通用参考值 — 必须由企业确认后才能用于规则判定',
      verified: false,
    },
    'stamping': {
      values: {
        stampingMaxThickness: 8, stampingMinHoleToEdge: 1.5,
        minHoleDiameter: 1, maxPartSizeX: 2000, maxPartSizeY: 1000,
      },
      note: '通用冲压参考值 — 必须由企业确认后才能用于规则判定',
      verified: false,
    },
    'mold': {
      values: {
        minDraftAngle: 1, maxDraftAngle: 15,
        undercutSupported: false, minHoleDiameter: 1,
      },
      note: '通用注塑模具参考值 — 必须由企业确认后才能用于规则判定',
      verified: false,
    },
  };

  function ensureDefaults(){
    load();
    let added = 0;
    const store = entStore('*');
    for (const [pk, def] of Object.entries(DEFAULT_REFERENCE)){
      if (!store[pk]){
        store[pk] = {
          process: pk,
          enterprise: '*',
          values: Object.assign({}, def.values),
          verified: false,
          note: def.note,
          updatedAt: Date.now(),
          scope: { enterprise: '*', project: '*' },
        };
        added++;
      }
    }
    if (added) save();
    return added;
  }
  ensureDefaults();

  window.CADProcessCapability = {
    CAPABILITY_FIELDS, PROCESS_TYPES,
    get, getRaw, set, verify, revoke,
    isVerified, claimsCapability,
    list, listVerified, remove,
    setScope, getScope, exportAll,
    VERSION: '1.6.0',
  };
})();
