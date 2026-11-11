// 验证发布成品：仓库成品/版本归档一致性 + DXF/DWG 打开 + STEP 分流
// 可选环境变量：CAD_TEST_PAGE / CAD_TEST_EDGE / CAD_TEST_PLAYWRIGHT / CAD_TEST_DWG / CAD_TEST_STEP
const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const {projectRoot,resolvePlaywright,resolveEdge,pageUrl,sample,fixture}=require('./test_helpers.cjs');
const {chromium}=resolvePlaywright();
const EDGE=resolveEdge();
const PAGE=pageUrl();
const DWG=process.env.CAD_TEST_DWG||fixture('minimal.dxf');
const STEP=process.env.CAD_TEST_STEP||sample('cube.stp');
// 默认构建只校验仓库内成品与版本归档；外部在线目录由 publish:online 单独校验。
const SHIP_A=process.env.CAD_TEST_SHIP_A||path.join(projectRoot,'CADViewer-全能版.html');
let pass=0, fail=0;
function chk(name, ok, extra){ console.log((ok?'PASS':'FAIL')+' | '+name+(extra?(' | '+extra):'')); ok?pass++:fail++; }
(async()=>{
  // 0) 仓库成品与版本归档 SHA-256 比对（外部部署另由 publish/test:online 负责）
  try{
    const info=JSON.parse(fs.readFileSync(path.join(projectRoot,'release','release-info.json'),'utf8'));
    const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const archive=path.join(projectRoot,info.files.archive.path);
    const a=sha(SHIP_A), b=sha(archive);
    chk('仓库成品与版本归档 SHA-256 一致', a===b && a===info.sha256, a.slice(0,12)+' / '+b.slice(0,12));
    chk('部署目标元数据结构有效', Array.isArray(info.deploymentTargets), 'targets='+info.deploymentTargets.length);
  }catch(e){
    chk('仓库成品与版本归档 SHA-256 一致', false, '文件缺失或不可读: '+e.message.slice(0,100));
  }
  const b=await chromium.launch({executablePath:EDGE,headless:true,args:['--allow-file-access-from-files']});
  const p=await b.newPage({viewport:{width:1280,height:800}});
  const errs=[];
  p.on('pageerror', e=>errs.push(e.message));
  await p.goto(PAGE,{waitUntil:'load'});
  await p.waitForTimeout(800);
  chk('页面加载无JS错误', errs.length===0, errs.join('; ').slice(0,100));

  // 1) DWG（原失败场景：工作根目录无 dwg-runtime.js）
  await p.setInputFiles('#fileInput', DWG);
  try{
    await p.waitForFunction(()=> typeof state!=='undefined' && state.drawables && state.drawables.length>0, {timeout:90000});
    const info=await p.evaluate(()=>({n:state.drawables.length, layers:Object.keys(state.model?state.model.layers:{}).length, name:state.fileName||''}));
    chk('2D 图纸打开', info.n>0, info.n+' 实体, '+info.layers+' 图层');
    // 2D 模式未被 3D 覆盖层劫持
    const ov=await p.evaluate(()=>{const el=document.getElementById('c3dOverlay');return el?getComputedStyle(el).display:'absent';});
    chk('2D 模式无 3D 覆盖层', ov==='none'||ov==='absent', 'display='+ov);
  }catch(e){ chk('2D 图纸打开', false, e.message.slice(0,120)); }

  // 2) STEP → 自动切 3D
  await p.setInputFiles('#fileInput', STEP);
  try{
    await p.waitForFunction(()=> window.CAD3D && window.CAD3D.debug && window.CAD3D.debug().tris>0, {timeout:120000});
    const m=await p.evaluate(()=>window.CAD3D.debug());
    chk('STEP 分流到 3D', m.meshes>0 && m.tris>0, m.meshes+' 模型, '+m.tris+' 三角面');
    // 2b) 平移多通道：中键/右键=PAN、平移模式按钮切换左键、方向键监听
    const mv=await p.evaluate(()=>{
      const d0=window.CAD3D.debug();
      const b=document.querySelector('.c3d-btn[data-act="pan"]');
      b.click();
      const d1=window.CAD3D.debug();
      b.click();
      const d2=window.CAD3D.debug();
      return {d0,d1,d2,hasBtn:!!b};
    });
    chk('右键/中键平移配置', mv.d0.leftBtn===0, 'LEFT='+mv.d0.leftBtn+'(0=旋转), 中键/右键=2(平移)');
    chk('平移模式按钮', mv.hasBtn && mv.d1.panMode===true && mv.d1.leftBtn===2 && mv.d2.panMode===false && mv.d2.leftBtn===0,
        'toggle: '+mv.d0.panMode+'→'+mv.d1.panMode+'→'+mv.d2.panMode+', LEFT '+mv.d0.leftBtn+'→'+mv.d1.leftBtn+'→'+mv.d2.leftBtn);
    // 3) 返回 2D，状态保留
    await p.evaluate(()=>window.CAD3D.hide());
    await p.waitForTimeout(600);
    const back=await p.evaluate(()=>({n:state.drawables.length, disp:getComputedStyle(document.getElementById('c3dOverlay')).display}));
    chk('返回 2D 状态保留', back.n>0 && back.disp==='none', back.n+' 实体, overlay='+back.disp);
  }catch(e){ chk('STEP 分流到 3D', false, e.message.slice(0,120)); }

  chk('全程无JS错误', errs.length===0, errs.length?errs.join('; ').slice(0,150):'');
  await b.close();
  console.log('RESULT: '+pass+' pass, '+fail+' fail');
  process.exit(fail?1:0);
})().catch(e=>{console.error('ERR',e.message);process.exit(2)});
