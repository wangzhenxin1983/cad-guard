// CAD3D 模块 —— 合并版 3D 视图 V1.3.3（自包含，注入全屏覆盖层，不触碰 2D 管线）
// V1.1.0 新增：
//   ① 多格式打开：STEP/STP · IGES/IGS · STL · OBJ · GLTF/GLB · PLY · DAE · 3MF · FBX
//   ② 基本编辑：点选高亮 / 变换手柄(移动M·旋转R·缩放S) / 复制 / 删除 / 重置变换 /
//      改色 / Ctrl+Z 撤销 / 导出 GLB
// V1.2.0 新增：
//   ③ AI 建模接入：CAD3D.ai.add(srcs) 把 AI 生成的几何 src 加入现有场景（不清空、可撤销）
// 依赖全局（由单文件构建按序内联）：
//   THREE / THREE.OrbitControls / THREE.TransformControls / THREE.GLTFExporter
//   THREE.STLLoader / THREE.OBJLoader / THREE.GLTFLoader / THREE.PLYLoader
//   THREE.ColladaLoader / THREE.ThreeMFLoader / THREE.FBXLoader / THREE.TGALoader
//   fflate / occtimportjs / OCCT_WASM_BASE64
// 约束：file:// 双击直开，无 fetch / 无 ES module / 无 Worker；仅 FileReader + 全局 THREE。
'use strict';
(function(){
  if (window.CAD3D) return;   // 防重复注入
  const MODULE_VERSION = window.CAD_APP_VERSION || '1.7.1';
  const EXT_RE = /\.(step|stp|iges|igs|stl|obj|gltf|glb|ply|dae|3mf|fbx|brep|brp|sldprt|sldasm|slddrw|prt|asm|drw|creo|x_t|x_b|sat|sab|ifc)$/i;
  // 真正能被 occt-import-js 直接解析的格式（专有格式会触发引导提示）
  const EXT_PARSEABLE = /\.(step|stp|iges|igs|stl|obj|gltf|glb|ply|dae|3mf|fbx|brep|brp)$/i;
  // 专有格式 → 引导用户导出 STEP
  const EXT_PROPRIETARY = /\.(sldprt|sldasm|slddrw|prt|asm|drw|creo|x_t|x_b|sat|sab|ifc)$/i;
  const EXT_3D_TEXT = '（3D 支持 .step/.stp/.iges/.igs/.stl/.obj/.gltf/.glb/.ply/.dae/.3mf/.fbx/.brep）；SolidWorks/Creo/Parasolid/ACIS 格式请先导出 STEP。';
  const EDGE_THRESH = 25;         // 边线二面角阈值(度)
  const EDGE_AUTO_OFF = 200000;   // 超过此三角面数自动关边线
  const FILE_WARN = 50 * 1024 * 1024;
  const FILE_HARD = 250 * 1024 * 1024;
  const FORMAT_LIMIT = { step: 200, stp: 200, iges: 200, igs: 200, stl: 120, obj: 120, gltf: 150, glb: 150, ply: 150, dae: 150, '3mf': 150, fbx: 150 };
  const MB = 1024 * 1024;
  const SEL_EMISSIVE = 0x2f5cc4;  // 选中高亮（emissive 提亮）
  let renderer=null, scene=null, camera=null, controls=null, gridHelper=null;
  let modelGroup=null, occt=null, curMeshes=[], curSrcs=null;
  let wireMode=false, edgesOn=true, gridOn=true, glReady=false, panMode=false, rafId=0;
  let tcontrols=null, gmode='translate', selIdx=-1, lastFmt='';
  let totalTriCount=0, loadSeq=0, activeFileSize=0;
  let measureMode=false, measurePts=[], measureGroup=null;
  const undoStack = [];
  const raycaster = new THREE.Raycaster();
  let ui = {};

  // ---------- 覆盖层 DOM ----------
  function buildUI(){
    const ov = document.createElement('div');
    ov.id = 'c3dOverlay';
    ov.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:#1e2430;'
      + 'font-family:"Segoe UI","Microsoft YaHei",sans-serif;color:#d8e0ec;font-size:13px;'
      + 'flex-direction:column;';
    ov.innerHTML =
      '<div id="c3dToolbar" style="min-height:42px;background:#272e3d;border-bottom:1px solid #3a4557;display:flex;align-items:center;gap:8px;row-gap:6px;padding:8px 12px;user-select:none;flex-wrap:wrap;flex:none">'
      +  '<span style="font-weight:600;align-self:center"><b style="color:#3d8bfd">机械图纸</b>智能审查平台 · 3D 模式 <span style="color:#8b96a8;font-weight:400;font-size:11px">V' + MODULE_VERSION + '</span></span>'
      +  '<button class="c3d-btn" data-act="fit">⤢ 适应视图</button>'
      +  '<select id="c3dViewSel" class="c3d-btn" title="标准视图"><option value="iso">等轴测</option><option value="front">前视</option><option value="back">后视</option><option value="left">左视</option><option value="right">右视</option><option value="top">俯视</option></select>'
      +  '<button class="c3d-btn" data-act="png" title="将当前 3D 视图保存为 PNG">⬇ 截图</button>'
      +  '<button class="c3d-btn" data-act="measure" title="两点距离测量：点击模型表面两点（单位 mm）">📏 测量</button>'
      +  '<button class="c3d-btn" data-act="clearMeasure" title="清除所有测量标记">🧹 清测量</button>'
      +  '<button class="c3d-btn" data-act="pan" title="平移模式：激活后左键拖动=平移（右键被手势软件劫持时的替代）">✥ 平移模式</button>'
      +  '<button class="c3d-btn on" data-act="edges">边线</button>'
      +  '<button class="c3d-btn on" data-act="grid">网格</button>'
      +  '<button class="c3d-btn" data-act="wire">线框</button>'
      +  '<button class="c3d-btn" data-act="list">模型列表</button>'
      +  '<span class="c3d-sep"></span>'
      +  '<button class="c3d-btn ed" data-act="gmove" title="移动选中模型（快捷键 M）">✥ 移动</button>'
      +  '<button class="c3d-btn ed" data-act="grot" title="旋转选中模型（快捷键 R）">⟳ 旋转</button>'
      +  '<button class="c3d-btn ed" data-act="gscl" title="缩放选中模型（快捷键 S）">⤡ 缩放</button>'
      +  '<button class="c3d-btn ed" data-act="dup" title="原地克隆选中模型（带微偏移）">⧉ 复制</button>'
      +  '<button class="c3d-btn ed" data-act="del" title="删除选中模型（Delete）">✕ 删除</button>'
      +  '<button class="c3d-btn ed" data-act="reset" title="恢复加载时的位置/姿态">↺ 重置</button>'
      +  '<label class="c3d-btn ed" id="c3dColorLbl" title="修改选中模型颜色">🎨 <input type="color" id="c3dColor" value="#9aa4b2"></label>'
      +  '<select id="c3dExportSel" class="c3d-btn" title="将当前场景导出为多种格式（含全部编辑）">'
      +    '<option value="" selected>⬇ 导出模型…</option>'
      +    '<option value="glb">⬇ 导出 GLB  (web/3D打印通用)</option>'
      +    '<option value="stl">⬇ 导出 STL  (工业级三角网格，所有CAD支持)</option>'
      +    '<option value="step">⬇ 导出 STEP (AP214 三角网格，CAD标准交换)</option>'
      +    '<option value="obj">⬇ 导出 OBJ  (通用3D交换格式)</option>'
      +  '</select>'
      +  '<button class="c3d-btn" data-act="review-standard" title="图纸规范性审查（不评价设计意图）">📐 图纸规范性审查</button>'
      +  '<button class="c3d-btn" data-act="review-mfg" title="可加工性审查（需先确认加工方式）">⚙️ 可加工性审查</button>'
      +  '<span class="c3d-sep"></span>'
      +  '<span id="c3dFile" style="color:#8b96a8;font-size:12px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>'
      +  '<button class="c3d-btn" data-act="back" style="border-color:#ff9f43;color:#ff9f43;margin-left:auto">✕ 返回 2D</button>'
      + '</div>'
      + '<div id="c3dMain" style="position:relative;flex:1;overflow:hidden">'
      +  '<canvas id="c3dGl" style="display:block;outline:none"></canvas>'
      +  '<div id="c3dWelcome" style="display:none;position:absolute;inset:0;flex-direction:column;align-items:center;justify-content:center;z-index:40;pointer-events:none">'
      +   '<div style="background:rgba(39,46,61,.96);border:1px solid #3a4557;border-radius:12px;padding:22px 32px;max-width:460px;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.35)">'
      +    '<div style="font-size:17px;font-weight:600;margin-bottom:8px"><b style="color:#3d8bfd">机械图纸</b>智能审查平台 · 3D 模式 <span style="color:#8b96a8;font-weight:400;font-size:12px">V' + MODULE_VERSION + '</span></div>'
      +    '<div style="color:#8b96a8;font-size:12px;line-height:2">支持格式：STEP/STP · IGES/IGS · STL · OBJ · GLTF/GLB · PLY · DAE · 3MF · FBX<br>'
      +    '点选模型后可 移动(M) / 旋转(R) / 缩放(S) / 改色 / 复制 / 删除 / 重置，Ctrl+Z 撤销<br>支持两点距离测量、标准视图和 PNG 截图；编辑完成可「⬇ 导出 GLB」保存</div>'
      +   '</div>'
      +  '</div>'
      +  '<div id="c3dPanel" style="display:none;position:absolute;top:10px;right:10px;width:250px;max-height:calc(100% - 22px);background:rgba(39,46,61,.94);border:1px solid #3a4557;border-radius:8px;flex-direction:column;backdrop-filter:blur(4px)">'
      +   '<div id="c3dPanelHd" style="padding:8px 12px;border-bottom:1px solid #3a4557;font-weight:600;display:flex;justify-content:space-between;align-items:center;cursor:pointer"><span>模型结构</span><span id="c3dCnt" style="color:#8b96a8;font-weight:400;font-size:11px"></span></div>'
      +   '<div id="c3dList" style="overflow-y:auto;padding:4px 0"></div>'
      +  '</div>'
      +  '<div id="c3dLoading" style="display:none;position:absolute;inset:0;background:rgba(20,25,34,.72);flex-direction:column;gap:14px;align-items:center;justify-content:center;z-index:50">'
      +   '<div style="width:34px;height:34px;border:3px solid #3a4557;border-top-color:#3d8bfd;border-radius:50%;animation:c3dsp 1s linear infinite"></div>'
      +   '<div id="c3dLoadText" style="font-size:13px">正在解析…</div>'
      +   '<button id="c3dCancelLoad" class="c3d-btn" style="display:none">取消加载</button>'
      +  '</div>'
      +  '<div id="c3dToast" style="position:absolute;top:54px;left:50%;transform:translateX(-50%);z-index:60;background:#2f3849;border:1px solid #3a4557;border-radius:7px;padding:9px 18px;font-size:12.5px;display:none;max-width:70%"></div>'
      + '</div>'
      + '<div style="height:24px;background:#272e3d;border-top:1px solid #3a4557;display:flex;align-items:center;gap:18px;padding:0 12px;font-size:11.5px;color:#8b96a8;user-select:none;white-space:nowrap;overflow:hidden">'
      +  '<span>模型数 <b id="c3dStM" style="color:#d8e0ec;font-weight:500">-</b></span>'
      +  '<span>三角面 <b id="c3dStT" style="color:#d8e0ec;font-weight:500">-</b></span>'
      +  '<span>尺寸 <b id="c3dStS" style="color:#d8e0ec;font-weight:500">-</b></span>'
      +  '<span>解析耗时 <b id="c3dStTime" style="color:#d8e0ec;font-weight:500">-</b></span>'
      +  '<span style="margin-left:auto">左键旋转 · 右键/中键平移 · 滚轮缩放 · F 适应视图 · 点选模型可编辑（M/R/S 移动/旋转/缩放 · Ctrl+Z 撤销）</span>'
      + '</div>'
      + '<style>'
      + '.c3d-btn{background:#2f3849;border:1px solid #3a4557;color:#d8e0ec;padding:4px 11px;border-radius:5px;cursor:pointer;font-size:12px;white-space:nowrap;font-family:inherit}'
      + '.c3d-btn:hover{border-color:#3d8bfd;color:#fff}'
      + '.c3d-btn.on{background:#3d8bfd;border-color:#3d8bfd;color:#fff}'
      + '.c3d-btn.dis{opacity:.4;pointer-events:none}'
      + '.c3d-sep{width:1px;height:22px;background:#3a4557;flex:none;margin:0 2px}'
      + '#c3dColor{width:20px;height:15px;padding:0;border:none;background:none;cursor:pointer;vertical-align:-2px}'
      + '@keyframes c3dsp{to{transform:rotate(360deg)}}'
      + '</style>';
    document.body.appendChild(ov);
    ui = {
      ov, canvas: ov.querySelector('#c3dGl'), main: ov.querySelector('#c3dMain'),
      panel: ov.querySelector('#c3dPanel'), list: ov.querySelector('#c3dList'),
      cnt: ov.querySelector('#c3dCnt'), loading: ov.querySelector('#c3dLoading'),
      loadText: ov.querySelector('#c3dLoadText'), cancel: ov.querySelector('#c3dCancelLoad'),
      toast: ov.querySelector('#c3dToast'),
      file: ov.querySelector('#c3dFile'), welcome: ov.querySelector('#c3dWelcome'), viewSel: ov.querySelector('#c3dViewSel'),
      color: ov.querySelector('#c3dColor'), colorLbl: ov.querySelector('#c3dColorLbl'),
      stM: ov.querySelector('#c3dStM'), stT: ov.querySelector('#c3dStT'),
      stS: ov.querySelector('#c3dStS'), stTime: ov.querySelector('#c3dStTime'),
      exportSel: ov.querySelector('#c3dExportSel'),
    };
    ov.querySelectorAll('.c3d-btn').forEach(b => b.onclick = () => act(b.dataset.act));
    let colorUndoStart = null;
    ui.color.addEventListener('focus', () => {
      const m = selEntry();
      colorUndoStart = (m && m.mesh.material && m.mesh.material.color) ? { m, hex: m.mesh.material.color.getHex() } : null;
    });
    ui.color.addEventListener('input', () => { if (selIdx >= 0) setSelColor(ui.color.value, false); });
    ui.color.addEventListener('change', () => {
      const m = selEntry();
      if (!m || !m.mesh.material || !m.mesh.material.color) return;
      const before = (colorUndoStart && colorUndoStart.m === m) ? colorUndoStart.hex : null;
      const after = m.mesh.material.color.getHex();
      if (before !== null && before !== after){
        pushUndo('改色', () => {
          m.mesh.material.color.setHex(before);
          m.color = before;
          buildMeshList(); updateEditUI();
        });
      }
      colorUndoStart = { m, hex: after };
    });
    ov.addEventListener('contextmenu', e => e.preventDefault());
    ov.querySelector('#c3dPanelHd').onclick = () => ui.panel.style.display = 'none';
    // 覆盖层上的拖放（2D stage 被盖住，需自接）
    ['dragover','drop'].forEach(ev => ov.addEventListener(ev, e => {
      e.preventDefault();
      if (ev === 'drop' && e.dataTransfer.files[0]) open(e.dataTransfer.files[0]);
    }));
    window.addEventListener('keydown', e => {
      if (!isActive()) return;
      const tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable)) return;
      const k = e.key;
      if ((k === 'f' || k === 'F') && !e.ctrlKey && !e.metaKey) fitView();
      else if (k === 'm' || k === 'M') setGizmoMode('translate');
      else if (k === 'r' || k === 'R') setGizmoMode('rotate');
      else if (k === 's' || k === 'S') setGizmoMode('scale');
      else if (k === 'Escape') setSelect(null);
      else if (k === 'Delete' && selIdx >= 0) deleteSelected();
      else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z') && !e.shiftKey){ e.preventDefault(); doUndo(); }
    });
    window.addEventListener('resize', () => { if (isActive() && glReady) onResize(); });
    ui.cancel.addEventListener('click', cancelLoad);
    ui.viewSel.addEventListener('change', () => setView(ui.viewSel.value));
    if (ui.exportSel) ui.exportSel.addEventListener('change', () => {
      const fmt = ui.exportSel.value;
      if (!fmt) return;
      doExportUI(fmt);
      ui.exportSel.value = '';
    });
    ui.canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault(); glReady = false;
      if (rafId){ cancelAnimationFrame(rafId); rafId = 0; }
      toast('显卡上下文已丢失，正在等待浏览器恢复…', true);
    });
    ui.canvas.addEventListener('webglcontextrestored', () => {
      glReady = true;
      toast('显卡上下文已恢复');
      onResize(); startAnimate();
    });
    bindPick();
  }

  function act(a){
    if (a === 'back'){ hide(); return; }
    if (a === 'fit'){ fitView(); return; }
    if (a === 'png'){ screenshotPNG(); return; }
    if (a === 'measure'){ measureMode = !measureMode; measurePts = []; btn('measure', measureMode); toast(measureMode ? '测量模式：点击模型表面两个点' : '已退出测量模式'); return; }
    if (a === 'clearMeasure'){ clearMeasurements(); toast('已清除测量标记'); return; }
    if (a === 'pan'){ panMode = !panMode; btn('pan', panMode);
      if (glReady) controls.mouseButtons.LEFT = panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; return; }
    if (a === 'edges'){ edgesOn = !edgesOn; btn('edges', edgesOn);
      curMeshes.forEach(m => { if (m.edge) m.edge.visible = edgesOn && m.visible && !wireMode; }); return; }
    if (a === 'grid'){ gridOn = !gridOn; btn('grid', gridOn);
      if (gridHelper) gridHelper.visible = gridOn && !!modelGroup; return; }
    if (a === 'wire'){ wireMode = !wireMode; btn('wire', wireMode);
      curMeshes.forEach(m => {
        if (Array.isArray(m.mesh.material)) return;
        m.mesh.material.wireframe = wireMode;
        if (m.edge) m.edge.visible = edgesOn && m.visible && !wireMode;
      }); return; }
    if (a === 'list'){ ui.panel.style.display = ui.panel.style.display === 'flex' ? 'none' : 'flex'; return; }
    if (a === 'gmove'){ setGizmoMode('translate'); return; }
    if (a === 'grot'){ setGizmoMode('rotate'); return; }
    if (a === 'gscl'){ setGizmoMode('scale'); return; }
    if (a === 'dup'){ duplicateSelected(); return; }
    if (a === 'del'){ deleteSelected(); return; }
    if (a === 'reset'){ resetSelected(); return; }
    if (a === 'review-standard' || a === 'review-mfg'){
      if (window.CADReview && typeof window.CADReview.run === 'function'){
        if (a === 'review-mfg' && typeof window.CADReview.runManufacturing === 'function') window.CADReview.runManufacturing();
        else window.CADReview.run({ module: 'drawing-standard' });
        // 3D overlay z-index 9999，侧边栏要更高；.hidden 是 transform，需显式解除
        const sb = document.getElementById('rvSidebar');
        if (sb){ sb.style.zIndex = '10001'; sb.style.display = 'flex'; sb.classList.remove('hidden'); }
      } else { toast('审图模块未加载', true); }
      return;
    }
    if (a === 'export'){ doExportUI(); return; }
  }
  function btn(name, on){
    const b = ui.ov.querySelector('.c3d-btn[data-act="' + name + '"]');
    if (b) b.classList.toggle('on', on);
  }

  // ---------- GL ----------
  function initGL(){
    if (glReady) return;
    renderer = new THREE.WebGLRenderer({ canvas: ui.canvas, antialias: true });
    applyRenderQuality();
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e2430);
    camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1e7);
    camera.position.set(120, 90, 140);
    controls = new THREE.OrbitControls(camera, ui.canvas);
    controls.enableDamping = true; controls.dampingFactor = 0.08;
    // 平移多通道（部分电脑右键被浏览器手势/触屏手势层劫持）：
    // 右键平移（默认）+ 中键平移（AutoCAD 惯例，滚轮已负责缩放）+ 方向键平移 + 工具栏「平移模式」左键平移
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    controls.keyPanSpeed = 20;
    if (controls.listenToKeyEvents) controls.listenToKeyEvents(window);
    controls.enabled = false;   // hide() 时关闸，防止方向键泄漏到 2D 模式
    scene.add(new THREE.HemisphereLight(0xcfe0f5, 0x3a4557, 0.85));
    const d1 = new THREE.DirectionalLight(0xffffff, 0.75); d1.position.set(1, 1.6, 1.2); scene.add(d1);
    const d2 = new THREE.DirectionalLight(0xbfd4ff, 0.30); d2.position.set(-1.2, -0.6, -1); scene.add(d2);
    gridHelper = new THREE.GridHelper(400, 20, 0x3a4557, 0x2c3444);
    gridHelper.visible = false;
    scene.add(gridHelper);
    measureGroup = new THREE.Group();
    measureGroup.name = '__CAD3D_MEASURE__';
    scene.add(measureGroup);
    // 变换手柄（移动/旋转/缩放）；拖动期间关掉 OrbitControls 防冲突
    if (typeof THREE.TransformControls === 'function'){
      tcontrols = new THREE.TransformControls(camera, ui.canvas);
      tcontrols.addEventListener('dragging-changed', e => {
        if (glReady && controls) controls.enabled = !e.value;
      });
      let transBefore = null;
      tcontrols.addEventListener('mouseDown', () => {
        const o = tcontrols.object; if (!o) return;
        transBefore = { obj: o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
      });
      tcontrols.addEventListener('mouseUp', () => {
        if (!transBefore) return;
        const o = transBefore.obj;
        const changed = !o.position.equals(transBefore.p)
          || !o.quaternion.equals(transBefore.q) || !o.scale.equals(transBefore.s);
        if (changed){
          const b = transBefore;
          pushUndo('变换', () => { o.position.copy(b.p); o.quaternion.copy(b.q); o.scale.copy(b.s); });
        }
        transBefore = null;
      });
      scene.add(tcontrols);
    }
    glReady = true;
    onResize();
    startAnimate();
  }
  function applyRenderQuality(){
    if (!renderer) return;
    const cap = totalTriCount > 500000 ? 1 : (totalTriCount > 200000 ? 1.25 : 2);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
  }
  function onResize(){
    const w = ui.main.clientWidth, h = ui.main.clientHeight;
    if (w < 2 || h < 2 || !renderer || !camera) return;
    applyRenderQuality();
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function animate(){
    if (!glReady || !isActive()){ rafId = 0; return; }
    rafId = requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }
  function startAnimate(){
    if (glReady && isActive() && !rafId) animate();
  }

  // ---------- occt 懒初始化 ----------
  async function ensureOcct(){
    if (occt) return occt;
    setLoading(true, '正在初始化 CAD 内核（首次约 1~2 秒）…');
    await new Promise(r => setTimeout(r, 30));
    const bin = Uint8Array.from(atob(OCCT_WASM_BASE64), c => c.charCodeAt(0));
    occt = await occtimportjs({ wasmBinary: bin.buffer });
    setLoading(false);
    return occt;
  }

  // ---------- 多格式解析 ----------
  function extOf(name){
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }
  function decodeText(ab){ return new TextDecoder('utf-8').decode(ab); }
  // BufferGeometry → occt 风格 src（统一走 buildModel）
  function geoSrc(g, name){
    return {
      name: name || '',
      attributes: {
        position: { array: g.attributes.position.array },
        normal: g.attributes.normal ? { array: g.attributes.normal.array } : null,
      },
      index: g.index ? { array: g.index.array } : null,
    };
  }
  // Group/Scene → 扁平化出 Mesh src 列表（世界变换烘焙进顶点，保留自带材质/颜色）
  function groupSrcs(root, fname){
    root.updateMatrixWorld(true);
    const srcs = [];
    root.traverse(o => {
      if (!o.isMesh || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
      let g = o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);          // 烘焙祖先变换，铺平进 buildModel 体系
      const src = geoSrc(g, o.name || fname);
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      if (mat){
        if (mat.color) src.hex = mat.color.getHex();
        if (mat.isMeshStandardMaterial || mat.isMeshPhongMaterial
          || mat.isMeshLambertMaterial || mat.isMeshBasicMaterial) src.mat = mat;  // 自带材质优先保留
      }
      srcs.push(src);
    });
    return srcs.length ? srcs : null;
  }
  // .gltf（JSON）引用外部资源时给清晰错误（单文件版无法读取同目录文件）
  function checkGltfExternal(ab){
    let json = null;
    try { json = JSON.parse(decodeText(ab)); } catch(_e){ return; }
    if (!json) return;
    const bad = [];
    ['buffers', 'images'].forEach(k => (json[k] || []).forEach(it => {
      if (it && it.uri && !/^data:/i.test(it.uri)) bad.push(it.uri);
    }));
    if (bad.length) throw new Error('单文件版仅支持内嵌资源的 glTF/GLB（该文件引用了外部资源：' + bad[0] + '），请导出为自包含 GLB 后再打开');
  }
  function parseGltf(name, ab){
    return new Promise((resolve, reject) => {
      checkGltfExternal(ab);
      new THREE.GLTFLoader().parse(ab, '', gltf => {
        const root = gltf.scene || (gltf.scenes && gltf.scenes[0]);
        resolve(root ? groupSrcs(root, name) : null);
      }, err => reject(err instanceof Error ? err : new Error(String(err))));
    });
  }
  async function parseFile(name, ab){
    const e = extOf(name);
    lastFmt = e;
    if (e === 'step' || e === 'stp' || e === 'iges' || e === 'igs' || e === 'brep' || e === 'brp'){
      const kernel = await ensureOcct();
      const buf = new Uint8Array(ab);
      let r;
      if (e === 'iges' || e === 'igs'){
        r = typeof kernel.ReadIgesFile === 'function' ? kernel.ReadIgesFile(buf, null) : kernel.ReadStepFile(buf, null);
      } else if (e === 'brep' || e === 'brp'){
        if (typeof kernel.ReadBrepFile !== 'function') throw new Error('当前 OCCT 内核不支持直接解析 .brep，请导出为 STEP');
        r = kernel.ReadBrepFile(buf, null);
      } else {
        r = kernel.ReadStepFile(buf, null);
      }
      return (r && r.success && r.meshes && r.meshes.length) ? r.meshes : null;
    }
    if (e === 'stl'){
      const g = new THREE.STLLoader().parse(ab);
      return [geoSrc(g, name)];
    }
    if (e === 'ply'){
      const g = new THREE.PLYLoader().parse(ab);
      return [geoSrc(g, name)];
    }
    if (e === 'obj'){
      return groupSrcs(new THREE.OBJLoader().parse(decodeText(ab)), name);
    }
    if (e === 'gltf' || e === 'glb'){
      return await parseGltf(name, ab);
    }
    if (e === 'dae'){
      const r = new THREE.ColladaLoader().parse(decodeText(ab), '');
      return (r && r.scene) ? groupSrcs(r.scene, name) : null;
    }
    if (e === '3mf' || e === 'fbx'){
      if (typeof fflate === 'undefined') throw new Error('内部依赖缺失（fflate），请使用单文件构建版');
      const g = e === '3mf'
        ? new THREE.ThreeMFLoader().parse(ab)
        : new THREE.FBXLoader().parse(ab, '');
      return g ? groupSrcs(g, name) : null;
    }
    throw new Error('不支持的格式：.' + e);
  }

  // ---------- 专有格式引导 ----------
  const PROPRIETARY_GUIDE = {
    sldprt: { name: 'SolidWorks 零件', exportStep: 'File → Save As → 选择 "STEP AP214 (*.step, *.stp)"', tip: 'STEP 是 ISO 标准格式，保留完整几何 + 装配层级 + 颜色' },
    sldasm: { name: 'SolidWorks 装配体', exportStep: 'File → Save As → 选择 "STEP AP214 (*.step, *.stp)"', tip: '装配体导出 STEP 会保留零件层级' },
    slddrw: { name: 'SolidWorks 工程图', exportStep: 'File → Save As → DXF/DWG（2D 图纸）', tip: '工程图建议导出 DXF，用 2D 模式打开' },
    prt:    { name: 'Creo/ProE 零件 (.prt)', exportStep: 'File → Save As → STEP → AP214/AP242', tip: 'Creo 也可以 File → Export → STEP' },
    asm:    { name: 'Creo/ProE 装配 (.asm)', exportStep: 'File → Save As → STEP', tip: '装配体会保留子组件结构' },
    drw:    { name: 'Creo 工程图', exportStep: 'File → Save As → DXF', tip: '工程图建议导出 DXF 用 2D 模式' },
    creo:   { name: 'Creo 文件', exportStep: 'File → Save As → STEP', tip: '通用 Creo 导出路径' },
    x_t:    { name: 'Parasolid 文本 (.x_t)', exportStep: '源软件 File → Export → STEP', tip: 'X_T 是 Parasolid 内核格式，无开源浏览器解析器' },
    x_b:    { name: 'Parasolid 二进制 (.x_b)', exportStep: '源软件 File → Export → STEP', tip: 'X_B 是 Parasolid 二进制，无开源浏览器解析器' },
    sat:    { name: 'ACIS SAT (.sat)', exportStep: '源软件 File → Export → STEP', tip: 'ACIS 需要付费授权组件才能解析' },
    sab:    { name: 'ACIS SAB (.sab)', exportStep: '源软件 File → Export → STEP', tip: '同 SAT' },
    ifc:    { name: 'IFC 建筑信息模型', exportStep: 'Revit/ArchiCAD → File → Export → IFC', tip: 'IFC 2x3/4 是建筑行业标准，但目前未内置解析器；可导出 STEP 后查看几何' },
  };

  function escHtml(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  }
  function showProprietaryGuide(fileName){
    const ext = fileName.split('.').pop().toLowerCase();
    const info = PROPRIETARY_GUIDE[ext];
    if (!info) return;
    const html = [
      '<div style="padding:4px 0;max-width:520px;">',
        '<h3 style="margin:0 0 12px;color:#ff9f43;">⚠️ 专有格式无法直接解析</h3>',
        '<p style="margin:8px 0;line-height:1.6;">您打开的是 <b>' + escHtml(info.name) + '</b> (<code>.' + escHtml(ext) + '</code>)，这是 <b>专有内核格式</b>，没有开源浏览器端解析器。</p>',
        '<div style="background:#2c3646;border-radius:8px;padding:14px;margin:12px 0;">',
          '<p style="margin:0 0 8px;color:#4ecdc4;font-weight:600;">✅ 推荐方案：导出为 STEP</p>',
          '<p style="margin:4px 0;font-family:Consolas,monospace;color:#f9ca24;">' + escHtml(info.exportStep) + '</p>',
          '<p style="margin:8px 0 0;color:#8b96a8;font-size:12px;">' + escHtml(info.tip) + '</p>',
        '</div>',
        '<p style="margin:10px 0 4px;color:#8b96a8;font-size:12px;">导出后，回到本工具 <b>📂 打开</b> 或 <b>拖入窗口</b> 即可自动进入 3D 模式。</p>',
        '<p style="margin:6px 0 0;color:#8b96a8;font-size:11.5px;">支持的 3D 格式：.step / .stp / .iges / .igs / .stl / .obj / .gltf / .glb / .ply / .dae / .3mf / .fbx / .brep</p>',
      '</div>'
    ].join('');
    if (typeof showModal === 'function') showModal('无法解析 ' + fileName, html);
    else toast('无法解析专有格式 .' + ext + '，请先在源软件中导出 STEP', true);
  }

  // ---------- 打开 / 解析 ----------
  async function open(file){
    if (!file) return;
    if (!ui.ov) buildUI();
    if (!EXT_RE.test(file.name)){ toast('不支持的格式：' + file.name + EXT_3D_TEXT, true); return; }
    // 专有格式 → 弹出引导对话框（不尝试解析）
    if (EXT_PROPRIETARY.test(file.name)){ showProprietaryGuide(file.name); return; }
    if (!EXT_PARSEABLE.test(file.name)){ toast('暂不支持解析：' + file.name + EXT_3D_TEXT, true); return; }
    const ext = extOf(file.name);
    const size = Number(file.size) || 0;
    const hardLimit = Math.min(FILE_HARD, (FORMAT_LIMIT[ext] || 150) * MB);
    if (size > hardLimit){
      toast('文件过大（' + (size / MB).toFixed(1) + ' MB），当前格式上限为 ' + (hardLimit / MB).toFixed(0) + ' MB。请简化模型后再打开。', true);
      return;
    }
    if (size > FILE_WARN && !window.confirm('文件较大（' + (size / MB).toFixed(1) + ' MB），解析可能占用较多内存。是否继续加载？')) return;
    const seq = ++loadSeq;
    activeFileSize = size;
    show();
    try{
      setLoading(true, '正在读取文件（' + (size / MB).toFixed(1) + ' MB）…');
      const ab = await file.arrayBuffer();
      if (seq !== loadSeq) return;
      setLoading(true, '正在解析 ' + file.name + '（大模型需数秒）…');
      const t0 = performance.now();
      const srcs = await parseFile(file.name, ab);
      if (seq !== loadSeq) return;
      const ms = Math.round(performance.now() - t0);
      setLoading(false);
      if (!srcs || !srcs.length){ toast('解析失败：文件中没有可显示的几何数据', true); return; }
      buildModel(srcs, file.name, ms);
    }catch(e){
      if (seq !== loadSeq) return;
      setLoading(false);
      console.error(e);
      toast('解析出错：' + (e && e.message ? e.message : e), true);
    }
  }
  function cancelLoad(){
    loadSeq++;
    activeFileSize = 0;
    setLoading(false);
    toast('已取消当前加载');
  }

  function buildModel(srcs, fname, ms){
    clearModel();
    curSrcs = srcs;   // 保留原始 src（含 brep_faces）供 DFM 分析用
    modelGroup = new THREE.Group();
    scene.add(modelGroup);
    curMeshes = [];
    let totalTris = 0;
    const bb = new THREE.Box3();
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x14181f });
    for (const src of srcs){
      const posAttr = src.attributes.position;
      if (!posAttr || !posAttr.array || posAttr.array.length < 9) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(posAttr.array, 3));
      if (src.attributes.normal && src.attributes.normal.array){
        geom.setAttribute('normal', new THREE.Float32BufferAttribute(src.attributes.normal.array, 3));
      } else geom.computeVertexNormals();
      if (src.index && src.index.array) geom.setIndex(new THREE.Uint32BufferAttribute(src.index.array, 1));
      let col = 0x8c9bab;
      if (src.hex !== undefined) col = src.hex;
      else if (src.color && src.color.length >= 3){
        const c = new THREE.Color(src.color[0], src.color[1], src.color[2]);
        c.convertSRGBToLinear();
        col = c.getHex();
      }
      const tris = (src.index ? src.index.array.length : posAttr.array.length / 3) / 3;
      totalTris += tris;
      const mat = src.mat ? src.mat
        : new THREE.MeshPhongMaterial({ color: col, shininess: 45, specular: 0x222831 });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = src.name || ('模型 ' + (curMeshes.length + 1));   // V1.2.0：实体名写入 mesh，GLB 导出可保留
      modelGroup.add(mesh);
      let edge = null;
      if (totalTris <= EDGE_AUTO_OFF){
        edge = new THREE.LineSegments(new THREE.EdgesGeometry(geom, EDGE_THRESH), edgeMat);
        mesh.add(edge);   // 边线作为网格子节点，编辑变换时自动跟随
      }
      geom.computeBoundingBox();
      bb.union(geom.boundingBox);
      curMeshes.push({
        mesh, edge,
        name: src.name || ('模型 ' + (curMeshes.length + 1)),
        tris, visible: true,
        color: (src.mat && src.mat.color) ? src.mat.color.getHex() : col,
        initP: mesh.position.clone(), initQ: mesh.quaternion.clone(), initS: mesh.scale.clone(),
      });
    }
    totalTriCount = totalTris;
    applyRenderQuality();
    if (gridHelper){
      const sz = bb.getSize(new THREE.Vector3());
      const diag = sz.length() || 100;
      gridHelper.scale.set(diag / 400, 1, diag / 400);
      gridHelper.position.set((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);
      gridHelper.visible = gridOn;
    }
    fitView();
    buildMeshList();
    ui.panel.style.display = 'flex';
    ui.welcome.style.display = 'none';
    updateStats();
    ui.stTime.textContent = ms + ' ms';
    ui.file.textContent = fname;
    const sz = bb.getSize(new THREE.Vector3());
    if (totalTris > EDGE_AUTO_OFF && edgesOn){ edgesOn = false; btn('edges', false);
      toast('模型较大（' + fmtInt(totalTris) + ' 面），已自动关闭边线以保证流畅'); }
    toast('✓ 已加载：' + curMeshes.length + ' 个模型 · ' + fmtInt(totalTris) + ' 三角面 · ' + ms + ' ms · 尺寸 '
      + sz.x.toFixed(1) + ' × ' + sz.y.toFixed(1) + ' × ' + sz.z.toFixed(1));
  }

  function buildMeshList(){
    ui.list.innerHTML = '';
    ui.cnt.textContent = curMeshes.length + ' 项';
    curMeshes.forEach((m, i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:5px 12px;cursor:pointer';
      row.onmouseenter = () => row.style.background = '#2f3849';
      row.onmouseleave = () => row.style.background = (i === selIdx) ? '#31405c' : 'none';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true;
      cb.onclick = e => e.stopPropagation();
      cb.onchange = () => { m.visible = cb.checked; m.mesh.visible = cb.checked;
        if (m.edge) m.edge.visible = cb.checked && edgesOn && !wireMode; };
      const sw = document.createElement('span');
      sw.style.cssText = 'width:11px;height:11px;border-radius:2px;border:1px solid #3a4557;flex:none;background:#' + m.color.toString(16).padStart(6, '0');
      const nm = document.createElement('span');
      nm.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px';
      nm.textContent = m.name; nm.title = m.name;
      const tc = document.createElement('span');
      tc.style.cssText = 'color:#8b96a8;font-size:11px;flex:none';
      tc.textContent = fmtInt(m.tris);
      row.append(cb, sw, nm, tc);
      row.onclick = () => { if (m.visible) setSelect(i); };
      row.ondblclick = () => { if (m.visible) focusBox(new THREE.Box3().setFromObject(m.mesh)); };
      m._row = row;
      ui.list.appendChild(row);
    });
    renderListSel();
  }
  function renderListSel(){
    curMeshes.forEach((m, i) => {
      if (m._row) m._row.style.background = (i === selIdx) ? '#31405c' : 'none';
    });
  }

  function disposeMaterial(material){
    if (!material) return;
    const mats = Array.isArray(material) ? material : [material];
    for (const mat of mats){
      for (const key of Object.keys(mat)){
        const value = mat[key];
        if (value && value.isTexture) value.dispose();
      }
      mat.dispose();
    }
  }
  function disposeObject3D(root){
    if (!root) return;
    root.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) disposeMaterial(o.material);
    });
  }
  function clearModel(){
    if (tcontrols) tcontrols.detach();
    clearMeasurements();
    if (modelGroup){
      disposeObject3D(modelGroup);
      scene.remove(modelGroup); modelGroup = null;
    }
    curMeshes = []; curSrcs = null; selIdx = -1; undoStack.length = 0;
    totalTriCount = 0; activeFileSize = 0;
    applyRenderQuality();
    ui.list.innerHTML = '';
  }

  function updateStats(){
    ui.stM.textContent = curMeshes.length;
    ui.stT.textContent = fmtInt(curMeshes.reduce((s, m) => s + m.tris, 0));
    if (modelGroup){
      const sz = new THREE.Box3().setFromObject(modelGroup).getSize(new THREE.Vector3());
      ui.stS.textContent = sz.x.toFixed(1) + ' × ' + sz.y.toFixed(1) + ' × ' + sz.z.toFixed(1) + ' mm';
    } else ui.stS.textContent = '-';
  }

  // ---------- 选择 / 编辑 ----------
  function selEntry(){ return (selIdx >= 0 && curMeshes[selIdx]) ? curMeshes[selIdx] : null; }
  function setSelect(i){
    const prev = curMeshes[selIdx];
    if (prev && prev.mesh.material && prev.mesh.material.emissive) prev.mesh.material.emissive.setHex(0x000000);
    selIdx = (typeof i === 'number' && i >= 0 && i < curMeshes.length && curMeshes[i].visible) ? i : -1;
    const cur = curMeshes[selIdx];
    if (cur){
      if (cur.mesh.material && cur.mesh.material.emissive) cur.mesh.material.emissive.setHex(SEL_EMISSIVE);
      if (tcontrols){ tcontrols.attach(cur.mesh); tcontrols.setMode(gmode); }
    } else if (tcontrols){
      tcontrols.detach();
    }
    renderListSel();
    updateEditUI();
  }
  function setGizmoMode(mode){
    if (!selEntry()) return;
    gmode = mode;
    if (tcontrols){ tcontrols.attach(curMeshes[selIdx].mesh); tcontrols.setMode(mode); }
    updateEditUI();
  }
  function updateEditUI(){
    const has = !!selEntry();
    ui.ov.querySelectorAll('.c3d-btn.ed').forEach(b => b.classList.toggle('dis', !has));
    ['gmove','grot','gscl'].forEach(a => {
      const b = ui.ov.querySelector('.c3d-btn[data-act="' + a + '"]');
      if (b) b.classList.toggle('on', has && (
        (a === 'gmove' && gmode === 'translate') ||
        (a === 'grot' && gmode === 'rotate') ||
        (a === 'gscl' && gmode === 'scale')));
    });
    const m = curMeshes[selIdx];
    if (ui.color && m && m.mesh.material && m.mesh.material.color){
      ui.color.value = '#' + m.mesh.material.color.getHexString();
    }
  }
  // 点选：canvas 指针按下/抬起位移小于阈值视为点击（避开旋转拖动与 gizmo 拖动）
  function bindPick(){
    let pdX = 0, pdY = 0, pdOK = false;
    ui.canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      pdX = e.clientX; pdY = e.clientY; pdOK = true;
    });
    ui.canvas.addEventListener('pointerup', e => {
      if (e.button !== 0 || !pdOK) return;
      pdOK = false;
      if (tcontrols && (tcontrols.dragging || tcontrols.axis)) return;  // 正在操作 gizmo
      if (Math.abs(e.clientX - pdX) > 6 || Math.abs(e.clientY - pdY) > 6) return;
      pick(e);
    });
  }
  function pick(e){
    if (!curMeshes.length) return;
    const r = ui.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const targets = curMeshes.filter(m => m.visible).map(m => m.mesh);
    const hits = raycaster.intersectObjects(targets, false);
    if (measureMode){ measurePick(hits[0] ? hits[0].point : null); return; }
    if (hits.length){
      const idx = curMeshes.findIndex(m => m.mesh === hits[0].object);
      setSelect(idx);
      toast('已选中：' + curMeshes[idx].name);
    } else {
      setSelect(null);
    }
  }
  function measurementScale(){
    if (!modelGroup) return 1;
    const diag = new THREE.Box3().setFromObject(modelGroup).getSize(new THREE.Vector3()).length();
    return Math.max(diag, 1);
  }
  function clearMeasurements(){
    measurePts = [];
    if (!measureGroup) return;
    while (measureGroup.children.length){
      const o = measureGroup.children.pop();
      if (o.geometry) o.geometry.dispose();
      if (o.material){ if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    }
  }
  function measureLabel(text, pos, size){
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(20,25,34,.88)'; ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 4; ctx.strokeRect(2, 2, 508, 124);
    ctx.fillStyle = '#ffe3a3'; ctx.font = 'bold 48px Microsoft YaHei, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 256, 66);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sprite.position.copy(pos);
    sprite.scale.set(size * 0.55, size * 0.14, 1);
    return sprite;
  }
  function measurePick(point){
    if (!point){ toast('请点击模型表面进行测量', true); return; }
    if (!measureGroup) return;
    const diag = measurementScale();
    const r = Math.max(diag * 0.004, 0.05);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
    dot.position.copy(point);
    measureGroup.add(dot);
    if (!measurePts.length){
      measurePts.push(point.clone());
      toast('已选第 1 点，请点击第 2 点');
      return;
    }
    const p1 = measurePts[0], p2 = point.clone();
    const dist = p1.distanceTo(p2);
    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    measureGroup.add(new THREE.Line(geom, new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false })));
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    measureGroup.add(measureLabel(dist.toFixed(2) + ' mm', mid, diag));
    measurePts = [];
    toast('✓ 测量距离：' + dist.toFixed(2) + ' mm');
  }
  function setSelColor(v, recordUndo){
    const m = selEntry(); if (!m) return;
    const mat = m.mesh.material;
    if (!mat || !mat.color) return;
    const before = mat.color.getHex();
    mat.color.set(v);
    const after = mat.color.getHex();
    m.color = after;
    buildMeshList();
    if (recordUndo && before !== after){
      pushUndo('改色', () => {
        mat.color.setHex(before);
        m.color = before;
        buildMeshList(); updateEditUI();
      });
    }
  }
  function duplicateSelected(){
    const m = selEntry(); if (!m) return;
    const src = m.mesh;
    const c = src.clone(true);
    if (src.material.clone) c.material = src.material.clone();
    const diag = new THREE.Box3().setFromObject(modelGroup).getSize(new THREE.Vector3()).length() || 100;
    c.position.x += diag * 0.06;   // 原地克隆 + 微偏移
    c.position.y += diag * 0.03;
    (src.parent || modelGroup).add(c);
    const nm = {
      mesh: c,
      edge: c.children.find(o => o.isLineSegments) || null,
      name: m.name + ' 副本', tris: m.tris, visible: true,
      color: (c.material && c.material.color) ? c.material.color.getHex() : m.color,
      initP: c.position.clone(), initQ: c.quaternion.clone(), initS: c.scale.clone(),
    };
    curMeshes.push(nm);
    buildMeshList();
    updateStats();
    setSelect(curMeshes.length - 1);
    pushUndo('复制', () => {
      setSelect(null);
      const i = curMeshes.indexOf(nm);
      if (i >= 0) curMeshes.splice(i, 1);
      if (c.parent) c.parent.remove(c);
      buildMeshList();
      updateStats();
    });
  }
  function deleteSelected(){
    const m = selEntry(); if (!m) return;
    const idx = selIdx;
    const parent = m.mesh.parent || modelGroup;
    if (tcontrols) tcontrols.detach();
    parent.remove(m.mesh);
    curMeshes.splice(idx, 1);
    selIdx = -1;
    buildMeshList();
    updateStats();
    updateEditUI();
    pushUndo('删除', () => {
      parent.add(m.mesh);
      curMeshes.splice(Math.min(idx, curMeshes.length), 0, m);
      buildMeshList();
      updateStats();
    }, () => {
      if (!m.mesh.parent) disposeObject3D(m.mesh);
    });
  }
  function resetSelected(){
    const m = selEntry(); if (!m) return;
    const o = m.mesh;
    const before = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
    o.position.copy(m.initP); o.quaternion.copy(m.initQ); o.scale.copy(m.initS);
    pushUndo('重置变换', () => { o.position.copy(before.p); o.quaternion.copy(before.q); o.scale.copy(before.s); });
  }
  function pushUndo(label, fn, onDrop){
    undoStack.push({ label, fn, onDrop });
    if (undoStack.length > 60){
      const dropped = undoStack.shift();
      if (dropped && typeof dropped.onDrop === 'function'){
        try { dropped.onDrop(); } catch(_e){}
      }
    }
  }
  function doUndo(){
    const a = undoStack.pop();
    if (!a){ toast('没有可撤销的操作'); return; }
    a.fn();
    toast('已撤销：' + a.label);
  }

  // ---------- AI 生成物加入场景（V1.2.0）----------
  // srcs：与 buildModel 输入同构的 src 数组（{name, attributes:{position,normal}, index, hex}）。
  // 与 open()/buildModel() 不同：不清空现有模型，逐个追加为 AI_GEN_* 实体，
  // 走同一套 curMeshes / 模型列表 / 撤销 / 统计 / 适应视图 体系。
  function addAIObjects(srcs, opts){
    opts = opts || {};
    if (!Array.isArray(srcs) || !srcs.length) return 0;
    show();                                  // 确保覆盖层与 WebGL 已初始化（懒加载时序）
    if (!glReady) return 0;
    if (!modelGroup){
      modelGroup = new THREE.Group();
      scene.add(modelGroup);
    }
    ui.welcome.style.display = 'none';
    ui.panel.style.display = 'flex';
    const color = (typeof opts.hex === 'number') ? opts.hex : 0x4a9eff;
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x14181f });
    const added = [];
    let triTotal = curMeshes.reduce((s, m) => s + m.tris, 0);
    for (const src of srcs){
      const posAttr = src.attributes && src.attributes.position;
      if (!posAttr || !posAttr.array || posAttr.array.length < 9) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(posAttr.array, 3));
      if (src.attributes.normal && src.attributes.normal.array){
        geom.setAttribute('normal', new THREE.Float32BufferAttribute(src.attributes.normal.array, 3));
      } else geom.computeVertexNormals();
      if (src.index && src.index.array) geom.setIndex(new THREE.Uint32BufferAttribute(src.index.array, 1));
      const mat = new THREE.MeshPhongMaterial({ color, shininess: 45, specular: 0x222831 });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = src.name || ('AI_GEN_' + (curMeshes.length + added.length + 1));   // V1.2.0：AI_GEN_* 写入 mesh，GLB 导出可保留
      modelGroup.add(mesh);
      const tris = (src.index ? src.index.array.length : posAttr.array.length / 3) / 3;
      triTotal += tris;
      let edge = null;
      if (triTotal <= EDGE_AUTO_OFF){
        edge = new THREE.LineSegments(new THREE.EdgesGeometry(geom, EDGE_THRESH), edgeMat);
        mesh.add(edge);
      }
      const entry = {
        mesh, edge,
        name: src.name || ('AI_GEN_' + (curMeshes.length + added.length + 1)),
        tris, visible: true, color,
        initP: mesh.position.clone(), initQ: mesh.quaternion.clone(), initS: mesh.scale.clone(),
      };
      curMeshes.push(entry);
      added.push(entry);
    }
    if (!added.length) return 0;
    // 网格地面适配总包围盒
    const bb = new THREE.Box3().setFromObject(modelGroup);
    if (gridHelper){
      const sz = bb.getSize(new THREE.Vector3());
      const diag = sz.length() || 100;
      gridHelper.scale.set(diag / 400, 1, diag / 400);
      gridHelper.position.set((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);
      gridHelper.visible = gridOn;
    }
    buildMeshList();
    updateStats();
    fitView();
    setSelect(curMeshes.length - 1);
    toast('✓ AI 生成 ' + added.length + ' 个实体（AI_GEN_*），已加入场景');
    pushUndo('AI生成', () => {
      setSelect(null);
      added.forEach(m => {
        const i = curMeshes.indexOf(m);
        if (i >= 0) curMeshes.splice(i, 1);
        if (m.mesh.parent) m.mesh.parent.remove(m.mesh);
      });
      buildMeshList();
      updateStats();
    });
    return added.length;
  }

  // ---------- 导出多格式 ----------
  function exportGLB(){
    if (!curMeshes.length) return Promise.reject(new Error('没有可导出的模型'));
    if (typeof THREE.GLTFExporter !== 'function') return Promise.reject(new Error('内部依赖缺失（GLTFExporter）'));
    const exporter = new THREE.GLTFExporter();
    const saved = [];
    curMeshes.forEach(m => { if (m.edge){ saved.push([m.edge, m.edge.visible]); m.edge.visible = false; } });
    const targets = curMeshes.filter(m => m.visible).map(m => m.mesh);
    return new Promise((resolve, reject) => {
      try{
        exporter.parse(targets.length ? targets : [new THREE.Object3D()], result => {
          saved.forEach(p => { p[0].visible = p[1]; });
          if (result instanceof ArrayBuffer) resolve(result);
          else reject(new Error('导出结果不是二进制 GLB'));
        }, { binary: true });
      }catch(err){ saved.forEach(p => { p[0].visible = p[1]; }); reject(err); }
    });
  }
  // 构建无副作用的临时导出组：复制世界变换与几何/材质引用，不从 live modelGroup 中移走原 mesh，也不带边线子对象
  function buildExportGroup(){
    const grp = new THREE.Group();
    const targets = curMeshes.filter(m => m.visible).map(m => m.mesh);
    for (const m of targets){
      if (!m || !m.isMesh || !m.geometry) continue;
      m.updateWorldMatrix(true, false);
      const clone = new THREE.Mesh(m.geometry, m.material);
      clone.name = m.name || '';
      m.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale);
      clone.updateMatrixWorld(true);
      grp.add(clone);
    }
    return grp;
  }
  function exportSTL(){
    if (!curMeshes.length) return Promise.reject(new Error('没有可导出的模型'));
    if (typeof THREE.STLExporter !== 'function') return Promise.reject(new Error('内部依赖缺失（STLExporter）'));
    const grp = buildExportGroup();
    if (!grp.children.length) return Promise.reject(new Error('没有可见模型'));
    const exporter = new THREE.STLExporter();
    return Promise.resolve(exporter.parse(grp, { binary: true }));
  }
  function exportOBJ(){
    if (!curMeshes.length) return Promise.reject(new Error('没有可导出的模型'));
    if (typeof THREE.OBJExporter !== 'function') return Promise.reject(new Error('内部依赖缺失（OBJExporter）'));
    const grp = buildExportGroup();
    if (!grp.children.length) return Promise.reject(new Error('没有可见模型'));
    const exporter = new THREE.OBJExporter();
    const res = exporter.parse(grp);
    const text = typeof res === 'string' ? res : (res && typeof res.output === 'string' ? res.output : '');
    if (!text) return Promise.reject(new Error('OBJ 导出结果为空'));
    return Promise.resolve(text);
  }
  // STEP AP214 faceted B-Rep export (标准 ISO-10303-21，可被 OCCT / 主流 CAD 读回)
  function exportSTEP(){
    if (!curMeshes.length) return Promise.reject(new Error('没有可导出的模型'));
    const targets = curMeshes.filter(m => m.visible).map(m => m.mesh);
    if (!targets.length) return Promise.reject(new Error('没有可见模型'));
    const tmpVerts = [];
    const tmpFaces = [];
    targets.forEach(m => {
      if (!(m && m.isMesh) || !m.geometry || !m.geometry.getAttribute) return;
      const posAttr = m.geometry.getAttribute('position');
      if (!posAttr) return;
      m.updateWorldMatrix(true, false);
      const mtx = m.matrixWorld;
      const indexAttr = m.geometry.getIndex();
      const vertOffset = tmpVerts.length / 3;
      const nVerts = posAttr.count;
      const v = new THREE.Vector3();
      for (let i = 0; i < nVerts; i++){
        v.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(mtx);
        tmpVerts.push(v.x, v.y, v.z);
      }
      if (indexAttr){
        for (let i = 0; i < indexAttr.count; i += 3){
          tmpFaces.push(indexAttr.getX(i) + vertOffset, indexAttr.getX(i+1) + vertOffset, indexAttr.getX(i+2) + vertOffset);
        }
      } else {
        for (let i = 0; i < nVerts; i += 3){
          tmpFaces.push(i + vertOffset, i+1 + vertOffset, i+2 + vertOffset);
        }
      }
    });
    if (!tmpFaces.length) return Promise.reject(new Error('模型不包含可导出的三角面片'));
    const snap = 1e-6;
    const mergedMap = new Map();
    const mergedVerts = [];
    const remap = new Array(tmpVerts.length / 3);
    for (let i = 0; i < tmpVerts.length; i += 3){
      const key = Math.round(tmpVerts[i]/snap)+','+Math.round(tmpVerts[i+1]/snap)+','+Math.round(tmpVerts[i+2]/snap);
      let idx = mergedMap.get(key);
      if (idx === undefined){ idx = mergedMap.size; mergedMap.set(key, idx); mergedVerts.push(tmpVerts[i], tmpVerts[i+1], tmpVerts[i+2]); }
      remap[i/3] = idx;
    }
    const nPts = mergedVerts.length / 3;
    const ts = new Date().toISOString().substring(0, 19);
    const lines = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('STEP AP214 faceted mesh export from CADGuard'), '2;1');",
      `FILE_NAME('cadguard-export.step', '${ts}', ('CADGuard'), ('CADGuard'), 'CADGuard', 'CADGuard', '');`,
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 3 1 1 1 }'));",
      'ENDSEC;',
      'DATA;',
      "#1=APPLICATION_CONTEXT('core data for automotive mechanical design processes');",
      "#2=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2010,#1);",
      "#3=PRODUCT_CONTEXT(' ',#1,'mechanical');",
      "#4=PRODUCT('model','model',' ',(#3));",
      "#5=PRODUCT_RELATED_PRODUCT_CATEGORY('part','',(#4));",
      "#6=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE(' ',' ',#4,.NOT_KNOWN.);",
      "#7=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');",
      "#8=PRODUCT_DEFINITION(' ','',#6,#7);",
      "#9=PRODUCT_DEFINITION_SHAPE('','',#8);",
      "#10=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));",
      "#11=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));",
      "#12=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());",
      "#13=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-005),#10,'DISTANCE_ACCURACY_VALUE','');",
      "#14=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#13)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#10,#11,#12)) REPRESENTATION_CONTEXT('model',''));",
      "#15=FACETED_BREP_SHAPE_REPRESENTATION('model',(#17),#14);",
      "#16=SHAPE_DEFINITION_REPRESENTATION(#9,#15);",
      "#17=FACETED_BREP('model',#18);",
    ];
    let id = 18;
    const pointIds = new Array(nPts);
    const geomLines = [];
    for (let i = 0; i < nPts; i++){
      const pid = ++id;
      pointIds[i] = pid;
      geomLines.push(`#${pid}=CARTESIAN_POINT('',(${mergedVerts[i*3].toFixed(6)},${mergedVerts[i*3+1].toFixed(6)},${mergedVerts[i*3+2].toFixed(6)}));`);
    }
    const faceIds = [];
    for (let i = 0; i < tmpFaces.length; i += 3){
      const a = remap[tmpFaces[i]], b = remap[tmpFaces[i+1]], c = remap[tmpFaces[i+2]];
      if (a === b || b === c || a === c) continue;
      const loopId = ++id;
      const boundId = ++id;
      const faceId = ++id;
      geomLines.push(`#${loopId}=POLY_LOOP('',(#${pointIds[a]},#${pointIds[b]},#${pointIds[c]}));`);
      geomLines.push(`#${boundId}=FACE_OUTER_BOUND('',#${loopId},.T.);`);
      geomLines.push(`#${faceId}=FACE('',(#${boundId}));`);
      faceIds.push('#' + faceId);
    }
    if (!faceIds.length) return Promise.reject(new Error('模型不包含有效的非退化三角面片'));
    lines.push(`#18=CLOSED_SHELL('',(${faceIds.join(',')}));`);
    for (let i = 0; i < geomLines.length; i++) lines.push(geomLines[i]);
    lines.push('ENDSEC;');
    lines.push('END-ISO-10303-21;');
    return Promise.resolve(lines.join('\n') + '\n');
  }
  // 统一导出入口
  function doExportUI(fmt){
    if (!curMeshes.length){ toast('没有可导出的模型', true); return; }
    fmt = fmt || (ui.exportSel ? ui.exportSel.value : 'glb');
    const base = baseName(ui.file.textContent || 'model');
    const meta = {
      glb:  { label: 'GLB',  mime: 'model/gltf-binary', ext: '.glb',  fn: exportGLB },
      stl:  { label: 'STL',  mime: 'application/octet-stream', ext: '.stl', fn: exportSTL },
      obj:  { label: 'OBJ',  mime: 'text/plain', ext: '.obj', fn: exportOBJ },
      step: { label: 'STEP', mime: 'application/step', ext: '.step', fn: exportSTEP },
    }[fmt] || { label: 'GLB', mime: 'model/gltf-binary', ext: '.glb', fn: exportGLB };
    toast('正在导出 ' + meta.label + '…');
    meta.fn().then(data => {
      const blob = data instanceof ArrayBuffer ? new Blob([data], { type: meta.mime })
                 : typeof data === 'string' ? new Blob([data], { type: meta.mime })
                 : new Blob([data], { type: meta.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = base + meta.ext;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('✓ 已导出 ' + a.download + '（' + fmtInt(blob.size) + ' 字节）');
    }).catch(err => { console.error(err); toast('导出失败：' + (err && err.message ? err.message : err), true); });
  }
  function baseName(n){
    return (String(n || '').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_')) || 'model';
  }
  function captureDataURL(){
    if (!glReady || !renderer || !scene || !camera) return '';
    try {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    } catch(_e){ return ''; }
  }
  function screenshotPNG(){
    const url = captureDataURL();
    if (!url){ toast('3D 视图尚未就绪', true); return; }
    const a = document.createElement('a');
    a.href = url;
    a.download = baseName(ui.file.textContent || 'model') + '.png';
    document.body.appendChild(a); a.click(); a.remove();
    toast('✓ 已保存 3D 截图');
  }
  // ---------- 视图 ----------
  function fitView(){ if (modelGroup) focusBox(new THREE.Box3().setFromObject(modelGroup)); }
  function setView(kind){
    if (!modelGroup || !camera || !controls) return;
    const bb = new THREE.Box3().setFromObject(modelGroup);
    if (bb.isEmpty()) return;
    const c = bb.getCenter(new THREE.Vector3());
    const sz = bb.getSize(new THREE.Vector3());
    const diag = Math.max(sz.length(), 1e-3);
    const dirs = {
      iso: [1, 0.62, 1], front: [0, 0, 1], back: [0, 0, -1],
      left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.001],
    };
    const normalizedKind = dirs[kind] ? kind : 'iso';
    if (ui.viewSel && ui.viewSel.value !== normalizedKind) ui.viewSel.value = normalizedKind;
    const d = new THREE.Vector3(...dirs[normalizedKind]).normalize();
    kind = normalizedKind;
    camera.up.set(0, 1, 0);
    if (kind === 'top') camera.up.set(0, 0, -1);
    camera.position.copy(c).addScaledVector(d, diag * 1.9);
    camera.near = Math.max(diag / 1000, 0.01);
    camera.far = diag * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(c);
    controls.update();
  }
  function focusBox(bb){
    if (bb.isEmpty()) return;
    const c = bb.getCenter(new THREE.Vector3());
    const sz = bb.getSize(new THREE.Vector3());
    const diag = Math.max(sz.length(), 1e-3);
    const dist = diag * 1.9;
    const dir = new THREE.Vector3(1, 0.62, 1).normalize();
    camera.position.copy(c).addScaledVector(dir, dist);
    camera.near = Math.max(diag / 1000, 0.01);
    camera.far = diag * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(c);
    controls.update();
  }

  // ---------- 显示切换 ----------
  function show(){
    if (!ui.ov) buildUI();
    ui.ov.style.display = 'flex';
    if (document.body) document.body.dataset.cad3dMode = '1';
    if (!curMeshes.length && ui.welcome) ui.welcome.style.display = 'flex';
    initGL();
    if (glReady) controls.enabled = true;
    startAnimate();
    requestAnimationFrame(onResize);
  }
  function hide(){
    if (ui.ov){
      ui.ov.style.display = 'none';
      if (glReady) controls.enabled = false;
    }
    if (rafId){ cancelAnimationFrame(rafId); rafId = 0; }
    if (document.body) delete document.body.dataset.cad3dMode;
  }
  function isActive(){ return !!ui.ov && ui.ov.style.display !== 'none'; }

  // ---------- 杂项 ----------
  let toastTimer = null;
  function toast(msg, isErr){
    ui.toast.textContent = msg;
    ui.toast.style.display = 'block';
    ui.toast.style.borderColor = isErr ? '#ff5f6d' : '#3a4557';
    ui.toast.style.color = isErr ? '#ffd3d6' : '#d8e0ec';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.style.display = 'none', isErr ? 6000 : 3200);
  }
  function setLoading(on, text){
    ui.loading.style.display = on ? 'flex' : 'none';
    ui.cancel.style.display = on ? 'inline-block' : 'none';
    if (text) ui.loadText.textContent = text;
  }
  function fmtInt(n){ return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  window.CAD3D = {
    is3D: name => EXT_RE.test(name),
    getMeshSrcs: () => curSrcs,
    getFileName: () => (ui.file ? ui.file.textContent : ''),
    captureDataURL,
    open,
    show, hide, isActive,
    setView, screenshotPNG, clearMeasurements,
    // AI 建模接入（V1.2.0）：add(srcs, opts) → 返回成功加入的实体数
    ai: {
      add: addAIObjects,
      count: () => curMeshes.length,
    },
    debug: () => {
      const m = curMeshes[selIdx];
      return {
        glReady, animRunning: rafId !== 0, meshes: curMeshes.length,
        tris: curMeshes.reduce((s, x) => s + x.tris, 0),
        panMode, leftBtn: (glReady && controls) ? controls.mouseButtons.LEFT : null,
        sel: selIdx, selName: m ? m.name : null,
        selPos: m ? [m.mesh.position.x, m.mesh.position.y, m.mesh.position.z] : null,
        selColor: (m && m.mesh.material && m.mesh.material.color) ? m.mesh.material.color.getHex() : null,
        gmode: m ? gmode : null,
        undo: undoStack.length, fmt: lastFmt,
        trisTotal: totalTriCount, fileSize: activeFileSize,
        measureMode, measureItems: measureGroup ? measureGroup.children.length : 0,
      };
    },
    // 内部编辑接口（亦供自动化测试调用）
    edit: {
      select: i => { setSelect(typeof i === 'number' ? i : null); return selIdx; },
      move: (dx, dy, dz) => {
        const m = selEntry(); if (!m) return false;
        const o = m.mesh;
        const before = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
        o.position.x += dx; o.position.y += dy; o.position.z += dz;
        pushUndo('移动', () => { o.position.copy(before.p); o.quaternion.copy(before.q); o.scale.copy(before.s); });
        return true;
      },
      setColor: v => { setSelColor(v, true); return !!selEntry(); },
      duplicate: () => { const n0 = curMeshes.length; duplicateSelected(); return curMeshes.length > n0; },
      remove: () => { if (!selEntry()) return false; deleteSelected(); return true; },
      reset: () => { if (!selEntry()) return false; resetSelected(); return true; },
      undo: () => { doUndo(); return undoStack.length; },
      mode: m => { setGizmoMode(m); return gmode; },
      exportGLB: () => exportGLB(),
      exportSTL: () => exportSTL(),
      exportOBJ: () => exportOBJ(),
      exportSTEP: () => exportSTEP(),
    },
  };
})();
