// V1.1.0 E2E：直测桌面快捷方式指向的成品部署路径
// 覆盖：原 8 项（DWG/STEP/平移/返回2D）+ 新格式逐个加载 + 点选 + 编辑操作 + 撤销 + 导出 GLB
const {resolvePlaywright,resolveEdge,pageUrl,sample,fixture}=require('./test_helpers.cjs');
const {chromium}=resolvePlaywright();
const fs=require('fs');
const path=require('path');
const EDGE=resolveEdge();
const PAGE=pageUrl();
const DIR=path.join(__dirname,'samples')+path.sep;
const DWG=process.env.CAD_TEST_DWG||fixture('minimal.dxf');
const STEP=process.env.CAD_TEST_STEP||sample('cube.stp');
let pass=0, fail=0, skip=0;
function chk(name, ok, extra){ console.log((ok?'PASS':(ok===null?'SKIP':'FAIL'))+' | '+name+(extra?(' | '+extra):'')); if(ok===null)skip++; else ok?pass++:fail++; }
(async()=>{
  const b=await chromium.launch({executablePath:EDGE,headless:true,args:['--allow-file-access-from-files']});
  const p=await b.newPage({viewport:{width:1280,height:800},acceptDownloads:true});
  const errs=[];
  p.on('pageerror', e=>errs.push(e.message));
  await p.goto(PAGE,{waitUntil:'load'});
  await p.waitForTimeout(800);
  chk('页面加载无JS错误', errs.length===0, errs.join('; ').slice(0,100));

  // ===== 原 8 项 =====
  // 1) DWG（工作根目录无 dwg-runtime.js 场景，内联引擎）
  if (fs.existsSync(DWG)){
    await p.setInputFiles('#fileInput', DWG);
    try{
      await p.waitForFunction(()=> typeof state!=='undefined' && state.drawables && state.drawables.length>0, {timeout:90000});
      const info=await p.evaluate(()=>({n:state.drawables.length, layers:Object.keys(state.model?state.model.layers:{}).length, name:state.fileName||''}));
      chk('DWG 打开（内联引擎）', info.n>0, info.n+' 实体, '+info.layers+' 图层');
      const ov=await p.evaluate(()=>{const el=document.getElementById('c3dOverlay');return el?getComputedStyle(el).display:'absent';});
      chk('2D 模式无 3D 覆盖层', ov==='none'||ov==='absent', 'display='+ov);
    }catch(e){ chk('DWG 打开（内联引擎）', false, e.message.slice(0,120)); }
  } else {
    chk('DWG 打开（内联引擎）', null, '样例 DWG 不在本机，跳过');
    chk('2D 模式无 3D 覆盖层', null, '依赖上一项，跳过');
  }

  // 2) STEP → 自动切 3D
  await p.setInputFiles('#fileInput', STEP);
  try{
    await p.waitForFunction(()=> window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().tris>0, {timeout:120000});
    const m=await p.evaluate(()=>window.CAD3D.debug());
    chk('STEP 分流到 3D', m.meshes>0 && m.tris>0, m.meshes+' 模型, '+m.tris+' 三角面');
    const mv=await p.evaluate(()=>{
      const d0=window.CAD3D.debug();
      const b=document.querySelector('.c3d-btn[data-act="pan"]');
      b.click();
      const d1=window.CAD3D.debug();
      b.click();
      const d2=window.CAD3D.debug();
      return {d0,d1,d2,hasBtn:!!b};
    });
    chk('右键/中键平移配置', mv.d0.leftBtn===0, 'LEFT='+mv.d0.leftBtn+'(0=旋转)');
    chk('平移模式按钮', mv.hasBtn && mv.d1.panMode===true && mv.d1.leftBtn===2 && mv.d2.panMode===false && mv.d2.leftBtn===0,
        'toggle: '+mv.d0.panMode+'→'+mv.d1.panMode+'→'+mv.d2.panMode);
    // 返回 2D，状态保留
    await p.evaluate(()=>window.CAD3D.hide());
    await p.waitForTimeout(600);
    const back=await p.evaluate(()=>({n:(typeof state!=='undefined'&&state.drawables)?state.drawables.length:0, disp:getComputedStyle(document.getElementById('c3dOverlay')).display}));
    if (back.n>0) chk('返回 2D 状态保留', back.disp==='none', back.n+' 实体, overlay='+back.disp);
    else chk('返回 2D 状态保留', null, '无 DWG 前置状态，仅验证 overlay 隐藏');
  }catch(e){ chk('STEP 分流到 3D', false, e.message.slice(0,120)); }

  // ===== 新格式逐个加载 =====
  const FORMATS=[['STL','cube.stl'],['OBJ','cube.obj'],['GLB','cube.glb'],['PLY','cube.ply'],['DAE','cube.dae'],['3MF','cube.3mf'],['FBX','cube.fbx']];
  const fmtResults={};
  for (const [label,fn] of FORMATS){
    try{
      await p.setInputFiles('#fileInput', DIR+fn);
      await p.waitForFunction(()=> window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().tris>0, {timeout:30000});
      const d=await p.evaluate(()=>{const x=window.CAD3D.debug();return {meshes:x.meshes,tris:x.tris,fmt:x.fmt};});
      chk('打开 '+label+'（'+fn+'）', d.meshes>0 && d.tris>0, d.meshes+' 模型, '+d.tris+' 三角面');
      fmtResults[label]=d;
    }catch(e){ chk('打开 '+label+'（'+fn+'）', false, e.message.slice(0,120)); }
  }

  // ===== 点选（重开 STL 单网格，canvas 中心点击应命中）=====
  try{
    await p.setInputFiles('#fileInput', DIR+'cube.stl');
    await p.waitForFunction(()=> window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().tris>0, {timeout:30000});
    await p.waitForTimeout(300);
    const box=await p.locator('#c3dGl').boundingBox();
    await p.mouse.click(box.x+box.width/2, box.y+box.height/2);
    await p.waitForTimeout(200);
    let d=await p.evaluate(()=>window.CAD3D.debug());
    chk('点选模型（canvas 中心）', d.sel===0 && d.selName, 'sel='+d.sel+' name='+d.selName);
    // 点空白（画布左上角远离模型处）取消选中
    await p.mouse.click(box.x+15, box.y+15);
    await p.waitForTimeout(200);
    d=await p.evaluate(()=>window.CAD3D.debug());
    chk('点空白取消选中', d.sel===-1, 'sel='+d.sel);
  }catch(e){ chk('点选模型（canvas 中心）', false, e.message.slice(0,120)); }

  // ===== 编辑操作（内部接口断言）=====
  try{
    const r=await p.evaluate(async ()=>{
      const E=window.CAD3D.edit, D=()=>window.CAD3D.debug();
      const out={};
      E.select(0);
      out.sel=D().sel;
      const p0=D().selPos.slice();
      E.move(5,2,1);
      const p1=D().selPos;
      out.moved=(p1[0]-p0[0]).toFixed(3)==='5.000' && (p1[1]-p0[1]).toFixed(3)==='2.000';
      // Ctrl+Z 撤销移动
      E.undo();
      out.undoMove=Math.abs(D().selPos[0]-p0[0])<1e-6 && Math.abs(D().selPos[1]-p0[1])<1e-6;
      // 改色
      E.setColor('#ff0000');
      out.color=D().selColor;
      // 复制
      const n0=D().meshes, t0=D().tris;
      E.duplicate();
      out.dup={n:D().meshes, tris:D().tris, sel:D().sel};
      out.dupOK=D().meshes===n0+1 && D().tris===t0*2;
      // 删除副本 → 撤销删除
      E.remove();
      out.delOK=D().meshes===n0;
      E.undo();
      out.undoDel=D().meshes===n0+1;
      // 撤销复制
      E.undo();
      out.undoDup=D().meshes===n0;
      // 重置变换
      E.select(0);
      E.move(3,0,0);
      E.reset();
      const pr=D().selPos;
      out.resetOK=Math.abs(pr[0]-p0[0])<1e-6 && Math.abs(pr[1]-p0[1])<1e-6 && Math.abs(pr[2]-p0[2])<1e-6;
      // gizmo 模式
      E.mode('rotate');
      out.gmode=D().gmode;
      E.mode('scale');
      out.gmode2=D().gmode;
      // 内部导出：GLB / STL / OBJ / STEP（不破坏 live 场景模型）
      const meshesBeforeExp = D().meshes;
      const buf=await E.exportGLB();
      const magic=new Uint8Array(buf.slice(0,4));
      out.exportBytes=buf.byteLength;
      out.exportMagic=String.fromCharCode(magic[0],magic[1],magic[2],magic[3]);
      const stlBuf=await E.exportSTL();
      out.stlBytes=stlBuf ? (stlBuf.byteLength || 0) : 0;
      const objTxt=await E.exportOBJ();
      out.objOk=typeof objTxt === 'string' && objTxt.includes('v ') && objTxt.includes('f ');
      const stepTxt=await E.exportSTEP();
      out.stepOk=typeof stepTxt === 'string' && stepTxt.startsWith('ISO-10303-21;') && stepTxt.includes('END-ISO-10303-21;') && stepTxt.includes('FACETED_BREP');
      out.stepTxt=stepTxt;
      out.meshesAfterExp=D().meshes;
      out.meshesPreserved=out.meshesAfterExp === meshesBeforeExp;
      return out;
    });
    chk('编辑：选中', r.sel===0, 'sel='+r.sel);
    chk('编辑：移动生效', r.moved, JSON.stringify(r.moved));
    chk('编辑：Ctrl+Z 撤销移动', r.undoMove, JSON.stringify(r.undoMove));
    chk('编辑：改色 #ff0000', r.color===0xff0000, '0x'+(r.color||0).toString(16));
    chk('编辑：复制（模型数+1，面数×2）', r.dupOK, r.dup.n+' 模型, sel='+r.dup.sel);
    chk('编辑：删除生效', r.delOK, JSON.stringify(r.delOK));
    chk('编辑：撤销删除', r.undoDel, JSON.stringify(r.undoDel));
    chk('编辑：撤销复制', r.undoDup, JSON.stringify(r.undoDup));
    chk('编辑：重置变换', r.resetOK, JSON.stringify(r.resetOK));
    chk('编辑：gizmo 模式切换', r.gmode==='rotate' && r.gmode2==='scale', r.gmode+'→'+r.gmode2);
    chk('导出 GLB（内部接口）', r.exportMagic==='glTF' && r.exportBytes>200, r.exportMagic+' '+r.exportBytes+'B');
    chk('导出 STL（二进制且不崩溃）', r.stlBytes>84, r.stlBytes+'B');
    chk('导出 OBJ（有效网格文本且不清空场景）', r.objOk && r.meshesPreserved, 'meshes='+r.meshesAfterExp);
    chk('导出 STEP（标准 ISO-10303-21 AP214）', r.stepOk, r.stepOk ? 'ISO-10303-21 OK' : 'invalid');
    // 导出 STEP 回读验证（用 OCCT 解析导出的 STEP）
    const roundTrip = await p.evaluate(async (stepText) => {
      const f = new File([stepText], 'roundtrip.step', { type: 'application/step' });
      await window.CAD3D.open(f);
      return window.CAD3D.debug();
    }, r.stepTxt);
    chk('导出 STEP 可被 OCCT 正常回读', roundTrip.meshes > 0 && roundTrip.tris > 0, roundTrip.meshes + ' 模型, ' + roundTrip.tris + ' 面');
  }catch(e){ chk('编辑：内部接口断言', false, e.message.slice(0,150)); }

  // ===== 工具栏导出下拉未选中模型时也可用，且选择 GLB 触发 download 事件 =====
  try{
    const expEnabledWithoutSel = await p.evaluate(() => {
      window.CAD3D.edit.select(null);
      return !document.getElementById('c3dExportSel').classList.contains('dis');
    });
    chk('未单选零件时导出下拉保持可用', expEnabledWithoutSel);
    const dlPromise=p.waitForEvent('download',{timeout:20000});
    await p.selectOption('#c3dExportSel','glb');
    const dl=await dlPromise;
    chk('导出 GLB download 事件', /\.glb$/i.test(dl.suggestedFilename()), dl.suggestedFilename());
  }catch(e){ chk('导出 GLB download 事件', false, e.message.slice(0,120)); }

  // ===== hide() 暂停渲染循环并清理 cad3dMode =====
  try{
    const loopState = await p.evaluate(() => {
      const activeBefore = window.CAD3D.debug().animRunning && document.body.dataset.cad3dMode === '1';
      window.CAD3D.hide();
      const afterHide = !window.CAD3D.debug().animRunning && !document.body.dataset.cad3dMode;
      window.CAD3D.show();
      const afterShow = window.CAD3D.debug().animRunning && document.body.dataset.cad3dMode === '1';
      return { activeBefore, afterHide, afterShow };
    });
    chk('3D 隐藏时暂停 WebGL 循环并同步状态标记', loopState.activeBefore && loopState.afterHide && loopState.afterShow, JSON.stringify(loopState));
  }catch(e){ chk('3D 隐藏时暂停 WebGL 循环并同步状态标记', false, e.message.slice(0,120)); }

  // ===== 编辑按钮禁用态 + 帮助/欢迎卡 =====
  try{
    const uiSt=await p.evaluate(()=>{
      const E=window.CAD3D.edit;
      E.select(null);
      const dis=document.querySelector('.c3d-btn[data-act="dup"]').classList.contains('dis');
      E.select(0);
      const en=!document.querySelector('.c3d-btn[data-act="dup"]').classList.contains('dis');
      E.select(null);
      return {dis, en};
    });
    chk('编辑按钮禁用/启用联动', uiSt.dis && uiSt.en, JSON.stringify(uiSt));
  }catch(e){ chk('编辑按钮禁用/启用联动', false, e.message.slice(0,120)); }

  chk('全程无JS错误', errs.length===0, errs.length?errs.join('; ').slice(0,150):'');
  await b.close();
  console.log('RESULT: '+pass+' pass, '+fail+' fail, '+skip+' skip');
  process.exit(fail?1:0);
})().catch(e=>{console.error('ERR',e.message);process.exit(2)});
