// core/experience.js — 首次使用体验增强 V1（2026-12-10）
// 目标：让首次打开 10 秒内知道「能做什么 / 下一步点哪里」。
// 包含：三步引导 · 空状态工作流 · 示例图纸 · 加载阶段进度/超时取消/失败建议 ·
//       工具栏按文件类型分级 · 移动端四操作底栏 · 审查侧栏抽屉把手。
// 隐私：全部本地 DOM 操作，示例图纸内联为字符串，不发起任何网络请求、不上传文件。
(function(){
  'use strict';

  var K_ONBOARD = 'cv_onboard_v1';
  var K_LEAN = 'cv_toolbar_lean_v1';
  var K_SCENE = 'cv_onboard_scene_v1';

  // 示例图纸：最小合法 DXF（R2000），含矩形 + 圆 + 文字 + 线性标注，可触发规范性审查
  var SAMPLE_LINES = [
    '0','SECTION','2','HEADER','9','$ACADVER','1','AC1015','0','ENDSEC',
    '0','SECTION','2','TABLES',
    '0','TABLE','2','LAYER','70','3',
    '0','LAYER','2','0','70','0','62','7','6','CONTINUOUS',
    '0','LAYER','2','OUTLINE','70','0','62','7','6','CONTINUOUS',
    '0','LAYER','2','ANNO','70','0','62','1','6','CONTINUOUS',
    '0','ENDTAB','0','ENDSEC',
    '0','SECTION','2','ENTITIES',
    '0','LINE','8','OUTLINE','10','0','20','0','30','0','11','120','21','0','31','0',
    '0','LINE','8','OUTLINE','10','120','20','0','30','0','11','120','21','80','31','0',
    '0','LINE','8','OUTLINE','10','120','20','80','30','0','11','0','21','80','31','0',
    '0','LINE','8','OUTLINE','10','0','20','80','30','0','11','0','21','0','31','0',
    '0','CIRCLE','8','OUTLINE','10','60','20','40','30','0','40','18',
    '0','TEXT','8','ANNO','10','8','20','88','30','0','40','6','1','BRACKET 120x80',
    '0','TEXT','8','ANNO','10','8','20','-12','30','0','40','4','1','MATERIAL: A6061-T6',
    '0','TEXT','8','ANNO','10','8','20','-20','30','0','40','4','1','QTY: 100',
    '0','ENDSEC','0','EOF'
  ];
  var SAMPLE_DXF = SAMPLE_LINES.join('\r\n');

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }
  function get(id){ return document.getElementById(id); }
  function isMobile(){ return window.innerWidth <= 720; }

  // ---------- 样式 ----------
  function injectStyle(){
    if (get('cvExpStyle')) return;
    var s = document.createElement('style');
    s.id = 'cvExpStyle';
    s.textContent = [
      '.cvOb{position:fixed;inset:0;background:#0b0e13e8;z-index:70;display:flex;align-items:center;justify-content:center;padding:18px}',
      '.cvObCard{background:var(--panel,#22272e);border:1px solid var(--line,#3a414c);border-radius:12px;max-width:640px;width:100%;padding:22px 24px;box-shadow:0 18px 60px #000a}',
      '.cvObCard h1{margin:0 0 4px;font-size:19px;color:var(--txt,#e6e9ef)}',
      '.cvObCard .cvObSub{color:var(--muted,#9aa4b2);font-size:12px;margin-bottom:16px}',
      '.cvObSteps{display:flex;gap:6px;margin-bottom:16px}',
      '.cvObSteps span{flex:1;height:4px;border-radius:3px;background:var(--panel2,#2b313a)}',
      '.cvObSteps span.on{background:var(--accent,#4a9eff)}',
      '.cvObGrid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}',
      '.cvObOpt{background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);border-radius:9px;padding:14px;cursor:pointer;transition:.15s;color:var(--txt,#e6e9ef)}',
      '.cvObOpt:hover,.cvObOpt.sel{border-color:var(--accent,#4a9eff);background:#27405a}',
      '.cvObOpt b{display:block;font-size:14px;margin-bottom:5px}',
      '.cvObOpt small{color:var(--muted,#9aa4b2);line-height:1.55;display:block}',
      '.cvObNote{background:#1b2530;border-left:3px solid var(--accent,#4a9eff);border-radius:5px;padding:9px 11px;font-size:12px;line-height:1.65;color:var(--muted,#9aa4b2);margin:10px 0}',
      '.cvObNote b{color:var(--txt,#e6e9ef)}',
      '.cvObRow{display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}',
      '.cvObRow button{background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);border-radius:6px;padding:8px 14px;cursor:pointer;font-size:13px}',
      '.cvObRow button.primary{background:var(--accent,#4a9eff);border-color:var(--accent,#4a9eff);color:#06243f;font-weight:600}',
      '.cvWel{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto;pointer-events:none}',
      '.cvWelCard{pointer-events:none;background:#22272ef2;border:1px solid var(--line,#3a414c);border-radius:12px;max-width:720px;width:100%;padding:20px 22px;box-shadow:0 12px 40px #0008}',
      '.cvWelCard button{pointer-events:auto}',
      '.cvWelCard h2{margin:0 0 3px;font-size:17px}',
      '.cvWelCard .cvWelSub{color:var(--muted,#9aa4b2);font-size:12px;margin-bottom:14px}',
      '.cvWelSteps{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}',
      '.cvWelStep{background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);border-radius:8px;padding:11px 12px}',
      '.cvWelStep i{font-style:normal;color:var(--accent,#4a9eff);font-size:11px;font-weight:700}',
      '.cvWelStep b{display:block;font-size:13px;margin:3px 0}',
      '.cvWelStep small{color:var(--muted,#9aa4b2);font-size:11px;line-height:1.5;display:block}',
      '.cvWelFormats{display:flex;gap:6px;flex-wrap:wrap;margin-top:14px}',
      '.cvWelFormats span{font-size:11px;background:#1b2530;border:1px solid var(--line,#3a414c);border-radius:20px;padding:4px 9px;color:var(--muted,#9aa4b2)}',
      '.cvWelAct{display:flex;gap:8px;align-items:center;margin-top:14px;flex-wrap:wrap}',
      '.cvWelAct button{background:var(--accent,#4a9eff);color:#06243f;border:none;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer;font-size:13px}',
      '.cvWelAct button.ghost{background:transparent;color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);font-weight:400}',
      '.cvWelPriv{font-size:11px;color:#3ddc84;margin-left:auto}',
      '.cvLoad{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:30;background:#22272ef2;border:1px solid var(--line,#3a414c);border-radius:10px;padding:14px 18px;min-width:280px;max-width:min(90%,420px);box-shadow:0 10px 36px #000a}',
      '.cvLoad b{font-size:13px}',
      '.cvLoad .cvLoadPh{color:var(--accent,#4a9eff);font-size:12px;margin:7px 0}',
      '.cvLoad .cvLoadBar{height:5px;background:var(--panel2,#2b313a);border-radius:4px;overflow:hidden}',
      '.cvLoad .cvLoadBar i{display:block;height:100%;background:var(--accent,#4a9eff);width:0;transition:width .35s}',
      '.cvLoad .cvLoadNote{color:var(--muted,#9aa4b2);font-size:11px;margin-top:8px;line-height:1.5}',
      '.cvLoad button{margin-top:8px;background:transparent;color:var(--danger,#ff5d5d);border:1px solid var(--danger,#ff5d5d);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px}',
      '#cvMoreBtn{order:-1}',
      'body.cvLean #toolbar .grp[data-exp-kit="secondary"]{display:none}',
      '#toolbar .grp[data-exp-kind="3d"][data-hide="1"],#toolbar .grp[data-exp-kind="pdf"][data-hide="1"],#toolbar .grp[data-exp-kind="2d"][data-hide="1"]{display:none}',
      '#cvMobileBar{display:none}',
      '@media(max-width:720px){',
      '  .cvObGrid{grid-template-columns:1fr}',
      '  .cvWelSteps{grid-template-columns:1fr}',
      '  .cvWelPriv{margin-left:0;width:100%}',
      '  #cvMobileBar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:40;background:var(--panel,#22272e);border-top:1px solid var(--line,#3a414c);padding:5px 6px calc(5px + env(safe-area-inset-bottom));gap:4px}',
      '  #cvMobileBar button{flex:1;background:transparent;color:var(--muted,#9aa4b2);border:none;border-radius:7px;padding:7px 2px;font-size:12px;cursor:pointer}',
      '  #cvMobileBar button.active{color:var(--accent,#4a9eff);background:var(--panel2,#2b313a)}',
      '  #status{padding-bottom:calc(4px + 46px)}',
      '  #cadguard-legal-footer{padding-bottom:calc(3px + 46px)}',
      '  #rvSidebar{top:auto !important;bottom:0 !important;height:72vh !important;width:100% !important;max-width:none !important;border-radius:14px 14px 0 0;z-index:45 !important;transform:translateY(100%)}',
      '  #rvSidebar.hidden{transform:translateY(100%) !important}',
      '  #rvSidebar:not(.hidden){transform:translateY(0) !important}',
      '  #rvSidebar.cvDrawerMin{height:38vh !important;bottom:46px !important}',
      '  #cvDrawerHandle{display:block !important}',
      '  #cvMobileBar{z-index:46}',
      '}',
      '#cvDrawerHandle{display:none;text-align:center;padding:6px;color:var(--muted,#9aa4b2);font-size:11px;cursor:pointer;border-bottom:1px solid var(--line,#3a414c);flex:none}',
      '#cvNavRow{display:flex;gap:6px;align-items:center;padding:6px 10px;border-bottom:1px solid rgba(128,128,128,.15);flex:none}',
      '#cvNavRow button{background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);border-radius:5px;padding:3px 9px;cursor:pointer;font-size:11px}',
      '#cvNavRow span{flex:1;text-align:center;color:var(--muted,#9aa4b2);font-size:11px}',
      '.rvFix{background:#182a22;border:1px solid #2c6b48;border-radius:5px;padding:6px 8px;margin:5px 0 0;color:#8ce0ac;font-size:11px;line-height:1.5}',
      '.rvQuick{display:flex;gap:4px;margin-top:5px;flex-wrap:wrap}',
      '.rvQuick button{background:transparent;border:1px solid var(--line,#3a414c);color:var(--muted,#9aa4b2);border-radius:4px;padding:2px 6px;font-size:10px;cursor:pointer}',
      '.rvQuick button:hover{color:var(--txt,#e6e9ef);border-color:var(--accent,#4a9eff)}',
      '.rvItem.rvCur{outline:2px solid var(--accent,#4a9eff);outline-offset:-2px}'
    ].join('\n');
    document.head.appendChild(s);
  }

  // ---------- 首次引导 ----------
  function onboardDone(){ try { localStorage.setItem(K_ONBOARD, '1'); } catch(_e){} }
  function onboardSeen(){ try { return localStorage.getItem(K_ONBOARD) === '1'; } catch(_e){ return false; } }

  function buildOnboard(){
    if (onboardSeen() || get('cvOnboard')) return;
    // 自动化测试环境（navigator.webdriver）默认跳过引导，避免遮挡既有回归；
    // 需要验证引导时用 ?onboard=1 强制显示。
    var force = false;
    try { force = new URLSearchParams(location.search).get('onboard') === '1'; } catch(_e){}
    if (!force && (navigator.webdriver || window.Cypress)){ onboardDone(); return; }
    var scene = '';
    try { scene = localStorage.getItem(K_SCENE) || ''; } catch(_e){}
    var box = document.createElement('div');
    box.id = 'cvOnboard';
    box.className = 'cvOb';
    document.body.appendChild(box);
    var step = 1;
    function render(){
      var head = '<div class="cvObSteps"><span class="' + (step>=1?'on':'') + '"></span><span class="' + (step>=2?'on':'') + '"></span><span class="' + (step>=3?'on':'') + '"></span></div>';
      var body = '';
      if (step === 1){
        body = '<h1>先选一个场景</h1><div class="cvObSub">1 / 3 · 这决定了你会看到哪些工具</div>' + head +
          '<div class="cvObGrid">' +
            '<div class="cvObOpt' + (scene==='2d'?' sel':'') + '" data-scene="2d"><b>📐 机械图纸</b><small>DXF / DWG 二维图纸<br>看图、标注、规范性审查</small></div>' +
            '<div class="cvObOpt' + (scene==='3d'?' sel':'') + '" data-scene="3d"><b>🧊 3D 模型</b><small>STEP / IGES / STL 等<br>旋转、测量、导出</small></div>' +
          '</div>' +
          '<div class="cvObNote">🔒 <b>本地解析，不上传图纸</b>。文件只在你的浏览器里处理。</div>' +
          '<div class="cvObRow"><button data-act="skip">跳过引导</button><button class="primary" data-act="next"' + (scene?'':' disabled') + '>下一步 →</button></div>';
      } else if (step === 2){
        body = '<h1>两个审查入口，各管什么</h1><div class="cvObSub">2 / 3 · 随时可从工具栏进入</div>' + head +
          '<div class="cvObGrid">' +
            '<div class="cvObOpt" style="cursor:default"><b>📐 图纸规范性审查</b><small>检查图纸表达、尺寸、公差、标题栏等是否完整一致。点一下即可运行。</small></div>' +
            '<div class="cvObOpt" style="cursor:default"><b>⚙️ 可加工性审查</b><small>需先确认工艺、材料和批量，再评估难度与成本驱动。未确认不会评分。</small></div>' +
          '</div>' +
          '<div class="cvObNote">两项都是<b>辅助审查</b>，不替代正式技术判定。成本结果始终为<b>相对估算</b>，不展示具体金额。</div>' +
          '<div class="cvObRow"><button data-act="back">← 上一步</button><button class="primary" data-act="next">下一步 →</button></div>';
      } else {
        body = '<h1>三步用完整个流程</h1><div class="cvObSub">3 / 3 · 完成后可在首页打开示例图纸</div>' + head +
          '<div class="cvObNote" style="line-height:2">' +
            '<b>① 打开 / 拖入文件</b> → 本地解析，显示阶段进度<br>' +
            '<b>② 查看并定位问题</b> → 点问题跳到图面，可标记状态<br>' +
            '<b>③ 运行审查并导出</b> → 结果可导出 HTML / CSV / MD' +
          '</div>' +
          '<div class="cvObNote">不强制现在完成所有配置，先打开一张图试试即可。</div>' +
          '<div class="cvObRow"><button data-act="back">← 上一步</button><button class="primary" data-act="done">开始使用</button></div>';
      }
      box.innerHTML = '<div class="cvObCard">' + body + '</div>';
      box.querySelectorAll('.cvObOpt[data-scene]').forEach(function(el){
        el.onclick = function(){
          scene = el.dataset.scene;
          try { localStorage.setItem(K_SCENE, scene); } catch(_e){}
          box.querySelectorAll('.cvObOpt[data-scene]').forEach(function(x){ x.classList.toggle('sel', x === el); });
          var nx = box.querySelector('[data-act="next"]'); if (nx) nx.disabled = false;
        };
      });
      box.querySelectorAll('[data-act]').forEach(function(b){
        b.onclick = function(){
          var a = b.dataset.act;
          if (a === 'next'){ step = Math.min(3, step + 1); render(); }
          else if (a === 'back'){ step = Math.max(1, step - 1); render(); }
          else { onboardDone(); box.remove(); applyToolkit(currentKind()); }
        };
      });
    }
    render();
  }

  // ---------- 空状态三步工作流 ----------
  function buildWelcome(){
    if (get('cvWelcome')) return;
    var stage = get('stage'); if (!stage) return;
    var el = document.createElement('div');
    el.id = 'cvWelcome';
    el.className = 'cvWel';
    el.innerHTML = '<div class="cvWelCard">' +
      '<h2>10 秒上手：打开 → 查看 → 审查</h2>' +
      '<div class="cvWelSub">首次使用可从这里开始，也可以直接把文件拖进窗口</div>' +
      '<div class="cvWelSteps">' +
        '<div class="cvWelStep"><i>STEP 1</i><b>📂 上传或拖入文件</b><small>点工具栏「打开」，或直接拖入</small></div>' +
        '<div class="cvWelStep"><i>STEP 2</i><b>🔍 查看并标注问题</b><small>点问题跳到图面，支持绘图/标注</small></div>' +
        '<div class="cvWelStep"><i>STEP 3</i><b>📤 运行审查并导出</b><small>两个审查入口，结果可导出</small></div>' +
      '</div>' +
      '<div class="cvWelFormats">' +
        '<span>2D：DXF / DWG</span><span>3D：STEP / IGES / STL / OBJ / GLB …</span>' +
        '<span>PDF 图纸（查看/导出PNG）</span>' +
      '</div>' +
      '<div class="cvWelAct">' +
        '<button id="cvSampleBtn">📄 打开示例图纸</button>' +
        '<button class="ghost" id="cvGuideBtn">？ 看一遍引导</button>' +
        '<span class="cvWelPriv">🔒 本地解析，不上传图纸</span>' +
      '</div>' +
    '</div>';
    stage.appendChild(el);
    get('cvSampleBtn').onclick = openSample;
    get('cvGuideBtn').onclick = function(){ if (get('cvOnboard')) get('cvOnboard').remove(); try { localStorage.removeItem(K_ONBOARD); } catch(_e){} buildOnboard(); };
  }
  function hasDocument(){
    try {
      if (window.CADPDF && CADPDF.isActive()) return true;
      if (typeof state !== 'undefined' && state.drawables && state.drawables.length) return true;
      if (document.getElementById('stFile') && document.getElementById('stFile').textContent !== '无') return true;
    } catch(_e){}
    return false;
  }
  function syncWelcome(){
    var w = get('cvWelcome'); if (!w) return;
    w.style.display = hasDocument() ? 'none' : '';
  }

  function openSample(){
    try {
      var dt = new DataTransfer();
      dt.items.add(new File([SAMPLE_DXF], '示例图纸-支架.dxf', { type: 'application/dxf' }));
      var fi = get('fileInput');
      fi.files = dt.files;
      fi.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch(_e){
      if (typeof showModal === 'function') showModal('示例图纸无法打开', '<p>当前浏览器不支持以脚本方式载入示例文件，请点「打开」选择一个 DXF 文件。</p>');
      return false;
    }
  }

  // ---------- 加载阶段进度 ----------
  // 所有阶段定时器统一登记；每次 beginLoad 递增序号，旧序号的回调即使未被 clear 也不会修改当前进度。
  var loadEl = null, loadTimers = [], loadSeq = 0, loadStart = 0, activeReader = null, loadFile = null;
  function clearLoadTimers(){
    loadTimers.forEach(function(t){ clearTimeout(t); });
    loadTimers = [];
  }
  function ensureLoadEl(){
    if (loadEl) return loadEl;
    var stage = get('stage'); if (!stage) return null;
    loadEl = document.createElement('div');
    loadEl.id = 'cvLoad';
    loadEl.className = 'cvLoad';
    loadEl.style.display = 'none';
    loadEl.innerHTML = '<b id="cvLoadTitle">正在打开文件</b>' +
      '<div class="cvLoadPh" id="cvLoadPhase">① 读取文件…</div>' +
      '<div class="cvLoadBar"><i id="cvLoadBarFill"></i></div>' +
      '<div class="cvLoadNote" id="cvLoadNote">🔒 本地解析，不会上传文件，也不会发送到任何服务器。</div>' +
      '<button id="cvLoadCancel" style="display:none">取消等待</button>';
    stage.appendChild(loadEl);
    get('cvLoadCancel').onclick = function(){
      try { if (activeReader) activeReader.abort(); } catch(_e){}
      endLoad();
      if (typeof showModal === 'function') showModal('已取消等待', '<p>已停止等待本次文件加载。若页面仍无响应，请刷新页面后重试。</p>');
    };
    return loadEl;
  }
  function phase(n, txt, pct){
    var p = get('cvLoadPhase'), f = get('cvLoadBarFill');
    if (p) p.textContent = n + ' ' + txt;
    if (f) f.style.width = pct + '%';
  }
  function beginLoad(file, reader){
    ensureLoadEl();
    clearLoadTimers();
    var seq = ++loadSeq;
    loadFile = file || null;
    activeReader = reader || null;
    loadStart = Date.now();
    if (loadEl) loadEl.style.display = '';
    phase('①', '读取文件…', 12);
    var later = function(ms, fn){ loadTimers.push(setTimeout(function(){ if (seq === loadSeq) fn(); }, ms)); };
    later(700, function(){ phase('②', '解析格式…', 38); });
    later(2200, function(){ phase('③', '识别实体…', 66); });
    later(10000, function(){
      phase('④', '渲染图面…（处理时间较长）', 86);
      var note = get('cvLoadNote');
      if (note) note.innerHTML = '🔒 当前操作不会上传文件，可以继续等待或取消。';
      var c = get('cvLoadCancel'); if (c) c.style.display = '';
    });
    // 3 秒后明确提示「正在处理」，避免用户误以为卡死
    later(3000, function(){
      if (!loadEl || loadEl.style.display === 'none') return;
      var t = get('cvLoadTitle'); if (t) t.textContent = '正在处理：' + (file ? file.name : '文件');
    });
    return seq;
  }
  function endLoad(seq){
    if (seq != null && seq !== loadSeq) return;  // 旧加载的完成信号不干扰新加载
    clearLoadTimers();
    activeReader = null; loadFile = null;
    if (loadEl) loadEl.style.display = 'none';
    syncWelcome();
  }
  function loadDone(seq){ endLoad(seq); }
  function loadFail(reason, file, seq){
    if (seq != null && seq !== loadSeq) return;
    endLoad(seq);
    var name = (file && file.name) || (loadFile && loadFile.name) || '';
    var ext = (name.split('.').pop() || '').toLowerCase();
    var advice = {
      dwg: '请确认 DWG 版本在 R13～R2018 之间；若文件损坏，可先用 CAD 另存为 DXF R2000 再试。',
      dxf: '请用文本编辑器检查文件开头是否为 0/SECTION，确认未被加密或截断；可另存为 DXF R2000。',
      step: '请确认 STEP 文件完整（以 END-ISO-10303-21; 结尾）；大型装配体建议先拆分。',
      stp: '请确认 STEP 文件完整；大型装配体建议先拆分。',
      iges: '请确认 IGES 文件未损坏，或另存为 STEP/STL。',
      pdf: '请确认 PDF 未加密、未损坏；扫描件 PDF 仅支持查看，不含可解析的矢量图元。',
      stl: '请确认 STL 文件未截断；二进制 STL 需完整下载后再打开。'
    }[ext] || '请确认文件格式受支持且文件完整；可另存为 DXF R2000 或 STEP 后重试。';
    var msg = '<p>文件 <b>' + esc(name || '未知文件') + '</b> 解析失败。</p>' +
      '<p>' + esc(reason || '格式无法识别或内容损坏') + '</p>' +
      '<div class="cvObNote"><b>建议：</b>' + esc(advice) + '</div>';
    if (typeof showModal === 'function') showModal('解析失败', msg);
    else window.alert('解析失败：' + (reason || '未知原因') + '\n' + advice);
  }

  // ---------- 工具栏按文件类型分级 ----------
  function classify(name){
    var ext = String(name || '').split('.').pop().toLowerCase();
    if (ext === 'dxf' || ext === 'dwg') return '2d';
    if (ext === 'pdf') return 'pdf';
    if (['step','stp','iges','igs','stl','obj','gltf','glb','ply','dae','3mf','fbx','brep','brp'].indexOf(ext) >= 0) return '3d';
    return '2d';
  }
  var _kind = '2d';
  function currentKind(){ return _kind; }
  function tagToolbars(){
    var groups = document.querySelectorAll('#toolbar .grp');
    groups.forEach(function(g){
      if (g.dataset.expKit) return;
      var html = g.innerHTML || '';
      if (/tLine|tRect|tCircle|tArc|tPoly|tText|layerSel|btnAddLayer|btnSnap/.test(html)) g.dataset.expKit = 'secondary';
      else if (/tDim|tLeader/.test(html)) g.dataset.expKit = 'secondary';
      else if (/btnBrush|btnOffset|btnRotate|btnArray/.test(html)) g.dataset.expKit = 'secondary';
      else g.dataset.expKit = 'primary';
      // 3D/PDF 专属工具组由 renderer / pdf-viewer 动态注入，用选择器识别；2D 绘图组在 3D/PDF 下隐藏
      if (/tLine|tRect|tCircle|tDim|tLeader|btnBrush|btnOffset|layerSel/.test(html)) g.dataset.expKind = '2d';
      else if (/btnFit|btnZin|btnZout|btnHome/.test(html)) g.dataset.expKind = 'all';
      else g.dataset.expKind = 'all';
    });
  }
  function applyToolkit(kind){
    _kind = kind || '2d';
    tagToolbars();
    document.querySelectorAll('#toolbar .grp[data-exp-kind="2d"]').forEach(function(g){
      g.dataset.hide = (_kind === '3d' || _kind === 'pdf') ? '1' : '0';
    });
    var b = get('cvMoreBtn');
    if (b) b.textContent = document.body.classList.contains('cvLean') ? '⚙ 更多工具' : '⚙ 精简工具';
  }
  function initToolbarToggle(){
    var tb = get('toolbar'); if (!tb || get('cvMoreBtn')) return;
    var b = document.createElement('button');
    b.className = 'tb'; b.id = 'cvMoreBtn';
    b.title = '折叠/展开绘图、标注、编辑等次要工具';
    var lean = false;
    try { lean = localStorage.getItem(K_LEAN) === '1'; } catch(_e){}
    if (lean) document.body.classList.add('cvLean');
    b.onclick = function(){
      lean = !lean;
      document.body.classList.toggle('cvLean', lean);
      try { localStorage.setItem(K_LEAN, lean ? '1' : '0'); } catch(_e){}
      applyToolkit(currentKind());
    };
    tb.appendChild(b);
    applyToolkit(currentKind());
  }

  // ---------- 移动端四操作底栏 ----------
  function initMobileBar(){
    if (get('cvMobileBar')) return;
    var bar = document.createElement('div');
    bar.id = 'cvMobileBar';
    bar.innerHTML = '<button data-m="file">📂 文件</button><button data-m="view">🔍 查看</button>' +
      '<button data-m="issues">⚠ 问题</button><button data-m="export">📤 导出</button>';
    document.body.appendChild(bar);
    bar.querySelectorAll('button').forEach(function(b){
      b.onclick = function(){
        var m = b.dataset.m;
        bar.querySelectorAll('button').forEach(function(x){ x.classList.toggle('active', x === b); });
        if (m === 'file'){ var op = get('btnOpen'); if (op) op.click(); }
        else if (m === 'view'){
          var sb0 = get('rvSidebar'); if (sb0) sb0.classList.add('hidden');
          if (window.CADPDF && CADPDF.isActive() && typeof CADPDF.fit === 'function') CADPDF.fit();
          else if (typeof fitView === 'function') fitView();
        }
        else {
          var sb = get('rvSidebar');
          if (!sb || sb.classList.contains('hidden')){
            if (typeof showModal === 'function') showModal('请先运行审查', '<p>请点工具栏的「📐 图纸规范性审查」或「⚙️ 可加工性审查」，完成后即可在这里查看问题。</p>');
          } else {
            sb.classList.remove('hidden', 'cvDrawerMin');
            if (m === 'export'){
              var exp = sb.querySelector('#rvExpMerged') || sb.querySelector('#rvExpHtml');
              if (exp) exp.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }
          }
        }
      };
    });
  }

  // ---------- 审查侧栏：抽屉把手 + 问题导航 ----------
  function enhanceReview(){
    var mo = new MutationObserver(function(){
      var sb = get('rvSidebar');
      if (!sb || sb.dataset.expEnhanced) return;
      sb.dataset.expEnhanced = '1';
      var head = sb.querySelector('#rvHead');
      if (head){
        var h = document.createElement('div');
        h.id = 'cvDrawerHandle';
        h.textContent = '━ 点击展开 / 收起 ━';
        h.onclick = function(){ sb.classList.toggle('cvDrawerMin'); };
        sb.insertBefore(h, head);
      }
      var nav = document.createElement('div');
      nav.id = 'cvNavRow';
      nav.innerHTML = '<button id="cvPrevIssue" title="上一个问题（←）">← 上一个</button>' +
        '<span id="cvNavInfo">当前问题 0 / 0</span>' +
        '<button id="cvNextIssue" title="下一个问题（→）">下一个 →</button>';
      var pane = sb.querySelector('#rvPaneRules');
      if (pane) sb.insertBefore(nav, pane);
      get('cvPrevIssue').onclick = function(){ window.CADExperience && CADExperience.navIssue(-1); };
      get('cvNextIssue').onclick = function(){ window.CADExperience && CADExperience.navIssue(1); };
    });
    mo.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('keydown', function(e){
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      var tag = (e.target && e.target.tagName) || '';
      if (/INPUT|SELECT|TEXTAREA/.test(tag) || (e.target && e.target.isContentEditable)) return;
      var sb = get('rvSidebar'); if (!sb || sb.classList.contains('hidden')) return;
      e.preventDefault();
      window.CADExperience && CADExperience.navIssue(e.key === 'ArrowLeft' ? -1 : 1);
    });
  }

  var _navIdx = -1;
  function navIssue(delta){
    var sb = get('rvSidebar'); if (!sb) return;
    var items = Array.prototype.slice.call(sb.querySelectorAll('#rvList .rvItem'));
    if (!items.length) return;
    _navIdx = (_navIdx + delta + items.length) % items.length;
    items.forEach(function(el, i){ el.classList.toggle('rvCur', i === _navIdx); });
    var it = items[_navIdx];
    it.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    it.click();  // 复用规则引擎已有的 focusEnt 定位逻辑
    var info = get('cvNavInfo'); if (info) info.textContent = '当前问题 ' + (_navIdx + 1) + ' / ' + items.length;
  }
  function resetNav(){ _navIdx = -1; var info = get('cvNavInfo'); if (info) info.textContent = '当前问题 0 / 0'; }

  // ---------- 暴露 API ----------
  window.CADExperience = {
    beginLoad: beginLoad,
    loadDone: loadDone,
    loadFail: loadFail,
    classify: classify,
    applyToolkit: applyToolkit,
    currentKind: currentKind,
    openSample: openSample,
    SAMPLE_DXF: SAMPLE_DXF,
    navIssue: navIssue,
    resetNav: resetNav,
    syncWelcome: syncWelcome
  };

  function init(){
    injectStyle();
    buildOnboard();
    buildWelcome();
    initToolbarToggle();
    initMobileBar();
    enhanceReview();
    syncWelcome();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
