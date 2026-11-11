// qa_ai_v12.cjs —— QA 独立补充验收 V1.3.0 AI 绘图（含预览确认）
// 与工程师 test_ai_v12.cjs 不重叠的补充用例，直测【部署成品】CADViewer-全能版.html：
//   A. 极端/恶意输入（负半径/NaN/超限坐标/空 entities/超500上限/超长文本/对象式点列）
//   B. 2D 生成后真实导出 DXF → 验证 AI_GEN 图层与实体写入
//   C. 连续两次 2D 生成 → 第二次不清空第一次
//   D. 缺 API Key（Ollama 场景）→ 请求照发且无 Authorization 头
//   E. 3D 生成（含 torus/圆轮廓 extrude/非法实体）→ 导出 GLB → 解析二进制验证 AI_GEN_* 节点
//   F. 3D 全部非法实体 → 友好报错
//   G. 3D 模式持久化 + 成品页配置回填
//   H. UI 走查：面板拖动 / z-index 高于 3D 覆盖层 / CSS 变量适配 / 截图
const {resolvePlaywright,resolveEdge,pageUrl}=require('./test_helpers.cjs');
const {chromium}=resolvePlaywright();
const fs=require('fs');
const os=require('os');
const path=require('path');
const EDGE=resolveEdge();
const PAGE=process.argv[2]||pageUrl();
const SHOTS=path.join(os.tmpdir(),'cad_qa_shots')+path.sep;
const TMP_DXF=path.join(os.tmpdir(),'cad_qa_ai_out.dxf');
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS,{recursive:true});
let pass=0, fail=0;
function chk(name, ok, extra){ console.log((ok?'PASS':'FAIL')+' | '+name+(extra?(' | '+String(extra).slice(0,160)):'')); ok?pass++:fail++; }
function llmBody(content){
  return JSON.stringify({id:'qa',object:'chat.completion',choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage:{total_tokens:1}});
}
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'};
(async()=>{
  const b=await chromium.launch({executablePath:EDGE,headless:true,args:['--allow-file-access-from-files']});
  const p=await b.newPage({viewport:{width:1360,height:860},acceptDownloads:true});
  const errs=[];
  p.on('pageerror',e=>errs.push(e.message));
  let llmMock=null, lastReqHeaders=null, llmCalls=0;
  await p.route('**/chat/completions',route=>{
    const req=route.request();
    if (req.method()==='OPTIONS') return route.fulfill({status:204,headers:CORS});
    llmCalls++; lastReqHeaders=req.headers();
    if (!llmMock) return route.fulfill({status:500,body:'no mock',headers:CORS});
    return llmMock(route,req);
  });
  await p.goto(PAGE,{waitUntil:'load'});
  await p.waitForTimeout(1200);
  await p.evaluate(()=>{ for(const k of Object.keys(localStorage)) if(k.startsWith('cad3d_ai_')) localStorage.removeItem(k); });
  await p.evaluate(()=>window.CADAI.open());
  await p.evaluate(()=>window.CADAI.setMode('2d'));
  await p.check('#aiConsent');
  // 填写基础配置（本套件统一用 mock，Key 留空验证 D 场景）
  await p.fill('#aiBase','https://mock.local/v1');
  await p.fill('#aiModel','qa-mock-model');
  await p.evaluate(()=>{ document.getElementById('aiBase').onchange(new Event('change')); document.getElementById('aiModel').onchange(new Event('change')); });

  // ===== A. 极端/恶意输入（UI 全链路，mock 返回脏 JSON）=====
  const dirty=llmBody(JSON.stringify({entities:[
    {type:'circle',cx:0,cy:0,r:-5},                                  // 负半径 → 跳过
    {type:'circle',cx:10,cy:10,r:'NaN'},                             // NaN 字符串 → 跳过
    {type:'line',x1:0,y1:0,x2:2e6,y2:0},                             // 超坐标上限 → 跳过
    {type:'line',x1:0,y1:0,x2:'Infinity',y2:50},                     // Infinity → 跳过
    {type:'text',x:0,y:80,text:'长'.repeat(2000),height:5},          // 超长文本 → 截 500
    {type:'polyline',points:[{x:0,y:0},{x:50,y:0},{y:30},[60,'abc'],[60,30]],closed:false}, // 对象式点列+非法点过滤
    {type:'rect',x:0,y:0,w:40,h:30},                                 // 正常
  ]}));
  llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:dirty});
  await p.fill('#aiPrompt','恶意输入回归');
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:15000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:15000});
    const r=await p.evaluate(()=>{
      const ai=state.model.entities.filter(e=>e.groups.some(g=>g[0]===8&&g[1]==='AI_GEN'));
      const txt=ai.find(e=>e.type==='MTEXT');
      const pl=ai.find(e=>e.type==='LWPOLYLINE'&&e.groups.filter(g=>g[0]===10).length===3);
      return {n:ai.length, types:ai.map(e=>e.type).join(','), txtLen:txt?String(txt.groups.find(g=>g[0]===1)[1]).length:0, plOK:!!pl};
    });
    chk('A1 恶意输入：3 个有效实体入库（非法 4 个被跳过）', r.n===3, 'n='+r.n+' ['+r.types+']');
    chk('A2 负半径/NaN/Infinity/超限坐标全部被拒', !/CIRCLE/.test(r.types) && !r.types.includes('LINE,LINE'), r.types);
    chk('A3 超长文本截断到 500 字符', r.txtLen===500, 'len='+r.txtLen);
    chk('A4 对象式点列+非法点过滤后 polyline 正常', r.plOK);
  }catch(e){ chk('A 恶意输入流程', false, e.message.slice(0,150)); }

  // A5 空 entities 数组
  llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:llmBody('{"entities":[]}')});
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:15000});
    const msg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    chk('A5 空 entities → 明确报错', /entities/.test(msg), msg.slice(0,80));
  }catch(e){ chk('A5 空 entities', false, e.message.slice(0,120)); }

  // A6 超过 500 实体上限
  const many=llmBody(JSON.stringify({entities:Array.from({length:501},(_,i)=>({type:'circle',cx:i,cy:0,r:1}))}));
  llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:many});
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:15000});
    const msg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    const cnt=await p.evaluate(()=>state.model.entities.filter(e=>e.groups.some(g=>g[0]===8&&g[1]==='AI_GEN')).length);
    chk('A6 501 实体 → 整单拒绝（不部分写入）', /上限/.test(msg) && cnt===3, 'msg='+msg.slice(0,60)+' aiCnt='+cnt);
  }catch(e){ chk('A6 上限拒绝', false, e.message.slice(0,120)); }

  // ===== B. 2D 生成 → 真实导出 DXF → 验证 AI_GEN 写入 =====
  const b2=llmBody('{"entities":[{"type":"line","x1":0,"y1":0,"x2":100,"y2":0},{"type":"circle","cx":50,"cy":0,"r":10}]}');
  llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:b2});
  await p.fill('#aiPrompt','B 场景');
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:15000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:15000});
    const dlP=p.waitForEvent('download',{timeout:15000});
    await p.evaluate(()=>exportDXF());
    const dl=await dlP;
    await dl.saveAs(TMP_DXF);
    const dxf=fs.readFileSync(TMP_DXF,'utf8');
    const layerBlk=dxf.match(/0\nLAYER\n2\nAI_GEN\n[\s\S]*?(?=0\nLAYER|$)/);
    const aiEnt=dxf.match(/8\nAI_GEN\n/);
    chk('B1 DXF 导出成功且含 AI_GEN 图层定义', !!layerBlk, layerBlk?('color62='+(layerBlk[0].match(/62\n(-?\d+)/)||[])[1]):'missing');
    chk('B2 DXF ENTITIES 含 AI_GEN 实体组码', !!aiEnt, (dxf.match(/8\nAI_GEN\n/g)||[]).length+' 处');
    chk('B3 AI_GEN 图层颜色=3(绿)', layerBlk && /62\n3\n/.test(layerBlk[0]));
    fs.unlinkSync(TMP_DXF);
  }catch(e){ chk('B DXF 导出链路', false, e.message.slice(0,150)); }

  // ===== C. 连续两次生成 → 不清空第一次 =====
  try{
    const n1=await p.evaluate(()=>state.model.entities.filter(e=>e.groups.some(g=>g[0]===8&&g[1]==='AI_GEN')).length);
    const b3=llmBody('{"entities":[{"type":"rect","x":200,"y":200,"w":30,"h":30}]}');
    llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:b3});
    await p.fill('#aiPrompt','C 第二次生成');
    await p.click('#aiGen');
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:15000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:15000});
    const n2=await p.evaluate(()=>state.model.entities.filter(e=>e.groups.some(g=>g[0]===8&&g[1]==='AI_GEN')).length);
    chk('C 连续生成累加不清空（'+n1+'→'+n2+'）', n2===n1+1);
  }catch(e){ chk('C 连续生成', false, e.message.slice(0,120)); }

  // ===== D. 缺 API Key（Ollama 场景）→ 请求照发、无 Authorization 头 =====
  try{
    await p.evaluate(()=>{ document.getElementById('aiKey').value=''; document.getElementById('aiKey').onchange(new Event('change')); });
    const b4=llmBody('{"entities":[{"type":"line","x1":0,"y1":0,"x2":5,"y2":5}]}');
    llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:b4});
    await p.fill('#aiPrompt','D 无 Key 场景');
    await p.click('#aiGen');
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:15000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:15000});
    chk('D1 无 API Key 仍正常生成（本地 Ollama 场景）', true);
    chk('D2 请求未携带 Authorization 头', lastReqHeaders && !lastReqHeaders.authorization, JSON.stringify(Object.keys(lastReqHeaders||{})));
  }catch(e){ chk('D 无 Key 场景', false, e.message.slice(0,120)); }

  // ===== E. 3D：torus + 圆轮廓 extrude + 非法实体 → GLB 导出解析 =====
  try{
    const s3d=llmBody(JSON.stringify({solids:[
      {op:'box',x:-40,y:0,z:-40,w:80,h:30,d:80},
      {op:'torus',x:0,y:30,z:0,r:20,tube:5},
      {op:'extrude',profile:{entities:[{type:'circle',cx:0,cy:0,r:15}]}},   // 缺 depth → 无效
      {op:'extrude',profile:{entities:[{type:'polyline',points:[[100,0],[160,0],[160,40],[100,40]],closed:true}]},"depth":15,x:100,y:0,z:0},
      {op:'box',x:0,y:0,z:0,w:-10,h:5,d:5},                                 // 负尺寸 → 无效
      {op:'unknown_op',foo:1},                                              // 未知 op → 无效
    ]}));
    llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:s3d});
    await p.evaluate(()=>window.CADAI.setMode('3d'));
    await p.fill('#aiPrompt','E 3D 场景');
    await p.click('#aiGen');
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:25000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:25000});
    const st=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    const dbg=await p.evaluate(()=>window.CAD3D.debug());
    chk('E1 3D 生成 3 个有效实体（4 个非法被跳过）', dbg.meshes===3, st.slice(0,60)+' meshes='+dbg.meshes);
    // 撤销本次，保留干净场景再正式生成导出用对象
    await p.evaluate(()=>window.CAD3D.edit.undo());
    const s3b=llmBody(JSON.stringify({solids:[
      {op:'box',x:-40,y:0,z:-40,w:80,h:30,d:80},
      {op:'sphere',x:0,y:60,z:0,r:20},
      {op:'extrude',profile:{entities:[{type:'circle',cx:0,cy:0,r:15}]},"depth":15,x:0,y:30,z:0},
    ]}));
    llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:s3b});
    await p.click('#aiGen');
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:25000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入/.test(document.getElementById('aiStatus').textContent),{timeout:25000});
    const bufB64=await p.evaluate(async()=>{ const buf=await window.CAD3D.edit.exportGLB(); let s=''; const u=new Uint8Array(buf); for(let i=0;i<u.length;i+=32768) s+=String.fromCharCode.apply(null,u.subarray(i,i+32768)); return btoa(s); });
    const glb=Buffer.from(bufB64,'base64');
    chk('E2 GLB 导出为二进制 glTF', glb.slice(0,4).toString('ascii')==='glTF', glb.length+'B');
    const jsonLen=glb.readUInt32LE(12);
    const gj=JSON.parse(glb.slice(20,20+jsonLen).toString('utf8'));
    const meshes=gj.meshes||[];
    const meshNames=meshes.map(m=>m.name||'');
    const nodeNames=(gj.nodes||[]).map(n=>n.name||'');
    // 身份验证：AI_GEN_* 命名 + 包围盒核对（box 80×30×80 @(-40,0,-40)）
    const boxPrim=meshes[0] && meshes[0].primitives[0];
    const boxAcc=boxPrim && gj.accessors[boxPrim.attributes.POSITION];
    const bbOK = boxAcc && Math.abs(boxAcc.min[0]-(-40))<1e-3 && Math.abs(boxAcc.max[0]-40)<1e-3
      && Math.abs(boxAcc.max[1]-30)<1e-3 && Math.abs(boxAcc.min[2]-(-40))<1e-3 && Math.abs(boxAcc.max[2]-40)<1e-3;
    chk('E3 GLB 含 3 个网格（内嵌导出器不写 mesh 名，命名验证在 E4 节点层）', meshes.length===3, meshNames.join(',')||'(mesh名空=导出器行为)');
    chk('E4 GLB 节点名同步 AI_GEN_*（ISSUE-2 修复验证）', nodeNames.filter(n=>/^AI_GEN_/.test(n)).length===3, nodeNames.join(','));
    chk('E4b GLB 网格包围盒与 box 规格一致', bbOK, 'boxMin='+(boxAcc?boxAcc.min:'?')+' boxMax='+(boxAcc?boxAcc.max:'?'));
    chk('E5 GLB 含三角形索引数据（挤出圆柱轮廓三角化）', meshes.length===3 && (gj.accessors||[]).length>3, 'meshes='+meshes.length);
  }catch(e){ chk('E 3D 生成+GLB', false, e.message.slice(0,150)); }

  // ===== F. 3D 全部非法 → 报错不落场景 =====
  try{
    const before=await p.evaluate(()=>window.CAD3D.debug().meshes);
    const bad=llmBody(JSON.stringify({solids:[{op:'box',w:-1,h:-1,d:-1},{op:'sphere',r:0}]}));
    llmMock=r=>r.fulfill({status:200,contentType:'application/json',headers:CORS,body:bad});
    await p.fill('#aiPrompt','F 全非法');
    await p.click('#aiGen');
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:20000});
    const msg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    const after=await p.evaluate(()=>window.CAD3D.debug().meshes);
    chk('F 3D 全非法实体 → 报错且场景不变', /无效|可识别/.test(msg) && after===before, msg.slice(0,70)+' meshes='+after);
  }catch(e){ chk('F 全非法场景', false, e.message.slice(0,120)); }

  // ===== G. 模式持久化 + 成品页配置回填 =====
  try{
    await p.reload({waitUntil:'load'});
    await p.waitForTimeout(1000);
    const r=await p.evaluate(()=>({mode:window.CADAI.mode, b:document.getElementById('aiBase').value, m:document.getElementById('aiModel').value}));
    chk('G1 成品页：3D 模式持久化恢复', r.mode==='3d', 'mode='+r.mode);
    chk('G2 成品页：配置回填（Base/Model）', /mock\.local/.test(r.b) && /qa-mock-model/.test(r.m), r.b+' / '+r.m);
  }catch(e){ chk('G 持久化', false, e.message.slice(0,120)); }

  // ===== H. UI 走查 =====
  try{
    await p.evaluate(()=>window.CADAI.open());
    await p.screenshot({path:SHOTS+'qa_ai_panel.png'});
    // H1 拖动面板
    const hd=await p.locator('#aiPanelHd').boundingBox();
    await p.mouse.move(hd.x+hd.width/2, hd.y+8);
    await p.mouse.down();
    await p.mouse.move(hd.x+hd.width/2+300, hd.y+8+120, {steps:8});
    await p.mouse.up();
    const pos=await p.evaluate(()=>{ const r=document.getElementById('aiPanel').getBoundingClientRect(); return {x:r.left,y:r.top}; });
    chk('H1 面板可拖动', pos.x>hd.x+200 && pos.y>hd.y+80, 'moved to '+Math.round(pos.x)+','+Math.round(pos.y));
    await p.screenshot({path:SHOTS+'qa_ai_panel_moved.png'});
    // H2 关闭按钮
    await p.click('#aiClose');
    const closed=await p.evaluate(()=>!document.getElementById('aiPanel').classList.contains('show'));
    chk('H2 面板关闭按钮有效', closed);
    await p.evaluate(()=>window.CADAI.open());
    // H3 z-index 高于 3D 覆盖层（确保覆盖层已重建）
    await p.evaluate(()=>window.CAD3D.show());
    await p.waitForTimeout(400);
    const z=await p.evaluate(()=>{
      const ov=document.getElementById('c3dOverlay');
      const panel=document.getElementById('aiPanel');
      const zi=parseInt(getComputedStyle(panel).zIndex,10), zo=ov?parseInt(getComputedStyle(ov).zIndex,10):-1;
      const r=panel.getBoundingClientRect();
      const top=document.elementFromPoint(r.left+r.width/2, r.top+20);
      return {zi, zo, onTop: top ? !!top.closest('#aiPanel') : false};
    });
    chk('H3 面板 z-index 在 3D 覆盖层之上', z.zi>z.zo && z.onTop, 'panel='+z.zi+' overlay='+z.zo+' hit='+z.onTop);
    await p.screenshot({path:SHOTS+'qa_ai_over_3d.png'});
    // H4 CSS 变量适配（面板用到全局 --panel/--line/--txt）
    const css=await p.evaluate(()=>{
      const cs=getComputedStyle(document.documentElement);
      return {panel:(cs.getPropertyValue('--panel')||'').trim(), txt:(cs.getPropertyValue('--txt')||'').trim()};
    });
    chk('H4 面板引用全局 CSS 变量（主题适配点存在）', !!css.panel && !!css.txt, JSON.stringify(css));
  }catch(e){ chk('H UI 走查', false, e.message.slice(0,150)); }

  chk('Z1 全程无 JS 错误', errs.length===0, errs.join('; ').slice(0,150));
  await b.close();
  console.log('RESULT: '+pass+' pass, '+fail+' fail');
  process.exit(fail?1:0);
})().catch(e=>{console.error('SCRIPT_ERROR: '+(e&&e.stack||e));process.exit(2)});
