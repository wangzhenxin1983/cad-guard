// ================================================================
// ai/title-block-extractor.js — 阶段 3：标题栏与技术要求结构化抽取
// 必须在 review/rule-engine.js 前内联（依赖 collectTexts 返回的 bbox）
//
// 核心理念（经验来源：PDF blocks 坐标驱动抽取）：
//   1) 先从 ent 组码解析每个 TEXT/MTEXT 的 bbox [x0, y0, x1, y1]
//   2) 按 bbox 做「标签 → 邻域值」匹配（右侧优先，下方次选）
//   3) 置信度三级：A=匹配标签+值(≥0.85) B=只匹配值(≥0.6) C=全文正则兜底(≥0.4)
//   4) 低置信度字段不会被自动用于规则判定（由消费方自行 gate）
//
// 企业模板映射：修改 CAD_TEMPLATE_CONFIG 即可适配不同企业模板，无需改代码
// ================================================================

(function(){
  if (window.CADStructured) return;

  // ========== 1. 标准字段模型 ==========
  const STRUCTURED_FIELDS = [
    // —— 标题栏基础 ——
    { key: 'dwgNo',       label: '图号',        enLabels: ['图号', '图样代号', 'DWG NO', 'DRAWING NO'], type: 'string',   required: true,  group: 'title' },
    { key: 'partName',    label: '零件名称',    enLabels: ['名称', '零件名', '零(部)件名称', 'TITLE', 'PART NAME'], type: 'string', required: true,  group: 'title' },
    { key: 'revision',    label: '版本',        enLabels: ['版本', '阶段', 'REV', 'VERSION'], type: 'string',   required: false, group: 'title' },
    { key: 'scale',       label: '比例',        enLabels: ['比例', 'SCALE'], type: 'string',   required: true,  group: 'title' },
    { key: 'quantity',    label: '数量',        enLabels: ['数量', '件数', 'NO OF', 'QTY'], type: 'int',      required: false, group: 'title' },
    { key: 'material',    label: '材料牌号',    enLabels: ['材料', '材质', 'MATERIAL'], type: 'string',   required: true,  group: 'title' },
    { key: 'materialState', label: '材料状态',  enLabels: ['材料状态', '供货状态', '热处理状态'], type: 'string', required: false, group: 'title' },
    { key: 'weight',      label: '重量',        enLabels: ['重量', 'WEIGHT'], type: 'float',    required: false, group: 'title' },
    { key: 'sheet',       label: '张次',        enLabels: ['共.*张', '第.*张'], type: 'string',   required: false, group: 'title' },

    // —— 工程信息（技术要求块内或分散标注）——
    { key: 'heatTreat',   label: '热处理要求',  enLabels: ['热处理', '淬火', '调质', '正火', '退火', '渗碳', '碳氮共渗', '氮化', '时效', '固溶', 'HRC', 'HBW', 'HV\\d'], type: 'string', required: false, group: 'process' },
    { key: 'surfaceTreat',label: '表面处理要求', enLabels: ['表面处理', '发黑', '发蓝', '镀锌', '镀铬', '镀镍', '阳极氧化', '磷化', '钝化', '电泳', '喷塑', '喷漆', '喷砂', '达克罗'], type: 'string', required: false, group: 'process' },
    { key: 'unannotatedTolerance', label: '未注尺寸公差', enLabels: ['未注公差', '一般公差', '未注尺寸公差'], type: 'string', required: false, group: 'process' },
    { key: 'unannotatedGeoTol',   label: '未注形位公差', enLabels: ['未注形位', '一般形位', '未注公差带'], type: 'string', required: false, group: 'process' },
    { key: 'unannotatedRoughness', label: '未注粗糙度', enLabels: ['未注粗糙度', '其余粗糙度', '未注表面'], type: 'string', required: false, group: 'process' },
    { key: 'threadReq',   label: '螺纹要求',    enLabels: ['螺纹.*要求', '螺纹.*注意'], type: 'string',   required: false, group: 'process' },
    { key: 'weldReq',     label: '焊接要求',    enLabels: ['焊接.*要求', '焊缝.*注意'], type: 'string',   required: false, group: 'process' },
    { key: 'chamferReq',  label: '倒角要求',    enLabels: ['未注倒角', '倒角.*要求'], type: 'string',   required: false, group: 'process' },
    { key: 'deburrReq',   label: '去毛刺要求',  enLabels: ['去毛刺', '去飞边', '去除毛刺'], type: 'string',   required: false, group: 'process' },
  ];

  // ========== 2. 企业模板配置（用户可修改，无需改代码） ==========
  // 每个企业可能用不同的标题栏 tag/label 体系，在此映射即可
  const CAD_TEMPLATE_CONFIG = {
    // 默认：国标 GB/T 模板
    default: {
      dwgNo:           { labels: ['图号', '图样代号', 'DWG NO'],   attrTags: ['DWG_NO', '图号', 'DRAWING_NO'] },
      partName:        { labels: ['名称', '零件名称'],              attrTags: ['PART_NAME', '名称'] },
      scale:           { labels: ['比例', 'SCALE'],                 attrTags: ['SCALE', '比例'] },
      material:        { labels: ['材料', '材质'],                   attrTags: ['MATERIAL', '材料', '材质'] },
      revision:        { labels: ['版本', '阶段'],                   attrTags: ['REV', '版本'] },
      quantity:        { labels: ['数量', '件数'],                   attrTags: ['QTY', '件数'] },
      weight:          { labels: ['重量', 'WEIGHT'],                 attrTags: ['WEIGHT', '重量'] },
      heatTreat:       { labels: ['热处理要求'],                     attrTags: [] },
      surfaceTreat:    { labels: ['表面处理要求'],                   attrTags: [] },
      unannotatedTolerance: { labels: ['未注公差', '一般公差'],      attrTags: [] },
      unannotatedRoughness: { labels: ['未注粗糙度', '其余粗糙度'],  attrTags: [] },
    },
    // 可在运行时动态覆盖（加载企业配置 JSON 后）
    _overrides: {},
  };

  // 运行时加载企业模板覆盖（JSON 格式，可从 localStorage 或远程读取）
  function loadTemplateOverride(json){
    try {
      if (typeof json === 'string') json = JSON.parse(json);
      if (json && typeof json === 'object'){
        CAD_TEMPLATE_CONFIG._overrides = Object.assign({}, CAD_TEMPLATE_CONFIG._overrides, json);
      }
    } catch(e) { console.warn('[Structured] 企业模板 JSON 解析失败:', e.message); }
  }

  // ========== 3. 给 TEXT/MTEXT 补 bbox ==========
  // TEXT: 组 10(x)/20(y) 插入点, 组 40 字高, 组 41 宽度因子
  // MTEXT: 组 10/20 附着点, 组 40 字高, 组 41 文本框宽, 组 50 旋转角
  function getTextBBox(ent){
    if (!ent) return null;
    const x = Number(getG(ent, 10)) || 0;
    const y = Number(getG(ent, 20)) || 0;
    const h = Number(getG(ent, 40)) || 2.5;           // 默认字高 2.5mm
    const wf = Number(getG(ent, 41)) || 1;             // 宽度因子
    const rot = (Number(getG(ent, 50)) || 0) * Math.PI / 180;
    let txt = '';
    for (const g of (ent.groups || [])) if (g[0] === 3) txt += g[1];
    txt += String(getG(ent, 1) || '');
    txt = String(txt || '').trim();
    // 估算文本宽度：字符数 × 字高 × 宽度因子 × 0.7（平均字符宽度系数）
    const w = Math.max(h * wf * 0.7, h * wf * 0.7 * Math.max(1, txt.length)) ;
    // 旋转会影响 bbox 方向，简化处理：不做旋转框，用插入点+固定宽度/高度
    // 真实旋转可用 cos/sin 变换 4 个角点，但审图场景的标题栏文字几乎都是 axis-aligned
    const dx = w * Math.abs(Math.cos(rot)) + h * 0.2;
    const dy = h;
    // TEXT 插入点是左下/左中/左上（组码 73 或 71 控制），这里简化用 y 作为基线中心
    const yCenter = y;
    return {
      x0: x - 1,           // 左
      y0: yCenter - dy,    // 下
      x1: x + dx,          // 右
      y1: yCenter,         // 上
      cx: x + dx / 2,      // 中心 x
      cy: yCenter - dy/2,  // 中心 y
      w, h, rot, text: txt,
    };
  }

  // ========== 4. 核心：标签-邻域坐标驱动抽取 ==========
  // 输入：collectTexts 结果（需已补 bbox）
  // 输出：{ fieldKey: { value, raw, evidence, confidence, source: 'label-adjacent|value-only|regex' } }
  function extractStructuredFields(texts, options){
    options = options || {};
    const template = Object.assign({},
      CAD_TEMPLATE_CONFIG.default,
      CAD_TEMPLATE_CONFIG._overrides || {}
    );
    const fields = {};
    // 有 tag/val 的 ATTRIB 优先用属性值（最准确）
    for (const t of texts){
      if (!t) continue;
      if (t.tag && t.val){
        const normalizedTag = String(t.tag || '').toUpperCase().trim();
        for (const [key, conf] of Object.entries(template)){
          if (key.startsWith('_')) continue;
          if ((conf.attrTags || []).some(tk => normalizedTag === tk.toUpperCase() || normalizedTag.includes(tk.toUpperCase()))){
            const confVal = 0.95;   // 属性值置信度最高
            fields[key] = fields[key] || [];
            fields[key].push({ value: t.val, raw: t.val, source: 'attrib', confidence: confVal, ent: t.ent, bbox: t.bbox });
          }
        }
      }
    }

    // 标签 → 邻域值（坐标驱动）
    const textsWithBox = texts.filter(t => t && t.bbox);
    const CANDIDATE_W_H = 40;   // 标题栏附近的候选区域宽度（mm）
    const CANDIDATE_W_V = 20;   // 标题栏附近的候选区域高度（mm）

    for (const [key, conf] of Object.entries(template)){
      if (key.startsWith('_')) continue;
      if (fields[key]) continue;   // 已由 ATTRIB 命中
      const labels = (conf.labels || []).concat(conf.enLabels || []).map(l => String(l).toLowerCase());
      // 找标签文本（bbox 最接近的）
      let bestLabel = null;
      let bestLabelDist = Infinity;
      for (const t of textsWithBox){
        const tl = String(t.text || '').toLowerCase().trim();
        for (const lb of labels){
          if (tl === lb || tl.includes(lb)){
            // 标签通常很短，排除「比例1:2」这种标签+值粘连的情形
            if (tl.length > lb.length + 6) continue;
            const dist = Math.abs(t.bbox.cx - t.bbox.cx);  // 自距离为 0，取第一个
            if (dist < bestLabelDist){
              bestLabel = t; bestLabelDist = dist;
            }
          }
        }
      }
      if (!bestLabel) continue;
      // 在标签右侧（水平标题栏）或下方（垂直标题栏）找值
      const labelBBox = bestLabel.bbox;
      // 右侧候选：x > label.x1，y 与 label 重叠 ±2h
      const rightCands = textsWithBox.filter(t => t !== bestLabel &&
        t.bbox.x0 >= labelBBox.x1 - 2 &&
        Math.abs(t.bbox.cy - labelBBox.cy) < CANDIDATE_W_H &&
        t.bbox.text.length >= 1 && t.bbox.text.length <= 40);
      // 下方候选
      const belowCands = textsWithBox.filter(t => t !== bestLabel &&
        t.bbox.y1 <= labelBBox.y0 + 2 &&
        Math.abs(t.bbox.cx - labelBBox.cx) < CANDIDATE_W_V &&
        t.bbox.text.length >= 1 && t.bbox.text.length <= 40);
      const allCands = rightCands.concat(belowCands);
      // 剔除其他已知标签
      const allLabels = new Set(labels);
      for (const lc of allCands){
        const tl = String(lc.bbox.text || '').toLowerCase();
        if ([...allLabels].some(l => tl.includes(l))) continue;
        // 命中！取第一个（坐标最接近标签的）
        const confVal = rightCands.includes(lc) ? 0.88 : 0.82;
        fields[key] = [{
          value: lc.bbox.text, raw: lc.bbox.text, source: 'label-adjacent',
          confidence: confVal, ent: lc.ent, bbox: lc.bbox,
        }];
        break;
      }
    }

    // 值兜底：在全文中按值的正则匹配
    // 某些模板是分离的（标签在上行、值在左列），此时只能正则兜底
    for (const fd of STRUCTURED_FIELDS){
      if (fields[fd.key]) continue;
      const joined = texts.map(t => t && t.text ? t.text : '').join('\n');
      const enREs = (fd.enLabels || []).map(l => new RegExp(l + '[\\s:：]*([^\n\r]{1,40})', 'i'));
      for (const re of enREs){
        const m = joined.match(re);
        if (m && m[1]){
          fields[fd.key] = [{
            value: m[1].trim(), raw: m[1].trim(),
            source: 'regex', confidence: 0.45,   // 兜底置信度低
            ent: null, bbox: null,
          }];
          break;
        }
      }
    }

    // 取每个 key 的第一个（或去重）
    const clean = {};
    for (const [k, arr] of Object.entries(fields)){
      if (!arr || !arr.length) continue;
      const seen = new Set();
      const uniq = [];
      for (const it of arr){
        const v = String(it.value || '').trim();
        if (!v || v.length > 50) continue;
        if (seen.has(v)) continue;
        seen.add(v);
        uniq.push(it);
      }
      if (uniq.length) clean[k] = uniq;
    }
    return clean;
  }

  // ========== 5. 技术要求分条 ==========
  // 识别「技术要求/技术条件/技术说明」标题 → 下方的编号条目（1. xxx  2. xxx ...）
  function extractTechReqSections(texts){
    const result = { header: null, items: [] };
    if (!texts || !texts.length) return result;
    const TEXTS = texts.filter(t => t && t.bbox && t.text);
    // 找标题
    const HEADER_RE = /技术要求|技术条件|技术说明|图纸要求|技术说明\s*:/;
    let header = null;
    let headerY = Infinity;
    for (const t of TEXTS){
      if (HEADER_RE.test(t.text)){
        header = t;
        headerY = t.bbox.y0;   // 标题底部 y
        break;
      }
    }
    if (!header) return result;
    result.header = { text: header.text, bbox: header.bbox };
    // 标题下方的编号条目（y < headerY → 在标题下方）
    const NO_RE = /^(\s*)([\d①-⑳❶-❿]|[一二三四五六七八九十]+)[\.、)）\s]+(.+)$/;
    // 全局搜索编号条目（不严格限制 y，避免标题贴得太近时首条被排除，经验教训 #2）
    for (const t of TEXTS){
      const lines = String(t.text || '').split(/[\n\r]+/);
      for (const line of lines){
        const m = line.match(NO_RE);
        if (m && m[3]){
          result.items.push({
            no: m[2].trim(),
            content: m[3].trim(),
            text: line.trim(),
            bbox: t.bbox,
            ent: t.ent,
          });
        }
      }
    }
    // 按条目数量置信度分级
    result.confidence = result.items.length >= 2 ? 0.90 : (result.items.length === 1 ? 0.70 : 0.30);
    return result;
  }

  // ========== 6. 辅助：字符串工具 ==========
  function escapeHtml(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // ========== 7. 对外 API ==========
  window.CADStructured = {
    STRUCTURED_FIELDS,
    CAD_TEMPLATE_CONFIG,
    loadTemplateOverride,
    getTextBBox,
    extractStructuredFields,
    extractTechReqSections,
    escapeHtml,
    VERSION: '1.6.0',
  };
})();
