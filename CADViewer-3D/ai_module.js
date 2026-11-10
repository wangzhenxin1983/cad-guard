// CADAI 模块 —— AI 绘图（2D 几何 + 3D 建模）V1.3.3
// 文字 → LLM（OpenAI 兼容 /chat/completions）→ 几何 JSON → 插入编辑器
//   2D：解析为 DXF 组码实体，插入 state.model（独立 AI_GEN 图层），复用全套 2D 编辑能力
//   3D：THREE.ExtrudeGeometry（轮廓挤出）+ 基本图元（box/cylinder/sphere/cone/torus），
//       经 CAD3D.ai.add() 加入现有 3D 场景（命名 AI_GEN_*），复用点选/变换/导出 GLB
// 设计约束：
//   - 不 eval 任何 LLM 代码，只接受白名单 schema 的 JSON；解析带容错（剥离围栏/尾逗号/字段纠正）
//   - 单文件原则：无运行时网络资源依赖；LLM 调用为用户主动触发的数据请求
//   - file:// 下 Origin=null 可能被部分服务商 CORS 拒绝，面板内已提示（不使用代理绕过）
'use strict';
(function(){
  if (window.CADAI) return;   // 防重复注入
  const MODULE_VERSION = window.CAD_APP_VERSION || '1.3.3';

  // ---------- 常量 ----------
  const LS = {
    base:  'cad3d_ai_baseurl',
    key:   'cad3d_ai_key',
    model: 'cad3d_ai_model',
    mode:  'cad3d_ai_mode',
    consent: 'cad3d_ai_consent',
  };
  const TIMEOUT_MS   = 60000;   // LLM 请求超时
  const AI_LAYER     = 'AI_GEN';// 2D 生成内容独立图层
  const AI_LAYER_ACI = 3;       // 图层颜色（绿）
  const MAX_ENTITIES = 500;     // 2D 实体数量上限
  const MAX_POINTS   = 2000;    // 单条多段线点数上限
  const MAX_SOLIDS   = 20;      // 3D 实体数量上限
  const MAX_COORD    = 1e6;     // 坐标绝对值上限（防失控输出）
  const AI_HEX       = 0x4a9eff;// 3D 生成物颜色（与 UI accent 一致）

  // ---------- 系统提示词（2D / 3D 两套） ----------
  const SYS_2D = [
    '你是 CAD 二维绘图引擎。根据用户描述输出 2D 几何 JSON。',
    '必须只输出一个 JSON 对象，不要 markdown 代码块围栏、不要任何解释文字。格式：',
    '{"entities":[',
    ' {"type":"line","x1":0,"y1":0,"x2":100,"y2":0},',
    ' {"type":"circle","cx":50,"cy":0,"r":25},',
    ' {"type":"arc","cx":0,"cy":0,"r":30,"startAngle":0,"endAngle":90},',
    ' {"type":"polyline","points":[[0,0],[40,0],[40,30]],"closed":false},',
    ' {"type":"rect","x":0,"y":0,"w":100,"h":50},',
    ' {"type":"text","x":10,"y":60,"text":"标题","height":5}',
    ']}',
    '规则：',
    '1. 只允许上述 6 种 type；角度单位为度（0=+X 方向，逆时针为正），且 startAngle < endAngle。',
    '2. 坐标单位为图纸单位，Y 轴向上；图形围绕原点布置，总尺寸建议 10~1000。',
    '3. polyline 的 points 是 [x,y] 数组（至少 2 个点）；closed=true 表示闭合。',
    '4. 矩形用 rect（x,y 为左下角，w/h 为宽高），不要用 4 条 line 拼接。',
    '5. 文字高度 height 建议 3~8；文字内容不要包含反斜杠和花括号。',
    '示例：用户输入「一个 100×50 的矩形，右上角放一个半径 15 的圆」→',
    '{"entities":[{"type":"rect","x":0,"y":0,"w":100,"h":50},{"type":"circle","cx":85,"cy":50,"r":15}]}',
  ].join('\n');

  const SYS_3D = [
    '你是 3D 建模引擎。根据用户描述输出 3D 实体 JSON。',
    '必须只输出一个 JSON 对象，不要 markdown 代码块围栏、不要任何解释文字。格式：',
    '{"solids":[',
    ' {"op":"box","x":0,"y":0,"z":0,"w":100,"h":50,"d":80},',
    ' {"op":"cylinder","x":150,"y":0,"z":0,"r":25,"h":120},',
    ' {"op":"sphere","x":0,"y":0,"z":150,"r":30},',
    ' {"op":"cone","x":0,"y":0,"z":-150,"r":30,"h":60},',
    ' {"op":"extrude","profile":{"entities":[{"type":"polyline","points":[[0,0],[60,0],[60,40],[0,40]],"closed":true}]},"depth":20,"x":0,"y":60,"z":0}',
    ']}',
    '规则：',
    '1. 单位 mm，Y 轴向上。box 的 x/y/z 为最小角；cylinder/sphere/cone 的 x/z 为轴心、y 为底部高度。',
    '2. extrude：profile 是俯视封闭轮廓（轮廓中的 Y 坐标对应场景 Z 轴、X 对应 X 轴），',
    '   depth 为沿 +Y 向上的挤出厚度；x/y/z 为放置位置（y 为底面高度）。',
    '   profile 支持 polyline（建议 closed=true）、rect、circle。',
    '3. 本版本不做布尔运算：需要孔/槽时用多个实体摆放组合近似表达。',
    '4. 整体尺寸建议 10~500mm；solids 数量不超过 20 个。',
    '示例：用户输入「一个 80×80×30 的底板，中间立一根直径 20 高 60 的圆柱」→',
    '{"solids":[{"op":"box","x":-40,"y":0,"z":-40,"w":80,"h":30,"d":80},{"op":"cylinder","x":0,"y":30,"z":0,"r":10,"h":60}]}',
  ].join('\n');

  // 审图解读系统提示词（Phase A：硬规则清单 → 自然语言评估）
  const SYS_REVIEW = [
    '你是资深机械图纸审图工程师。用户给你一份硬规则审查命中清单（JSON 数组），',
    '每条格式：{ level("error"|"warn"|"info"), rule(规则名), title(问题标题), detail(问题详情) }。',
    '请按以下固定格式输出评估（纯文本，不要 markdown，每段用 === 分隔）：',
    '',
    '=== 总评 ===',
    '一句话（10-20 字），评估图纸整体可加工性。例："结构清晰，局部几何微调后可加工"',
    '',
    '=== 工艺分类 ===',
    '按工艺维度分组汇总，没命中的工艺跳过。每组格式：',
    '[工艺类型]',
    '- 命中 X 条：逐条简要列出（title + 一句话建议）',
    '- 风险：高/中/低',
    '',
    '工艺类型候选：CNC 加工 / 钣金冲压 / 3D 打印(FDM) / 激光切割 / 通用规范',
    '',
    '=== 优先修复清单 ===',
    '最多 5 条，按影响优先级排序（error > warn > info）。每条格式：',
    '1. [level] rule: title',
    '   建议：具体怎么改（要有数字，如"孔间距增大到 12mm"）',
    '',
    '=== 可加工性评分 ===',
    '工艺维度 + 总分（1-10）。例：',
    'CNC 加工:  7/10',
    '钣金冲压: 6/10',
    '3D 打印:  8/10',
    '激光切割:  7/10',
    '总评：7/10',
    '',
    '注意：',
    '- 某工艺完全没有命中 → 跳过该工艺，不要凭空编造',
    '- level="error" 必须进优先清单',
    '- level="warn" 根据严重程度选入',
    '- level="info" 一般不进优先清单，除非数量超过 3 条',
    '- 你的输出格式严格按上述四段 === 分隔，方便前端渲染',
  ].join('\n');

  // ---------- 面板 UI ----------
  let ui = {};
  let busy = false;
  let lastRaw = '';
  let pendingResult = null;

  const PANEL_CSS = [
    '#aiPanel{position:fixed;top:52px;left:260px;width:330px;max-height:calc(100% - 120px);z-index:10001;',
    '  background:var(--panel,#22272e);border:1px solid var(--line,#3a414c);border-radius:10px;color:var(--txt,#e6e9ef);',
    '  font-size:13px;display:none;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}',
    '#aiPanel.show{display:flex}',
    '#aiPanelHd{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line,#3a414c);',
    '  font-weight:600;cursor:move;user-select:none;background:var(--panel2,#2b313a)}',
    '#aiPanelHd .aiVer{color:var(--muted,#9aa4b2);font-weight:400;font-size:11px}',
    '#aiPanelHd .aiSp{flex:1}',
    '#aiClose{background:none;border:none;color:var(--muted,#9aa4b2);font-size:16px;cursor:pointer;line-height:1;padding:2px 6px}',
    '#aiClose:hover{color:var(--danger,#ff5d5d)}',
    '#aiBody{overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
    '.aiModes{display:flex;gap:6px}',
    '.aiModes button{flex:1;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:6px;padding:5px 0;cursor:pointer;font-size:12.5px}',
    '.aiModes button.on{background:var(--accent,#4a9eff);border-color:var(--accent,#4a9eff);color:#06243f;font-weight:600}',
    '.aiRow{display:flex;align-items:center;gap:6px;margin:4px 0}',
    '.aiRow label{width:62px;color:var(--muted,#9aa4b2);flex:none;font-size:12px}',
    '.aiRow input{flex:1;min-width:0;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:5px;padding:4px 6px;font-size:12px}',
    '#aiPrompt{width:100%;box-sizing:border-box;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);',
    '  border:1px solid var(--line,#3a414c);border-radius:6px;padding:6px;font-size:12.5px;resize:vertical;min-height:64px;font-family:inherit}',
    '.aiBtnRow{display:flex;align-items:center;gap:10px}',
    '#aiGen{background:var(--accent,#4a9eff);color:#06243f;border:none;border-radius:6px;padding:7px 18px;',
    '  font-weight:600;cursor:pointer;font-size:13px}',
    '#aiGen:disabled{opacity:.45;cursor:not-allowed}',
    '#aiBusy{color:var(--muted,#9aa4b2);font-size:12px}',
    '#aiStatus{font-size:12px;line-height:1.55;word-break:break-all;display:none;border-radius:6px;padding:6px 8px}',
    '#aiStatus.ok{display:block;color:var(--ok,#3ddc84);border:1px solid rgba(61,220,132,.35)}',
    '#aiStatus.err{display:block;color:var(--danger,#ff5d5d);border:1px solid rgba(255,93,93,.35)}',
    '#aiRawWrap{font-size:12px}',
    '#aiRawWrap summary{cursor:pointer;color:var(--muted,#9aa4b2)}',
    '#aiRaw{max-height:150px;overflow:auto;background:#000;border:1px solid var(--line,#3a414c);border-radius:6px;',
    '  padding:8px;color:#9fe6a0;font-family:ui-monospace,Consolas,monospace;font-size:11px;white-space:pre-wrap;word-break:break-all;margin:6px 0 0}',
    '.aiHelp{color:var(--muted,#9aa4b2);font-size:11px;line-height:1.7;border-top:1px solid var(--line,#3a414c);padding-top:8px}',
    '.aiHelp b{color:var(--txt,#e6e9ef)}',
    '#aiPreview{display:none;border:1px solid rgba(74,158,255,.45);background:rgba(74,158,255,.08);border-radius:7px;padding:8px}',
    '#aiPreview.show{display:block}',
    '#aiPreviewTitle{font-weight:600;color:#9cc8ff;margin-bottom:4px}',
    '#aiPreviewMeta{font-size:11.5px;color:var(--muted,#9aa4b2);line-height:1.55;margin-bottom:7px;white-space:pre-wrap}',
    '#aiApply,#aiDiscard{border-radius:5px;padding:4px 12px;cursor:pointer;font-size:12px}',
    '#aiApply{background:var(--accent,#4a9eff);border:1px solid var(--accent,#4a9eff);color:#06243f;font-weight:600}',
    '#aiDiscard{background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);color:var(--txt,#e6e9ef)}',
  ].join('\n');

  function buildUI(){
    if (document.getElementById('aiPanel')) return;
    // 工具栏按钮（追加到工具栏末尾的独立分组）
    const bar = document.getElementById('toolbar');
    if (bar){
      const grp = document.createElement('div');
      grp.className = 'grp';
      const btn = document.createElement('button');
      btn.className = 'tb';
      btn.id = 'btnAI';
      btn.title = 'AI 绘图：输入文字描述，调用大模型生成 2D 几何 / 3D 实体';
      btn.textContent = '✨ AI 绘图';
      btn.onclick = togglePanel;
      grp.appendChild(btn);
      bar.appendChild(grp);
    }
    // 浮动面板
    const st = document.createElement('style');
    st.textContent = PANEL_CSS;
    document.head.appendChild(st);
    const panel = document.createElement('div');
    panel.id = 'aiPanel';
    panel.innerHTML =
      '<div id="aiPanelHd"><span>✨ AI 绘图</span><span class="aiVer">V' + MODULE_VERSION + '</span><span class="aiSp"></span><button id="aiClose" title="关闭">✕</button></div>'
      + '<div id="aiBody">'
      +  '<div class="aiModes"><button id="aiMode2d" class="on">2D 绘图</button><button id="aiMode3d">3D 建模</button></div>'
      +  '<div>'
      +   '<div class="aiRow"><label>Base URL</label><input id="aiBase" placeholder="https://api.deepseek.com/v1" spellcheck="false"></div>'
      +   '<div class="aiRow"><label>API Key</label><input id="aiKey" type="password" placeholder="sk-..." spellcheck="false" autocomplete="off"></div>'
      +   '<div class="aiRow"><label></label><label style="font-weight:normal;font-size:12px"><input type="checkbox" id="aiKeySession" checked> 仅本次会话保存 Key（推荐，不写 localStorage）</label></div>'
      +   '<div class="aiRow"><label>模型名</label><input id="aiModel" placeholder="deepseek-chat" spellcheck="false"></div>'
      +   '<label class="aiHelp" style="border:0;padding:2px 0"><input type="checkbox" id="aiConsent"> 我已知晓提示词/审图摘要会发送到上述接口</label>'
      +  '</div>'
      +  '<textarea id="aiPrompt" placeholder="描述要绘制的图形，如：画一个 100×50 的矩形，右上角放一个半径 15 的圆"></textarea>'
      +  '<div class="aiBtnRow"><button id="aiGen">生成</button><span id="aiBusy" style="display:none">⏳ 正在请求模型…</span></div>'
      +  '<div id="aiStatus"></div>'
      +  '<div id="aiPreview"><div id="aiPreviewTitle">生成预览</div><div id="aiPreviewMeta"></div><div class="aiBtnRow"><button id="aiApply">插入</button><button id="aiDiscard">放弃</button></div></div>'
      +  '<details id="aiRawWrap" style="display:none"><summary>LLM 原始返回（调试用）</summary><pre id="aiRaw"></pre></details>'
      +  '<div class="aiHelp">'
      +   '<b>说明</b>：2D 模式生成结果进入当前图纸的 <b>AI_GEN</b> 图层，可继续用 偏移/列阵/标注/导出DXF 等全部功能；'
      +   '3D 模式生成实体加入 3D 场景（命名 AI_GEN_*），可 点选/变换/改色/导出 GLB。Ctrl+Enter 快速生成。<br>'
      +   '<b>配置</b>：Base URL 和模型名保存在本机；API Key 默认只保存在 sessionStorage，关闭页面即清除。取消勾选「仅本次会话」才会明文写入 localStorage。接口仅允许 HTTPS 或 localhost，发送前必须勾选数据确认。支持任意 OpenAI 兼容端点'
      +   '（DeepSeek / 通义 / Kimi / 本地 Ollama 等）。<br>'
      +   '<b>CORS 提示</b>：本页为 file:// 本地打开，请求第三方 API 时 Origin 为 null，部分服务商可能拒绝。'
      +   '若报 CORS / Failed to fetch 错误：请换支持 CORS 的服务商，或改用本地 Ollama'
      +   '（启动前设置环境变量 <b>OLLAMA_ORIGINS=*</b>，Base URL 填 <b>http://localhost:11434/v1</b>）。'
      +  '</div>'
      + '</div>';
    document.body.appendChild(panel);
    ui = {
      panel, btn: document.getElementById('btnAI'),
      m2d: document.getElementById('aiMode2d'), m3d: document.getElementById('aiMode3d'),
      base: document.getElementById('aiBase'), key: document.getElementById('aiKey'),
      model: document.getElementById('aiModel'), prompt: document.getElementById('aiPrompt'),
      gen: document.getElementById('aiGen'), busy: document.getElementById('aiBusy'),
      status: document.getElementById('aiStatus'),
      rawWrap: document.getElementById('aiRawWrap'), raw: document.getElementById('aiRaw'),
      keySess: document.getElementById('aiKeySession'), consent: document.getElementById('aiConsent'),
      preview: document.getElementById('aiPreview'), previewTitle: document.getElementById('aiPreviewTitle'),
      previewMeta: document.getElementById('aiPreviewMeta'), apply: document.getElementById('aiApply'), discard: document.getElementById('aiDiscard'),
      close: document.getElementById('aiClose'), hd: document.getElementById('aiPanelHd'),
    };
    // 旧版明文 Key 一次性迁移到 sessionStorage，随后删除持久化副本
    const legacyKey = localStorage.getItem(LS.key) || '';
    if (legacyKey){ if (!sessionStorage.getItem(LS.key)) sessionStorage.setItem(LS.key, legacyKey); localStorage.removeItem(LS.key); }
    ui.base.value  = localStorage.getItem(LS.base)  || '';
    ui.key.value   = sessionStorage.getItem(LS.key) || '';
    ui.keySess.checked = !localStorage.getItem(LS.key);
    ui.consent.checked = sessionStorage.getItem(LS.consent) === '1';
    ui.model.value = localStorage.getItem(LS.model) || '';
    setMode(localStorage.getItem(LS.mode) === '3d' ? '3d' : '2d', false);
    // 事件
    ui.base.onchange  = () => localStorage.setItem(LS.base,  ui.base.value.trim());
    ui.key.onchange   = () => {
      const v = ui.key.value.trim();
      if (ui.keySess.checked){ sessionStorage.setItem(LS.key, v); localStorage.removeItem(LS.key); }
      else { localStorage.setItem(LS.key, v); sessionStorage.removeItem(LS.key); }
    };
    ui.keySess.onchange = () => { ui.key.dispatchEvent(new Event('change')); };
    ui.consent.onchange = () => { if (ui.consent.checked) sessionStorage.setItem(LS.consent, '1'); else sessionStorage.removeItem(LS.consent); };
    ui.model.onchange = () => localStorage.setItem(LS.model, ui.model.value.trim());
    ui.m2d.onclick = () => setMode('2d', true);
    ui.m3d.onclick = () => setMode('3d', true);
    ui.close.onclick = closePanel;
    ui.gen.onclick = () => { generate(); };
    ui.apply.onclick = () => { applyPending(); };
    ui.discard.onclick = () => { clearPending(); setStatus('已放弃生成结果', ''); };
    ui.prompt.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter'){ e.preventDefault(); generate(); }
    });
    // 面板拖动（标题栏，排除关闭按钮）
    let drag = null;
    ui.hd.addEventListener('pointerdown', e => {
      if (e.target === ui.close || e.target.closest('#aiClose')) return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      panel.style.right = 'auto';
      ui.hd.setPointerCapture(e.pointerId);
    });
    ui.hd.addEventListener('pointermove', e => {
      if (!drag) return;
      const x = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - drag.dx));
      const y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    });
    ui.hd.addEventListener('pointerup', () => { drag = null; });
  }

  function setMode(m, save){
    if (pendingResult && pendingResult.kind !== m) clearPending();
    mode = m;
    ui.m2d.classList.toggle('on', m === '2d');
    ui.m3d.classList.toggle('on', m === '3d');
    ui.prompt.placeholder = (m === '2d')
      ? '描述要绘制的图形，如：画一个 100×50 的矩形，右上角放一个半径 15 的圆'
      : '描述要建模的形体，如：一个 80×80×30 的底板，中间立一根直径 20 高 60 的圆柱';
    if (save) localStorage.setItem(LS.mode, m);
  }
  let mode = '2d';

  function openPanel(){
    buildUI();
    ui.panel.classList.add('show');
    ui.prompt.focus();
  }
  function closePanel(){ if (ui.panel) ui.panel.classList.remove('show'); }
  function togglePanel(){
    buildUI();
    if (ui.panel.classList.contains('show')) closePanel(); else openPanel();
  }

  function setStatus(msg, kind){
    if (!ui.status) return;
    ui.status.textContent = msg;
    ui.status.className = kind || '';
  }
  function setBusy(on, text){
    busy = on;
    if (ui.gen) ui.gen.disabled = on;
    if (ui.busy){ ui.busy.style.display = on ? 'inline' : 'none'; if (text) ui.busy.textContent = text; }
  }
  function showRaw(text){
    lastRaw = String(text == null ? '' : text);
    if (!ui.rawWrap) return;
    ui.raw.textContent = lastRaw;
    ui.rawWrap.style.display = 'block';
    ui.rawWrap.open = false;
  }

  // ---------- 配置 ----------
  function readConfig(){
    buildUI();
    const baseUrl = (ui.base.value || '').trim();
    const apiKey  = (ui.key.value  || '').trim();
    const model   = (ui.model.value|| '').trim();
    if (!baseUrl)  throw new Error('请先填写 API Base URL（如 https://api.deepseek.com/v1）');
    if (!model)    throw new Error('请先填写模型名（如 deepseek-chat）');
    if (!ui.consent.checked) throw new Error('请先勾选数据发送确认');
    let url = baseUrl.replace(/\/+$/, '');
    if (!/\/chat\/completions$/.test(url)) url += '/chat/completions';
    let parsed;
    try { parsed = new URL(url); } catch(_e){ throw new Error('Base URL 格式不正确'); }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)){
      throw new Error('仅允许 HTTPS 接口；本地 Ollama 可使用 http://localhost 或 http://127.0.0.1');
    }
    if (parsed.username || parsed.password) throw new Error('Base URL 不能包含用户名或密码');
    return { url, apiKey, model };
  }

  // ---------- LLM 调用（OpenAI 兼容 chat/completions） ----------
  async function callLLM(cfg, systemPrompt, userPrompt){
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try{
      res = await fetch(cfg.url, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' },
          cfg.apiKey ? { 'Authorization': 'Bearer ' + cfg.apiKey } : {}),
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user',   content: userPrompt },
          ],
          temperature: 0.2,
          stream: false,
        }),
        signal: ctrl.signal,
      });
    }catch(e){
      if (e && e.name === 'AbortError') throw new Error('请求超时（' + (TIMEOUT_MS/1000) + ' 秒），已取消。可检查网络或换用更快的模型');
      throw new Error('网络请求失败（Failed to fetch）：file:// 页面可能被 CORS 拦截，请换支持 CORS 的服务商，或用本地 Ollama（OLLAMA_ORIGINS=*）');
    }finally{
      clearTimeout(timer);
    }
    if (!res.ok){
      let detail = '';
      try{ detail = (await res.text()).slice(0, 200); }catch(_e){}
      throw new Error('API 返回 HTTP ' + res.status + ' ' + (res.statusText || '') + (detail ? '：' + detail : ''));
    }
    let data;
    try{ data = await res.json(); }
    catch(_e){ throw new Error('API 响应不是合法 JSON'); }
    let content = '';
    try{ content = data.choices[0].message.content; }catch(_e){}
    if (typeof content !== 'string' || !content.trim()) throw new Error('API 响应缺少 choices[0].message.content');
    return content;
  }

  // ---------- JSON 提取与容错 ----------
  // 1) 剥离 markdown 围栏 2) 截取首个 { 到最后一个 } 3) 去尾逗号兜底
  function extractJSON(text){
    let t = String(text == null ? '' : text).trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) t = fence[1].trim();
    const s = t.indexOf('{');
    const e = t.lastIndexOf('}');
    if (s < 0 || e <= s) throw new Error('返回内容中没有找到 JSON 对象（{...}）');
    t = t.slice(s, e + 1);
    try{
      return JSON.parse(t);
    }catch(firstErr){
      // 兜底：去掉尾逗号、单引号包裹的键名不做（风险大），仅处理最常见的尾逗号
      const repaired = t.replace(/,\s*([}\]])/g, '$1');
      try{
        return JSON.parse(repaired);
      }catch(_e){
        throw new Error('返回内容不是合法 JSON（' + String(firstErr.message || firstErr).slice(0, 80) + '），请查看「LLM 原始返回」调试');
      }
    }
  }

  // ---------- 数值/字段纠正 ----------
  function num(v, def){
    if (v == null || v === '') return def;
    const n = Number(v);
    return isFinite(n) ? n : def;
  }
  function numStrict(v, name){
    const n = Number(v);
    if (!isFinite(n)) throw new Error('字段 ' + name + ' 不是有效数字');
    if (Math.abs(n) > MAX_COORD) throw new Error('字段 ' + name + ' 超出范围（±' + MAX_COORD + '）');
    return n;
  }
  function cleanLayer(name){
    const s = String(name == null ? '' : name).replace(/[^\w\-]/g, '');
    return s ? s.slice(0, 31) : AI_LAYER;
  }
  function escapeMText(t){
    return String(t).replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
  }

  // ---------- 2D：JSON → DXF 组码实体 ----------
  // 返回 [{type, groups}]；非法实体跳过（不计入），全部无效则抛错
  function build2DEntities(json){
    const ents = json && Array.isArray(json.entities) ? json.entities : null;
    if (!ents || !ents.length) throw new Error('JSON 中没有 entities 数组');
    if (ents.length > MAX_ENTITIES) throw new Error('entities 数量超过上限（' + MAX_ENTITIES + '）');
    const out = [];
    for (const e of ents){
      if (!e || typeof e !== 'object') continue;
      const layer = cleanLayer(e.layer);
      try{
        switch (e.type){
          case 'line': {
            const x1 = numStrict(e.x1, 'x1'), y1 = numStrict(e.y1, 'y1');
            const x2 = numStrict(e.x2, 'x2'), y2 = numStrict(e.y2, 'y2');
            if (Math.hypot(x2-x1, y2-y1) < 1e-9) continue;
            out.push({ type:'LINE', groups:[
              [0,'LINE'],[8,layer],[10,x1],[20,y1],[30,0],[11,x2],[21,y2],[31,0],
            ]});
            break;
          }
          case 'circle': {
            const cx = numStrict(e.cx, 'cx'), cy = numStrict(e.cy, 'cy');
            const r  = numStrict(e.r, 'r');
            if (!(r > 0)) continue;
            out.push({ type:'CIRCLE', groups:[
              [0,'CIRCLE'],[8,layer],[10,cx],[20,cy],[30,0],[40,r],
            ]});
            break;
          }
          case 'arc': {
            const cx = numStrict(e.cx, 'cx'), cy = numStrict(e.cy, 'cy');
            const r  = numStrict(e.r, 'r');
            if (!(r > 0)) continue;
            let a0 = numStrict(e.startAngle, 'startAngle');
            let a1 = numStrict(e.endAngle, 'endAngle');
            while (a1 <= a0) a1 += 360;              // 保证 start < end
            if (a1 - a0 > 360) a1 = a0 + 360;
            out.push({ type:'ARC', groups:[
              [0,'ARC'],[8,layer],[10,cx],[20,cy],[30,0],[40,r],[50,a0],[51,a1],
            ]});
            break;
          }
          case 'polyline': {
            const pts = normPoints(e.points);
            if (!pts) continue;
            const closed = !!e.closed && pts.length >= 3;
            const g = [[0,'LWPOLYLINE'],[8,layer],[90,pts.length],[70,closed?1:0]];
            for (const p of pts){ g.push([10, p[0]], [20, p[1]]); }
            out.push({ type:'LWPOLYLINE', groups:g });
            break;
          }
          case 'rect': {
            let x = numStrict(e.x, 'x'), y = numStrict(e.y, 'y');
            let w = numStrict(e.w, 'w'), h = numStrict(e.h, 'h');
            if (w < 0){ x += w; w = -w; }             // 负宽高归一化
            if (h < 0){ y += h; h = -h; }
            if (w < 1e-9 || h < 1e-9) continue;
            const g = [[0,'LWPOLYLINE'],[8,layer],[90,4],[70,1],
              [10,x],[20,y],[10,x+w],[20,y],[10,x+w],[20,y+h],[10,x],[20,y+h]];
            out.push({ type:'LWPOLYLINE', groups:g });
            break;
          }
          case 'text': {
            const txt = String(e.text == null ? '' : e.text).slice(0, 500);
            if (!txt) continue;
            const x = numStrict(e.x, 'x'), y = numStrict(e.y, 'y');
            const hgt = Math.max(0.1, Math.min(MAX_COORD, num(e.height, 2.5)));
            out.push({ type:'MTEXT', groups:[
              [0,'MTEXT'],[8,layer],[10,x],[20,y],[30,0],[40,hgt],[71,5],
              [1,escapeMText(txt)],[50, num(e.rotate, 0)],[7,'STANDARD'],[210,0],[220,0],[230,1],
            ]});
            break;
          }
          default:
            continue;   // 未知类型跳过
        }
      }catch(_err){
        continue;       // 单个实体字段非法 → 跳过，不影响其余
      }
    }
    if (!out.length) throw new Error('entities 中没有可识别的图形（支持 line/circle/arc/polyline/rect/text）');
    return out;
  }
  // 点列规整：[[x,y],...] 或 [{x,y},...]；过滤非法点
  function normPoints(raw, minLen){
    if (!Array.isArray(raw)) return null;
    const pts = [];
    for (const p of raw){
      let x, y;
      if (Array.isArray(p)){ x = Number(p[0]); y = Number(p[1]); }
      else if (p && typeof p === 'object'){ x = Number(p.x); y = Number(p.y); }
      else continue;
      if (!isFinite(x) || !isFinite(y)) continue;
      if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) continue;
      pts.push([x, y]);
      if (pts.length >= MAX_POINTS) break;
    }
    const need = minLen || 2;
    return pts.length >= need ? pts : null;
  }

  // ---------- 2D：插入画布（复用现有模型/图层/撤销体系） ----------
  function ensure2DModel(){
    if (state.model) return;
    state.model = { header:{}, layers:{}, blocks:{}, blockBase:{}, entities:[], linetypes:{} };
    state.fileName = 'AI绘图';
    state._dimSeq = 1000;
    state.undoStack = []; state.redoStack = [];
    state.layerVisible = {};
    const sf = document.getElementById('stFile');
    if (sf) sf.textContent = state.fileName;
    const hint = document.getElementById('hint');
    if (hint) hint.style.display = 'none';
  }
  function ensure2DLayer(name, aci){
    const m = state.model;
    if (!m.layers[name]) m.layers[name] = { color: aci, flags: 0, linetype: 'CONTINUOUS' };
    if (!(name in state.layerVisible)) state.layerVisible[name] = true;
  }
  function insert2DEntities(built){
    ensure2DModel();
    ensure2DLayer(AI_LAYER, AI_LAYER_ACI);
    let last = null;
    const added = [];
    for (const b of built){
      const ent = { type: b.type, groups: b.groups.map(g => g.slice()) };
      state.model.entities.push(ent);
      added.push(ent);
      last = ent;
    }
    recAdd(added);
    state.drawables = buildDrawables(state.model);
    computeBounds();
    fitView();
    buildLayerUI();
    const cc = document.getElementById('stCount');
    if (cc) cc.textContent = state.drawables.length;
    clearSelectionPanel();
    if (last){
      const d = state.drawables.find(x => x.source === last);
      if (d) selectEntity(d);
    }
    render();
    return built.length;
  }

  // ---------- 3D：JSON → BufferGeometry src 列表 ----------
  // src 与 c3d_module buildModel 的输入同构：{name, attributes:{position,normal}, index, hex}
  function build3DSrcs(json){
    if (typeof THREE === 'undefined') throw new Error('3D 内核（three.js）未加载');
    const solids = json && Array.isArray(json.solids) ? json.solids : null;
    if (!solids || !solids.length) throw new Error('JSON 中没有 solids 数组');
    if (solids.length > MAX_SOLIDS) throw new Error('solids 数量超过上限（' + MAX_SOLIDS + '）');
    const srcs = [];
    let idx = 0, triTotal = 0;
    for (const s of solids){
      const geos = buildSolidGeometries(s);
      for (const g of geos){
        triTotal += (g.index ? g.index.count : g.attributes.position.count) / 3;
        if (triTotal > 600000) throw new Error('生成三角面数过多（>60 万），请简化描述');
        srcs.push(geoToSrc(g, 'AI_GEN_' + (++idx)));
      }
    }
    if (!srcs.length) throw new Error('solids 中没有可识别的实体（支持 box/cylinder/sphere/cone/torus/extrude）');
    return srcs;
  }
  // 单个 solid → geometry 数组（extrude 多轮廓时可能多个）
  function buildSolidGeometries(s){
    if (!s || typeof s !== 'object') return [];
    const px = num(s.x, 0), py = num(s.y, 0), pz = num(s.z, 0);
    const out = [];
    const push = (g) => { if (g && g.attributes && g.attributes.position && g.attributes.position.count >= 3) out.push(g); };
    switch (s.op){
      case 'box': {
        const w = num(s.w, 0), h = num(s.h, 0), d = num(s.d, 0);
        if (!(w > 0 && h > 0 && d > 0)) return out;
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(px + w/2, py + h/2, pz + d/2);
        push(g);
        break;
      }
      case 'cylinder': {
        const r = num(s.r, 0), h = num(s.h, 0);
        if (!(r > 0 && h > 0)) return out;
        const g = new THREE.CylinderGeometry(r, r, h, 40);
        g.translate(px, py + h/2, pz);
        push(g);
        break;
      }
      case 'sphere': {
        const r = num(s.r, 0);
        if (!(r > 0)) return out;
        const g = new THREE.SphereGeometry(r, 28, 18);
        g.translate(px, py + r, pz);
        push(g);
        break;
      }
      case 'cone': {
        const r = num(s.r, 0), h = num(s.h, 0);
        if (!(r > 0 && h > 0)) return out;
        const g = new THREE.ConeGeometry(r, h, 40);
        g.translate(px, py + h/2, pz);
        push(g);
        break;
      }
      case 'torus': {
        const r = num(s.r, 0), tube = Math.min(num(s.tube, r/4), r);
        if (!(r > 0 && tube > 0)) return out;
        const g = new THREE.TorusGeometry(r, tube, 14, 40);
        g.rotateX(Math.PI/2);                     // 平放（轴向 Y）
        g.translate(px, py + tube, pz);
        push(g);
        break;
      }
      case 'extrude': {
        const depth = num(s.depth, 0);
        if (!(depth > 0)) return out;
        for (const shape of shapesFromProfile(s.profile)){
          const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 40 });
          // 轮廓(X,Y) → 场景(X,Z)，挤出方向 +Z → +Y（先转后抬）
          g.rotateX(Math.PI/2);
          g.translate(px, py + depth, pz);
          push(g);
        }
        break;
      }
      default:
        break;   // 未知 op 忽略
    }
    return out;
  }
  // profile.entities（2D schema 子集）→ THREE.Shape 数组（不支持孔洞，多轮廓各自独立挤出）
  function shapesFromProfile(profile){
    const ents = profile && Array.isArray(profile.entities) ? profile.entities : null;
    if (!ents || !ents.length) throw new Error('extrude 缺少 profile.entities');
    const shapes = [];
    for (const pe of ents){
      if (!pe || typeof pe !== 'object') continue;
      if (pe.type === 'polyline' || pe.type === 'rect'){
        let pts;
        if (pe.type === 'rect'){
          let x = num(pe.x, 0), y = num(pe.y, 0), w = num(pe.w, 0), h = num(pe.h, 0);
          if (w < 0){ x += w; w = -w; }
          if (h < 0){ y += h; h = -h; }
          if (!(w > 0 && h > 0)) continue;
          pts = [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
        } else {
          pts = normPoints(pe.points, 3);
          if (!pts) continue;
        }
        if (pts.length < 3) continue;
        const sh = new THREE.Shape();
        sh.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]);
        sh.closePath();
        shapes.push(sh);
      } else if (pe.type === 'circle'){
        const r = num(pe.r, 0);
        if (!(r > 0)) continue;
        const sh = new THREE.Shape();
        sh.absarc(num(pe.cx, 0), num(pe.cy, 0), r, 0, Math.PI*2, false);
        shapes.push(sh);
      }
      // line/text/arc 不参与轮廓，忽略
    }
    if (!shapes.length) throw new Error('profile 中没有有效轮廓（支持 polyline/rect/circle）');
    return shapes;
  }
  // geometry → c3d buildModel 兼容 src（拷贝数组，断开与临时 geometry 的引用）
  function geoToSrc(g, name){
    const pos = g.attributes.position.array;
    const nrm = g.attributes.normal ? g.attributes.normal.array : null;
    const idx = g.index ? g.index.array : null;
    const src = {
      name,
      attributes: { position: { array: pos.slice() }, normal: nrm ? { array: nrm.slice() } : null },
      index: idx ? { array: idx.slice() } : null,
      hex: AI_HEX,
    };
    g.dispose();
    return src;
  }

  // ---------- 生成预览 ----------
  function clearPending(){
    pendingResult = null;
    if (typeof state !== 'undefined') { state.aiPreview = []; if (typeof render === 'function') render(); }
    if (!ui.preview) return;
    ui.preview.classList.remove('show');
    ui.previewMeta.textContent = '';
  }
  function stagePending(kind, payload, count, summary){
    pendingResult = { kind, payload, count };
    if (kind === '2d' && typeof buildDrawables === 'function'){
      try {
        const base = (typeof state !== 'undefined' && state.model) ? state.model : { header:{}, layers:{}, blocks:{}, blockBase:{}, entities:[], linetypes:{} };
        const tmp = Object.assign({}, base, { entities: payload.map(e => ({ type:e.type, groups:e.groups.map(g => g.slice()) })), blocks: base.blocks || {} });
        state.aiPreview = buildDrawables(tmp);
        if (typeof render === 'function') render();
      } catch(_e) { if (typeof state !== 'undefined') state.aiPreview = []; }
    }
    if (!ui.preview) return;
    ui.previewTitle.textContent = (kind === '2d' ? '2D 生成预览' : '3D 生成预览');
    ui.previewMeta.textContent = '共 ' + count + ' 个对象\n' + summary + '\n确认无误后点击「插入」；不会自动修改当前文件。';
    ui.preview.classList.add('show');
  }
  async function applyPending(){
    if (!pendingResult || busy) return;
    const p = pendingResult;
    setBusy(true, '正在写入…');
    try{
      if (p.kind === '2d'){
        const n = insert2DEntities(p.payload);
        setStatus('✓ 已插入 ' + n + ' 个 2D 实体到「' + AI_LAYER + '」图层，可继续编辑 / 标注 / 导出 DXF', 'ok');
      } else {
        if (!window.CAD3D || !CAD3D.ai) throw new Error('3D 模块未就绪（CAD3D 未加载）');
        const n = CAD3D.ai.add(p.payload, { hex: AI_HEX });
        if (!n) throw new Error('3D 实体全部无效，未能加入场景');
        setStatus('✓ 已插入 ' + n + ' 个 3D 实体（AI_GEN_*），可点选、变换、改色或导出 GLB', 'ok');
      }
      clearPending();
    }catch(e){
      setStatus('✗ ' + (e && e.message ? e.message : String(e)), 'err');
    }finally{
      setBusy(false, '正在写入…');
    }
  }

  // ---------- 主流程 ----------
  async function generate(){
    if (busy) return;
    buildUI();
    const prompt = ui.prompt.value.trim();
    if (!prompt){ setStatus('请先输入图形描述', 'err'); return; }
    let cfg;
    try{ cfg = readConfig(); }
    catch(e){ setStatus(e.message, 'err'); return; }
    setBusy(true, '⏳ 正在请求模型…');
    setStatus('正在请求 ' + cfg.model + ' …', '');
    try{
      const sys = (mode === '2d') ? SYS_2D : SYS_3D;
      const raw = await callLLM(cfg, sys, prompt);
      showRaw(raw);
      setStatus('正在解析几何 JSON…', '');
      const data = extractJSON(raw);
      if (mode === '2d'){
        const built = build2DEntities(data);
        const types = built.reduce((m, e) => { m[e.type] = (m[e.type] || 0) + 1; return m; }, {});
        stagePending('2d', built, built.length, '类型：' + Object.entries(types).map(([k,v]) => k + ' × ' + v).join('，'));
        setStatus('✓ 已生成 ' + built.length + ' 个 2D 实体，请预览后确认插入', 'ok');
      } else {
        if (!window.CAD3D || !CAD3D.ai) throw new Error('3D 模块未就绪（CAD3D 未加载）');
        const srcs = build3DSrcs(data);
        stagePending('3d', srcs, srcs.length, '实体：' + srcs.map(s => s.name).join('，'));
        setStatus('✓ 已生成 ' + srcs.length + ' 个 3D 实体，请预览后确认插入', 'ok');
      }
    }catch(e){
      setStatus('✗ ' + (e && e.message ? e.message : String(e)), 'err');
    }finally{
      setBusy(false, '⏳ 正在请求模型…');
    }
  }

  // ---------- AI 审图解读（Phase A） ----------
  // 把硬规则命中清单 → 喂给 LLM → 返回自然语言评估
  // 返回 Promise<string>。失败 reject（带友好错误信息）。
  async function reviewIssues(issues){
    let cfg;
    try{ cfg = readConfig(); }
    catch(e){ throw new Error('AI 未配置：' + e.message + '（点击工具栏 ✨ AI 绘图 → 填 Base URL / API Key / 模型名）'); }
    const userPrompt = JSON.stringify(issues.map(i => ({
      level: i.level, rule: i.rule, title: i.title, detail: i.detail,
    })));
    return await callLLM(cfg, SYS_REVIEW, userPrompt);
  }

  // ---------- 对外接口（供测试 / 控制台调用） ----------
  window.CADAI = {
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
    setMode: (m) => { buildUI(); setMode(m === '3d' ? '3d' : '2d', true); },
    get mode(){ return mode; },
    get lastRaw(){ return lastRaw; },
    // AI 审图解读（Phase A）
    review: reviewIssues,
    // 测试钩子：纯函数直接暴露
    _test: {
      extractJSON, build2DEntities, build3DSrcs, readConfig,
      SYS_2D, SYS_3D, SYS_REVIEW, LS,
    },
  };

  // DOM 就绪后预置工具栏按钮（脚本位于 body 末尾，DOM 已就绪）
  buildUI();
})();
