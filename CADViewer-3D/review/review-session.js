// review/review-session.js — V1.7.0 审查会话与整改状态持久化
// 纯本地、无网络；记录审查运行结果、Issue 状态和同一图纸的版本差异。
(function(){
  if (window.CADReviewSession) return;
  const VERSION = '2.1.0';   // v1 无 reviewModule、v2 无制造上下文/评估；读取时懒迁移（不改写历史数据）
  const MODULE_OF_CATEGORY = { design: 'drawing-standard', manufacturing: 'manufacturability' };
  const REVIEW_MODULES = ['drawing-standard', 'manufacturability', 'all'];
  const STORE_KEY = 'cad_review_sessions_v2';
  const CURRENT_KEY = 'cad_review_session_current_v2';
  const MAX_SESSIONS = 40;
  const STATUSES = ['open','accepted','fixed','pending-verification','verified','closed','ignored','wont-fix'];

  function hash(s){
    let h = 2166136261;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++){
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }
  function clip(v, n){
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  function moduleOfCategory(cat){ return MODULE_OF_CATEGORY[cat] || 'drawing-standard'; }
  // 旧会话（schemaVersion 1）没有 reviewModule：按 issues 的 category 推导，混合结果视为 all。
  // 只在读取时补字段，不写回 localStorage —— 历史数据原样保留。
  function migrateSession(s){
    if (!s || typeof s !== 'object') return s;
    if (!s.schemaVersion) s.schemaVersion = 1;
    // 第二阶段新增：旧会话无制造上下文/难度/成本，读取时补 null，绝不写回 localStorage
    if (!('manufacturingContext' in s)) s.manufacturingContext = null;
    if (!('difficulty' in s)) s.difficulty = null;
    if (!('economics' in s)) s.economics = null;
    if (!s.reviewModule){
      const cats = new Set((Array.isArray(s.issues) ? s.issues : []).map(it => it && it.category));
      cats.delete(undefined); cats.delete(null); cats.delete('');
      s.reviewModule = cats.size === 1 ? moduleOfCategory([...cats][0]) : 'all';
    }
    for (const it of (Array.isArray(s.issues) ? s.issues : [])){
      if (it && !it.reviewModule) it.reviewModule = moduleOfCategory(it.category);
    }
    return s;
  }
  function readStore(){
    let store;
    try { store = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; }
    catch(_e) { return {}; }
    for (const id of Object.keys(store)) migrateSession(store[id]);
    return store;
  }
  function writeStore(store){
    const entries = Object.values(store || {}).sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const keep = {};
    for (const s of entries.slice(0, MAX_SESSIONS)) keep[s.id] = s;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(keep)); } catch(_e) {}
    return keep;
  }
  function normalizedDrawingName(fileName){
    const base = String(fileName || '未命名').replace(/^.*[\\/]/, '').replace(/\.(dxf|dwg)$/i, '').trim().toLowerCase();
    return base.replace(/[_\-\s](?:rev(?:ision)?|r|v)\d+$/i, '') || '未命名';
  }
  function drawingIdOf(fileName){ return 'D-' + hash(normalizedDrawingName(fileName)); }
  function contentFingerprintOf(content){
    content = content || {};
    const bounds = content.bounds ? [content.bounds.minx,content.bounds.miny,content.bounds.maxx,content.bounds.maxy].map(v => Number(v).toFixed(3)).join(',') : '';
    const layers = Array.isArray(content.layers) ? content.layers.slice().sort().join(',') : '';
    return 'F-' + hash([content.entityCount || 0,bounds,layers].join('|'));
  }
  function normalizeStatus(v){ return STATUSES.includes(v) ? v : 'open'; }
  function sanitizeIssue(it){
    return {
      issueId: clip(it.issueId, 40), ruleId: clip(it.ruleId, 20), rule: clip(it.rule, 100),
      title: clip(it.title, 260), detail: clip(it.detail, 800), level: clip(it.level, 20),
      severity: clip(it.severity, 20), category: clip(it.category, 30),
      reviewModule: clip(it.reviewModule || moduleOfCategory(it.category), 30),
      processScope: Array.isArray(it.processScope) ? it.processScope.slice(0, 10).map(x => clip(x, 40)) : [],
      standardReference: clip(it.standardReference, 240),
      confidence: Number.isFinite(Number(it.confidence)) ? Number(it.confidence) : null,
      disposition: normalizeStatus(it.disposition), dispositionReason: clip(it.dispositionReason, 160),
      dispositionNote: clip(it.dispositionNote, 500), reopened: !!it.reopened,
      position: it.position && Number.isFinite(Number(it.position.x)) && Number.isFinite(Number(it.position.y))
        ? { x: Number(it.position.x), y: Number(it.position.y) } : null,
      updatedAt: new Date().toISOString(),
    };
  }
  function sanitizeStructured(fields){
    const out = {};
    for (const [k, arr] of Object.entries(fields || {})){
      out[k] = (arr || []).slice(0, 5).map(it => ({
        value: clip(it.value, 300), raw: clip(it.raw, 300), source: clip(it.source, 40),
        confidence: Number.isFinite(Number(it.confidence)) ? Number(it.confidence) : null,
      }));
    }
    return out;
  }
  function sanitizeTechReq(tech){
    tech = tech || {};
    return {
      header: tech.header ? clip(tech.header.text || tech.header, 300) : '',
      confidence: Number.isFinite(Number(tech.confidence)) ? Number(tech.confidence) : null,
      items: (tech.items || []).slice(0, 80).map(it => ({ no: clip(it.no, 20), content: clip(it.content || it.text, 500) })),
    };
  }
  // 第二阶段：难度/成本结果整体入会话（含输入快照），超大时降级为截断标记，避免撑爆 localStorage
  function safeAssessment(o){
    if (!o || typeof o !== 'object') return null;
    let s = '';
    try { s = JSON.stringify(o); } catch(_e){ return null; }
    if (!s) return null;
    if (s.length > 60000) return { truncated: true, size: s.length, modelVersion: clip(o.modelVersion, 20) };
    try { return JSON.parse(s); } catch(_e){ return null; }
  }
  function summaryOf(issues){
    const summary = { total: issues.length, open: 0, accepted: 0, fixed: 0, pendingVerification: 0, verified: 0, closed: 0, ignored: 0, wontFix: 0, reopened: 0 };
    for (const it of issues){
      const s = normalizeStatus(it.disposition);
      if (s === 'pending-verification') summary.pendingVerification++;
      else if (s === 'wont-fix') summary.wontFix++;
      else summary[s]++;
      if (it.reopened) summary.reopened++;
    }
    return summary;
  }
  function issueRef(it){ return { issueId: it.issueId, ruleId: it.ruleId, rule: it.rule, title: it.title, disposition: it.disposition }; }
  function compare(previous, currentIssues){
    const result = { previousSessionId: previous ? previous.id : null, added: [], fixed: [], persistent: [], reopened: [], statusChanged: [] };
    if (!previous) return result;
    const prevMap = new Map((previous.issues || []).map(it => [it.issueId, it]));
    const curMap = new Map((currentIssues || []).map(it => [it.issueId, it]));
    for (const it of currentIssues || []){
      const p = prevMap.get(it.issueId);
      if (!p){ result.added.push(issueRef(it)); continue; }
      result.persistent.push(issueRef(it));
      if (p.disposition !== it.disposition) result.statusChanged.push({ before: issueRef(p), after: issueRef(it) });
      if (['fixed','pending-verification','verified','closed'].includes(p.disposition) || it.reopened) result.reopened.push(issueRef(it));
    }
    for (const p of previous.issues || []){
      if (curMap.has(p.issueId)) continue;
      if (!['ignored','wont-fix'].includes(p.disposition)) result.fixed.push(issueRef(p));
    }
    return result;
  }
  function recordRun(input){
    input = input || {};
    const store = readStore();
    const drawingName = String(input.fileName || '未命名');
    const drawingId = input.drawingId || drawingIdOf(drawingName);
    const previous = Object.values(store).filter(s => s.drawingId === drawingId).sort((a,b) => String(a.createdAt).localeCompare(String(b.createdAt))).pop() || null;
    const issues = (input.issues || []).map(sanitizeIssue);
    const createdAt = new Date().toISOString();
    const id = 'S-' + drawingId.slice(2,8) + '-' + Date.now().toString(36) + '-' + hash(Math.random()).slice(0,4);
    const session = {
      id, version: VERSION, schemaVersion: 3, drawingId, drawingName,
      reviewModule: REVIEW_MODULES.includes(input.reviewModule) ? input.reviewModule : 'all',
      revisionLabel: clip(input.revisionLabel || drawingName, 160),
      contentFingerprint: contentFingerprintOf(input.content),
      createdAt, updatedAt: createdAt,
      rulesVersion: clip(input.rulesVersion, 40),
      processes: (input.processes || []).slice(), processSummary: clip(input.processSummary, 300),
      layoutSummary: input.layoutSummary || null,
      structuredFields: sanitizeStructured(input.structuredFields),
      techReqSections: sanitizeTechReq(input.techReqSections),
      manufacturingContext: safeAssessment(input.manufacturingContext),
      difficulty: safeAssessment(input.difficulty),
      economics: safeAssessment(input.economics),
      issues,
      summary: summaryOf(issues),
    };
    session.comparison = compare(previous, issues);
    store[id] = session;
    writeStore(store);
    try { localStorage.setItem(CURRENT_KEY, id); } catch(_e) {}
    return session;
  }
  function list(drawingId){
    return Object.values(readStore()).filter(s => !drawingId || s.drawingId === drawingId).sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  function get(id){ return readStore()[id] || null; }
  function currentId(){ try { return localStorage.getItem(CURRENT_KEY) || ''; } catch(_e) { return ''; } }
  function getCurrent(){ return get(currentId()); }
  function updateIssue(issueId, patch){
    const id = currentId(); if (!id) return null;
    const store = readStore(); const s = store[id]; if (!s) return null;
    const it = (s.issues || []).find(x => x.issueId === issueId); if (!it) return s;
    Object.assign(it, patch || {}); it.disposition = normalizeStatus(it.disposition); it.updatedAt = new Date().toISOString();
    s.updatedAt = it.updatedAt; s.summary = summaryOf(s.issues); writeStore(store); return s;
  }
  function exportSession(id){ const s = id ? get(id) : getCurrent(); return s ? JSON.stringify(s, null, 2) : ''; }
  function clearAll(){ try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(CURRENT_KEY); } catch(_e) {} }
  window.CADReviewSession = { VERSION, STATUSES, REVIEW_MODULES, recordRun, list, get, getCurrent, updateIssue, exportSession, clearAll, drawingIdOf, contentFingerprintOf, migrateSession, _test:{ hash, compare, moduleOfCategory } };
})();