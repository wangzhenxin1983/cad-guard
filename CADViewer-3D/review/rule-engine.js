// CADReview 模块 —— 机械图纸硬规则审查 V0.21.0
// 纯本地规则检查，不调用 LLM、不联网；结果在图面可点击定位。
// 设计约束：
//   - 只读 state.model，绝不修改图纸（不产生 undo 记录）
//   - 复用主程序的 getG / cleanDxfText / selectEntity / render / showModal
//   - 属性块 ATTRIB/ATTDEF 已纳入文本采集；未引用块定义不会参与标题栏审计
'use strict';
(function(){
  if (window.CADReview) return;   // 防重复注入

  // ---------- 常量 ----------
  const MODULE_VERSION = '0.21.0';
  const LEVEL = { error: '错误', warn: '警告', info: '提示' };
  const COLOR = { error: '#d9534f', warn: '#e0a03a', info: '#4a9eff' };
  const MAX_PER_RULE = 40;        // 单条规则最多输出条数，防刷屏
  const IGNORE_KEY = 'cad_review_ignored_v1';
  let _ignored = new Set();
  try { const raw = localStorage.getItem(IGNORE_KEY); if (raw) _ignored = new Set(JSON.parse(raw)); } catch(_e) {}
  function issueKey(it){ return String((it && it.rule) || '') + '|' + String((it && it.title) || ''); }
  function issueInstanceKey(it){
    let loc = '';
    if (it && it.ent){
      const c = centerOf(it.ent);
      const x = c && Number.isFinite(Number(c[0])) ? Number(c[0]).toFixed(2) : '';
      const y = c && Number.isFinite(Number(c[1])) ? Number(c[1]).toFixed(2) : '';
      loc = [it.ent.type || '', getG(it.ent, 8) || '0', x, y].join('@');
    }
    if (!loc) loc = 'detail@' + String((it && it.detail) || '').slice(0, 240);
    return issueKey(it) + '|' + loc;
  }
  function saveIgnored(){ try { localStorage.setItem(IGNORE_KEY, JSON.stringify(Array.from(_ignored))); } catch(_e) {} }
  function clearIgnored(){ _ignored.clear(); saveIgnored(); }

  // ---------- 审查工艺范围 ----------
  // 工艺相关规则不能根据几何或文字自动猜测工艺。未勾选时不执行对应规则。
  const PROCESS_KEY = 'cad_review_processes_v1';
  const PROCESS_DEFS = [
    { id: 'sheet', label: '钣金/冲压' },
    { id: 'laser', label: '激光切割' },
    { id: 'cnc',   label: 'CNC 加工' },
    { id: 'print', label: '3D 打印（FDM）' },
    { id: 'mold',  label: '模具/注塑' },
  ];
  const PROCESS_LABELS = Object.fromEntries(PROCESS_DEFS.map(p => [p.id, p.label]));
  let selectedProcesses = [];
  try {
    const raw = localStorage.getItem(PROCESS_KEY);
    if (raw) selectedProcesses = JSON.parse(raw).filter(id => PROCESS_LABELS[id]);
  } catch(_e) { selectedProcesses = []; }
  function saveProcesses(){ try { localStorage.setItem(PROCESS_KEY, JSON.stringify(selectedProcesses)); } catch(_e) {} }
  function processSummary(){
    const names = selectedProcesses.map(id => PROCESS_LABELS[id]).filter(Boolean);
    return names.length ? '通用规范 + ' + names.join('、') : '仅通用图纸规范（未选择加工工艺）';
  }
  function issueProcesses(rule){
    const r = String(rule || '');
    if (r.startsWith('3D打印-')) return ['print'];
    if (r.startsWith('CNC-')) return ['cnc'];
    if (r.startsWith('注塑-')) return ['mold'];
    if (r.startsWith('激光切割-') || r === '工艺性-激光切割') return ['laser'];
    if (r.startsWith('钣金-') || r === '工艺性-冲压' || r === '工艺性-薄壁') return ['sheet'];
    if (r === '规范-最小边距') return ['sheet', 'laser'];
    if (r === '工艺性-清角' || r === '工艺性-圆角' || r === '工艺性-深孔' ||
        r === '工艺性-孔加工' || r === '工艺性-精度' || r.startsWith('工艺性-螺纹')) return ['cnc'];
    return [];
  }
  function filterIssuesByProcess(issues, procs){
    const enabled = new Set(procs || selectedProcesses);
    return (issues || []).filter(it => {
      const scopes = issueProcesses(it.rule);
      return !scopes.length || scopes.some(p => enabled.has(p));
    });
  }

  // 模块分流（纯函数，供回归直接喂混合 issues 验证隔离；module 合法性由 run 入口校验）
  function filterIssuesByModule(issues, mod){
    if (!mod || mod === 'all') return (issues || []).slice();
    return (issues || []).filter(it => reviewModuleOf(it) === mod);
  }

  // 第一阶段：模块与术语拆分。category 保留原值（历史兼容），reviewModule 为唯一模块标识。
  const REVIEW_CATEGORY_LABELS = { design: '图纸规范性审查', manufacturing: '可加工性审查' };
  const MODULE_OF_CATEGORY = { design: 'drawing-standard', manufacturing: 'manufacturability' };
  const REVIEW_MODULE_LABELS = { 'drawing-standard': '图纸规范性审查', manufacturability: '可加工性审查', all: '全部审查' };
  function reviewModuleOf(it){
    if (it && it.reviewModule) return it.reviewModule;
    return MODULE_OF_CATEGORY[reviewCategory(it)] || 'drawing-standard';
  }
  const MANUFACTURING_RULES = new Set([
    '工艺性-材料', '工艺性-精度', '工艺性-孔加工', '工艺性-清角',
    '工艺性-螺纹底孔', '工艺性-倒角规范', '工艺性-焊缝规范',
    '工艺性-沉头沉孔', '工艺性-中心孔', '工艺性-细牙螺纹',
    '工艺性-深孔', '规范-孔间距', '规范-最小边距', '工艺性-螺纹',
    '工艺性-激光切割', '工艺性-冲压', '工艺性-薄壁', '工艺性-圆角',
    '规范-孔阵列', '规范-零面积轮廓', '钣金-孔到折弯距离',
    '工艺性-焊缝标注', '激光切割-开轮廓',
  ]);
  function reviewCategory(issue){
    if (issue && issue.category) return issue.category;
    const r = String((issue && issue.rule) || '');
    if (/^(CNC-|3D打印-|注塑-|激光切割-|钣金-)/.test(r) || MANUFACTURING_RULES.has(r)) return 'manufacturing';
    return 'design';
  }

  // enrichIssues：统一补齐扩展字段（阶段 2 生产化改造 V2）
  // 为每条 issue 注入 issueId / ruleId / severity / category / confidence / disposition / standards / processScope
  // 规则元数据来自 RULE_META + RULE_NAME_CN_MAP（review/rule-registry.js，必须在本文件之前内联）
  function enrichIssues(issues){
    let seq = 0;
    for (const it of issues){
      it._seq = ++seq;  // 稳定排序辅助

      // issueId：基于 rule + title + ent 哈希（短 hash，可溯源）
      const key = issueInstanceKey(it) || (it.rule + '::' + it.title);
      const legacyKey = issueKey(it) || (it.rule + '::' + it.title);
      it.issueId = it.issueId || ('I-' + Math.abs(hashStr(key)).toString(36).slice(0, 8));
      it.legacyIssueId = 'I-' + Math.abs(hashStr(legacyKey)).toString(36).slice(0, 8);

      // 从 RULE_META 查元数据（四级匹配策略，显式优先于模糊）
      const rawRule = String(it.rule || '');
      let metaKey = null;

      // [1] 显式中文名映射（优先）
      if (typeof RULE_NAME_CN_MAP !== 'undefined' && RULE_NAME_CN_MAP[rawRule]){
        const mapped = RULE_NAME_CN_MAP[rawRule];
        if (Array.isArray(mapped)){
          // 重复组：用 title 关键词二次 disambiguation
          const disamb = (typeof RULE_DISAMBIGUATION !== 'undefined') ? RULE_DISAMBIGUATION[rawRule] : null;
          const titleStr = String(it.title || '');
          if (disamb){
            // 遍历 disamb 里每个候选 key 的关键词列表，找第一个 title 命中的
            for (const [candKey, kws] of Object.entries(disamb)){
              if (kws.some(kw => titleStr.includes(kw))){
                metaKey = candKey; break;
              }
            }
          }
          if (!metaKey) metaKey = mapped[0];  // 没命中关键词，取第一个兜底
        } else {
          metaKey = mapped;
        }
      }

      // [2] 直接命中 RULE_META 驼峰名（rule 本身就是驼峰的情况）
      if (!metaKey && RULE_META[rawRule]) metaKey = rawRule;

      // [3] 双向 includes 模糊匹配（兜底）
      if (!metaKey){
        for (const [mk, mv] of Object.entries(RULE_META)){
          const labelLower = String(mv.ruleLabel || mk).toLowerCase();
          const ruleLower = rawRule.toLowerCase();
          if (labelLower === ruleLower || labelLower.includes(ruleLower) || ruleLower.includes(labelLower)){
            metaKey = mk; break;
          }
        }
      }

      const meta = metaKey ? RULE_META[metaKey] : null;
      if (meta){
        it.ruleId = meta.id;           // R1-R70
        it.category = it.category || meta.category;
        it.severity = it.severity || meta.severity;
        it.processScope = it.processScope || meta.processScope || [];
        it.standardReference = it.standardReference || (meta.standards || []).join(', ');
        it.evidenceRequired = meta.evidenceRequired || [];
        it.allowAIExplain = meta.allowAIExplain !== false;
      } else {
        // 兜底：内部错误等不在 RULE_META 里的规则
        it.ruleId = it.ruleId || 'RX';
        it.category = it.category || reviewCategory(it);
        it.severity = it.severity || it.level;
        it.processScope = it.processScope || [];
      }

      // 模块标识：由 category 派生，category 原值保持不变（旧会话/报告兼容）
      it.reviewModule = reviewModuleOf(it);

      // 置信度：默认 0.8（规则判断确定性），几何类略高，纯文本类略低
      it.confidence = it.confidence || (
        (meta && meta.evidenceRequired && meta.evidenceRequired.includes('geometry')) ? 0.85 : 0.75
      );

      // disposition：从持久化存储恢复（阶段 2 整改清单），否则默认 open
      const dispKey = 'cad_review_dispositions_v1';
      try {
        const _disps = it.__dispsCache || (function(){
          try { return JSON.parse(localStorage.getItem(dispKey) || '{}'); } catch(_e) { return {}; }
        })();
        const dispEntry = _disps[it.issueId] || _disps[it.legacyIssueId];
        if (dispEntry){
          const stored = dispEntry.status || 'open';
          if (['fixed','pending-verification','verified','closed'].includes(stored)){
            it.reopened = true;
            it.disposition = 'open';
            it.dispositionReason = '重新检出';
            it.dispositionNote = '上一审查版本标记为已处理，但本次审查仍命中';
          } else {
            it.disposition = stored;
            if (dispEntry.reason) it.dispositionReason = dispEntry.reason;
            if (dispEntry.note) it.dispositionNote = dispEntry.note;
          }
        }
      } catch(_e) {}
      it.disposition = it.disposition || 'open';
    }
    // RULE_META 缺失告警（开发时用，不影响生产）
    if (typeof RULE_META === 'undefined'){
      console.warn('[CADReview] RULE_META 未加载，请在 build 时先内联 review/rule-registry.js');
    }
  }

  function hashStr(s){
    let h = 0; for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return h;
  }

  // 标题栏字段：机械图纸 GB/T 10609 常见栏目
  // cn 仅含中文栏目名 —— 用于判定「是否真的存在中文标题栏」；re 含英文别名，仅用于缺失检查。
  // 英文图框（SCALE/REV/DATE）不能作为中文标题栏存在的证据，否则会连报「缺少图号/材料」。
  const TB_FIELDS = [
    { name: '图号',     re: /图\s*号|图样代号|DWG\s*NO/i, cn: /图\s*号|图样代号/,      level: 'warn' },
    { name: '零件名称', re: /名\s*称|零件名|零(部)?件/i,   cn: /名\s*称|零件名|零(部)?件/, level: 'warn' },
    { name: '材料',     re: /材\s*料|MATERIAL/i,           cn: /材\s*料/,               level: 'warn' },
    { name: '比例',     re: /比\s*例|SCALE/i,              cn: /比\s*例/,               level: 'warn' },
    { name: '设计',     re: /设\s*计|DESIGN/i,             cn: /设\s*计/,               level: 'info' },
    { name: '审核',     re: /审\s*核|审\s*查|CHECK/i,       cn: /审\s*核|审\s*查/,       level: 'info' },
    { name: '日期',     re: /日\s*期|DATE/i,               cn: /日\s*期/,               level: 'info' },
    { name: '重量',     re: /重\s*量|WEIGHT/i,             cn: /重\s*量/,               level: 'info' },
    { name: '张次',     re: /共\s*\d*\s*张|第\s*\d+\s*张/i, cn: /共\s*\d*\s*张|第\s*\d+\s*张/, level: 'info' },
  ];

  // ---------- 工具 ----------
  function num(v, d){
    const n = parseFloat(v);
    return isFinite(n) ? n : d;
  }
  function round2(v){ return Math.round(v * 100) / 100; }

  // 从标注文字里取长度值：'<>' / '100' / '100±0.1' / 'ø50' / '50+0.02-0.01'
  // 以文字值为准：块内标注的实测值受块缩放影响，与文字不成比例，不能用来反证文字错误。
  // 返回 null 表示该标注不是长度（螺纹、配作、倒角等）。
  function parseDimValue(text, meas){
    const fallback = (meas != null && isFinite(meas) && meas > 0) ? meas : null;
    if (!text) return fallback;
    let t = String(text).replace(/<[^>]*>/g, '').replace(/\s+/g, '');
    if (!t || t === '<>') return fallback;
    // 螺纹 / 配作 / 倒角等非长度标注
    if (/M\d|配作|研配|展开|折弯|[×xX*]\s*\d/i.test(t)) return null;
    t = t.replace(/^[⌀øΦφ]/, '');           // 直径前缀
    // 核心修复（v0.12.1）：先剔除公差后缀（带 ± + − 号的数字是公差值的强信号）
    // 再剔配合代号（H7/g6 里的字母+数字组合），剩余文字里的第一个正数就是基本尺寸
    t = t.replace(/[±+\-]\d+(?:\.\d+)?/g, '');     // ±0.05 / +0.1 / -0.03 公差值
    t = t.replace(/[A-Ha-h]{1,2}\d+(?:\.\d+)?/g, ''); // H7 / g6 / H7/g6 配合代号
    t = t.replace(/[A-Za-z]/g, '');                   // 剩余字母
    t = t.replace(/[⌀øΦφ]/g, '');                    // 残留 Ø 前缀
    if (!t) return fallback;
    const m = t.match(/\d+(?:\.\d+)?/);
    if (!m) return fallback;
    const v = parseFloat(m[0]);
    return isFinite(v) && v > 0 ? v : fallback;
  }

  // ---------- 采集 ----------
  // 全部标注（含直径/半径/角度）；axis 仅对线性/对齐标注有意义
  function collectDims(model){
    const out = [];
    for (const ent of model.entities){
      if (!ent || ent.type !== 'DIMENSION') continue;
      const t = (parseInt(getG(ent, 70), 10) || 0) & 7;
      const p13 = [num(getG(ent, 13), 0), num(getG(ent, 23), 0)];
      const p14 = [num(getG(ent, 14), 0), num(getG(ent, 24), 0)];
      const p10 = [num(getG(ent, 10), null), num(getG(ent, 20), null)];
      const p11 = [num(getG(ent, 11), null), num(getG(ent, 21), null)];
      let a0 = p13[0], b0 = p14[0], a1 = p13[1], b1 = p14[1];
      // 端点缺失/重合时退回尺寸线点
      if (Math.abs(a0 - b0) < 1e-9 && Math.abs(a1 - b1) < 1e-9){
        a0 = p10[0] == null ? 0 : p10[0]; b0 = a0;
        a1 = p10[1] == null ? 0 : p10[1]; b1 = a1;
      }
      const dx = Math.abs(b0 - a0), dy = Math.abs(b1 - a1);
      const axis = dx >= dy ? 'h' : 'v';
      const raw = axis === 'h' ? [a0, b0] : [a1, b1];
      const lo = Math.min(raw[0], raw[1]), hi = Math.max(raw[0], raw[1]);
      const meas = num(getG(ent, 42), Math.hypot(b0 - a0, b1 - a1));
      const text = cleanDxfText(getG(ent, 1) || '');
      out.push({
        ent, dimType: t, axis, a: lo, b: hi, span: hi - lo, meas,
        skew: t === 0 && dx > 1e-9 && dy > 1e-9,
        text, value: parseDimValue(text, meas),
        linePos: p10, textPos: p11, layer: getG(ent, 8) || '0',
      });
    }
    return out;
  }

  // 全部文本（顶层 + 块内，标题栏常在块里；属性块 ATTRIB/ATTDEF 单独识别 tag 与值）
  // 只审计「真正被引用」的块定义：DWG→DXF 后常残留大量未插入的模板块
  // （如 Frame A3、SW_NOTE_1）。它们不显示在图面上，正文坐标也只是块内局部坐标，
  // 既会带来误报，也无法定位。顶层 INSERT 起算，再展开嵌套引用。
  function usedBlocks(model){
    const used = new Set();
    const add = (set, ents) => {
      for (const e of ents || []){
        if (e.type !== 'INSERT') continue;
        const n = (getG(e, 2) || '').trim();
        if (n) set.add(n);
      }
    };
    add(used, model.entities);
    for (let i = 0; i < 8; i++){
      const before = used.size;
      for (const n of Array.from(used)) add(used, model.blocks && model.blocks[n]);
      if (used.size === before) break;
    }
    return used;
  }

  // 块内实体的定位信息：块内坐标不是世界坐标，点击报告必须换算到插入点，
  // 否则会跳到图面空白处。WeakMap 只在审查期间填充，不改动模型。
  const _blkOf = new WeakMap();

  function collectTexts(model){
    const list = [];
    const take = (ents, blkName) => {
      for (const e of ents || []){
        if (!e) continue;
        if (blkName) _blkOf.set(e, blkName);
        // 属性块：组 2 = 栏目名（tag），组 1/3 = 值
        if (e.type === 'ATTRIB' || e.type === 'ATTDEF'){
          const tag = cleanDxfText(getG(e, 2) || '').trim();
          let val = '';
          for (const g of e.groups) if (g[0] === 3) val += g[1];
          val = cleanDxfText(val + (getG(e, 1) || '')).trim();
          if (!tag && !val) continue;
          const obj = { text: (tag + ' ' + val).trim(), ent: e, tag, val };
          // 给属性块也补 bbox（用插入点 + 组码 40 字高）
          if (typeof window !== 'undefined' && window.CADStructured){
            obj.bbox = window.CADStructured.getTextBBox(e);
          } else {
            const x = Number(getG(e, 10)) || 0, y = Number(getG(e, 20)) || 0;
            const h = Number(getG(e, 40)) || 2.5;
            obj.bbox = { x0: x, y0: y - h, x1: x + h * 4, y1: y, cx: x + h * 2, cy: y - h/2, w: h * 4, h, text: tag + ' ' + val };
          }
          list.push(obj);
          continue;
        }
        if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
        let t = '';
        for (const g of e.groups) if (g[0] === 3) t += g[1];
        t += getG(e, 1) || '';
        if (!t) continue;
        const txt = cleanDxfText(t);
        if (txt){
          const obj = { text: txt, ent: e, tag: '', val: '' };
          // 补 bbox（阶段 3：结构化抽取依赖）
          if (typeof window !== 'undefined' && window.CADStructured){
            obj.bbox = window.CADStructured.getTextBBox(e);
          } else {
            const x = Number(getG(e, 10)) || 0, y = Number(getG(e, 20)) || 0;
            const h = Number(getG(e, 40)) || 2.5;
            obj.bbox = { x0: x, y0: y - h, x1: x + h * txt.length * 0.7, y1: y, cx: x + h * txt.length * 0.35, cy: y - h/2, w: h * txt.length * 0.7, h, text: txt };
          }
          list.push(obj);
        }
      }
    };
    take(model.entities, null);
    const used = usedBlocks(model);
    for (const k in (model.blocks || {})) if (used.has(k)) take(model.blocks[k], k);
    return list;
  }

  // ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  // ┃  第一组：设计规范规则（DESIGN STANDARDS）                       ┃
  // ┃  判定图纸本身是否符合工程标准，不依赖制造工艺能力。            ┃
  // ┃  适用所有 CAD 文件：DWG / DXF / PDF 文本层 / STEP(2D 投影)    ┃
  // ┃  共 42 条规则                                                 ┃
  // ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

  // ---------- 规则 1：重复 / 矛盾标注 ----------
  function ruleDuplicateDims(dims){
    const groups = new Map();
    const posKey = v => Number.isFinite(v) ? v.toFixed(2) : 'na';
    for (const d of dims){
      if (d.dimType > 1 || d.span < 1e-6) continue;
      // 相同测量区间可能在上/下或左/右两条尺寸线上重复标注，
      // 只有区间、尺寸线位置、文字位置和图层同时重合，才算同一视觉位置。
      const lp = (d.linePos || []).map(posKey).join(',');
      const tp = (d.textPos || []).map(posKey).join(',');
      const view = viewIdOf(d.ent) || 'na';
      const k = d.axis + '|' + d.a.toFixed(2) + '|' + d.b.toFixed(2) + '|' + lp + '|' + tp + '|' + (d.layer || '0') + '|' + view;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(d);
    }
    const issues = [];
    for (const [, arr] of groups){
      if (arr.length < 2) continue;
      const vals = arr.map(d => d.value).filter(v => v != null);
      const same = vals.length === arr.length && vals.every(v => Math.abs(v - vals[0]) < 1e-6);
      const texts = new Set(arr.map(d => (d.text || '').trim()));
      // 文字完全一样 → 重复标注；数值不同 → 同一位置矛盾标注（更严重）
      const dupText = texts.size === 1;
      if (same && dupText){
        issues.push({
          level: 'warn', rule: '重复标注',
          title: `同一位置有 ${arr.length} 个相同标注`,
          detail: `值 ${vals[0]}，位置 ${arr[0].axis === 'h' ? 'X' : 'Y'} = ${arr[0].a}~${arr[0].b}（图层 ${arr[0].layer || '0'}）。` +
                  `若确为「尺寸+公差」分层标注可忽略。`,
          ent: arr[1].ent,
        });
      } else if (!same){
        issues.push({
          level: 'error', rule: '矛盾标注',
          title: `同一位置存在不同尺寸值`,
          detail: `位置 ${arr[0].axis === 'h' ? 'X' : 'Y'} = ${arr[0].a}~${arr[0].b}，` +
                  `值分别为 ${arr.map(d => d.value == null ? '(无法解析)' : d.value).join(' / ')}。`,
          ent: arr[0].ent,
        });
      }
      if (issues.length >= MAX_PER_RULE) break;
    }
    return issues;
  }

  // ---------- 规则 2：尺寸链闭合 ----------
  // 若某标注覆盖的区间能被若干小标注「铺满」，则小标注文字值之和应等于该标注值。
  function ruleDimChains(dims){
    const issues = [];
    const usable = dims.filter(d => d.dimType <= 1 && d.span > 1e-6 && d.value != null);
    for (const w of usable){
      if (issues.length >= MAX_PER_RULE) break;
      const tol = Math.max(0.05, w.span * 1e-3);
      const inner = usable.filter(s =>
        s !== w && s.axis === w.axis &&
        s.a >= w.a - tol && s.b <= w.b + tol &&
        s.span < w.span - tol
      );
      if (inner.length < 2) continue;

      // 贪心铺满：每次选“能接上当前进度且伸得最远”的段
      let cur = w.a, used = [], ok = true, guard = 0;
      while (cur < w.b - tol && guard++ < 200){
        let best = null;
        for (const s of inner){
          if (s.a <= cur + tol && s.b > cur + tol * 0.5){
            if (!best || s.b > best.b) best = s;
          }
        }
        if (!best){ ok = false; break; }
        used.push(best); cur = best.b;
      }
      if (!ok || cur < w.b - tol || used.length < 2) continue;

      const sum = used.reduce((t, s) => t + s.value, 0);
      const diff = Math.abs(sum - w.value);
      if (diff > Math.max(0.02, w.span * 1e-4)){
        issues.push({
          level: 'error', rule: '尺寸链不闭合',
          title: `分段尺寸之和与总尺寸不符（差 ${fmtNum(diff)}）`,
          detail: `${used.length} 段之和 = ${fmtNum(sum)}，总尺寸 = ${fmtNum(w.value)}` +
                  `（${w.axis === 'h' ? '水平' : '垂直'}，区间 ${fmtNum(w.a)}~${fmtNum(w.b)}）。`,
          ent: w.ent,
        });
      }
    }
    return issues;
  }

  function fmtNum(v){
    return (Math.round(v * 1000) / 1000).toString();
  }

  // ---------- 规则 3：公差缺失 ----------
  // 机械图常规做法：个别尺寸标公差，其余由技术要求统一规定「未注公差」。
  // 因此仅在「图内没有任何未注公差声明」且未标公差的尺寸达到阈值时提示，并合并为一条。
  const TOL_MARK = /±|%%p|\+\s*\d|-\s*0?\.\d/;                                      // 对称 / 上下偏差
  const FIT_CODE = /[0-9Φφø⌀)）]\s*(?:[A-Z]{1,2}\d{1,2}|[a-z]{1,2}\d{1,2})(?![0-9])/;  // H7 / h6 / js6
  const THREAD = /(^|[^0-9])M\d+(?:[×xX*]\d+(?:\.\d+)?)?/;                          // M8 / M10×1.5
  const SPECIAL = /配作|研配|按.*加工|展开|折弯/;
  const NOTOL_DECL = /未注(尺寸)?公差|一般公差|未注形位公差|GB\s*\/?\s*T\s*(1804|1184)|1804|1184/i;
  // ANSI/ASME 默认公差表识别：标题栏表格里有 PLACE（小数位）列 + 多个 ±X.XXX 公差值
  function hasAnsiTolTable(texts){
    const all = texts.map(t => String(t.text||''));
    const joined = all.join('\n');
    // 必须同时有 PLACE（或 PLACES）和至少 3 个对称公差值 ±X.XXX
    const placeCount = (joined.match(/\bPLACES?\b/i) || []).length;
    const tolValues = joined.match(/±\d+\.\d+/g) || [];
    const tolCount = tolValues.length;
    return placeCount >= 1 && tolCount >= 3;
  }

  function hasTolerance(text){
    return !!text && (TOL_MARK.test(text) || FIT_CODE.test(text));
  }

  function ruleMissingTolerance(dims, texts){
    // 有未注公差声明（GB/T 1804 等）OR 有 ANSI/ISO 默认公差表 → 不提示
    const joined = texts.map(t => String(t.text||'')).join('\n');
    if (NOTOL_DECL.test(joined) || hasAnsiTolTable(texts)) return [];
    const bare = [];
    for (const d of dims){
      if (d.dimType !== 0 && d.dimType !== 1 && d.dimType !== 3) continue;  // 线性/对齐/直径
      const txt = (d.text || '').trim();
      // 注意：DWG 中尺寸文字常为 '<>' 或空（表示取测量值），这类仍是正常尺寸，必须参与检查
      const isAuto = !txt || txt === '<>';
      const shown = isAuto ? fmtNum(d.meas) : txt;
      if (THREAD.test(txt) || SPECIAL.test(txt)) continue;    // 螺纹/配作等不要求公差
      if (hasTolerance(txt)) continue;
      bare.push({ d, shown });
    }
    if (bare.length < 3) return [];
    const sample = bare.slice(0, 5).map(x => `「${x.shown}」`).join('、');
    return [{
      level: 'warn', rule: '公差缺失',
      title: `${bare.length} 个尺寸未标注公差，且图中未见未注公差规定`,
      detail: `示例：${sample}${bare.length > 5 ? ' 等' : ''}。` +
              `若已在技术要求中写明「未注公差按 GB/T 1804-m」「ISO 2768-1」，` +
              `或标题栏带 ANSI/ASME 默认公差表（±X.XXX / N PLACES），可忽略本项。`,
      ent: bare[0].d.ent,
    }];
  }

  // ---------- 规则 4：标题栏完整性 ----------
  // 关键设计：先确认「是否为可读的文字标题栏」，再判缺失。
  // 机械图框常为纯图形/英文模板/属性块定义异常，若无核心栏目就直接判缺失会产生大量误报。
  const CORE_FIELDS = ['图号', '零件名称', '材料', '比例'];

  function ruleTitleBlock(texts){
    if (!texts.length){
      return [{ level: 'info', rule: '标题栏', title: '图中没有可读文字',
                detail: '无法检查标题栏（可能是纯几何图，或文字以图形方式绘制）。', ent: null }];
    }
    const joined = texts.map(t => t.text).join('\n');
    const tagJoined = texts.filter(t => t.tag).map(t => t.tag).join('\n');
    const hit = (re) => re.test(joined) || re.test(tagJoined);

    const found = new Map(TB_FIELDS.map(f => [f.name, hit(f.re)]));
    // 中文核心栏目才是「存在中文标题栏」的证据
    const cnCore = CORE_FIELDS.filter(n => {
      const f = TB_FIELDS.find(x => x.name === n);
      return f && hit(f.cn);
    }).length;
    if (cnCore === 0){
      return [{ level: 'info', rule: '标题栏',
                title: '未识别到标题栏核心栏目（图号 / 材料 / 比例 / 名称）',
                detail: '图框可能为纯图形、英文模板或属性块定义不完整，本项不做缺失判定以避免误报。',
                ent: null }];
    }

    const issues = [];
    // 3a. 必需栏目缺失逐条报（warn），常见栏目缺失合并成一条（info），避免刷屏
    const infoMissing = [];
    for (const f of TB_FIELDS){
      if (found.get(f.name)) continue;
      if (f.level !== 'warn'){ infoMissing.push(f.name); continue; }
      issues.push({
        level: 'warn', rule: '标题栏',
        title: `缺少「${f.name}」栏`,
        detail: '机械图纸标题栏必需栏目，请确认是否漏填或使用了非标准标题栏。',
        ent: null,
      });
    }
    if (infoMissing.length){
      issues.push({
        level: 'info', rule: '标题栏',
        title: `缺少常见栏目：${infoMissing.join('、')}`,
        detail: '这些栏目在多数企业模板中存在，缺失时请确认是否被模板省略。',
        ent: null,
      });
    }
    // 3b. 核心栏目有定义但值为空（属性块实例）
    const seen = new Set();
    for (const t of texts){
      if (!t.tag || t.val) continue;
      for (const f of TB_FIELDS){
        if (CORE_FIELDS.indexOf(f.name) < 0) continue;
        if (!f.re.test(t.tag)) continue;
        const k = f.name + '|' + t.tag;
        if (seen.has(k)) continue;
        seen.add(k);
        issues.push({
          level: 'warn', rule: '标题栏',
          title: `「${f.name}」栏为空`,
          detail: `属性「${t.tag}」已定义但没有填写内容。`,
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 5：形位公差基准引用 ----------
  // DXF TOLERANCE 实体组码 1 存公差框文字，形如：
  //   {\Fgdt;j}%%v{\Fgdt;n}0.05{\Fgdt;m}%%v%%vA%%vB
  // %%v 为分隔符，末尾的单个大写字母即基准引用。
  const FCF_STRIP = /\{[^}]*\}/g;

  function fcfDatums(text){
    if (!text) return [];
    const parts = String(text).replace(FCF_STRIP, '').split(/%%v/i);
    return parts.map(s => s.trim().toUpperCase()).filter(s => /^[A-Z]$/.test(s));
  }

  // 基准符号识别：三类来源
  //   1) 块内的单字母：块名含 datum/基准，或该字母位于块内的方框中；
  //      基准符号常整体做成块（方框+字母+引线+三角），必须进块里找；
  //   2) 顶层方框内的单字母（基准符号被炸开成独立图元的情形）；
  //   3) 其余顶层单字母文本；若连续 4 个以上（A、B、C、D…），判为图框分区字母整体排除。
  function rectsOf(ents){
    const rects = [];
    for (const e of ents || []){
      if (e.type !== 'LWPOLYLINE' && e.type !== 'POLYLINE') continue;
      const flag = parseInt(getG(e, 70) || 0, 10);
      if (!(flag & 1)) continue;                        // 必须闭合
      const xs = [], ys = [];
      for (const g of (e.groups || [])){
        if (g[0] === 10) xs.push(Number(g[1]));
        else if (g[0] === 20) ys.push(Number(g[1]));
      }
      const xv = xs.filter(isFinite), yv = ys.filter(isFinite);
      if (xv.length < 3 || xv.length !== yv.length) continue;
      rects.push({ x0: Math.min(...xv), x1: Math.max(...xv), y0: Math.min(...yv), y1: Math.max(...yv) });
    }
    return rects;
  }

  // 方框也可能是 4 条 LINE 拼成的（SolidWorks / CAXA 常见），补一条按线段组合的判定
  function segsOf(ents){
    const h = [], v = [];
    for (const e of ents || []){
      if (e.type !== 'LINE') continue;
      const x1 = Number(getG(e, 10)), y1 = Number(getG(e, 20));
      const x2 = Number(getG(e, 11)), y2 = Number(getG(e, 21));
      if (![x1, y1, x2, y2].every(isFinite)) continue;
      if (Math.abs(y2 - y1) < 1e-6) h.push({ y: y1, x0: Math.min(x1, x2), x1: Math.max(x1, x2) });
      else if (Math.abs(x2 - x1) < 1e-6) v.push({ x: x1, y0: Math.min(y1, y2), y1: Math.max(y1, y2) });
    }
    return { h, v };
  }

  // 文字是否被 4 条正交线段围成的小方框包住
  function lineBoxHit(x, y, hh, segs){
    if (!isFinite(x) || !isFinite(y)) return false;
    const win = hh * 6;
    const H = [], V = [];
    for (const s of segs.h) if (Math.abs(s.y - y) <= win && s.x0 <= x + win && s.x1 >= x - win) H.push(s);
    for (const s of segs.v) if (Math.abs(s.x - x) <= win && s.y0 <= y + win && s.y1 >= y - win) V.push(s);
    for (const top of H) for (const bot of H){
      if (top === bot || top.y <= bot.y) continue;
      const hgt = top.y - bot.y;
      if (hgt < hh * 0.7 || hgt > hh * 8) continue;
      if (!(bot.y - hh * 0.6 <= y && y <= top.y + hh * 0.3)) continue;
      for (const lf of V) for (const rt of V){
        if (lf === rt || lf.x >= rt.x) continue;
        const wid = rt.x - lf.x;
        if (Math.abs(wid - hgt) > Math.max(wid, hgt) * 0.35) continue;      // 近似正方形
        if (!(lf.x - hh * 0.6 <= x && x <= rt.x + hh * 0.6)) continue;
        const tol = hgt * 0.35;
        if (!(top.x0 <= lf.x + tol && top.x1 >= rt.x - tol)) continue;      // 上下边覆盖左右边
        if (!(bot.x0 <= lf.x + tol && bot.x1 >= rt.x - tol)) continue;
        if (!(lf.y0 <= bot.y + tol && lf.y1 >= top.y - tol)) continue;      // 左右边覆盖上下边
        if (!(rt.y0 <= bot.y + tol && rt.y1 >= top.y - tol)) continue;
        return true;
      }
    }
    return false;
  }

  // 文字插入点是否落在「近似正方形、尺寸与字高匹配」的方框内
  function boxHit(x, y, h, rects){
    if (!isFinite(x) || !isFinite(y)) return false;
    const pad = (h || 2.5) * 0.6;
    for (const r of rects){
      const w = r.x1 - r.x0, hh = r.y1 - r.y0;
      if (w <= 0 || hh <= 0) continue;
      if (Math.abs(w - hh) > Math.max(w, hh) * 0.35) continue;
      if (w < h * 0.8 || w > h * 8) continue;
      if (x < r.x0 - pad || x > r.x1 + pad || y < r.y0 - pad || y > r.y1 + pad) continue;
      return true;
    }
    return false;
  }

  // 圆形基准符号（部分图纸把字母圈在圆里）：CIRCLE 或圆弧拼成的整圆
  function circlesOf(ents){
    const out = [];
    const groups = [];
    for (const e of (ents || [])){
      if (e.type === 'CIRCLE'){
        const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
        if (isFinite(cx) && isFinite(cy) && r > 0) out.push({ x: cx, y: cy, r, e });
      } else if (e.type === 'ARC'){
        const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
        const a0 = Number(getG(e, 50)), a1 = Number(getG(e, 51));
        if (!(isFinite(cx) && isFinite(cy) && r > 0)) continue;
        if (!isFinite(a0) || !isFinite(a1)) continue;
        let d = a1 - a0;
        while (d < 0) d += 360;
        while (d >= 360) d -= 360;
        const key = Math.round(cx * 100) + '|' + Math.round(cy * 100) + '|' + Math.round(r * 100);
        let g = null;
        for (const it of groups) if (it.key === key){ g = it; break; }
        if (!g){ g = { key, x: cx, y: cy, r, sweep: 0 }; groups.push(g); }
        g.sweep += d;
      }
    }
    for (const g of groups) if (g.sweep >= 300) out.push({ x: g.x, y: g.y, r: g.r });
    return out;
  }

  function circleHit(x, y, h, circles){
    if (!isFinite(x) || !isFinite(y) || !circles) return false;
    const hh = h || 2.5;
    // TEXT 的 (10,20) 是基线左端点，不是字母中心；按字高估算字母中心再判「是否在圆内」，
    // 这样基准符号做大一号圆、或文字右对齐/旋转时也能认出。
    const cx0 = x + hh * 0.36, cy0 = y + hh * 0.5;
    for (const c of circles){
      if (c.r < hh * 0.45 || c.r > hh * 6) continue;       // 圆径与字高大致匹配，排除大孔旁的字母
      const dc = Math.sqrt((cx0 - c.x) * (cx0 - c.x) + (cy0 - c.y) * (cy0 - c.y));
      if (dc <= c.r * 1.05) return true;                   // 字母基本居中在圆内
      const d = Math.sqrt((x - c.x) * (x - c.x) + (y - c.y) * (y - c.y));
      if (d <= c.r * 1.35) return true;                    // 插入点略偏（右对齐/旋转文字）也认
    }
    return false;
  }

  function collectDatumMarks(model){
    const fromBlocks = new Set();
    const used = usedBlocks(model);
    for (const name in (model.blocks || {})){
      if (!used.has(name)) continue;                     // 未被引用的块定义不参与
      const ents = model.blocks[name] || [];
      const nameIsDatum = /datum|基准/i.test(name);
      const rects = rectsOf(ents);
      const segs = segsOf(ents);
      const circles = circlesOf(ents);
      const letters = [];
      for (const e of ents){
        if (e.type !== 'TEXT' && e.type !== 'MTEXT' && e.type !== 'ATTRIB' && e.type !== 'ATTDEF') continue;
        const t = cleanDxfText(getG(e, 1) || '').trim().toUpperCase();
        if (!/^[A-Z]$/.test(t)) continue;
        letters.push({
          t,
          x: parseFloat(getG(e, 10)), y: parseFloat(getG(e, 20)),
          h: parseFloat(getG(e, 40)) || 2.5,
        });
      }
      // 基准符号块的典型构成：方框/圆圈 + 单字母 + 实心三角（SOLID），实体总数很少。
      // 有些图纸的圆圈是用样条画的（circleHit 覆盖不到），这里补一条「小体积 + 含样条」的判定。
      const smallSymbol = letters.length === 1 &&
        (ents.some(e => e.type === 'SOLID' || e.type === 'HATCH') ||
         (ents.length <= 8 && ents.some(e => e.type === 'SPLINE')));
      for (const s of letters){
        if (nameIsDatum || smallSymbol || boxHit(s.x, s.y, s.h, rects) ||
            lineBoxHit(s.x, s.y, s.h, segs) || circleHit(s.x, s.y, s.h, circles)) fromBlocks.add(s.t);
      }
      if (nameIsDatum){
        const m = name.toUpperCase().match(/([A-Z])$/);
        if (m) fromBlocks.add(m[1]);
      } else {
        // 基准符号块常直接以字母命名（块名就叫 A / B / C）
        const nm = name.trim().toUpperCase();
        if (nm.length === 1 && /^[A-Z]$/.test(nm)) fromBlocks.add(nm);
      }
    }
    const singles = [];
    for (const e of model.entities){
      if (e.type !== 'TEXT' && e.type !== 'MTEXT' && e.type !== 'ATTRIB') continue;
      const t = cleanDxfText(getG(e, 1) || '').trim().toUpperCase();
      if (!/^[A-Z]$/.test(t)) continue;
      singles.push({
        c: t,
        x: parseFloat(getG(e, 10)), y: parseFloat(getG(e, 20)),
        h: parseFloat(getG(e, 40)) || 2.5,
      });
    }
    const rects = rectsOf(model.entities);
    const segs = segsOf(model.entities);
    const circles = circlesOf(model.entities);
    const boxed = new Set();
    for (const s of singles){
      if (boxHit(s.x, s.y, s.h, rects) || lineBoxHit(s.x, s.y, s.h, segs) ||
          circleHit(s.x, s.y, s.h, circles)) boxed.add(s.c);
    }
    const plain = Array.from(new Set(singles.filter(s => !boxed.has(s.c)).map(s => s.c))).sort();
    const zone = plain.length >= 4 &&
      plain.every((c, i) => i === 0 || c.charCodeAt(0) === plain[i - 1].charCodeAt(0) + 1);
    const letters = new Set(fromBlocks);
    for (const c of boxed) letters.add(c);               // 方框字母必然是基准符号
    if (!zone) for (const c of plain) letters.add(c);
    return { letters, zone, boxed };
  }

  function ruleDatumRefs(model){
    const fcfs = [];
    for (const e of model.entities){
      if (!e || e.type !== 'TOLERANCE') continue;
      const raw = getG(e, 1) || '';
      fcfs.push({ ent: e, datums: fcfDatums(raw) });
    }
    if (!fcfs.length) return [];

    const issues = [];
    const need = new Set();
    for (const f of fcfs){
      if (issues.length >= MAX_PER_RULE) break;
      // 5a. 同一公差框内基准重复
      const seen = new Set(), dup = new Set();
      for (const c of f.datums){
        if (seen.has(c)) dup.add(c);
        seen.add(c);
      }
      if (dup.size){
        issues.push({
          level: 'error', rule: '基准引用',
          title: '形位公差框内基准重复',
          detail: `基准 ${Array.from(dup).join('、')} 在同一个公差框内出现多次（GB/T 1182 不允许）。`,
          ent: f.ent,
        });
      }
      // 5b. 基准数量超过 3
      if (f.datums.length > 3){
        issues.push({
          level: 'warn', rule: '基准引用',
          title: `形位公差框引用了 ${f.datums.length} 个基准`,
          detail: 'GB/T 1182 规定基准最多 3 个，请确认是否多填。',
          ent: f.ent,
        });
      }
      for (const c of f.datums) need.add(c);
    }

    // 5c. 基准符号存在性（仅当能识别到基准符号时判断，避免误报）
    const marks = collectDatumMarks(model);
    if (!marks.letters.size){
      issues.push({
        level: 'info', rule: '基准引用',
        title: `检测到 ${fcfs.length} 个形位公差框，但未识别到基准符号`,
        detail: '基准符号可能以自定义块或图形绘制，本次跳过「引用是否存在」检查；' +
                '框内基准重复与数量检查已完成。',
        ent: fcfs[0].ent,
      });
      return issues;
    }
    const missing = Array.from(need).filter(c => !marks.letters.has(c)).sort();
    if (missing.length){
      issues.push({
        level: 'warn', rule: '基准引用',
        title: `引用了未找到基准符号的基准：${missing.join('、')}`,
        detail: `图中可识别的基准符号为 ${Array.from(marks.letters).sort().join('、')}` +
                (marks.zone ? '（图框分区字母已排除）' : '') +
                '。请确认基准符号是否漏标或使用了非常规画法。',
        ent: fcfs[0].ent,
      });
    }
    return issues;
  }

  // ---------- 规则 6：粗糙度漏标 ----------
  // 实测：机械图的粗糙度多用「粗糙度 1.6」「Ra3.2」等文本 + 图形符号绘制，很少做成块。
  // 判定策略（低误报优先）：
  //   6a 非标准值 —— Ra 必须落在 GB/T 1031 优先数系，标 Ra1.5 这类值直接报
  //   6b 完全缺失 —— 既无任何粗糙度标注、也无「未注粗糙度」声明，才报
  const RA_SERIES = [0.012, 0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.3, 12.5, 25, 50, 100, 200, 400, 800];
  const ROUGH_DECL = /未注\s*(?:表面)?粗糙度|其余\s*(?:表面)?粗糙度|未标注\s*(?:表面)?粗糙度|全部\s*(?:表面)?粗糙度/i;

  function parseRoughness(text){
    const t = String(text).replace(/\s+/g, ' ');
    let m = t.match(/(?:表面)?粗糙度\s*(Ra|Rz)?\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (m) return { kind: (m[1] || 'Ra').toUpperCase() === 'RZ' ? 'Rz' : 'Ra', value: parseFloat(m[2]) };
    m = t.match(/\b(Ra|Rz)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (m) return { kind: m[1].toUpperCase() === 'RZ' ? 'Rz' : 'Ra', value: parseFloat(m[2]) };
    return null;
  }

  function isStdRa(v){
    return RA_SERIES.some(s => Math.abs(v - s) <= s * 0.03);
  }
  function nearestRa(v){
    let best = null, bd = Infinity;
    for (const s of RA_SERIES){
      const d = Math.abs(v - s);
      if (d < bd){ bd = d; best = s; }
    }
    return best;
  }

  // 粗糙度块名识别关键词（AutoCAD 默认块名 + 各 CAD 软件常见自定义名）
  const ROUGH_BLK = /(?:rough|roughness|ra[_-]?sym(?:bol)?|ra[_-]?val(?:ue)?|surface[_-]?(?:finish|rough)|surf[_-]?(?:rough|sym)|粗糙度(?:符号)?|表面粗糙度|Ra(?:[_\s]|$)|ROUGH|RA_SYM|RA_VALUE)/i;

  function ruleRoughness(dims, texts, model){
    const list = [];
    // 先扫所有 texts（TEXT/MTEXT + ATTRIB/ATTDEF + 块内子实体）
    for (const t of texts){
      const r = parseRoughness(t.text);
      if (r && isFinite(r.value) && r.value > 0) list.push({ ...r, ent: t.ent, raw: t.text });
    }
    // 额外扫 INSERT 块引用：块名匹配粗糙度关键词，且块内有标准 Ra 数值
    if (model && model.entities){
      const insRoughBlkNames = new Set();
      for (const e of model.entities){
        if (e.type !== 'INSERT') continue;
        const bname = (e.groups || []).find(g => g[0] === 2)?.[1] || '';
        if (ROUGH_BLK.test(bname)) insRoughBlkNames.add(bname);
      }
      // 进这些块找数值 ATTRIB
      for (const bname of insRoughBlkNames){
        const blk = model.blocks?.[bname];
        if (!blk) continue;
        for (const be of blk){
          if (be.type === 'ATTRIB' || be.type === 'ATTDEF'){
            const r = parseRoughness(
              cleanDxfText((be.groups || []).find(g => g[0] === 2)?.[1] || '') + ' ' +
              cleanDxfText((be.groups || []).find(g => g[0] === 1)?.[1] || '')
            );
            if (r && isFinite(r.value) && r.value > 0) list.push({ ...r, ent: be, raw: bname + ':' + r.value });
          } else if (be.type === 'TEXT' || be.type === 'MTEXT'){
            let txt = '';
            for (const g of (be.groups || [])) if (g[0] === 3) txt += g[1];
            txt += (be.groups || []).find(g => g[0] === 1)?.[1] || '';
            const r = parseRoughness(cleanDxfText(txt));
            if (r && isFinite(r.value) && r.value > 0) list.push({ ...r, ent: be, raw: bname + ':' + r.value });
          }
        }
      }
    }
    const hasDecl = texts.some(t => ROUGH_DECL.test(t.text));
    const issues = [];

    // 6a. 非标准 Ra 值
    if (list.length){
      const bad = new Map();
      for (const r of list){
        if (r.kind !== 'Ra' || isStdRa(r.value)) continue;
        if (!bad.has(r.value)) bad.set(r.value, r);
      }
      if (bad.size){
        const items = Array.from(bad.entries()).map(([v, r]) =>
          `Ra${v}（建议 Ra${nearestRa(v)}）`);
        issues.push({
          level: 'warn', rule: '粗糙度',
          title: `${bad.size} 处粗糙度值为非标准值`,
          detail: items.join('、') + '。GB/T 1031 规定 Ra 应取优先数系值，' +
                  '非标值会造成量具与工艺无法对应。',
          ent: bad.values().next().value.ent,
        });
      }
    }

    // 6b. 完全缺失（有零件图尺寸、却无任何粗糙度信息时才报）
    if (!list.length && !hasDecl && dims.length >= 3){
      issues.push({
        level: 'warn', rule: '粗糙度',
        title: '图中未检测到任何粗糙度标注',
        detail: '既没有粗糙度符号标注，技术要求中也未见「未注粗糙度」声明。' +
                '若全部表面由工艺统一保证，请在技术要求中补充说明。',
        ent: null,
      });
    }
    return issues;
  }

  // ---------- 规则 7：材料牌号合法性 ----------
  // 只校验「能否解析出明确的材料值」，解析不到就交给标题栏规则，避免重复报错。
  // 牌号空间不可能穷举，因此用「形制」判定：命中任一 GB 系列或通用名即合法，否则提示确认。
  const MAT_DECL = /(?:材质|材料|MATERIAL)\s*(?:为|是)?\s*[:：]?\s*([A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5#.\-/]*)/i;

  // 通用材料名（不含单字「钢」：45钢 / Q235钢 应先归一化再去尾字判断）
  // 通用材料名（非具体牌号，仅品类描述）——出现即合法
  const GENERIC_MAT = /不锈钢|碳钢|合金钢|工具钢|模具钢|轴承钢|弹簧钢|铝合金|铸铝|铝|黄铜|青铜|紫铜|铜|铸铁|球墨铸铁|灰铸铁|铸钢|钛合金|镁合金|塑料|尼龙|聚甲醛|亚克力|有机玻璃|橡胶|绝缘板|环氧板|电木板|酚醛板|云母板|陶瓷板|亚克力板|木板|胶合板|硬木|软木|玻璃钢|玻纤板|玻璃钢板|复合材料|碳纤维|碳纤|FRP|GFRP|CFRP|BMC|SMC|PCB|覆铜板|不锈钢板|铁板|钢板|铝板|铜板|棒料|板料|管料|丝料|型材/i;

  // 顺序无关，命中即合法
  const GRADE_RULES = [
    // ========== GB 体系 ==========
    { re: /^Q\d{3}[A-E]?$/i,                            name: 'GB 碳素结构钢' },        // Q235B
    { re: /^(08|10|15|20|25|30|35|40|45|50|55|60|65|70|75|80|85)(Mn)?$/i, name: 'GB 优质碳素结构钢' },
    { re: /^GCr\d{2}$/i,                                name: 'GB 轴承钢' },            // GCr15
    { re: /^T\d{1,2}(A|Mn)?$/i,                         name: 'GB 碳素工具钢' },        // T10
    { re: /^(9SiCr|Cr\d{2}(MoV)?|5CrMnMo|5CrNiMo|3Cr2W8V|4Cr\d{2})$/, name: 'GB 合金工具钢 / 模具钢' },
    { re: /^(65Mn|60Si2Mn|50CrVA)$/i,                   name: 'GB 弹簧钢' },
    // 合金结构钢：40Cr、20CrMnTi、38CrMoAl
    { re: /^\d{1,2}(Cr|Mn|Ni|Mo|Si|Ti|V|W|Al)((Cr|Mn|Ni|Mo|Si|Ti|V|W|Al)\d{0,2}){0,4}$/i, name: 'GB 合金结构钢' },
    // 不锈钢：2Cr13 / 06Cr19Ni10 / 022Cr17Ni12Mo2
    { re: /^\d{0,2}Cr\d{1,2}(Ni\d{1,2})?(Ti)?(Mo\d{1,2})?$/i, name: 'GB 不锈钢' },
    { re: /^(HT|QT|RuT|KTH)\d{2,3}(-\d{2})?$/i,         name: 'GB 铸铁' },              // HT200 / QT400-18
    { re: /^ZG\d{2,3}-\d{3}$/i,                         name: 'GB 铸钢' },              // ZG230-450
    // 铝合金：GB/AA 四位数字牌号 + JIS「A」前缀；状态代号覆盖 T/H/O/F/W（原仅 -T）
    { re: /^(?:AA)?(6061|6063|6082|7075|2024|5052|5083|2017|3003|1100)(?:P|BD|BE|S|T|W|F|H|PC|EX)?(?:-(?:T|H|O|F|W)\d{0,4}[A-Z]{0,2})?$/i, name: '铝合金 / AA 铝' },
    { re: /^A(6061|6063|6082|7075|2024|5052|5083|2017|3003|1100)(?:P|BD|BE|S|T|W|F|H|PC|EX)?(?:-(?:T|H|O|F|W)\d{0,4}[A-Z]{0,2})?$/i, name: 'JIS 铝合金' },
    { re: /^ZL\d{3}$/i,                                 name: '铸造铝合金' },
    { re: /^H\d{2}$/i,                                  name: '黄铜' },              // H62
    { re: /^ZCu[A-Za-z0-9]+$/i,                         name: '铸造铜合金' },
    { re: /^Q(Al|Sn|Be|Si|Mn|Pb)\d+(\.\d+)?(-\d+(\.\d+)?)+$/i, name: '铜合金' },
    { re: /^(TA|TC|TB)\d+$/i,                           name: '钛合金' },            // TC4
    { re: /^GH\d{4}$/i,                                 name: '高温合金' },
    // ========== 国际模具钢（常用进口牌号）==========
    { re: /^(S136|NAK80|P20|718|738|SKD11|SKD61|DC53|H13|8407|2316|2738|1\.2311|1\.2083|1\.2344|1\.2379|X40Cr13|X38CrMoV5|O1|A2|D2|M2)$/i, name: '进口模具钢' },
    // ========== ISO / EuroNorm / DIN ==========
    { re: /^(S|E|ST)\d{2,3}(\w+)?$/i,                    name: 'ISO/EuroNorm/DIN 结构钢' },  // S235JR / E355 / St37 / ST52
    // ========== AISI / SAE ==========
    { re: /^(AISI|SAE)\d{4}(\w+)?$/i,                    name: 'AISI/SAE 钢' },          // AISI1018 / SAE4340（normGrade 已去空格）
    { re: /^(1018|1045|4140|4340|4330|304|316|316L|201|410|420|17-4PH|15-5PH)$/i, name: 'AISI 常用牌号' },
    // ========== JIS ==========
    { re: /^(SS|SM|SC|SUS|SK|SCM|SCrK|SNCM)\w*\d{2,4}(\w+)?$/i, name: 'JIS 钢' },  // SS400 / SUS304 / SC45（normGrade 已去空格）
    // ========== 塑料 / 工程塑料 ==========
    { re: /^(PEEK|PEEK10|UHMWPE|HDPE|LDPE|MDPE|LLDPE|PLA|PBT|PETG|PET|PMMA|PTFE|FEP|PFA|PVA|PVB|PVDF|PI|PEI|PAEK|PEKK|PEK|PC|POM|PA6|PA66|PA11|PA12|ABS|ASA|SAN|PVC|CPVC|UPVC|PP|PE|PS|HIPS|TPU|TPV|EPDM|NBR|CR|NR|SBR)$/i, name: '工程塑料 / 弹性体' },
    { re: /^(FR[-]?4|FR[-]?1|CEM[-]?1|CEM[-]?3|G10|G11|FR[-]?5)$/i, name: '覆铜板 / PCB 材料' },
  ];

  function normGrade(s){
    // 注意：不能去掉前导数字，「45」「20Cr」的牌号本身就是数字开头
    return String(s).replace(/\s+/g, '')
      .replace(/^材料|^材质/, '')
      .replace(/^[:：]/, '')
      .replace(/[（(].*?[）)]/g, '')
      .replace(/[钢棒板管料丝]$/, '')       // 45钢 → 45
      .replace(/#/g, '')
      .toUpperCase();
  }

  function matchGrade(raw){
    if (GENERIC_MAT.test(raw)) return '通用材料名';
    const g = normGrade(raw);
    if (!g) return null;
    for (const r of GRADE_RULES) if (r.re.test(g)) return r.name;
    return null;
  }

  function ruleMaterial(texts){
    const issues = [];
    const seen = new Set();
    for (const t of texts){
      if (issues.length >= MAX_PER_RULE) break;
      const m = t.text.match(MAT_DECL);
      if (!m) continue;
      // 关键词单独成标签（标题栏「材质」栏、值在另一处）→ 无值，跳过交由标题栏规则
      const raw = (m[1] || '').trim();
      if (!raw || /^(材质|材料|MATERIAL)$/i.test(raw)) continue;
      const key = raw.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);

      // 7a. 非规范写法「45#」
      if (/#/.test(raw) && /\d/.test(raw)){
        issues.push({
          level: 'info', rule: '材料',
          title: `「${raw}」使用了非规范写法`,
          detail: '钢号后加「#」不符合 GB/T 700、GB/T 699 的写法要求，应直接写数字牌号（如 45）。',
          ent: t.ent,
        });
      }

      // 7b. 牌号无法识别（支持 GB / ISO / AISI / SAE / JIS / DIN / 塑料 / 复合材料）
      if (!matchGrade(raw)){
        issues.push({
          level: 'warn', rule: '材料',
          title: `材料牌号「${raw}」未识别为已知材料牌号`,
          detail: '请确认牌号是否拼写错误（如 2Cr13 误写为 2Crl3、40Cr 误写为 40Gr），' +
                  '或该牌号是否属于企业自定义/进口牌号。支持体系：GB 钢/铝/铜/铁、' +
                  'ISO/EuroNorm、AISI/SAE、JIS、DIN、工程塑料、复合材料（FRP/玻纤板/玻璃钢等）。' +
                  '若确为有效牌号可忽略本项。',
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 8：标注值与实测不符 ----------
  // 手工改尺寸文字是审图必查项：13/14 定义点是真实几何，组码 42（实测值）优先。
  // 斜置线性标注、螺纹/配作、整数显示精度等情形跳过，避免误报。
  // 放大图（3:1 等）的标注文字是真实值、几何被放大，文字/几何比例成簇出现，整簇排除。
  function ruleDimValueMatch(dims){
    const cands = [];
    for (const d of dims){
      if (d.dimType > 1 || d.value == null) continue;
      const txt = String(d.text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, '');
      if (!txt) continue;                                 // '<>' 会被剥成空串，等同自动测量值
      if (/配作|研配|展开|折弯|参考|近似/.test(txt)) continue;
      if (d.skew) continue;                               // 斜置线性标注，投影值无法可靠还原
      const meas = d.meas;
      if (!isFinite(meas) || meas <= 0) continue;
      cands.push({ d, txt, meas, ratio: d.value / meas });
    }
    // 按「文字值/实测值」聚类：同簇 ≥3 个且偏离 1，判定为视图比例（DIMLFAC），整簇跳过
    const buckets = new Map();
    for (const c of cands){
      if (!isFinite(c.ratio) || c.ratio <= 0) continue;
      const k = Math.round(c.ratio * 100) / 100;
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(c);
    }

    const issues = [];
    for (const c of cands){
      if (issues.length >= MAX_PER_RULE) break;
      const k = Math.round(c.ratio * 100) / 100;
      if (Math.abs(k - 1) > 0.02 && (buckets.get(k) || []).length >= 3) continue;
      const meas = c.meas;
      const diff = Math.abs(c.d.value - meas);
      const tol = Math.max(0.2, meas * 0.005);
      if (diff <= tol) continue;
      // 文字按整数显示时允许舍入误差（如实测 12.4 标 12），不算改值
      const m = c.txt.match(/-?\d+(?:\.(\d+))?/);
      const dec = m && m[1] ? m[1].length : 0;
      if (!dec && diff < 0.6) continue;
      issues.push({
        level: 'warn', rule: '标注值不符',
        title: `标注值 ${fmtNum(c.d.value)} 与实测 ${fmtNum(meas)} 不一致`,
        detail: `尺寸文字为「${c.d.text}」，按图元端点计算的长度为 ${fmtNum(meas)}。` +
                '若为有意修改（如配作留量、展开尺寸）可忽略，否则请恢复自动测量值或核对端点。',
        ent: c.d.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 9：技术要求完整性 ----------
  // 热处理/表面处理是否适用取决于零件，因此只在有标题时做缺项提示；
  // 无标题但有分散表述视为覆盖，避免对「技术要求」抬头过敏。
  const TECH_BLOCK = /技术要求|技术条件|技术说明|图纸要求/;
  const HEAT_TREAT = /热处理|淬火|调质|正火|退火|渗碳|碳氮共渗|氮化|时效|固溶|HRC|HBW|HV\d/i;
  const SURF_TREAT = /表面处理|发黑|发蓝|镀锌|镀铬|镀镍|镀铜|喷塑|喷漆|阳极氧化|磷化|钝化|电泳|喷砂|抛光|拉丝|达克罗/i;
  // 分散写法的通用要求：即使没有「技术要求」标题，也视为已覆盖
  const REQ_HINT = /未注公差|一般公差|未注粗糙度|其余粗糙度|未注圆角|未注倒角|去毛刺|热处理|表面处理/i;

  // 判定口径（宁漏勿误）：
  // A. 有「技术要求/技术条件」标题 → 提示缺热处理/表面处理（info，可判为不适用）
  // B. 无标题但已分散注明通用要求 → 静默（视为覆盖）
  // C. 无标题且无任何相关表述，且中文文字 ≥5 条 → warn（确有遗漏）
  // D. 中文文字不足（英文模板/纯图形）→ 静默，无法判定
  function ruleTechReq(texts){
    const joined = texts.map(t => t.text).join('\n');
    if (!joined.trim()) return [];                        // 纯图形图，交由标题栏规则提示
    const head = texts.find(t => TECH_BLOCK.test(t.text));
    if (head){
      const missing = [];
      if (!HEAT_TREAT.test(joined)) missing.push('热处理');
      if (!SURF_TREAT.test(joined)) missing.push('表面处理');
      if (!missing.length) return [];
      return [{ level: 'info', rule: '技术要求',
                title: `技术要求中未见「${missing.join('、')}」说明`,
                detail: '该项与零件材料、用途相关，若确不需要可忽略；建议写明「不进行热处理」' +
                        '或「不进行表面处理」，以免工艺理解歧义。',
                ent: head.ent }];
    }
    if (REQ_HINT.test(joined)) return [];
    const cn = texts.filter(t => /[\u4e00-\u9fa5]/.test(t.text)).length;
    if (cn < 5) return [];
    return [{ level: 'warn', rule: '技术要求', title: '未检测到技术要求段落',
              detail: '图中带有中文标注，但既无「技术要求」段落，也未分散注明未注公差/粗糙度、' +
                      '热处理、表面处理等通用要求。若本图为下料图或示意图可忽略本项。', ent: null }];
  }

  // ---------- 规则 10：比例规范 ----------
  // GB/T 14690 优先比例；非优先比例（如 1:3、1:6）不一定错误，只做提示。
  const PREF_SCALES = ['1:1','2:1','2.5:1','4:1','5:1','10:1','20:1','50:1',
                       '1:2','1:2.5','1:4','1:5','1:10','1:20','1:50','1:100','1:200','1:500','1:1000'];
  const SCALE_RE = /(?:比\s*例|SCALE)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?)\s*[:：\/]\s*([0-9]+(?:\.[0-9]+)?)/i;

  function ruleScale(texts){
    const found = new Map();
    for (const t of texts){
      const m = String(t.text).match(SCALE_RE);
      if (!m) continue;
      const a = parseFloat(m[1]), b = parseFloat(m[2]);
      if (!(a > 0 && b > 0)) continue;
      const key = fmtNum(a) + ':' + fmtNum(b);
      if (!found.has(key)) found.set(key, { key, ent: t.ent });
    }
    if (!found.size) return [];           // 比例缺失由标题栏规则负责，这里只管取值
    const bad = Array.from(found.values()).filter(x => PREF_SCALES.indexOf(x.key) < 0);
    if (!bad.length) return [];
    return [{
      level: 'info', rule: '比例',
      title: `使用了非优先比例 ${bad.map(x => x.key).join('、')}`,
      detail: 'GB/T 14690 规定比例应优先选用 ' + PREF_SCALES.join('、') +
              '。非优先比例制图可行但不便换算，建议改用优先值。',
      ent: bad[0].ent,
    }];
  }

  // ---------- 规则 11：材料与热处理/表面处理的工艺匹配 ----------
  // DFM 视角：图纸要求必须与材质可实现工艺一致，否则车间照图做不出来。
  // 只判「明确矛盾」，材质写法模糊（如只写「不锈钢」）一律不判，避免误报。
  const HEAT_HARD = /淬火|淬硬|表面淬火|高频淬火|中频淬火/;
  const HARD_VALUE = /HRC\s*[≥>]?\s*(\d{2})|洛氏硬度\s*[≥>]?\s*(?:HRC)?\s*(\d{2})/i;
  const BLACK_OXIDE = /发黑|发蓝|煮黑/;
  const CASE_HARD = /渗碳|碳氮共渗|渗氮|氮化/;

  function matClass(raw){
    const g = normGrade(raw);
    if (!g) return null;
    if (/^(304|304L|316|316L|321|347|06Cr19Ni10|022Cr17Ni12Mo2|1Cr18Ni9Ti|0Cr18Ni9)$/.test(g)) return '奥氏体不锈钢';
    if (/^(6061|6063|6082|7075|2024|5052|5083|3003|ZL\d{3})(-T\d{1,4})?$/i.test(g)) return '铝合金';
    if (/^(H59|H62|H68|ZCu|QSn|QBe|QAl)/i.test(g)) return '铜合金';
    if (/^(POM|ABS|PC|PA6|PA66|PVC|PTFE|PEEK)$/i.test(g)) return '塑料';
    if (/^(HT|QT|RuT|KTH)\d{2,3}/i.test(g)) return '铸铁';
    if (/^(Q195|Q215|Q235|Q275|08|10|15|20|25)$/i.test(g)) return '低碳钢';
    return null;
  }

  function ruleProcessMatch(texts){
    const joined = texts.map(t => t.text).join('\n');
    const mats = [];
    for (const t of texts){
      const m = t.text.match(MAT_DECL);
      if (!m) continue;
      const raw = (m[1] || '').trim();
      if (!raw || /^(材质|材料|MATERIAL)$/i.test(raw)) continue;
      mats.push({ raw, ent: t.ent });
    }
    if (!mats.length) return [];

    const wantHeat = HEAT_HARD.test(joined);
    const hv = joined.match(HARD_VALUE);
    const hrc = hv ? parseFloat(hv[1] || hv[2]) : null;
    const wantBlack = BLACK_OXIDE.test(joined);
    const cased = CASE_HARD.test(joined);          // 已要求渗碳/氮化时，低碳钢淬火是合理工艺链

    const issues = [];
    const seen = new Set();
    for (const mt of mats){
      if (issues.length >= MAX_PER_RULE) break;
      const kind = matClass(mt.raw);
      if (!kind) continue;
      const key = kind + '|' + mt.raw.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);

      if (kind === '铝合金' || kind === '铜合金' || kind === '塑料'){
        if (wantHeat || (hrc != null && hrc >= 30)){
          issues.push({
            level: 'warn', rule: '工艺性-材料',
            title: `${kind}（${mt.raw}）标注了淬火/硬度要求`,
            detail: `${kind}不能靠淬火提高硬度：铝合金只能固溶+时效，铜合金只能冷作硬化，` +
                    '塑料无淬火工艺。请核对热处理要求，或确认材料是否写错。',
            ent: mt.ent,
          });
        }
        continue;
      }
      if (kind === '奥氏体不锈钢'){
        if (wantHeat){
          issues.push({
            level: 'warn', rule: '工艺性-材料',
            title: `奥氏体不锈钢（${mt.raw}）标注了淬火`,
            detail: '奥氏体不锈钢无相变，淬火不能硬化（只能固溶处理以软化）；' +
                    '需要表面硬度应改为渗氮/氮化或加工硬化。',
            ent: mt.ent,
          });
        }
        if (wantBlack){
          issues.push({
            level: 'warn', rule: '工艺性-材料',
            title: `奥氏体不锈钢（${mt.raw}）要求发黑/发蓝`,
            detail: '发黑（碱性氧化）依赖钢铁基体，奥氏体不锈钢不适用，常改用钝化或电解抛光。',
            ent: mt.ent,
          });
        }
        continue;
      }
      if (kind === '低碳钢' && wantHeat && !cased && (hrc == null || hrc >= 35)){
        issues.push({
          level: 'warn', rule: '工艺性-材料',
          title: `低碳钢（${mt.raw}）要求淬火${hrc != null ? ' 硬度 HRC' + hrc : ''}，淬透性不足`,
          detail: 'Q235/20 等低碳钢含碳量低，直接淬火达不到 HRC35 以上（淬硬层很浅）。' +
                  '通常改为渗碳/碳氮共渗后淬火，或改用 45、40Cr 等可淬硬钢。',
          ent: mt.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 12：精度与粗糙度的工艺可达性 ----------
  // 紧公差表面必须有对应的细粗糙度，否则「标得出、做不出」，或需额外研磨。
  // 只在图中有粗糙度标注时判定（完全没有粗糙度由规则 6 报，避免重复）。
  const PRECISION_BAND = 0.02;      // 公差带 ≤0.02 约相当于 IT5 及更紧
  const TIGHT_IT = 6;               // 配合代号数字 ≤6 视为紧公差

  // 返回该尺寸的公差带宽度（估算），无法解析返回 null
  function bandOf(text){
    const t = String(text || '').replace(/\s+/g, '');
    let m = t.match(/±\s*([0-9]+(?:\.[0-9]+)?)/);
    if (m) return parseFloat(m[1]) * 2;
    const up = t.match(/[+＋]([0-9]+(?:\.[0-9]+)?)/);
    const dn = t.match(/[-－]([0-9]+(?:\.[0-9]+)?)/);
    if (up || dn){
      const a = up ? parseFloat(up[1]) : 0;
      const b = dn ? parseFloat(dn[1]) : 0;
      const band = a + b;
      return band > 0 ? band : Math.max(a, b);
    }
    return null;
  }

  // 配合代号（H7 / h6 / js6）的等级数字，越小越紧
  // 必须整条尺寸文字形如 50H7，避免把半径「R5」、倒角「C2」误判成 IT 等级
  function itGradeOf(text){
    const t = String(text || '').replace(/\s+/g, '');
    const m = t.match(/^[Ø⌀φΦ]?[0-9]+(?:\.[0-9]+)?\s*([A-Za-z]{1,2})\s*(1[0-2]|[4-9])$/);
    if (!m) return null;
    return parseInt(m[2], 10);
  }

  function rulePrecisionRoughness(dims, texts){
    const raList = [];
    for (const t of texts){
      const r = parseRoughness(t.text);
      if (r && r.kind === 'Ra' && isFinite(r.value) && r.value > 0) raList.push(r.value);
    }
    if (!raList.length) return [];
    const minRa = Math.min.apply(null, raList);

    const tight = [];
    for (const d of dims){
      const txt = String(d.text || '').trim();
      if (!txt || txt === '<>') continue;
      if (THREAD.test(txt) || SPECIAL.test(txt)) continue;
      const band = bandOf(txt);
      const it = itGradeOf(txt);
      if (band != null && band <= PRECISION_BAND){
        tight.push({ d, band, note: '公差带 ' + fmtNum(band) });
      } else if (it != null && it <= TIGHT_IT){
        // IT6 对应约 0.008~0.02（随基本尺寸变化），按紧公差处理
        tight.push({ d, band: null, note: 'IT' + it });
      }
    }
    if (!tight.length) return [];

    // 最紧公差所需的粗糙度上限
    let needRa = 0.8;
    let tightest = tight[0].note;
    for (const x of tight){
      const r = x.band != null && x.band <= 0.01 ? 0.4 : 0.8;
      if (r <= needRa){ needRa = r; tightest = x.note; }
    }
    if (minRa <= needRa) return [];

    const sample = tight.slice(0, 3).map(x => '「' + x.d.text + '」（' + x.note + '）').join('、');
    return [{
      level: 'warn', rule: '工艺性-精度',
      title: `紧公差尺寸的粗糙度要求偏粗（最细 Ra${fmtNum(minRa)}）`,
      detail: `检测到 ${tight.length} 处紧公差：${sample}${tight.length > 3 ? ' 等' : ''}。` +
              `按工艺经验，${tightest || 'IT6 级'}公差表面通常需要 Ra0.8 及更细（更紧时 Ra0.4），` +
              '否则只能靠研磨/珩磨补足。请确认是否需补充更细的粗糙度标注。',
      ent: tight[0].d.ent,
    }];
  }

  // ---------- 规则 13：孔的深径比（钻孔 / 攻丝工艺性）----------
  const HOLE_RATIO = 5;         // 普通麻花钻一次钻进 L/D 约 5
  const THREAD_RATIO = 2.5;     // 螺纹深/公称直径超过 2.5，丝锥排屑困难

  // 同一段文字里「直径 + 深」配对，如 Ø8 深20 / M10 深25 / 2-Φ8深20
  function holeSpecs(text){
    const out = [];
    const segs = String(text).split(/[\n\r]+/);
    for (const seg of segs){
      const dm = seg.match(/(?:M\s*(\d+(?:\.\d+)?)(?:\s*[×xX*]\s*(\d+(?:\.\d+)?))?|[Ø⌀φΦ]\s*(\d+(?:\.\d+)?))/);
      if (!dm) continue;
      const rest = seg.slice(dm.index + dm[0].length);
      const dp = rest.match(/(?:深|DEPTH|DEP)\s*[=:：]?\s*([0-9]+(?:\.[0-9]+)?)/i);
      if (!dp) continue;
      const dia = dm[3] ? parseFloat(dm[3]) : parseFloat(dm[1]);
      const depth = parseFloat(dp[1]);
      if (!(dia > 0 && depth > 0) || depth <= dia * 0.3) continue;
      out.push({ dia, depth, thread: !!dm[1], raw: seg.trim() });
    }
    return out;
  }

  function ruleHoleMachining(texts){
    const issues = [];
    const seen = new Set();
    for (const t of texts){
      if (issues.length >= MAX_PER_RULE) break;
      for (const h of holeSpecs(t.text)){
        const ratio = h.depth / h.dia;
        const lim = h.thread ? THREAD_RATIO : HOLE_RATIO;
        if (ratio <= lim) continue;
        const k = fmtNum(h.dia) + '|' + fmtNum(h.depth) + '|' + (h.thread ? 't' : 'h');
        if (seen.has(k)) continue;
        seen.add(k);
        const hard = ratio > 10;
        issues.push({
          level: hard ? 'warn' : 'info',
          rule: '工艺性-孔加工',
          title: (h.thread ? '螺纹 M' : '孔 Ø') + fmtNum(h.dia) +
                 ' 深 ' + fmtNum(h.depth) + '，深径比 ' + fmtNum(ratio),
          detail: h.thread
            ? `螺纹深度与公称直径之比 ${fmtNum(ratio)} 超过 2.5，丝锥排屑困难、易折断；` +
              '建议标注底孔深度，并注明「先钻后攻、分级攻丝」或改用加长丝锥。'
            : `深径比 ${fmtNum(ratio)} 超过普通麻花钻一次钻进能力（L/D≈5），` +
              '需分级钻、深孔钻（枪钻）或两端对钻；建议在技术要求中注明的加工方式。',
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 14：内尖角（凹角≈90°）的清角提示 ----------
  // 2D 图纸只能从封闭轮廓推断：凹角接近 90° 时，铣刀半径必然留下圆角、加工不到位，
  // 装配/配合面易干涉。真实图纸经 dwg→dxf 后轮廓常被炸成大量开放线段/弧，
  // 所以先用端点容差把 LINE / ARC / 开放 LWPOLYLINE 拼成闭环，再与闭合多段线一并判定。
  // 为控误报：跳过图框/标注/中心线等图层、跳过 4 点矩形与图框级大环、
  // 弧边端点不算尖角、技术要求已注明「未注圆角/清角」则整条静默，整张图只出一条 info。
  const ROUND_DECL = /未注.{0,8}圆角|圆角.{0,8}未注|过渡圆角|清角/;
  const LOOP_SKIP_LAYER = /defpoints|图框|标题栏|frame|title|border|table|dim|标注|尺寸|中心线|中心線|center|hidden|隐藏|虚线|虛線|hatch|剖面|填充|text|文字/i;

  function polyPoints(e){
    const pts = [];
    let cur = null;
    for (const g of (e.groups || [])){
      if (g[0] === 10){ cur = { x: Number(g[1]), y: null }; }
      else if (g[0] === 20 && cur){ cur.y = Number(g[1]); pts.push(cur); cur = null; }
    }
    return pts.filter(p => isFinite(p.x) && isFinite(p.y));
  }

  // 圆弧的两个端点：圆心(10/20) + 半径(40) + 起止角(50/51)
  function arcEnds(e){
    const cx = num(getG(e, 10), null), cy = num(getG(e, 20), null);
    const r = num(getG(e, 40), null);
    const a0 = num(getG(e, 50), null), a1 = num(getG(e, 51), null);
    if (cx == null || cy == null || !(r > 0) || a0 == null || a1 == null) return null;
    const k = Math.PI / 180;
    return [
      { x: cx + r * Math.cos(a0 * k), y: cy + r * Math.sin(a0 * k) },
      { x: cx + r * Math.cos(a1 * k), y: cy + r * Math.sin(a1 * k) },
    ];
  }

  // 收集可作轮廓边的开放实体（含 INSERT 展开的块内几何；闭合多段线走 polyPoints 那条路）
  const IDENT_T = { ix: 0, iy: 0, sx: 1, sy: 1, cos: 1, sin: 0 };

  function applyT(T, x, y){
    const X = x * T.sx, Y = y * T.sy;
    return { x: T.ix + X * T.cos - Y * T.sin, y: T.iy + X * T.sin + Y * T.cos };
  }

  // 组合父变换与 INSERT 自身变换（块缩放一般均匀，非均匀时有近似误差，仅用于轮廓判定）
  function composeT(T, e){
    const ix = num(getG(e, 10), 0) || 0, iy = num(getG(e, 20), 0) || 0;
    const sx = num(getG(e, 41), 1) || 1, sy = num(getG(e, 42), 1) || 1;
    const rot = (num(getG(e, 50), 0) || 0) * Math.PI / 180;
    const base = Math.atan2(T.sin, T.cos) + rot;
    const p = applyT(T, ix, iy);
    return { ix: p.x, iy: p.y, sx: T.sx * sx, sy: T.sy * sy, cos: Math.cos(base), sin: Math.sin(base) };
  }

  function addEdge(e, T, edges){
    if (e.type === 'LINE'){
      const ax0 = num(getG(e, 10), null), ay0 = num(getG(e, 20), null);
      const bx0 = num(getG(e, 11), null), by0 = num(getG(e, 21), null);
      if (ax0 == null || ay0 == null || bx0 == null || by0 == null) return;
      const a = applyT(T, ax0, ay0), b = applyT(T, bx0, by0);
      if (a.x === b.x && a.y === b.y) return;
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, curved: false, ent: e });
    } else if (e.type === 'ARC'){
      const en = arcEnds(e);
      if (!en) return;
      const a = applyT(T, en[0].x, en[0].y), b = applyT(T, en[1].x, en[1].y);
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, curved: true, ent: e });
    } else if (e.type === 'LWPOLYLINE'){
      const pts = polyPoints(e);
      if (pts.length < 2) return;
      if ((Number(getG(e, 70)) & 1) === 1) return;
      const a0 = pts[0], b0 = pts[pts.length - 1];
      if (a0.x === b0.x && a0.y === b0.y) return;
      let curved = false;
      for (const g of (e.groups || [])){
        if (g[0] === 42 && Math.abs(Number(g[1])) > 1e-9){ curved = true; break; }
      }
      const a = applyT(T, a0.x, a0.y), b = applyT(T, b0.x, b0.y);
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, curved, ent: e });
    } else if (e.type === 'SPLINE'){
      // 样条只取首尾控制点参与接链；整段按曲边处理，端点不判尖角
      const pts = polyPoints(e);
      if (pts.length < 2) return;
      const a0 = pts[0], b0 = pts[pts.length - 1];
      if (a0.x === b0.x && a0.y === b0.y) return;
      const a = applyT(T, a0.x, a0.y), b = applyT(T, b0.x, b0.y);
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, curved: true, ent: e });
    }
  }

  function blockEdges(model, blkName, T, depth, seen, edges){
    if (!blkName || depth > 3) return;
    if (seen.indexOf(blkName) >= 0) return;      // 防嵌套循环
    const ents = (model.blocks || {})[blkName];
    if (!ents || !ents.length) return;
    seen.push(blkName);
    for (const e of ents){
      const ln = getG(e, 8) || '0';
      if (LOOP_SKIP_LAYER.test(ln)) continue;
      if (e.type === 'INSERT'){
        const bn = getG(e, 2);
        if (!bn || bn[0] === '*') continue;      // 匿名块（标注块）不算几何轮廓
        blockEdges(model, bn, composeT(T, e), depth + 1, seen, edges);
        continue;
      }
      addEdge(e, T, edges);
    }
    seen.pop();
  }

  function openEdges(model){
    const edges = [];
    for (const e of ((model && model.entities) || [])){
      const ln = getG(e, 8) || '0';
      if (LOOP_SKIP_LAYER.test(ln)) continue;
      if (e.type === 'INSERT'){
        const bn = getG(e, 2);
        if (!bn || bn[0] === '*') continue;
        blockEdges(model, bn, composeT(IDENT_T, e), 1, [], edges);
        continue;
      }
      addEdge(e, IDENT_T, edges);
    }
    return edges;
  }

  // 端点容差拼环：容差取包围盒对角线的 1/2000（限幅 0.001~0.5 图形单位）
  function assembleLoops(edges){
    const n = edges.length;
    if (n < 4) return [];
    if (n > 4000) return [];                     // 边数过多时放弃，避免贪心匹配拖慢审查
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of edges){
      if (e.ax < x0) x0 = e.ax;
      if (e.ax > x1) x1 = e.ax;
      if (e.bx < x0) x0 = e.bx;
      if (e.bx > x1) x1 = e.bx;
      if (e.ay < y0) y0 = e.ay;
      if (e.ay > y1) y1 = e.ay;
      if (e.by < y0) y0 = e.by;
      if (e.by > y1) y1 = e.by;
    }
    const diag = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
    if (!(diag > 0)) return [];
    let tol = diag / 2000;
    if (tol < 1e-3) tol = 1e-3;
    if (tol > 0.5) tol = 0.5;
    const T2 = tol * tol;

    const used = new Array(n).fill(false);
    const loops = [];
    for (let s = 0; s < n; s++){
      if (used[s]) continue;
      if (loops.length >= 200) break;
      used[s] = true;
      const chain = [s], flips = [false];
      const sx = edges[s].ax, sy = edges[s].ay;
      let cx = edges[s].bx, cy = edges[s].by;
      let closed = false;

      for (let step = 0; step < n; step++){
        if ((cx - sx) * (cx - sx) + (cy - sy) * (cy - sy) <= T2){ closed = true; break; }
        let best = -1, bd = Infinity, flip = false;
        for (let k = 0; k < n; k++){
          if (used[k]) continue;
          const e = edges[k];
          const d1 = (e.ax - cx) * (e.ax - cx) + (e.ay - cy) * (e.ay - cy);
          if (d1 <= T2 && d1 < bd){ bd = d1; best = k; flip = false; }
          const d2 = (e.bx - cx) * (e.bx - cx) + (e.by - cy) * (e.by - cy);
          if (d2 <= T2 && d2 < bd){ bd = d2; best = k; flip = true; }
        }
        if (best < 0) break;
        used[best] = true;
        chain.push(best);
        flips.push(flip);
        cx = flip ? edges[best].ax : edges[best].bx;
        cy = flip ? edges[best].ay : edges[best].by;
      }
      if (!closed || chain.length < 4) continue;

      const pts = [{ x: sx, y: sy }];
      const curved = [];
      for (let t = 0; t < chain.length; t++){
        const e = edges[chain[t]];
        pts.push({ x: flips[t] ? e.ax : e.bx, y: flips[t] ? e.ay : e.by });
        curved.push(e.curved);
      }
      pts.pop();                                   // 末点即起点，去掉重复

      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const p of pts){
        if (p.x < bx0) bx0 = p.x;
        if (p.x > bx1) bx1 = p.x;
        if (p.y < by0) by0 = p.y;
        if (p.y > by1) by1 = p.y;
      }
      const area = (bx1 - bx0) * (by1 - by0);
      if (!(area >= 1)) continue;                  // 符号级小环（基准框、粗糙度符号等）
      loops.push({ pts, curved, ent: edges[chain[0]].ent });
    }
    return loops;
  }

  // 统计一个闭环里「凹角≈90°」的个数；curved[i]=true 表示 pts[i]→pts[i+1] 是弧边
  function countSharp(pts, curved){
    const n = pts.length;
    if (n < 5) return 0;                            // 矩形/表格框（4 点）一律跳过
    let s = 0;
    for (let i = 0; i < n; i++){
      const j = (i + 1) % n;
      s += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    }
    if (!s) return 0;
    const sign = s > 0 ? 1 : -1;
    let hit = 0;
    for (let i = 0; i < n; i++){
      const pre = (i - 1 + n) % n;
      if (curved && (curved[pre] || curved[i])) continue; // 弧边端点不是真尖角
      const p0 = pts[pre], p1 = pts[i], p2 = pts[(i + 1) % n];
      const ax = p1.x - p0.x, ay = p1.y - p0.y;
      const bx = p2.x - p1.x, by = p2.y - p1.y;
      const cross = ax * by - ay * bx;
      const dot = ax * bx + ay * by;
      if (cross * sign >= 0) continue;             // 凸顶点（矩形角）不算
      const turn = Math.abs(Math.atan2(cross, dot) * 180 / Math.PI);
      if (turn >= 80 && turn <= 100) hit++;        // 凹角≈90°，即阴角 90°
    }
    return hit;
  }

  function ruleSharpCorners(model, texts){
    const joined = (texts || []).map(t => t.text).join('\n');
    if (ROUND_DECL.test(joined)) return [];

    const ents = (model && model.entities) || [];
    const contours = [];

    // 来源一：顶层闭合多段线
    for (const e of ents){
      if (e.type !== 'LWPOLYLINE') continue;
      const ln = getG(e, 8) || '0';
      if (LOOP_SKIP_LAYER.test(ln)) continue;
      let pts = polyPoints(e);
      const n = pts.length;
      if (n < 5) continue;
      const flag = Number(getG(e, 70));
      const dupClose = pts[0].x === pts[n - 1].x && pts[0].y === pts[n - 1].y;
      if ((flag & 1) !== 1 && !dupClose) continue;
      if (dupClose) pts = pts.slice(0, n - 1);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts){
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
      }
      if (!((x1 - x0) * (y1 - y0) >= 1)) continue; // 符号级轮廓（基准框、粗糙度符号等）
      contours.push({ pts, curved: null, ent: e });
    }

    // 来源二：开放线段/弧/样条拼成的闭环
    const edges = openEdges(model);
    const loops = assembleLoops(edges);
    for (const l of loops) contours.push(l);

    let judged = 0;
    for (const c of contours) if (c.pts.length >= 5) judged++;
    _geoStat = { edges: edges.length, loops: loops.length, judged };

    let shapes = 0, sharp = 0, firstEnt = null;
    for (const c of contours){
      const hit = countSharp(c.pts, c.curved);
      if (hit){ shapes++; sharp += hit; if (!firstEnt) firstEnt = c.ent; }
    }
    if (!shapes) return [];

    return [{
      level: 'info', rule: '工艺性-清角',
      title: `${shapes} 处封闭轮廓存在 ${sharp} 个内尖角（凹角≈90°）`,
      detail: '铣削内轮廓时刀具有半径，尖角处必然留下圆角、加工不到位，装配或配合面容易干涉。' +
              '若属关键部位，建议单独标注「清角 R…」或在技术要求中注明「未注内圆角 R…」。' +
              '（基于 2D 轮廓推断，仅作工艺性提示）',
      ent: firstEnt,
    }];
  }

  // ---------- 规则 15：螺纹与底孔直径匹配 ----------
  // 常见攻丝底孔 ≈ 公称直径 − 螺距（粗牙按标准表）。图上若同时写了 M 与 Ø，
  // 而 Ø 明显不是底孔（比公称小得不够或小太多），提示核对。
  // 防误报：只认「Ø 比 M 公称小」的情况（沉头/过孔通常不小于公称，直接放过）；
  // 差值 ≤ 0.8 视为写法宽松，静默。
  const TAP_DRILL = [
    [5, 4.2], [6, 5.0], [8, 6.8], [10, 8.5], [12, 10.2], [14, 12.0],
    [16, 14.0], [20, 17.5], [24, 21.0], [27, 24.0], [30, 26.5], [36, 32.0],
  ];

  function tapDrill(dia){
    for (const row of TAP_DRILL) if (row[0] === dia) return row[1];
    return null;
  }

  function ruleThreadMinor(texts){
    const out = [];
    for (const t of (texts || [])){
      const segs = String(t.text || '').split(/[\n\r]+/);
      for (const seg of segs){
        const tm = seg.match(/M\s*(\d+(?:\.\d+)?)\s*(?:[×xX*]\s*(\d+(?:\.\d+)?))?/);
        if (!tm) continue;
        const dia = parseFloat(tm[1]);
        const pitch = tm[2] ? parseFloat(tm[2]) : null;
        const need = pitch ? dia - pitch : tapDrill(dia);
        if (need == null) continue;
        const rest = seg.slice(tm.index + tm[0].length);
        const hm = rest.match(/[Ø⌀φΦ]\s*(\d+(?:\.\d+)?)/);
        if (!hm) continue;
        const hole = parseFloat(hm[1]);
        if (!(hole < dia)) continue;                   // 不小于公称的多为通孔/沉头，放过
        if (Math.abs(hole - need) <= 0.8) continue;
        out.push({
          level: 'warn', rule: '工艺性-螺纹底孔',
          title: `M${dia} 的底孔写成 Ø${hole}，常规攻丝底孔约 Ø${need}`,
          detail: `原注：${seg.trim()}。底孔偏大则牙型不完整、偏小则攻丝困难或断丝锥，请核对螺纹规格与底孔直径` +
                  `${pitch ? '（按螺距 ' + pitch + ' 推算）' : '（按粗牙标准表）'}。`,
          ent: t.ent,
        });
      }
    }
    return out;
  }

  // ---------- 规则 16：倒角统一说明 ----------
  // 图面已有多处倒角标注（C1、1×45°），但技术要求未统一注明「未注倒角」时，
  // 未标注的锐边就没有加工依据，容易产生歧义。≥2 处才提示，单处视为个案。
  const CHAMFER_DECL = /未注.{0,8}倒角|倒角.{0,8}未注/;

  function ruleChamferNote(texts){
    const joined = (texts || []).map(t => t.text || '').join('\n');
    if (CHAMFER_DECL.test(joined)) return [];
    let count = 0, firstEnt = null;
    const seen = [];
    for (const t of (texts || [])){
      const s = String(t.text || '');
      const m = s.match(/\bC\s*[0-9.]+|[0-9.]+\s*[×xX]\s*45\s*[°˚]?/);
      if (!m) continue;
      const key = m[0].replace(/\s+/g, '');
      if (seen.indexOf(key) < 0) seen.push(key);
      count++;
      if (!firstEnt) firstEnt = t.ent;
    }
    if (count < 2) return [];
    return [{
      level: 'info', rule: '工艺性-倒角规范',
      title: `图面有 ${count} 处倒角标注，但技术要求未注明「未注倒角」`,
      detail: '零散标注倒角而缺少统一说明时，未标注的锐边没有加工依据，容易在装配或去毛刺环节产生歧义。' +
              '建议在技术要求中补一条「未注倒角 C0.5」（或注明哪些边需要倒角）。',
      ent: firstEnt,
    }];
  }

  // ---------- 规则 17：焊缝标注-技术要求匹配 ----------
  // 图面有焊缝标注却未在技术要求中提焊接条件时，给出温和提示；
  // 不判定焊缝符号本身合规性（那需要图形识别），只做文本层面的覆盖检查。
  const WELD_KEYWORDS = /角焊|对接焊|坡口|焊缝|焊脚|焊道|焊接|埋弧焊|氩弧焊|CO2|电弧焊|钎焊|点焊|激光焊|电子束|GB\s*\/?\s*T\s*324|ISO\s*2553|AWS\s*A2\.4/i;
  const WELD_DECL = /未注.{0,8}焊|焊缝.{0,8}未注|未注明.{0,4}焊接|其余.{0,4}焊缝|所有焊缝|焊接要求|焊缝要求|焊后.{0,4}处理/i;

  function ruleWeldNote(texts){
    const joined = (texts || []).map(t => t.text || '').join('\n');
    if (WELD_DECL.test(joined)) return [];   // 已有统一声明，跳过
    let count = 0, firstEnt = null;
    for (const t of (texts || [])){
      if (WELD_KEYWORDS.test(String(t.text || ''))){
        count++;
        if (!firstEnt) firstEnt = t.ent;
      }
    }
    if (count < 2) return [];   // 零散 1 处可能是标题栏材料里的「焊接件」等，放过
    return [{
      level: 'info', rule: '工艺性-焊缝规范',
      title: `图面有 ${count} 处焊缝/焊接标注，技术要求未注明焊接条件`,
      detail: '零散焊缝标注缺少统一声明时，焊脚尺寸、焊接工艺、焊后热处理等都没有依据。' +
              '建议在技术要求中补一条「未注焊缝按 GB/T 324-2008 执行，焊脚 K≥5」（或注明焊接方法）。',
      ent: firstEnt,
    }];
  }

  // ---------- 规则 18：沉头沉孔深度缺失 ----------
  // 沉头/沉孔只标了直径却没标深度时，加工者不知道沉到多深就停，容易过切或不足。
  // 正则覆盖常见写法：「沉头 Ø14×6」「沉孔 Ø10 深 5」「Ø12 沉头 60° × 5」等；
  // 放过「×」后面直接跟角度（如沉头 90°）但有深度补注的情况。
  const COUNTERBORE = /(沉头|沉孔|锪平|counterbore|countersink|spot\s*face)/i;

  function ruleCounterboreDepth(texts){
    const issues = [];
    const seen = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const segs = String(t.text || '').split(/[\n\r]+/);
      for (const seg of segs){
        if (!COUNTERBORE.test(seg)) continue;
        // 沉头沉孔：找到直径，检查同一标注段里是否有深度
        const dm = seg.match(/[Ø⌀φΦ]\s*(\d+(?:\.\d+)?)/);
        if (!dm) continue;
        // 深度写法：「深 N」「沉 N」「×N」「×N,N」（沉头角度后跟深度）、「锪 ×N」
        const hasDepth = /(深|沉|锪)\s*\d/.test(seg) ||
                         /[°˚].{0,6}[×xX*]\s*\d/.test(seg) ||
                         /沉头.{0,10}[×xX*]\s*\d/.test(seg);
        // 兜底：「×N」后直接跟逗号或行尾（沉头 Ø14×6, 或单独一句沉头 Ø14×6）
        if (!hasDepth && /[×xX*]\s*\d+(?:\.\d+)?\s*[,，;；\n]/.test(seg)) hasDepth = true;
        if (hasDepth) continue;
        const ang = seg.match(/(\d+)\s*°/);
        // 有角度但没深度 → 仍然是提示（可能故意锪平）
        const key = dm[1];
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({
          level: 'info', rule: '工艺性-沉头沉孔',
          title: `${ang ? ang[1] + '° 沉头' : '沉头/沉孔'} Ø${dm[1]} 未标注深度`,
          detail: '沉头沉孔只标直径不标深度时，加工者无法判断应沉到何深度（易过切或不足）。' +
                  `原注：${seg.trim()}。请补充深度值，如「沉头 Ø${dm[1]}×4」。`,
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 19：配合代号标注规范 ----------
  // 扫描文本中的孔轴配合代号（H7/g6、Ø50H7、Ø50g6 等）；
  // 如果同一段里同时出现孔和轴（如 H7/g6）视为完整；
  // 只有单一配合代号且带Ø尺寸时，提示可能漏标另一方。
  // 为控误报：必须同时出现 Ø 和 [A-H][5-9]，且后跟尺寸数字（H7 × 50 视为配合而非材料硬度）。

  function ruleFitNote(texts){
    const issues = [];
    const seen = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      // 完整配合（H7/g6 形式）→ 跳过
      const full = seg.match(/[A-Ha-h][4-9]\s*\/\s*[A-Ha-h][4-9]/);
      if (full) continue;
      // 单孔或单轴配合（带Ø尺寸）
      const m = seg.match(/[Ø⌀φΦ]\s*(\d+(?:\.\d+)?)\s*([A-Ha-h][4-9])(?![\/])/);
      if (!m) continue;
      const key = m[2];
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({
        level: 'info', rule: '工艺性-配合代号',
        title: `配合代号只标了单一要素：Ø${m[1]} ${m[2]}`,
        detail: `该标注只出现「${m[2]}」，未在图面附近找到对应的轴/孔配合代号。` +
                '配合一般成对出现（孔 H7 / 轴 g6 等），请确认另一方是否漏标或这是独立标注意图。',
        ent: t.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 20：中心孔标注完整性 ----------
  // 中心孔的标准写法是：型号（A/B/C/R）+ 导向孔直径 + 固定孔直径 + 深度（或用 L）
  // 常见不规范：只写「中心孔 A3」缺直径/深度，或型号+直径但缺固定孔；
  // 判法：必须有中心孔关键词（"中心孔/GB/T 145" 等）才触发。
  // 注意：孤立的 "C1"、"A3" 极大概率是倒角标注，不是中心孔 —— 不能只用型号字母匹配。
  const CENTER_HOLE = /中心孔|中心冲|顶针孔|center\s*(?:hole|punch)|\b[A-C]\s*型\s*中心孔|GB\s*\/?\s*T\s*145/i;

  function ruleCenterHole(texts){
    const issues = [];
    const seen = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      if (!CENTER_HOLE.test(seg)) continue;          // 必须有中心孔关键词才触发（C1 倒角会被排除）
      const nums = seg.match(/\d+(?:\.\d+)?/g) || [];
      const key = seg.trim().slice(0, 16) + '|' + seg.length;
      if (seen.has(key)) continue;
      seen.add(key);
      if (nums.length < 2){
        issues.push({
          level: 'info', rule: '工艺性-中心孔',
          title: `中心孔标注缺尺寸：${seg.trim().slice(0, 24)}`,
          detail: '中心孔规范写法应包含型号（A/B/C）+ 导向孔直径 + 固定孔直径/深度（如「中心孔 B3.15/7」）。' +
                  `原注只有 ${nums.length} 个尺寸数字，请补充完整。`,
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 21：形位公差带值 ----------
  // 扫描 TOLERANCE 实体和含形位公差符号的文本，发现有形位公差却没带公差值（只有符号 + 基准）时提示；
  // 同时公差值明显过大（如 val > 2）也提示可能是漏了小数点。
  const TOLER_KEY = /(同轴度|位置度|平行度|垂直度|圆度|圆柱度|平面度|直线度|轮廓度|圆跳动|全跳动|对称度|倾斜度)/;

  function ruleGeoTolerance(texts, model){
    // (1) TOLERANCE 实体：有基准参考组（groupCode 331, 332, 333）说明有方向/基准；
    //     如果这些组有值但 300/301/302（带值）里是 0 或缺失 → 提示
    let entHit = 0;
    const tols = [];
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'TOLERANCE') continue;
      const hasRef = getG(e, 331) || getG(e, 332) || getG(e, 333);
      const val = Number(getG(e, 300));
      if (!hasRef) continue;          // 没有方向/基准组，可能不是形位公差
      entHit++;
      if (!isFinite(val) || val <= 0){
        tols.push({ ent: e, reason: '带值缺失' });
      } else if (val > 2){
        tols.push({ ent: e, reason: `带值 ${val} 偏大（可能漏小数点）` });
      }
    }
    const issues = tols.map(t => ({
      level: 'info', rule: '形位公差-带值',
      title: `形位公差${t.reason}`,
      detail: 'TOLERANCE 实体存在方向/基准组，但带值组（group 300）缺失或为 0。' +
              '形位公差应有明确公差带值，请核对公差框格填写是否完整。',
      ent: t.ent,
    }));
    // (2) 文本扫描：有形位公差关键词但缺数字公差值
    const textMiss = [];
    for (const t of (texts || [])){
      const seg = String(t.text || '');
      if (!TOLER_KEY.test(seg)) continue;
      if (/\d/.test(seg)) continue;        // 已有数字
      textMiss.push({ text: seg, ent: t.ent });
      if (textMiss.length >= MAX_PER_RULE) break;
    }
    for (const m of textMiss){
      issues.push({
        level: 'info', rule: '形位公差-带值',
        title: `形位公差无带值：${m.text.trim().slice(0, 32)}`,
        detail: '检测到形位公差关键词，但同段无数字公差值。如「位置度 0.1 A」「⊥0.05」。',
        ent: m.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 22：图层命名规范 ----------
  // 扫描实体图层名，如果含 AutoCAD 默认名「图层1 / Layer2 / Defpoints / 0」且同时
  // 也有一些专业图层名（如 图框_xx、TP_xx、标注、轮廓线 等），则提示混用。
  // 单独出现「0」图层放过（AutoCAD 默认层，很多图纸都用）。
  const BAD_LAYER = /^(图层\s*\d+|Layer\s*\d+|层\s*\d+|Layer_\s*\d+|LAYER\s*\d+)$|^Defpoints$/i;
  // 专业层关键词：避免子串误匹配（def 不再匹配，center 也不会匹配 Defpoints）
  const PROF_LAYER = /(图框|TP_|标注|轮廓|中心线|中心|粗|细|尺寸|剖面|填充|辅助|参考|hidden|center|dim|frame|尺寸线|表面|基准|孔|螺纹|齿|弹簧|轴承|法兰)/i;

  function ruleLayerNaming(model){
    if (!model || !model.entities) return [];
    const layerCnt = new Map();
    for (const e of model.entities){
      const l = getG(e, 8);
      if (!l) continue;
      layerCnt.set(l, (layerCnt.get(l) || 0) + 1);
    }
    const bad = new Set();
    const prof = new Set();
    for (const [l] of layerCnt){
      if (BAD_LAYER.test(l)) bad.add(l);
      if (PROF_LAYER.test(l)) prof.add(l);
    }
    // 必须同时出现专业图层和默认名图层才提示（可能图层没清理干净）
    if (bad.size === 0 || prof.size === 0) return [];
    const names = Array.from(bad).sort();
    return [{
      level: 'info', rule: '规范-图层命名',
      title: `图层含 AutoCAD 默认名：${names.join('、')}`,
      detail: '图纸已使用专业命名（如 TP_/图框_/标注 等），但仍混入 AutoCAD 默认层名，' +
              `建议清理：${names.join('、')}。Defpoints 层默认不打印，但误把图线画在上面会丢失。`,
      ent: null,
    }];
  }

  // ---------- 规则 23：形位公差基准完整性 ----------
  // 形位公差（位置度/方向度/跳动）通常需要标基准字母。
  // TOLERANCE 实体：组 300 为公差内容（如 ⊥0.1 A）；若 300 里有公差值/符号但没字母，且也没 330-333 基准组 → 提示。
  // 文本扫描：必须有明确的形位公差**关键词**（位置度/垂直度等），不能只靠符号（Ø 是直径标注高频符号，误报率高）。
  // TOLERANCE 实体分支：实体类型本身就是强信号，所以符号即可触发。
  const GT_SYMBOL_TOL_ENT = /[⊥⌀∥◎↕◯○⌓]|(同轴度|位置度|平行度|垂直度|圆度|圆柱度|平面度|直线度|轮廓度|圆跳动|全跳动|对称度|倾斜度)/;
  // 文本扫描分支：**只靠文字关键词**，避免把普通尺寸（如 Ø84.5）误判成形位公差。
  const GT_KW_TEXT = /同轴度|位置度|平行度|垂直度|圆度|圆柱度|平面度|直线度|轮廓度|圆跳动|全跳动|对称度|倾斜度|形位公差/;

  function ruleGeoTolBasis(texts, model){
    const issues = [];
    const seenTol = new Set();
    // (1) TOLERANCE 实体
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'TOLERANCE') continue;
      const txt = String(getG(e, 300) || '');
      if (!GT_SYMBOL_TOL_ENT.test(txt)) continue;
      // 有基准组 / 文本里含 A-H 字母（基准号） → 放过
      const hasBasis = getG(e, 331) || getG(e, 332) || getG(e, 333) ||
                       /\b[A-H]\b/.test(txt);
      if (hasBasis) continue;
      if (seenTol.has(txt)) continue;
      seenTol.add(txt);
      issues.push({
        level: 'info', rule: '形位公差-基准',
        title: `形位公差缺基准引用：${txt.trim().slice(0, 28)}`,
        detail: `TOLERANCE 内容为「${txt.trim()}」，未在组 330-333 或文本里找到基准字母（A/B/C/…）。` +
                '形位公差框格应在值后填基准字母如「⊥0.1 A」，请补齐。',
        ent: e,
      });
    }
    // (2) 文本：含形位公差关键词但整段没字母
    const seenTxt = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      if (!GT_KW_TEXT.test(seg)) continue;
      if (/\b[A-H]\b/.test(seg)) continue;    // 有基准字母
      const key = seg.trim().slice(0, 30);
      if (seenTxt.has(key)) continue;
      seenTxt.add(key);
      issues.push({
        level: 'info', rule: '形位公差-基准',
        title: `形位公差文本无基准字母：${key}`,
        detail: '文本里有形位公差关键词，但整段没有 A-H 基准字母。如「位置度 0.1 A」「⊥0.05 B」。',
        ent: t.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 24：螺距与小径配合 ----------
  // 已有 R15 检查「底孔与小径匹配」；这里补一条：
  // 如果螺纹标注里明确写了螺距 P×n（如 M8×1.25），却在同一图面附近完全找不到该螺纹规格的底孔 Ø 数字，
  // 提示可能漏了底孔标注。放过粗牙标准（表内有匹配），只对细牙/非标螺距触发。
  // 表：只放细牙/非标准螺距（粗牙走 R15 的 TAP_DRILL），底孔 ≈ 小径
  const FINE_PITCH = [
    [6, 0.75, 5.25],
    [8, 0.75, 7.25], [8, 1.25, 6.75],
    [10, 0.75, 9.25], [10, 1.25, 8.75], [10, 1.5, 8.5],
    [12, 1.25, 10.75], [12, 1.5, 10.5],
    [14, 1.25, 12.75], [14, 1.5, 12.5],
    [16, 1.25, 14.75], [16, 1.5, 14.5],
    [18, 1.5, 16.5], [18, 2, 16],
    [20, 1.5, 18.5], [20, 2, 18],
    [22, 1.5, 20.5], [22, 2, 20],
    [24, 1.5, 22.5], [24, 2, 22],
    [27, 2, 25], [27, 3, 24],
    [30, 2, 28], [30, 3, 27],
  ];

  function tapDrillFine(dia, pitch){
    for (const row of FINE_PITCH) if (row[0] === dia && row[1] === pitch) return row[2];
    return null;
  }

  function ruleThreadPitch(texts){
    const issues = [];
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      // M8×1.25 这种带螺距的写法
      const tm = seg.match(/M\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/);
      if (!tm) continue;
      const dia = parseFloat(tm[1]), pitch = parseFloat(tm[2]);
      const drill = tapDrillFine(dia, pitch);
      if (drill == null) continue;        // 非细牙/非标表不覆盖
      // 在同段里找 Ø + 数字（底孔）
      const rest = seg.slice(tm.index + tm[0].length);
      const hm = rest.match(/[Ø⌀φΦ]\s*(\d+(?:\.\d+)?)/);
      if (hm) continue;                   // 已有底孔标注
      issues.push({
        level: 'info', rule: '工艺性-细牙螺纹',
        title: `细牙螺纹 M${dia}×${pitch} 同段未标底孔`,
        detail: `已查到该螺纹对应的标准底孔 ≈ Ø${drill}。同段标注只写了「${tm[0]}」却没配 Ø${drill}，` +
                '建议补注：「M' + dia + '×' + pitch + ' 底孔 Ø' + drill + '」。',
        ent: t.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 25：技术要求重复段落 ----------
  // 只报告同一位置、同一图层、同一块内的重复长文本，避免把不同视图中的
  // [SEE DETAIL B]、材料名、引用编号等正常重复标注误判为复制粘贴错误。
  const DATE_RE = /\d{4}[\/\.\-年]\d{1,2}[\/\.\-月]\d{1,2}[日]?/;
  const HEADER_KEY_RE = /(DATE|日期|图号|代号|版本|rev|REV|比例|SCALE|材料|材质|重量|审批|设计|审核|工艺)/i;
  const CALLOUT_RE = /^\s*\[[\s\S]*\]\s*$/;
  function duplicateNotePos(t){
    const e = t && t.ent;
    if (!e) return { x: 'na', y: 'na', layer: 'na', block: 'na', view: 'na' };
    const x = num(getG(e, 10), null), y = num(getG(e, 20), null);
    return {
      x: x == null ? 'na' : Math.round(x * 10) / 10,
      y: y == null ? 'na' : Math.round(y * 10) / 10,
      layer: getG(e, 8) || '0',
      block: _blkOf.get(e) || '',
      view: viewIdOf(e) || 'na',
    };
  }
  function ruleDuplicateNote(texts){
    const map = new Map();       // 内容 + 位置 + 图层 + 块名 → { text, count, ents: [] }
    for (const t of (texts || [])){
      const seg = String(t.text || '').trim();
      const clean = seg.replace(/\s+/g, '');
      if (clean.length < 6) continue;
      if (DATE_RE.test(seg)) continue;
      if (HEADER_KEY_RE.test(seg)) continue;
      if (CALLOUT_RE.test(seg)) continue;
      const pos = duplicateNotePos(t);
      const key = clean + '|' + pos.block + '|' + pos.layer + '|' + pos.x + '|' + pos.y + '|' + pos.view;
      const ex = map.get(key);
      if (ex){ ex.count++; if (t.ent) ex.ents.push(t.ent); }
      else map.set(key, { text: seg, count: 1, ents: t.ent ? [t.ent] : [] });
    }
    const issues = [];
    for (const [, v] of map){
      if (v.count < 2) continue;
      issues.push({
        level: 'info', rule: '规范-重复文本',
        title: `同一位置有 ${v.count} 段相同文字`,
        detail: `「${v.text.trim().slice(0, 36)}${v.text.length > 36 ? '…' : ''}」在同一位置/图层出现 ${v.count} 次，` +
                '可能是模板默认段落、或复制后忘记改。建议核对是否真的需要多处声明。',
        ent: v.ents[0] || null,
      });
    }
    return issues;
  }
  // ---------- 规则 32：深孔（小孔）加工可行性 ----------
  // 2D DXF 投影无法判断真实深度，所以只做"孔直径 < 0.5mm → CNC 机械加工下限"的保守提示。
  // 加工小孔（Ø < 0.5mm）需电火花/激光/特殊钻头，常规 CNC 刀具无法加工。
  const MIN_CNC_HOLE = 0.5;   // mm（经验下限）
  function ruleSmallHole(texts, model){
    const issues = [];
    let scanned = 0;
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'CIRCLE') continue;
      scanned++;
      const r = Number(getG(e, 40));
      if (!isFinite(r) || r <= 0) continue;
      const dia = r * 2;
      if (dia < MIN_CNC_HOLE){
        issues.push({
          level: 'warn', rule: '工艺性-深孔',
          title: `小孔 Ø${dia.toFixed(2)}mm 加工可行性存疑`,
          detail: `检测到直径仅 ${dia.toFixed(2)}mm 的圆孔（半径 r=${r.toFixed(2)}）。` +
                  '常规 CNC 机械加工下限约 Ø0.5mm，更小的孔需要电火花(EDM)、激光打孔或特殊硬质合金钻头。' +
                  '请核对工艺标注和零件材料是否匹配。',
          ent: e,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 33：螺栓孔最小间距 ----------
  // 板件上两个螺栓孔的圆心距应 ≥ 2×Ø（金属件经验下限）。太近会导致孔壁间金属过薄、拧螺栓时板材变形。
  // 只做 2D 投影检查（可能不同视图的孔重叠），所以只提示"下限违规"。
  function ruleHoleSpacing(texts, model){
    const issues = [];
    const MIN_HOLE_R = 3;   // mm，小于此值的圆大概率是中心标记/装饰圆，跳过
    const ents = (model && model.entities) || [];
    const circles = [];
    for (const e of ents){
      if (e.type !== 'CIRCLE') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      if (!isFinite(cx) || !isFinite(cy) || !isFinite(r)) continue;
      if (r <= 0 || r < MIN_HOLE_R) continue;
      const layer = String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (LOOP_SKIP_LAYER.test(layer)) continue;
      circles.push({ x: cx, y: cy, r, layer, e, view: viewIdOf(e) || 'na', isHole: true });
    }
    // 也把 ARC 近似整圆（≥300°）加进来
    const arcGroups = {};
    for (const e of ents){
      if (e.type !== 'ARC') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      const a0 = Number(getG(e, 50)), a1 = Number(getG(e, 51));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_HOLE_R)) continue;
      if (!isFinite(a0) || !isFinite(a1)) continue;
      const layer = String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (LOOP_SKIP_LAYER.test(layer)) continue;
      let d = a1 - a0;
      while (d < 0) d += 360;
      while (d >= 360) d -= 360;
      const key = Math.round(cx*100)+'|'+Math.round(cy*100)+'|'+Math.round(r*100)+'|'+layer;
      let g = arcGroups[key];
      if (!g){ g = { x:cx, y:cy, r, layer, sweep:0 }; arcGroups[key] = g; }
      g.sweep += d;
    }
    for (const k in arcGroups) if (arcGroups[k].sweep >= 300){
      const g = arcGroups[k];
      circles.push({ x: g.x, y: g.y, r: g.r, layer: g.layer, e: null, isHole: true });
    }
    if (circles.length < 2) return [];
    // ========== 关键修复：孔 vs 外轮廓/中心大孔 ==========
    // 旧算法用 top-15% 阈值：孔数 ≥7 时会退化成「取第 2 大半径」，把全部圆都当疑似轮廓，
    // 再靠 hasHoleTextNear 的 r*3 豁免救回；中心大孔 r=40.5 的豁免半径达 121.5mm，
    // 会被图面任意一条含 Ø/M 的引线标注救回当螺栓孔，产生「孔间距偏小」误报。
    // 改为按孔组中位半径做离群判定，并给文字豁免加固定上限。
    if (circles.length >= 5){
      const rs = circles.map(c => c.r).sort((a, b) => a - b);
      const medianR = rs[Math.floor(rs.length / 2)] || 0;
      const HOLE_TEXT_SIG = /[Øøφ]|M\s*\d|螺栓|通孔|沉孔|铰孔|攻丝|内螺纹|bore|bolt/i;
      const txs = [];
      for (const t of (texts || [])){
        if (!t || !t.ent) continue;
        if (!HOLE_TEXT_SIG.test(String(t.text || ''))) continue;
        txs.push({ x: Number(getG(t.ent, 10)) || 0, y: Number(getG(t.ent, 20)) || 0 });
      }
      function hasHoleTextNear(cx, cy, r){
        // 豁免半径有上限，避免大圆覆盖整张图被任意标注救回
        const reach = Math.min(Math.max(r * 1.5, 12), 40);
        for (const tx of txs){
          if (Math.hypot(tx.x - cx, tx.y - cy) < reach) return true;
        }
        return false;
      }
      for (const c of circles){
        // 半径显著大于孔组中位数的圆 = 外轮廓 / 中心大孔，直接排除，不允许文字救回
        if (c.r > medianR * 2.5){ c.isHole = false; continue; }
        // 其余偏大圆：无邻近孔文字者视为轮廓
        if (c.r > medianR * 1.25 && !hasHoleTextNear(c.x, c.y, c.r)) c.isHole = false;
      }
    }
    // 真正参与孔间距计算的只有 isHole=true 的圆
    const realHoles = circles.filter(c => c.isHole);
    if (realHoles.length < 2) return [];
    // 按视图 + 图层分组，组内两两比间距
    const byViewLayer = {};
    for (const c of realHoles){
      const vk = viewIdOf(c.e) || 'na';
      const key = vk + '|' + c.layer;
      (byViewLayer[key] = byViewLayer[key] || []).push(c);
    }
    for (const key in byViewLayer){
      const cs = byViewLayer[key];
      const layer = cs[0].layer;
      for (let i = 0; i < cs.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < cs.length && issues.length < MAX_PER_RULE; j++){
          const a = cs[i], b = cs[j];
          const dx = a.x - b.x, dy = a.y - b.y;
          const d = Math.hypot(dx, dy);
          // 同心孔 / 近同心孔跳过（底孔+大径 圆心差可能到 0.2mm）
          if (d < 1e-6) continue;
          const rMin = Math.min(a.r, b.r), rMax = Math.max(a.r, b.r);
          const rRatio = rMin / rMax;
          if (rRatio > 0.6 && rRatio < 0.99 && d < rMin * 0.5) continue;
          // 螺栓孔组是同规格等径圆；直径差 >20% 属不同孔组（中心大孔 vs PCD 分布孔），
          // 互相比间距没有工艺意义，直接跳过 —— 这是「孔间距偏小」误报的第二道防线。
          if (rRatio < 0.8) continue;
          const minDia = rMin * 2;   // 与文案「较小孔直径」一致（旧代码误用 Math.max）
          const spacingRatio = d / minDia;
          if (spacingRatio < 2 && d > 1e-6){
            issues.push({
              level: 'info', rule: '规范-孔间距',
              title: `孔间距偏小：${d.toFixed(2)}mm（≈${spacingRatio.toFixed(2)}×Ø）`,
              detail: `两个圆孔圆心距 ${d.toFixed(2)}mm，较小孔直径 ${minDia.toFixed(2)}mm。` +
                      '金属板件上螺栓孔间距建议 ≥ 2×孔径，过近会导致孔壁金属过薄、拧紧时板材变形。' +
                      `（图层「${layer}」内同规格孔组检测，已排除外轮廓/中心大圆与不同视图）`,
              ent: a.e || null,
            });
          }
        }
      }
    }
    return issues;
  }

  // ---------- 规则 34：最小边距（孔边到外轮廓）----------
  // 孔边到最近有效轮廓线的净距应 ≥ 孔直径（冲压/激光切割保守下限）。
  // 中心线、尺寸线、隐藏线、图框和文字轮廓不是外轮廓；穿过孔内的线也必须排除，
  // 否则常见的十字中心线会让圆心距恒为 0，产生整批误报。
  // 使用 viewIdOf 按视图分组，避免跨投影视图（主/侧/俯轮廓不同）的误匹配。
  function ruleMinEdgeDistance(texts, model){
    const issues = [];
    const MIN_HOLE_R = 3;
    const ents = (model && model.entities) || [];
    const _ln = e => String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
    const usableLayer = e => !LOOP_SKIP_LAYER.test(_ln(e));
    const circles = [];
    for (const e of ents){
      if (e.type !== 'CIRCLE') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_HOLE_R)) continue;
      if (!usableLayer(e)) continue;
      circles.push({ x: cx, y: cy, r, layer: _ln(e), e, view: viewIdOf(e) || 'na', isHole: true });
    }
    // 也把 ARC 近似整圆（≥300°）加进来
    const arcGroups = {};
    for (const e of ents){
      if (e.type !== 'ARC') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      const a0 = Number(getG(e, 50)), a1 = Number(getG(e, 51));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_HOLE_R)) continue;
      if (!isFinite(a0) || !isFinite(a1)) continue;
      if (!usableLayer(e)) continue;
      let d = a1 - a0;
      while (d < 0) d += 360;
      while (d >= 360) d -= 360;
      const key = Math.round(cx*100)+'|'+Math.round(cy*100)+'|'+Math.round(r*100)+'|'+_ln(e);
      let g = arcGroups[key];
      if (!g){ g = { x:cx, y:cy, r, layer:_ln(e), view:viewIdOf(e)||'na', sweep:0 }; arcGroups[key] = g; }
      g.sweep += d;
    }
    for (const k in arcGroups) if (arcGroups[k].sweep >= 300){
      const g = arcGroups[k];
      circles.push({ x: g.x, y: g.y, r: g.r, layer: g.layer, e: null, view: g.view, isHole: true });
    }
    if (circles.length < 1) return [];
    // ========== 和 R33 一致：排除外轮廓大圆 ==========
    if (circles.length >= 5){
      const sortedByR = [...circles].sort((a, b) => b.r - a.r);
      const topCutoffIdx = Math.max(1, Math.floor(sortedByR.length * 0.15));
      const topRThreshold = sortedByR[Math.min(topCutoffIdx, sortedByR.length-1)].r;
      const HOLE_TEXT_SIG = /[Øøφ]|M\s*\d|螺栓|通孔|沉孔|铰孔|攻丝|内螺纹|bore|bolt/i;
      const txs = [];
      for (const t of (texts || [])){
        if (!t || !t.ent) continue;
        if (!HOLE_TEXT_SIG.test(String(t.text || ''))) continue;
        txs.push({ x: Number(getG(t.ent, 10)) || 0, y: Number(getG(t.ent, 20)) || 0 });
      }
      for (const c of circles){
        if (c.r >= topRThreshold){
          let near = false;
          for (const tx of txs) if (Math.hypot(tx.x - c.x, tx.y - c.y) < c.r * 3){ near = true; break; }
          if (!near) c.isHole = false;
        }
      }
    }
    const realHoles = circles.filter(c => c.isHole);
    // 收集外轮廓线段（LINE + LWPOLYLINE 各段），标记 view + layer
    const edges = [];
    for (const e of ents){
      if (!usableLayer(e)) continue;
      const vk = viewIdOf(e) || 'na';
      const ly = _ln(e);
      if (e.type === 'LINE'){
        const x1=Number(getG(e,10)), y1=Number(getG(e,20)), x2=Number(getG(e,11)), y2=Number(getG(e,21));
        if ([x1,y1,x2,y2].every(Number.isFinite)) edges.push({ x1, y1, x2, y2, layer: ly, view: vk, e });
      } else if (e.type === 'LWPOLYLINE'){
        const pts = polyPoints(e);
        for (let i = 1; i < pts.length; i++){
          edges.push({ x1: pts[i-1].x, y1: pts[i-1].y, x2: pts[i].x, y2: pts[i].y, layer: ly, view: vk, e });
        }
        if ((Number(getG(e, 70)) & 1) === 1 && pts.length > 2){
          const a = pts[pts.length - 1], b = pts[0];
          edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, layer: ly, view: vk, e });
        }
      }
    }
    if (!realHoles.length || !edges.length) return [];
    function ptSegDist(cx, cy, x1, y1, x2, y2){
      const dx = x2 - x1, dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-12) return Math.hypot(cx - x1, cy - y1);
      let t = ((cx - x1) * dx + (cy - y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(cx - (x1 + t * dx), cy - (y1 + t * dy));
    }
    for (const c of realHoles){
      if (issues.length >= MAX_PER_RULE) break;
      let minCenter = Infinity, minClear = Infinity;
      const insideEps = Math.max(1e-6, c.r * 0.02);
      for (const seg of edges){
        // 同视图 + 同图层才匹配——跨视图（不同投影视图）或跨图层（孔在"尺寸"层，轮廓在"轮廓"层）都跳过
        if (seg.view !== c.view || seg.layer !== c.layer) continue;
        const d = ptSegDist(c.x, c.y, seg.x1, seg.y1, seg.x2, seg.y2);
        if (d < c.r - insideEps) continue;   // 孔内部的线跳过（中心线穿过孔心等）
        const clear = d - c.r;
        if (clear < minClear){ minClear = clear; minCenter = d; }
      }
      const dia = c.r * 2;
      if (minClear < Infinity && minClear < dia){
        issues.push({
          level: 'info', rule: '规范-最小边距',
          title: `孔边距轮廓仅 ${minClear.toFixed(2)}mm（≈${(minClear/dia).toFixed(2)}×Ø）`,
          detail: `孔边到最近有效轮廓的净距仅 ${minClear.toFixed(2)}mm（圆心距 ${minCenter.toFixed(2)}mm，孔径 ${dia.toFixed(2)}mm）。` +
                  '冲压/激光切割下限通常要求孔边距 ≥ 孔径，过小会导致板材撕裂或变形。' +
                  `（视图 ${c.view}、图层「${c.layer}」内检测，已排除中心线、隐藏线和跨视图匹配）`,
          ent: c.e || null,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 35：沉头/沉孔角度规范 ----------
  // 铁则：只在「尺寸标注语境」下要求角度，纯文字工艺说明（如 "COUNTERSINK TAPPED HOLES"）跳过
  // 判定为「尺寸标注语境」的特征：句子内同时出现 countersink 关键词 + (数字带单位符号 / Ø/M/φ/R/×)
  // 判定为「纯文字工艺说明」：句子只有文字，没有任何尺寸/测量符号
  const COUNTERSINK_RE = /沉头|沉孔|counter(sink|bore)/i;
  const ANGLE_NUM_RE = /\b(89|90|180|8[0-9]|9[0-9]|1[0-8][0-9])°?/;
  // 尺寸标注意图特征：数字带单位/符号，或工程符号（Ø、φ、R、M 螺纹、× 乘号）
  const DIM_CALLOUT_INTENT_RE =
    /\b\d+[°"']|Ø|φ|R\s*\d+|M\s*\d|×|x\s*\d|-\s*\d+|\b\d+\.\d+\b/i;
  // 通用工艺说明模式（这些句子里的 countersink 是过程动词，不是需要标注的特征）
  const PROCESS_NOTE_RE =
    /(to\s+(body|face|surface|size)|after\s+(tap|tapping|thread|drill)|remov(e|ing)|debur|sharpen|chamfer)/i;
  function ruleCountersinkAngle(texts){
    const issues = [];
    const seen = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      const lines = seg.split(/[\n\r]+/);
      for (const line of lines){
        const segTrim = line.trim();
        if (!segTrim) continue;
        if (!COUNTERSINK_RE.test(segTrim)) continue;
        if (ANGLE_NUM_RE.test(segTrim)) continue;   // 已有角度
        // 修复：纯文字工艺说明 → 跳过（不是需要角度的尺寸标注）
        const hasDIMIntent = DIM_CALLOUT_INTENT_RE.test(segTrim);
        const isProcessNote = PROCESS_NOTE_RE.test(segTrim) && !hasDIMIntent;
        if (isProcessNote) continue;
        // 没有尺寸意图也没有工艺说明词 → 保守跳过（避免误报）
        if (!hasDIMIntent) continue;
        const key = segTrim.slice(0, 25);
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({
          level: 'info', rule: '工艺性-沉头沉孔',
          title: `沉头/沉孔标注缺角度`,
          detail: `检测到「${key}」含沉头/沉孔关键词，但同段内找不到角度数字（如 90° 沉头、180° 沉孔）。` +
                  '沉头通常应为 90°，沉孔应为 180°（平底）。请核对是否漏标。',
          ent: t.ent,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 36：螺纹孔加工空间 ----------
  // 两个 M 大径 CIRCLE（带"螺纹/内螺纹/M"关键词）圆心距 < 大径×1.2 → 丝锥加工空间不足。
  function ruleThreadClearance(texts, model){
    const issues = [];
    const ents = (model && model.entities) || [];
    const THREAD_SIG = /\bM\s*\d|螺纹|内螺纹|外螺纹/i;
    const MIN_R = 3;
    const circles = [];
    for (const e of ents){
      if (e.type !== 'CIRCLE') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_R)) continue;
      const layer = String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (LOOP_SKIP_LAYER.test(layer)) continue;
      circles.push({ x: cx, y: cy, r, layer, e, isHole: true });
    }
    // TOP 15% 大圆排除（外轮廓、法兰大圆），TEXT 信号恢复
    if (circles.length >= 5){
      const sorted = [...circles].sort((a,b) => b.r - a.r);
      const thr = sorted[Math.min(Math.max(1, Math.floor(sorted.length*0.15)), sorted.length-1)].r;
      const SIG = /[Øøφ]|M\s*\d|螺栓|通孔|沉孔|铰孔|攻丝|内螺纹|bore|bolt/i;
      const sigTxs = [];
      for (const t of (texts||[])) if (t && t.ent && SIG.test(String(t.text||'')))
        sigTxs.push({ x: Number(getG(t.ent,10))||0, y: Number(getG(t.ent,20))||0 });
      for (const c of circles) if (c.r >= thr){
        let near = false;
        for (const tx of sigTxs) if (Math.hypot(tx.x-c.x, tx.y-c.y) < c.r*3){ near = true; break; }
        if (!near) c.isHole = false;
      }
    }
    const realHoles = circles.filter(c => c.isHole);
    if (realHoles.length < 2) return [];
    const allTxs = (texts || []).map(t => ({
      x: Number(getG(t.ent, 10)) || 0,
      y: Number(getG(t.ent, 20)) || 0,
      txt: String(t.text || ''),
    }));
    // 标记哪些 realHole 是螺纹孔
    const threaded = realHoles.map(c => {
      for (const tx of allTxs){
        if (THREAD_SIG.test(tx.txt) && Math.hypot(tx.x - c.x, tx.y - c.y) < c.r * 6) return true;
      }
      return false;
    });
    const n = realHoles.length;
    for (let i = 0; i < n && issues.length < MAX_PER_RULE; i++){
      if (!threaded[i]) continue;
      for (let j = i + 1; j < n && issues.length < MAX_PER_RULE; j++){
        if (!threaded[j]) continue;
        if (realHoles[i].layer !== realHoles[j].layer) continue;
        const a = realHoles[i], b = realHoles[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d < 1e-6) continue;   // 同心孔跳过
        // 近同心孔跳过：半径比在 0.6-0.99 之间且圆心距 < 小孔半径 × 0.5
        const rRatio = Math.min(a.r, b.r) / Math.max(a.r, b.r);
        if (rRatio > 0.6 && rRatio < 0.99 && d < Math.min(a.r, b.r) * 0.5) continue;
        const maj = Math.max(a.r, b.r) * 2;
        if (maj <= 0 || d / maj < 1.2){
          issues.push({
            level: 'info', rule: '工艺性-螺纹',
            title: `螺纹孔间距偏小：${d.toFixed(2)}mm < 1.2×Ø${maj.toFixed(2)}`,
            detail: `两个疑似螺纹孔的圆心距仅 ${d.toFixed(2)}mm，较大孔大径 ${maj.toFixed(2)}mm。` +
                    '丝锥加工空间不足时，可能需要专用夹具或改分步工序。',
            ent: a.e || null,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 37：激光切割尖角 ----------
  // LWPOLYLINE 连续三段夹角 < 30° 且无圆角/倒角 → 激光切割时尖角烧蚀。
  function ruleLaserSharpCorner(texts, model){
    const issues = [];
    // 检查是否有"激光切割"相关文本（没有的话保守跳过，避免误伤普通机加图）
    const hasLaserText = (texts || []).some(t => /激光|laser|切割/i.test(String(t.text || '')));
    if (!hasLaserText) return [];
    // 收集所有 LWPOLYLINE 顶点序列
    const ents = (model && model.entities) || [];
    for (const e of ents){
      if (e.type !== 'LWPOLYLINE') continue;
      let cur = null, pts = [], flag = 0;
      for (const g of (e.groups || [])){
        if (g[0] === 70) flag = Number(g[1]);
        else if (g[0] === 10) cur = { x: Number(g[1]), y: null };
        else if (g[0] === 20 && cur){ cur.y = Number(g[1]); pts.push(cur); cur = null; }
      }
      if (pts.length < 3) continue;
      // 闭合多段线首尾也做角
      if ((flag & 1) === 1) pts.push({ x: pts[0].x, y: pts[0].y });
      function angleBetween(p1, p2, p3){
        const v1x = p2.x - p1.x, v1y = p2.y - p1.y;
        const v2x = p3.x - p2.x, v2y = p3.y - p2.y;
        const dot = v1x * v2x + v1y * v2y;
        const n1 = Math.hypot(v1x, v1y), n2 = Math.hypot(v2x, v2y);
        if (n1 < 1e-6 || n2 < 1e-6) return 0;
        const cosA = Math.max(-1, Math.min(1, dot / (n1 * n2)));
        return Math.acos(cosA) * 180 / Math.PI;
      }
      for (let k = 0; k + 2 < pts.length; k++){
        const ang = angleBetween(pts[k], pts[k+1], pts[k+2]);
        if (ang < 30 && ang > 0.1){
          if (issues.length >= MAX_PER_RULE) break;
          issues.push({
            level: 'warn', rule: '工艺性-激光切割',
            title: `尖角 ${ang.toFixed(1)}° 可能烧蚀`,
            detail: `激光切割轮廓处检测到夹角仅 ${ang.toFixed(1)}° 的尖角。` +
                    '激光切割尖角处热集中容易导致烧蚀、挂渣或精度损失。建议增加 ≥2mm 圆角或改用倒角过渡。',
            ent: e,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 38：薄壁冲压失稳 ----------
  // LWPOLYLINE 两平行轮廓线段间距 < 3mm 且长 > 5×间距 → 薄板冲压时翘曲失稳。
  // 同样需要"冲压/钣金"关键词才触发，避免误伤普通机加图。
  function ruleThinWallStamping(texts, model){
    const issues = [];
    const hasStampText = (texts || []).some(t => /冲压|钣金|stamp|sheet\s*metal/i.test(String(t.text || '')));
    if (!hasStampText) return [];
    const ents = (model && model.entities) || [];
    const segs = segsOf(ents);
    // 检查水平线对
    for (const a of segs.h){
      if (issues.length >= MAX_PER_RULE) break;
      const lenA = a.x1 - a.x0;
      if (lenA < 15) continue;   // 太短跳过
      for (const b of segs.h){
        if (b === a) continue;
        const d = Math.abs(a.y - b.y);
        if (d < 1e-6) continue;   // 重合
        if (d > 3) continue;      // 间距不够小
        // 投影重叠
        const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
        if (overlap < 10) continue;
        if (overlap / d > 5){
          issues.push({
            level: 'info', rule: '工艺性-冲压',
            title: `薄壁间距偏小 ${d.toFixed(2)}mm`,
            detail: `钣金件检测到两平行轮廓线段间距仅 ${d.toFixed(2)}mm，投影重叠长度 ${overlap.toFixed(1)}mm（> 5×间距）。` +
                    '薄板冲压时容易因壁薄而翘曲失稳或回弹。建议加筋或增厚。',
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 39：最小圆角加工可行性 ----------
  // ARC 半径 < 0.2mm → 常规 CNC 铣刀无法加工，需要特殊小刀或电火花。
  // 只检查 ARC 实体（不是文本标注的 R 值），避免误伤尺寸标注里的 R3/R5 等。
  const MIN_ARC_R = 0.2;   // mm（经验下限，Ø0.4mm 铣刀）
  function ruleMinArcRadius(texts, model){
    const issues = [];
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'ARC') continue;
      const r = Number(getG(e, 40));
      if (!isFinite(r) || r <= 0) continue;
      if (r < MIN_ARC_R){
        if (issues.length >= MAX_PER_RULE) break;
        issues.push({
          level: 'info', rule: '工艺性-圆角',
          title: `圆角半径仅 ${r.toFixed(2)}mm`,
          detail: `检测到半径 ${r.toFixed(2)}mm 的圆弧（最小可加工半径通常 ≥ 0.2mm，对应 Ø0.4mm 铣刀）。` +
                  '过小的圆角需要用极小直径铣刀或电火花加工，加工成本大幅上升。建议增大圆角或改为直角清根。',
          ent: e,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 40：螺纹底孔过大（螺纹牙数不足）----------
  // 同圆心有两个 CIRCLE：大的是螺纹大径（M8 等），小的是底孔。
  // 如果底孔/大径 > 0.95 → 底孔过大，螺纹牙形太浅，连接强度不足。
  // 触发条件极其严格：同圆心 + 半径比在 0.6-1.0 之间（排除同心圆装饰等）。
  function ruleThreadOversizeHole(texts, model){
    const issues = [];
    const ents = (model && model.entities) || [];
    const MIN_R = 3;
    const circles = [];
    for (const e of ents){
      if (e.type !== 'CIRCLE') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_R)) continue;
      const layer = String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (LOOP_SKIP_LAYER.test(layer)) continue;
      circles.push({ x: cx, y: cy, r, layer, e, view: viewIdOf(e) || 'na', isHole: true });
    }
    // TOP 15% 大圆排除（外轮廓不是孔）
    if (circles.length >= 5){
      const sorted = [...circles].sort((a,b) => b.r - a.r);
      const thr = sorted[Math.min(Math.max(1, Math.floor(sorted.length*0.15)), sorted.length-1)].r;
      const SIG = /[Øøφ]|M\s*\d|螺栓|通孔|沉孔|铰孔|攻丝|内螺纹|bore|bolt/i;
      const sigTxs = [];
      for (const t of (texts||[])) if (t && t.ent && SIG.test(String(t.text||'')))
        sigTxs.push({ x: Number(getG(t.ent,10))||0, y: Number(getG(t.ent,20))||0 });
      for (const c of circles) if (c.r >= thr){
        let near = false;
        for (const tx of sigTxs) if (Math.hypot(tx.x-c.x, tx.y-c.y) < c.r*3){ near = true; break; }
        if (!near) c.isHole = false;
      }
    }
    const realHoles = circles.filter(c => c.isHole);
    if (realHoles.length < 2) return [];
    const groups = [];
    for (const c of realHoles){
      let g = groups.find(gg => Math.hypot(gg.cx - c.x, gg.cy - c.y) < 1 && gg.layer === c.layer && gg.view === c.view);
      if (!g){ g = { cx: c.x, cy: c.y, layer: c.layer, view: c.view, circles: [] }; groups.push(g); }
      g.circles.push(c);
    }
    for (const g of groups){
      if (g.circles.length < 2) continue;
      // 按半径排序
      g.circles.sort((a, b) => a.r - b.r);
      // 找最小和最大的配对（底孔 + 螺纹大径）
      const small = g.circles[0], big = g.circles[g.circles.length - 1];
      if (small.r >= big.r) continue;
      const ratio = small.r / big.r;
      // 真正的底孔/大径比例在 ISO 标准里是 0.75-0.85（如 M8 大径 4mm / 底孔 3.3mm = 0.825）
      // 比例 < 0.5 或 > 0.95 都不是底孔+大径配对（>0.95 大概率是 CAD 解析产生的近似等径重复圆）
      if (ratio < 0.5 || ratio > 0.95) continue;
      // 半径差绝对值必须 ≥ 0.5mm（排除解析精度导致的亚毫米差误判）
      if (big.r - small.r < 0.5) continue;
      if (ratio > 0.90){
        if (issues.length >= MAX_PER_RULE) break;
        issues.push({
          level: 'info', rule: '工艺性-螺纹',
          title: `螺纹底孔过大（底孔/大径 ≈ ${(ratio*100).toFixed(0)}%）`,
          detail: `同圆心检测到大孔（r=${big.r.toFixed(2)}mm）和小孔（r=${small.r.toFixed(2)}mm），半径比约 ${ratio.toFixed(2)}。` +
                  '螺纹底孔过大时，螺纹牙形太浅，有效螺纹圈数不足，连接强度明显降低。' +
                  '请核对底孔直径是否符合 GB/T 196-2003 等标准（底孔 ≈ 大径 × 0.85）。',
          ent: small.e || null,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 41：孔阵列分度不均 ----------
  // 3+ 个 CIRCLE 近似同圆心 + 角度间隔偏差 > 10% → PCD 孔间距不均。
  // 极少见的错误（通常是复制阵列时手动偏移），但一旦发现高价值。
  function ruleHoleArrayUneven(texts, model){
    const issues = [];
    const ents = (model && model.entities) || [];
    const MIN_R = 3;
    const circles = [];
    for (const e of ents){
      if (e.type !== 'CIRCLE') continue;
      const cx = Number(getG(e, 10)), cy = Number(getG(e, 20)), r = Number(getG(e, 40));
      if (!(isFinite(cx) && isFinite(cy) && isFinite(r) && r > MIN_R)) continue;
      const layer = String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (LOOP_SKIP_LAYER.test(layer)) continue;
      circles.push({ x: cx, y: cy, r, layer, e, view: viewIdOf(e) || 'na', isHole: true });
    }
    // TOP 15% 大圆排除（外轮廓投影不是孔阵列）
    if (circles.length >= 5){
      const sorted = [...circles].sort((a,b) => b.r - a.r);
      const thr = sorted[Math.min(Math.max(1, Math.floor(sorted.length*0.15)), sorted.length-1)].r;
      const SIG = /[Øøφ]|M\s*\d|螺栓|通孔|沉孔|铰孔|攻丝|内螺纹|bore|bolt/i;
      const sigTxs = [];
      for (const t of (texts||[])) if (t && t.ent && SIG.test(String(t.text||'')))
        sigTxs.push({ x: Number(getG(t.ent,10))||0, y: Number(getG(t.ent,20))||0 });
      for (const c of circles) if (c.r >= thr){
        let near = false;
        for (const tx of sigTxs) if (Math.hypot(tx.x-c.x, tx.y-c.y) < c.r*3){ near = true; break; }
        if (!near) c.isHole = false;
      }
    }
    const realHoles = circles.filter(c => c.isHole);
    const n = realHoles.length;
    if (n < 3) return [];
    const groups = [];
    for (const c of realHoles){
      let g = groups.find(gg => Math.hypot(gg.cx - c.x, gg.cy - c.y) < 1 &&
                                Math.abs(gg.r - c.r) < gg.r * 0.3 &&
                                gg.layer === c.layer && gg.view === c.view);
      if (!g){ g = { cx: c.x, cy: c.y, r: c.r, layer: c.layer, view: c.view, circles: [] }; groups.push(g); }
      g.circles.push(c);
    }
    for (const g of groups){
      if (g.circles.length < 3) continue;
      // 用组内所有圆的平均圆心作为阵列中心
      let cx = 0, cy = 0;
      for (const c of g.circles){ cx += c.x; cy += c.y; }
      cx /= g.circles.length; cy /= g.circles.length;
      // ========== 关键验证：阵列半径一致性 ==========
      // PCD 孔阵列的所有孔到中心距离必须近似相等（否则根本不是阵列）
      // 如果最远/最近距离比 > 2 → 不是同心圆阵列，跳过
      const dists = g.circles.map(c => Math.hypot(c.x - cx, c.y - cy));
      const maxD = Math.max(...dists), minD = Math.min(...dists);
      if (minD < 1 || maxD / minD > 2) continue;   // 不是阵列，跳过
      // 计算每个圆相对于阵列中心的角度
      const angles = g.circles.map(c => Math.atan2(c.y - cy, c.x - cx));
      // 排序并展开为 [0, 2π]
      angles.sort((a, b) => a - b);
      // 计算相邻角度差
      const gaps = [];
      for (let i = 0; i < angles.length; i++){
        const next = (i + 1) % angles.length;
        let gap = angles[next] - angles[i];
        if (gap < 0) gap += 2 * Math.PI;
        gaps.push(gap);
      }
      const avgGap = (2 * Math.PI) / gaps.length;
      // 检查最大偏差
      const maxDev = Math.max(...gaps.map(x => Math.abs(x - avgGap) / avgGap));
      if (maxDev > 0.10){   // > 10% 偏差
        if (issues.length >= MAX_PER_RULE) break;
        issues.push({
          level: 'info', rule: '规范-孔阵列',
          title: `孔阵列分度不均（偏差 ${(maxDev*100).toFixed(1)}%）`,
          detail: `检测到 ${g.circles.length} 个近似等径（Ø=${(g.r*2).toFixed(2)}mm）的圆孔成阵列分布，` +
                  `角度间隔最大偏差达 ${(maxDev*100).toFixed(1)}%（理论均分应为 ${(avgGap*180/Math.PI).toFixed(1)}°）。` +
                  '孔阵列间距不均可能导致装配困难或受力不均。建议检查是否为手动偏移而非阵列命令。',
          ent: g.circles[0].e || null,
        });
      }
    }
    return issues;
  }

  // ================================================================
  // 3D STEP 可加工性分析（Phase 2）
  // 数据源：occt-import-js 经 core/renderer.js 暴露的 curSrcs
  // 每个 src 结构：{ name, attributes:{position:{array}, normal:{array}}, index:{array}, brep_faces:[{first,last}] }
  // =================================================================

  // 法向聚类 → 面类型推断：plane / curved / spline
  function classifyFaceType(triNorms){
    const n = triNorms.length;
    if (n === 0) return 'unknown';
    let ax = 0, ay = 0, az = 0;
    for (const nm of triNorms){ ax += nm[0]; ay += nm[1]; az += nm[2]; }
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    let varSum = 0;
    for (const nm of triNorms){
      const d = nm[0]*ax + nm[1]*ay + nm[2]*az;
      varSum += (1 - d * d);
    }
    const variance = varSum / n;
    if (variance < 0.015) return 'plane';
    if (variance < 0.3)   return 'curved';
    return 'spline';
  }

  // 计算一组三角面的面积、质心、法向均值
  function faceStats(positions, indices, triFirst, triLast){
    const norms = [], verts = [];
    let area = 0, cx = 0, cy = 0, cz = 0;
    for (let ti = triFirst; ti <= triLast; ti++){
      const vi = indices[ti*3];
      const vj = indices[ti*3+1];
      const vk = indices[ti*3+2];
      const p0 = [positions[vi*3], positions[vi*3+1], positions[vi*3+2]];
      const p1 = [positions[vj*3], positions[vj*3+1], positions[vj*3+2]];
      const p2 = [positions[vk*3], positions[vk*3+1], positions[vk*3+2]];
      const e1 = [p1[0]-p0[0], p1[1]-p0[1], p1[2]-p0[2]];
      const e2 = [p2[0]-p0[0], p2[1]-p0[1], p2[2]-p0[2]];
      const nx = e1[1]*e2[2] - e1[2]*e2[1];
      const ny = e1[2]*e2[0] - e1[0]*e2[2];
      const nz = e1[0]*e2[1] - e1[1]*e2[0];
      const triArea = Math.hypot(nx, ny, nz) / 2;
      area += triArea;
      norms.push([nx, ny, nz]);
      cx += (p0[0]+p1[0]+p2[0]) * triArea / 3;
      cy += (p0[1]+p1[1]+p2[1]) * triArea / 3;
      cz += (p0[2]+p1[2]+p2[2]) * triArea / 3;
      verts.push(p0, p1, p2);
    }
    if (area > 0){ cx /= area; cy /= area; cz /= area; }
    const type = classifyFaceType(norms);
    return { area, centroid: [cx, cy, cz], type, triCount: triLast - triFirst + 1 };
  }

  // ---------- 规则 42：FDM 3D 打印悬垂角 ----------
  // ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  // ┃  第二组：制造可行性规则 — 3D mesh（MFG-3D）                   ┃
  // ┃  需要 STEP/STL 等 3D mesh 数据才能判定的 DFM 规则。           ┃
  // ┃  参数统一为 (meshSrcs, texts?) — 第一个参数必须是 mesh 数组   ┃
  // ┃  来源：FreeCAD DFM / text-to-cad 项目（MIT / LGPL-2.1）      ┃
  // ┃  共 23 条规则                                                 ┃
  // ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

  // 任何三角面法向 Z 分量 < -0.5（即与 +Z 夹角 > 60°）→ 需要打印支撑。
  // 默认假设打印机沿 +Z 构建；如果零件坐标系不同，结果只是参考。
  function ruleFdmOverhang(meshSrcs){
    const issues = [];
    const OVERHANG_Z = -0.5;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      if (!pos || !nrm || !idx) continue;
      let overhangTris = 0;
      for (let ti = 0; ti < idx.length / 3; ti++){
        const vi = idx[ti*3];
        const nz = nrm[vi*3+2];
        if (nz < OVERHANG_Z) overhangTris++;
      }
      if (overhangTris > 0){
        issues.push({
          level: 'warn', rule: '3D打印-悬垂角',
          title: `「${src.name || '零件'}」有 ${overhangTris} 个三角面悬垂 > 60°`,
          detail: `检测到 ${overhangTris} 个三角面法向 Z 分量 < ${OVERHANG_Z}（与构建方向 +Z 夹角 > 60°）。` +
                  'FDM 3D 打印时这些区域需要支撑材料，可能影响表面质量并增加后处理成本。' +
                  '建议旋转零件方向或优化设计以减少支撑。',
        });
      }
    }
    return issues;
  }

  // ---------- 规则 43：内尖角无法清根（CNC） ----------
  // 两个相邻 plane 面的法向夹角在中间范围（非平行、非反向）且两面质心很近 → 内尖角。
  // angDeg 约 90°：真正两面正交相交；angDeg 接近 180° 是薄板正反两面（排除）。
  // angDeg 接近 0° 是两面法向几乎同向（平行同侧，排除）。
  function ruleSharpInteriorCorner(meshSrcs){
    const issues = [];
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 2) continue;
      // 计算每个 brep_face 的类型和法向均值
      // V0.4：三重门控彻底过滤 tessellation 噪声
      // 1) type === 'plane'：curved/spline 面跳过（法向均值无物理意义）
      // 2) area >= 15mm²：M4-M8 螺纹孔侧面 tessellation 每片 area≈2-12mm²，一律过滤
      // 3) triCount >= 4（或 area >= 100mm²）：occt-import-js tessellation 面通常只有 2-3 个三角
      const faceInfos = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        const fStats = faceStats(pos, idx, bf.first, bf.last);
        const isTess = fStats.area >= 15 && fStats.triCount < 4 && fStats.area < 100;
        if (fStats.type === 'plane' && fStats.area >= 15 && !isTess){
          let nx = 0, ny = 0, nz = 0;
          for (let ti = bf.first; ti <= bf.last; ti++){
            const vi = idx[ti*3];
            nx += src.attributes.normal.array[vi*3];
            ny += src.attributes.normal.array[vi*3+1];
            nz += src.attributes.normal.array[vi*3+2];
          }
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          faceInfos.push({ nx, ny, nz, centroid: fStats.centroid, area: fStats.area });
        }
      }
      for (let i = 0; i < faceInfos.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < faceInfos.length && issues.length < MAX_PER_RULE; j++){
          const a = faceInfos[i], b = faceInfos[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          const angDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
          // angDeg 30~150° 才是真正相交的内尖角
          const near = Math.hypot(a.centroid[0]-b.centroid[0], a.centroid[1]-b.centroid[1], a.centroid[2]-b.centroid[2]);
          // 相邻性：near 不能超过较小面特征尺寸的 2×（否则两个大面不可能是相邻角）
          const dimLik = Math.min(Math.sqrt(a.area), Math.sqrt(b.area)) * 2;
          if (near > dimLik) continue;
          // 面积比门控 ratio > 10 → 薄板/大平面 × 小薄侧面（零件边界角，不是设计缺陷），跳过
          const ratio = Math.max(a.area,b.area)/Math.min(a.area,b.area);
          if (ratio > 10) continue;
          if (angDeg >= 30 && angDeg <= 150){
            issues.push({
              level: 'info', rule: 'CNC-内尖角',
              title: `检测到内尖角（${angDeg.toFixed(0)}°）可能无法清根`,
              detail: `「${src.name || '零件'}」两个相邻平面法向夹角 ${angDeg.toFixed(1)}°。` +
                      'CNC 铣削时内尖角处刀具无法完全清根，会残留材料。建议增加 ≥R0.5 的圆角过渡。' +
                      `【诊断】areaA=${a.area.toFixed(0)} areaB=${b.area.toFixed(0)} 比=${ratio.toFixed(0)}:1 near=${near.toFixed(0)}mm dimLik=${dimLik.toFixed(0)}mm`,
            });
          }
        }
      }
    }
    return issues;
  }

  // ---------- 规则 44：薄壁厚度检测 ----------
  // 简化版：找 plane 面两两对，法向平行（夹角 < 15°）且质心连线近似垂直面法向
  // 且两面对之间的距离 < 阈值（默认 1.5mm）→ 薄壁
  function ruleThinWall3D(meshSrcs){
    const issues = [];
    const MIN_WALL = 1.5;   // mm（注塑/3D 打印下限）
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 2) continue;
      const faceInfos = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        const fStats = faceStats(pos, idx, bf.first, bf.last);
        if (fStats.type === 'plane' && fStats.area > 1){
          let nx = 0, ny = 0, nz = 0;
          for (let ti = bf.first; ti <= bf.last; ti++){
            const vi = idx[ti*3];
            nx += src.attributes.normal.array[vi*3];
            ny += src.attributes.normal.array[vi*3+1];
            nz += src.attributes.normal.array[vi*3+2];
          }
          const nl = Math.hypot(nx, ny, nz) || 1;
          faceInfos.push({ nx: nx/nl, ny: ny/nl, nz: nz/nl, centroid: fStats.centroid, area: fStats.area });
        }
      }
      for (let i = 0; i < faceInfos.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < faceInfos.length && issues.length < MAX_PER_RULE; j++){
          const a = faceInfos[i], b = faceInfos[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          // 法向接近平行（同向或反向都算）
          if (Math.abs(Math.abs(dot) - 1) > 0.05) continue;
          // 两面质心连线方向
          const dx = b.centroid[0]-a.centroid[0], dy = b.centroid[1]-a.centroid[1], dz = b.centroid[2]-a.centroid[2];
          const dist = Math.hypot(dx, dy, dz);
          if (dist < 1e-6 || dist > 500) continue;
          // 质心连线应近似垂直面法向（才是壁厚方向）
          const alignWithNormal = Math.abs(dx*a.nx + dy*a.ny + dz*a.nz) / dist;
          if (alignWithNormal > 0.9) continue;   // 质心连线几乎沿面法向，可能不是壁厚对
          if (dist < MIN_WALL){
            issues.push({
              level: 'warn', rule: '工艺性-薄壁',
              title: `检测到薄壁厚度仅 ${dist.toFixed(2)}mm`,
              detail: `「${src.name || '零件'}」检测到两平行平面间距 ${dist.toFixed(2)}mm（< ${MIN_WALL}mm）。` +
                      '薄壁可能在注塑时缺料、在钣金冲压时失稳、在 CNC 时颤振。建议加厚或加筋。',
            });
          }
        }
      }
    }
    return issues;
  }

  // =================================================================
  // text-to-cad / FreeCAD DFM 规则翻译（MIT / LGPL-2.1 许可）
  // 阈值来源：ISO/ASTM 52910（DfAM）、Hubs 设计指南、Protolabs 设计指南
  // 参考：github.com/earthtojake/text-to-cad + github.com/ryankembrey/FreeCAD-DFM-Workbench
  // =================================================================

  // ---------- 规则 45：3D 打印最小孔径 ----------
  // ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  // ┃  第三组：制造可行性规则 — 2D 文本（MFG-2D）                   ┃
  // ┃  只需要 2D 图纸文本/尺寸就能判定的 DFM 规则。                  ┃
  // ┃  参数统一为 (texts, model?) — 不需要 mesh 数组                ┃
  // ┃  来源：FreeCAD DFM / text-to-cad 项目（MIT / LGPL-2.1）      ┃
  // ┃  共 6 条规则                                                   ┃
  // ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

  // DXF 上有孤立圆孔直径 < 2mm（FDM 默认下限，SLS 1.5mm，SLA 0.5mm）
  // 有"3D打印/FDM/打印/增材"关键词才触发，避免误伤普通 DXF
  function rulePrintMinHole(texts, model){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材|光固化|选择性激光烧结/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    const minD = 2.0;   // FDM 默认下限
    for (const e of (model.entities || [])){
      if (e.type !== 'CIRCLE') continue;
      const r = getG(e, 40);
      if (!r || r <= 0) continue;
      const d = +r * 2;
      if (d > 0 && d < minD){
        issues.push({
          level: 'warn', rule: '3D打印-最小孔径',
          title: `检测到极小圆孔 Ø${d.toFixed(2)}mm`,
          detail: `3D 打印最小孔径因工艺而异：FDM/FFF ≥2.0mm、SLS/SLM ≥1.5mm、SLA/DLP ≥0.5mm。` +
                  `当前 Ø${d.toFixed(2)}mm 低于 FDM 下限，建议确认所选用工艺或增大孔径。` +
                  `（阈值来源：ISO/ASTM 52910、Hubs 设计指南）`,
          ent: e,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // ---------- 规则 46：激光切割闭轮廓 ----------
  // DXF 上的 LWPOLYLINE 不闭合 + 在"切割/激光"层 → 报问题
  function ruleLaserOpenLoop(texts, model){
    const _CUT_KW = /激光|切割|laser|plasma|waterjet|router|cnc[_\s-]?cut/i;
    const isCut = texts.some(t => t.text && _CUT_KW.test(t.text));
    if (!isCut) return [];
    const issues = [];
    for (const e of (model.entities || [])){
      if (e.type !== 'LWPOLYLINE') continue;
      const flags = getG(e, 70) || 0;
      const closed = (flags & 1) === 1;
      if (!closed){
        const layer = getG(e, 8) || '';
        issues.push({
          level: 'warn', rule: '激光切割-开轮廓',
          title: `折线不闭合（图层「${layer}」）`,
          detail: `激光/等离子/水刀/CNC 切割文件上的切割层几何必须闭合才能切出零件。` +
                  `折线端点未连接，切割机会跳过此段。建议闭合折线或移到折弯/标注层。`,
          ent: e,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // ---------- 规则 47：零面积轮廓 ----------
  // LWPOLYLINE 顶点重复/两点闭合（退化为线）→ 切割无效
  function ruleZeroAreaLoop(texts, model){
    const issues = [];
    for (const e of (model.entities || [])){
      if (e.type !== 'LWPOLYLINE') continue;
      // 计算面积：把顶点按顺序组成三角形求和（鞋带公式）
      const xs = [], ys = [];
      for (const g of e.groups || []){
        if (g.code === 10) xs.push(g.value);
        else if (g.code === 20) ys.push(g.value);
      }
      if (xs.length < 3) continue;
      let area = 0;
      for (let i = 0; i < xs.length; i++){
        const j = (i + 1) % xs.length;
        area += xs[i] * ys[j] - xs[j] * ys[i];
      }
      area = Math.abs(area) / 2;
      if (area < 1e-6){
        const layer = getG(e, 8) || '';
        issues.push({
          level: 'info', rule: '规范-零面积轮廓',
          title: `轮廓面积 ≈ 0（图层「${layer}」）`,
          detail: `这条折线的包围面积为零——通常是顶点重叠或只有 2 个顶点闭合（退化为线段）。` +
                  `在激光/切割文件上会造成空切或余料。建议删除或重构。`,
          ent: e,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // ---------- 规则 48：钣金孔到折弯线距离 ----------
  // CIRCLE 圆心到 LWPOLYLINE（折弯线）最近点距离 < 2×板厚
  // 有"钣金/冲压/折弯"关键词才触发
  function ruleSheetHoleToBend(texts, model){
    const _SM_KW = /钣金|冲压|折弯|sheet\s*metal|bend|press/i;
    const isSM = texts.some(t => t.text && _SM_KW.test(t.text));
    if (!isSM) return [];
    const issues = [];
    // 估算板厚：取相邻 CIRCLE 的平均半径近似（钣金件常同厚）
    const circles = (model.entities || []).filter(e => e.type === 'CIRCLE' && getG(e, 40) > 0);
    if (!circles.length) return [];
    const avgR = circles.reduce((s, c) => s + (+getG(c, 40)), 0) / circles.length;
    const plateThick = Math.max(0.5, avgR * 0.3);   // 启发式板厚估计
    const minDist = 2 * plateThick;
    for (const c of circles){
      const cx = +getG(c, 10), cy = +getG(c, 20);
      // 遍历所有 LWPOLYLINE 当折弯线
      let minD = Infinity;
      for (const e of (model.entities || [])){
        if (e.type !== 'LWPOLYLINE') continue;
        const xs = [], ys = [];
        for (const g of e.groups || []){
          if (g.code === 10) xs.push(g.value);
          else if (g.code === 20) ys.push(g.value);
        }
        for (let i = 0; i < xs.length - 1; i++){
          const d = ptSegDist(cx, cy, xs[i], ys[i], xs[i+1], ys[i+1]);
          if (d < minD) minD = d;
        }
      }
      if (minD > 0 && minD < minDist && minD < 1000){
        issues.push({
          level: 'warn', rule: '钣金-孔到折弯距离',
          title: `孔到折弯线仅 ${minD.toFixed(1)}mm（< ${minDist.toFixed(1)}mm ≈ 2×板厚）`,
          detail: `钣金件上孔距离折弯线过近，折弯时孔会变形或撕裂。` +
                  `Hubs/Protolabs 建议孔到折弯切线距离 ≥ 2×板厚（到中心线 ≥ 3×板厚）。` +
                  `建议把孔偏移到折弯线 ${minDist.toFixed(1)}mm 之外，或在折弯后冲孔。`,
          ent: c,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // ---------- 规则 49：CNC 最小特征尺寸 ----------
  // 文本里出现 Ø < 0.5mm 的尺寸标注（CNC 铣削常规下限）
  // 有"CNC/铣/机加"关键词才触发
  function ruleCncMinFeature(texts){
    const _CNC_KW = /CNC|铣|机加|milling|machining/i;
    if (!texts.some(t => t.text && _CNC_KW.test(t.text))) return [];
    const issues = [];
    const F_MIN = 0.5;   // mm（立铣刀常规最小可达特征）
    for (const t of texts){
      const raw = (t.text || '').trim();
      if (!raw) continue;
      // 找 ØN 或 ON 形式的尺寸
      const m = raw.match(/[Ø⌀O]\s*(\d+(?:\.\d+)?)/);
      if (!m) continue;
      const d = parseFloat(m[1]);
      if (d > 0 && d < F_MIN){
        issues.push({
          level: 'warn', rule: 'CNC-最小特征',
          title: `特征尺寸 Ø${d}mm 低于 CNC 铣削常规下限`,
          detail: `CNC 铣削常规可加工最小特征 ≈ Ø0.5mm（取决于刀具库存）。` +
                  `当前尺寸 Ø${d}mm 太小，可能需要电火花（EDM）或考虑工艺替代。`,
          ent: t.ent || null,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // ---------- 规则 50：注塑拔模角（3D 几何精确版） ----------
  // 法向几乎平行于拔模方向（+Z）且无倒扣——零拔模角面
  // 需要 3D meshSrcs + "注塑/成型"关键词
  function ruleMoldZeroDraft(meshSrcs, texts){
    const _MOLD_KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _MOLD_KW.test(t.text))) return [];
    const issues = [];
    const DRAFT_MIN = 1;   // 度（常规塑料件拔模角下限）
    const COS_LIMIT = Math.cos(DRAFT_MIN * Math.PI / 180);
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrm || !idx || !bfs) continue;
      let zeroDraftArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum = 0, areaSum = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const nz = nrm[vi*3+2];
          nzSum += nz;
          // 面积近似（用叉积模长/2）
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          areaSum += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const avgNz = nzSum / (bf.last - bf.first + 1);
        // 法向几乎沿 +Z 方向（不是倒扣，倒扣法向 Z < 0）→ 无拔模角
        if (avgNz > COS_LIMIT && avgNz < 1.0 - 1e-6){
          zeroDraftArea += areaSum;
        }
      }
      if (zeroDraftArea > 10){
        issues.push({
          level: 'warn', rule: '注塑-零拔模角',
          title: `${src.name || '零件'} 有 ${zeroDraftArea.toFixed(0)} mm² 面积无拔模角`,
          detail: `注塑件沿 +Z 方向的平面壁检测到 ${zeroDraftArea.toFixed(0)} mm² 的区域法向几乎平行于拔模方向（拔模角 < ${DRAFT_MIN}°）。` +
                  `模具开模时这些区域会拉伤或卡住。建议在侧壁增加 ≥ ${DRAFT_MIN}° 的拔模斜度。` +
                  `（阈值来源：Protolabs 注塑设计指南）`,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 51：3D 打印壁厚（工艺化阈值版，升级 R44）----------
  // 用 rays 近似：三角面之间的最小距离
  // 阈值表：FDM 1.2mm / SLS 0.7mm / SLA 0.5mm / MJF 0.5mm / SLM 0.4mm
  function rulePrintMinWall(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|SLM|DMLS|增材|光固化/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    // 工艺阈值（ISO/ASTM 52910 表）
    const THRESHOLDS = [
      { name: 'SLM/DMLS（金属）', min: 0.4 },
      { name: 'SLA/DLP',         min: 0.5 },
      { name: 'MJF',              min: 0.5 },
      { name: 'SLS（尼龙）',      min: 0.7 },
      { name: 'FDM/FFF（塑料）', min: 1.2 },
    ];
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrm || !idx || !bfs || bfs.length < 2) continue;
      // 用法向聚类识别 plane 面，然后检查平行面间距
      const planeFaces = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nx = 0, ny = 0, nz = 0;
        let cx = 0, cy = 0, cz = 0, triArea = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          nx += nrm[vi*3]; ny += nrm[vi*3+1]; nz += nrm[vi*3+2];
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          cx += (p0[0]+p1[0]+p2[0])/3; cy += (p0[1]+p1[1]+p2[1])/3; cz += (p0[2]+p1[2]+p2[2])/3;
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          triArea += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        planeFaces.push({ nx: nx/nl, ny: ny/nl, nz: nz/nl, cx: cx/(bf.last-bf.first+1), cy: cy/(bf.last-bf.first+1), cz: cz/(bf.last-bf.first+1), area: triArea });
      }
      // 两两找平行面间距（平面薄壁近似）
      for (let i = 0; i < planeFaces.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < planeFaces.length && issues.length < MAX_PER_RULE; j++){
          const a = planeFaces[i], b = planeFaces[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          if (Math.abs(Math.abs(dot) - 1) > 0.1) continue;   // 不平行跳过
          const dx = b.cx - a.cx, dy = b.cy - a.cy, dz = b.cz - a.cz;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < 1e-6 || dist > 500) continue;
          // 质心连线不沿法向 → 不是壁厚方向
          const align = Math.abs(dx*a.nx + dy*a.ny + dz*a.nz) / dist;
          if (align > 0.85) continue;
          // 对比所有工艺阈值
          const badFor = THRESHOLDS.filter(t => dist < t.min);
          if (badFor.length){
            issues.push({
              level: 'warn', rule: '3D打印-最小壁厚',
              title: `${src.name || '零件'} 检测到壁厚仅 ${dist.toFixed(2)}mm`,
              detail: `该壁厚低于以下 3D 打印工艺下限：` +
                      badFor.map(t => `\n• ${t.name}: ≥ ${t.min}mm`).join('') +
                      `\n建议加厚到对应工艺阈值之上，或改用薄壁能力更强的工艺。` +
                      `（阈值来源：ISO/ASTM 52910、Hubs 设计指南）`,
            });
          }
        }
      }
    }
    return issues;
  }

  // ---------- 规则 52：3D 打印悬垂角（工艺化阈值版，升级 R42）----------
  // 用 brep_faces 分组计算每个面的平均法向 + 法向 Z 分量
  // 阈值：FDM 45° / SLA 30° / SLM 45°（ISO/ASTM 52910）
  function rulePrintOverhang(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|SLM|DMLS|增材|光固化/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    const THRESHOLDS = [
      { name: 'FDM/FFF',   angle: 45 },
      { name: 'SLA/DLP',   angle: 30 },
      { name: 'SLM/DMLS',  angle: 45 },
      { name: 'MJF',       angle: 45 },
    ];
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      for (let fi = 0; fi < bfs.length && issues.length < MAX_PER_RULE; fi++){
        const bf = bfs[fi];
        let nzSum = 0, cnt = 0, area = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2];
          cnt++;
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const pos = src.attributes.position.array;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          area += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const avgNz = nzSum / cnt;
        // avgNz 越负 → 面朝下越厉害
        if (avgNz < -0.35){   // 约 69°
          const ang = Math.acos(Math.max(-1, Math.min(1, avgNz))) * 180 / Math.PI;
          const under = THRESHOLDS.filter(t => ang > (90 - t.angle));
          if (under.length){
            issues.push({
              level: 'info', rule: '3D打印-悬垂角',
              title: `${src.name || '零件'} 面[${fi}]悬垂 ${ang.toFixed(0)}°（面积 ≈ ${area.toFixed(0)} mm²）`,
              detail: `该面的悬垂角度（${ang.toFixed(0)}°）超出以下工艺自支撑上限：` +
                      under.map(t => `\n• ${t.name}: ≤ ${t.angle}°（自支撑）`).join('') +
                      `\n超出自支撑上限的区域需要支撑材料，会增加打印时间和后处理成本。` +
                      `建议旋转零件方向优化，或局部增加倒角以降低悬垂角。`,
            });
          }
        }
      }
    }
    return issues;
  }

  // ---------- 规则 53：CNC 内尖角（刀具半径阈值版，升级 R43）----------
  // 两个 plane 面法向夹角 > 170° 且质心距离近 → 内尖角
  // 有"CNC/铣"关键词才触发；阈值：常规 3mm 立铣刀无法清根
  function ruleCncSharpCorner(meshSrcs, texts){
    const _CNC_KW = /CNC|铣|机加|milling|machining/i;
    const isCNC = texts.some(t => t.text && _CNC_KW.test(t.text));
    if (!isCNC) return [];
    const issues = [];
    // 立铣刀半径（可配）：默认 3mm（Ø6 立铣刀）
    const CUTTER_R = 3;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 2) continue;
      // V0.4：三重门控彻底过滤 tessellation 噪声（与 R43 对齐）
      const planeInfos = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        const fStats = faceStats(pos, idx, bf.first, bf.last);
        const isTess = fStats.area >= 15 && fStats.triCount < 4 && fStats.area < 100;
        if (fStats.type !== 'plane' || fStats.area < 15 || isTess) continue;
        let nx = 0, ny = 0, nz = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nx += src.attributes.normal.array[vi*3];
          ny += src.attributes.normal.array[vi*3+1];
          nz += src.attributes.normal.array[vi*3+2];
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        planeInfos.push({ nx: nx/nl, ny: ny/nl, nz: nz/nl, cx: fStats.centroid[0], cy: fStats.centroid[1], cz: fStats.centroid[2], area: fStats.area });
      }
      for (let i = 0; i < planeInfos.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < planeInfos.length && issues.length < MAX_PER_RULE; j++){
          const a = planeInfos[i], b = planeInfos[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          const angDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
          if (angDeg < 30 || angDeg > 150) continue;
          const near = Math.hypot(a.cx-b.cx, a.cy-b.cy, a.cz-b.cz);
          // 相邻性：near 不能超过较小面特征尺寸的 2× + near 下限防 tessellation 邻居
          const dimLik = Math.min(Math.sqrt(a.area), Math.sqrt(b.area)) * 2;
          if (near > dimLik || near > 200) continue;
          // 面积比门控 ratio > 10 → 薄板/大平面 × 小薄侧面（零件边界角，不是设计缺陷），跳过
          const ratio = Math.max(a.area,b.area)/Math.min(a.area,b.area);
          if (ratio > 10) continue;
          issues.push({
            level: 'warn', rule: 'CNC-内尖角清根',
            title: `${src.name || '零件'} 内尖角 ${angDeg.toFixed(0)}°（刀具 R${CUTTER_R} 无法清根）`,
            detail: `CNC 铣削时两个近乎垂直的平面夹角（${angDeg.toFixed(0)}°）处，常规 Ø6 立铣刀（R${CUTTER_R}）无法完全清根，会残留材料。` +
                    `建议在设计时增加 ≥ R${CUTTER_R+0.5} 的圆角过渡，或选用更小直径立铣刀（加工时间会增加）。` +
                    `（阈值来源：Hubs CNC 铣削设计指南）` +
                    `【诊断】areaA=${a.area.toFixed(0)} areaB=${b.area.toFixed(0)} 比=${ratio.toFixed(0)}:1 near=${near.toFixed(0)}mm dimLik=${dimLik.toFixed(0)}mm`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 54：CNC 深径比（3D 精确版）----------
  // 轴向长度 / 直径 > 10（CNC 铣削常规上限，受刀具悬伸限制）
  // 用法向聚类识别 curved 面（近似圆柱）→ 测量轴向长度和直径
  function ruleCncDeepHole3D(meshSrcs, texts){
    const _CNC_KW = /CNC|铣|机加|milling|machining|数控/i;
    const isCNC = texts.some(t => t.text && _CNC_KW.test(t.text));
    if (!isCNC) return [];
    const issues = [];
    const MAX_LD = 10;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrm || !idx || !bfs) continue;
      for (let fi = 0; fi < bfs.length && issues.length < MAX_PER_RULE; fi++){
        const bf = bfs[fi];
        // 法向方差检测 curved 面（圆柱近似）
        const norms = [];
        let minZ = Infinity, maxZ = -Infinity;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          norms.push([nrm[vi*3], nrm[vi*3+1], nrm[vi*3+2]]);
          minZ = Math.min(minZ, pos[vi*3+2]); maxZ = Math.max(maxZ, pos[vi*3+2]);
          minX = Math.min(minX, pos[vi*3]);   maxX = Math.max(maxX, pos[vi*3]);
          minY = Math.min(minY, pos[vi*3+1]); maxY = Math.max(maxY, pos[vi*3+1]);
        }
        // 法向方差高 → curved（非 plane）
        const avgN = norms.reduce((s, n) => [s[0]+n[0], s[1]+n[1], s[2]+n[2]], [0,0,0])
                     .map(x => x / norms.length);
        const al = Math.hypot(...avgN) || 1;
        let varSum = 0;
        for (const n of norms){ varSum += (1 - (n[0]*avgN[0]+n[1]*avgN[1]+n[2]*avgN[2])/al); }
        const variance = varSum / norms.length;
        if (variance < 0.05) continue;   // plane 面跳过
        // curved 面：计算 Z 向跨度（近似轴向长度）和 XY 跨度（近似直径）
        const zSpan = maxZ - minZ;
        const xSpan = maxX - minX;
        const ySpan = maxY - minY;
        const diam = Math.min(xSpan, ySpan);
        if (diam <= 0.1 || zSpan <= 0.1) continue;
        const ratio = zSpan / diam;
        if (ratio > MAX_LD){
          issues.push({
            level: 'warn', rule: 'CNC-深径比过大',
            title: `${src.name || '零件'} 深径比 ${ratio.toFixed(1)}:1（> ${MAX_LD}:1）`,
            detail: `检测到一个 curved 面（可能是深孔或深腔）：轴向跨度 ${zSpan.toFixed(1)}mm，直径 ${diam.toFixed(1)}mm，深径比 ${ratio.toFixed(1)}。` +
                    `CNC 铣削常规可加工深径比 ≤ ${MAX_LD}（受刀具悬伸限制）。深径比过大会导致刀具颤振、精度下降甚至断刀。` +
                    `建议分步加工或改为铸造/粉末冶金工艺。`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 55：3D 打印最小特征（文本/DXF 版）----------
  // DXF 文本里出现 Ø < 0.8mm 或 R < 0.8mm（FDM 最小正特征）
  // 有"3D打印/FDM"关键词才触发
  function rulePrintMinFeature2D(texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材|光固化/i;
    if (!texts.some(t => t.text && _PROC_KW.test(t.text))) return [];
    const issues = [];
    const F_MIN = 0.8;   // FDM 最小正特征（ISO/ASTM 52910）
    for (const t of texts){
      const raw = (t.text || '').trim();
      if (!raw) continue;
      const m = raw.match(/([Ø⌀RO])\s*(\d+(?:\.\d+)?)/i);
      if (!m) continue;
      const d = parseFloat(m[2]);
      if (d > 0 && d < F_MIN){
        issues.push({
          level: 'info', rule: '3D打印-最小特征',
          title: `特征尺寸 ${m[1]}${d}mm 低于 FDM 常规下限 Ø${F_MIN}mm`,
          detail: `3D 打印最小正特征（凸台、文字、精细细节）因工艺而异：` +
                  `FDM/FFF ≥ 0.8mm、SLS/SLM ≥ 0.4-0.8mm、SLA/DLP ≥ 0.2mm。` +
                  `当前 ${m[1]}${d}mm 可能需要 SLA 或优化设计。` +
                  `（阈值来源：ISO/ASTM 52910 §6.5、Formlabs 设计指南）`,
          ent: t.ent || null,
        });
        if (issues.length >= MAX_PER_RULE) break;
      }
    }
    return issues;
  }

  // =================================================================
  // FreeCAD DFM Workbench 规则翻译（LGPL-2.1-or-later）
  // 来源：github.com/ryankembrey/FreeCAD-DFM-Workbench freecad/DFM/core/rules.py
  // =================================================================

  // ---------- 规则 56：3D打印-悬空桥跨距 ----------
  // 两个支撑区域之间有水平悬空面（bridge），跨距太长会下垂
  // FreeCAD DFM: MAX_BRIDGE_SPAN（默认 150mm for FDM）
  function rulePrintBridgeSpan(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    const MAX_SPAN = 150;   // mm（FDM 默认阈值）
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrm || !idx || !bfs) continue;
      // 找水平朝下的面（avgNz < -0.7），测其 XY 跨度
      for (let fi = 0; fi < bfs.length && issues.length < MAX_PER_RULE; fi++){
        const bf = bfs[fi];
        let nzSum = 0, cnt = 0;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2]; cnt++;
          minX = Math.min(minX, pos[vi*3]);   maxX = Math.max(maxX, pos[vi*3]);
          minY = Math.min(minY, pos[vi*3+1]); maxY = Math.max(maxY, pos[vi*3+1]);
        }
        const avgNz = nzSum / cnt;
        if (avgNz > -0.7) continue;   // 不是朝下或太斜
        const xSpan = maxX - minX, ySpan = maxY - minY;
        const span = Math.max(xSpan, ySpan);
        if (span > MAX_SPAN){
          issues.push({
            level: 'info', rule: '3D打印-悬空桥跨距',
            title: `${src.name || '零件'} 面[${fi}] 悬空桥跨 ${span.toFixed(0)}mm（> ${MAX_SPAN}mm）`,
            detail: `这个朝下的水平面（法向 Z ≈ ${avgNz.toFixed(2)}）跨距 ${span.toFixed(0)}mm，` +
                    `超过 FDM 常规无支撑桥跨上限 ${MAX_SPAN}mm。打印时中间会下垂、变形。` +
                    `建议：① 增加支撑柱 ② 拆分设计 ③ 增加拱形拱度让悬空面靠自身刚度跨过。` +
                    `（来源：FreeCAD DFM MAX_BRIDGE_SPAN）`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 57：CNC-外尖角无圆角 ----------
  // FreeCAD DFM: SHARP_EXTERNAL_CORNERS
  // CNC 铣削的外棱边无圆角 → 有毛刺/应力集中/不安全
  // 和 R43 内尖角互补（内尖角是清根困难，外尖角是切削留毛刺）
  function ruleCncSharpExternal(meshSrcs, texts){
    const _CNC_KW = /CNC|铣|机加|milling|machining/i;
    const isCNC = texts.some(t => t.text && _CNC_KW.test(t.text));
    if (!isCNC) return [];
    const issues = [];
    // 法向夹角 < 60° → 外凸尖角（plane 面之间）
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 2) continue;
      // V0.4：三重门控彻底过滤 tessellation 噪声（与 R43/R53 对齐）
      const planeInfos = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        const fStats = faceStats(pos, idx, bf.first, bf.last);
        const isTess = fStats.area >= 15 && fStats.triCount < 4 && fStats.area < 100;
        if (fStats.type !== 'plane' || fStats.area < 15 || isTess) continue;
        let nx = 0, ny = 0, nz = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nx += src.attributes.normal.array[vi*3];
          ny += src.attributes.normal.array[vi*3+1];
          nz += src.attributes.normal.array[vi*3+2];
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        planeInfos.push({ nx: nx/nl, ny: ny/nl, nz: nz/nl, cx: fStats.centroid[0], cy: fStats.centroid[1], cz: fStats.centroid[2], area: fStats.area });
      }
      for (let i = 0; i < planeInfos.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i + 1; j < planeInfos.length && issues.length < MAX_PER_RULE; j++){
          const a = planeInfos[i], b = planeInfos[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          const angDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
          if (angDeg >= 60) continue;   // 夹角不够小
          const near = Math.hypot(a.cx-b.cx, a.cy-b.cy, a.cz-b.cz);
          const dimLik = Math.min(Math.sqrt(a.area), Math.sqrt(b.area)) * 2;
          if (near > dimLik || near > 200) continue;
          issues.push({
            level: 'info', rule: 'CNC-外尖角无圆角',
            title: `${src.name || '零件'} 外尖角 ${angDeg.toFixed(0)}°`,
            detail: `检测到两个相邻平面夹角 ${angDeg.toFixed(0)}°，属外凸棱角。CNC 铣削外棱角会留下毛刺，后续需要去毛刺工序。` +
                    `设计时建议加 R0.5-R2 圆角，使刀具一次加工到位、无毛刺、更安全。` +
                    `（来源：FreeCAD DFM SHARP_EXTERNAL_CORNERS）`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 58：注塑-倒扣（Undercut）----------
  // FreeCAD DFM: NO_UNDERCUTS（二元检测：有/无）
  // 沿拔模方向（+Z）有法向 Z < -0.35 的面 → 倒扣
  function ruleMoldUndercut(meshSrcs, texts){
    const _MOLD_KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _MOLD_KW.test(t.text))) return [];
    const issues = [];
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      let undercutArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum = 0, triArea = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2];
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const pos = src.attributes.position.array;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          triArea += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const avgNz = nzSum / (bf.last - bf.first + 1);
        if (avgNz < -0.35){   // 法向朝下（<-0.35 ≈ 110°）
          undercutArea += triArea;
        }
      }
      if (undercutArea > 100){
        issues.push({
          level: 'warn', rule: '注塑-倒扣',
          title: `${src.name || '零件'} 检测到倒扣区域 ≈ ${undercutArea.toFixed(0)} mm²`,
          detail: `注塑件沿 +Z 方向检测到 ${undercutArea.toFixed(0)} mm² 的区域法向朝下（倒扣）。` +
                  `开模时倒扣区域会勾住模具，必须使用侧抽芯/滑块机构，增加模具复杂度和成本。` +
                  `建议：① 用侧抽芯覆盖倒扣 ② 旋转零件让倒扣变成斜抽方向 ③ 改为分模成型。` +
                  `（来源：FreeCAD DFM NO_UNDERCUTS）`,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 59：3D打印-底面接触面积 ----------
  // FreeCAD DFM: MAX_BED_CONTACT_AREA
  // 底面接触面积太大（> 打印平台的 50%）→ 支撑去除后留痕
  function rulePrintBedContact(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    const MAX_AREA = 50000;   // mm²（300×200 平台的 83%，保守值）
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      let bedArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum = 0, triArea = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2];
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const pos = src.attributes.position.array;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          triArea += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const avgNz = nzSum / (bf.last - bf.first + 1);
        if (avgNz > 0.9){   // 法向几乎 +Z → 朝上的面（底面朝上是倒扣）
          // 找 Z 最低的面（真正接触平台）
        }
        // 简化：检测最低 Z 值附近的平面
      }
      // 更简单的启发：找 Zmin 附近的水平面积
      const pos = src.attributes?.position?.array;
      if (!pos) continue;
      let minZ = Infinity;
      for (let i = 2; i < pos.length; i += 3) minZ = Math.min(minZ, pos[i]);
      const BAND = 0.5;   // mm（最低 Z 附近 0.5mm 范围）
      let bedTri = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          if (Math.abs(pos[vi*3+2] - minZ) > BAND) continue;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          bedTri += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
      }
      if (bedTri > MAX_AREA){
        issues.push({
          level: 'info', rule: '3D打印-底面接触面积',
          title: `${src.name || '零件'} 底面接触 ≈ ${bedTri.toFixed(0)} mm²`,
          detail: `零件底面（Z = ${minZ.toFixed(1)}mm）面积 ${bedTri.toFixed(0)} mm²，超过常规 3D 打印平台的安全范围（~${MAX_AREA}mm²）。` +
                  `底面越大，第一层翘曲风险越高，且支撑（FDM）/烧结（SLS）会留下明显接触痕迹。` +
                  `建议：① 在底面加拱形拱度 ② 拆成两个零件 ③ 增大支撑网减少接触面积。` +
                  `（来源：FreeCAD DFM MAX_BED_CONTACT_AREA）`,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 60：注塑-壁厚突变 ----------
  // FreeCAD DFM: 相邻平行面间距跳变 > 2× → 壁厚突变
  function ruleMoldStepWall(meshSrcs, texts){
    const _MOLD_KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _MOLD_KW.test(t.text))) return [];
    const issues = [];
    const RATIO = 2.0;   // 壁厚跳变阈值
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrm || !idx || !bfs || bfs.length < 4) continue;
      // 收集 plane 面 + 法向 + 质心
      const planeInfos = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nx += nrm[vi*3]; ny += nrm[vi*3+1]; nz += nrm[vi*3+2];
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[idx[ti*3+1]*3],pos[idx[ti*3+1]*3+1],pos[idx[ti*3+1]*3+2]];
          const p2 = [pos[idx[ti*3+2]*3],pos[idx[ti*3+2]*3+1],pos[idx[ti*3+2]*3+2]];
          cx += (p0[0]+p1[0]+p2[0])/3; cy += (p0[1]+p1[1]+p2[1])/3; cz += (p0[2]+p1[2]+p2[2])/3;
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        const cnt = bf.last - bf.first + 1;
        planeInfos.push({ nx: nx/nl, ny: ny/nl, nz: nz/nl, cx: cx/cnt, cy: cy/cnt, cz: cz/cnt });
      }
      // 对每个方向的 plane 面按法向分组
      const wallThicknesses = [];
      for (let i = 0; i < planeInfos.length; i++){
        for (let j = i + 1; j < planeInfos.length; j++){
          const a = planeInfos[i], b = planeInfos[j];
          const dot = a.nx*b.nx + a.ny*b.ny + a.nz*b.nz;
          if (Math.abs(Math.abs(dot) - 1) > 0.1) continue;
          const dx = b.cx - a.cx, dy = b.cy - a.cy, dz = b.cz - a.cz;
          const dist = Math.hypot(dx, dy, dz);
          if (dist < 0.1 || dist > 200) continue;
          const align = Math.abs(dx*a.nx + dy*a.ny + dz*a.nz) / dist;
          if (align > 0.85) continue;   // 不是壁厚方向
          wallThicknesses.push(dist);
        }
      }
      if (wallThicknesses.length >= 2){
        const min = Math.min(...wallThicknesses);
        const max = Math.max(...wallThicknesses);
        if (max / min > RATIO){
          issues.push({
            level: 'warn', rule: '注塑-壁厚突变',
            title: `${src.name || '零件'} 壁厚 ${min.toFixed(1)}mm → ${max.toFixed(1)}mm（> ${RATIO}× 跳变）`,
            detail: `检测到相邻平行面壁厚在 ${min.toFixed(1)}mm 到 ${max.toFixed(1)}mm 之间跳变，比例 ${(max/min).toFixed(1)}。` +
                    `注塑件壁厚突变会导致：① 厚壁处收缩凹陷 ② 薄壁处冷流道 ③ 应力集中导致开裂。` +
                    `建议用渐变过渡（5°-10° 拔模斜度）替代台阶状突变。` +
                    `（来源：FreeCAD DFM Step Wall Transition）`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 61：注塑-立柱无根部圆角 ----------
  // FreeCAD DFM: PIN_FILLET
  // 圆柱/凸台根部无圆角 → 应力集中 + 脱模困难
  function ruleMoldPinFillet(meshSrcs, texts){
    const _MOLD_KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _MOLD_KW.test(t.text))) return [];
    const issues = [];
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      // 用 curved 面识别圆柱面 → 看底部附近有没有 radius 过渡（通过法向突然从 curved 变 plane 且夹角 > 150°）
      for (let fi = 0; fi < bfs.length && issues.length < MAX_PER_RULE; fi++){
        const bf = bfs[fi];
        // 计算法向方差（plane 面方差低，curved 方差高）
        const norms = [];
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          norms.push([nrm[vi*3], nrm[vi*3+1], nrm[vi*3+2]]);
        }
        const avgN = norms.reduce((s, n) => [s[0]+n[0], s[1]+n[1], s[2]+n[2]], [0,0,0])
                     .map(x => x / norms.length);
        const al = Math.hypot(...avgN) || 1;
        let varSum = 0;
        for (const n of norms){ varSum += (1 - (n[0]*avgN[0]+n[1]*avgN[1]+n[2]*avgN[2])/al); }
        const variance = varSum / norms.length;
        if (variance < 0.05) continue;   // plane 面跳过
        // curved 面：如果它和相邻 plane 面的法向夹角接近 90°（突变）→ 可能缺根部圆角
        let hasSharpBottom = false;
        for (let fj = 0; fj < bfs.length; fj++){
          if (fj === fi) continue;
          const bf2 = bfs[fj];
          const nx2 = [0,0,0], cnt2 = bf2.last - bf2.first + 1;
          for (let ti = bf2.first; ti <= bf2.last; ti++){
            const vi = idx[ti*3];
            nx2[0] += nrm[vi*3]; nx2[1] += nrm[vi*3+1]; nx2[2] += nrm[vi*3+2];
          }
          const nl2 = Math.hypot(nx2[0], nx2[1], nx2[2]) || 1;
          const dot = avgN[0]*nx2[0]/nl2 + avgN[1]*nx2[1]/nl2 + avgN[2]*nx2[2]/nl2;
          const ang = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
          if (ang >= 85 && ang <= 95){ hasSharpBottom = true; break; }
        }
        if (hasSharpBottom){
          issues.push({
            level: 'info', rule: '注塑-立柱无根部圆角',
            title: `${src.name || '零件'} curved 面[${fi}] 根部疑似缺圆角`,
            detail: `检测到一个 curved 面（可能是圆柱/凸台侧壁）与相邻 plane 面法向夹角突变约 90°。` +
                    `圆柱根部无圆角 → ① 脱模时会卡模具 ② 应力集中导致注塑件开裂。` +
                    `建议在凸台根部加 R0.5-R1 圆角（FreeCAD DFM PIN_FILLET 规则）。`,
          });
        }
      }
    }
    return issues;
  }

  // ---------- 规则 62：3D打印-阶梯效应（大倾角面）----------
  // FreeCAD DFM: MAX_CUSP_HEIGHT
  // 面倾角在 30°-60° 之间 → 阶梯效应最明显
  function rulePrintCusp(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      let cuspArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum = 0, cnt = 0, triArea = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2]; cnt++;
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const pos = src.attributes.position.array;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          triArea += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        const avgNz = nzSum / cnt;
        // 法向 Z 在 0.5-0.866 之间 → 倾角 30°-60°（阶梯效应最明显）
        if (avgNz > 0.5 && avgNz < 0.866){
          cuspArea += triArea;
        }
      }
      if (cuspArea > 1000){
        issues.push({
          level: 'info', rule: '3D打印-阶梯效应',
          title: `${src.name || '零件'} 约 ${cuspArea.toFixed(0)} mm² 面积有明显阶梯效应`,
          detail: `检测到约 ${cuspArea.toFixed(0)} mm² 的面倾角在 30°-60° 之间，这是 FDM/SLS 阶梯效应（cusp）最明显的角度区间。` +
                  `打印层厚越大、面积越大，阶梯越明显，表面需要后处理（砂纸打磨/CNC 精加工）。` +
                  `建议：① 选更细层厚 ② 旋转零件让倾斜面接近水平或垂直 ③ 关键面设计精加工余量。` +
                  `（来源：FreeCAD DFM MAX_CUSP_HEIGHT）`,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 63：3D打印-支撑材料占比过高 ----------
  // FreeCAD DFM: MAX_SUPPORT_MATERIAL
  // 法向 Z < -0.5（悬垂 > 60°）的面积占总表面积 > 15% → 支撑占比太高
  function rulePrintSupportRatio(meshSrcs, texts){
    const _PROC_KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材/i;
    const is3DP = texts.some(t => t.text && _PROC_KW.test(t.text));
    if (!is3DP) return [];
    const issues = [];
    const MAX_RATIO = 0.15;   // 支撑面积占总表面积上限
    for (const src of meshSrcs || []){
      const nrm = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!nrm || !idx || !bfs) continue;
      let totalArea = 0, supportArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum = 0, triArea = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrm[vi*3+2];
          const vj = idx[ti*3+1], vk = idx[ti*3+2];
          const pos = src.attributes.position.array;
          const p0 = [pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1 = [pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2 = [pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          const e1 = [p1[0]-p0[0],p1[1]-p0[1],p1[2]-p0[2]];
          const e2 = [p2[0]-p0[0],p2[1]-p0[1],p2[2]-p0[2]];
          triArea += Math.hypot(e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]) / 2;
        }
        totalArea += triArea;
        const avgNz = nzSum / (bf.last - bf.first + 1);
        if (avgNz < -0.5) supportArea += triArea;
      }
      if (totalArea > 0){
        const ratio = supportArea / totalArea;
        if (ratio > MAX_RATIO){
          issues.push({
            level: 'info', rule: '3D打印-支撑占比过高',
            title: `${src.name || '零件'} 支撑面积占比 ${(ratio*100).toFixed(0)}%（> ${MAX_RATIO*100}%）`,
            detail: `检测到需要支撑的面积（法向 Z < -0.5，悬垂 > 60°）${supportArea.toFixed(0)} mm²，` +
                    `占零件总表面积 ${totalArea.toFixed(0)} mm² 的 ${(ratio*100).toFixed(0)}%。` +
                    `支撑材料占比过高会：① 增加打印时间和成本 ② 支撑去除会留下痕迹 ③ 浪费材料。` +
                    `建议旋转零件优化打印方向，让主要悬垂面接近自支撑角度（≤45°）。` +
                    `（来源：FreeCAD DFM MAX_SUPPORT_MATERIAL）`,
          });
        }
      }
    }
    return issues;
  }

  // ========== FreeCAD DFM 第三批（R64-R70，3D 分支） ==========

  // R64：注塑-凸台/支柱壁厚比（FreeCAD DFM BOSS_WALL_RATIO）
  // 凸台壁厚 < 主体壁厚 × 0.6 → 薄壁凸台易翘曲或断裂
  function ruleMoldBossWallRatio(meshSrcs, texts){
    const _KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const RATIO_MIN = 0.6;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 4) continue;
      const nrmArr = src.attributes.normal.array;
      // 收集所有面：法向均值、质心、面积
      const faceInfo = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nnx=0,nny=0,nnz=0, area=0, cx=0,cy=0,cz=0, cnt=0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nnx+=nrmArr[vi*3]; nny+=nrmArr[vi*3+1]; nnz+=nrmArr[vi*3+2];
          const vj=idx[ti*3+1], vk=idx[ti*3+2];
          const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          area += Math.hypot(
            (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
            (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
            (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
          ) / 2;
          cx+=p0[0]; cy+=p0[1]; cz+=p0[2]; cnt++;
        }
        const nl = Math.hypot(nnx,nny,nnz)||1;
        faceInfo.push({
          nx: nnx/nl, ny: nny/nl, nz: nnz/nl,
          cx: cx/cnt, cy: cy/cnt, cz: cz/cnt,
          area, first: bf.first, last: bf.last
        });
      }
      // 主体壁厚：大面积 plane 面（area > 100）之间的平行间距
      const bigFaces = faceInfo.filter(f => f.area > 100).sort((a,b)=>b.area-a.area).slice(0,15);
      let mainWallMin = Infinity;
      for (let i = 0; i < bigFaces.length; i++){
        for (let j = i+1; j < bigFaces.length; j++){
          const a = bigFaces[i], b = bigFaces[j];
          const dot = Math.abs(a.nx*b.nx + a.ny*b.ny + a.nz*b.nz);
          if (Math.abs(dot - 1) < 0.1){
            const px=a.cx-b.cx, py=a.cy-b.cy, pz=a.cz-b.cz;
            const wd = Math.abs(px*a.nx + py*a.ny + pz*a.nz);
            if (wd > 0.5 && wd < mainWallMin) mainWallMin = wd;
          }
        }
      }
      if (!isFinite(mainWallMin) || mainWallMin < 1) continue;
      // 凸台检测：小面积面（0.5 < area < 20）的平行面间距
      for (const f of faceInfo){
        if (f.area >= 20 || f.area <= 0.5) continue;
        let nearestD = Infinity;
        for (const g of faceInfo){
          if (g === f) continue;
          const dot = Math.abs(f.nx*g.nx + f.ny*g.ny + f.nz*g.nz);
          if (Math.abs(dot - 1) < 0.1 && g.area > 0.5){
            const px=f.cx-g.cx, py=f.cy-g.cy, pz=f.cz-g.cz;
            const d = Math.abs(px*f.nx + py*f.ny + pz*f.nz);
            if (d > 0.3 && d < nearestD) nearestD = d;
          }
        }
        if (isFinite(nearestD) && nearestD < mainWallMin * RATIO_MIN && issues.length < MAX_PER_RULE){
          issues.push({
            level: 'warn', rule: '注塑-凸台壁厚过薄',
            title: (src.name||'零件')+' 凸台壁厚 '+nearestD.toFixed(1)+'mm < 主体 '+mainWallMin.toFixed(1)+'mm（比值 '+(nearestD/mainWallMin).toFixed(2)+'）',
            detail: '检测到一个小面积面（'+f.area.toFixed(0)+'mm²），其平行面间距 '+nearestD.toFixed(1)+'mm 低于主体壁厚 '+mainWallMin.toFixed(1)+'mm 的 '+(RATIO_MIN*100).toFixed(0)+'%。'+
                    '薄壁凸台在注塑时容易：① 填充困难导致短射 ② 冷却快导致内应力 ③ 顶出时断裂。'+
                    '建议增加凸台壁厚至主体壁厚的 80% 以上，或加筋增强。'+
                    '（阈值来源：Protolabs 注塑设计指南 BOSS_WALL_RATIO）',
          });
        }
      }
    }
    return issues;
  }

  // R65：CNC-深腔/深口袋（Sandvik MAX_DEPTH_WIDTH_RATIO）
  // 深宽比 > 5 → 刀具难到底部，振动大
  function ruleCncDeepCavity(meshSrcs, texts){
    const _KW = /CNC|铣|机加|milling|machining/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const DEPTH_RATIO = 5;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs) continue;
      const nrmArr = src.attributes.normal.array;
      let zmin = Infinity, zmax = -Infinity;
      for (let i = 0; i < pos.length; i += 3){
        if (pos[i+2] < zmin) zmin = pos[i+2];
        if (pos[i+2] > zmax) zmax = pos[i+2];
      }
      const totalH = zmax - zmin;
      let bottomFaces = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nzSum=0, zSum=0, area=0, cnt=0;
        let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrmArr[vi*3+2];
          zSum += pos[vi*3+2];
          minX=Math.min(minX,pos[vi*3]); maxX=Math.max(maxX,pos[vi*3]);
          minY=Math.min(minY,pos[vi*3+1]); maxY=Math.max(maxY,pos[vi*3+1]);
          const vj=idx[ti*3+1], vk=idx[ti*3+2];
          const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          area += Math.hypot(
            (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
            (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
            (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
          ) / 2;
          cnt++;
        }
        const avgNz = nzSum/cnt, avgZ = zSum/cnt;
        // 底部面：法向朝上（+Z）且在底部区域
        if (avgNz > 0.5 && avgZ - zmin < totalH * 0.25){
          bottomFaces.push({ area, xSpan:maxX-minX, ySpan:maxY-minY });
        }
      }
      if (bottomFaces.length === 0) continue;
      let totalArea=0, totalXSpan=0, totalYSpan=0;
      for (const f of bottomFaces){
        totalArea += f.area;
        totalXSpan = Math.max(totalXSpan, f.xSpan);
        totalYSpan = Math.max(totalYSpan, f.ySpan);
      }
      const minWidth = Math.min(totalXSpan, totalYSpan);
      if (minWidth > 0 && totalH / minWidth > DEPTH_RATIO && issues.length < MAX_PER_RULE){
        issues.push({
          level: 'warn', rule: 'CNC-深腔/深口袋',
          title: (src.name||'零件')+' 深腔深 '+totalH.toFixed(1)+'mm / 宽 '+minWidth.toFixed(1)+'mm（比值 '+(totalH/minWidth).toFixed(1)+' > '+DEPTH_RATIO+'）',
          detail: '检测到底部面面积 '+totalArea.toFixed(0)+'mm²，型腔深度 '+totalH.toFixed(1)+'mm，最小开口宽度 '+minWidth.toFixed(1)+'mm。'+
                  '深宽比超过 '+DEPTH_RATIO+' 意味着需要很长的刀具才能到达底部——长刀具刚性差、易振动，底部加工精度和表面质量下降。'+
                  '建议拆分深腔为阶梯、从反面开槽减小深宽比，或改用 EDM/5 轴加工。'+
                  '（阈值来源：Sandvik 深腔加工指南 MAX_DEPTH_WIDTH_RATIO）',
        });
      }
    }
    return issues;
  }

  // R66：3D打印-大面积极端悬垂（ISO/ASTM 52910 MAX_OVERHANG_EXTREME）
  // 法向 Z < -0.5（悬垂 > 60°）的面积 > 100mm²
  function rulePrintOverhangArea(meshSrcs, texts){
    const _KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|增材/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const AREA_MIN = 100;   // mm²
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const nrmArr = src.attributes?.normal?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !nrmArr || !idx || !bfs) continue;
      let extremeArea = 0;
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let areaSum = 0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const nz = nrmArr[vi*3+2];
          if (nz < -0.5){   // 悬垂 > 60°
            const vj=idx[ti*3+1], vk=idx[ti*3+2];
            const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
            const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
            const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
            areaSum += Math.hypot(
              (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
              (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
              (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
            ) / 2;
          }
        }
        extremeArea += areaSum;
      }
      if (extremeArea > AREA_MIN && issues.length < MAX_PER_RULE){
        issues.push({
          level: 'info', rule: '3D打印-大面积极端悬垂',
          title: (src.name||'零件')+' 极端悬垂面积 '+extremeArea.toFixed(0)+'mm²（悬垂角 > 60°）',
          detail: '检测到法向 Z < -0.5（悬垂角 > 60°）的三角形面积共 '+extremeArea.toFixed(0)+'mm²。'+
                  '超过自支撑上限（FDM/SLS ≤ 45° / SLA ≤ 30°）的大面积悬垂会：① 需要大量支撑材料 ② 支撑去除留下痕迹 ③ 打印时可能坍塌。'+
                  '建议旋转零件优化打印方向，或添加自支撑结构。'+
                  '（阈值来源：ISO/ASTM 52910 MAX_OVERHANG_ANGLE_EXTREME）',
        });
      }
    }
    return issues;
  }

  // R67：注塑-壁厚均匀性（FreeCAD DFM WALL_UNIFORMITY）
  // 平行面壁厚 max/min > 2.5 → 冷却不均，缩痕翘曲
  function ruleMoldUniformity(meshSrcs, texts){
    const _KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const RATIO_MAX = 2.5;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 4) continue;
      const nrmArr = src.attributes.normal.array;
      // plane 面：法向方差 < 0.05
      const planeFaces = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nxs=[],nys=[],nzs=[], nxSum=0,nySum=0,nzSum=0, cx=0,cy=0,cz=0, area=0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const nx=nrmArr[vi*3], ny=nrmArr[vi*3+1], nz=nrmArr[vi*3+2];
          nxs.push(nx); nys.push(ny); nzs.push(nz);
          nxSum+=nx; nySum+=ny; nzSum+=nz;
          cx+=pos[vi*3]; cy+=pos[vi*3+1]; cz+=pos[vi*3+2];
          const vj=idx[ti*3+1], vk=idx[ti*3+2];
          const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          area += Math.hypot(
            (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
            (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
            (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
          ) / 2;
        }
        const cnt = nxs.length;
        const ax=nxSum/cnt, ay=nySum/cnt, az=nzSum/cnt;
        let varSum = 0;
        for (let i = 0; i < cnt; i++) varSum += (nxs[i]-ax)**2 + (nys[i]-ay)**2 + (nzs[i]-az)**2;
        if (varSum/cnt < 0.05){
          planeFaces.push({ nx:ax, ny:ay, nz:az, cx:cx/cnt, cy:cy/cnt, cz:cz/cnt, area });
        }
      }
      // 计算所有平行面的壁厚
      const wallThicknesses = [];
      for (let i = 0; i < planeFaces.length; i++){
        for (let j = i+1; j < planeFaces.length; j++){
          const a = planeFaces[i], b = planeFaces[j];
          const dot = Math.abs(a.nx*b.nx + a.ny*b.ny + a.nz*b.nz);
          if (Math.abs(dot - 1) < 0.1){
            const px=a.cx-b.cx, py=a.cy-b.cy, pz=a.cz-b.cz;
            const wd = Math.abs(px*a.nx + py*a.ny + pz*a.nz);
            if (wd > 0.3 && wd < 50) wallThicknesses.push(wd);
          }
        }
      }
      if (wallThicknesses.length >= 2){
        wallThicknesses.sort((a,b)=>a-b);
        const wMin = wallThicknesses[0];
        const wMax = wallThicknesses[wallThicknesses.length-1];
        if (wMax / wMin > RATIO_MAX && issues.length < MAX_PER_RULE){
          issues.push({
            level: 'warn', rule: '注塑-壁厚不均匀',
            title: (src.name||'零件')+' 壁厚 '+wMin.toFixed(1)+'~'+wMax.toFixed(1)+'mm（比值 '+(wMax/wMin).toFixed(1)+' > '+RATIO_MAX+'）',
            detail: '检测到 '+wallThicknesses.length+' 处平行面壁厚，分布 '+wMin.toFixed(1)+'~'+wMax.toFixed(1)+'mm。'+
                    '壁厚差超过 '+RATIO_MAX+' 倍会导致：① 薄壁区先冷却结晶，厚壁区后冷却产生缩痕 ② 不均匀收缩导致翘曲变形。'+
                    '建议让壁厚过渡平滑（≤ 1.5 倍差），厚壁区加肉减瘦。'+
                    '（阈值来源：Protolabs 注塑设计指南 WALL_UNIFORMITY）',
          });
        }
      }
    }
    return issues;
  }

  // R68：3D打印-细柱/薄刃特征（ISO/ASTM 52910 MIN_THIN_FEATURE）
  // Zmax 附近顶面最小 XY 尺寸 < 工艺阈值
  function rulePrintThinFeature(meshSrcs, texts){
    const _KW = /3D[Dd]?打印|FDM|FFF|SLA|SLS|MJF|SLM|DMLS|增材/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const THRESHOLDS = [
      { kw:/slm|dmls|金属|metal/i, name:'SLM/DMLS 金属', min:0.4 },
      { kw:/sla|dlp|光固化|stereolitho/i, name:'SLA/DLP',        min:0.5 },
      { kw:/mjf|多射流/i,              name:'MJF',            min:0.5 },
      { kw:/sls|尼龙/i,                 name:'SLS 尼龙',       min:0.7 },
      { kw:/fdm|fff|塑料|pla|abs/i,    name:'FDM/FFF 塑料',   min:1.2 },
    ];
    let active = THRESHOLDS[4];  // 默认 FDM
    for (const t of texts){
      const txt = String(t.text||'').toLowerCase();
      for (const th of THRESHOLDS){ if (th.kw.test(txt)) { active = th; break; } }
    }
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs) continue;
      const nrmArr = src.attributes.normal.array;
      let zmax = -Infinity;
      for (let i = 0; i < pos.length; i += 3) if (pos[i+2] > zmax) zmax = pos[i+2];
      for (let fi = 0; fi < bfs.length && issues.length < MAX_PER_RULE; fi++){
        const bf = bfs[fi];
        let nzSum=0, zSum=0, area=0, cnt=0;
        let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          nzSum += nrmArr[vi*3+2];
          zSum += pos[vi*3+2];
          minX=Math.min(minX,pos[vi*3]); maxX=Math.max(maxX,pos[vi*3]);
          minY=Math.min(minY,pos[vi*3+1]); maxY=Math.max(maxY,pos[vi*3+1]);
          const vj=idx[ti*3+1], vk=idx[ti*3+2];
          const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          area += Math.hypot(
            (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
            (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
            (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
          ) / 2;
          cnt++;
        }
        const avgNz = nzSum/cnt, avgZ = zSum/cnt;
        // 顶面：法向朝上、在顶部 15% Z 范围、小面积
        if (avgNz > 0.7 && avgZ > zmax - 5 && area < 80){
          const minDim = Math.min(maxX-minX, maxY-minY);
          if (minDim > 0.1 && minDim < active.min){
            issues.push({
              level: 'warn', rule: '3D打印-细柱/薄刃特征',
              title: (src.name||'零件')+' 细特征最小尺寸 '+minDim.toFixed(2)+'mm < '+active.min+'mm（'+active.name+' 阈值）',
              detail: '检测到一个顶面（法向 Z ≈ '+avgNz.toFixed(2)+'），面积 '+area.toFixed(1)+'mm²，'+
                      '最小 XY 跨度 '+minDim.toFixed(2)+'mm，小于 '+active.name+' 的最小可打印壁厚 '+active.min+'mm。'+
                      '过细的特征会：① 无法成型/打印不出来 ② 打印后脆弱易断 ③ 表面质量差。'+
                      '建议加粗到 '+active.min+'mm 以上，或改用适合细特征的工艺。'+
                      '（阈值来源：ISO/ASTM 52910 MIN_THIN_FEATURE）',
            });
          }
        }
      }
    }
    return issues;
  }

  // R69：CNC-细长薄壁（Sandvik MAX_ASPECT_RATIO）
  // 平行面间距 < 5mm 且 延展长度/壁厚 > 10 → 加工时振动变形
  function ruleCncThinWall3D(meshSrcs, texts){
    const _KW = /CNC|铣|机加|milling|machining/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    const ASPECT_MAX = 10;
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs || bfs.length < 4) continue;
      const nrmArr = src.attributes.normal.array;
      const planeFaces = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nxs=[],nys=[],nzs=[], nxSum=0,nySum=0,nzSum=0;
        let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minZ=Infinity,maxZ=-Infinity;
        let cx=0,cy=0,cz=0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const nx=nrmArr[vi*3], ny=nrmArr[vi*3+1], nz=nrmArr[vi*3+2];
          nxs.push(nx); nys.push(ny); nzs.push(nz);
          nxSum+=nx; nySum+=ny; nzSum+=nz;
          cx+=pos[vi*3]; cy+=pos[vi*3+1]; cz+=pos[vi*3+2];
          minX=Math.min(minX,pos[vi*3]); maxX=Math.max(maxX,pos[vi*3]);
          minY=Math.min(minY,pos[vi*3+1]); maxY=Math.max(maxY,pos[vi*3+1]);
          minZ=Math.min(minZ,pos[vi*3+2]); maxZ=Math.max(maxZ,pos[vi*3+2]);
        }
        const cnt = nxs.length;
        const ax=nxSum/cnt, ay=nySum/cnt, az=nzSum/cnt;
        let varSum = 0;
        for (let i = 0; i < cnt; i++) varSum += (nxs[i]-ax)**2 + (nys[i]-ay)**2 + (nzs[i]-az)**2;
        if (varSum/cnt < 0.05){
          planeFaces.push({
            nx:ax, ny:ay, nz:az, cx:cx/cnt, cy:cy/cnt, cz:cz/cnt,
            xSpan:maxX-minX, ySpan:maxY-minY, zSpan:maxZ-minZ
          });
        }
      }
      for (let i = 0; i < planeFaces.length && issues.length < MAX_PER_RULE; i++){
        for (let j = i+1; j < planeFaces.length && issues.length < MAX_PER_RULE; j++){
          const a = planeFaces[i], b = planeFaces[j];
          const dot = Math.abs(a.nx*b.nx + a.ny*b.ny + a.nz*b.nz);
          if (Math.abs(dot - 1) < 0.1){
            const px=a.cx-b.cx, py=a.cy-b.cy, pz=a.cz-b.cz;
            const wd = Math.abs(px*a.nx + py*a.ny + pz*a.nz);
            if (wd > 0.3 && wd < 5){
              const longSide = Math.max(a.xSpan + b.xSpan, a.ySpan + b.ySpan, a.zSpan + b.zSpan) / 2;
              if (longSide > wd * ASPECT_MAX){
                issues.push({
                  level: 'warn', rule: 'CNC-细长薄壁',
                  title: (src.name||'零件')+' 薄壁壁厚 '+wd.toFixed(1)+'mm / 长度 '+longSide.toFixed(0)+'mm（高宽比 '+(longSide/wd).toFixed(0)+' > '+ASPECT_MAX+'）',
                  detail: '检测到一对平行面构成薄壁，壁厚 '+wd.toFixed(1)+'mm，延展长度 '+longSide.toFixed(0)+'mm。'+
                          '高宽比超过 '+ASPECT_MAX+' 意味着加工时：① 切削力引起振动和振纹 ② 可能让刀变形 ③ 影响表面质量和尺寸精度。'+
                          '建议增加支撑筋/压块工装，或改变加工顺序让薄壁最后加工。'+
                          '（阈值来源：Sandvik 薄壁加工指南 MAX_ASPECT_RATIO）',
                });
              }
            }
          }
        }
      }
    }
    return issues;
  }

  // R70：注塑-孔到侧壁距离（Protolabs HOLE_TO_EDGE_GAP）
  // curved 面（孔）中心到零件边界距离 < 估计壁厚
  function ruleMoldHoleProximity(meshSrcs, texts){
    const _KW = /注塑|成型|mold|injection/i;
    if (!texts.some(t => t.text && _KW.test(t.text))) return [];
    const issues = [];
    for (const src of meshSrcs || []){
      const pos = src.attributes?.position?.array;
      const idx = src.index?.array;
      const bfs = src.brep_faces;
      if (!pos || !idx || !bfs) continue;
      const nrmArr = src.attributes.normal.array;
      // curved 面：法向方差 > 0.1
      const holes = [];
      for (let fi = 0; fi < bfs.length; fi++){
        const bf = bfs[fi];
        let nxs=[],nys=[],nzs=[], nxSum=0,nySum=0,nzSum=0, area=0, cx=0,cy=0,cz=0;
        for (let ti = bf.first; ti <= bf.last; ti++){
          const vi = idx[ti*3];
          const nx=nrmArr[vi*3], ny=nrmArr[vi*3+1], nz=nrmArr[vi*3+2];
          nxs.push(nx); nys.push(ny); nzs.push(nz);
          nxSum+=nx; nySum+=ny; nzSum+=nz;
          cx+=pos[vi*3]; cy+=pos[vi*3+1]; cz+=pos[vi*3+2];
          const vj=idx[ti*3+1], vk=idx[ti*3+2];
          const p0=[pos[vi*3],pos[vi*3+1],pos[vi*3+2]];
          const p1=[pos[vj*3],pos[vj*3+1],pos[vj*3+2]];
          const p2=[pos[vk*3],pos[vk*3+1],pos[vk*3+2]];
          area += Math.hypot(
            (p1[1]-p0[1])*(p2[2]-p0[2])-(p1[2]-p0[2])*(p2[1]-p0[1]),
            (p1[2]-p0[2])*(p2[0]-p0[0])-(p1[0]-p0[0])*(p2[2]-p0[2]),
            (p1[0]-p0[0])*(p2[1]-p0[1])-(p1[1]-p0[1])*(p2[0]-p0[0])
          ) / 2;
        }
        const cnt = nxs.length;
        const ax=nxSum/cnt, ay=nySum/cnt, az=nzSum/cnt;
        let varSum = 0;
        for (let i = 0; i < cnt; i++) varSum += (nxs[i]-ax)**2 + (nys[i]-ay)**2 + (nzs[i]-az)**2;
        const variance = varSum/cnt;
        if (variance > 0.1 && area > 1 && area < 500){
          holes.push({ cx:cx/cnt, cy:cy/cnt, area });
        }
      }
      if (holes.length === 0) continue;
      let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
      for (let i = 0; i < pos.length; i += 3){
        minX=Math.min(minX,pos[i]); maxX=Math.max(maxX,pos[i]);
        minY=Math.min(minY,pos[i+1]); maxY=Math.max(maxY,pos[i+1]);
      }
      const shortSide = Math.min(maxX-minX, maxY-minY);
      const estWall = shortSide / 8;   // 估计壁厚
      if (estWall < 0.5) continue;
      for (const h of holes){
        const distToBoundary = Math.min(h.cx - minX, maxX - h.cx, h.cy - minY, maxY - h.cy);
        if (distToBoundary < estWall * 1.5 && distToBoundary > 0 && issues.length < MAX_PER_RULE){
          issues.push({
            level: 'info', rule: '注塑-孔到侧壁距离过近',
            title: (src.name||'零件')+' 孔到壁面 '+distToBoundary.toFixed(1)+'mm（估计壁厚 '+estWall.toFixed(1)+'mm）',
            detail: '检测到一个曲面（孔特征）中心 ('+h.cx.toFixed(1)+', '+h.cy.toFixed(1)+')，'+
                    '到零件外壁最近距离 '+distToBoundary.toFixed(1)+'mm（估计零件壁厚 '+estWall.toFixed(1)+'mm）。'+
                    '孔离外壁过近会导致：① 模具孔壁强度不够 ② 注塑时孔周围易产生熔接痕 ③ 孔口偏心。'+
                    '建议孔中心到外壁距离 ≥ 1.5 × 壁厚。'+
                    '（阈值来源：Protolabs 注塑设计指南 HOLE_TO_EDGE_GAP）',
          });
        }
      }
    }
    return issues;
  }

  // 有完整配合代号（H7/g6 / H7/js6 形式），但整段完全没 Ø⌀ 直径符号 —— 机械图里配合代号总是配基本尺寸出现。
  // 误报风险极低：独立的 H7/g6 没有基本尺寸参考，没有工程意义。
  // ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  // ┃  第一组（补遗）：后声明的设计规范规则                         ┃
  // ┃  这 6 条 DESIGN 规则函数声明在 MFG 规则之后（历史顺序遗留）   ┃
  // ┃  但 run() 调用逻辑上属于 DESIGN 模块                          ┃
  // ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

  const FIT_FULL_RE = /[A-Ha-h][4-9]\s*[\/]\s*[A-Ha-h][4-9]/;
  const DIAM_RE = /[Ø⌀φΦ⦰]/;
  function ruleFitDetached(texts){
    const issues = [];
    const seen = new Set();
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      if (!FIT_FULL_RE.test(seg)) continue;
      if (DIAM_RE.test(seg)) continue;    // 已有 Ø 符号，放过
      const key = seg.trim().slice(0, 20);
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({
        level: 'info', rule: '规范-配合代号',
        title: `配合代号脱离基本尺寸：${key}`,
        detail: `检测到完整配合代号「${key}」，但同段内找不到 Ø⌀ 直径符号。` +
                '配合代号应依附于基本尺寸，如「Ø50 H7/g6」。请核对是否漏标基本尺寸。',
        ent: t.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 30：尺寸标注图层/颜色不规范 ----------
  // DIMENSION 实体应在标注专用图层（含 DIM/标注/TP_DIM/DIMENSION 等关键词），
  // 且颜色应为 CAD 标准标注色（绿 3/青 4/蓝 5/红 1/品红 6 —— 任何非白/非黑的实体色）。
  // 触发条件：图层不含标注关键词 **且** 颜色是白色(7)或黑色(250/251)
  // 默认图层 "0" 也算非专业，但 CAD 常把 DIM 放 layer "0" 上，所以放宽：默认图层放过。
  const DIM_LAYER_RE = /标|注|dim|尺寸|annot/i;
  const BAD_DIM_COLORS = new Set([7, 250, 251]);   // 白 / 近白
  function ruleDimLayerColor(texts, model){
    const issues = [];
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'DIMENSION') continue;
      // 图层名清洗（零宽空格、BOM、NBSP）
      const layerRaw = String(getG(e, 8) || '0');
      const layer = layerRaw.replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
      if (layer === '0') continue;
      if (DIM_LAYER_RE.test(layer)) continue;   // 正则豁免：DIM/标注/尺寸/annot
      // 颜色是白/黑才报警 —— 颜色比图层更客观
      const color = parseInt(getG(e, 62), 10);
      if (!isFinite(color) || BAD_DIM_COLORS.has(color)){
        issues.push({
          level: 'info', rule: '规范-尺寸标注',
          title: `DIMENSION 实体颜色非标准色`,
          detail: `DIMENSION 标注实体位于图层 "${layer}"，颜色 ${isFinite(color) ? color : '未定义'}，` +
                  '建议使用 CAD 标准标注色（绿3/青4/蓝5/红1/品红6），' +
                  '并确认图层是否为专用标注层（如 "TP_DIM" / "标注" / "尺寸"）。',
          ent: e,
        });
      }
    }
    return issues;
  }

  // ---------- 规则 31：形位公差基准字母大小写混用 ----------
  // 基准符号里用大写 B，但同一个基准在 TOLERANCE 实体 300 组里写成了小写 b。
  // 大写 A-H 是 ISO/GB 标准写法，小写是不规范的。
  // 触发条件：collectDatumMarks 拿到大写字母集合，在 TOLERANCE 300 组里找到小写版本。
  function ruleDatumCaseInconsistent(texts, model){
    const marks = collectDatumMarks(model);
    if (!marks || !marks.letters || marks.letters.size === 0) return [];   // 没有基准符 → 跳过
    const upperLetters = Array.from(marks.letters).filter(L => /^[A-H]$/.test(L));
    if (upperLetters.length === 0) return [];
    const issues = [];
    // 从 TOLERANCE 实体 300 组里找小写字母 b/d/f 等（紧跟数字或公差符号）
    for (const e of ((model && model.entities) || [])){
      if (e.type !== 'TOLERANCE') continue;
      const txt = String(getG(e, 300) || '');
      if (!txt) continue;
      for (const cap of upperLetters){
        const low = cap.toLowerCase();
        // 小写字母必须是独立的基准引用（不是单词里的 b，不是括号里的）
        // TOLERANCE 300 组格式：⊥0.05 B（大写）或 ⊥0.05 b（小写，不规范）
        // 用单词边界且前面允许数字/符号
        const re = new RegExp(`(?<![A-Za-z])${low}(?![A-Za-z])`);
        if (re.test(txt)){
          issues.push({
            level: 'info', rule: '形位公差-基准',
            title: `基准 "${cap}" 写成了小写`,
            detail: `基准符号识别为大写「${cap}」，但 TOLERANCE 框格文本「${txt.trim()}」中出现小写「${low}」。` +
                    '形位公差基准字母应统一大写（A-H），小写属于不规范写法。',
            ent: e,
          });
          break;
        }
      }
    }
    return issues;
  }

  // ---------- 规则 26：焊缝标注缺焊脚值 K ----------
  // 有焊缝关键词（角焊/焊脚/坡口 K/坡口 P/对接/搭接）却完全没数字，常见于只画焊缝符号不填数值。
  // 放过仅写了焊缝方法名（如 CO2 焊）和已标 K=3 这种。
  function ruleWeldK(texts){
    const kwRe = /(角焊|焊脚|坡口|[Kk]\s*值|对接焊|搭接焊|塞焊|点焊|焊缝)/;
    const issues = [];
    for (const t of (texts || [])){
      if (issues.length >= MAX_PER_RULE) break;
      const seg = String(t.text || '');
      if (!kwRe.test(seg)) continue;
      // 同段出现了 ≥1 个带单位的数值（mm/数字）—— 宽匹配
      const hasNum = /\d/.test(seg);
      if (hasNum) continue;
      issues.push({
        level: 'info', rule: '工艺性-焊缝标注',
        title: '焊缝标注未填焊脚/坡口数值',
        detail: `「${seg.trim().slice(0, 36)}${seg.length > 36 ? '…' : ''}」有焊缝关键词却没有任何尺寸数字。` +
                '角焊应补焊脚 K（如 K=3），坡口焊应补 P、b、s 等参数。',
        ent: t.ent,
      });
    }
    return issues;
  }

  // ---------- 规则 27：剖面线存在但缺剖切标识 ----------
  // HATCH 填充实体存在且数量 ≥ 2（排除单点填充干扰），却找不到 A-A / B-B / 1-1 / I-I 等剖切标记文字。
  // 默认 CAD 图常无 HATCH，该规则静默放过，只有真的画了剖面线才提示 —— 不会误报。
  const SECTION_MARK_RE = /\b([A-Z]|[IVX]+|\d+)\s*[-—]\s*\1\b/;
  function ruleSectionMarks(texts, model){
    const hatchCount = (model && model.entities || []).filter(e => e.type === 'HATCH').length;
    if (hatchCount < 2) return [];       // 图面没画剖面线，不关我事
    for (const t of (texts || [])){
      if (SECTION_MARK_RE.test(String(t.text || ''))) return [];   // 已找到标识
    }
    return [{
      level: 'info', rule: '规范-剖面标识',
      title: `图面有 ${hatchCount} 处剖面线但缺剖切标记`,
      detail: '检测到剖面线 HATCH 填充，但图面未找到 A-A / B-B / 1-1 等剖切标记文字。' +
              '建议在剖切位置和视图上方成对标注。',
      ent: null,
    }];
  }

  // ---------- 规则 28：形位公差带值 ≤ 0 的笔误 ----------
  // TOLERANCE 实体 300 组或含 φ0 / φ-0.2 / 公差带 0 值 等明显笔误。
  // 正公差带值最小是 0.01（GB 体系），这里只要 ≤ 0 就报警 —— 几乎不会误报。
  function ruleTolZero(texts, model){
    const issues = [];
    const push = (ent, raw) => {
      if (issues.length >= MAX_PER_RULE) return;
      issues.push({
        level: 'warn', rule: '形位公差-公差带值',
        title: `形位公差带值疑似为 0 或负值`,
        detail: `形位公差内容「${raw}」的带值部分为 0 或负数，属于明显笔误。` +
                '形位公差带值必须为正，最小常用值 0.01 / 0.02 / 0.05 / 0.1 / 0.2。',
        ent,
      });
    };
    for (const e of (model && model.entities || [])){
      if (e.type !== 'TOLERANCE') continue;
      const raw = getG(e, 300) || '';
      if (!raw) continue;
      const m = raw.match(/([-]?\d+(?:\.\d+)?)/g);
      if (!m) continue;
      for (const numStr of m){
        if (numStr === '0'){ push(e, raw); break; }
        const v = parseFloat(numStr);
        if (!isNaN(v) && v < 0){ push(e, raw); break; }
      }
    }
    for (const t of (texts || [])){
      const seg = String(t.text || '');
      if (!/形位公差|位置度|同轴度|平行度|垂直度|圆跳动/.test(seg)) continue;
      const m = seg.match(/[φØ]?\s*([-]?0(?:\.\d+)?|[-]\d+(?:\.\d+)?)/g);
      if (!m) continue;
      for (const hit of m){
        const num = hit.replace(/[φØ\s]/g, '');
        const v = parseFloat(num);
        if (!isNaN(v) && v <= 0 && /\d/.test(num)){ push(t.ent, seg); break; }
      }
    }
    return issues;
  }

  // ---------- 定位 ----------
  // 找块的插入实例。块可能被嵌套插入（标题栏插在图框块里），所以最多向上找 3 层；
  // 找不到实例（或出现循环引用）就返回 null，宁可不动视野，也不要用块内局部坐标跳到空白。
  function insertOf(blk, depth, seen){
    if (!blk || (depth || 0) > 3 || (seen && seen.has(blk))) return null;
    seen = seen || new Set();
    seen.add(blk);
    for (const e of (state.model.entities || [])){
      if (e.type === 'INSERT' && (getG(e, 2) || '').trim() === blk) return e;
    }
    for (const k in (state.model.blocks || {})){
      const ents = state.model.blocks[k];
      if (!ents) continue;
      for (const e of ents){
        if (e.type !== 'INSERT' || (getG(e, 2) || '').trim() !== blk) continue;
        const outer = insertOf(k, (depth || 0) + 1, seen);
        if (outer) return outer;
      }
    }
    return null;
  }

  // 块内实体的块内坐标不是世界坐标：定位/选中都改用其插入实例
  function selectableOf(ent){
    const blk = _blkOf.get(ent);
    if (!blk) return ent;
    return insertOf(blk, 0) || null;
  }

  function centerOf(ent){
    if (!ent) return null;
    const target = selectableOf(ent);
    if (!target) return null;
    const d = (state.drawables || []).find(x => x.source === target);
    if (d){
      if (d.center) return d.center;
      if (d.pts && d.pts.length){
        let sx = 0, sy = 0;
        for (const p of d.pts){ sx += p[0]; sy += p[1]; }
        return [sx / d.pts.length, sy / d.pts.length];
      }
    }
    if (target.type === 'INSERT'){
      const x = num(getG(target, 10), null), y = num(getG(target, 20), null);
      if (x != null && y != null) return [x, y];      // 插入点（块内坐标不可直接用）
    }
    if (ent.type === 'DIMENSION'){
      // 13/14 是尺寸界线起点，取其中点最接近标注实际位置；
      // 10 是尺寸线定义点，文字被挪动时会偏离很远，只在 13/14 缺失时使用
      const p13 = [num(getG(ent, 13), null), num(getG(ent, 23), null)];
      const p14 = [num(getG(ent, 14), null), num(getG(ent, 24), null)];
      if (p13[0] != null && p13[1] != null && p14[0] != null && p14[1] != null){
        return [(p13[0] + p14[0]) / 2, (p13[1] + p14[1]) / 2];
      }
      const x = num(getG(ent, 10), null), y = num(getG(ent, 20), null);
      if (x != null && y != null) return [x, y];
    }
    return [num(getG(ent, 10), null), num(getG(ent, 20), null)];
  }

  function focusEnt(ent){
    if (!ent) return false;
    const target = selectableOf(ent);
    // 图元所在图层若被隐藏，跳过去只会看到空白：先恢复该层可见
    const ln = getG(target, 8) || '0';
    if (state.layerVisible && state.layerVisible[ln] === false){
      state.layerVisible[ln] = true;
      if (typeof buildLayerUI === 'function') buildLayerUI();
    }
    const c = centerOf(ent);
    if (!c || c[0] == null || c[1] == null) return false;
    const d = (state.drawables || []).find(x => x.source === target);
    if (d) selectEntity(d);
    const r = stage.getBoundingClientRect();
    state.view.ox = r.width / 2 - c[0] * state.view.scale;
    state.view.oy = r.height / 2 + c[1] * state.view.scale;
    render();
    if (typeof updateZoomLabel === 'function') updateZoomLabel();
    return true;
  }

  // ---------- 报告 UI ----------
  let _issues = [];
  let _geoStat = null;
  let _hasRun = false;
  let _lastReviewSession = null;
  let _lastReviewModule = 'all';   // 当前结果所属模块
  let _allIssuesCache = [];        // 模块分流前的全量结果（合并报告导出用）
  let _lastAssessment = null;      // 第二阶段：制造上下文 + 难度 + 相对成本（仅可加工性审查）
  let activeLayout = null;
  function activeDrawingName(fallback){
    const c3d = window.CAD3D;
    if (c3d && c3d.isActive && c3d.isActive() && c3d.getFileName){
      const n3 = c3d.getFileName();
      if (n3) return n3;
    }
    return (typeof state !== 'undefined' && state && state.fileName) || fallback || '未命名';
  }
  function recordReviewSession(issues, reviewModule, assessment, activeProcesses){
    if (!window.CADReviewSession) return null;
    const c3d = window.CAD3D && window.CAD3D.isActive && window.CAD3D.isActive();
    const content = {
      entityCount: c3d ? (window.CAD3D.getMeshSrcs ? (window.CAD3D.getMeshSrcs() || []).length : 0) : ((state.model && state.model.entities) ? state.model.entities.length : 0),
      bounds: state.bounds || null,
      layers: state.model ? Object.keys(state.model.layers || {}) : [],
    };
    const safeIssues = (issues || []).map(it => {
      let position = null;
      if (it.ent){
        const c = centerOf(it.ent);
        if (c && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1]))) position = { x: Number(c[0]), y: Number(c[1]) };
      }
      return Object.assign({}, it, { position });
    });
    try{
      return window.CADReviewSession.recordRun({
        fileName: activeDrawingName('未命名'),
        reviewModule: reviewModule || 'all',
        issues: safeIssues,
        processes: (activeProcesses || selectedProcesses).slice(),
        processSummary: processSummary(),
        rulesVersion: MODULE_VERSION,
        manufacturingContext: assessment ? assessment.context : null,
        difficulty: assessment ? assessment.difficulty : null,
        economics: assessment ? assessment.economics : null,
        layoutSummary: activeLayout && activeLayout.summary ? activeLayout.summary() : null,
        structuredFields: _structured || {},
        techReqSections: _techReq || {},
        content,
      });
    }catch(e){ console.warn('[CADReview] 审查会话保存失败:', e.message); return null; }
  }
  function viewIdOf(e){ return activeLayout && e ? activeLayout.viewOf(e) : null; }
  function sameViewOrLayer(a,b){
    if (a === b) return true;
    const sv = activeLayout ? activeLayout.sameView(a,b) : null;
    if (sv !== null) return sv;
    return String(getG(a,8)||'0') === String(getG(b,8)||'0');
  }     // 最近一次审查的轮廓统计（报告透明化用）

  function styleOnce(){
    if (document.getElementById('rvStyle')) return;
    const st = document.createElement('style');
    st.id = 'rvStyle';
    st.textContent = [
      // ===== 侧栏 =====
      '#rvSidebar{position:fixed;top:0;right:0;bottom:0;width:380px;max-width:92vw;' +
      'background:var(--rv-bg,#1e2228);color:var(--rv-fg,#e5e7eb);' +
      'border-left:1px solid rgba(128,128,128,.25);box-shadow:-4px 0 20px rgba(0,0,0,.35);' +
      'z-index:10001;display:flex;flex-direction:column;transform:translateX(0);transition:transform .2s ease;}',
      '#rvSidebar.hidden{transform:translateX(100%);pointer-events:none}',
      '#rvSidebar.collapsed{height:42px;bottom:auto}',
      '#rvSidebar.collapsed #rvTabs,#rvSidebar.collapsed #rvSessionBar,#rvSidebar.collapsed #rvPaneRules,#rvSidebar.collapsed #rvPaneFields,#rvSidebar.collapsed #rvPaneAI{display:none}',
      '#rvSidebar.collapsed .rvTools,#rvSidebar.collapsed #rvList{display:none}',
      '#rvHead{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid rgba(128,128,128,.18);' +
      'font-size:12.5px;font-weight:600;flex:0 0 auto;cursor:pointer;user-select:none}',
      '#rvHead .rvSub{opacity:.55;font-weight:400;margin-left:auto;font-size:11.5px}',
      '#rvTabs{display:flex;gap:0;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(128,128,128,.06);flex:0 0 auto}',
      '#rvSessionBar{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(74,158,255,.06);font-size:10.5px;line-height:1.4;flex:0 0 auto}' +
      '#rvSessionMeta{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}' +
      '#rvSessionInfo{color:var(--txt,#e6e9ef);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '#rvCompareInfo{opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '#rvSessionExport{flex:none;background:transparent;border:1px solid rgba(128,128,128,.35);border-radius:4px;color:inherit;padding:3px 7px;cursor:pointer;font-size:10.5px}',
      // ---------- 第二阶段：制造上下文向导 / 难度 / 相对成本 ----------
      '#rvMfgBar{display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(245,165,36,.05);font-size:10.5px;flex:0 0 auto}' +
      '#rvMfgSummary{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--txt,#e6e9ef);opacity:.92}' +
      '#rvMfgCfg,#rvCtxSave,#rvCtxCancel,#rvCtxReset{flex:none;background:transparent;border:1px solid rgba(128,128,128,.4);border-radius:4px;color:var(--txt,#e6e9ef);padding:3px 7px;cursor:pointer;font-size:10.5px}' +
      '#rvCtxSave{border-color:rgba(74,158,255,.7);color:#8dc4ff}' +
      '#rvMfgGate{display:none;margin:6px 10px;padding:6px 8px;border:1px solid rgba(224,160,58,.6);background:rgba(224,160,58,.12);color:#f0b74d;border-radius:5px;font-size:11px;line-height:1.5;flex:0 0 auto}' +
      '#rvMfgForm{display:none;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.15);max-height:330px;overflow-y:auto;flex:0 0 auto}' +
      '.rvCtxRow{display:flex;align-items:center;gap:6px;margin-bottom:6px;font-size:11px;color:var(--txt,#e6e9ef)}' +
      '.rvCtxRow label{width:84px;flex:none;color:var(--txt,#e6e9ef);opacity:.92}' +
      // 原生 select 弹出层由浏览器渲染：必须给不透明背景 + color-scheme:dark + option 显式配色，
      // 否则深色主题的浅色文字会落到系统浅色下拉底上，形成「浅底浅字」不可读。
      '.rvCtxRow input,.rvCtxRow select{flex:1;min-width:0;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);color-scheme:dark;border:1px solid var(--line,#3a414c);border-radius:4px;padding:3px 5px;font-size:11px}' +
      '.rvCtxRow select option{background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef)}' +
      '.rvCtxRow input::placeholder{color:var(--txt,#e6e9ef);opacity:.62}' +
      '.rvCtxReq{color:#f0b74d}' +
      '#rvCtxHint{font-size:10px;color:var(--txt,#e6e9ef);opacity:.8;line-height:1.5;margin:4px 0 8px}' +
      '.rvCtxBtns{display:flex;gap:6px;justify-content:flex-end}' +
      '#rvAssessment{display:none;padding:9px 10px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(128,128,128,.04);flex:0 0 auto;max-height:300px;overflow-y:auto;font-size:11px}' +
      '.rvAsmHead{display:flex;align-items:baseline;gap:8px;margin-bottom:6px;flex-wrap:wrap}' +
      '.rvAsmLevel{font-size:17px;font-weight:700;color:#f5a524}' +
      '.rvAsmScore{font-size:12px;opacity:.85}' +
      '.rvAsmTag{font-size:10px;padding:1px 6px;border-radius:3px;border:1px solid rgba(128,128,128,.4)}' +
      '.rvAsmSec{margin-top:8px;font-weight:600;opacity:.85}' +
      '.rvAsmRow{display:flex;justify-content:space-between;gap:8px;padding:2px 0;opacity:.8}' +
      '.rvAsmBar{height:5px;background:rgba(128,128,128,.2);border-radius:3px;overflow:hidden;margin:2px 0 5px}' +
      '.rvAsmBar i{display:block;height:100%;background:#f5a524}' +
      '.rvAsmNote{font-size:10px;opacity:.62;line-height:1.5;margin-top:6px}' +
      '.rvAsmMiss{color:#f0b74d;font-size:10px;line-height:1.5;margin-top:5px}',
      '#rvCategoryBar{display:flex;gap:5px;padding:7px 10px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(128,128,128,.04);flex:0 0 auto}' +
      '.rvCatBtn{flex:1;background:transparent;border:1px solid rgba(128,128,128,.3);border-radius:5px;color:inherit;padding:4px 6px;font-size:11px;cursor:pointer;opacity:.72}' +
      '.rvCatBtn.active{opacity:1;background:rgba(74,158,255,.14);border-color:rgba(74,158,255,.55);color:#8dc4ff}' +
      '.rvCatBtn[data-cat=manufacturing].active{background:rgba(245,165,36,.13);border-color:rgba(245,165,36,.55);color:#f7bd61}' +
      '.rvCatBadge{display:inline-block;margin-left:5px;padding:0 5px;border-radius:3px;font-size:9.5px;font-weight:400;vertical-align:1px;background:rgba(74,158,255,.15);color:#8dc4ff}' +
      '.rvCatBadge.manufacturing{background:rgba(245,165,36,.15);color:#f7bd61}',
      '.rvTab{flex:1;background:none;border:none;color:var(--txt,#e6e9ef);opacity:.55;font-size:12.5px;padding:7px 0;cursor:pointer;border-bottom:2px solid transparent;transition:all .15s}' +
      '.rvTab b{margin-left:3px;color:#3b9dff;font-weight:600}' +
      '.rvTab.active{opacity:1;border-bottom-color:#4a9eff}' +
      '#rvPaneRules,#rvPaneFields,#rvPaneAI{flex:1 1 auto;overflow-y:auto;min-height:0;display:flex;flex-direction:column}' +
      // ---------- 统计面板（硬规则 tab 顶部）----------
      '#rvStats{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:9px 12px;background:rgba(128,128,128,.06);border-bottom:1px solid rgba(128,128,128,.15)}' +
      '#rvPie{width:46px;height:46px;border-radius:50%;position:relative;background:conic-gradient(#3b9dff 0deg 360deg);flex-shrink:0}' +
      '#rvPieInner{position:absolute;inset:7px;border-radius:50%;background:var(--bg,#1a1b1e);display:flex;align-items:center;justify-content:center;font-size:10px;color:#aaa}' +
      '#rvStatsBody{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}' +
      '#rvGrade{font-weight:700;font-size:14px;color:#e6e9ef}' +
      '#rvGradeSub{font-size:11px;opacity:.55;line-height:1.3}' +
      '#rvCountRow{display:flex;align-items:center;gap:10px;font-size:12px;color:#aaa;margin-top:2px}' +
      '.rvStatDot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:3px;vertical-align:middle}' +
      '.rvStatE{background:#e5484d}' +
      '.rvStatW{background:#f5a524}' +
      '.rvStatI{background:#3b9dff}' +
      '.rvStatTotal{opacity:.55}' +
      // ---------- AI 评分可视化 ----------
      '#rvAIScoreRow{display:flex;gap:14px;padding:12px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(128,128,128,.04);flex:0 0 auto}' +
      '#rvAIRing{width:76px;height:76px;border-radius:50%;position:relative;flex-shrink:0;background:conic-gradient(#4a9eff 0deg 0deg, rgba(128,128,128,.25) 0deg 360deg)}' +
      '#rvAIRingInner{position:absolute;inset:10px;border-radius:50%;background:var(--bg,#1a1b1e);display:flex;flex-direction:column;align-items:center;justify-content:center}' +
      '#rvAIRingVal{font-size:18px;font-weight:700;color:#4a9eff;line-height:1}' +
      '.rvAIRingLab{font-size:9px;opacity:.6;margin-top:2px}' +
      '#rvAIBars{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:6px}' +
      '.rvBarRow{display:flex;align-items:center;gap:7px;font-size:11.5px}' +
      '.rvBarName{width:58px;flex-shrink:0;opacity:.75}' +
      '.rvBar{flex:1;height:7px;background:rgba(128,128,128,.2);border-radius:3px;overflow:hidden;position:relative}' +
      '.rvBarFill{height:100%;background:linear-gradient(90deg,#4a9eff,#7fbfff);border-radius:3px;transition:width .4s ease}' +
      '.rvBarFill.bad{background:linear-gradient(90deg,#f5a524,#fdbf6f)}' +
      '.rvBarFill.good{background:linear-gradient(90deg,#30a46c,#6ee7a4)}' +
      '.rvBarFill.excel{background:linear-gradient(90deg,#118a5f,#4ddaa1)}' +
      '.rvBarScore{width:26px;text-align:right;opacity:.8;font-weight:600}' +
      // ---------- 已阅标记 ----------
      '.rvItem.rvRead{opacity:.72}' +
      '.rvItem.rvRead::before{content:"✓";position:absolute;left:-1px;top:8px;font-size:10px;color:#30a46c;font-weight:700}' +
      '#rvAIBox{padding:12px 14px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;line-height:1.55}' +
      '.rvAISec{padding:10px 12px;background:rgba(128,128,128,.07);border-radius:7px;border-left:3px solid #4a9eff}' +
      '.rvAITitle{font-weight:600;color:#4a9eff;font-size:12px;margin-bottom:4px;letter-spacing:.5px}' +
      '.rvAIBody{color:var(--txt,#e6e9ef);font-size:12.5px;line-height:1.6}',
      '#rvHead button{background:transparent;border:none;color:inherit;cursor:pointer;' +
      'width:24px;height:24px;line-height:24px;border-radius:4px;font-size:14px;opacity:.7}',
      '#rvHead button:hover{opacity:1;background:rgba(128,128,128,.22)}',
      '#rvProcessBar{padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.15);background:rgba(74,158,255,.05);flex:0 0 auto}' +
      '#rvProcessHead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;margin-bottom:6px}' +
      '#rvProcessSummary{color:var(--muted,#9aa4b2);font-size:10.5px;text-align:right;line-height:1.35}' +
      '#rvProcessSummary.warn{color:#f5a524}' +
      '#rvProcessChips{display:flex;flex-wrap:wrap;gap:4px}' +
      '.rvProcChip{display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border:1px solid rgba(128,128,128,.3);border-radius:11px;font-size:10.5px;cursor:pointer;user-select:none;opacity:.78}' +
      '.rvProcChip:hover{opacity:1;border-color:rgba(74,158,255,.55)}' +
      '.rvProcChip input{margin:0;accent-color:#4a9eff}' +
      '.rvProcChip.on{opacity:1;border-color:rgba(74,158,255,.55);background:rgba(74,158,255,.12)}' +
      '#rvProcessTip{margin-top:5px;font-size:10px;line-height:1.45;color:var(--muted,#9aa4b2)}' +
      '#rvTools{padding:7px 10px;border-bottom:1px solid rgba(128,128,128,.15);flex:0 0 auto;display:flex;flex-wrap:wrap;gap:5px}',
      '.rvFilt{font-size:11px;padding:2px 9px;border-radius:11px;cursor:pointer;border:1px solid rgba(128,128,128,.35);' +
      'background:transparent;color:inherit;transition:all .12s}',
      '.rvFilt.active{background:var(--rv-bg2,#2c323a);border-color:rgba(128,128,128,.55)}',
      '.rvFilt[data-lv=error].active{background:rgba(229,72,77,.22);border-color:#e5484d;color:#e5484d}',
      '.rvFilt[data-lv=warn].active{background:rgba(245,165,36,.22);border-color:#f5a524;color:#f5a524}',
      '.rvFilt[data-lv=info].active{background:rgba(59,157,255,.22);border-color:#3b9dff;color:#3b9dff}',
      '#rvSearch{flex:1 1 100%;min-width:0;margin-top:5px;font-size:11.5px;padding:3px 8px;' +
      'border-radius:4px;border:1px solid rgba(128,128,128,.3);background:rgba(0,0,0,.18);color:inherit;' +
      'outline:none}',
      '#rvSearch:focus{border-color:rgba(128,128,128,.55)}',
      '#rvList{flex:1 1 auto;overflow-y:auto;padding:8px 10px}',
      '#rvList::-webkit-scrollbar{width:8px}',
      '#rvList::-webkit-scrollbar-thumb{background:rgba(128,128,128,.3);border-radius:4px}',
      '#rvList::-webkit-scrollbar-track{background:transparent}',

      // ===== 条目 =====
      '.rvItem{display:flex;gap:9px;padding:8px 9px;border:1px solid rgba(128,128,128,.18);' +
      'border-radius:6px;margin-bottom:6px;cursor:pointer;transition:background .12s;background:rgba(0,0,0,.05)}',
      '.rvItem:hover{background:rgba(128,128,128,.15);border-color:rgba(128,128,128,.32)}',
      '.rvItem.hide{display:none}',
      '.rvIgnore{margin-left:auto;flex:none;align-self:flex-start;background:none;border:1px solid rgba(128,128,128,.3);border-radius:4px;color:var(--muted,#9aa4b2);font-size:10.5px;padding:1px 6px;cursor:pointer;opacity:.72}' +
      '.rvIgnore:hover{opacity:1;border-color:#e5484d;color:#e5484d}',
      '.rvTag{flex:0 0 auto;height:18px;line-height:18px;padding:0 6px;border-radius:3px;' +
      'font-size:11px;color:#fff;margin-top:1px;font-weight:600}',
      '.rvT{font-size:12.5px;font-weight:600;margin-bottom:2px}',
      '.rvD{font-size:11.5px;line-height:1.5;opacity:.72}',
      '.rvRule{opacity:.5;font-size:11px}',
      '.rvRuleId{opacity:.55;font-size:10.5px;background:rgba(128,128,128,.18);padding:0 4px;border-radius:3px;font-family:Consolas,monospace}',
      '.rvStd{opacity:.45;font-size:10.5px}',
      '.rvReas{color:#8b949c;font-size:10.5px}',
      '.rvItemBody{flex:1 1 auto;min-width:0}',
      '.rvItemBar{display:flex;align-items:center;gap:6px;margin-top:5px;font-size:10.5px}',
      '.rvDispSel{font-size:10.5px;padding:1px 4px;border-radius:3px;border:1px solid rgba(128,128,128,.3);background:transparent;color:inherit;cursor:pointer;opacity:.85}',
      '.rvDispSel:hover{opacity:1}',
      '.rvConf{opacity:.55;font-family:Consolas,monospace}',

      // ===== 误报反馈弹窗 =====
      '.rvDlg{position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .18s}' +
      '.rvDlg.show{opacity:1;pointer-events:auto}',
      '.rvDlgMask{position:absolute;inset:0;background:rgba(0,0,0,.4)}',
      '.rvDlgBody{position:relative;background:#fff;color:#22292f;border-radius:10px;padding:20px 22px 16px;' +
      'max-width:380px;width:calc(100% - 32px);box-shadow:0 20px 60px rgba(0,0,0,.32);font-size:13.5px}',
      '.rvDlgTitle{font-size:15px;font-weight:600;margin-bottom:4px}',
      '.rvDlgHint{font-size:11.5px;color:#8b949c;margin-bottom:14px}',
      '.rvDlgReasons{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}',
      '.rvDlgReason{display:flex;flex-direction:column;gap:1px;padding:8px 10px;border:1px solid rgba(128,128,128,.25);border-radius:6px;cursor:pointer}' +
      '.rvDlgReason:hover{border-color:#3b9dff;background:#f0f7ff}',
      '.rvDlgReason input{margin-right:8px;vertical-align:middle}',
      '.rvDlgReason b{font-size:13px;font-weight:600}',
      '.rvDlgReason span{font-size:11.5px;color:#8b949c}',
      '.rvDlgReason input{position:absolute;opacity:0}',
      '.rvDlgReason{position:relative}',
      '.rvDlgReason input[type=radio]::before{content:"";position:absolute;left:-2px;top:9px;width:13px;height:13px;border:1.5px solid rgba(128,128,128,.4);border-radius:50%;background:#fff}',
      '.rvDlgReason input[type=radio]:checked::after{content:"";position:absolute;left:1px;top:12px;width:7px;height:7px;border-radius:50%;background:#3b9dff}',
      '.rvDlgNoteLbl{display:block;font-size:11.5px;color:#8b949c;margin-bottom:3px}',
      '.rvDlgNote{width:100%;min-height:56px;border:1px solid rgba(128,128,128,.25);border-radius:5px;padding:6px 8px;' +
      'font-size:12.5px;font-family:inherit;resize:vertical;box-sizing:border-box;margin-bottom:12px}',
      '.rvDlgActions{display:flex;gap:8px;justify-content:flex-end}',
      '.rvDlgActions button{font-size:12.5px;padding:5px 14px;border-radius:5px;cursor:pointer;border:1px solid rgba(128,128,128,.35);background:transparent}',
      '.rvDlConfirm{background:#3b9dff;color:#fff;border-color:#3b9dff !important}',
      '.rvDlConfirm:disabled{opacity:.4;cursor:not-allowed}',

      '.rvNone{padding:26px 10px;text-align:center;opacity:.7;font-size:12.5px}',

      // ===== 阶段 3：结构化字段 pane =====
      '.rvFieldHint{padding:9px 12px;font-size:11.5px;color:#8b949c;background:rgba(59,157,255,.08);border-bottom:1px solid rgba(128,128,128,.12);flex:0 0 auto}' +
      '.rvFieldGroups{flex:1 1 auto;overflow-y:auto;padding:8px 10px}' +
      '.rvFieldGroup{margin-bottom:12px}' +
      '.rvFieldGroupTitle{font-size:12px;font-weight:600;color:#4a9eff;padding:4px 0 6px;border-bottom:1px solid rgba(74,158,255,.25);margin-bottom:4px}' +
      '.rvFieldRow{display:grid;grid-template-columns:auto 1fr auto;gap:6px 10px;padding:5px 6px;font-size:12px;border-radius:4px;margin-bottom:2px;align-items:center}' +
      '.rvFieldRow.confLow{background:rgba(245,165,36,.08);border:1px solid rgba(245,165,36,.25)}' +
      '.rvFieldRow.confMid{background:rgba(59,157,255,.05)}' +
      '.rvFieldRow.confHigh{background:rgba(48,164,108,.05)}' +
      '.rvFieldLabel{font-weight:600;color:var(--txt,#e6e9ef);white-space:nowrap}' +
      '.rvFieldVal{color:var(--txt,#e6e9ef);font-family:Consolas,monospace;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.rvFieldMeta{display:flex;gap:5px;align-items:center;font-size:10.5px}' +
      '.rvFieldConf{padding:1px 5px;border-radius:3px;font-weight:500}' +
      '.rvFieldConf.confHigh{background:rgba(48,164,108,.2);color:#3fb07f}' +
      '.rvFieldConf.confMid{background:rgba(59,157,255,.2);color:#63b5ff}' +
      '.rvFieldConf.confLow{background:rgba(245,165,36,.2);color:#f7bd61}' +
      '.rvFieldSrc{opacity:.6;font-size:10px}' +
      '.rvFieldJump{background:none;border:1px solid rgba(128,128,128,.3);border-radius:3px;padding:0 4px;cursor:pointer;font-size:11px;opacity:.55}' +
      '.rvFieldJump:hover{opacity:1;background:rgba(74,158,255,.15)}' +
      '.rvFieldNone{padding:14px 8px;text-align:center;color:#8b949c;font-size:11.5px}' +
      '.rvTechReqTitle{font-size:11.5px;font-weight:600;color:#8b949c;padding:8px 0 4px;border-bottom:1px solid rgba(128,128,128,.12);margin-top:8px}' +
      '.rvTechReqItem{padding:3px 4px;font-size:11.5px;color:var(--txt,#e6e9ef);border-left:2px solid rgba(74,158,255,.3);margin:2px 0 2px 4px}' +
      '.rvTechReqNo{color:#4a9eff;font-weight:600;margin-right:4px}' +
      '.rvFieldConflict{padding:8px 10px;border-top:1px solid rgba(245,165,36,.3);background:rgba(245,165,36,.08);flex:0 0 auto}' +
      '.rvFieldConflictTitle{font-size:12px;font-weight:600;color:#f7bd61;margin-bottom:5px}' +
      '.rvFieldConflictRow{font-size:11.5px;color:#e6e9ef;margin-bottom:3px;padding:3px 4px;background:rgba(0,0,0,.15);border-radius:3px;line-height:1.5}' +

      // ===== 导出/标记按钮 =====
      '.rvExp{display:flex;gap:5px;padding:7px 10px;border-top:1px solid rgba(128,128,128,.15);flex:0 0 auto}',
      '.rvExp button{font-size:11px;padding:3px 8px;border-radius:4px;cursor:pointer;' +
      'border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;flex:1 1 0}',
      '.rvExp button:hover{background:rgba(128,128,128,.18)}',

      // ===== 旧弹窗样式（保留给导出 HTML 报告）=====
      '.rvSum{display:flex;gap:14px;flex-wrap:wrap;margin:0 0 12px;font-size:12px;opacity:.85}',
      '.rvSum b{font-weight:600}',
    ].join('');
    document.head.appendChild(st);
  }

  // ---------- 图面标记层 ----------
  // 报告按「规则」分组编号，标记必须用同一套编号，否则序号对不上。
  function numberIssues(issues){
    const groups = new Map();
    for (const it of issues){
      if (!groups.has(it.rule)) groups.set(it.rule, []);
      groups.get(it.rule).push(it);
    }
    let n = 0;
    for (const list of groups.values()) for (const it of list) it.no = ++n;
    return groups;
  }

  // 用独立覆盖 canvas（pointer-events:none）叠加，不改主渲染管线、不产生撤销记录。
  // 世界坐标经主程序的 W2S 换算为 CSS 像素，与 #cv 的 state.dpr 体系保持一致。
  const MARK_COLOR = { error: '#e5484d', warn: '#f5a524', info: '#3b9dff' };
  let _markOn = false;
  let _rafId = 0;
  let _lastKey = '';

  function ensureOverlay(){
    let ov = document.getElementById('rvOverlay');
    if (ov) return ov;
    const stage = document.getElementById('stage');
    if (!stage) return null;
    ov = document.createElement('canvas');
    ov.id = 'rvOverlay';
    ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;' +
                       'pointer-events:none;z-index:6';
    stage.appendChild(ov);
    return ov;
  }

  // CAD3D.isActive 是函数而非布尔属性，必须调用后才拿到真实状态
  function in3D(){
    try { return !!(typeof CAD3D !== 'undefined' && typeof CAD3D.isActive === 'function' && CAD3D.isActive()); }
    catch (e) { return false; }
  }

  function drawMarks(){
    const ov = ensureOverlay();
    const cv = document.getElementById('cv');
    if (!ov || !cv) return;
    const d = state.dpr || window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    const W = Math.round(w * d), H = Math.round(h * d);
    if (ov.width !== W || ov.height !== H){ ov.width = W; ov.height = H; }
    const ctx = ov.getContext('2d');
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (in3D()) return;   // 3D 视图不叠标记

    for (let i = 0; i < _issues.length; i++){
      const it = _issues[i];
      if (!it.ent) continue;
      const c = centerOf(it.ent);
      if (!c || c[0] == null) continue;
      const p = W2S(c[0], c[1]);
      if (p[0] < -30 || p[0] > w + 30 || p[1] < -30 || p[1] > h + 30) continue;  // 视野外
      const col = MARK_COLOR[it.level] || MARK_COLOR.info;

      // 白底圆环：保证在深色/密集线稿上都可见
      ctx.beginPath();
      ctx.arc(p[0], p[1], 11, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = col;
      ctx.stroke();

      // 编号气泡，与报告条目序号一致
      const bx = p[0] + 11, by = p[1] - 11;
      ctx.beginPath();
      ctx.arc(bx, by, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9.5px system-ui,-apple-system,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(it.no || (i + 1)), bx, by + 0.5);
    }
  }

  // 仅在视图/尺寸/状态变化时重绘，避免每帧无谓重算
  function markLoop(){
    if (!_markOn) return;
    const cv = document.getElementById('cv');
    const key = [state.view.scale, state.view.ox, state.view.oy,
                 cv ? cv.clientWidth : 0, cv ? cv.clientHeight : 0,
                 in3D() ? 1 : 0,
                 _issues.length].join(',');
    if (key !== _lastKey){ _lastKey = key; drawMarks(); }
    _rafId = requestAnimationFrame(markLoop);
  }

  function toggleMarks(force){
    _markOn = typeof force === 'boolean' ? force : !_markOn;
    if (_markOn){
      _lastKey = '';
      if (!_rafId) markLoop();
    } else {
      if (_rafId){ cancelAnimationFrame(_rafId); _rafId = 0; }
      const ov = document.getElementById('rvOverlay');
      if (ov) ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
    }
    return _markOn;
  }

  // ---------- 导出 ----------
  function pad2(n){ return (n < 10 ? '0' : '') + n; }
  function stamp(d){
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
           '-' + pad2(d.getHours()) + pad2(d.getMinutes());
  }
  function timeText(d){
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
           ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function baseName(){
    const f = activeDrawingName('未命名图纸');
    return String(f).replace(/\.[^.]+$/, '');
  }

  function download(name, content, mime){
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 0);
  }

  // 图面截图：缩放副本，避免报告体积过大。3D 模式优先截取 WebGL 画布，失败时降级为 2D 或不附图。
  function snapshot(){
    try{
      const c3d = window.CAD3D;
      if (c3d && c3d.isActive && c3d.isActive() && typeof c3d.captureDataURL === 'function'){
        const u3 = c3d.captureDataURL();
        if (u3) return u3;
      }
      const cv = document.getElementById('cv');
      if (!cv || !cv.width || !cv.height) return '';
      const maxW = 1200;
      const w = Math.min(maxW, cv.width);
      const h = Math.round(cv.height * w / cv.width);
      const t = document.createElement('canvas');
      t.width = w; t.height = h;
      const ctx = t.getContext('2d');
      // 画布本身是透明底（底色来自 CSS 深色背景），若铺白底，白色/浅灰线条会被「白吃白」看不见；
      // 这里铺与视图一致的深底色，保证线条在报告里可见。
      ctx.fillStyle = '#1c2026';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(cv, 0, 0, w, h);
      // 叠加上标记层：导出的报告截图能直接看到问题位置
      const ov = document.getElementById('rvOverlay');
      if (ov && ov.width && ov.height){
        try { ctx.drawImage(ov, 0, 0, w, h); } catch(e){}
      }
      return t.toDataURL('image/png');
    }catch(e){ return ''; }
  }

  function entXY(ent){
    if (!ent) return ['', ''];
    const c = centerOf(ent);
    if (!c || c[0] == null || c[1] == null) return ['', ''];
    return [c[0].toFixed(2), c[1].toFixed(2)];
  }

  function buildReportHTML(issues, img, moduleLabel, assessment){
    const cnt = { error: 0, warn: 0, info: 0 };
    for (const i of issues) cnt[i.level] = (cnt[i.level] || 0) + 1;
    let rows = '';
    const catCounts = { design: 0, manufacturing: 0 };
    let dispCounts = { open: 0, accepted: 0, fixed: 0, 'pending-verification': 0, verified: 0, closed: 0, ignored: 0, 'wont-fix': 0 };
    for (const i of issues){
      catCounts[reviewCategory(i)]++;
      const d = i.disposition || 'open';
      if (dispCounts[d] != null) dispCounts[d]++; else dispCounts.open++;
    }
    const DISP_LABEL = { open: '待处理', accepted: '已接受', fixed: '已修复', 'pending-verification': '待复核', verified: '已复核', closed: '已关闭', ignored: '误报', 'wont-fix': '不处理' };
    const DISP_COLOR = { open: '#e0a03a', accepted: '#5d8ef7', fixed: '#30a46c', 'pending-verification': '#f5a524', verified: '#1898ff', closed: '#3ddc84', ignored: '#8b949c', 'wont-fix': '#b07cc6' };
    for (const cat of ['design', 'manufacturing']){
      const catIssues = issues.filter(i => reviewCategory(i) === cat);
      if (!catIssues.length) continue;
      rows += '<h2 class="catHeader ' + cat + '">' + REVIEW_CATEGORY_LABELS[cat] + ' <span class="n">' + catIssues.length + '</span></h2>';
      const groups = new Map();
      for (const i of catIssues){
        if (!groups.has(i.rule)) groups.set(i.rule, []);
        groups.get(i.rule).push(i);
      }
      for (const [rule, list] of groups){
        rows += '<h3>' + escapeHtml(rule) + ' <span class="n">' + list.length + '</span></h3>' +
                '<table><thead><tr><th style="width:42px">#</th><th style="width:78px">IssueId</th>' +
                '<th style="width:46px">等级</th><th style="width:58px">规则</th>' +
                '<th>问题</th><th style="width:140px">标准/依据</th>' +
                '<th style="width:58px">状态</th><th style="width:80px">置信度</th>' +
                '<th style="width:100px">坐标</th></tr></thead><tbody>';
        for (const it of list){
          const [x, y] = entXY(it.ent);
          const d = it.disposition || 'open';
          rows += '<tr><td>' + (it.no || 0) + '</td>' +
                  '<td class="mono">' + escapeHtml(it.issueId || '-') + '</td>' +
                  '<td><span class="lv ' + it.level + '">' + LEVEL[it.level] + '</span></td>' +
                  '<td class="mono">' + escapeHtml(it.ruleId || '-') + '</td>' +
                  '<td><div class="t">' + escapeHtml(it.title) + '</div>' +
                  '<div class="d">' + escapeHtml(it.detail) + '</div></td>' +
                  '<td class="ref">' + escapeHtml(it.standardReference || '-') + '</td>' +
                  '<td><span class="disp" style="background:' + DISP_COLOR[d] + '">' + (DISP_LABEL[d] || d) + '</span>' +
                  (it.dispositionReason ? '<div class="reas">误报:' + escapeHtml(it.dispositionReason) + '</div>' : '') +
                  '</td>' +
                  '<td class="conf">' + (it.confidence != null ? (it.confidence * 100).toFixed(0) + '%' : '-') + '</td>' +
                  '<td class="xy">' + (x ? 'X ' + x + '<br>Y ' + y : '整图级') + '</td></tr>';
        }
        rows += '</tbody></table>';
      }
    }
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>审图报告 - ' + escapeHtml(baseName()) + '</title><style>' +
      'body{margin:0;padding:32px 36px 48px;font:13.5px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#22292f;background:#fff}' +
      'h1{font-size:20px;margin:0 0 6px;font-weight:600}' +
      '.meta{font-size:12px;color:#6b757e;margin-bottom:18px}' +
      '.sum{display:flex;gap:10px;margin-bottom:22px;flex-wrap:wrap}' +
      '.badge{padding:4px 12px;border-radius:4px;font-size:12.5px;color:#fff}' +
      '.badge.error{background:#d9534f}.badge.warn{background:#e0a03a}.badge.info{background:#4a9eff}' +
      '.badge.cat-design{background:#2f6fb0}.badge.cat-mfg{background:#a66b16}' +
      '.badge.disp-open{background:#e0a03a}.badge.disp-accepted{background:#5d8ef7}.badge.disp-fixed{background:#30a46c}.badge.disp-pending{background:#f5a524}.badge.disp-closed{background:#3ddc84}.badge.disp-wont{background:#b07cc6}' +
      '.badge.disp-verified{background:#1898ff}.badge.disp-ignored{background:#8b949c}' +
      'h2.catHeader{font-size:17px;margin:30px 0 8px;padding:8px 12px;border-radius:6px;border:none}' +
      'h2.catHeader.design{background:#eaf3fc;color:#235d94}' +
      'h2.catHeader.manufacturing{background:#fff4e3;color:#89570e}' +
      'h3{font-size:13px;margin:18px 0 7px;padding-bottom:4px;border-bottom:1px solid #e3e6ea;font-weight:600}' +
      'h3 .n{font-weight:400;color:#8b949c;font-size:11.5px}' +
      'table{width:100%;border-collapse:collapse}' +
      'th{text-align:left;font-size:11.5px;color:#8b949c;font-weight:500;padding:4px 8px}' +
      'td{padding:8px;border-top:1px solid #eff1f4;vertical-align:top}' +
      '.t{font-weight:600;margin-bottom:2px}' +
      '.d{font-size:12px;color:#6b757e}' +
      '.ref{font-size:12px;color:#2f6fb0}' +
      '.xy{font-size:11.5px;color:#8b949c;font-family:Consolas,monospace}' +
      '.mono{font-family:Consolas,monospace;font-size:11.5px}' +
      '.lv{font-size:11px;padding:1px 6px;border-radius:3px;color:#fff;white-space:nowrap}' +
      '.lv.error{background:#d9534f}.lv.warn{background:#e0a03a}.lv.info{background:#4a9eff}' +
      '.disp{font-size:11px;padding:1px 6px;border-radius:3px;color:#fff;white-space:nowrap;display:inline-block}' +
      '.reas{font-size:11px;color:#8b949c;margin-top:3px}' +
      '.conf{font-size:11.5px;color:#6b757e}' +
      '.shot{margin:0 0 8px;border:1px solid #e3e6ea;border-radius:6px;overflow:hidden}' +
      '.shot img{display:block;width:100%}' +
      '.cap{font-size:11.5px;color:#8b949c;margin:6px 0 20px}' +
      'footer{margin-top:36px;padding-top:14px;border-top:1px solid #e3e6ea;font-size:11.5px;color:#8b949c}' +
      '.none{padding:28px;text-align:center;color:#8b949c}' +
      '@media print{body{padding:14px}.shot{page-break-inside:avoid}}' +
      '</style></head><body>' +
      '<h1>机械图纸审查 · 整改清单</h1>' +
      '<div class="meta">图纸：' + escapeHtml(baseName()) +
      '　｜　生成时间：' + timeText(new Date()) +
      '　｜　审查项：70 条硬规则（按所选工艺范围筛选，纯本地）' +
      (moduleLabel ? '　｜　模块：' + escapeHtml(moduleLabel) : '') +
      (activeLayout ? '　｜　识别视图：' + activeLayout.views.length + ' 个' : '') + '</div>' +
      '<div class="sum">' +
      '<span class="badge error">错误 ' + cnt.error + '</span>' +
      '<span class="badge warn">警告 ' + cnt.warn + '</span>' +
      '<span class="badge info">提示 ' + cnt.info + '</span>' +
      '<span class="badge cat-design">图纸规范性审查 ' + catCounts.design + '</span>' +
      '<span class="badge cat-mfg">可加工性审查 ' + catCounts.manufacturing + '</span>' +
      '<span class="badge disp-open">待处理 ' + dispCounts.open + '</span>' +
      '<span class="badge disp-fixed">已修复 ' + dispCounts.fixed + '</span>' +
      '<span class="badge disp-verified">已复核 ' + dispCounts.verified + '</span>' +
      '<span class="badge disp-ignored">误报 ' + dispCounts.ignored + '</span></div>' +
      (assessment ? assessmentHTML(assessment) : '') +
      (img ? '<div class="shot"><img src="' + img + '" alt="图面"></div>' +
             '<div class="cap">图面快照（生成时的视图状态，仅供参考定位）</div>' : '') +
      (issues.length ? rows : '<div class="none">未发现规则问题。</div>') +
      '<footer><b>本次工艺范围：' + escapeHtml(assessment ? assessment.summary : processSummary()) + '</b><br>共 70 条硬规则；每条问题含规则编号、标准依据、置信度、整改状态。' +
      (_geoStat ? '几何轮廓：拼出 ' + _geoStat.loops + ' 环，其中 ' + _geoStat.judged + ' 环可用于尖角判定。' : '') +
      '规则为形制判定，结果供人工复核参考，不替代正式审图。</footer>' +
      '</body></html>';
  }

  function csvCell(v){
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(?:\.\d+)?$/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function buildCSV(issues){
    const head = ['序号', 'IssueId', '规则号', '模块', '分类', '等级', '规则', '问题', '详情', '标准依据', '置信度', '整改状态', '误报原因', 'X', 'Y'];
    const lines = [head.map(csvCell).join(',')];
    issues.forEach((it, i) => {
      const [x, y] = entXY(it.ent);
      lines.push([
        i + 1,
        it.issueId || '',
        it.ruleId || '',
        reviewModuleOf(it),
        REVIEW_CATEGORY_LABELS[reviewCategory(it)],
        LEVEL[it.level],
        it.rule,
        it.title,
        it.detail,
        it.standardReference || '',
        it.confidence != null ? (it.confidence * 100).toFixed(0) + '%' : '',
        it.disposition || 'open',
        it.dispositionReason || '',
        x, y,
      ].map(csvCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  // buildMD：Markdown 整改清单（可导入 GitHub Issue / 飞书文档）
  function buildMD(issues){
    const DISP_LABEL = { open: '待处理', accepted: '已接受', fixed: '已修复', 'pending-verification': '待复核', verified: '已复核', closed: '已关闭', ignored: '误报', 'wont-fix': '不处理' };
    const lines = [];
    lines.push('# ' + escapeMd(baseName()) + ' · 机械图纸审图整改清单');
    lines.push('');
    lines.push('> 生成时间：' + timeText(new Date()) + '　｜　工艺范围：' + escapeMd(processSummary()));
    lines.push('');
    lines.push('| # | IssueId | 规则 | 等级 | 分类 | 问题 | 标准依据 | 置信度 | 状态 | X | Y |');
    lines.push('|--:|---|---|---|---|---|---|--:|---|--:|--:|');
    issues.forEach((it, i) => {
      const [x, y] = entXY(it.ent);
      lines.push([
        i + 1,
        it.issueId || '',
        (it.ruleId ? it.ruleId + ' · ' : '') + escapeMd(it.rule || ''),
        LEVEL[it.level],
        REVIEW_CATEGORY_LABELS[reviewCategory(it)],
        escapeMd(it.title || '').slice(0, 60),
        escapeMd(it.standardReference || ''),
        it.confidence != null ? (it.confidence * 100).toFixed(0) + '%' : '-',
        DISP_LABEL[it.disposition || 'open'] || it.disposition || '待处理',
        x || '-', y || '-',
      ].join(' | '));
    });
    lines.push('');
    // 按整改状态分组的总结
    const byDisp = {};
    for (const it of issues){
      const d = it.disposition || 'open';
      (byDisp[d] = byDisp[d] || []).push(it);
    }
    lines.push('## 整改状态汇总');
    lines.push('');
    for (const [d, list] of Object.entries(byDisp)){
      lines.push('- **' + (DISP_LABEL[d] || d) + '**: ' + list.length + ' 条');
    }
    lines.push('');
    // 每条问题的详细信息
    lines.push('---');
    lines.push('');
    issues.forEach((it, i) => {
      const [x, y] = entXY(it.ent);
      lines.push('### [' + (it.no || i + 1) + '] ' + escapeMd(it.title || ''));
      lines.push('');
      lines.push('- **IssueId**: `' + (it.issueId || '-') + '`');
      if (it.ruleId) lines.push('- **规则编号**: ' + it.ruleId + ' · ' + escapeMd(it.rule || ''));
      lines.push('- **等级**: ' + LEVEL[it.level] + '　**分类**: ' + REVIEW_CATEGORY_LABELS[reviewCategory(it)]);
      if (it.standardReference) lines.push('- **标准依据**: ' + escapeMd(it.standardReference));
      if (it.processScope && it.processScope.length) lines.push('- **适用工艺**: ' + it.processScope.join('、'));
      lines.push('- **置信度**: ' + (it.confidence != null ? (it.confidence * 100).toFixed(0) + '%' : '-'));
      lines.push('- **整改状态**: ' + (DISP_LABEL[it.disposition || 'open'] || it.disposition || '待处理'));
      if (it.dispositionReason) lines.push('- **误报原因**: ' + escapeMd(it.dispositionReason));
      lines.push('- **图元位置**: ' + (x ? 'X=' + x + ' Y=' + y : '整图级检查'));
      lines.push('');
      lines.push('> ' + escapeMd(it.detail || '').replace(/\n/g, ' '));
      lines.push('');
    });
    return lines.join('\n');
  }
  function escapeMd(s){ return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }


  function exportHTML(){
    if (!_issues.length && !confirm('当前没有发现问题，仍要导出报告吗？')) return null;
    const html = buildReportHTML(_issues, snapshot(), REVIEW_MODULE_LABELS[_lastReviewModule], _lastAssessment);
    download(baseName() + '_审图报告_' + stamp(new Date()) + '.html', html, 'text/html;charset=utf-8');
    return html;
  }

  // 合并导出：使用本次审查分流前的全量结果，报告内按两个模块分区
  function exportMergedHTML(){
    const all = _allIssuesCache.length ? _allIssuesCache : _issues;
    if (!all.length && !confirm('当前没有发现问题，仍要导出报告吗？')) return null;
    const html = buildReportHTML(all, snapshot(), '合并（图纸规范性审查 + 可加工性审查）', null);
    download(baseName() + '_合并审查报告_' + stamp(new Date()) + '.html', html, 'text/html;charset=utf-8');
    return html;
  }

  function exportCSV(){
    const csv = buildCSV(_issues);
    download(baseName() + '_审图清单_' + stamp(new Date()) + '.csv', csv, 'text/csv;charset=utf-8');
    return csv;
  }

  function exportSessionJSON(){
    if (!window.CADReviewSession){ alert('审查会话模块未加载'); return; }
    const s = window.CADReviewSession.getCurrent();
    if (!s){ alert('当前没有可导出的审查会话'); return; }
    download(baseName() + '_审查会话_' + stamp(new Date()) + '.json', JSON.stringify(s, null, 2), 'application/json;charset=utf-8');
  }

  function exportMD(){
    const md = buildMD(_issues);
    download(baseName() + '_整改清单_' + stamp(new Date()) + '.md', md, 'text/markdown;charset=utf-8');
    return md;
  }

  // ==================== 阶段 2 整改清单持久化 + 误报反馈闭环 ====================
  const DISP_KEY = 'cad_review_dispositions_v1';   // issueId → {status, reason, note, at}
  const FEEDBACK_KEY = 'cad_review_feedback_v1';   // 黄金案例库：误报统计 + 可检索条目
  const IGNORE_REASONS = [
    { id: 'process',  label: '工艺不适用', hint: '规则适用于 CNC 但本图是钣金' },
    { id: 'template', label: '模板差异',   hint: '企业 CAD 模板与国标不同' },
    { id: 'detect',   label: '识别错误',   hint: '图元识别异常，规则未正确触发' },
    { id: 'exempt',   label: '企业规范豁免', hint: '企业/项目标准明确豁免该规则' },
    { id: 'other',    label: '其他',       hint: '请在备注里说明原因' },
  ];
  const DISP_LABEL = { open: '待处理', accepted: '已接受', fixed: '已修复', 'pending-verification': '待复核', verified: '已复核', closed: '已关闭', ignored: '误报', 'wont-fix': '不处理' };

  function loadDispositions(){
    try { return JSON.parse(localStorage.getItem(DISP_KEY) || '{}'); } catch(_e) { return {}; }
  }
  function saveDispositions(d){
    try { localStorage.setItem(DISP_KEY, JSON.stringify(d)); } catch(_e) {}
  }
  function setDisposition(issueId, status, reason, note){
    const disps = loadDispositions();
    disps[issueId] = { status: status || 'open', reason: reason || '', note: note || '', at: new Date().toISOString() };
    saveDispositions(disps);
    if (window.CADReviewSession && window.CADReviewSession.updateIssue){
      try { window.CADReviewSession.updateIssue(issueId, { disposition: status || 'open', dispositionReason: reason || '', dispositionNote: note || '' }); } catch(_e) {}
    }
    // 黄金案例库：误报单独存一份（供后续规则调优参考）
    if (status === 'ignored' && reason){
      pushFeedback({ issueId, status, reason, note, at: disps[issueId].at });
    }
  }

  function loadFeedback(){
    try { return JSON.parse(localStorage.getItem(FEEDBACK_KEY) || '[]'); } catch(_e) { return []; }
  }
  function pushFeedback(entry){
    const fb = loadFeedback();
    // 避免重复（同一 issueId 且同 reason）
    const exists = fb.find(f => f.issueId === entry.issueId && f.reason === entry.reason);
    if (exists) return;
    fb.push(entry);
    if (fb.length > 500) fb.splice(0, fb.length - 500);   // 防撑爆
    try { localStorage.setItem(FEEDBACK_KEY, JSON.stringify(fb)); } catch(_e) {}
  }
  function feedbackStats(){
    const fb = loadFeedback();
    const byReason = {};
    for (const f of fb) byReason[f.reason] = (byReason[f.reason] || 0) + 1;
    return { total: fb.length, byReason, entries: fb.slice(-20) };
  }

  // 误报反馈弹窗（5 选 1 + 可选备注）
  function promptIgnoreReason(onPick){
    // 复用已有弹窗 ID，避免重复创建
    let dl = document.getElementById('rvIgnoreDlg');
    if (!dl){
      dl = document.createElement('div');
      dl.id = 'rvIgnoreDlg';
      dl.className = 'rvDlg';
      dl.innerHTML =
        '<div class="rvDlgMask"></div>' +
        '<div class="rvDlgBody">' +
          '<div class="rvDlgTitle">忽略此问题 · 请选择原因</div>' +
          '<div class="rvDlgHint">您的反馈将进入黄金案例库，帮助后续规则调优</div>' +
          '<div class="rvDlgReasons"></div>' +
          '<label class="rvDlgNoteLbl">备注（可选）</label>' +
          '<textarea class="rvDlgNote" maxlength="200" placeholder="如：本图为下料图，不标粗糙度"></textarea>' +
          '<div class="rvDlgActions">' +
            '<button class="rvDlCancel">取消</button>' +
            '<button class="rvDlConfirm" disabled>确认忽略</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(dl);
      dl.querySelector('.rvDlCancel').onclick = () => { dl.classList.remove('show'); };
    }
    const container = dl.querySelector('.rvDlgReasons');
    container.innerHTML = IGNORE_REASONS.map(r =>
      '<label class="rvDlgReason"><input type="radio" name="rvR" value="' + r.id + '">' +
      '<b>' + r.label + '</b><span>' + r.hint + '</span></label>'
    ).join('');
    const noteEl = dl.querySelector('.rvDlgNote'); noteEl.value = '';
    const confirm = dl.querySelector('.rvDlConfirm');
    confirm.disabled = true;
    const radios = container.querySelectorAll('input[type=radio]');
    radios.forEach(r => r.onchange = () => { confirm.disabled = false; });
    confirm.onclick = () => {
      const picked = dl.querySelector('input[name=rvR]:checked');
      if (!picked) return;
      dl.classList.remove('show');
      onPick(picked.value, noteEl.value.trim());
    };
    dl.classList.add('show');
  }

  // 轻提示（toast）
  function toast(msg, ms){
    let t = document.getElementById('rvToast');
    if (!t){
      t = document.createElement('div'); t.id = 'rvToast';
      Object.assign(t.style, { position:'fixed', right:'16px', bottom:'16px', zIndex:'9999',
        padding:'8px 16px', borderRadius:'6px', background:'#22292f', color:'#fff',
        fontSize:'13px', boxShadow:'0 4px 12px rgba(0,0,0,.2)', opacity:'0', transition:'opacity .2s',
        pointerEvents:'none' });
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity = '1';
    clearTimeout(t._tm); t._tm = setTimeout(() => t.style.opacity = '0', ms || 1800);
  }

  let _rvFilter = 'all';
  let _rvCategory = 'all';
  let _rvQuery = '';
  let _rvCollapsed = false;
  let _rvTab = 'rules';   // 'rules' | 'ai'
  let _aiCached = null;   // 缓存 AI 解读结果（同一 issues 不重复请求）
  let _structured = null;  // 阶段 3：结构化字段抽取结果
  let _techReq = null;     // 阶段 3：技术要求分条结果

  function ensureSidebar(){
    let sb = document.getElementById('rvSidebar');
    if (sb) return sb;
    // 第二阶段：制造上下文向导的下拉选项由独立模块提供，缺失时降级为空选项（不影响规范审查）
    const M = window.CADManufacturingContext;
    const oa = (s) => String(s == null ? '' : s).replace(/"/g, '&quot;');
    const opts = (arr, key) => (arr || []).map(x => '<option value="' + oa(x.id) + '">' + escapeHtml(x[key] || x.label || x.id) + '</option>').join('');
    const procOpts = opts(M ? M.PROCESSES : PROCESS_DEFS, 'label');
    const batchOpts = opts(M ? M.BATCHES : [], 'label');
    const blankOpts = opts(M ? M.BLANKS : [], 'label');
    const tolOpts = (M ? M.TOL_GRADES : []).filter(Boolean).map(v => '<option value="' + oa(v) + '">' + v + '</option>').join('');
    const capOpts = opts(M ? M.capabilityProfiles() : [], 'label');
    sb = document.createElement('aside');
    sb.id = 'rvSidebar';
    sb.className = 'hidden';
    sb.innerHTML =
      '<div id="rvHead">' +
        '<span>🔍 机械图纸审查报告</span>' +
        '<span class="rvSub" id="rvSub">0 条</span>' +
        '<button id="rvCollapse" title="折叠/展开（只留标题栏）">▾</button>' +
        '<button id="rvClose" title="关闭">✕</button>' +
      '</div>' +
      '<div id="rvTabs">' +
        '<button class="rvTab active" data-tab="rules">硬规则 <b id="rvTabCnt">0</b></button>' +
        '<button class="rvTab" data-tab="fields">📋 字段 <b id="rvFieldCnt">0</b></button>' +
        '<button class="rvTab" data-tab="ai">✨ AI 审图</button>' +
      '</div>' +
      '<div id="rvSessionBar">' +
        '<div id="rvSessionMeta"><span id="rvSessionInfo">本次审查会话尚未保存</span><span id="rvCompareInfo"></span></div>' +
        '<button id="rvSessionExport" type="button" title="导出当前审查会话 JSON">导出会话</button>' +
      '</div>' +
      '<div id="rvMfgBar">' +
        '<span id="rvMfgSummary">未确认制造上下文</span>' +
        '<button type="button" id="rvMfgCfg" title="配置加工方式、材料与批量">⚙ 配置制造上下文</button>' +
      '</div>' +
      '<div id="rvMfgGate"></div>' +
      '<div id="rvMfgForm">' +
        '<div class="rvCtxRow"><label><span class="rvCtxReq">*</span> 加工方式</label><select id="rvCtxProcess"><option value="">— 请选择 —</option>' + procOpts + '</select></div>' +
        '<div class="rvCtxRow"><label><span class="rvCtxReq">*</span> 材料及牌号</label><input id="rvCtxMaterial" type="text" maxlength="60" placeholder="如 A6061-T6 / 45 钢 / Q235"></div>' +
        '<div class="rvCtxRow"><label><span class="rvCtxReq">*</span> 批量</label><select id="rvCtxBatch"><option value="">— 请选择 —</option>' + batchOpts + '</select></div>' +
        '<div class="rvCtxRow"><label>毛坯形式</label><select id="rvCtxBlank">' + blankOpts + '</select></div>' +
        '<div class="rvCtxRow"><label>板厚/规格</label><input id="rvCtxStock" type="text" maxlength="60" placeholder="如 t=3mm / Φ40 棒料"></div>' +
        '<div class="rvCtxRow"><label>公差等级</label><select id="rvCtxTol"><option value="">未指定</option>' + tolOpts + '</select></div>' +
        '<div class="rvCtxRow"><label>表面粗糙度</label><input id="rvCtxFinish" type="text" maxlength="60" placeholder="如 Ra1.6"></div>' +
        '<div class="rvCtxRow"><label>表面处理</label><input id="rvCtxSurface" type="text" maxlength="60" placeholder="如 阳极氧化"></div>' +
        '<div class="rvCtxRow"><label>热处理</label><input id="rvCtxHeat" type="text" maxlength="60" placeholder="如 T6 / 调质"></div>' +
        '<div class="rvCtxRow"><label>企业能力</label><select id="rvCtxCap">' + capOpts + '</select></div>' +
        '<div class="rvCtxRow"><label>材料单价</label><input id="rvCtxRateMaterial" type="number" min="0" step="0.01" placeholder="可选，仅用于报价准备度"></div>' +
        '<div class="rvCtxRow"><label>工时费率</label><input id="rvCtxRateHour" type="number" min="0" step="0.01" placeholder="可选，仅用于报价准备度"></div>' +
        '<div class="rvCtxRow"><label>装夹费</label><input id="rvCtxRateSetup" type="number" min="0" step="0.01" placeholder="可选，仅用于报价准备度"></div>' +
        '<div class="rvCtxRow"><label>模具费</label><input id="rvCtxRateTooling" type="number" min="0" step="0.01" placeholder="可选，仅用于报价准备度"></div>' +
        '<div id="rvCtxHint">带 <span class="rvCtxReq">*</span> 为必填；<b>加工方式绝不自动猜测</b>，未确认时可加工性审查不会运行、不产生工艺规则。可选费率仅影响报价准备度，本版本<b>不输出金额</b>，成本结果均为相对估算。</div>' +
        '<div class="rvCtxBtns"><button type="button" id="rvCtxReset">清空</button><button type="button" id="rvCtxCancel">收起</button><button type="button" id="rvCtxSave">保存并审查</button></div>' +
      '</div>' +
      '<div id="rvAssessment"></div>' +
      '<div id="rvPaneRules">' +
        '<div id="rvCategoryBar">' +
          '<button class="rvCatBtn active" data-cat="all">全部 <b id="rvCatAll">0</b></button>' +
          '<button class="rvCatBtn" data-cat="design">图纸规范性审查 <b id="rvCatDesign">0</b></button>' +
          '<button class="rvCatBtn" data-cat="manufacturing">可加工性审查 <b id="rvCatMfg">0</b></button>' +
        '</div>' +
        '<div id="rvStats">' +
          '<div id="rvPie">' +
            '<div id="rvPieInner"></div>' +
          '</div>' +
          '<div id="rvStatsBody">' +
            '<div id="rvGrade">--</div>' +
            '<div id="rvGradeSub">点击 ✨ AI 审图 获取评分</div>' +
            '<div id="rvCountRow">' +
              '<span class="rvStatDot rvStatE"></span><span id="rvStatE">0</span>' +
              '<span class="rvStatDot rvStatW"></span><span id="rvStatW">0</span>' +
              '<span class="rvStatDot rvStatI"></span><span id="rvStatI">0</span>' +
              '<span class="rvStatTotal">/ <b id="rvStatT">0</b></span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div id="rvProcessBar">' +
          '<div id="rvProcessHead"><span>审查工艺</span><span id="rvProcessSummary"></span></div>' +
          '<div id="rvProcessChips">' + PROCESS_DEFS.map(p => '<label class="rvProcChip" data-proc="' + p.id + '"><input class="rvProcChk" type="checkbox" data-proc="' + p.id + '">' + p.label + '</label>').join('') + '</div>' +
          '<div id="rvProcessTip">未选择工艺时只执行通用图纸规范；工艺规则仅在明确勾选后运行。</div>' +
        '</div>' +
        '<div id="rvTools">' +
          '<button class="rvFilt active" data-lv="all">全部 <b id="rvCntAll">0</b></button>' +
          '<button class="rvFilt" data-lv="error" style="color:#e5484d;border-color:rgba(229,72,77,.35)">错误 <b id="rvCntE">0</b></button>' +
          '<button class="rvFilt" data-lv="warn" style="color:#f5a524;border-color:rgba(245,165,36,.35)">警告 <b id="rvCntW">0</b></button>' +
          '<button class="rvFilt" data-lv="info" style="color:#3b9dff;border-color:rgba(59,157,255,.35)">提示 <b id="rvCntI">0</b></button>' +
          '<input id="rvSearch" type="text" placeholder="🔎 搜索问题内容/规则名…">' +
          '<button id="rvClearIgnored" class="rvFilt" title="恢复所有被忽略的规则问题">恢复误报 <b id="rvIgnoredCnt">0</b></button>' +
        '</div>' +
        '<div id="rvList"></div>' +
      '</div>' +
      '<div id="rvPaneFields" style="display:none">' +
        '<div id="rvFieldHint" class="rvFieldHint">从标题栏和技术要求中抽取的结构化字段。' +
          '<br><b style="color:#f5a524">低置信度</b>（<50%）的字段不会被自动用于规则判定，请人工确认。</div>' +
        '<div id="rvFieldGroups">' +
          '<div class="rvFieldGroup">' +
            '<div class="rvFieldGroupTitle">📐 标题栏基础</div>' +
            '<div id="rvFieldTitle"></div>' +
          '</div>' +
          '<div class="rvFieldGroup">' +
            '<div class="rvFieldGroupTitle">⚙️ 工程信息 / 技术要求</div>' +
            '<div id="rvFieldProcess"></div>' +
          '</div>' +
        '</div>' +
        '<div id="rvFieldConflict" style="display:none" class="rvFieldConflict"></div>' +
      '</div>' +
      '<div id="rvPaneAI" style="display:none">' +
        '<div id="rvAIBox">' +
          '<div id="rvAIScoreRow" style="display:none">' +
            '<div id="rvAIRing"><div id="rvAIRingInner"><div id="rvAIRingVal">--</div><div class="rvAIRingLab">总评</div></div></div>' +
            '<div id="rvAIBars"></div>' +
          '</div>' +
          '<div id="rvAIEmpty" class="rvNone">点击「✨ AI 审图」tab 后自动调用大模型，' +
          '把硬规则命中清单翻译为自然语言评估 + 工艺性评分 + 优先修复清单。' +
          '<br><br>需在 ✨ AI 工程助手 面板里先配置模型来源。</div>' +
          '<div id="rvAILoading" style="display:none" class="rvNone">⏳ 正在调用大模型解读…<br><br>首次使用需在 ✨ AI 工程助手 面板配置模型来源。</div>' +
          '<div id="rvAIErr" style="display:none" class="rvNone" style="color:#e5484d"></div>' +
          '<div id="rvAIRaw" style="display:none"></div>' +
        '</div>' +
      '</div>' +
      '<div class="rvExp">' +
        '<button id="rvMarkBtn" title="在图面上用圆环+编号标出问题位置">' +
          (_markOn ? '关闭图面标记' : '标记到图面') + '</button>' +
        '<button id="rvExpHtml" title="导出完整整改报告（含图面快照）">导出 HTML</button>' +
        '<button id="rvExpCsv" title="导出问题清单（Excel 可打开）">导出 CSV</button>' +
        '<button id="rvExpMd" title="导出 Markdown 整改清单（可导入 Issue Tracker）">导出 MD</button>' +
        '<button id="rvExpMerged" title="导出两个模块的合并报告（报告内按模块分区）">合并导出</button>' +
        '<button id="rvExpAsm" title="导出制造上下文、难度与相对成本的完整 JSON（含输入快照）">导出评估</button>' +
      '</div>';
    document.body.appendChild(sb);
    // 第二阶段：制造上下文向导（表单读写与渲染由模块级纯函数负责）
    // 模块运行入口已上移到主页面工具栏与 3D 覆盖层，侧栏不再重复放置入口卡片
    const form = sb.querySelector('#rvMfgForm');
    sb.querySelector('#rvMfgCfg').addEventListener('click', () => {
      const open = form.style.display !== 'block';
      if (open) fillMfgForm();
      form.style.display = open ? 'block' : 'none';
    });
    sb.querySelector('#rvCtxCancel').addEventListener('click', () => { form.style.display = 'none'; });
    sb.querySelector('#rvCtxReset').addEventListener('click', () => {
      if (window.CADManufacturingContext) window.CADManufacturingContext.reset();
      fillMfgForm(); renderMfgBar(); hideMfgGate();
    });
    sb.querySelector('#rvCtxSave').addEventListener('click', () => {
      if (!window.CADManufacturingContext) return;
      window.CADManufacturingContext.save(readMfgForm());
      form.style.display = 'none';
      renderMfgBar();
      runManufacturing();
    });
    fillMfgForm();
    renderMfgBar();
    // Tab 切换
    sb.querySelectorAll('.rvTab').forEach(btn => {
      btn.addEventListener('click', () => {
        sb.querySelectorAll('.rvTab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _rvTab = btn.dataset.tab;
        sb.querySelector('#rvPaneRules').style.display  = (_rvTab === 'rules')  ? '' : 'none';
        sb.querySelector('#rvPaneFields').style.display = (_rvTab === 'fields') ? '' : 'none';
        sb.querySelector('#rvPaneAI').style.display    = (_rvTab === 'ai')     ? '' : 'none';
        if (_rvTab === 'ai' && !_aiCached){
          _triggerAIReview();
        }
      });
    });
    // 分类筛选事件
    sb.querySelectorAll('.rvCatBtn').forEach(btn => {
      btn.addEventListener('click', () => {
        sb.querySelectorAll('.rvCatBtn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _rvCategory = btn.dataset.cat;
        applySidebarFilter();
      });
    });
    // 筛选按钮事件
    sb.querySelectorAll('.rvFilt').forEach(btn => {
      btn.addEventListener('click', () => {
        sb.querySelectorAll('.rvFilt').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        _rvFilter = btn.dataset.lv;
        applySidebarFilter();
      });
    });
    // 工艺范围选择
    const syncProcessUI = () => {
      sb.querySelectorAll('.rvProcChip').forEach(label => {
        const cb = label.querySelector('.rvProcChk');
        cb.checked = selectedProcesses.includes(cb.dataset.proc);
        label.classList.toggle('on', cb.checked);
      });
      const sum = sb.querySelector('#rvProcessSummary');
      if (sum){
        sum.textContent = processSummary();
        sum.classList.toggle('warn', selectedProcesses.length === 0);
      }
    };
    sb.querySelectorAll('.rvProcChk').forEach(cb => {
      cb.addEventListener('change', () => {
        selectedProcesses = Array.from(sb.querySelectorAll('.rvProcChk')).filter(x => x.checked).map(x => x.dataset.proc);
        saveProcesses(); syncProcessUI();
        if (_hasRun) run();
      });
    });
    syncProcessUI();
    // 恢复已忽略问题
    sb.querySelector('#rvClearIgnored').addEventListener('click', () => {
      if (!_ignored.size) return;
      if (!confirm('恢复全部被忽略的审图问题？')) return;
      clearIgnored(); run();
    });
    // 搜索框
    const srch = sb.querySelector('#rvSearch');
    srch.addEventListener('input', () => {
      _rvQuery = srch.value.trim().toLowerCase();
      applySidebarFilter();
    });
    // 折叠
    sb.querySelector('#rvCollapse').addEventListener('click', (e) => {
      e.stopPropagation();
      _rvCollapsed = !_rvCollapsed;
      sb.classList.toggle('collapsed', _rvCollapsed);
      sb.querySelector('#rvCollapse').textContent = _rvCollapsed ? '▴' : '▾';
    });
    // 关闭
    sb.querySelector('#rvClose').addEventListener('click', (e) => {
      e.stopPropagation();
      sb.classList.add('hidden');
    });
    return sb;
  }

  // ---------- AI 审图解读（Phase A） ----------
  async function _triggerAIReview(){
    const sb = document.getElementById('rvSidebar');
    if (!sb || !window.CADAI || !CADAI.review){
      const err = sb?.querySelector('#rvAIErr');
      const empty = sb?.querySelector('#rvAIEmpty');
      if (err){ err.style.display = ''; err.textContent = 'AI 模块未加载（ai/model-gateway.js 缺失）。'; }
      if (empty) empty.style.display = 'none';
      return;
    }
    const $empty   = sb.querySelector('#rvAIEmpty');
    const $loading = sb.querySelector('#rvAILoading');
    const $err     = sb.querySelector('#rvAIErr');
    const $raw     = sb.querySelector('#rvAIRaw');
    [$empty, $err, $raw].forEach(el => el && (el.style.display = 'none'));
    $loading.style.display = '';
    try{
      const text = await CADAI.review(_issues || []);
      _aiCached = text;
      $loading.style.display = 'none';
      $raw.innerHTML = _renderAIRaw(text);
      $raw.style.display = '';
    }catch(e){
      $loading.style.display = 'none';
      $err.style.display = '';
      $err.innerHTML = '<b>❌ AI 解读失败</b><br><br>' +
        escapeHtml(e && e.message ? e.message : String(e)) +
        '<br><br>检查：① ✨ AI 工程助手 面板配置是否完整 ② 网络/CORS ③ 模型服务是否可用';
    }
  }

  // 把 LLM 返回的纯文本（=== 四段 === 分隔）→ HTML
  // 把 LLM 返回的纯文本 → 渲染 AI tab（含评分可视化）
  function _renderAIRaw(text){
    if (!text) return '';
    // 先抽取评分行（独立可视化）
    const scoreSection = text.match(/=== 可加工性评分 ===\s*([\s\S]*?)(?:===|$)/);
    const scores = [], totalScore = null;
    if (scoreSection){
      const lines = scoreSection[1].split(/\n+/).map(s => s.trim()).filter(Boolean);
      for (const ln of lines){
        const m = ln.match(/总评[:：]\s*(\d+)\s*\/\s*10/);
        if (m){ _showAIRing(+m[1]); continue; }
        const sm = ln.match(/^([^:：]+)[:：]\s*(\d+)\s*\/\s*10/);
        if (sm){ scores.push({ name: sm[1].trim(), score: +sm[2] }); }
      }
    }
    if (scores.length) _showAIBars(scores);
    // 把评分段落从 text 里剔掉（避免重复显示），保留其他段落
    let cleaned = text.replace(/=== 可加工性评分 ===[\s\S]*?(?===|$)/, '').trim();
    // 分段渲染
    const sections = cleaned.split(/^=== (.+?) ===\s*$/gm);
    let html = '';
    for (let i = 1; i < sections.length; i += 2){
      const title = sections[i].trim();
      const body  = (sections[i+1] || '').trim();
      if (!body) continue;
      html += '<div class="rvAISec"><div class="rvAITitle">' + escapeHtml(title) + '</div>' +
              '<div class="rvAIBody">' + escapeHtml(body).replace(/\n/g, '<br>') + '</div></div>';
    }
    return html || '<div class="rvAIBody">' + escapeHtml(cleaned).replace(/\n/g, '<br>') + '</div>';
  }

  // 渲染 AI 环形评分（总评）
  function _showAIRing(score){
    const sb = document.getElementById('rvSidebar');
    if (!sb) return;
    const row = sb.querySelector('#rvAIScoreRow');
    const ring = sb.querySelector('#rvAIRing');
    const val = sb.querySelector('#rvAIRingVal');
    row.style.display = '';
    const deg = (score / 10) * 360;
    const col = score >= 8 ? '#118a5f' : score >= 6 ? '#4a9eff' : score >= 4 ? '#f5a524' : '#e5484d';
    ring.style.background = `conic-gradient(${col} 0deg ${deg}deg, rgba(128,128,128,.25) ${deg}deg 360deg)`;
    val.textContent = score;
    val.style.color = col;
  }
  // 渲染 AI 工艺评分进度条
  function _showAIBars(scores){
    const sb = document.getElementById('rvSidebar');
    if (!sb) return;
    const box = sb.querySelector('#rvAIBars');
    box.innerHTML = scores.map(s => {
      const col = s.score >= 8 ? 'excel' : s.score >= 6 ? 'good' : s.score >= 4 ? 'bad' : '';
      return '<div class="rvBarRow">' +
        '<span class="rvBarName">' + escapeHtml(s.name) + '</span>' +
        '<div class="rvBar"><div class="rvBarFill ' + col + '" style="width:' + (s.score*10) + '%"></div></div>' +
        '<span class="rvBarScore">' + s.score + '</span>' +
      '</div>';
    }).join('');
  }

  function applySidebarFilter(){
    const sb = document.getElementById('rvSidebar');
    if (!sb) return;
    const items = sb.querySelectorAll('.rvItem');
    let visible = 0;
    for (const el of items){
      const lv = el.dataset.lv;
      const text = (el.dataset.text || '').toLowerCase();
      const lvOk = (_rvFilter === 'all' || _rvFilter === lv);
      const catOk = (_rvCategory === 'all' || _rvCategory === el.dataset.cat);
      const qOk = (!_rvQuery || text.includes(_rvQuery));
      el.classList.toggle('hide', !(lvOk && catOk && qOk));
      if (lvOk && catOk && qOk) visible++;
    }
    // 标题栏显示剩余条目
    sb.querySelector('#rvSub').textContent =
      REVIEW_MODULE_LABELS[_lastReviewModule] + ' · ' +
      (_rvFilter === 'all' ? visible + ' / ' : '') + _issues.length + ' 条';
  }

  function closeSidebar(){
    const sb = document.getElementById('rvSidebar');
    if (sb) sb.classList.add('hidden');
  }

  function renderSessionBar(){
    const sb = document.getElementById('rvSidebar');
    if (!sb) return;
    const info = sb.querySelector('#rvSessionInfo');
    const cmp = sb.querySelector('#rvCompareInfo');
    const btn = sb.querySelector('#rvSessionExport');
    const s = (window.CADReviewSession && window.CADReviewSession.getCurrent && window.CADReviewSession.getCurrent()) || _lastReviewSession;
    if (!info || !cmp || !btn) return;
    if (!s){
      info.textContent = '本次审查会话尚未保存';
      cmp.textContent = window.CADReviewSession ? '' : '会话模块未加载';
      btn.disabled = true;
      return;
    }
    btn.disabled = false;
    const hist = window.CADReviewSession.list ? window.CADReviewSession.list(s.drawingId) : [];
    info.textContent = '会话 ' + String(s.id).slice(-10) + ' · 第 ' + hist.length + ' 次审查 · 待处理 ' + s.summary.open + ' / 已修复 ' + s.summary.fixed + ' / 已关闭 ' + s.summary.closed;
    const c = s.comparison || {};
    cmp.textContent = c.previousSessionId
      ? ('对比上一版：新增 ' + (c.added || []).length + ' · 已修复 ' + (c.fixed || []).length + ' · 持续 ' + (c.persistent || []).length + ' · 重新检出 ' + (c.reopened || []).length)
      : '首次审查，已建立版本基线';
  }

  // 问题项增强（2026-12-10）：把「描述现象」变成「可执行整改建议」。
  // 纯本地规则映射，不调用 AI、不猜测设计意图；无匹配时给出保守的核对建议。
  function suggestFix(it){
    const s = ((it.title || '') + ' ' + (it.detail || '') + ' ' + (it.rule || '') + ' ' + (it.ruleId || '')).toLowerCase();
    if (/标题栏|title.?block|图名|图号/.test(s)) return '补全标题栏的图名、图号、材料、比例与签署信息；若模板不同，请在「字段」页确认识别结果。';
    if (/粗糙|ra[0-9]|surface/.test(s)) return '在技术要求或表面粗糙度符号中补充 Ra 要求，并确认与工艺能力匹配。';
    if (/公差|tolerance|配合/.test(s)) return '核对尺寸链，补齐关键尺寸的公差/配合标注，避免同一尺寸出现矛盾要求。';
    if (/材料|牌号|material/.test(s)) return '在标题栏或技术要求中明确材料牌号与状态（如 A6061-T6 / 45 钢调质）。';
    if (/孔间距|孔距|最小距/.test(s)) return '复核孔位尺寸，必要时增大孔间距或调整孔径，避免加工干涉。';
    if (/图层|颜色|线型|layer|color/.test(s)) return '按企业制图标准调整图层/线型/颜色，或确认该项属于允许的例外。';
    if (/尺寸|标注|dimension/.test(s)) return '检查标注是否完整、基准是否统一；补充缺失尺寸或删除重复标注。';
    if (/视图|投影|剖视|view/.test(s)) return '核对视图方向与剖切符号，按制图标准补充必要的投影/剖视表达。';
    return '对照适用制图标准核实该项；确认后补充图面说明，或标记为误报并填写原因。';
  }
  function confidenceLabel(it){
    const c = it.confidence;
    if (c == null) return '需人工确认';
    if (c >= 0.8) return '确定';
    if (c >= 0.6) return '存疑 · 建议复核';
    return '需人工确认';
  }

  function renderReport(issues){
    styleOnce();
    if (window.CADExperience) window.CADExperience.resetNav();
    _issues = issues;
    const cnt = { error: 0, warn: 0, info: 0 };
    for (const i of issues) cnt[i.level] = (cnt[i.level] || 0) + 1;
    const sb = ensureSidebar();
    sb.classList.remove('hidden');

    // 计数徽章
    sb.querySelector('#rvCntAll').textContent = issues.length;
    sb.querySelector('#rvCntE').textContent = cnt.error;
    sb.querySelector('#rvCntW').textContent = cnt.warn;
    sb.querySelector('#rvCntI').textContent = cnt.info;
    sb.querySelector('#rvTabCnt').textContent = issues.length;
    const designCount = issues.filter(i => i.category === 'design').length;
    const mfgCount = issues.filter(i => i.category === 'manufacturing').length;
    sb.querySelector('#rvCatAll').textContent = issues.length;
    sb.querySelector('#rvCatDesign').textContent = designCount;
    sb.querySelector('#rvCatMfg').textContent = mfgCount;
    // 统计面板（conic-gradient 饼图 + 级别徽章）
    sb.querySelector('#rvStatE').textContent = cnt.error;
    sb.querySelector('#rvStatW').textContent = cnt.warn;
    sb.querySelector('#rvStatI').textContent = cnt.info;
    sb.querySelector('#rvStatT').textContent = issues.length;
    if (issues.length > 0){
      const tot = issues.length;
      const degE = (cnt.error / tot) * 360;
      const degW = (cnt.warn / tot) * 360;
      const pieBg = `conic-gradient(#e5484d 0deg ${degE}deg, #f5a524 ${degE}deg ${degE+degW}deg, #3b9dff ${degE+degW}deg 360deg)`;
      sb.querySelector('#rvPie').style.background = pieBg;
      // 综合等级（0 错误 = A，≥1 错误 = B，≥3 = C）
      const grade = cnt.error === 0 ? (cnt.warn === 0 ? 'A' : 'B') : (cnt.error < 3 ? 'C' : 'D');
      sb.querySelector('#rvGrade').textContent = grade + ' 级（硬规则）';
      sb.querySelector('#rvGradeSub').textContent = cnt.error === 0
        ? (cnt.warn === 0 ? '✅ 无错误、无警告' : `⚠️ ${cnt.warn} 条警告待关注`)
        : `❌ ${cnt.error} 条错误、${cnt.warn} 条警告`;
    }else{
      sb.querySelector('#rvPie').style.background = 'conic-gradient(#30a46c 0deg 360deg)';
      sb.querySelector('#rvGrade').textContent = 'A 级';
      sb.querySelector('#rvGradeSub').textContent = '✅ 硬规则全部通过';
    }
    // 重置 tab 到硬规则 + 清空 AI 缓存
    if (_rvTab !== 'rules'){
      _rvTab = 'rules';
      sb.querySelectorAll('.rvTab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'rules'));
      sb.querySelector('#rvPaneRules').style.display = '';
      sb.querySelector('#rvPaneFields').style.display = 'none';
      sb.querySelector('#rvPaneAI').style.display = 'none';
    }
    _aiCached = null;
    // 重置搜索框
    const srch = sb.querySelector('#rvSearch');
    if (srch.value){ srch.value = ''; _rvQuery = ''; }
    // 重置折叠
    if (_rvCollapsed){ _rvCollapsed = false; sb.classList.remove('collapsed'); sb.querySelector('#rvCollapse').textContent = '▾'; }

    const ignoredCnt = sb.querySelector('#rvIgnoredCnt');
    if (ignoredCnt) ignoredCnt.textContent = _ignored.size;
    // 列表
    const list = sb.querySelector('#rvList');
    const DISP_STYLE = {
      open: { text: '待处理', cls: 'dispOpen' }, accepted: { text: '已接受', cls: 'dispAccepted' },
      fixed: { text: '已修复', cls: 'dispFixed' }, 'pending-verification': { text: '待复核', cls: 'dispPending' },
      verified: { text: '已复核', cls: 'dispVerified' }, closed: { text: '已关闭', cls: 'dispClosed' },
      ignored: { text: '误报', cls: 'dispIgnored' }, 'wont-fix': { text: '不处理', cls: 'dispWont' },
    };
    list.innerHTML = issues.length
      ? issues.map((it, i) => {
          const cat = it.category || 'design';
          const catLabel = REVIEW_CATEGORY_LABELS[cat] || REVIEW_CATEGORY_LABELS.design;
          const blob = (escapeHtml(it.title) + ' ' + escapeHtml(it.rule) + ' ' + escapeHtml(it.detail) + ' ' + catLabel).toLowerCase();
          const curDisp = it.disposition || 'open';
          const dispStyle = DISP_STYLE[curDisp] || DISP_STYLE.open;
          const ruleIdStr = it.ruleId ? '<span class="rvRuleId">[' + escapeHtml(it.ruleId) + ']</span>' : '';
          const confStr = confidenceLabel(it);
          const locStr = (it.viewLabel || it.viewId || it.frameLabel) ? ' · 位置:' + escapeHtml(it.viewLabel || it.viewId || it.frameLabel) : '';
          return '<div class="rvItem" data-rv="' + i + '" data-lv="' + it.level + '" data-cat="' + cat +
                 '" data-text="' + blob + '" data-disp="' + curDisp + '">' +
            '<span class="rvTag" style="background:' + COLOR[it.level] + '">' + LEVEL[it.level] + '</span>' +
            '<div class="rvItemBody"><div class="rvT">' + escapeHtml(it.title) +
              ' <span class="rvCatBadge ' + cat + '">' + catLabel + '</span>' +
              ' <span class="rvRule">' + ruleIdStr + ' ' + escapeHtml(it.rule) + '</span>' +
              (it.standardReference ? '<span class="rvStd">· ' + escapeHtml(it.standardReference) + '</span>' : '') +
              (it.dispositionReason ? '<span class="rvReas">· 误报:' + escapeHtml(it.dispositionReason) + '</span>' : '') +
              '</div>' +
              '<div class="rvD">' + escapeHtml(it.detail) + locStr + '</div>' +
              '<div class="rvFix">💡 建议：' + escapeHtml(suggestFix(it)) + '</div>' +
              '<div class="rvItemBar">' +
                '<select class="rvDispSel" data-disp="' + curDisp + '">' +
                '<option value="open"' + (curDisp==='open'?' selected':'') + '>待处理</option>' +
                '<option value="accepted"' + (curDisp==='accepted'?' selected':'') + '>已接受</option>' +
                '<option value="fixed"' + (curDisp==='fixed'?' selected':'') + '>已修复</option>' +
                '<option value="pending-verification"' + (curDisp==='pending-verification'?' selected':'') + '>待复核</option>' +
                '<option value="verified"' + (curDisp==='verified'?' selected':'') + '>已复核</option>' +
                '<option value="closed"' + (curDisp==='closed'?' selected':'') + '>已关闭</option>' +
                '<option value="ignored"' + (curDisp==='ignored'?' selected':'') + '>误报</option>' +
                '<option value="wont-fix"' + (curDisp==='wont-fix'?' selected':'') + '>不处理</option>' +
                '</select>' +
                '<span class="rvConf" title="规则判定确定性">' + confStr + '</span>' +
                '<button class="rvIgnore" data-ignore="' + i + '" title="忽略此类问题（需选择原因）">选原因忽略</button>' +
              '</div>' +
              '<div class="rvQuick">' +
                '<button data-quick="ignored" title="确认误报">误报</button>' +
                '<button data-quick="accepted" title="接受风险">接受风险</button>' +
                '<button data-quick="pending-verification" title="标记待复核">待复核</button>' +
                '<button data-quick="closed" title="关闭">关闭</button>' +
              '</div></div>' +
          '</div>';
        }).join('')
      : '<div class="rvNone">✅ 未发现规则问题。<br>共审查 ' + Object.keys((window.CADReview && window.CADReview._rules) || {}).length + ' 条硬规则。' + (_ignored.size ? '<br>另有 ' + _ignored.size + ' 类问题已被忽略。' : '') + '</div>';

    // 忽略误报：触发 5 原因弹窗（阶段 2 误报反馈闭环）
    list.querySelectorAll('.rvIgnore').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const it = _issues[+btn.dataset.ignore];
        if (!it) return;
        // 自动化测试（Playwright webdriver 环境）跳过弹窗，直接用默认原因「其他」
        const isHeadless = (typeof navigator !== 'undefined' && navigator.webdriver) ||
                           (typeof window !== 'undefined' && window.Cypress);
        if (isHeadless){
          setDisposition(it.issueId, 'ignored', '其他', '自动化测试快速忽略');
          _ignored.add(issueKey(it)); saveIgnored();
          rerunCurrentModule();
          return;
        }
        promptIgnoreReason((reasonId, note) => {
          const reasonObj = IGNORE_REASONS.find(r => r.id === reasonId);
          const reasonLabel = reasonObj ? reasonObj.label : reasonId;
          setDisposition(it.issueId, 'ignored', reasonLabel, note);
          it.disposition = 'ignored';
          it.dispositionReason = reasonLabel;
          it.dispositionNote = note;
          _ignored.add(issueKey(it)); saveIgnored();
          toast('已标记为误报：' + reasonLabel);
          rerunCurrentModule();
        });
      });
    });
    // disposition 状态下拉：快速切换
    list.querySelectorAll('.rvDispSel').forEach(sel => {
      sel.addEventListener('change', e => {
        e.stopPropagation();
        const it = _issues[+sel.closest('.rvItem').dataset.rv];
        if (!it) return;
        const next = sel.value;
        setDisposition(it.issueId, next);
        it.disposition = next;
        renderSessionBar();
        toast('已更新为 ' + DISP_LABEL[next]);
      });
    });
    // 快捷状态按钮：误报 / 接受风险 / 待复核 / 关闭（不触发条目定位）
    list.querySelectorAll('.rvQuick button').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const row = btn.closest('.rvItem'); if (!row) return;
        const it = _issues[+row.dataset.rv]; if (!it) return;
        const next = btn.dataset.quick;
        setDisposition(it.issueId, next, next === 'ignored' ? '用户标记误报' : '', '快捷标记');
        it.disposition = next;
        if (next === 'ignored'){
          it.dispositionReason = '用户标记误报';
          _ignored.add(issueKey(it)); saveIgnored();
        }
        row.dataset.disp = next;
        const sel = row.querySelector('.rvDispSel'); if (sel) sel.value = next;
        renderSessionBar();
        toast('已标记：' + (DISP_LABEL[next] || next));
      });
    });
    // 条目点击 → 定位 + 不关闭侧栏
    list.querySelectorAll('.rvItem').forEach(el => {
      el.addEventListener('click', ev => {
        if (ev.target.closest('select') || ev.target.closest('button')) return;  // 按钮/下拉不触发定位
        const it = _issues[+el.dataset.rv];
        if (!it) return;
        el.classList.add('rvRead');
        if (!it.ent){ alert('该问题没有对应的图元位置（属整图级检查）。'); return; }
        if (!focusEnt(it.ent)) alert('未能定位到该图元。');
      });
    });

    // 导出/标记按钮（保留原 id）
    const bHtml = sb.querySelector('#rvExpHtml');
    if (bHtml) bHtml.onclick = (e) => { e.stopPropagation(); exportHTML(); };
    const bCsv = sb.querySelector('#rvExpCsv');
    if (bCsv) bCsv.onclick = (e) => { e.stopPropagation(); exportCSV(); };
    const bMd = sb.querySelector('#rvExpMd');
    if (bMd) bMd.onclick = (e) => { e.stopPropagation(); exportMD(); };
    const bMerged = sb.querySelector('#rvExpMerged');
    if (bMerged) bMerged.onclick = (e) => { e.stopPropagation(); exportMergedHTML(); };
    const bAsm = sb.querySelector('#rvExpAsm');
    if (bAsm) bAsm.onclick = (e) => { e.stopPropagation(); exportAssessmentJSON(); };
    const bSession = sb.querySelector('#rvSessionExport');
    if (bSession) bSession.onclick = (e) => { e.stopPropagation(); exportSessionJSON(); };
    const bMark = sb.querySelector('#rvMarkBtn');
    if (bMark) bMark.onclick = (e) => {
      e.stopPropagation();
      const on = toggleMarks();
      bMark.textContent = on ? '关闭图面标记' : '标记到图面';
    };

    // 重新应用筛选（刚渲染完）
    applySidebarFilter();

    // 阶段 3：渲染结构化字段 pane
    renderSessionBar();
    renderStructuredFields(issues);
  }

  // ---------- 阶段 3：结构化字段渲染 ----------
  function renderStructuredFields(issues){
    const sb = document.getElementById('rvSidebar');
    if (!sb) return;
    const S = window.CADStructured;
    if (!S){
      sb.querySelector('#rvFieldTitle').innerHTML = '<div class="rvFieldNone">ai/title-block-extractor.js 未加载</div>';
      sb.querySelector('#rvFieldProcess').innerHTML = '<div class="rvFieldNone">请检查构建配置</div>';
      sb.querySelector('#rvFieldCnt').textContent = '0';
      return;
    }
    const fields = _structured || {};
    const allFields = S.STRUCTURED_FIELDS;

    // 按分组渲染
    const titleGroup = allFields.filter(f => f.group === 'title');
    const procGroup = allFields.filter(f => f.group === 'process');

    let renderedCount = 0;

    const renderGroup = (fieldDefs, containerId) => {
      const c = sb.querySelector('#' + containerId);
      if (!c) return;
      const rows = [];
      for (const fd of fieldDefs){
        const entries = fields[fd.key];
        if (!entries || !entries.length) continue;
        const e = entries[0];
        const confPct = Math.round((e.confidence || 0) * 100);
        const confClass = confPct >= 70 ? 'confHigh' : (confPct >= 50 ? 'confMid' : 'confLow');
        const confLabel = confPct >= 70 ? '高置信' : (confPct >= 50 ? '中置信' : '低置信');
        const srcClass = e.source === 'attrib' ? 'srcAttrib' :
                         e.source === 'label-adjacent' ? 'srcAdj' :
                         e.source === 'regex' ? 'srcRegex' : 'srcUnknown';
        const srcLabel = e.source === 'attrib' ? '属性块值' :
                         e.source === 'label-adjacent' ? '标签邻域' :
                         e.source === 'regex' ? '全文正则' : '未知';
        rows.push(
          '<div class="rvFieldRow ' + confClass + '" data-key="' + fd.key + '">' +
            '<div class="rvFieldLabel">' + S.escapeHtml(fd.label) + '</div>' +
            '<div class="rvFieldVal">' + S.escapeHtml(e.value) + '</div>' +
            '<div class="rvFieldMeta">' +
              '<span class="rvFieldConf ' + confClass + '">' + confLabel + ' ' + confPct + '%</span>' +
              '<span class="rvFieldSrc ' + srcClass + '">' + srcLabel + '</span>' +
              (e.bbox ? '<button class="rvFieldJump" title="定位到图面原文">📍</button>' : '') +
            '</div>' +
          '</div>'
        );
        renderedCount++;
      }
      // 空状态
      if (!rows.length){
        rows.push('<div class="rvFieldNone">未识别到该组字段（标题栏模板可能不同，请确认）</div>');
      }
      c.innerHTML = rows.join('');

      // 定位按钮
      c.querySelectorAll('.rvFieldJump').forEach(btn => {
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          const key = btn.closest('.rvFieldRow').dataset.key;
          const entries = fields[key];
          if (entries && entries[0] && entries[0].ent){
            if (typeof focusEnt === 'function' && focusEnt(entries[0].ent)){
              toast('已定位到图面原文');
            } else {
              toast('未能定位到该字段图元');
            }
          } else {
            toast('该字段无关联图元');
          }
        });
      });
    };

    renderGroup(titleGroup, 'rvFieldTitle');

    // process 组：标题栏字段 + 技术要求分条
    const procRows = [];
    for (const fd of procGroup){
      const entries = fields[fd.key];
      if (entries && entries.length){
        const e = entries[0];
        const confPct = Math.round((e.confidence || 0) * 100);
        const confClass = confPct >= 70 ? 'confHigh' : (confPct >= 50 ? 'confMid' : 'confLow');
        const confLabel = confPct >= 70 ? '高置信' : (confPct >= 50 ? '中置信' : '低置信');
        procRows.push(
          '<div class="rvFieldRow ' + confClass + '">' +
            '<div class="rvFieldLabel">' + S.escapeHtml(fd.label) + '</div>' +
            '<div class="rvFieldVal">' + S.escapeHtml(e.value) + '</div>' +
            '<div class="rvFieldMeta"><span class="rvFieldConf ' + confClass + '">' + confLabel + '</span></div>' +
          '</div>'
        );
        renderedCount++;
      }
    }
    // 技术要求分条
    if (_techReq && _techReq.items && _techReq.items.length){
      procRows.push(
        '<div class="rvTechReqTitle">📋 技术要求条目 (' + _techReq.items.length + ' 条)</div>'
      );
      for (const item of _techReq.items){
        procRows.push(
          '<div class="rvTechReqItem">' +
            '<span class="rvTechReqNo">' + S.escapeHtml(item.no || '') + '.</span>' +
            '<span>' + S.escapeHtml(item.content) + '</span>' +
          '</div>'
        );
      }
      renderedCount += _techReq.items.length;
    }
    if (!procRows.length){
      procRows.push('<div class="rvFieldNone">未识别到工程信息或技术要求</div>');
    }
    sb.querySelector('#rvFieldProcess').innerHTML = procRows.join('');

    // 计数
    sb.querySelector('#rvFieldCnt').textContent = renderedCount;

    // 冲突检测：结构化字段值 vs 硬规则 issue 标题（如 material 字段值 vs 规则命中的材料值）
    const conflicts = detectFieldConflicts(_structured, issues);
    const conflictBox = sb.querySelector('#rvFieldConflict');
    if (conflicts.length){
      conflictBox.style.display = '';
      conflictBox.innerHTML =
        '<div class="rvFieldConflictTitle">⚠️ 字段-规则冲突（需人工裁决）</div>' +
        conflicts.map(c =>
          '<div class="rvFieldConflictRow">' +
            '<b>[' + S.escapeHtml(c.fieldLabel) + ']</b> ' + S.escapeHtml(c.fieldValue) +
            ' ↔ 规则 <b>' + S.escapeHtml(c.issueRule) + '</b> 判定：' + S.escapeHtml(c.issueTitle) +
          '</div>'
        ).join('');
    } else {
      conflictBox.style.display = 'none';
    }
  }

  // 阶段 3：字段-规则冲突检测
  function detectFieldConflicts(structured, issues){
    if (!structured || !issues) return [];
    const S = window.CADStructured;
    if (!S) return [];
    const conflicts = [];
    // 材料：字段值 vs 规则的材料牌号错误（字段提取到有效值，但规则说无法识别 → 冲突）
    const matFields = structured.material;
    if (matFields && matFields[0]){
      const matVal = String(matFields[0].value).trim();
      const matConf = matFields[0].confidence || 0;
      for (const it of issues){
        if (it.rule !== '材料') continue;
        const isUnrecognizable = /未识别为已知材料牌号/.test(it.title || '') ||
                                 /未识别为已知材料牌号/.test(it.detail || '');
        if (isUnrecognizable && matConf >= 0.7){
          conflicts.push({
            fieldLabel: '材料牌号', fieldValue: matVal,
            issueRule: it.rule, issueTitle: it.title,
            reason: '结构化抽取认为材料为 "' + matVal + '"（置信度 ≥70%），但规则未能识别该牌号，可能是企业自定义牌号或规则词库未收录',
          });
        }
      }
    }
    // 比例：字段值 vs 规则的比例不一致
    const scaleFields = structured.scale;
    if (scaleFields && scaleFields[0]){
      const scaleVal = String(scaleFields[0].value).trim();
      const scaleConf = scaleFields[0].confidence || 0;
      for (const it of issues){
        if (it.rule !== '比例') continue;
        if (/非标准比例|比例标记|比例值/.test(it.title || '') && scaleConf >= 0.7){
          conflicts.push({
            fieldLabel: '比例', fieldValue: scaleVal,
            issueRule: it.rule, issueTitle: it.title,
            reason: '结构化抽取认为比例为 "' + scaleVal + '"，但规则判定存在比例问题，请人工核对',
          });
        }
      }
    }
    return conflicts;
  }

  // ==================== 第二阶段：制造上下文 / 难度模型 / 相对成本 ====================
  // 铁则：工艺必选门禁在 UI 与 run 入口双重生效；未确认时不产生任何工艺规则/评分/成本结论。
  const rvEl = (id) => document.getElementById(id);
  const mfgMod = () => window.CADManufacturingContext || null;
  const diffMod = () => window.CADReviewDifficulty || null;
  const econMod = () => window.CADReviewEconomics || null;

  function fillMfgForm(){
    const C = mfgMod(); if (!C) return;
    const c = C.load();
    const set = (id, v) => { const e = rvEl(id); if (e) e.value = (v == null ? '' : v); };
    set('rvCtxProcess', c.process);
    set('rvCtxMaterial', c.material);
    set('rvCtxBatch', c.batchSize);
    set('rvCtxBlank', c.blankForm);
    set('rvCtxStock', c.stockSpec);
    set('rvCtxTol', c.toleranceGrade);
    set('rvCtxFinish', c.surfaceFinish);
    set('rvCtxSurface', c.surfaceTreatment);
    set('rvCtxHeat', c.heatTreatment);
    set('rvCtxCap', c.capabilityProfileId);
    const r = c.costParams || {};
    set('rvCtxRateMaterial', r.materialUnitPrice);
    set('rvCtxRateHour', r.hourlyRate);
    set('rvCtxRateSetup', r.setupFee);
    set('rvCtxRateTooling', r.toolingFee);
  }
  function readMfgForm(){
    const val = (id) => { const e = rvEl(id); return e ? String(e.value || '') : ''; };
    const numOrNull = (id) => { const s = val(id).trim(); return s === '' ? null : Number(s); };
    return {
      process: val('rvCtxProcess'), material: val('rvCtxMaterial'), batchSize: val('rvCtxBatch'),
      blankForm: val('rvCtxBlank'), stockSpec: val('rvCtxStock'), toleranceGrade: val('rvCtxTol'),
      surfaceFinish: val('rvCtxFinish'), surfaceTreatment: val('rvCtxSurface'), heatTreatment: val('rvCtxHeat'),
      capabilityProfileId: val('rvCtxCap'),
      costParams: {
        materialUnitPrice: numOrNull('rvCtxRateMaterial'), hourlyRate: numOrNull('rvCtxRateHour'),
        setupFee: numOrNull('rvCtxRateSetup'), toolingFee: numOrNull('rvCtxRateTooling'),
      },
    };
  }
  function renderMfgBar(){
    const e = rvEl('rvMfgSummary'); if (!e) return;
    const C = mfgMod();
    const ctx = C ? C.load() : null;
    e.textContent = C ? C.summary(ctx) : '制造上下文模块未加载';
    e.style.color = (C && C.validate(ctx).valid) ? '' : '#f0b74d';
  }
  function showMfgGate(msg, openForm){
    const g = rvEl('rvMfgGate');
    if (g){ g.textContent = msg || '请先确认加工方式'; g.style.display = 'block'; }
    if (openForm){ const f = rvEl('rvMfgForm'); if (f){ f.style.display = 'block'; fillMfgForm(); } }
  }
  function hideMfgGate(){
    const g = rvEl('rvMfgGate'); if (g) g.style.display = 'none';
    // 确认上下文并成功进入审查后收起向导，避免一直占据侧栏空间
    const f = rvEl('rvMfgForm'); if (f && f.style.display === 'block') f.style.display = 'none';
  }

  // 可加工性审查唯一 UI 入口：未确认上下文时只提示，不运行规则、不评分、不写会话
  function runManufacturing(){
    // 主页/3D 入口可能冷启动调用：侧栏懒创建且 .hidden 是 transform:translateX(100%)，
    // 必须先注入样式、建好节点并解除 hidden，否则工艺门禁提示与向导在屏幕外。
    styleOnce();
    const sb = ensureSidebar();
    if (sb) sb.classList.remove('hidden');
    const C = mfgMod();
    const ctx = C ? C.load() : null;
    const v = C ? C.validate(ctx) : { valid: false, message: '请先确认加工方式（制造上下文模块未加载）' };
    if (!v.valid){
      _lastAssessment = null;
      showMfgGate(v.message, true);
      renderAssessment();
      return null;
    }
    hideMfgGate();
    return run({ module: 'manufacturability', mfgContext: ctx });
  }

  function rerunCurrentModule(){
    if (_lastReviewModule === 'manufacturability') return runManufacturing();
    if (_lastReviewModule === 'drawing-standard') return run({ module: 'drawing-standard' });
    return run();
  }

  // 图纸证据：只读 state.model / 3D curSrcs / 规则结果 / 已抽取文本，全部为可序列化的确定值
  function collectMfgEvidence(texts, issues, dims){
    const model = state.model || {};
    const ents = model.entities || [];
    let meshCount = 0, triCount = 0, brepFaceCount = 0;
    const c3d = window.CAD3D;
    if (c3d && c3d.isActive && c3d.isActive() && c3d.getMeshSrcs){
      const srcs = c3d.getMeshSrcs() || [];
      meshCount = srcs.length;
      for (const s of srcs){
        const pos = s && s.attributes && s.attributes.position && s.attributes.position.array;
        const idx = s && s.index && s.index.array;
        if (idx && idx.length) triCount += Math.floor(idx.length / 3);
        else if (pos && pos.length) triCount += Math.floor(pos.length / 9);
        if (s && Array.isArray(s.brep_faces)) brepFaceCount += s.brep_faces.length;
      }
    }
    const ev = {
      entityCount: ents.length, dimCount: (dims || []).length, textCount: (texts || []).length,
      holeCount: 0, loopCount: _geoStat ? (Number(_geoStat.loops) || 0) : 0,
      layerCount: Object.keys(model.layers || {}).length,
      meshCount, triCount, brepFaceCount,
      toleranceMentions: 0, geoTagCount: 0, datumCount: 0, tightTolHits: 0,
      minRa: null, itGrade: null, materialHint: '', surfaceHint: '', heatHint: '',
      riskHits: { deepHole: 0, thinWall: 0, sharpCorner: 0, undercut: 0, smallHole: 0, overhang: 0 },
      issueCount: (issues || []).length, mfgIssueCount: 0,
    };
    const RISK_WORDS = [
      ['deepHole', /深孔|深腔/], ['thinWall', /薄壁/], ['sharpCorner', /尖角|清角|圆角/],
      ['undercut', /倒扣|拔模/], ['smallHole', /小孔|最小孔/], ['overhang', /悬垂|支撑/],
    ];
    for (const it of (issues || [])){
      const s = String((it && it.rule) || '') + ' ' + String((it && it.title) || '');
      if (reviewCategory(it) === 'manufacturing') ev.mfgIssueCount++;
      for (const [k, re] of RISK_WORDS) if (re.test(s)) ev.riskHits[k]++;
      if (/IT[5-6]|高精度|精密|紧公差/.test(s)) ev.tightTolHits++;
    }
    for (const t of (texts || [])){
      const s = String((t && t.text) || '');
      if (!s) continue;
      if (/孔|H\d|Ø|%%c|φ/i.test(s) && /[0-9]/.test(s)) ev.holeCount++;
      if (/±|公差|IT\d{1,2}|[Hh]\d{1,2}\//.test(s)) ev.toleranceMentions++;
      if (/[⌖∥⊥◎⌯∠⏥]|形位|同轴|垂直度|平面度/.test(s)) ev.geoTagCount++;
      if (/基准|DATUM|[A-Z]-?DATUM/i.test(s)) ev.datumCount++;
      const ra = /Ra\s*([0-9]+(?:\.[0-9]+)?)/i.exec(s);
      if (ra){ const v = Number(ra[1]); if (Number.isFinite(v) && (ev.minRa == null || v < ev.minRa)) ev.minRa = v; }
      const it = /IT([0-9]{1,2})/i.exec(s);
      if (it){ const v = Number(it[1]); if (Number.isFinite(v) && (ev.itGrade == null || v < ev.itGrade)) ev.itGrade = v; }
      if (!ev.materialHint && /材料|材质|MATERIAL/i.test(s)) ev.materialHint = s.slice(0, 60);
      if (!ev.surfaceHint && /表面处理|镀|氧化|喷涂|粗糙度/.test(s)) ev.surfaceHint = s.slice(0, 60);
      if (!ev.heatHint && /热处理|调质|淬火|退火|时效|T6/.test(s)) ev.heatHint = s.slice(0, 60);
    }
    if (_structured && _structured.material && _structured.material[0] && _structured.material[0].value){
      ev.materialHint = String(_structured.material[0].value).slice(0, 60);
    }
    return ev;
  }

  function assessManufacturing(ctx, texts, issues, dims){
    const C = mfgMod(), D = diffMod(), E = econMod();
    if (!C || !D || !E) return null;
    const safeCtx = C.normalize(ctx);
    const evidence = collectMfgEvidence(texts, issues, dims);
    const difficulty = D.evaluate(safeCtx, evidence);
    const economics = E.evaluate(safeCtx, difficulty, evidence);
    return {
      contextVersion: C.VERSION, context: C.snapshot(safeCtx), evidence,
      difficulty, economics, processScope: [safeCtx.process], summary: C.summary(safeCtx),
    };
  }

  function renderAssessment(){
    const box = rvEl('rvAssessment'); if (!box) return;
    const a = _lastAssessment;
    if (!a){ box.style.display = 'none'; box.innerHTML = ''; return; }
    const d = a.difficulty, e = a.economics;
    box.style.display = 'block';
    let h = '<div class="rvAsmHead">' +
      '<span class="rvAsmLevel">' + (d.scorable ? d.level + ' · ' + escapeHtml(d.levelLabel) : '暂不可评分') + '</span>' +
      (d.scorable ? '<span class="rvAsmScore">' + d.score + '/100</span>' : '') +
      '<span class="rvAsmTag">置信度 ' + Math.round(d.confidence * 100) + '%</span>' +
      (e.scorable ? '<span class="rvAsmTag">相对成本 ' + e.relativeIndex + '/100 · ' + escapeHtml(e.rangeLabel) + '</span>'
                  : '<span class="rvAsmTag">成本暂不可评估</span>') +
      '</div>';
    h += '<div class="rvAsmSec">制造上下文</div><div class="rvAsmRow"><span>' + escapeHtml(a.summary) + '</span></div>';
    if (!d.scorable) h += '<div class="rvAsmMiss">' + escapeHtml(d.reason) + '</div>';
    h += '<div class="rvAsmSec">难度维度（权重 / 风险 / 证据）</div>';
    for (const dim of d.dimensions){
      h += '<div class="rvAsmRow"><span>' + escapeHtml(dim.label) + ' · ' + Math.round(dim.weight * 100) + '%</span>' +
           '<span>' + (dim.hasData ? Math.round(dim.risk * 100) + '%' : '数据不完整') + '</span></div>';
      if (dim.hasData){
        h += '<div class="rvAsmBar"><i style="width:' + Math.round(dim.risk * 100) + '%"></i></div>' +
             '<div class="rvAsmNote">' + escapeHtml(dim.evidence.join('；')) + '</div>';
      }
    }
    if (d.missingInputs.length) h += '<div class="rvAsmMiss">缺失信息：' + escapeHtml(d.missingInputs.join('；')) + '</div>';
    if (d.suggestions.length) h += '<div class="rvAsmNote">降低难度建议：' + escapeHtml(d.suggestions.join('；')) + '</div>';
    if (e.scorable){
      h += '<div class="rvAsmSec">相对成本指数（估算，非报价）</div>';
      for (const b of e.breakdown) h += '<div class="rvAsmRow"><span>' + escapeHtml(b.label) + '</span><span>' + b.percent + '%</span></div>';
      h += '<div class="rvAsmNote">主要驱动：' + escapeHtml(e.drivers.map(x => x.label + ' ' + x.percent + '%').join('、')) + '</div>';
      h += '<div class="rvAsmNote">降本敏感项：' + escapeHtml(e.costReduction.join('；')) + '</div>';
    }
    h += '<div class="rvAsmNote">' + escapeHtml(e.disclaimer) + ' ' + escapeHtml(e.quoteReadiness) +
         '（难度模型 v' + escapeHtml(d.modelVersion) + ' / 成本模型 v' + escapeHtml(e.modelVersion) + '）</div>';
    if (e.missingInputs.length) h += '<div class="rvAsmMiss">未录入：' + escapeHtml(e.missingInputs.join('、')) + '（不影响相对指数，但不能报价）</div>';
    box.innerHTML = h;
  }

  // 报告中的可加工性评估段落（buildReportHTML 的第 4 参，缺省时不出现）
  function assessmentHTML(a){
    if (!a) return '';
    const d = a.difficulty, e = a.economics;
    let h = '<h2 class="catHeader manufacturing">可加工性评估 · 难度与相对成本</h2>';
    h += '<div class="meta">制造上下文：' + escapeHtml(a.summary) +
         '　｜　难度模型 v' + escapeHtml(d.modelVersion) + '　｜　成本模型 v' + escapeHtml(e.modelVersion) +
         '　｜　置信度 ' + Math.round(d.confidence * 100) + '%</div>';
    if (!d.scorable){
      h += '<div class="none">' + escapeHtml(d.reason) + '。成本结论同步暂停，缺失项不按低风险处理。</div>';
      return h;
    }
    h += '<div class="sum"><span class="badge cat-mfg">难度 ' + escapeHtml(d.level + ' ' + d.levelLabel) + '</span>' +
         '<span class="badge info">难度分 ' + d.score + '/100</span>' +
         (e.scorable ? '<span class="badge warn">相对成本指数 ' + e.relativeIndex + '/100（' + escapeHtml(e.rangeLabel) + '）</span>' : '') +
         '</div>';
    h += '<h3>难度维度（权重 / 风险 / 证据）</h3><table><thead><tr><th>维度</th><th style="width:60px">权重</th>' +
         '<th style="width:60px">风险</th><th>证据 / 缺失</th></tr></thead><tbody>';
    for (const dim of d.dimensions){
      h += '<tr><td>' + escapeHtml(dim.label) + '</td><td>' + Math.round(dim.weight * 100) + '%</td>' +
           '<td>' + (dim.hasData ? Math.round(dim.risk * 100) + '%' : '—') + '</td><td>' +
           escapeHtml(dim.hasData ? dim.evidence.join('；') : dim.missing) + '</td></tr>';
    }
    h += '</tbody></table>';
    if (e.scorable){
      h += '<h3>成本构成占比（相对指数，估算）</h3><table><thead><tr><th>构成</th><th style="width:70px">占比</th></tr></thead><tbody>';
      for (const b of e.breakdown) h += '<tr><td>' + escapeHtml(b.label) + '</td><td>' + b.percent + '%</td></tr>';
      h += '</tbody></table>';
      h += '<h3>主要成本驱动与降本敏感项</h3><div class="d">驱动：' +
           escapeHtml(e.drivers.map(x => x.label + ' ' + x.percent + '%').join('、')) + '</div>' +
           '<div class="d">降本建议：' + escapeHtml(e.costReduction.join('；')) + '</div>';
    }
    h += '<div class="d"><b>' + escapeHtml(e.disclaimer) + '</b> ' + escapeHtml(e.quoteReadiness) +
         '；输入参数快照已随审查会话保存（成本模型 v' + escapeHtml(e.modelVersion) + '）。</div>';
    return h;
  }

  function exportAssessmentJSON(){
    if (!_lastAssessment){ alert('请先运行可加工性审查'); return null; }
    const txt = JSON.stringify(_lastAssessment, null, 2);
    download(baseName() + '_可加工性评估_' + stamp(new Date()) + '.json', txt, 'application/json;charset=utf-8');
    return txt;
  }

  // ---------- 入口 ----------
  // 不传 module（或传 DOM 事件）时保持原有全量行为；传模块时只输出该模块结果。
  function run(options){
    const opts = (options && typeof options === 'object' && !(typeof Event !== 'undefined' && options instanceof Event)) ? options : {};
    const mod = REVIEW_MODULE_LABELS[opts.module] ? opts.module : 'all';
    // 第二阶段：工艺必选门禁（UI 与 run 入口双重生效）
    let mfgContext = null;
    let activeProcesses = selectedProcesses;
    if (mod === 'manufacturability'){
      const C = mfgMod();
      const ctx = opts.mfgContext || (C ? C.load() : null);
      const v = C ? C.validate(ctx) : { valid: false, message: '请先确认加工方式（制造上下文模块未加载）' };
      if (!v.valid){
        _lastAssessment = null;
        styleOnce();
        const gateSb = ensureSidebar();
        if (gateSb) gateSb.classList.remove('hidden');
        showMfgGate(v.message, true);
        renderAssessment();
        return null;   // 不运行规则、不评分、不写会话
      }
      mfgContext = C.normalize(ctx);
      activeProcesses = [mfgContext.process];   // 只执行用户确认工艺的规则，不自动猜测/扩范围
      hideMfgGate();
    }
    const is2D = state.model && state.model.entities && state.model.entities.length;
    const c3d = window.CAD3D;
    const is3D = !!(c3d && c3d.isActive && c3d.isActive());
    if (!is2D && !is3D){
      alert('请先打开一张 2D 图纸或 3D 模型。');
      return null;
    }
    let issues = [];
    let texts = [];
    let dims = [];
    try{
      if (is2D){
        activeLayout = window.CADReviewLayout ? window.CADReviewLayout.build(state.model) : null;
        dims = collectDims(state.model);
        texts = collectTexts(state.model);
        issues = [].concat(
          // ── 第一组：设计规范规则（DESIGN）─────────────────────────
          ruleDuplicateDims(dims),
          ruleDimChains(dims),
          ruleMissingTolerance(dims, texts),
          ruleDimValueMatch(dims),
          ruleRoughness(dims, texts, state.model),
          ruleMaterial(texts),
          ruleTitleBlock(texts),
          ruleDatumRefs(state.model),
          ruleTechReq(texts),
          ruleScale(texts),
          ruleProcessMatch(texts),
          rulePrecisionRoughness(dims, texts),
          ruleHoleMachining(texts),
          ruleSharpCorners(state.model, texts),
          ruleThreadMinor(texts),
          ruleChamferNote(texts),
          ruleWeldNote(texts),
          ruleCounterboreDepth(texts),
          ruleFitNote(texts),
          ruleCenterHole(texts),
          ruleGeoTolerance(texts, state.model),
          ruleLayerNaming(state.model),
          ruleGeoTolBasis(texts, state.model),
          ruleThreadPitch(texts),
          ruleDuplicateNote(texts),
          ruleWeldK(texts),
          ruleSectionMarks(texts, state.model),
          ruleTolZero(texts, state.model),
          ruleFitDetached(texts),
          ruleDimLayerColor(texts, state.model),
          ruleDatumCaseInconsistent(texts, state.model),
          ruleSmallHole(texts, state.model),
          ruleHoleSpacing(texts, state.model),
          ruleMinEdgeDistance(texts, state.model),
          ruleCountersinkAngle(texts),
          ruleThreadClearance(texts, state.model),
          ruleLaserSharpCorner(texts, state.model),
          ruleThinWallStamping(texts, state.model),
          ruleMinArcRadius(texts, state.model),
          ruleThreadOversizeHole(texts, state.model),
          ruleHoleArrayUneven(texts, state.model),
          // ── 第三组：制造可行性 — 2D 文本（MFG-2D） ──────────────────
          rulePrintMinHole(texts, state.model),
          ruleLaserOpenLoop(texts, state.model),
          ruleZeroAreaLoop(texts, state.model),
          ruleSheetHoleToBend(texts, state.model),
          ruleCncMinFeature(texts),
          rulePrintMinFeature2D(texts)
        );
      }
      if (is3D){
        const srcs = c3d.getMeshSrcs ? c3d.getMeshSrcs() : null;
        if (srcs && srcs.length){
          issues = issues.concat(
            // ── 第二组：制造可行性 — 3D mesh（MFG-3D） ──────────────────
            ruleFdmOverhang(srcs),
            ruleSharpInteriorCorner(srcs),
            ruleThinWall3D(srcs),
            // text-to-cad / FreeCAD DFM 3D 规则翻译（MIT / LGPL-2.1）
            ruleMoldZeroDraft(srcs, texts),
            rulePrintMinWall(srcs, texts),
            rulePrintOverhang(srcs, texts),
            ruleCncSharpCorner(srcs, texts),
            ruleCncDeepHole3D(srcs, texts),
            // FreeCAD DFM 第二批（LGPL-2.1）
            rulePrintBridgeSpan(srcs, texts),
            ruleCncSharpExternal(srcs, texts),
            ruleMoldUndercut(srcs, texts),
            rulePrintBedContact(srcs, texts),
            ruleMoldStepWall(srcs, texts),
            ruleMoldPinFillet(srcs, texts),
            rulePrintCusp(srcs, texts),
            rulePrintSupportRatio(srcs, texts),
            // FreeCAD DFM 第三批 + 通用制造 DFM
            ruleMoldBossWallRatio(srcs, texts),
            ruleCncDeepCavity(srcs, texts),
            rulePrintOverhangArea(srcs, texts),
            ruleMoldUniformity(srcs, texts),
            rulePrintThinFeature(srcs, texts),
            ruleCncThinWall3D(srcs, texts),
            ruleMoldHoleProximity(srcs, texts)
          );
        }
      }
      issues = filterIssuesByProcess(issues, activeProcesses);
      issues = issues.filter(it => !_ignored.has(issueKey(it)));
      // 统一补齐所有字段：category / ruleId / severity / confidence / disposition / issueId
      enrichIssues(issues);
      _allIssuesCache = issues.slice();   // 分流前缓存全量，供合并报告使用
      if (mod !== 'all') issues = filterIssuesByModule(issues, mod);
      const order = { error: 0, warn: 1, info: 2 };
      issues.sort((a, b) => (order[a.level] - order[b.level]) || (a._seq - b._seq));
      numberIssues(issues);
    }catch(e){
      issues = [{ level: 'error', rule: '内部错误', title: '审查过程出错',
                  detail: String(e && e.message || e), ent: null }];
    }
    _hasRun = true;
    // 阶段 3：结构化字段抽取（标题栏 + 技术要求）
    _structured = null;
    _techReq = null;
    if (typeof window !== 'undefined' && window.CADStructured){
      try {
        _structured = window.CADStructured.extractStructuredFields(texts);
        _techReq = window.CADStructured.extractTechReqSections(texts);
      } catch(e){ console.warn('[CADReview] 结构化抽取失败:', e.message); }
    }
    _lastReviewModule = mod;
    _lastAssessment = (mod === 'manufacturability' && mfgContext)
      ? assessManufacturing(mfgContext, texts, issues, dims) : null;
    _lastReviewSession = recordReviewSession(issues, mod, _lastAssessment, activeProcesses);
    renderReport(issues);
    renderAssessment();
    _lastKey = '';          // 审查结果变化，下一帧强制重绘标记
    return issues;
  }

  // 主页面双入口：两个模块各自直接运行，不再提供全量「审图」按钮。
  function injectButton(){
    if (document.getElementById('btnReviewStandard') || document.getElementById('btnReviewMfg')) return;
    const bar = document.getElementById('toolbar');
    if (!bar) return;
    const grp = document.createElement('div');
    // rvGrp 标记类：shell CSS 在 ≤720px 时用 flex order 把本组前移到工具栏最前（menuBtn 之后），
    // 避免审查入口在移动端横向滚动工具栏里被挤出可视区（可发现性修复，2026-11-14）。
    grp.className = 'grp rvGrp';
    const defs = [
      { id: 'btnReviewStandard', text: '📐 图纸规范性审查',
        title: '图纸规范性审查：检查图纸表达、标注完整性与制图标准符合性，不评价设计意图（纯本地）',
        onClick: () => run({ module: 'drawing-standard' }) },
      { id: 'btnReviewMfg', text: '⚙️ 可加工性审查',
        title: '可加工性审查：需先确认加工方式/材料/批量；按指定工艺评估制造难度与相对成本（估算，不能替代供应商报价）',
        onClick: () => runManufacturing() },
    ];
    defs.forEach(d => {
      const btn = document.createElement('button');
      btn.className = 'tb';
      btn.id = d.id;
      btn.title = d.title;
      btn.textContent = d.text;
      btn.onclick = d.onClick;
      grp.appendChild(btn);
    });
    const ai = document.getElementById('btnAI');
    const before = ai ? ai.parentElement : null;
    if (before && before.parentElement === bar) bar.insertBefore(grp, before);
    else bar.appendChild(grp);
  }

  window.CADReview = {
    version: MODULE_VERSION,
    run,
    focusEnt,
    // 供测试/外部调用
    _collectDims: collectDims,
    _collectTexts: collectTexts,
    _fcfDatums: fcfDatums,
    _collectDatumMarks: collectDatumMarks,
    _openEdges: openEdges,
    _assembleLoops: assembleLoops,
    geoStat: () => _geoStat,
    _parseRoughness: parseRoughness,
    _parseDimValue: parseDimValue,
    _matchGrade: matchGrade,
    _buildReportHTML: buildReportHTML,
    _buildCSV: buildCSV,
    exportHTML,
    exportCSV,
    exportMergedHTML,
    getCurrentModule: () => _lastReviewModule,
    getAllIssues: () => _allIssuesCache.slice(),
    getAssessment: () => _lastAssessment,
    getManufacturingContext: () => { const C = mfgMod(); return C ? C.load() : null; },
    setManufacturingContext: (patch) => {
      const C = mfgMod(); if (!C) return null;
      const c = C.save(patch); renderMfgBar(); fillMfgForm(); return c;
    },
    resetManufacturingContext: () => {
      const C = mfgMod(); const c = C ? C.reset() : null;
      renderMfgBar(); fillMfgForm(); hideMfgGate(); return c;
    },
    runManufacturing,
    exportAssessmentJSON,
    _collectMfgEvidence: collectMfgEvidence,
    _assessManufacturing: assessManufacturing,
    _buildAssessmentHTML: assessmentHTML,
    toggleMarks,
    clearIgnored,
    getProcesses: () => selectedProcesses.slice(),
    getLayoutSummary: () => activeLayout ? activeLayout.summary() : null,
    setProcesses: (ids) => { selectedProcesses = (ids || []).filter(id => PROCESS_LABELS[id]); saveProcesses(); const sb = document.getElementById('rvSidebar'); if (sb){ sb.querySelectorAll('.rvProcChip').forEach(label => { const cb = label.querySelector('.rvProcChk'); cb.checked = selectedProcesses.includes(cb.dataset.proc); label.classList.toggle('on', cb.checked); }); const sum = sb.querySelector('#rvProcessSummary'); if (sum){ sum.textContent = processSummary(); sum.classList.toggle('warn', selectedProcesses.length === 0); } } return selectedProcesses.slice(); },
    processSummary,
    _filterIssuesByProcess: filterIssuesByProcess,
    _filterIssuesByModule: filterIssuesByModule,
    _reviewModuleOf: reviewModuleOf,
    _issueProcesses: issueProcesses,
    _reviewCategory: reviewCategory,
    getIssues: () => _issues,
    hasRun: () => _hasRun,
    getStructuredFields: () => _structured || {},
    getTechReqSections: () => _techReq || { header: null, items: [] },
    getTextSnapshot: (limit) => {
      if (!state.model) return [];
      const max = Math.max(1, Math.min(500, Number(limit) || 200));
      const seen = new Set();
      const out = [];
      for (const t of collectTexts(state.model)){
        const text = String(t.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const key = text + '|' + (t.tag || '');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ text: text.slice(0, 500), tag: String(t.tag || '').slice(0, 120), value: String(t.val || '').slice(0, 300), layer: getG(t.ent, 8) || '0' });
        if (out.length >= max) break;
      }
      return out;
    },
    isMarking: () => _markOn,
    _drawMarks: drawMarks,
    _blkOfEnt: (e) => _blkOf.get(e) || null,
    _centerOf: centerOf,
    _rules: { ruleDuplicateDims, ruleDimChains, ruleMissingTolerance, ruleDimValueMatch, ruleRoughness, ruleMaterial, ruleTitleBlock, ruleDatumRefs, ruleTechReq, ruleScale, ruleProcessMatch, rulePrecisionRoughness, ruleHoleMachining, ruleSharpCorners, ruleThreadMinor, ruleChamferNote, ruleWeldNote, ruleCounterboreDepth, ruleFitNote, ruleCenterHole, ruleGeoTolerance, ruleLayerNaming, ruleGeoTolBasis, ruleThreadPitch, ruleDuplicateNote, ruleWeldK, ruleSectionMarks, ruleTolZero, ruleFitDetached, ruleDimLayerColor, ruleDatumCaseInconsistent, ruleSmallHole, ruleHoleSpacing, ruleMinEdgeDistance, ruleCountersinkAngle, ruleThreadClearance, ruleLaserSharpCorner, ruleThinWallStamping, ruleMinArcRadius, ruleThreadOversizeHole, ruleHoleArrayUneven, ruleFdmOverhang, ruleSharpInteriorCorner, ruleThinWall3D, rulePrintMinHole, ruleLaserOpenLoop, ruleZeroAreaLoop, ruleSheetHoleToBend, ruleCncMinFeature, ruleMoldZeroDraft, rulePrintMinWall, rulePrintOverhang, ruleCncSharpCorner, ruleCncDeepHole3D, rulePrintMinFeature2D, rulePrintBridgeSpan, ruleCncSharpExternal, ruleMoldUndercut, rulePrintBedContact, ruleMoldStepWall, ruleMoldPinFillet, rulePrintCusp, rulePrintSupportRatio, ruleMoldBossWallRatio, ruleCncDeepCavity, rulePrintOverhangArea, ruleMoldUniformity, rulePrintThinFeature, ruleCncThinWall3D, ruleMoldHoleProximity },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectButton);
  else injectButton();
})();
