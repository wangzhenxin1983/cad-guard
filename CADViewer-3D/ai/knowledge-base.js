// ================================================================
// knowledge-base.js — 阶段 4：企业规范知识库 + 轻量 RAG
// 纯前端、零依赖、localStorage 持久化
// 必须在 ai/model-gateway.js 前内联（reviewIssues 会调用 KB.search）
//
// 核心理念（RAG 轻量版，无后端）：
//   1) 知识库条目 = 标准化 JSON（国家标准 / 企业设计规范 / 工艺规范 / 供应商能力 / 历史案例）
//   2) 检索 = 问题关键词 → 与条目的 keywords + content 做 TF-IDF 打分（纯 JS，无向量数据库）
//   3) 权限隔离 = 按 enterprise + project scope 过滤
//   4) 企业规范优先于国家标准
//
// 使用方式：
//   const KB = window.CADKB;
//   KB.addEntry(entry);                    // 单条
//   KB.importJSONArray([...]);             // 批量导入
//   KB.search('CNC 内尖角 清根', { enterprise:'Acme', project:'P001' }, 5);  // top-N
//   KB.list({ enterprise:'Acme' });        // 浏览
// ================================================================

(function(){
  if (window.CADKB) return;

  const LS_KEY = 'cad_knowledge_base_v1';
  const LS_SCOPE = 'cad_kb_scope_v1';   // 当前 enterprise/project scope
  const MAX_ENTRIES = 2000;              // 防 localStorage 爆掉

  // ---------- 条目结构 ----------
  // entry = {
  //   id:          'GB/T 4458.6-2020-3.2',       // 全局唯一（URL 安全）
  //   type:        'national' | 'enterprise-design' | 'enterprise-process' |
  //                'supplier-capability' | 'history' | 'supplier',
  //   title:       '机械制图 图样画法 第6部分：剖视图和断面图',
  //   clause:      '3.2',                          // 条款号（可空）
  //   content:     '剖视图的标注包括...',          // 条款正文（截断到 400 字内）
  //   keywords:    ['剖视图', '剖切符号', 'AA'],  // 用户补或自动提取，可空
  //   applicableProcesses: ['cnc','laser'],        // 适用工艺，空数组=通用
  //   tags:        ['制图规范'],                   // 可空
  //   scope:       { enterprise:'Acme', project:'*' },  // 空={enterprise:'*',project:'*'}
  //   source:      { url:'...', uploadedAt:1715555555555, uploadedBy:'admin' },
  //   confidence:  0.95,                            // 用户给的可信度 0-1，默认 1.0
  //   verified:    true,                            // 是否经过管理员确认
  // }

  // ---------- 单例状态 ----------
  let _entries = null;   // lazy load from localStorage
  let _scope = { enterprise: '*', project: '*' };

  function load(){
    if (_entries) return _entries;
    try {
      const raw = localStorage.getItem(LS_KEY);
      _entries = raw ? JSON.parse(raw) : [];
    } catch(e) { _entries = []; }
    try {
      const raw = localStorage.getItem(LS_SCOPE);
      if (raw) _scope = JSON.parse(raw);
    } catch(e) {}
    return _entries;
  }
  function save(){
    try { localStorage.setItem(LS_KEY, JSON.stringify((_entries || []).slice(-MAX_ENTRIES))); } catch(e) { /* 爆了就截断 */ }
    try { localStorage.setItem(LS_SCOPE, JSON.stringify(_scope)); } catch(e) {}
  }

  // ---------- 关键词提取（轻量中文分词 + 英文 token） ----------
  // 中文：逐字 2-gram + 空格分隔的英文词
  function extractTokens(text){
    if (!text) return [];
    const s = String(text).toLowerCase().replace(/[\s\n\r\t]+/g, ' ').trim();
    const tokens = new Set();
    // 英文 token（至少 2 字符）
    for (const m of s.match(/[a-z][a-z0-9\-_]{1,}/g) || []) tokens.add(m);
    // 数字 token
    for (const m of s.match(/\d+[\.\d]*/g) || []) tokens.add(m);
    // 中文 2-gram（覆盖多数专业术语：铣刀/刀尖/余量/公差/拔模/倒扣）
    for (let i = 0; i < s.length - 1; i++){
      const c1 = s[i], c2 = s[i+1];
      if (/[\u4e00-\u9fa5]/.test(c1) && /[\u4e00-\u9fa5]/.test(c2)){
        tokens.add(c1 + c2);
      }
    }
    // 长度 ≥ 1 且 ≤ 30（防垃圾）
    return Array.from(tokens).filter(t => t.length >= 1 && t.length <= 30);
  }

  // 计算每个 token 的文档频率（DF，逆文档频率 IDF 的分母）
  // 纯 JS O(N*M)，M≈2000 可接受
  function computeDF(entries){
    const df = new Map();
    for (const e of entries){
      const tokens = new Set([
        ...extractTokens(e.title || ''),
        ...extractTokens(e.content || ''),
        ...extractTokens((e.keywords || []).join(' ')),
      ]);
      for (const t of tokens) df.set(t, (df.get(t) || 0) + 1);
    }
    return df;
  }

  function scoreEntry(entry, queryTokens, df, N){
    // 先构建 entry 的 token → TF
    const tf = new Map();
    const all = [
      ...extractTokens(entry.title || ''),
      ...extractTokens(entry.content || ''),
      ...extractTokens((entry.keywords || []).join(' ')),
    ];
    for (const t of all) tf.set(t, (tf.get(t) || 0) + 1);

    let score = 0;
    for (const qt of queryTokens){
      const f = tf.get(qt) || 0;
      if (!f) continue;
      const d = df.get(qt) || 1;
      const idf = Math.log((N + 1) / (d + 1)) + 1;   // 平滑 IDF
      score += f * idf;
    }
    // 字段权重：keywords > title > content
    const kwBoost = (entry.keywords || []).some(k => queryTokens.includes(k.toLowerCase())) ? 2.0 : 1.0;
    const titleBoost = queryTokens.some(t => (entry.title || '').toLowerCase().includes(t)) ? 1.5 : 1.0;
    score *= kwBoost * titleBoost;

    // verified 权重
    if (entry.verified) score *= 1.2;
    return score;
  }

  // ---------- 权限 scope 匹配 ----------
  function scopeMatches(entryScope, queryScope){
    if (!entryScope || !queryScope) return true;
    const eEnt = entryScope.enterprise || '*';
    const eProj = entryScope.project || '*';
    const qEnt = queryScope.enterprise || '*';
    const qProj = queryScope.project || '*';
    // 企业通配或相等
    const entOk = (eEnt === '*' || qEnt === '*' || eEnt === qEnt);
    const projOk = (eProj === '*' || qProj === '*' || eProj === qProj);
    return entOk && projOk;
  }

  // ---------- 对外 API ----------

  function addEntry(e){
    load();
    if (!e || !e.id) throw new Error('entry.id 必填');
    if (!e.title && !e.content) throw new Error('title 或 content 至少填一个');
    // 标准化
    const entry = {
      id: String(e.id),
      type: e.type || 'enterprise-design',
      title: String(e.title || ''),
      clause: e.clause ? String(e.clause) : '',
      content: String(e.content || '').slice(0, 2000),
      keywords: (e.keywords || []).map(k => String(k).trim()).filter(Boolean),
      applicableProcesses: e.applicableProcesses || [],
      tags: e.tags || [],
      scope: Object.assign({ enterprise: '*', project: '*' }, e.scope || {}),
      source: Object.assign({ uploadedAt: Date.now(), uploadedBy: 'user' }, e.source || {}),
      confidence: typeof e.confidence === 'number' ? e.confidence : 1.0,
      verified: !!e.verified,
    };
    // 去重：同 id 覆盖
    const idx = _entries.findIndex(x => x.id === entry.id);
    if (idx >= 0) _entries[idx] = entry; else _entries.push(entry);
    save();
    return entry;
  }

  function importJSONArray(arr){
    load();
    const count = { added: 0, updated: 0, skipped: 0 };
    for (const raw of arr || []){
      try {
        if (!raw.id || (!raw.title && !raw.content)) { count.skipped++; continue; }
        const existed = _entries.some(x => x.id === String(raw.id));
        addEntry(raw);
        if (existed) count.updated++; else count.added++;
      } catch(e) { count.skipped++; }
    }
    save();
    return count;
  }

  function search(query, scope, topN){
    load();
    scope = scope || _scope;
    topN = topN || 5;
    const qTokens = extractTokens(query);
    if (!qTokens.length) return [];
    const visible = _entries.filter(e => scopeMatches(e.scope, scope) && e.content);
    if (!visible.length) return [];
    const df = computeDF(visible);
    const N = visible.length;
    const ranked = visible
      .map(e => ({ entry: e, score: scoreEntry(e, qTokens, df, N) }))
      .filter(r => r.score > 0.1)
      .sort((a, b) => b.score - a.score)
      .slice(0, topN);
    return ranked.map(r => ({
      entry: r.entry,
      score: Math.round(r.score * 100) / 100,
      snippet: buildSnippet(r.entry, qTokens),
    }));
  }

  function buildSnippet(entry, qTokens){
    const text = entry.content || '';
    if (!text) return '';
    // 找第一个命中关键词附近 80 字
    for (const qt of qTokens){
      const idx = text.toLowerCase().indexOf(qt);
      if (idx >= 0){
        const start = Math.max(0, idx - 40);
        const end = Math.min(text.length, idx + qt.length + 40);
        const snip = (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
        return snip;
      }
    }
    return text.slice(0, 120) + (text.length > 120 ? '…' : '');
  }

  function list(scope){
    load();
    scope = scope || _scope;
    return _entries.filter(e => scopeMatches(e.scope, scope));
  }

  function remove(id){
    load();
    const before = _entries.length;
    _entries = _entries.filter(e => e.id !== id);
    if (_entries.length !== before) save();
    return before - _entries.length;
  }

  function setScope(enterprise, project){
    _scope = { enterprise: enterprise || '*', project: project || '*' };
    save();
  }

  function getScope(){ return Object.assign({}, _scope); }
  function size(){ load(); return _entries.length; }

  // 导出全部（供备份/迁移）
  function exportAll(){ load(); return _entries.slice(); }

  // ---------- 预置国家标准（最小集，首次使用时注入） ----------
  // 真正的企业知识需要用户/管理员通过导入界面灌入
  const DEFAULT_ENTRIES = [
    {
      id: 'GB/T-4458.1-2013-3.1',
      type: 'national',
      title: 'GB/T 4458.1-2013 机械制图 图样画法 基本要求',
      clause: '3.1',
      content: '视图关系：主视图、俯视图、左视图遵循正投影法。剖视图应标注剖切符号（粗短画）、投射方向（箭头）和剖视图名称（AA、BB等）。当剖切平面与机件的对称平面重合且按基本视图配置时，可省略标注。',
      keywords: ['剖视图', '剖切符号', 'AA', 'BB', '正投影'],
      applicableProcesses: [],
      tags: ['制图规范', '视图'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
    {
      id: 'GB/T-131-2006',
      type: 'national',
      title: 'GB/T 131-2006 产品几何技术规范（GPS）技术产品文件中表面结构的表示法',
      clause: '全文',
      content: '表面粗糙度符号：Ra 为轮廓算术平均偏差，Rz 为轮廓最大高度。数值单位 μm。未注粗糙度可在标题栏附近统一注明"其余 Ra x.x"或"未注表面粗糙度按 GB/T 131 执行"。机加工件常见 Ra 值：车削 1.6-3.2，铣削 3.2-6.3，磨削 0.4-0.8。',
      keywords: ['粗糙度', 'Ra', 'Rz', '未注', '表面'],
      applicableProcesses: ['cnc', 'laser', 'stamping', '3d-print', 'mold'],
      tags: ['表面处理', '标注'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
    {
      id: 'GB/T-1804-m-2000',
      type: 'national',
      title: 'GB/T 1804-m-2000 未注公差的线性和角度尺寸的公差（中等级 m）',
      clause: '表 1',
      content: '未注线性尺寸公差（中等级 m）：0.5-3mm 为 ±0.1；3-6mm 为 ±0.1；6-30mm 为 ±0.2；30-120mm 为 ±0.3；120-400mm 为 ±0.5；400-1000mm 为 ±0.8。图纸必须在技术要求中声明执行的未注公差等级（f/m/c/v）。',
      keywords: ['未注公差', '线性', '尺寸公差', 'GB 1804'],
      applicableProcesses: ['cnc', 'laser', 'stamping', 'mold'],
      tags: ['公差', '标注'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
    {
      id: 'GB/T-3-2008',
      type: 'national',
      title: 'GB/T 3-2008 螺纹收尾、肩距、退刀槽、倒角',
      clause: '表 1',
      content: '外螺纹收尾长度（末牙）：粗牙 1.25P（P=螺距），细牙 1P。肩距至少 2P。退刀槽宽度：螺纹直径 ≤20mm 时为 4mm；>20mm 时为 5mm。退刀槽深度 ≈ 螺距。内螺纹底孔倒角建议 120°，外螺纹倒角 45°。',
      keywords: ['螺纹', '退刀槽', '倒角', '收尾', 'GB 3'],
      applicableProcesses: ['cnc'],
      tags: ['螺纹', '机加工'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
    {
      id: 'GB/T-1184-H-1996',
      type: 'national',
      title: 'GB/T 1184-1996 形状和位置公差 未注公差值（H/K/L 级）',
      clause: '表 1-4',
      content: '未注形位公差 H 级（精密）：直线度/平面度 30mm 内 0.05mm；同轴度/对称度 φ50mm 内 0.1mm。K 级（中等）为 H 级的 2 倍；L 级（粗劣）为 H 级的 4 倍。图纸须声明执行等级。',
      keywords: ['未注形位', '未注公差带', 'GB 1184', '同轴度', '平面度'],
      applicableProcesses: ['cnc', 'mold'],
      tags: ['形位公差', '精度'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
    {
      id: 'ISO-2768-1-m',
      type: 'national',
      title: 'ISO 2768-1:1989 一般公差 未注公差的线性和角度尺寸的公差（中等级 m）',
      clause: '表 1',
      content: 'ISO 2768-1 与 GB/T 1804 等效采用。中等级 m 与 GB/T 1804-m 数值相同。图纸须声明"按 ISO 2768-1:1989-m"或"按 GB/T 1804-m-2000"。',
      keywords: ['ISO 2768', '未注公差', '等效', 'GB 1804'],
      applicableProcesses: [],
      tags: ['公差', '国际标准'],
      verified: true, confidence: 1.0,
      scope: { enterprise: '*', project: '*' },
    },
  ];

  function ensureDefaults(){
    load();
    let added = 0;
    for (const d of DEFAULT_ENTRIES){
      if (!_entries.some(x => x.id === d.id)){
        _entries.push(Object.assign({}, d, { source: { uploadedAt: Date.now(), uploadedBy: 'system-default' } }));
        added++;
      }
    }
    if (added) save();
    return added;
  }

  // 首次加载自动注入国家标准
  ensureDefaults();

  // 暴露
  window.CADKB = {
    addEntry, importJSONArray, search, list, remove,
    setScope, getScope, size, exportAll,
    ensureDefaults,
    extractTokens, computeDF,   // 测试钩子
    VERSION: '1.6.0',
  };
})();
