// E2E：AI 工程助手配置与受控 2D/3D 生成（含预览确认与安全配置）
// 全部 LLM 调用用 Playwright route 拦截 mock，不需要真实 API key。
// 覆盖：面板开关 / 配置持久化 / JSON 容错 / 2D 生成落画布 + 撤销 / 错误提示 / 3D 生成落场景 + 撤销
const {resolvePlaywright,resolveEdge,pageUrl}=require('./test_helpers.cjs');
const {chromium}=resolvePlaywright();
const EDGE=resolveEdge();
const PAGE=pageUrl('CADViewer-3D/CADViewer-V3-dev.html');
let pass=0, fail=0;
function chk(name, ok, extra){ console.log((ok?'PASS':'FAIL')+' | '+name+(extra?(' | '+extra):'')); ok?pass++:fail++; }
// OpenAI 兼容 mock 响应体
function llmBody(content){
  return JSON.stringify({ id:'mock', object:'chat.completion', choices:[{index:0, message:{role:'assistant', content}, finish_reason:'stop'}], usage:{total_tokens:1} });
}
const CORS_HEADERS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*','Access-Control-Allow-Credentials':'false'};
(async()=>{
  const b=await chromium.launch({executablePath:EDGE,headless:true,args:['--allow-file-access-from-files']});
  const p=await b.newPage({viewport:{width:1280,height:800}});
  const errs=[];
  p.on('pageerror', e=>errs.push(e.message));

  // LLM mock 路由：llmMock 为当前响应器（函数或 null）
  let llmMock=null, llmCalls=[];
  await p.route('**/chat/completions', route=>{
    const req=route.request();
    if (req.method()==='OPTIONS') return route.fulfill({status:204, headers:CORS_HEADERS});
    llmCalls.push(req.postData());
    if (!llmMock) return route.fulfill({status:500, body:'no mock configured', headers:CORS_HEADERS});
    return llmMock(route, req);
  });

  await p.goto(PAGE,{waitUntil:'load'});
  await p.waitForTimeout(800);
  // 清理历史配置，保证确定性
  await p.evaluate(()=>{ for (const k of Object.keys(localStorage)) if (k.startsWith('cad3d_ai_')) localStorage.removeItem(k); });
  chk('页面加载无JS错误', errs.length===0, errs.join('; ').slice(0,120));

  // ===== 1) 面板开关 =====
  const hasBtn=await p.evaluate(()=>!!document.getElementById('btnAI'));
  chk('工具栏出现 AI 工程助手入口', hasBtn);
  await p.click('#btnAI');
  let vis=await p.evaluate(()=>document.getElementById('aiPanel').classList.contains('show'));
  chk('点击打开面板', vis===true);
  await p.click('#btnAI');
  vis=await p.evaluate(()=>document.getElementById('aiPanel').classList.contains('show'));
  chk('再次点击关闭面板', vis===false);
  await p.click('#btnAI');
  const consentInit=await p.evaluate(()=>({checked:document.getElementById('aiConsent').checked,ls:localStorage.getItem('cad3d_ai_consent'),ss:sessionStorage.getItem('cad3d_ai_consent')}));
  chk('AI 数据发送确认默认为关闭', consentInit.checked===false && consentInit.ls===null && consentInit.ss===null, JSON.stringify(consentInit));

  // ===== 2) 配置存取（Key 默认仅会话保存 + 密码框） =====
  await p.fill('#aiBase','https://api.deepseek.com/v1');
  await p.fill('#aiKey','sk-test-123456');
  await p.fill('#aiModel','deepseek-chat');
  await p.evaluate(()=>{ document.getElementById('aiBase').onchange(new Event('change')); document.getElementById('aiKey').onchange(new Event('change')); document.getElementById('aiModel').onchange(new Event('change')); });
  const saved=await p.evaluate(()=>({b:localStorage.getItem('cad3d_ai_baseurl'), k:localStorage.getItem('cad3d_ai_key'), sk:sessionStorage.getItem('cad3d_ai_key'), m:localStorage.getItem('cad3d_ai_model')}));
  chk('Base/模型持久化，API Key 仅写入 sessionStorage', saved.b==='https://api.deepseek.com/v1' && saved.k===null && saved.sk==='sk-test-123456' && saved.m==='deepseek-chat', JSON.stringify(saved));
  const keyType=await p.evaluate(()=>document.getElementById('aiKey').type);
  chk('API Key 为密码框', keyType==='password', 'type='+keyType);
  await p.reload({waitUntil:'load'});
  await p.waitForTimeout(600);
  const restored=await p.evaluate(()=>({b:document.getElementById('aiBase').value, k:document.getElementById('aiKey').value, m:document.getElementById('aiModel').value}));
  chk('刷新后配置回填', restored.b==='https://api.deepseek.com/v1' && restored.k==='sk-test-123456' && restored.m==='deepseek-chat', JSON.stringify(restored));
  await p.click('#btnAI');   // reload 后面板默认关闭，重新打开
  await p.check('#aiConsent');
  const consentSaved=await p.evaluate(()=>({ls:localStorage.getItem('cad3d_ai_consent'),ss:sessionStorage.getItem('cad3d_ai_consent')}));
  chk('AI 确认仅写入 sessionStorage', consentSaved.ls===null && consentSaved.ss==='1', JSON.stringify(consentSaved));
  const security = await p.evaluate(() => {
    const base = document.getElementById('aiBase');
    const consent = document.getElementById('aiConsent');
    const oldBase = base.value, oldConsent = consent.checked;
    const test = (url, allow) => {
      base.value = url; consent.checked = allow;
      try { window.CADAI._test.readConfig(); return 'ALLOW'; } catch(e){ return e.message; }
    };
    const out = {
      https: test('https://api.example.com/v1', true),
      remoteHttp: test('http://api.example.com/v1', true),
      localhost: test('http://localhost:11434/v1', true),
      credentials: test('https://user:pass@api.example.com/v1', true),
      noConsent: test('https://api.example.com/v1', false),
    };
    base.value = oldBase; consent.checked = oldConsent;
    return out;
  });
  chk('AI 接口仅允许 HTTPS', security.https === 'ALLOW', security.https);
  chk('AI 接口拒绝远程 HTTP', /HTTPS/.test(security.remoteHttp), security.remoteHttp);
  chk('AI 接口允许本机 Ollama', security.localhost === 'ALLOW', security.localhost);
  chk('AI 接口拒绝 URL 内嵌凭据', /用户名或密码/.test(security.credentials), security.credentials);
  chk('未确认数据发送时本地拦截', /数据发送确认/.test(security.noConsent), security.noConsent);

  // ===== 3) extractJSON 容错（页内单测） =====
  const jf=await p.evaluate(()=>{
    const T=window.CADAI._test;
    const fenced='好的，这是结果：\n```json\n{"entities":[{"type":"circle","cx":0,"cy":0,"r":10},]}\n```';
    const noisy='前置说明 {"entities":[{"type":"rect","x":0,"y":0,"w":10,"h":5}]} 后置说明';
    const bad='完全不是 JSON';
    const r={};
    try{ r.fenced=T.extractJSON(fenced); }catch(e){ r.fencedErr=e.message; }
    try{ r.noisy=T.extractJSON(noisy); }catch(e){ r.noisyErr=e.message; }
    try{ r.bad=T.extractJSON(bad); }catch(e){ r.badErr=true; }
    return r;
  });
  chk('extractJSON：剥离围栏+尾逗号', jf.fenced && jf.fenced.entities.length===1, JSON.stringify(jf.fenced||jf.fencedErr));
  chk('extractJSON：噪声文本中截取', jf.noisy && jf.noisy.entities.length===1);
  chk('extractJSON：非法输入抛错', jf.badErr===true);

  // ===== 4) 2D 生成（空图纸自动建模型）=====
  // mock：markdown 围栏包裹 + 一个字段残缺实体（应被跳过）+ 负宽矩形（应被归一化）
  const mock2D=llmBody('```json\n{"entities":['
    +'{"type":"line","x1":0,"y1":0,"x2":100,"y2":0},'
    +'{"type":"circle","cx":85,"cy":50,"r":15},'
    +'{"type":"rect","x":0,"y":0,"w":-100,"h":50},'
    +'{"type":"polyline","points":[[0,0],[100,0],[100,50]],"closed":true},'
    +'{"type":"bogus","foo":1},'
    +'{"type":"circle","r":"not-a-number"}'
    +']}\n```');
  llmMock=route=>route.fulfill({status:200, contentType:'application/json', headers:CORS_HEADERS, body:mock2D});
  await p.evaluate(()=>window.CADAI.setMode('2d'));
  await p.fill('#aiPrompt','画一个 100×50 的矩形和对角线');
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:15000});
    const previewCount = await p.evaluate(() => state.aiPreview.length);
    chk('2D 生成先显示图面预览', previewCount === 4, 'preview='+previewCount);
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入 4 个/.test(document.getElementById('aiStatus').textContent),{timeout:15000});
    const r=await p.evaluate(()=>{
      const ai=state.model.entities.filter(e=>e.groups.some(g=>g[0]===8&&g[1]==='AI_GEN'));
      return {
        ok:document.getElementById('aiStatus').textContent,
        layer:!!state.model.layers.AI_GEN,
        aiCount:ai.length,
        types:ai.map(e=>e.type).join(','),
        total:state.drawables.length,
        file:state.fileName,
        rectW:(()=>{ const e=ai.find(x=>x.type==='LWPOLYLINE'&&x.groups.filter(g=>g[0]===10).length===4); if(!e)return null; const xs=e.groups.filter(g=>g[0]===10).map(g=>g[1]); return Math.max(...xs)-Math.min(...xs); })(),
      };
    });
    chk('2D 预览确认后插入成功', /已插入 4 个/.test(r.ok), r.ok.slice(0,60));
    chk('AI_GEN 图层自动创建', r.layer===true);
    chk('4 个有效实体入库（非法 2 个被跳过）', r.aiCount===4, r.types);
    chk('负宽矩形已归一化（宽=100）', r.rectW!==null && Math.abs(r.rectW-100)<1e-6, 'w='+r.rectW);
    chk('实体总数/状态栏同步', r.total>=4 && r.file==='AI绘图', 'total='+r.total+' file='+r.file);
  }catch(e){ chk('2D 生成流程', false, e.message.slice(0,150)); }

  // ===== 5) 2D 生成可撤销 =====
  try{
    const before=await p.evaluate(()=>state.model.entities.length);
    await p.evaluate(()=>undo());
    const after=await p.evaluate(()=>({n:state.model.entities.length, layers:Object.keys(state.model.layers).length}));
    chk('Ctrl+Z 撤销 AI 生成', after.n<before && after.n===0, before+' → '+after.n);
  }catch(e){ chk('2D 撤销', false, e.message.slice(0,120)); }

  // ===== 6) 非法 JSON 容错提示 =====
  llmMock=route=>route.fulfill({status:200, contentType:'application/json', headers:CORS_HEADERS, body:llmBody('我觉得这个问题应该这样理解……（大段自然语言，没有 JSON）')});
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:15000});
    const st=await p.evaluate(()=>({msg:document.getElementById('aiStatus').textContent, raw:document.getElementById('aiRaw').textContent, wrap:document.getElementById('aiRawWrap').style.display}));
    chk('非法 JSON → 友好错误', /JSON/.test(st.msg), st.msg.slice(0,80));
    chk('LLM 原文进入调试区', st.wrap==='block' && /自然语言/.test(st.raw), 'len='+(st.raw||'').length);
  }catch(e){ chk('非法 JSON 容错', false, e.message.slice(0,120)); }

  // ===== 7) HTTP 错误提示 =====
  llmMock=route=>route.fulfill({status:401, contentType:'application/json', headers:CORS_HEADERS, body:'{"error":{"message":"Invalid API key"}}'});
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:15000});
    const msg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    chk('HTTP 401 → 明确错误提示', /HTTP 401/.test(msg) && /Invalid API key/.test(msg), msg.slice(0,90));
  }catch(e){ chk('HTTP 错误提示', false, e.message.slice(0,120)); }

  // ===== 8) 网络失败（CORS 类）提示 =====
  llmMock=route=>route.abort('failed');
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiStatus').classList.contains('err'),{timeout:15000});
    const msg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
    chk('网络失败 → CORS/Ollama 提示', /CORS|Ollama/i.test(msg), msg.slice(0,90));
  }catch(e){ chk('网络失败提示', false, e.message.slice(0,120)); }

  // ===== 9) 缺配置拦截 =====
  await p.evaluate(()=>{ document.getElementById('aiBase').value=''; localStorage.setItem('cad3d_ai_baseurl',''); });
  llmMock=()=>{ throw new Error('should not be called'); };
  await p.click('#aiGen');
  const noCfg=await p.evaluate(()=>document.getElementById('aiStatus').textContent);
  chk('缺 Base URL → 本地拦截不发请求', /Base URL/.test(noCfg) && llmCalls.length===4, noCfg.slice(0,80)+' calls='+llmCalls.length);
  await p.evaluate(()=>{ document.getElementById('aiBase').value='https://api.deepseek.com/v1'; localStorage.setItem('cad3d_ai_baseurl','https://api.deepseek.com/v1'); });

  // ===== 10) 3D 生成落场景 =====
  const mock3D=llmBody('{"solids":['
    +'{"op":"box","x":-40,"y":0,"z":-40,"w":80,"h":30,"d":80},'
    +'{"op":"cylinder","x":0,"y":30,"z":0,"r":10,"h":60},'
    +'{"op":"extrude","profile":{"entities":[{"type":"polyline","points":[[0,0],[60,0],[60,40],[0,40]],"closed":true}]},"depth":20,"x":100,"y":0,"z":0}'
    +']}');
  llmMock=route=>route.fulfill({status:200, contentType:'application/json', headers:CORS_HEADERS, body:mock3D});
  await p.evaluate(()=>window.CADAI.setMode('3d'));
  await p.fill('#aiPrompt','一个 80×80×30 的底板，中间立一根直径 20 高 60 的圆柱');
  await p.click('#aiGen');
  try{
    await p.waitForFunction(()=>document.getElementById('aiPreview').classList.contains('show'),{timeout:20000});
    await p.click('#aiApply');
    await p.waitForFunction(()=>/已插入 3 个/.test(document.getElementById('aiStatus').textContent),{timeout:20000});
    const d=await p.evaluate(()=>({dbg:window.CAD3D.debug(), active:window.CAD3D.isActive(), st:document.getElementById('aiStatus').textContent}));
    chk('3D 生成 3 个实体落场景', d.dbg.meshes===3 && d.dbg.tris>0, d.dbg.meshes+' 模型, '+d.dbg.tris+' 面');
    chk('3D 覆盖层自动打开（懒加载初始化）', d.active===true);
    chk('3D 生成成功提示', /AI_GEN/.test(d.st), d.st.slice(0,70));
    // 3D 撤销：AI 生成 3 个实体应被整体撤销
    await p.evaluate(()=>window.CAD3D.edit.undo());
    const d2=await p.evaluate(()=>window.CAD3D.debug());
    chk('3D 生成可撤销（实体清空）', d2.meshes===0, 'meshes='+d2.meshes);
    // 撤销后可重做场景：直接再调一次内部接口验证 add 可重复调用
    const again=await p.evaluate(()=>window.CAD3D.ai.add([
      {name:'AI_GEN_T1', attributes:{position:{array:new Float32Array([0,0,0, 10,0,0, 0,10,0])}}, normal:null, index:null, hex:0x4a9eff}
    ]));
    const d3=await p.evaluate(()=>window.CAD3D.debug());
    chk('CAD3D.ai.add 可独立调用', again===1 && d3.meshes===1, 'added='+again+' meshes='+d3.meshes);
  }catch(e){ chk('3D 生成流程', false, e.message.slice(0,150)); }

  // ===== 11) 请求体格式断言（OpenAI 兼容）=====
  try{
    const lastBody=llmCalls.length?JSON.parse(llmCalls[llmCalls.length-1]):null;
    const okBody=lastBody && lastBody.model==='deepseek-chat'
      && Array.isArray(lastBody.messages) && lastBody.messages.length===2
      && lastBody.messages[0].role==='system' && lastBody.messages[1].role==='user'
      && /solids/.test(lastBody.messages[0].content);
    chk('请求体为 OpenAI 兼容 chat/completions 格式', okBody===true, lastBody?('model='+lastBody.model):'no-call');
  }catch(e){ chk('请求体格式断言', false, e.message.slice(0,120)); }

  chk('全程无JS错误', errs.length===0, errs.length?errs.join('; ').slice(0,150):'');
  await b.close();
  console.log('RESULT: '+pass+' pass, '+fail+' fail');
  process.exit(fail?1:0);
})().catch(e=>{console.error('ERR',e.message);process.exit(2)});
