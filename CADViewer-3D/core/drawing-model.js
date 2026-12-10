"use strict";
/* ============================================================
 *  机械图纸智能审查平台 —— 面向图纸规范性审查与可加工性审查的一体化工具
 *  （单文件、无后端；图纸规范性审查 · 可加工性审查 · 2D/3D 查看 · AI 辅助）
 *  纯 Canvas2D 渲染，无外部依赖。
 * ============================================================
 *
 *  【架构地图 —— 4253 行，39 个节区，按依赖顺序排列】
 *  ──────────────────────────────────────────────────────────────
 *  所有节都共享闭包作用域的 `state` / `cv` / `ctx` / `stage` 四个对象。
 *  物理上是一个文件，逻辑上是 6 层流水线 —— 前层输出后层输入。
 *
 *  Layer 1 · 基础（L13-L154）
 *    state 对象 + 工具函数(fmt / round / lerp) + ACI 颜色表
 *    被所有后续节读取
 *
 *  Layer 2 · 解析（L155-L386）
 *    DXF 文本 → state.model（entities[] + blocks{} + layers{}）
 *    写: state.model, state.bounds
 *    读: 无依赖（纯输入）
 *
 *  Layer 3 · 扁平化（L387-L982）
 *    model.entities → state.drawables[]（按视图展开 + 块展开 + 标注符号化）
 *    写: state.drawables, state.bounds
 *    读: state.model, state.view
 *
 *  Layer 4 · 渲染（L983-L2301）
 *    坐标变换 W2S/S2W → drawables → ctx 路径 → 文本轮廓聚簇 → 对象捕捉 → 命中测试
 *    写: 无持久 state（只改 ctx）
 *    读: state.drawables, state.view, state.selected
 *
 *  Layer 5 · 加载/导出（L2302-L2670）
 *    文件加载调度 → DWG WASM → Worker 化 → UI 初始化 → 图层面板
 *    读: state.model
 *    写: state.view, state.fileName, state.layerVisible
 *
 *  Layer 6 · 编辑/交互（L2671-L4318）
 *    修改(格式刷/偏移/列阵/旋转) → 导出 DXF → V2 绘图 → 标注 → 夹点 → 交互
 *    读: state.drawables, state.selected, state.view
 *    写: state.model (undo 前深拷贝), state.undoStack, state.redoStack
 *
 *  Layer 7 · 启动（L4319-L末尾）
 *    工具栏绑定 + 侧栏 + 模态 + onload 初始化
 *
 *  【拆分时机判断】
 *    这个文件还能再撑 ~6 个月。如果要物理拆（按文件分）：
 *    ① 先把 `state` 抽到独立 `cad-state.js` 作为命名空间导出
 *    ② 再把 Layer 2/3/4 各拆成 parser.js / flatter.js / renderer.js
 *    ③ 编辑和交互还得留在一个文件（互相调用太多）
 *    总计 ~3 天工作量，改动量 ~60% 行。
 * ============================================================ */
window.CAD_APP_VERSION = '1.7.1';

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const stage = document.getElementById('stage');

// ---------- 全局状态 ----------
const state = {
  model: null,          // 解析后的模型
  view: { scale: 50, ox: 0, oy: 0 }, // 屏幕 = 世界*scale + o（y 翻转）
  tool: 'select',
  drawables: [],        // 扁平化后可绘制的对象
  bounds: null,         // {minx,miny,maxx,maxy}
  selected: null,       // 选中的 source ent（引用 model.entities 中的对象）
  activeLayer: '0',
  layerVisible: {},     // name -> bool
  pending: [],          // 绘制中的临时点 [ [wx,wy], ... ]
  drag: null,           // {mode:'pan'|'move', ...}
  fileName: '未命名',
  dpr: 1,
  // ---- V2 新增 ----
  undoStack: [],        // 撤销快照栈（model.entities + blocks 的深拷贝）
  redoStack: [],        // 重做栈
  grip: null,           // 夹点拖拽态 {ent, kind, idx, startW}
  selGrips: null,       // 当前选中实体的夹点列表（屏幕坐标在渲染时计算）
  _dimSeq: 0,           // 新建标注匿名块 *Dxx 序号计数器
  snap: { enabled:true, endpoint:true, midpoint:true, intersection:true, nearest:true, marker:null },
                        // 对象捕捉：端点/中点/交点/最近点（默认开启），marker={x,y,kind} 当前吸附点
  brush: { src: null }, // 格式刷：src = 源实体引用（点源拾取 → 点目标应用）
  selection: [],        // 多选集合：所有选中实体的 source 引用（state.selected 恒等于最后一个，向后兼容）
  selBox: null,         // 框选矩形（世界坐标 [x0,y0,x1,y1]），用于渲染高亮预览
  aiPreview: [],        // AI 2D 生成结果的临时图面预览，不进入 model
  showHatch: true,      // 默认显示剖面填充/边界
  showGdt: true,        // 默认显示形位公差框格与基准符号
};

// ---------- 工具函数 ----------
function fmt(v){
  if (typeof v === 'number'){
    if (!isFinite(v)) return '0';
    let s = v.toFixed(6);
    s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    return s;
  }
  return String(v);
}
// 获取 drawable 的「选中级实体」：块内子实体提升到所属 INSERT，否则直接返回 source
function selectTarget(d){ return d ? (d.parentInsert || d.source) : null; }
// 在 drawables 中查找某个实体对应的 drawable（同时查 source 和 parentInsert）
function findDrawableForEntity(ent){
  if (!ent) return null;
  return state.drawables.find(x => x.source===ent || x.parentInsert===ent) || null;
}
function getG(ent, code){
  for (const g of ent.groups) if (g[0] === code) return g[1];
  return undefined;
}
function setG(ent, code, val){
  for (const g of ent.groups){ if (g[0] === code){ g[1] = val; return; } }
  ent.groups.push([code, val]);
}
function getAllG(ent, code){
  const r = [];
  for (const g of ent.groups) if (g[0] === code) r.push(g[1]);
  return r;
}
// 拟合点样条（DXF 只有组 11/21 拟合点、无组 10/21 控制点，SolidWorks/PDF 导入 DWG 常见）
// 用 Catmull-Rom 样条插值还原平滑曲线（拟合点在曲线上，插值质量足够工程查看）
function _splineFromFit(pts, closed){
  const n = pts.length;
  if (n < 3) return pts.slice();
  const seg = 8, out = [];
  const P = i => closed ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++){
    const p0 = P(i-1), p1 = P(i), p2 = P(i+1), p3 = P(i+2);
    for (let j = 0; j < seg; j++){
      const t = j/seg, t2 = t*t, t3 = t2*t;
      out.push([
        0.5*((2*p1[0]) + (-p0[0]+p2[0])*t + (2*p0[0]-5*p1[0]+4*p2[0]-p3[0])*t2 + (-p0[0]+3*p1[0]-3*p2[0]+p3[0])*t3),
        0.5*((2*p1[1]) + (-p0[1]+p2[1])*t + (2*p0[1]-5*p1[1]+4*p2[1]-p3[1])*t2 + (-p0[1]+3*p1[1]-3*p2[1]+p3[1])*t3)
      ]);
    }
  }
  out.push([pts[closed?0:n-1][0], pts[closed?0:n-1][1]]);
  return out;
}
function hexToRgb(h){ const n=parseInt(h.slice(1),16); return [(n>>16)&255,(n>>8)&255,n&255]; }

// ---------- ACI 颜色 ----------
const ACI = {
  1:'#ff0000',2:'#ffff00',3:'#00ff00',4:'#00ffff',5:'#0000ff',6:'#ff00ff',7:'#ffffff',8:'#808080',
  9:'#e0e0e0',
  250:'#262626',251:'#404040',252:'#595959',253:'#737373',254:'#8c8c8c',255:'#a6a6a6'
};
function hslToHex(h,s,l){
  s/=100; l/=100;
  const k=n=>(n+h/30)%12, a=s*Math.min(l,1-l);
  const f=n=>{const c=l-a*Math.max(-1,Math.min(k(n)-3,Math.min(9-k(n),1)));return Math.round(255*c).toString(16).padStart(2,'0');};
  return `#${f(0)}${f(8)}${f(4)}`;
}
function aciColor(code){
  if (code === 0 || code === 256 || code == null) return null; // BYLAYER
  if (ACI[code]) return ACI[code];               // 1-9 基本色 + 250-255 灰度
  if (code >= 10 && code <= 249){
    // AutoCAD 标准色板：24 色 × 10 行（上 5 行淡色、下 5 行深色）
    const hue = Math.floor((code - 10) / 10) * 15;
    const row = (code - 10) % 10;
    const L = row < 5 ? 50 + (4 - row) * 10 : 42 - (row - 5) * 9;
    return hslToHex(hue, 100, L);
  }
  // 超范围兜底（保证可区分）
  const h = (code * 47) % 360;
  return hslToHex(h, 65, 58);
}
function layerColor(model, name){
  const L = model.layers[name];
  if (L){
    // 优先图层真彩色（group 420，BGR 整数）
    if (L.trueColor != null){
      const v = parseInt(L.trueColor, 10);
      if (v > 0){
        const r = v & 0xff, g = (v >> 8) & 0xff, b = (v >> 16) & 0xff;
        return `#${[r,g,b].map(x=>x.toString(16).padStart(2,'0')).join('')}`;
      }
    }
    if (L.color != null) return aciColor(L.color) || '#cccccc';
  }
  return '#cccccc';
}
function entColor(model, ent){
  // 优先查真彩色 group 420（BGR 整数：低 8 位 R，中 8 位 G，高 8 位 B）
  const trueColor = getG(ent, 420);
  if (trueColor != null){
    const v = parseInt(trueColor, 10);
    if (v > 0){
      const r = v & 0xff;
      const g = (v >> 8) & 0xff;
      const b = (v >> 16) & 0xff;
      return `#${[r,g,b].map(x=>x.toString(16).padStart(2,'0')).join('')}`;
    }
  }
  const c = getG(ent, 62);
  if (c === 0) return null;   // 0=BYBLOCK：颜色由容器（块参照/标注实体）决定，返回 null 让调用方继承
  if (c != null) return aciColor(Math.abs(c)) || layerColor(model, getG(ent, 8));
  return layerColor(model, getG(ent, 8));
}

// ---------- DXF 解析 ----------
function numType(code){
  if (code>=0 && code<=9) return 'str';
  if (code>=100 && code<=109) return 'str';
  if (code>=300 && code<=309) return 'str';
  if (code===999 || code===410) return 'str';
  if (code>=10 && code<=59) return 'num';
  if (code>=110 && code<=149) return 'num';
  if (code>=210 && code<=249) return 'num';
  if (code>=1000 && code<=1009) return 'str';
  return 'int';
}
function parsePairs(text){
  const lines = text.split(/\r\n|\r|\n/);
  const pairs = [];
  let i = 0;
  while (i < lines.length - 1){
    const codeLine = lines[i].trim();
    const valLine = lines[i+1];
    const code = parseInt(codeLine, 10);
    if (isNaN(code)){ i++; continue; }
    const t = numType(code);
    let v;
    if (t === 'num') v = parseFloat(valLine);
    else if (t === 'int') v = parseInt(valLine, 10);
    else v = valLine;
    if (t !== 'str' && isNaN(v)) v = valLine; // 解析失败保留字符串
    pairs.push([code, v]);
    i += 2;
  }
  return pairs;
}

function readEntity(pairs, start){
  // start: 指向 type 的 0 组索引
  const type = pairs[start][1];
  let i = start + 1;
  const groups = [[0, type]];
  if (type === 'POLYLINE'){
    // 合并 VERTEX -> LWPOLYLINE 形式
    const verts = [];
    let bulgeOn = false, w0=0, w1=0;
    let polyFlags = 0;
    while (i < pairs.length){
      const [c, v] = pairs[i];
      if (c === 0) break;
      if (c === 70) polyFlags = v;
      else if (c !== 66 && c !== 67 && c !== 68 && c !== 69) groups.push([c, v]);
      i++;
    }
    // 收集 VERTEX
    while (i < pairs.length){
      const t = pairs[i][1];
      if (t === 'SEQEND'){ i += 1; break; }
      if (t === 'VERTEX'){
        let x, y, bulge=0;
        for (let k=i+1; k<pairs.length; k++){
          const [c,v]=pairs[k];
          if (c===0) break;
          if (c===10) x=v; else if (c===20) y=v; else if (c===42) bulge=v;
        }
        verts.push([x,y,bulge]);
        // 移动到下一个 0（即下一实体起点），由外层循环继续判断
        i++; while (i<pairs.length && pairs[i][0]!==0) i++;
      } else break;
    }
    // 重组为 LWPOLYLINE
    const out = [[0,'LWPOLYLINE']];
    for (const g of groups){ if (g[0]!==0) out.push(g); }
    out.push([90, verts.length]);
    out.push([70, polyFlags]);
    for (const vt of verts){
      out.push([10, vt[0]]); out.push([20, vt[1]]);
      if (vt[2]) out.push([42, vt[2]]);
    }
    return { ent:{type:'LWPOLYLINE', groups:out}, next:i };
  }
  while (i < pairs.length){
    const [c, v] = pairs[i];
    if (c === 0) break;
    groups.push([c, v]);
    i++;
  }
  // 跳过 SEQEND（若紧跟在实体后）
  if (i < pairs.length && pairs[i][1] === 'SEQEND') i++;
  return { ent:{type, groups}, next:i };
}

function parseDXF(text){
  const pairs = parsePairs(text);
  const model = {
    header:{}, layers:{}, blocks:{}, blockBase:{}, entities:[], linetypes:{}, dimstyles:{}
  };
  let i = 0;
  while (i < pairs.length){
    const [c, v] = pairs[i];
    if (c !== 0){ i++; continue; }
    if (v === 'SECTION'){
      const secName = pairs[i+1] ? pairs[i+1][1] : '';
      i += 2;
      if (secName === 'HEADER'){
        while (i < pairs.length && !(pairs[i][0]===0 && pairs[i][1]==='ENDSEC')){
          if (pairs[i][0]===9){ const key=pairs[i][1]; const nv=pairs[i+1]?pairs[i+1][1]:null; model.header[key]=nv; i+=2; }
          else i++;
        }
        i++;
      } else if (secName === 'TABLES'){
        // 解析 LAYER 与 LTYPE 表
        while (i < pairs.length && !(pairs[i][0]===0 && pairs[i][1]==='ENDSEC')){
          if (pairs[i][0]===0 && pairs[i][1]==='DIMSTYLE'){
            let j=i+1, name=null, lineColor=0, extColor=0, textColor=0;
            // 关键 DIMSTYLE 变量（AutoCAD DIMSTYLE table record）
            let dimscale=null, dimasz=null, dimtxt=null, dimmtxt=null;
            while (j<pairs.length){
              const [cc,vv]=pairs[j];
              if (cc===0 && (vv==='ENDTAB'||vv==='DIMSTYLE')) break;
              if (cc===2) name=vv;
              else if (cc===176) lineColor=parseInt(vv,10)||0;
              else if (cc===177) extColor=parseInt(vv,10)||0;
              else if (cc===178) textColor=parseInt(vv,10)||0;
              else if (cc===40) dimscale=parseFloat(vv)||null;   // DIMSCALE
              else if (cc===41) dimasz=parseFloat(vv)||null;     // DIMASZ
              else if (cc===140) dimtxt=parseFloat(vv)||null;    // DIMTXT ← 框格文字高度！
              else if (cc===147) dimmtxt=parseFloat(vv)||null;   // DIMTFAC (tolerance text scale)
              j++;
            }
            if (name) model.dimstyles[String(name).toUpperCase()] = { name, lineColor, extColor, textColor, dimscale, dimasz, dimtxt, dimmtxt };
            i=j;
          } else if (pairs[i][0]===0 && (pairs[i][1]==='LAYER' || pairs[i][1]==='LTYPE')){
            const isLT = pairs[i][1]==='LTYPE';
            let j=i+1;
            if (isLT){
              // 收集 LTYPE 定义的 dash 长度：40=总模式长，49=各段长（可重复；负值为间隙）
              let name=null, total=0, pat=[];
              while (j<pairs.length){
                const [cc,vv]=pairs[j];
                if (cc===0 && (vv==='ENDTAB'||vv==='LTYPE')) break;
                if (cc===2) name=vv;
                else if (cc===40) total=parseFloat(vv)||0;
                else if (cc===49) pat.push(parseFloat(vv));
                j++;
              }
              if (name && name.toUpperCase()!=='CONTINUOUS' && name.toUpperCase()!=='BYBLOCK' && name.toUpperCase()!=='BYLAYER') model.linetypes[name]={ total, pat:pat.slice() };
              i=j;
            } else {
              let name=null,color=null,flags=0,lt='CONTINUOUS',trueColor=null;
              while (j<pairs.length){
                const [cc,vv]=pairs[j];
                if (cc===0 && (vv==='ENDTAB'||vv==='LAYER')) break;
                if (cc===2) name=vv; else if (cc===62) color=vv; else if (cc===70) flags=vv; else if (cc===6) lt=vv; else if (cc===420) trueColor=vv;
                j++;
              }
              if (name!=null) model.layers[fixGbkMojibake(name)] = { color, trueColor, flags, linetype:lt };
              i=j;
            }
          } else i++;
        }
        i++;
      } else if (secName === 'BLOCKS'){
        while (i < pairs.length && !(pairs[i][0]===0 && pairs[i][1]==='ENDSEC')){
          if (pairs[i][0]===0 && pairs[i][1]==='BLOCK'){
            // 块头里 2=名称（在 10/20/30 基点之前），必须扫到首个 0 组为止才能拿到基点
            let name=null, bx=0, by=0, bz=0;
            let j=i+1;
            while (j<pairs.length){
              const [cc,vv]=pairs[j];
              if (cc===0) break;
              if (cc===2 && name==null) name=vv;
              else if (cc===10) bx=parseFloat(vv)||0;
              else if (cc===20) by=parseFloat(vv)||0;
              else if (cc===30) bz=parseFloat(vv)||0;
              j++;
            }
            const blk=[];
            // 定位到 BLOCK 定义头之后的第一个 0 组（首个实体或 ENDBLK）。
            // 注意：不能用“非 BLOCK/ENDBLK”条件跳过，否则遇到空块（如 *Model_Space）会一路越过 ENDBLK，
            // 乃至吞掉后面的 ENDSEC 与 ENTITIES 段（曾导致 WASM 转出的 DXF 全部 entities=0）。
            j = i + 1;
            while (j < pairs.length && pairs[j][0] !== 0) j++;
            while (j < pairs.length){
              const [cc,vv]=pairs[j];
              if (cc===0 && vv==='ENDBLK'){ j++; break; }
              if (cc===0 && (vv==='ENDSEC' || vv==='BLOCK')) break; // 越界保护：回退给外层按段处理
              const r = readEntity(pairs, j);
              if (!r || !(r.next > j)){ j++; continue; }            // 防御：readEntity 未推进则强制前进
              blk.push(r.ent); j = r.next;
            }
            if (name!=null){ model.blocks[name]=blk; model.blockBase[name]=[bx,by,bz]; }
            i=j;
          } else i++;
        }
        i++;
      } else if (secName === 'ENTITIES'){
        while (i < pairs.length && !(pairs[i][0]===0 && pairs[i][1]==='ENDSEC')){
          if (pairs[i][0]===0 && pairs[i][1]!==undefined && typeof pairs[i][1]==='string'){
            const r = readEntity(pairs, i);
            model.entities.push(r.ent); i = r.next;
          } else i++;
        }
        i++;
      } else {
        // 其它段跳过
        while (i < pairs.length && !(pairs[i][0]===0 && pairs[i][1]==='ENDSEC')) i++;
        i++;
      }
    } else if (v === 'EOF'){ break; }
    else i++;
  }
  if (Object.keys(model.layers).length === 0) model.layers['0'] = { color:7, flags:0, linetype:'CONTINUOUS' };
  // 标注文字高度（DIMTXT）/箭头尺寸（DIMASZ）/全局线型比例（LTSCALE），供渲染缩放使用
  // AutoCAD 惯例：DIMSTYLE table record 覆盖 HEADER 里的旧变量
  // STANDARD 常是占位符，值可能是脏数据（比如默认 35）。优先取有意义的具体样式。
  let bestDimStyle = null;
  if (model.dimstyles){
    const styles = Object.values(model.dimstyles);
    // 优先级：有意义的具体样式 → 任意有 dimtxt 的 → STANDARD 最后
    const meaningful = styles.filter(s => !/^STANDARD$/i.test(s.name) && s.dimtxt != null && s.dimtxt > 0.01);
    bestDimStyle = meaningful.find(s => /ISO|GB|DIN|ANSI|公制|米制/i.test(s.name))
                || meaningful.find(s => s.dimtxt >= 0.5 && s.dimtxt <= 10)   // 合理范围 0.5-10mm
                || meaningful[0]
                || styles.find(s => /^STANDARD$/i.test(s.name))
                || styles[0]
                || null;
  }
  model.dimtxt = bestDimStyle?.dimtxt || parseFloat(model.header['$DIMTXT']) || null;
  model.dimasz = bestDimStyle?.dimasz || parseFloat(model.header['$DIMASZ']) || null;
  model.dimscale = bestDimStyle?.dimscale || parseFloat(model.header['$DIMSCALE']) || 1;
  model.dimmtxt = bestDimStyle?.dimmtxt || null;  // 公差文字比例 (DIMTFAC)
  model.ltscale = parseFloat(model.header['$LTSCALE']) || 1;
  return model;
}

// ---------- 扁平化为可绘制对象 ----------
function collectVertices(ent){
  // LWPOLYLINE / POLYLINE(已转) 顶点
  const pts = [];
  const n = getG(ent, 90) || 0;
  let count = 0;
  for (let k=0;k<ent.groups.length;k++){
    if (ent.groups[k][0]===10){
      const x=ent.groups[k][1];
      const y=(ent.groups[k+1]&&ent.groups[k+1][0]===20)?ent.groups[k+1][1]:0;
      pts.push([x,y]);
      count++;
      if (n && count>=n) break;
    }
  }
  return pts;
}

// 标注的「原图画法」：DXF/DWG 里每个标注都带一个匿名块 *Dxx，
// 里面是 CAD 已经排版好并炸开的几何（延伸线 LINE + 箭头 SOLID + 文字 MTEXT）。
// 块内坐标即 WCS、基点恒为 (0,0)，因此直接按原样绘制即可 100% 还原原图 ——
// 这正是 AutoCAD 自己的做法（它渲染的就是这个块），比任何「自行参数化」都准。
// 返回 null 表示该标注无可用的块（如某些导出器把块写成空的），调用方退回参数化渲染。
function dimBlockDrawables(ent, layer, model){
  const blkName = getG(ent, 2);
  if (!blkName || !model || !model.blocks) return null;
  const blk = model.blocks[blkName];
  if (!blk || !blk.length) return null;
  const subs = [];
  for (const be of blk){
    if (!be || !be.type) continue;
    // 跳过标注定义点（Defpoints 层的 POINT），那是 CAD 的内部参照、不参与出图
    if (be.type === 'POINT') continue;
    if (getG(be, 8) === 'Defpoints') continue;
    const sd = makeDrawable(be, getG(be, 8) || layer, model);
    if (sd){ sd.ownerDim = ent; subs.push(sd); }
  }
  if (!subs.length) return null;
  const d = { source: ent, type: 'DIMENSION', layer, fromBlock: blkName, sub: subs,
              pts: [], center: null, radius: null, color: null,
              text: null, height: 0, rot: 0, closed: false, bulge: null };
  return d;
}

function buildDrawables(model){
  const list = [];
  for (const ent of model.entities) list.push(...drawablesForEnt(ent, model));
  return list;
}

// 拖拽期间只重建被拖实体的 drawable，避免每次 mousemove 全量 O(n) 重建。
// 注意：被拖实体会移到数组末尾（绘制顺序变化），拖拽结束（endPointer）再做一次全量重建恢复顺序。
function rebuildDrawablesFor(ents){
  const set = new Set(ents);
  state.drawables = state.drawables.filter(d=>!set.has(d.source));
  for (const ent of ents) state.drawables.push(...drawablesForEnt(ent, state.model));
}

function isGdtLikeInsert(ent, bname, blk){
  const layer = fixGbkMojibake(getG(ent, 8)) || '0';
  const tag = String(bname || '') + ' ' + String(layer || '');
  if (/gdt|fcf|datum|tol|形位|基准/i.test(tag)) return true;
  if (!blk || !blk.length) return false;
  let singleLetter = false, frame = false;
  for (const be of blk){
    if (be.type === 'TEXT' || be.type === 'MTEXT'){
      let txt = '';
      for (const g of (be.groups || [])) if (g[0] === 3) txt += g[1];
      txt += getG(be, 1) || '';
      const clean = cleanDxfText(txt).replace(/[^A-Za-z]/g, '');
      if (clean.length === 1) singleLetter = true;
    }
    if (be.type === 'LWPOLYLINE' || be.type === 'SOLID') frame = true;
  }
  return singleLetter && frame;
}

function drawablesForEnt(ent, model){
  const list = [];
  const type = ent.type;
  const layer = fixGbkMojibake(getG(ent, 8)) || '0';
  if (type === 'HATCH' && !state.showHatch) return list;
  if (type === 'TOLERANCE' && !state.showGdt) return list;
  if (type === 'INSERT'){
    const bname = getG(ent, 2);
    // 跳过匿名块（*D0 等由 CAD 自动生成的标注块），其几何由 DIMENSION 实体另行渲染，避免重复/错乱
    if (bname && bname[0] === '*') return list;
    const blk = model.blocks[bname];
    if (!state.showGdt && isGdtLikeInsert(ent, bname, blk)) return list;
    if (blk){
      const ix=getG(ent,10)||0, iy=getG(ent,20)||0, iz=getG(ent,30)||0;
      const sx=getG(ent,41)||1, sy=getG(ent,42)||1, sz=getG(ent,43)||1;
      const rot=(getG(ent,50)||0)*Math.PI/180;
      const cos=Math.cos(rot), sin=Math.sin(rot);
      for (const be of blk){
        if (!state.showHatch && be.type === 'HATCH') continue;
        if (!state.showGdt && be.type === 'TOLERANCE') continue;
        // layer 保持用 INSERT 的 layer（保证可见性一致），但 source 保留 be 自己
        // 这样 entColor 能正确取 be 的颜色，而 d.layer 不会被 LOOP_SKIP_LAYER / layerVisible 跳过
        const d = makeDrawable(be, layer, model);
        if (!d) continue;
        // 应用变换：缩放->旋转->平移
        if (d.pts){
          d.pts = d.pts.map(([x,y])=>{
            const X=x*sx, Y=y*sy;
            return [ix + X*cos - Y*sin, iy + X*sin + Y*cos];
          });
        }
        if (d.center){
          const cx=d.center[0]*sx, cy=d.center[1]*sy;
          d.center=[ix + cx*cos - cy*sin, iy + cx*sin + cy*cos];
        }
        if (d.radius!=null) d.radius*=Math.max(Math.abs(sx),Math.abs(sy));
        if (d.height!=null) d.height*=Math.max(Math.abs(sx),Math.abs(sy)); // 块缩放同步作用于文字高度
        d.parentInsert = ent; // 追踪所属 INSERT（用于选中提升），但不覆盖 source
        list.push(d);
      }
    }
    return list;
  }
  // 标注：优先用匿名块里的原图几何，块不可用时才退回参数化渲染
  if (type === 'DIMENSION'){
    const db = dimBlockDrawables(ent, layer, model);
    if (db){ list.push(db); return list; }
  }
  const d = makeDrawable(ent, layer, model);
  if (d) list.push(d);
  return list;
}

// GBK mojibake 修复：R2004 及更早 DWG 的 codepage936 字节串被引擎按 latin1 展开
// （如「技」GBK=B CBC → 显示 ¼¼）。逐段把连续高位字符区还原为 GBK 再解码。
// 判据保守：串内已含 CJK → 不动；段长=1（真 latin1 符号 ±°Øµ）→ 保留；段解码后含 CJK 才替换。
function fixGbkMojibake(s){
  if (!s || /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(s)) return s;
  let out='', run='';
  const flush=()=>{
    if (run.length>=2){
      try{
        const bytes=new Uint8Array([...run].map(c=>c.charCodeAt(0)));
        const dec=new TextDecoder('gbk').decode(bytes);
        if (/[\u4e00-\u9fff]/.test(dec)){ out+=dec; run=''; return; }
      }catch(e){}
    }
    out+=run; run='';
  };
  for (const ch of s){
    const c=ch.charCodeAt(0);
    if (c>=0x80 && c<=0xFF) run+=ch;
    else { flush(); out+=ch; }
  }
  flush();
  return out;
}

// DXF 文本解码：\U+XXXX 转字符、%% 控制码、MTEXT 内联格式码剥离
function cleanDxfText(raw){
  let t = String(raw==null?'':raw);
  // 0) GBK mojibake 修复（R2004- 中文版 DWG 经引擎 latin1 展开）——须在最前
  t = fixGbkMojibake(t);
  // 1) \U+XXXX —— 必须最先做，否则后面的反斜杠清理会把 "\U+00B0" 变成 "U+00B0"
  t = t.replace(/\\U\+([0-9A-Fa-f]{4})/g, (mm,h)=>String.fromCharCode(parseInt(h,16)));
  // 2) 换行/不换行空格/堆叠分数
  t = t.replace(/\\P/gi,'\n').replace(/\\~/g,' ');
  // 2b) GDT 字体内联符号 {\Fgdt;X} → 几何符号（必须先于通用 \f 剥离，否则字母残留）
  t = t.replace(/\{\\[Ff]gdt;\s*([a-zA-Z])\s*\}/g, (mm,ch)=>gdtSymbol(ch));
  t = t.replace(/\\S([^;{}]*);/g, (mm,s)=>s.replace('^','/'));
  // 3) 内联格式码：\A1; \fGDT; \H2.5x; \C1; \p2; 等
  t = t.replace(/\\[A-Za-z][^;{}]*;/g,'');
  // 3b) 无分号的开关代码：\L/\l 下划线、\O/\o 上划线、\K/\k 删除线（如 "\LWarning"）
  t = t.replace(/\\[LlOoKk]/g,'');
  t = t.replace(/[\\{}]/g,'').replace(/\^I/g,'');
  // 4) %% 控制码：%%C=⌀ %%D=° %%P=± %%%=%
  t = t.replace(/%%[cC]/g,'⌀').replace(/%%[dD]/g,'°').replace(/%%[pP]/g,'±').replace(/%%%/g,'%');
  return t.trim();
}
// GD&T 形位符号映射：{\Fgdt;X} 里的字母 → Unicode 几何符号
// 映射来自 Autodesk OARX 官方文档 AcDbFcf::setText（gdt.shx 字体内联切换码表）：
// j=位置度⌖ n=直径⌀(公差值前缀，构成圆柱公差带) f=平行度∥ b=垂直度 a=倾斜度∠
// r=同轴度◎ i=对称度⌯ c=平面度⏥ e=圆度○ u=直线度⏤ d=面轮廓⌒ k=线轮廓⌒
// h=圆跳动↗ t=全跳动 m=Ⓜ(MMC) l=Ⓛ(LMC) s=Ⓢ(RFS) p=Ⓟ(延伸公差带)
// （本机 CAD 字体没有这些专用符号字形，用最接近的 Unicode 字符替代）
function gdtSymbol(ch){
  const map={'j':'⌖','n':'⌀','f':'∥','b':'⊥','a':'∠','r':'◎','i':'⌯',
             'c':'⏥','e':'○','u':'⏤','d':'⌒','k':'⌒','h':'↗','t':'⇗',
             'm':'Ⓜ','l':'Ⓛ','s':'Ⓢ','p':'Ⓟ'};
  return map[ch]||ch;
}

// 解析 drawable 的最终线型名（实体组6 → BYBLOCK 继承标注 → 图层）。
// 返回命中的非连续线型名；CONTINUOUS/未定义返回 null。
// 与 linetypeDash 的区别：不依赖视图比例，供加载期字形判定等语义判断使用。
function resolvedLinetypeName(d, model){
  const ent = d.source;
  let ltName='';
  const entLT = ent ? getG(ent,6) : '';
  if (entLT && entLT!=='BYBLOCK' && entLT!=='BYLAYER') ltName = entLT;
  else if (entLT==='BYBLOCK' && d.ownerDim){
    const dl = getG(d.ownerDim,6)||'';
    if (dl && dl!=='BYBLOCK' && dl!=='BYLAYER') ltName = dl;
    else { const DL = model.layers[getG(d.ownerDim,8)]; ltName = (DL && DL.linetype) || 'CONTINUOUS'; }
  }
  else {
    const lname = (ent && getG(ent,8)) || d.layer;
    const L = model.layers[lname]; ltName = L ? L.linetype : 'CONTINUOUS';
  }
  if (!ltName || ltName==='CONTINUOUS' || ltName==='BYLAYER' || ltName==='BYBLOCK') return null;
  const M = model.linetypes||{};
  return (M[ltName] || M[ltName.toUpperCase()]) ? ltName : null;
}

function resolveDimStyleColor(model, ent, code, fallback){
  const styleName = String(getG(ent, 3) || '').toUpperCase();
  const style = model && model.dimstyles && model.dimstyles[styleName];
  let color = style ? Number(style[code === 176 ? 'lineColor' : code === 177 ? 'extColor' : 'textColor']) || 0 : 0;
  if (color <= 0 && model && model.entities){
    const sameLayer = String(getG(ent, 8) || '0');
    const counts = new Map();
    for (const de of model.entities){
      if (!de || de.type !== 'DIMENSION' || String(getG(de, 8) || '0') !== sameLayer) continue;
      const ds = model.dimstyles && model.dimstyles[String(getG(de, 3) || '').toUpperCase()];
      const c = ds ? Number(code === 176 ? ds.lineColor : code === 177 ? ds.extColor : ds.textColor) || 0 : 0;
      if (c > 0) counts.set(c, (counts.get(c) || 0) + 1);
    }
    let best = 0, bestN = 0;
    for (const [c,n] of counts) if (n > bestN){ best=c; bestN=n; }
    color = best;
  }
  return color > 0 ? (aciColor(color) || fallback) : fallback;
}

function makeDrawable(ent, layer, model){
  const type = ent.type;
  let d = { source:ent, type, layer, pts:null, center:null, radius:null,
            color:null, text:null, height:0, rot:0, closed:false, bulge:null };
  switch(type){
    case 'LINE':
      d.pts=[[getG(ent,10)||0,getG(ent,20)||0],[getG(ent,11)||0,getG(ent,21)||0]];
      break;
    case 'CIRCLE':
      d.center=[getG(ent,10)||0,getG(ent,20)||0]; d.radius=getG(ent,40)||0; d.circle=true;
      break;
    case 'ARC':{
      d.center=[getG(ent,10)||0,getG(ent,20)||0]; d.radius=getG(ent,40)||0;
      const a0=(getG(ent,50)||0)*Math.PI/180, a1=(getG(ent,51)||0)*Math.PI/180;
      d.pts=sampleArc(d.center,d.radius,a0,a1); d.arc=true;
      break;
    }
    case 'ELLIPSE':{
      const cx=getG(ent,10)||0, cy=getG(ent,20)||0;
      const mx=getG(ent,11)||0, my=getG(ent,21)||0;
      const ratio=getG(ent,40)||1;
      const t0=getG(ent,41)||0, t1=getG(ent,42)||Math.PI*2;
      d.pts=[];
      const seg=64;
      for (let s=0;s<=seg;s++){
        const t=t0+(t1-t0)*s/seg;
        const x=cx+mx*Math.cos(t)+(-my)*ratio*Math.sin(t);
        const y=cy+my*Math.cos(t)+(mx)*ratio*Math.sin(t);
        d.pts.push([x,y]);
      }
      d.ellipse=true;
      break;
    }
    case 'LWPOLYLINE':{
      d.pts=collectVertices(ent);
      // 空折线（90=0，DWG 里确实存在这种空壳实体）没有任何可绘制内容，
      // 直接丢弃；否则下游 d.pts[0] 会抛 undefined。
      if (!d.pts.length) return null;
      d.closed = (getG(ent,70)||0)&1;
      break;
    }
    case 'POINT':
      d.pts=[[getG(ent,10)||0,getG(ent,20)||0]];
      d.point=true;
      break;
    case 'TEXT':
    case 'MTEXT':{
      // DXF 规范：长文本按 250 字符切块时，组3 是前面的块、组1 是最后一块，
      // 必须按 3...3→1 顺序拼接。若先 1 后 3：①词序错乱；②切块边界处的
      // 内联字体码（{\fArial|b0|i0|c238|p34;}）被拦腰截断成残片，清洗正则失效。
      let txt = '';
      for (const g of ent.groups) if (g[0]===3) txt += g[1];
      txt += getG(ent,1) || '';
      d.text = cleanDxfText(txt);
      // 堆叠公差 \S上^下;（尺寸公差上下偏差）：解析为 runs 做真·上下堆叠渲染；
      // d.text 保留单行形式（cleanDxfText 已转为 上/下）供选中/搜索/命中用。
      if (/\\S[^;{}]*\^[^;{}]*;/i.test(txt)){
        const runs=[]; let last=0, m;
        const re=/\\S([^;{}]*?)\^([^;{}]*?);/gi;
        while ((m=re.exec(txt))){
          if (m.index>last) runs.push({t:cleanDxfText(txt.slice(last,m.index))});
          runs.push({stack:[cleanDxfText(m[1]), cleanDxfText(m[2])]});
          last=re.lastIndex;
        }
        if (last<txt.length) runs.push({t:cleanDxfText(txt.slice(last))});
        if (runs.some(r=>r.stack)) d.runs=runs;
      }
      let align=0, base=0, ax, ay;
      if (type==='MTEXT'){
        // MTEXT 附着点 71：1..9（1=左上 2=中上 3=右上 4=左中 5=正中 6=右中 7=左下 8=中下 9=右下）
        const at = getG(ent,71)||1;
        const col = (at-1)%3;                    // 0左 1中 2右
        align = col===1?1:(col===2?2:0);
        base  = at<=3?1:(at<=6?2:3);             // 1顶 2中 3底
        ax = getG(ent,10)||0; ay = getG(ent,20)||0;
      } else {
        // TEXT：72=水平(0左/1中/2右/3对齐/4中间/5拟合)，73=垂直(0基线/1下/2中/3顶)
        // 当 72/73 非 0 时，真实定位点是 11 组（对齐点），10 仅作参考
        const hj = getG(ent,72)||0, vj = getG(ent,73)||0;
        align = (hj===1||hj===3||hj===4||hj===5)?1:(hj===2?2:0);
        base  = vj===0?0:(vj===1?3:(vj===2?2:1)); // 归一为 0基线 1顶 2中 3底
        ax = (hj||vj) ? (getG(ent,11)||0) : (getG(ent,10)||0);
        ay = (hj||vj) ? (getG(ent,21)||0) : (getG(ent,20)||0);
      }
      d.just=[align, base];
      d.pts=[[ax, ay]];
      d.height=getG(ent,40)||10;
      d.rot=(getG(ent,50)||0)*Math.PI/180;
      break;
    }
    case 'SPLINE':{
      const cps=[];
      for (let k=0;k<ent.groups.length;k++){
        if (ent.groups[k][0]===10){
          const x=ent.groups[k][1];
          const y=(ent.groups[k+1]&&ent.groups[k+1][0]===20)?ent.groups[k+1][1]:0;
          cps.push([x,y]);
        }
      }
      d.pts=cps.length?cps:null; d.spline=true;
      // 无控制点但有拟合点（组11/21）的样条：SolidWorks/PDF 导入 DWG 常见（如蜗壳轮廓），
      // 直接取控制点会 d.pts=null 整条不可见 → 用 Catmull-Rom 插值还原平滑曲线
      if (!cps.length){
        const fps=[];
        for (let k=0;k<ent.groups.length;k++){
          if (ent.groups[k][0]===11){
            const x=ent.groups[k][1];
            const y=(ent.groups[k+1]&&ent.groups[k+1][0]===21)?ent.groups[k+1][1]:0;
            fps.push([x,y]);
          }
        }
        if (fps.length){
          const closedF=((parseInt(getG(ent,70),10)||0)&1)===1;
          d.pts=_splineFromFit(fps, closedF);
          d.fromFit=true;   // 拟合点还原（真实几何，见下方字形判定）
        }
      }
      // 字形轮廓识别：DWG 里部分文字/符号（PDF 导入、SHX 形字体、TTF 炸开）以
      // 小尺寸样条轮廓存储，且常成对嵌套（笔画外轮廓+内轮廓）。
      // 逐根描边会显示为空心乱码碎片（如 Nozzle_U300 的 "(17)"、φ、° 符号），
      // 标记后在 render() 里按邻近度聚簇、evenodd 填充 → 嵌套对还原为细笔画字形。
      // 阈值 20 个图面单位：字形轮廓高度通常 <10，真实几何样条（叶片/曲面）远大于此。
      // ★ 拟合点还原的样条（d.fromFit，SolidWorks 真实几何如蜗壳壁轮廓）绝不作字形：
      //   它们也会成对嵌套（壁厚内外轮廓），带状填充会把整圈壳壁涂成实心剪影
      //   （TEB170-turbing-volute 剖视图）；而 SHX 文字字形全部带原生控制点。
      // ★ 虚线线型的样条绝不作字形：HIDDEN/DASHED 线型是真实的隐藏轮廓几何
      //   （如 TEB170-cartridge 圆形视图中被 SolidWorks 拆成两半的虚线圆、同心弧对），
      //   带状填充会把它们涂成实心月牙/圆盘；SHX 文字字形永远是实线（CONTINUOUS）。
      // ★ 显式线宽 ≥0.15mm（组370≥15）的样条不作字形：SHX/PDF 炸开的文字是发丝线
      //   （0.05mm，组370=5），真实几何轮廓有可见线宽（如 cartridge/volute 的 0.30mm）。
      //   带状填充会把蜗壳流道、月牙槽等真实几何涂成实心剪影。
      if (!d.fromFit && !resolvedLinetypeName(d, model) && d.pts && d.pts.length>2){
        const lwv = getG(ent,370);
        if (!(lwv!=null && +lwv>=15)){
        let gminx=Infinity,gminy=Infinity,gmaxx=-Infinity,gmaxy=-Infinity;
        for (const p of d.pts){
          if(p[0]<gminx)gminx=p[0]; if(p[0]>gmaxx)gmaxx=p[0];
          if(p[1]<gminy)gminy=p[1]; if(p[1]>gmaxy)gmaxy=p[1];
        }
        const md=Math.max(gmaxx-gminx, gmaxy-gminy);
        if (md>0.01 && md<20) d.glyph=true;
        }
      }
      break;
    }
    case 'SOLID':
    case 'TRACE':{
      // 取 10/11/12/13 四点
      d.pts=[[getG(ent,10)||0,getG(ent,20)||0],[getG(ent,11)||0,getG(ent,21)||0],
             [getG(ent,12)||0,getG(ent,22)||0],[getG(ent,13)||0,getG(ent,23)||0]];
      d.solid=true;
      break;
    }
    case 'LEADER':{
      const pts=[];
      for (let k=0;k<ent.groups.length;k++){
        if (ent.groups[k][0]===10){
          const x=ent.groups[k][1];
          const y=(ent.groups[k+1]&&ent.groups[k+1][0]===20)?ent.groups[k+1][1]:0;
          pts.push([x,y]);
        }
      }
      d.pts=pts.length>=2?pts:null; d.leader=true;
      d.arrow=(getG(ent,70)||0)&1;
      break;
    }
    case 'HATCH':{
      // DXF HATCH 边界环解析：
      //   91 = 边界环数量
      //   每个环：
      //     92 = 边界类型  1=polyline, 2=circle, 3=ellipse, 4=spline
      //                   5=spline(polyline格式), 6=region(XREF外), 7=region(polyline格式inline)
      //     72 = polyline 闭合标志（polyline 格式类型都可能带）
      //     73 = 曲线数（circle/ellipse/spline 时忽略）
      //     --- polyline 格式 (92=1,5,7) ---
      //       93 = 顶点数 N
      //       10/20 × N = 顶点坐标
      //     --- circle (92=2) ---
      //       10/20 = 圆心
      //       40 = 半径
      //       50/51 = 起/止角度（默认 0/360 即整圆）
      //     --- ellipse (92=3) ---
      //       10/20 = 圆心
      //       11/21 = 长轴端点向量
      //       40 = 短轴/长轴比
      //       50/51 = 起/止角度
      const groups = ent.groups;
      const rings = [];
      const patternName = String(getG(ent, 2) || '').toUpperCase();
      const solidFill = ((parseInt(getG(ent, 70), 10) || 0) & 1) !== 0 || patternName === 'SOLID';
      let i = 1;   // 跳过 [0, 'HATCH']
      while (i < groups.length){
        const [cc, vv] = groups[i];
        if (cc === 91){
          const ringCount = parseInt(vv, 10);
          i++;
          for (let r = 0; r < ringCount && i < groups.length; r++){
            let btype = 1, closed = true;
            // 跳过 78(evaluation data count) 等非 92 的 group，直到找到下一个 boundary path 标记
            while (i < groups.length && groups[i][0] !== 92 && groups[i][0] !== 91 && groups[i][0] !== 100 && groups[i][0] !== 0) i++;
            // 92 = 边界类型
            if (groups[i] && groups[i][0] === 92){
              btype = parseInt(groups[i][1], 10) || 1; i++;
            }
            // 72 = polyline 闭合标志（只有 polyline 格式类型才会带）
            if (groups[i] && groups[i][0] === 72){
              closed = (parseInt(groups[i][1],10)||0) & 1; i++;
            }
            // 73 = curve count（跳过）
            if (groups[i] && groups[i][0] === 73) i++;

            // ====== 关键修复：不依赖 btype 标签，用后续实际 group code 判断格式 ======
            // 某些转换器（dwg→dxf）把 ellipse/spline boundary 炸开成 polyline 顶点，
            // 但忘了改 btype（仍然是 3 或 4）。所以这里不看 btype，看下一个 group code：
            const nextCode = groups[i] ? groups[i][0] : -1;
            const isCircleFmt = (nextCode === 10 && btype === 2);    // 10=center 说明是真 circle
            const isPolyFmt   = (nextCode === 93 || nextCode === 10); // 93=vertex count 或 10=顶点（跳过 72/73 后）
            // ellipse(3)/spline(4) 但后面跟着 93 或连续 10 → 按 polyline 处理

            if (isCircleFmt){
              // circle 边界
              const cx = parseFloat(groups[i][1])||0;
              const cy = (groups[i+1] && groups[i+1][0] === 20) ? parseFloat(groups[i+1][1])||0 : 0;
              i += 2;
              let radius = 0, startAng = 0, endAng = 360;
              while (groups[i] && (groups[i][0] === 40 || groups[i][0] === 50 || groups[i][0] === 51)){
                if (groups[i][0] === 40) radius = parseFloat(groups[i][1])||0;
                else if (groups[i][0] === 50) startAng = parseFloat(groups[i][1])||0;
                else if (groups[i][0] === 51) endAng = parseFloat(groups[i][1])||360;
                i++;
              }
              if (radius > 0){
                const ring = [];
                const steps = 32;
                const dAng = ((endAng - startAng) * Math.PI / 180) / steps;
                const baseAng = startAng * Math.PI / 180;
                for (let s = 0; s <= steps; s++){
                  const ang = baseAng + dAng * s;
                  ring.push([cx + radius * Math.cos(ang), cy + radius * Math.sin(ang)]);
                }
                rings.push(ring);
              }
              // 跳过 circle boundary 后可能残留的额外 group
              while (i < groups.length && groups[i][0] !== 92 && groups[i][0] !== 91 && groups[i][0] !== 100 && groups[i][0] !== 0) i++;
            } else if (groups[i] && groups[i][0] === 93){
              // polyline 顶点格式（不管 btype 是几，只要有 93 就是 polyline 顶点数据）
              const vertCount = parseInt(groups[i][1], 10); i++;
              const ring = [];
              for (let v = 0; v < vertCount && i < groups.length; v++){
                if (groups[i][0] !== 10) break;
                const x = parseFloat(groups[i][1])||0;
                const y = (groups[i+1] && groups[i+1][0] === 20) ? parseFloat(groups[i+1][1])||0 : 0;
                ring.push([x, y]);
                i += 2;
                // 10/20 后面可能紧跟 42 凸度值；必须跳过，否则会中断后续顶点解析
                if (groups[i] && groups[i][0] === 42) i++;
              }
              if (ring.length >= 3){
                if (closed) ring.push(ring[0].slice());
                rings.push(ring);
              }
              // 关键！跳过 polyline 顶点后可能残留的额外 group（如 ellipse data 11/21/40/50/51）
              // 否则 i 会卡在 11 上，下一个 ring 的 92 找不到
              while (i < groups.length && groups[i][0] !== 92 && groups[i][0] !== 91 && groups[i][0] !== 100 && groups[i][0] !== 0) i++;
            } else {
              // 真 ellipse / spline — 跳过当前 boundary path，找下一个 92
              let skip = 0;
              while (i + skip < groups.length){
                const cc = groups[i + skip][0];
                if (cc === 91 || cc === 92 || cc === 100 || cc === 0) break;
                skip++;
                if (skip > 500) break;
              }
              i += skip;
            }
          }
        } else i++;
      }
      if (rings.length > 0){
        d.pts = rings[0];
        d.rings = rings;
        d.hatch = true;
        d.hatchSolid = solidFill;
        d.hatchPattern = patternName;
      } else {
        d.pts = null;
      }
      break;
    }
    case 'DIMENSION':{
      const dimtype = getG(ent,70)||0;
      const subcls = ent.groups.filter(g=>g[0]===100).map(g=>g[1]);
      d.dim = {
        dimtype: dimtype & 7,        // 0旋转/1对齐/2角度/3直径/4半径/5角度3点/6坐标
        txt: getG(ent,1) || '',
        meas: getG(ent,42),          // 实测值
        rot: (getG(ent,50)||0)*Math.PI/180,
        hasRot: ent.groups.some(g=>g[0]===50),   // 是否显式给出旋转角(50)
        // 子类标记才是「旋转/对齐」的权威判据：
        // 带 AcDbRotatedDimension → 尺寸线沿 50 组旋转角（缺省 0=水平），延伸线垂直于它；
        // 仅 AcDbAlignedDimension → 真·对齐标注，尺寸线沿 p13→p14。
        isRotated: subcls.includes('AcDbRotatedDimension'),
        isAligned: subcls.includes('AcDbAlignedDimension'),
        txtH: (model.dimtxt || 2.5) * (model.dimscale || 1), // 标注文字世界高度 = DIMTXT × DIMSCALE
        p10:[getG(ent,10)||0,getG(ent,20)||0],  // 尺寸线点 / 直径端点1 / 半径圆上点
        p11:[getG(ent,11),getG(ent,21)],        // 文字中点（可能为 undefined）
        p13:[getG(ent,13)||0,getG(ent,23)||0],  // 延伸线1原点
        p14:[getG(ent,14)||0,getG(ent,24)||0],  // 延伸线2原点
        p15:[getG(ent,15)||0,getG(ent,25)||0],  // 直径端点2 / 半径圆心 / 角度弧上点
        p16:[getG(ent,16)||0,getG(ent,26)||0]
      };
      d.dimension = true;
      d.pts = []; // 不再作为普通多段线绘制
      break;
    }
    case 'TOLERANCE':{
      // 形位公差框格（Feature Control Frame）。
      // 内容如 "{\Fgdt;j}%%v{\Fgdt;n}0.02%%v%%vA%%vB%%v"：%%v 为格分隔符，
      // 首格 {\Fgdt;j} 是 GD&T 符号（映射见 gdtSymbol，来自 OARX AcDbFcf 文档）。
      // ★ 连续 %%v 是 TOLERANCE 对话框的残留（OARX 文档明确：对象只认第一个），
      //   渲染时必须折叠，否则出现多余空格；末尾 %%v 是收尾符，不产生空格。
      const raw = getG(ent,1)||'';
      const lead = raw.match(/^\{\s*\\[Ff]gdt;\s*([a-zA-Z])\s*\}/);
      const symRaw = lead? lead[1] : '';
      const body = lead? raw.slice(lead[0].length) : raw;
      let cells = body.split(/%%v/i).map(s=>cleanDxfText(s)).filter(s=>s.length);
      if (!lead && cells.length && cells[0].length<=2 && !/\d/.test(cells[0])){
        symRaw=cells[0]; cells=cells.slice(1);   // 兜底：符号与值同格时的纯字母首格
      }
      d.fcf = { sym: symRaw? gdtSymbol(symRaw):'', symCode: symRaw || '', cells };
      d.fcf.lineColor = resolveDimStyleColor(model, ent, 176, null);
      d.fcf.textColor = resolveDimStyleColor(model, ent, 178, null);
      d.pts=[[getG(ent,10)||0, getG(ent,20)||0]];   // 框格插入点（引线终点）
      // 延伸方向来自 11/21（方向向量）；个别转换器只写 50 旋转角，用三角函数兜底
      let vx=getG(ent,11), vy=getG(ent,21);
      if (vx==null && vy==null){
        const rot=(parseFloat(getG(ent,50))||0)*Math.PI/180;
        vx=Math.cos(rot); vy=Math.sin(rot);
      }
      d.dir=[vx==null?1:vx, vy==null?0:vy]; // 延伸方向（非定位点！）
      // TOLERANCE 实体的 group 40 已经是最终世界高度（CAD 保存时已乘 DIMSCALE）
      // 只有实体没写时，才 fallback 到 DIMSTYLE.DIMTXT × DIMSCALE
      const _fcfEntH = parseFloat(getG(ent, 40)) || 0;
      const _ds = model.dimscale || 1;
      d.height = _fcfEntH > 0 ? _fcfEntH : ((model.dimtxt || 2.5) * _ds);
      d.text=[d.fcf.sym].concat(cells).filter(Boolean).join(' ');
      break;
    }
    default:
      return null; // 不支持的类型在视图中跳过
  }
  return d;
}

function sampleArc(c,r,a0,a1){
  const pts=[]; let span=a1-a0;
  if (span<0) span+=Math.PI*2;
  const seg=Math.max(6, Math.ceil(Math.abs(span)/(Math.PI/36)));
  for (let s=0;s<=seg;s++){
    const t=a0+span*s/seg;
    pts.push([c[0]+r*Math.cos(t), c[1]+r*Math.sin(t)]);
  }
  return pts;
}

// ---------- 坐标变换 ----------
function W2S(wx,wy){ return [wx*state.view.scale+state.view.ox, -wy*state.view.scale+state.view.oy]; }
function S2W(sx,sy){ return [(sx-state.view.ox)/state.view.scale, -(sy-state.view.oy)/state.view.scale]; }
// 根据实体(组6)或图层线型返回屏幕像素 dash 数组；CONTINUOUS/未定义→null（实线）
function linetypeDash(d){
  const model = state.model; if (!model) return null;
  const M = model.linetypes||{};
  let ltName='';
  const entLT = d.source ? getG(d.source,6) : '';
  if (entLT && entLT!=='BYBLOCK' && entLT!=='BYLAYER') ltName = entLT;
  else if (entLT==='BYBLOCK' && d.ownerDim){
    // 块内实体线型 BYBLOCK：继承标注实体的线型（标注再 BYLAYER → 标注所在图层线型）
    const dl = getG(d.ownerDim,6)||'';
    if (dl && dl!=='BYBLOCK' && dl!=='BYLAYER') ltName = dl;
    else { const DL=model.layers[getG(d.ownerDim,8)]; ltName = (DL && DL.linetype) || 'CONTINUOUS'; }
  }
  else { const L = model.layers[d.layer]; ltName = L ? L.linetype : 'CONTINUOUS'; }
  if (!ltName || ltName==='CONTINUOUS' || ltName==='BYLAYER' || ltName==='BYBLOCK') return null;
  const def = M[ltName] || M[ltName.toUpperCase()];
  if (!def || !def.pat || def.pat.length===0) return null;
  const k = state.view.scale * (model.ltscale||1);
  return def.pat.map(x=>Math.abs(x)*k);
}

// ---------- 渲染 ----------
function resize(){
  const r = stage.getBoundingClientRect();
  state.dpr = window.devicePixelRatio||1;
  cv.width = Math.round(r.width*state.dpr);
  cv.height = Math.round(r.height*state.dpr);
  cv.style.width = r.width+'px';
  cv.style.height = r.height+'px';
  ctx.setTransform(state.dpr,0,0,state.dpr,0,0);
  render();
}
// ---------- 字形轮廓聚簇填充 ----------
// DWG（尤其 PDF 导入/SHX 形字体/TTF 炸开）会把部分文字与符号存成小尺寸样条轮廓，
// 且常成对嵌套（笔画外轮廓 + 内轮廓）。逐根描边 = 空心乱码碎片；
// 按包围盒邻近度聚簇后填充：成对的内外轮廓走「带状填充」（前向+反向首尾相接，
// 无弦伪影），未配对的单根才弦闭合填充。叶片等真实几何（diffuser）配对后得到
// 薄壁带，观感接近原描边，不会再出现弦切实心块。
// 填充在屏幕坐标系构建 Path2D；glyph 实体本身仍可选中/移动/复制。
// 聚类与配对结果按 drawables 数组引用缓存（与视图无关），仅重建 drawables 时重算。
function _glyphPtDistToPoly(p, poly){
  let best=Infinity;
  for (let k=0;k<poly.length-1;k++){
    const a=poly[k], b=poly[k+1];
    const dx=b[0]-a[0], dy=b[1]-a[1];
    const l2=dx*dx+dy*dy;
    let t = l2? ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l2 : 0;
    t=Math.max(0,Math.min(1,t));
    const d=Math.hypot(p[0]-(a[0]+t*dx), p[1]-(a[1]+t*dy));
    if (d<best) best=d;
  }
  return best;
}
function _glyphClustersData(){
  if (state._glyphCache && state._glyphCache.for===state.drawables) return state._glyphCache;
  const gl = state.drawables.filter(d=>d.glyph && d.pts && d.pts.length>2);
  // 距离度量用降采样点列（≤16 点）：整条 pts 参与会使配对成本 O(pts²)，大图（数千字形）会卡死主线程
  const samp = pts => {
    if (pts.length<=16) return pts;
    const st=(pts.length-1)/15, r=[];
    for (let k=0;k<16;k++) r.push(pts[Math.round(k*st)]);
    return r;
  };
  const items = gl.map(d=>{
    let a=Infinity,b=Infinity,c=-Infinity,e=-Infinity;
    for (const p of d.pts){ if(p[0]<a)a=p[0]; if(p[0]>c)c=p[0]; if(p[1]<b)b=p[1]; if(p[1]>e)e=p[1]; }
    return {d, bb:[a,b,c,e], md:Math.max(c-a,e-b), sp:samp(d.pts)};
  });
  // 螺旋描摹/自环绕轮廓识别（SHX/TTF 炸开的粗笔画轮廓形态：单条曲线先绕外圈
  // 闭环、再沿内缘回程收尾）。此类应闭环整体填充而非两两配对——圈体×尾巴弧
  // 的误配会产生菱形/月牙垃圾填充，未配对回退描边则成空心碎片。
  const selfmode=new Int8Array(items.length);   // 0=无 1=spiral 2=wander
  const pathLen=pts=>{ let s=0; for(let t=0;t<pts.length-1;t++) s+=Math.hypot(pts[t+1][0]-pts[t][0],pts[t+1][1]-pts[t][1]); return s; };
  const pathTurn=pts=>{ let s=0,prev=0,has=false;
    for(let t=0;t<pts.length-1;t++){
      const dx=pts[t+1][0]-pts[t][0], dy=pts[t+1][1]-pts[t][1];
      const l=Math.hypot(dx,dy); if(l<1e-9) continue;
      const th=Math.atan2(dy,dx);
      if(has){ let dth=th-prev; while(dth>Math.PI)dth-=2*Math.PI; while(dth<-Math.PI)dth+=2*Math.PI; s+=Math.abs(dth); }
      prev=th; has=true;
    }
    return s; };
  for (let i=0;i<items.length;i++){
    const it=items[i], P=it.d.pts;
    if (it.md<=0.01 || P.length<8) continue;
    // 1) spiral：中途回到起点附近（此处外圈闭环弧长≥0.8×md，排除首端重复角点
    //    假阳性），其后内缘回程弧长≥0.5×md → 记录闭环截断点
    const eps=0.12*it.md;
    const arc=new Float64Array(P.length);
    for (let k=1;k<P.length;k++) arc[k]=arc[k-1]+Math.hypot(P[k][0]-P[k-1][0],P[k][1]-P[k-1][1]);
    let cut=-1;
    for (let k=3;k<P.length-3;k++){
      const dx=P[k][0]-P[0][0], dy=P[k][1]-P[0][1];
      if (dx*dx+dy*dy>eps*eps) continue;
      if (arc[k]>=0.8*it.md){ cut=k; break; }
    }
    if (cut>=0 && pathLen(P.slice(cut))>=0.5*it.md){ selfmode[i]=1; it.cut=cut; continue; }
    // 2) wander：首尾距 0.3~0.9×md、净位移/弧长≤0.36、总转角≥4.9rad（≈281°，
    //    绕了一大圈且曲多径直——括号/圆弧类简单开曲线（转角<π）与近闭合整圆
    //    （首尾距<0.3md）均被排除）
    const eGap=Math.hypot(P[P.length-1][0]-P[0][0],P[P.length-1][1]-P[0][1]);
    if (eGap>=0.3*it.md && eGap<=0.9*it.md){
      const len=pathLen(P);
      if (len>1e-9 && eGap<=0.36*len && pathTurn(P)>=4.9) selfmode[i]=2;
    }
  }
  const GAP=6;   // 世界单位：包围盒间距小于此并入同簇
  const near=(p,q)=> !(p[2]+GAP<q[0]||q[2]+GAP<p[0]||p[3]+GAP<q[1]||q[3]+GAP<p[1]);
  // 扫描线聚类：按 bb[0] 排序后只扫 x 起点尚在范围内的项；簇上限 96 防止链式吞并成巨簇
  const order=[...items.keys()].sort((a,b)=>items[a].bb[0]-items[b].bb[0]);
  const used=new Array(items.length).fill(false);
  const clusters=[];
  const MAXCL=96;
  for (let s=0;s<order.length;s++){
    const si=order[s];
    if (used[si]) continue;
    used[si]=true;
    const cl=[si];
    let maxX=items[si].bb[2];
    let p=s+1;
    const queue=[si];
    while (queue.length && cl.length<MAXCL){
      const k=queue.shift();
      while (p<order.length && items[order[p]].bb[0]<=maxX+GAP && cl.length<MAXCL){
        const j=order[p]; p++;
        if (used[j]) continue;
        if (cl.some(q=>near(items[q].bb, items[j].bb))){
          used[j]=true; cl.push(j); queue.push(j);
          if (items[j].bb[2]>maxX) maxX=items[j].bb[2];
        }
      }
    }
    clusters.push(cl);
  }
  // 簇内配对：均距在 [0.02,0.4]×尺寸 且峰值 ≤ 4×均值（近似平行等距 = 笔画/薄壁内外轮廓）
  const pairs=[];   // {i,j}
  const paired=new Set();
  for (const cl of clusters){
    if (cl.length<2) continue;
    const cand=[];
    for (let a=0;a<cl.length;a++){
      for (let b2=a+1;b2<cl.length;b2++){
        const A=items[cl[a]], B=items[cl[b2]];
        if (selfmode[cl[a]]||selfmode[cl[b2]]) continue;   // 螺旋/自环绕项不参与配对
        const md=Math.max(A.md,B.md);
        if (md<=0.01) continue;
        // 包围盒间隙预筛：间隙 > 0.42×尺寸 不可能满足均距 ≤ 0.4×尺寸（O(1) 淘汰大多数对）
        const gx=Math.max(0, Math.max(A.bb[0]-B.bb[2], B.bb[0]-A.bb[2]));
        const gy=Math.max(0, Math.max(A.bb[1]-B.bb[3], B.bb[1]-A.bb[3]));
        if (gx>0.42*md || gy>0.42*md) continue;
        let s1=0,mx1=0; for (const q of A.sp){ const d=_glyphPtDistToPoly(q,B.sp); s1+=d; if(d>mx1)mx1=d; }
        let s2=0,mx2=0; for (const q of B.sp){ const d=_glyphPtDistToPoly(q,A.sp); s2+=d; if(d>mx2)mx2=d; }
        const m1=s1/A.sp.length, m2=s2/B.sp.length;
        const m=Math.max(m1,m2), mx=Math.max(mx1,mx2);
        if (m>=0.02*md && m<=0.4*md && mx<=4*m) cand.push({i:cl[a], j:cl[b2], m});
      }
    }
    cand.sort((x,y)=>x.m-y.m);
    for (const c of cand){
      if (paired.has(c.i)||paired.has(c.j)) continue;
      paired.add(c.i); paired.add(c.j); pairs.push(c);
    }
  }
  state._glyphCache = { for: state.drawables, items, clusters, pairs, selfmode };
  return state._glyphCache;
}
function drawGlyphClusters(){
  if (!state.model) return;
  const G=_glyphClustersData();
  if (!G.items.length) return;
  // 配对索引集合（全局下标）
  const inPair=new Set();
  for (const p of G.pairs){ inPair.add(p.i); inPair.add(p.j); }
  // 每对的所属簇：按 i 所在簇归组
  const clOf=new Map();
  G.clusters.forEach((cl,ci)=>{ for (const idx of cl) clOf.set(idx,ci); });
  const pairsByCl=new Map();
  for (const p of G.pairs){
    const ci=clOf.get(p.i);
    if (!pairsByCl.has(ci)) pairsByCl.set(ci,[]);
    pairsByCl.get(ci).push(p);
  }
  ctx.save();
  ctx.setLineDash([]);
  // 0) 螺旋/自环绕单曲线 → 闭环整体填充（nonzero）。spiral 截断至外圈闭环点，
  //    消除内缘回程与弦闭合叠加造成的细缝
  for (let i=0;i<G.items.length;i++){
    const m=G.selfmode[i];
    if (!m) continue;
    const it=G.items[i], d=it.d;
    const color=(d.source? entColor(state.model, d.source):null)||'#cccccc';
    const pts=(m===1&&it.cut>0)? d.pts.slice(0,it.cut+1):d.pts;
    const path=new Path2D();
    let q0=W2S(pts[0][0],pts[0][1]); path.moveTo(q0[0],q0[1]);
    for (let k=1;k<pts.length;k++){ const q=W2S(pts[k][0],pts[k][1]); path.lineTo(q[0],q[1]); }
    path.closePath();
    ctx.fillStyle=color;
    ctx.fill(path);
  }
  // 1) 配对 → 带状填充（A 前向 + B 按端点对齐选择方向，无弦，防蝴蝶结交叉）
  ctx.lineWidth=0.7;
  for (const prs of pairsByCl.values()){
    const d0=G.items[prs[0].i].d;
    const color=(d0.source? entColor(state.model, d0.source):null)||'#cccccc';
    ctx.fillStyle=color; ctx.strokeStyle=color;
    const path=new Path2D();
    for (const p of prs){
      const A=G.items[p.i].d.pts, B=G.items[p.j].d.pts;
      // 端点对齐：同向采样(d00+dee 小) → B 反向接尾；反向采样(cross 小) → B 正向接尾
      const d00=Math.hypot(A[0][0]-B[0][0], A[0][1]-B[0][1]);
      const dee=Math.hypot(A[A.length-1][0]-B[B.length-1][0], A[A.length-1][1]-B[B.length-1][1]);
      const direct=d00+dee;
      const cross=Math.hypot(A[0][0]-B[B.length-1][0], A[0][1]-B[B.length-1][1])+Math.hypot(A[A.length-1][0]-B[0][0], A[A.length-1][1]-B[0][1]);
      let q0=W2S(A[0][0],A[0][1]); path.moveTo(q0[0],q0[1]);
      for (let k=1;k<A.length;k++){ const q=W2S(A[k][0],A[k][1]); path.lineTo(q[0],q[1]); }
      if (direct<=cross){ for (let k=B.length-1;k>=0;k--){ const q=W2S(B[k][0],B[k][1]); path.lineTo(q[0],q[1]); } }
      else { for (let k=0;k<B.length;k++){ const q=W2S(B[k][0],B[k][1]); path.lineTo(q[0],q[1]); } }
      path.closePath();
    }
    ctx.fill(path,'evenodd');
    ctx.stroke(path);
  }
  // 2) 未配对且非螺旋/自环绕 → 摘掉 glyph 标记，交回主循环按普通开放曲线描边
  //    （真实几何/单笔画，禁止弦闭合填充）
  for (let i=0;i<G.items.length;i++){
    if (inPair.has(i)||G.selfmode[i]) continue;
    G.items[i].d.glyph=false;
  }
  ctx.restore();
}

// rAF 合帧：同一帧内多次 render() 只真正绘制一次，避免 mousemove 风暴下重复全图绘制
let _rafPending=false;
// Shift+D 内建诊断：HATCH 边界 + 真彩色 + 图层 + 视图识别
function showDiagnostic(){
  const m = state.model;
  if (!m){ alert('还没有加载图纸'); return; }
  const lines = [];
  const add = (s) => lines.push(s);

  add('═══════════════════════════════════════');
  add('  CAD 诊断报告（Shift+D）');
  add('═══════════════════════════════════════');

  // 1. 视图识别
  if (window.CADReviewLayout){
    try {
      const layout = window.CADReviewLayout.build(m);
      add('');
      add('【视图识别】');
      add('  版本: ' + (layout.version || 'na'));
      add('  视图数: ' + (layout.views?.length || 0));
      add('  页面: ' + (layout.page ? layout.page.map(n=>n.toFixed(1)).join(',') : 'null'));
      (layout.views || []).forEach(v => {
        add(`    ${v.id}: bbox=[${v.bbox.map(n=>n.toFixed(1)).join(',')}], 几何=${v.geometryCount}, 标注=${v.annotationCount}, 文字=${v.textCount}`);
      });
    } catch(e){ add('  视图识别异常: ' + e.message); }
  }

  // 2. HATCH 诊断
  add('');
  add('【HATCH 剖面线】');
  const hatches = (m.entities || []).filter(e => e.type === 'HATCH');
  add(`  HATCH 实体数: ${hatches.length}`);
  hatches.forEach((h, i) => {
    const g = h.groups || [];
    const codes = g.map(x=>x[0]).join(',');
    const ring91 = g.find(x=>x[0]===91)?.[1] || '?';
    const btypes = [];
    for (let j=0;j<g.length;j++) if (g[j][0]===92) btypes.push(g[j][1]);
    const has330 = g.some(x=>x[0]===330);
    const groupSample = g.slice(0, 20).map(x=>x[0]).join(',');
    add(`  #${i}: rings=${ring91}, boundaryTypes=[${btypes.join(',')}], hasRef(330)=${has330}`);
    add(`    codes(前20): ${groupSample}`);
    add(`    hasInlineBoundary(92+93+10)? ${g.some(x=>x[0]===92) && g.some(x=>x[0]===10) ? 'YES' : 'NO'}`);
    // 检查 makeDrawable 是否能解析
    try {
      // 手动跑 makeDrawable 逻辑
      let rings = []; let idx = 1;
      while (idx < g.length){
        const [cc, vv] = g[idx];
        if (cc === 91){
          const ringCount = parseInt(vv,10); idx++;
          for (let r=0; r<ringCount && idx<g.length; r++){
            let btype = 1;
            while (idx<g.length && g[idx][0]!==92 && g[idx][0]!==91 && g[idx][0]!==100 && g[idx][0]!==0) idx++;
            if (g[idx] && g[idx][0]===92){ btype = parseInt(g[idx][1],10)||1; idx++; }
            if (g[idx] && g[idx][0]===72) idx++;
            if (g[idx] && g[idx][0]===73) idx++;
            // 和主解析一致：用后续 group code 判断，不依赖 btype
            const nextC = g[idx] ? g[idx][0] : -1;
            if (nextC === 10 && btype === 2){
              // circle
              const cx = parseFloat(g[idx][1])||0, cy = parseFloat(g[idx+1]?.[1])||0; idx+=2;
              let rad=0;
              while (g[idx] && (g[idx][0]===40||g[idx][0]===50||g[idx][0]===51)){
                if (g[idx][0]===40) rad = parseFloat(g[idx][1])||0;
                idx++;
              }
              if (rad>0){
                const ring=[];
                for (let s=0;s<=32;s++){
                  const ang = s/32*Math.PI*2;
                  ring.push([cx+rad*Math.cos(ang), cy+rad*Math.sin(ang)]);
                }
                rings.push(ring);
              }
              while (idx<g.length && g[idx][0]!==92 && g[idx][0]!==91 && g[idx][0]!==100 && g[idx][0]!==0) idx++;
            } else if (g[idx] && g[idx][0]===93){
              // polyline 顶点格式（不管 btype 是几）
              const vc = parseInt(g[idx][1],10); idx++;
              const ring = [];
              for (let v=0; v<vc && idx<g.length; v++){
                if (g[idx][0]!==10) break;
                ring.push([parseFloat(g[idx][1])||0, parseFloat(g[idx+1]?.[1])||0]);
                idx += 2;
                if (g[idx] && g[idx][0]===42) idx++;
              }
              if (ring.length>=3) rings.push(ring);
              while (idx<g.length && g[idx][0]!==92 && g[idx][0]!==91 && g[idx][0]!==100 && g[idx][0]!==0) idx++;
            } else {
              let skip=0;
              while (idx+skip<g.length){
                const c=g[idx+skip][0];
                if (c===91||c===92||c===100||c===0) break;
                skip++; if (skip>500) break;
              }
              idx += skip;
            }
          }
        } else idx++;
      }
      add(`    解析结果: rings.length=${rings.length} ${rings.length>0?'✅ 可渲染':'❌ 无环'}`);
      // HATCH 详细 trace：逐环打印 btype/isPolyFmt/找到 93/顶点数
      add(`    --- 详细 trace (groups.length=${g.length}) ---`);
      let tIdx = 1;
      while (tIdx < g.length){
        const [cc, vv] = g[tIdx];
        if (cc === 91){
          const rc = parseInt(vv,10); tIdx++;
          for (let tr=0; tr<rc && tIdx<g.length; tr++){
            const btypeHere = g[tIdx]?.[0]===92 ? parseInt(g[tIdx][1],10)||1 : 1;
            const foundBtype = g[tIdx]?.[0]===92;
            tIdx += foundBtype ? 1 : 0;
            const has72 = g[tIdx]?.[0]===72;
            if (has72) tIdx++;
            const has73 = g[tIdx]?.[0]===73;
            if (has73) tIdx++;
            const isPF = (btypeHere !== 2 && btypeHere !== 3 && btypeHere !== 4);
            const has93 = g[tIdx]?.[0]===93;
            let vc = 0;
            if (has93){ vc = parseInt(g[tIdx][1],10); tIdx++; tIdx += vc*2; }
            add(`    ring#${tr}: btype=${btypeHere}(foundBtype=${foundBtype}) isPolyFmt=${isPF} has93=${has93} verts=${vc} nextCode=${g[tIdx]?.[0]||'end'}`);
            if (!foundBtype) break;
          }
        } else tIdx++;
      }
    } catch(e){ add(`    解析异常: ${e.message}`); }
  });

  // 3. 真彩色诊断
  add('');
  add('【真彩色（group 420）】');
  const ents = m.entities || [];
  const has420 = ents.filter(e => (e.groups||[]).some(g=>g[0]===420));
  const has62 = ents.filter(e => (e.groups||[]).some(g=>g[0]===62));
  add(`  总实体: ${ents.length}`);
  add(`  有 group 420 真彩色: ${has420.length}`);
  add(`  有 group 62 ACI: ${has62.length}`);
  // 按类型分组
  const byType = {};
  has420.forEach(e => {
    const t = e.type;
    if (!byType[t]) byType[t] = [];
    if (byType[t].length < 3){
      const c420 = e.groups.find(g=>g[0]===420)[1];
      const v = parseInt(c420,10);
      const r=v&0xff, gg=(v>>8)&0xff, b=(v>>16)&0xff;
      const layer = e.groups.find(g=>g[0]===8)?.[1]||'?';
      byType[t].push(`#${c420}→#${[r,gg,b].map(x=>x.toString(16).padStart(2,'0')).join('')} layer="${layer}"`);
    }
  });
  for (const [t, samples] of Object.entries(byType)){
    add(`  ${t} (${has420.filter(e=>e.type===t).length}):`);
    samples.forEach(s => add(`    ${s}`));
  }

  // 4. 图层真彩色
  add('');
  add('【图层】');
  for (const [name, L] of Object.entries(m.layers || {})){
    const tc = L.trueColor != null ? parseInt(L.trueColor,10) : null;
    if (tc != null){
      const r=tc&0xff, g=(tc>>8)&0xff, b=(tc>>16)&0xff;
      add(`  ${name}: ACI=${L.color}, trueColor=420#${L.trueColor}→rgb(${r},${g},${b})`);
    } else if (L.color != null){
      add(`  ${name}: ACI=${L.color}`);
    }
  }

  // 5. 全局颜色计算测试
  add('');
  add('【颜色抽样测试】前 100 个实体的 entColor()');
  let ok420=0, ok62=0, fail=0;
  for (const e of ents.slice(0,200)){
    try {
      const c = entColor(m, e);
      if (!c){ fail++; continue; }
      if ((e.groups||[]).some(g=>g[0]===420)) ok420++;
      else ok62++;
    } catch(ex){ fail++; }
  }
  add(`  group420 实体拿到颜色: ${ok420}`);
  add(`  group62/层继承 实体拿到颜色: ${ok62}`);
  add(`  失败/返回null: ${fail}`);

  // 6. DIMSTYLE 关键参数（诊断世界高度计算是否正确）
  add('');
  add('【DIMSTYLE / 渲染尺寸关键值】');
  add(`  model.dimtxt=${m.dimtxt} dimasz=${m.dimasz} dimscale=${m.dimscale} dimmtxt=${m.dimmtxt}`);
  add(`  header.$DIMTXT=${m.header['$DIMTXT']} $DIMASZ=${m.header['$DIMASZ']} $DIMSCALE=${m.header['$DIMSCALE']} $LTSCALE=${m.header['$LTSCALE']}`);
  if (m.dimstyles){
    for (const [k, v] of Object.entries(m.dimstyles)){
      add(`  DIMSTYLE "${k}": dimtxt=${v.dimtxt} dimasz=${v.dimasz} dimscale=${v.dimscale} dimmtxt=${v.dimmtxt}`);
    }
  }
  // 快速 sanity check：DIMTXT(图纸)×DIMSCALE 应该 ≈ TOLERANCE group 40 的典型值
  const _ts = m.dimscale || 1, _tt = m.dimtxt || 2.5;
  add(`  → 预期 TOLERANCE 世界高度 ≈ DIMTXT×DIMSCALE = ${_tt}×${_ts} = ${(_tt*_ts).toFixed(3)}`);

  // 7. TOLERANCE / DIMENSION（形位公差标注）颜色详细分析
  add('');
  add('【形位公差/标注 颜色分析】');
  const tolEnts = ents.filter(e => e.type === 'TOLERANCE');
  const dimEnts = ents.filter(e => e.type === 'DIMENSION');
  add(`  TOLERANCE 实体数: ${tolEnts.length}`);
  add(`  DIMENSION 实体数: ${dimEnts.length}`);
  tolEnts.slice(0, 5).forEach((e,i) => {
    const g62 = (e.groups||[]).find(g=>g[0]===62)?.[1];
    const g420 = (e.groups||[]).find(g=>g[0]===420)?.[1];
    const ly = getG(e, 8);
    const c = entColor(m, e);
    // TOLERANCE 关键 group（AutoCAD TOLERANCE entity spec）
    const g40_h = parseFloat(getG(e, 40)) || 0;     // 实体声明的框格高度
    const g10_x = parseFloat(getG(e, 10)) || 0;     // 插入点 X
    const g11_x = parseFloat(getG(e, 11)) || 0;     // 方向向量 X
    const g21_y = parseFloat(getG(e, 21)) || 0;      // 方向向量 Y
    const g50_r = parseFloat(getG(e, 50)) || 0;     // 旋转角（兜底用）
    const g71 = parseInt(getG(e, 71)) || 0;          // 符号代码 (1=position ⊕, 2=concentricity ◎, ...)
    const g72 = parseInt(getG(e, 72)) || 0;          // 后续格模式
    const text = getG(e, 1) || '';                   // 框格文字（MTEXT 格式）
    const dimtxt = m.dimtxt, dimscale = m.dimscale;
    // 模拟我们的 d.height 计算
    const hCalc = Math.max(2.5, g40_h, (dimtxt||0) * (dimscale||1));
    add(`  TOL#${i}: layer="${ly}" color=${c||'null'}`);
    add(`     关键 group: h=40:${g40_h} pos=10:(${g10_x.toFixed(1)}) dir=11/21:(${g11_x},${g21_y}) rot=50:${g50_r} sym=71:${g71} pat=72:${g72}`);
    add(`     原始文字: "${text}"`);
    add(`     model: dimtxt=${dimtxt} dimscale=${dimscale}`);
    add(`     → 最终 d.height=${hCalc.toFixed(3)}px  框高 fh≈${(hCalc*2.35).toFixed(3)}px @scale=1.0`);
  });
  // DIMENSION 里的匿名块子实体颜色
  add('  --- DIMENSION 匿名块子实体颜色 ---');
  dimEnts.slice(0, 3).forEach((de, i) => {
    const blkName = getG(de, 2);
    const blk = m.blocks?.[blkName];
    const ly = getG(de, 8);
    add(`  DIM#${i}: layer="${ly}" blk="${blkName}" blkEnts=${blk?.length || 0}`);
    if (blk){
      let hasNonDim = false;
      for (const be of blk){
        if (be.type === 'TOLERANCE' || be.type === 'TEXT' || be.type === 'MTEXT' || be.type === 'LINE' || be.type === 'SOLID'){
          const bg62 = getG(be, 62);
          const bg420 = getG(be, 420);
          const bly = getG(be, 8);
          add(`    BLOCK ${be.type}: layer="${bly}" g62=${bg62} g420=${bg420} → 颜色=${entColor(m,be)}`);
          if (be.type === 'TOLERANCE' || be.type === 'TEXT') hasNonDim = true;
          if (hasNonDim) break;
        }
      }
    }
  });
  // INSERT 块引用子实体颜色分析
  add('  --- INSERT 块引用子实体颜色（前 3 个）---');
  const insEnts = ents.filter(e => e.type === 'INSERT' && getG(e,2) && getG(e,2)[0] !== '*');
  insEnts.slice(0, 3).forEach((ie, i) => {
    const bname = getG(ie, 2);
    const blk = m.blocks?.[bname];
    const layer = getG(ie, 8);
    const myColor = entColor(m, ie);
    add(`  INS#${i}: blk="${bname}" layer="${layer}" 自身颜色=${myColor}`);
    if (blk){
      for (const be of blk.slice(0, 4)){
        if (!be || !be.type) continue;
        const bg62 = getG(be, 62);
        const bly = getG(be, 8);
        const bc = entColor(m, be);
        add(`    SUB ${be.type}: layer="${bly}" g62=${bg62} → 颜色=${bc}`);
      }
    }
  });
  // 7. drawables 实际渲染颜色抽样（TOLERANCE/DIMENSION/HATCH）
  add('');
  add('【drawables 实际渲染抽样】');
  const drawTol = state.drawables.filter(d => d.fcf);
  const drawHatch = state.drawables.filter(d => d.hatch);
  const drawDim = state.drawables.filter(d => d.sub || d.dim);
  add(`  可渲染 TOLERANCE 框格: ${drawTol.length}`);
  add(`  可渲染 HATCH: ${drawHatch.length}  rings合计=${drawHatch.reduce((s,d)=>s+(d.rings?.length||0),0)}`);
  add(`  可渲染 DIMENSION: ${drawDim.length}`);
  drawTol.slice(0, 3).forEach((d,i) => {
    const col = d.source ? entColor(m, d.source) : null;
    add(`  TOLdraw#${i}: sourceLayer="${d.layer}" → 颜色=${col||'#cccccc'}`);
  });
  drawHatch.forEach((d,i) => {
    const col = d.source ? entColor(m, d.source) : null;
    add(`  HATCHdraw#${i}: rings=${d.rings?.length||0} pts数=${d.pts?.length||0} → 边框颜色=${col||'#cccccc'} 填充=rgba(128,128,128,0.22)`);
  });

  // 弹窗
  const txt = lines.join('\n');
  const w = window.open('', 'CADDiagnostic', 'width=720,height=560');
  if (!w){
    alert('诊断窗口被浏览器拦截了——请允许弹窗，或直接看 Console。\n\n' + txt.slice(0,2000));
    console.log('CAD DIAGNOSTIC:\n' + txt);
    return;
  }
  w.document.write(`<pre style="font-family:Consolas,monospace;font-size:11px;padding:8px;margin:0;background:#1e1e1e;color:#e0e0e0;white-space:pre-wrap">${txt.replace(/[<>&]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'})[c])}</pre>`);
}

function render(){
  if (_rafPending) return;
  _rafPending=true;
  requestAnimationFrame(()=>{ _rafPending=false; renderNow(); });
}
function renderNow(){
  const w = cv.width/state.dpr, h = cv.height/state.dpr;
  ctx.clearRect(0,0,w,h);
  if (!state.model) return;
  ctx.lineJoin='round'; ctx.lineCap='round';
  ctx.font = `${Math.max(8, 11)}px "Microsoft YaHei",sans-serif`;
  // 字形轮廓聚簇填充（必须在主循环之前，垫底；主循环里跳过这些样条）
  drawGlyphClusters();
  for (const d of state.drawables){
    if (!state.layerVisible[d.layer]) continue;
    if (d.glyph) continue;   // 已由 drawGlyphClusters 统一填充
    const col = d.source && d.source!==d? entColor(state.model, d.source) : entColor(state.model, d.source||{groups:[[8,d.layer]]});
    const color = col || '#cccccc';
    drawDrawable(d, color, d===state.selectedMeta);
  }
  // 选中高亮（支持多选）
  for (const ent of state.selection){
    const sel = findDrawableForEntity(ent);
    if (sel) drawHighlight(sel);
  }
  // 框选矩形预览
  if (state.selBox){
    const a=W2S(state.selBox[0],state.selBox[3]), b=W2S(state.selBox[2],state.selBox[1]);
    ctx.save(); ctx.strokeStyle='#4a9eff'; ctx.fillStyle='rgba(74,158,255,0.12)';
    ctx.lineWidth=1.4; ctx.setLineDash([5,4]);
    ctx.fillRect(a[0],a[1],b[0]-a[0],b[1]-a[1]); ctx.strokeRect(a[0],a[1],b[0]-a[0],b[1]-a[1]);
    ctx.restore();
  }
  // 选中实体的夹点
  drawGrips();
  // 绘制中的临时图形
  drawPending();
  // 对象捕捉标记
  drawSnapMarker();
  // AI 2D 生成预览（确认前不写入 model）
  if (state.aiPreview && state.aiPreview.length){
    ctx.save(); ctx.globalAlpha=0.62;
    for (const gd of state.aiPreview) drawDrawable(gd, '#3ddc84', false);
    ctx.restore();
  }
  // 粘贴预览（半透明 ghost 跟随光标，左键点击落点）
  if (state.pastePending && state.pasteGhost && state.pastePos){
    ctx.save(); ctx.globalAlpha=0.55;
    const [dx,dy]=state.pastePos;
    for (const gd of state.pasteGhost) drawDrawable(translateDrawableClone(gd, dx, dy), '#ffb020', false);
    ctx.restore();
  }
  // 偏移预览（半透明 ghost，随光标实时改变偏移侧与距离；多源逐个预览）
  if (state.tool==='offset' && state.offset && state.offset.ents.length && !pointerDown){
    const gs=offsetGhost();
    if (gs){
      ctx.save(); ctx.globalAlpha=0.55;
      for (const g of gs) drawDrawable(g.drawable, '#ffb020', false);
      ctx.restore();
    }
  }
  // 旋转预览（半透明 ghost，绕基点随光标转动；键入角度时锁定）
  if (state.tool==='rotate' && state.rotate && state.rotate.base && !pointerDown){
    const gs=rotateGhost();
    if (gs && gs.length){
      ctx.save(); ctx.globalAlpha=0.55;
      for (const gd of gs) drawDrawable(gd, '#ffb020', false);
      ctx.restore();
    }
  }
}
function drawGdtVector(code, cx, cy, size, color){
  const s = Math.max(4, size || 8);
  const half = s * 0.5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.09);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = (x1,y1,x2,y2) => { ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke(); };
  const circle = r => { ctx.beginPath(); ctx.arc(0,0,r,0,Math.PI*2); ctx.stroke(); };
  switch (String(code || '').toLowerCase()){
    case 'j':
      circle(s * 0.24);
      line(-half,0,half,0); line(0,-half,0,half);
      break;
    case 'n':
      circle(s * 0.25); line(-s*0.18,-s*0.18,s*0.18,s*0.18);
      break;
    case 'f':
      line(-s*0.30,-s*0.34,s*0.12,s*0.34);
      line(s*0.08,-s*0.34,s*0.50,s*0.34);
      break;
    case 'b':
      line(0,-s*0.36,0,s*0.28); line(-s*0.36,s*0.28,s*0.36,s*0.28);
      break;
    case 'a':
      line(-s*0.38,s*0.30,s*0.38,s*0.30); line(-s*0.38,s*0.30,s*0.30,-s*0.32);
      break;
    case 'r':
      circle(s*0.34); circle(s*0.16);
      break;
    case 'i':
      line(-s*0.34,-s*0.24,s*0.34,-s*0.24);
      line(-s*0.34,s*0.24,s*0.34,s*0.24);
      line(0,-s*0.38,0,s*0.38);
      break;
    case 'c':
      ctx.beginPath();
      ctx.moveTo(-s*0.34,s*0.25); ctx.lineTo(-s*0.12,-s*0.25);
      ctx.lineTo(s*0.34,-s*0.25); ctx.lineTo(s*0.12,s*0.25);
      ctx.closePath(); ctx.stroke();
      break;
    case 'e':
      circle(s*0.30);
      break;
    case 'u':
      line(-s*0.38,0,s*0.38,0);
      break;
    case 'd':
    case 'k':
      ctx.beginPath(); ctx.arc(0,s*0.18,s*0.34,Math.PI*1.05,Math.PI*1.95); ctx.stroke();
      break;
    case 'h':
      line(-s*0.32,s*0.32,s*0.30,-s*0.28);
      ctx.beginPath(); ctx.arc(s*0.30,-s*0.28,s*0.17,Math.PI*0.15,Math.PI*1.45); ctx.stroke();
      break;
    case 't':
      line(-s*0.34,s*0.32,s*0.04,-s*0.22); line(-s*0.05,s*0.32,s*0.33,-s*0.22);
      break;
    case 'm': case 'l': case 's': case 'p': {
      const txt = String(code || '').toUpperCase();
      circle(s*0.36);
      ctx.font = (s*0.52) + 'px "Segoe UI Symbol","Microsoft YaHei",sans-serif';
      ctx.textAlign='center'; ctx.textBaseline='middle';
      ctx.fillText(txt,0,s*0.03);
      break;
    }
    default:
      ctx.font = (s*0.68) + 'px "Segoe UI Symbol","Microsoft YaHei",sans-serif';
      ctx.textAlign='center'; ctx.textBaseline='middle';
      ctx.fillText(gdtSymbol(code),0,s*0.03);
  }
  ctx.restore();
}

function drawDrawable(d, color, _sel){
  // 标注块展开：逐个子图元按「自己的颜色/线型/图层」绘制，完整还原原图观感
  if (d.sub){
    for (const s of d.sub){
      if (s.layer && state.layerVisible && state.layerVisible[s.layer]===false) continue;
      const c = (s.source ? entColor(state.model, s.source) : null) || color;
      drawDrawable(s, c, _sel);
    }
    return;
  }
  ctx.strokeStyle=color; ctx.fillStyle=color; ctx.lineWidth=1.2;
  // 线型：按实体(组6)或图层线型应用 dash；CONTINUOUS/未定义→实线
  ctx.setLineDash(linetypeDash(d)||[]);
  if (d.dimension){
    ctx.setLineDash([]);
    drawDimension(d, color);
  } else if (d.pts && d.pts.length>=2 && (d.type==='LINE'||d.arc||d.ellipse||d.spline)){
    ctx.beginPath();
    const p0=W2S(d.pts[0][0],d.pts[0][1]);
    ctx.moveTo(p0[0],p0[1]);
    for (let i=1;i<d.pts.length;i++){ const p=W2S(d.pts[i][0],d.pts[i][1]); ctx.lineTo(p[0],p[1]); }
    if (d.closed && d.pts.length>2) ctx.closePath();
    if (d.solid){ ctx.fill(); } else ctx.stroke();
  } else if (d.circle){
    const c=W2S(d.center[0],d.center[1]); const r=d.radius*state.view.scale;
    ctx.beginPath(); ctx.arc(c[0],c[1],r,0,Math.PI*2); ctx.stroke();
  } else if (d.leader && d.pts && d.pts.length>=2){
    ctx.beginPath();
    const p0=W2S(d.pts[0][0],d.pts[0][1]); ctx.moveTo(p0[0],p0[1]);
    for (let i=1;i<d.pts.length;i++){ const p=W2S(d.pts[i][0],d.pts[i][1]); ctx.lineTo(p[0],p[1]); }
    ctx.stroke();
    if (d.arrow && d.pts.length>=2){
      const a=d.pts[0], b=d.pts[1];
      const ang=-Math.atan2(b[1]-a[1], b[0]-a[0]);   // 屏幕角（y 翻转取负）
      const pa=W2S(a[0],a[1]);
      const _asz = Math.max(4, (state.model?.dimasz || 2.5) * state.view.scale * 0.5);
      drawArrow(pa[0],pa[1], ang, color, _asz);
    }
  } else if (d.hatch && d.rings && d.rings.length){
    // HATCH：浅底色 + 45° 剖面线，确保暗色背景下也能清晰识别
    ctx.setLineDash([]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ring of d.rings) for (const pt of ring){
      x0 = Math.min(x0, pt[0]); y0 = Math.min(y0, pt[1]);
      x1 = Math.max(x1, pt[0]); y1 = Math.max(y1, pt[1]);
    }
    if (![x0,y0,x1,y1].every(Number.isFinite)) return;
    const s0 = W2S(x0, y1), s1 = W2S(x1, y0);
    const addRingsPath = () => {
      ctx.beginPath();
      for (const ring of d.rings){
        if (!ring || !ring.length) continue;
        const p0 = W2S(ring[0][0], ring[0][1]);
        ctx.moveTo(p0[0], p0[1]);
        for (let i = 1; i < ring.length; i++){
          const p = W2S(ring[i][0], ring[i][1]);
          ctx.lineTo(p[0], p[1]);
        }
        ctx.closePath();
      }
    };
    addRingsPath();
    if (d.hatchSolid){
      ctx.globalAlpha = 0.82;
      ctx.fillStyle = color;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = 'rgba(128,128,128,0.10)';
      ctx.fill('evenodd');
      ctx.save();
      ctx.clip('evenodd');
      const left = Math.min(s0[0], s1[0]), right = Math.max(s0[0], s1[0]);
      const top = Math.min(s0[1], s1[1]), bottom = Math.max(s0[1], s1[1]);
      const step = 7;
      ctx.beginPath();
      for (let x = left - (bottom-top); x <= right + (bottom-top); x += step){
        ctx.moveTo(x, bottom);
        ctx.lineTo(x + (bottom-top), top);
      }
      ctx.strokeStyle = 'rgba(180,190,205,0.62)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.restore();
    }
    addRingsPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.7;
    ctx.stroke();
  } else if (d.type==='LWPOLYLINE' && d.pts && d.pts.length){
    ctx.beginPath();
    const p0=W2S(d.pts[0][0],d.pts[0][1]); ctx.moveTo(p0[0],p0[1]);
    for (let i=1;i<d.pts.length;i++){ const p=W2S(d.pts[i][0],d.pts[i][1]); ctx.lineTo(p[0],p[1]); }
    if (d.closed && d.pts.length>2) ctx.closePath();
    ctx.stroke();
  } else if (d.point && d.pts && d.pts.length){
    const p=W2S(d.pts[0][0],d.pts[0][1]);
    ctx.beginPath(); ctx.arc(p[0],p[1],3,0,Math.PI*2); ctx.fill();
  } else if (d.fcf && d.pts && d.pts.length){
    // 形位公差框格（Feature Control Frame）—— 严格按 AutoCAD 标准绘制
    // 参考 CADCraft bracket 渲染：每格是正方形（宽=高=fh），首格 GDT 符号居中，
    // 后续数值/基准字母独立一格，每格有清晰竖线分隔。
    const hW=d.height||2.5;
    const px=Math.max(0.5, hW*state.view.scale);
    const fh=px*2.35;                       // 框高 ≈ 2.35 × 字高（AutoCAD 标准：0.75+1+0.75 三部分）
    const cellW=fh;                         // 每格 = 正方形
    const fcfLineColor = d.fcf.lineColor || color;
    const fcfTextColor = d.fcf.textColor || color;
    ctx.strokeStyle = fcfLineColor; ctx.lineWidth = Math.max(1.2, px*0.08);
    ctx.setLineDash([]);
    ctx.font=`${px}px "Microsoft YaHei",sans-serif`;
    ctx.textAlign='center'; ctx.textBaseline='middle';
    const start=W2S(d.pts[0][0],d.pts[0][1]);
    let ddx=1, ddy=0;
    if (d.dir){ const L=Math.hypot(d.dir[0],d.dir[1])||1; ddx=d.dir[0]/L; ddy=-d.dir[1]/L; } // 屏幕 y 翻转
    const ang=Math.atan2(ddy,ddx);
    const cells=[d.fcf.sym, ...d.fcf.cells];
    const n=cells.length;
    const total=cellW*n;
    ctx.save();
    ctx.translate(start[0], start[1]);
    ctx.rotate(ang);
    // 外框（插入点在首格左边缘，框格沿方向向量延伸）
    ctx.strokeRect(0, -fh/2, total, fh);
    // 内部分隔竖线（每格之间）
    for (let i=1; i<n; i++){
      const x = cellW*i;
      ctx.beginPath(); ctx.moveTo(x, -fh/2); ctx.lineTo(x, fh/2); ctx.stroke();
    }
    // 每格内容
    for (let i=0; i<n; i++){
      const cx = cellW*i + cellW/2;   // 每格中心 x（0=首格中心, cellW=第二格中心）
      const cy = 0;                     // 整框中心 y
      const c = cells[i];
      if (i === 0 && d.fcf.symCode){
        drawGdtVector(d.fcf.symCode, cx, cy, px*0.95, fcfTextColor);
      } else if (c){
        ctx.fillStyle = fcfTextColor;
        ctx.fillText(c, cx, cy);
      }
    }
    ctx.restore();
  } else if (d.text!=null && d.pts && d.pts.length){
    const p=W2S(d.pts[0][0],d.pts[0][1]);
    const [hj,vj] = d.just||[0,0];   // 归一化：hj 0左/1中/2右，vj 0基线/1顶/2中/3底
    const align = hj===1?'center':(hj===2?'right':'left');
    const base  = vj===1?'top':(vj===2?'middle':(vj===3?'bottom':'alphabetic'));
    ctx.save();
    ctx.translate(p[0],p[1]);
    ctx.rotate(-d.rot);
    // 文字严格按视图比例缩放（世界高度 × scale），与图元同步缩小/放大，不施加固定最小像素下限
    const txtPx = Math.max(0.5, d.height*state.view.scale);
    ctx.font=`${txtPx}px "Microsoft YaHei",sans-serif`;
    ctx.textAlign=align; ctx.textBaseline=base;
    const lh=txtPx*1.1;
    if (d.runs && d.runs.length){
      // 堆叠公差渲染：普通段按主字号行内排布；stack 段画上下两行小字，
      // 小字比例用 DIMTFAC (model.dimmtxt)，AutoCAD 默认 0.625
      const _tfac = (state.model && state.model.dimmtxt && state.model.dimmtxt > 0) ? state.model.dimmtxt : 0.625;
      const ssz=txtPx*_tfac;
      const mainFont=`${txtPx}px "Microsoft YaHei",sans-serif`;
      const smallFont=`${ssz}px "Microsoft YaHei",sans-serif`;
      ctx.textAlign='left'; ctx.textBaseline='alphabetic';
      const widths=d.runs.map(r=>{
        ctx.font = r.t!=null? mainFont : smallFont;
        return r.t!=null? ctx.measureText(r.t).width
                        : Math.max(ctx.measureText(r.stack[0]).width, ctx.measureText(r.stack[1]).width);
      });
      let wT=widths.reduce((a,b)=>a+b,0) + txtPx*0.08*Math.max(0,d.runs.length-1);
      let x = align==='center'? -wT/2 : (align==='right'? -wT : 0);
      // 主行锚点基线：top→约1em  middle→约0.35em  bottom→约-0.2em  基线→0
      const baseY = base==='top'? txtPx : (base==='middle'? txtPx*0.35 : (base==='bottom'? -txtPx*0.2 : 0));
      for (let i=0;i<d.runs.length;i++){
        const r=d.runs[i];
        if (r.t!=null){
          ctx.font=mainFont;
          ctx.fillText(r.t, x, baseY);
          x+=widths[i]+txtPx*0.08;
        } else {
          ctx.font=smallFont;
          const up=(r.stack[0]||''), dn=(r.stack[1]||'');
          const cx0=x;
          // 上下偏移也按小字比例：小字行间距 = ssz * 1.0
          const _halfGap = ssz * 0.55;  // AutoCAD 默认公差间约 1×小字行高
          if (up) ctx.fillText(up, cx0, baseY - _halfGap);
          if (dn) ctx.fillText(dn, cx0, baseY + _halfGap);
          x+=widths[i]+txtPx*0.08;
        }
      }
    } else {
      // 多行时按基线向上/下居中分布
      const lines=d.text.split('\n');
      const startY = base==='middle' ? -lh*(lines.length-1)/2 : 0;
      lines.forEach((ln,idx)=> ctx.fillText(ln,0,startY+idx*lh));
    }
    ctx.restore();
  } else if (d.solid && d.pts && d.pts.length){
    ctx.beginPath();
    const p0=W2S(d.pts[0][0],d.pts[0][1]); ctx.moveTo(p0[0],p0[1]);
    for (let i=1;i<d.pts.length;i++){ const p=W2S(d.pts[i][0],d.pts[i][1]); ctx.lineTo(p[0],p[1]); }
    ctx.closePath(); ctx.fill();
  }
  ctx.setLineDash([]);
}
function dimLabel(m){
  const mv = (m.meas==null) ? '' : (Math.round(m.meas*100)/100).toString();
  let t = m.txt;
  if (!t || t==='<>') t = mv;
  else t = t.replace(/<>/g, mv);
  return cleanDxfText(t);   // %%C→⌀、%%D→°、%%
}
function drawArrow(cx,cy,ang,color,s){
  s = (s==null)?7:s;
  ctx.fillStyle=color;
  ctx.beginPath();
  ctx.moveTo(cx,cy);
  ctx.lineTo(cx - s*Math.cos(ang - 0.4), cy - s*Math.sin(ang - 0.4));
  ctx.lineTo(cx - s*Math.cos(ang + 0.4), cy - s*Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fill();
}
function drawDimText(label, sx, sy, ang, px){
  ctx.save();
  ctx.translate(sx, sy);
  // 角度归一到 (-π, π]，翻转到 [-π/2, π/2) 保证可读（不倒置）；
  // 注意：ang 是屏幕角，canvas rotate 同为屏幕系，必须 rotate(+a)——
  // 取负会把斜向文字倾斜成引线的镜像（水平/竖直恰好不出错，斜向必错）
  let a = Math.atan2(Math.sin(ang), Math.cos(ang));
  if (a >= Math.PI/2) a -= Math.PI;
  else if (a < -Math.PI/2) a += Math.PI;
  // 接近水平时吸附到 0，避免视觉上轻微倾斜
  if (Math.abs(a) < 0.09) a = 0;
  ctx.rotate(a);
  ctx.textAlign='center'; ctx.textBaseline='bottom';
  ctx.font=`${Math.max(0.5,px||11)}px "Microsoft YaHei",sans-serif`;
  ctx.fillText(label, 0, -2);
  ctx.restore();
}
function drawDimension(d, color){
  const m = d.dim;
  ctx.setLineDash([]);
  ctx.strokeStyle=color; ctx.fillStyle=color; ctx.lineWidth=1.2;
  // 标注文字/箭头尺寸随视图缩放（世界高度 × scale）；箭头长取图纸 DIMASZ
  const dwH = (m.txtH && m.txtH>0) ? m.txtH : ((state.model.dimtxt || 2.5) * (state.model.dimscale || 1));
  const dpx = Math.max(0.5, dwH * state.view.scale);
  // DIMASZ × DIMSCALE 得到最终箭头世界长度
  const _ds = state.model.dimscale || 1;
  const _aszWorld = ((state.model.dimasz || 2.5) * _ds);
  const asz = Math.max(3, Math.min(100, _aszWorld * state.view.scale));
  const dt = m.dimtype;
  // 角度标注（dt=2 三点角度 / dt=5 两点角度）：几何布局各家不一，参数化推导风险高，
  // 这里只落文字与引线（绝不画错方向的弧）；有匿名块时早已走块渲染，不会到这里。
  if (dt===2 || dt===5){
    const hasT = m.p11[0]!=null && m.p11[1]!=null;
    const tgt = hasT ? m.p11 : m.p10;
    const tp = W2S(tgt[0],tgt[1]);
    const dp = W2S(m.p10[0],m.p10[1]);
    if (Math.hypot(tp[0]-dp[0],tp[1]-dp[1])>2){
      ctx.beginPath(); ctx.moveTo(dp[0],dp[1]); ctx.lineTo(tp[0],tp[1]); ctx.stroke();
    }
    drawDimText(dimLabel(m), tp[0], tp[1], 0, dpx);
    return;
  }
  if (dt===3 || dt===4){
    // 直径：p10/p15 为圆上直径两端点；半径：p15 圆心、p10 圆上点
    const P=W2S(m.p10[0],m.p10[1]);
    const Q=W2S(m.p15[0],m.p15[1]);
    const hasT = m.p11[0]!=null && m.p11[1]!=null;
    const T = hasT ? W2S(m.p11[0],m.p11[1]) : null;
    ctx.beginPath(); ctx.moveTo(P[0],P[1]); ctx.lineTo(Q[0],Q[1]); ctx.stroke();
    // 文字：自定义文本原样显示，否则加 ⌀/R 前缀
    const custom = m.txt && m.txt!=='<>';
    const label = custom ? dimLabel(m) : (dt===3?'⌀':'R')+(m.meas==null?'':(Math.round(m.meas*100)/100));
    ctx.font=`${Math.max(0.5,dpx)}px "Microsoft YaHei",sans-serif`;
    const tw = ctx.measureText(label).width;
    // 引出线：止于文字边缘留 4px 间隙（不再捅进文字），文字沿引线方向排布
    const leader = (from)=>{
      if (!T) return;
      const dx=T[0]-from[0], dy=T[1]-from[1], L=Math.hypot(dx,dy)||1;
      const stop=Math.min(L, tw/2+4);
      if (L-stop>1){
        ctx.beginPath(); ctx.moveTo(from[0],from[1]);
        ctx.lineTo(from[0]+dx/L*(L-stop), from[1]+dy/L*(L-stop)); ctx.stroke();
      }
      drawDimText(label, T[0], T[1], Math.atan2(dy,dx), dpx);
    };
    // 反方向 = θ+π（不是 -θ，-θ 是镜像！）
    const angP=Math.atan2(P[1]-Q[1],P[0]-Q[0]);
    if (dt===4){
      // 半径：箭头只在圆上点 P，尖朝外（顶在圆弧上）；文字引出从 P 引线
      drawArrow(P[0],P[1], angP, color, asz);
      leader(P);
    } else if (T){
      // 直径标注文字外置（引出）：标准画法「文字在外，箭头在内」——
      // 两端箭头都画在圆内，尖端顶在圆周/圆弧上朝外，引线从文字侧端点引出
      const dP=(T[0]-P[0])*(P[0]-Q[0])+(T[1]-P[1])*(P[1]-Q[1]);
      drawArrow(P[0],P[1], angP, color, asz);
      drawArrow(Q[0],Q[1], angP+Math.PI, color, asz);
      leader(dP>0 ? P : Q);
    } else {
      // 文字在圆内：两端箭头（尖均朝外），文字居中于直径线、沿线方向
      drawArrow(P[0],P[1], angP, color, asz);
      drawArrow(Q[0],Q[1], angP+Math.PI, color, asz);
      drawDimText(label, (P[0]+Q[0])/2, (P[1]+Q[1])/2, angP, dpx);
    }
    return;
  }
  // 线性 / 对齐：13、14 为被测两端点，10 为尺寸线经过的点
  const a=W2S(m.p13[0],m.p13[1]), b=W2S(m.p14[0],m.p14[1]), dl=W2S(m.p10[0],m.p10[1]);
  // 尺寸线方向（屏幕系）——判据必须用子类标记，不能只看 50 组：
  //  · dt=1 或 AcDbAlignedDimension → 真·对齐标注，尺寸线沿 p13→p14；
  //  · AcDbRotatedDimension → 旋转标注，尺寸线沿 50 组旋转角（缺省 0 = 水平/竖直），
  //    此时 p13→p14 的连线方向未必等于尺寸线方向（小尺寸文字外置时更是必然不同），
  //    旧代码一律按 p13→p14 推导，才把水平标注画成了斜的。
  let dir;
  if (dt!==1 && m.isRotated){
    const ra = m.hasRot ? m.rot : 0;
    dir=[Math.cos(-ra), Math.sin(-ra)];
  } else if (dt===1 || m.isAligned){
    const dx=b[0]-a[0], dy=b[1]-a[1]; const L=Math.hypot(dx,dy)||1; dir=[dx/L,dy/L];
  } else if (m.hasRot){
    dir=[Math.cos(-m.rot), Math.sin(-m.rot)];
  } else {
    // 无子类标记的旧文件：退回沿 p13→p14
    const dx=b[0]-a[0], dy=b[1]-a[1]; const L=Math.hypot(dx,dy)||1; dir=[dx/L,dy/L];
  }
  const n=[-dir[1], dir[0]];                 // 垂直于尺寸线方向（延伸线方向）
  const dot=(p,q)=>p[0]*q[0]+p[1]*q[1];
  // 延伸线垂足：从被测点沿 n 投影到尺寸线上（正确交点）
  const t1=dot([dl[0]-a[0], dl[1]-a[1]], n);
  const t2=dot([dl[0]-b[0], dl[1]-b[1]], n);
  const e1=[a[0]+t1*n[0], a[1]+t1*n[1]];
  const e2=[b[0]+t2*n[0], b[1]+t2*n[1]];
  const gap=4;
  // 延伸线（留 4px 间隙）
  ctx.beginPath();
  ctx.moveTo(a[0]+n[0]*gap, a[1]+n[1]*gap); ctx.lineTo(e1[0],e1[1]);
  ctx.moveTo(b[0]+n[0]*gap, b[1]+n[1]*gap); ctx.lineTo(e2[0],e2[1]);
  ctx.stroke();
  // 尺寸线（连接两个垂足）
  ctx.beginPath(); ctx.moveTo(e1[0],e1[1]); ctx.lineTo(e2[0],e2[1]); ctx.stroke();
  // 箭头（尖端在垂足，指向外）；反方向 = ang1+π（-ang1 是镜像，方向会画反）
  const ang1=Math.atan2(e1[1]-e2[1], e1[0]-e2[0]);
  drawArrow(e1[0],e1[1], ang1, color, asz);
  drawArrow(e2[0],e2[1], ang1+Math.PI, color, asz);
  // 标注文字：优先用 11 组（文字中点），否则取尺寸线中点
  const hasText = m.p11[0]!=null && m.p11[1]!=null;
  const tp = hasText ? W2S(m.p11[0],m.p11[1]) : [(e1[0]+e2[0])/2,(e1[1]+e2[1])/2];
  const aText=Math.atan2(dir[1],dir[0]);
  drawDimText(dimLabel(m), tp[0], tp[1], Math.abs(aText)<Math.PI/4?0:aText, dpx);
}
function drawHighlight(d){
  ctx.save();
  ctx.setLineDash([]);
  ctx.strokeStyle='#ffd23c'; ctx.lineWidth=2.4; ctx.shadowColor='#ffd23c'; ctx.shadowBlur=6;
  if (d.sub){
    for (const s of d.sub) drawHighlight(s);
    ctx.restore(); return;
  }
  if (d.circle){
    const c=W2S(d.center[0],d.center[1]); const r=d.radius*state.view.scale;
    ctx.beginPath(); ctx.arc(c[0],c[1],r,0,Math.PI*2); ctx.stroke();
  } else if (d.pts && d.pts.length){
    ctx.beginPath();
    const p0=W2S(d.pts[0][0],d.pts[0][1]); ctx.moveTo(p0[0],p0[1]);
    for (let i=1;i<d.pts.length;i++){ const p=W2S(d.pts[i][0],d.pts[i][1]); ctx.lineTo(p[0],p[1]); }
    if (d.closed && d.pts.length>2) ctx.closePath();
    ctx.stroke();
    for (const pt of d.pts){ const p=W2S(pt[0],pt[1]); ctx.beginPath(); ctx.arc(p[0],p[1],3.5,0,Math.PI*2); ctx.fillStyle='#ffd23c'; ctx.fill(); }
  } else if (d.text!=null && d.pts && d.pts.length){
    const p=W2S(d.pts[0][0],d.pts[0][1]);
    ctx.strokeRect(p[0]-4,p[1]-d.height*state.view.scale, 4+Math.max(20,d.text.length*7), d.height*state.view.scale*1.4);
  }
  ctx.restore();
}
function drawPending(){
  if (!state.pending.length) return;
  ctx.save();
  ctx.strokeStyle='#4a9eff'; ctx.fillStyle='#4a9eff'; ctx.lineWidth=1.6; ctx.setLineDash([5,4]);
  const cs = state.pending.map(p=>W2S(p[0],p[1]));
  const cur = W2S(state.cursor[0],state.cursor[1]);
  const tool=state.tool;
  if (tool==='addLine'){
    if (state.pending.length===1) cvLine(cs[0],cur);
  } else if (tool==='addCircle'){
    if (state.pending.length===1){ const a=cs[0]; const r=Math.hypot(cur[0]-a[0],cur[1]-a[1]); ctx.beginPath(); ctx.arc(a[0],a[1],r,0,Math.PI*2); ctx.stroke(); }
  } else if (tool==='addRect'){
    if (state.pending.length===1){ const a=cs[0]; ctx.strokeRect(a[0],a[1],cur[0]-a[0],cur[1]-a[1]); }
  } else if (tool==='addArc'){
    if (state.pending.length===1){ cvLine(cs[0],cur); }
    else if (state.pending.length===2){ const c=cs[0], s=cs[1]; const r=Math.hypot(s[0]-c[0],s[1]-c[1]);
      ctx.beginPath(); ctx.arc(c[0],c[1],r,Math.atan2(s[1]-c[1],s[0]-c[0]),Math.atan2(cur[1]-c[1],cur[0]-c[0])); ctx.stroke(); }
  } else if (tool==='addPoly'||tool==='addLeader'){
    ctx.beginPath(); ctx.moveTo(cs[0][0],cs[0][1]);
    for (let i=1;i<cs.length;i++) ctx.lineTo(cs[i][0],cs[i][1]);
    ctx.lineTo(cur[0],cur[1]); ctx.stroke();
    cs.forEach(p=>{ ctx.beginPath(); ctx.arc(p[0],p[1],2.5,0,Math.PI*2); ctx.fill(); });
  } else if (tool==='addDim'||tool==='addDimH'||tool==='addDimV'){
    if (state.pending.length===1){ cvLine(cs[0],cur); }
    else if (state.pending.length===2){
      const p1=state.pending[0], p2=state.pending[1];
      const dimFont=`${Math.max(0.5,(state.model&&state.model.dimtxt||2.5)*state.view.scale)}px "Microsoft YaHei",sans-serif`;
      const dimTxt=(t,x,y)=>{ ctx.setLineDash([]); ctx.font=dimFont; ctx.textAlign='center'; ctx.textBaseline='bottom'; ctx.fillText(t,x,y); };
      if (tool==='addDim'){
        const dx=p2[0]-p1[0], dy=p2[1]-p1[1]; const L=Math.hypot(dx,dy)||1; const dir=[dx/L,dy/L]; const n=[-dir[1],dir[0]];
        const off=(state.cursor[0]-p1[0])*n[0]+(state.cursor[1]-p1[1])*n[1];
        const A=W2S(p1[0]+n[0]*off,p1[1]+n[1]*off), B=W2S(p2[0]+n[0]*off,p2[1]+n[1]*off);
        cvLine(cs[0],A); cvLine(cs[1],B); cvLine(A,B);
        dimTxt(fmt(L), (A[0]+B[0])/2, (A[1]+B[1])/2);
      } else if (tool==='addDimH'){
        const A=W2S(p1[0],state.cursor[1]), B=W2S(p2[0],state.cursor[1]);
        cvLine(cs[0],A); cvLine(cs[1],B); cvLine(A,B);
        dimTxt(fmt(Math.abs(p2[0]-p1[0])), (A[0]+B[0])/2, (A[1]+B[1])/2);
      } else if (tool==='addDimV'){
        const A=W2S(state.cursor[0],p1[1]), B=W2S(state.cursor[0],p2[1]);
        cvLine(cs[0],A); cvLine(cs[1],B); cvLine(A,B);
        dimTxt(fmt(Math.abs(p2[1]-p1[1])), (A[0]+B[0])/2, (A[1]+B[1])/2);
      }
    }
  } else if (tool==='addDimR'){
    const dimFont=`${Math.max(8,(state.model&&state.model.dimtxt||2.5)*state.view.scale)}px "Microsoft YaHei",sans-serif`;
    if (state.pending.length>=1){ const c=cs[0]; cvLine(c,cur);
      if (state.pending.length>=2){ const r=Math.hypot(cur[0]-c[0],cur[1]-c[1]);
        ctx.setLineDash([]); ctx.font=dimFont; ctx.textAlign='center'; ctx.textBaseline='bottom';
        ctx.fillText('R'+fmt(r), (c[0]+cur[0])/2, (c[1]+cur[1])/2); } }
  } else if (tool==='addDimDia'){
    const dimFont=`${Math.max(8,(state.model&&state.model.dimtxt||2.5)*state.view.scale)}px "Microsoft YaHei",sans-serif`;
    if (state.pending.length>=2){ cvLine(cs[0],cs[1]); cvLine(cs[1],cur);
      const d=Math.hypot(cs[1][0]-cs[0][0],cs[1][1]-cs[0][1]);
      ctx.setLineDash([]); ctx.font=dimFont; ctx.textAlign='center'; ctx.textBaseline='bottom';
      ctx.fillText('⌀'+fmt(d), (cs[0][0]+cs[1][0])/2, (cs[0][1]+cs[1][1])/2); }
  } else if (tool==='addDimAng'){
    const dimFont=`${Math.max(8,(state.model&&state.model.dimtxt||2.5)*state.view.scale)}px "Microsoft YaHei",sans-serif`;
    if (state.pending.length>=1){ cvLine(cs[0],cur);
      if (state.pending.length>=2){ cvLine(cs[0],cs[1]);
        if (state.pending.length>=3){ cvLine(cs[0],cs[2]);
          let a1=Math.atan2(cs[1][1]-cs[0][1],cs[1][0]-cs[0][0]);
          let a2=Math.atan2(cs[2][1]-cs[0][1],cs[2][0]-cs[0][0]);
          let da=a2-a1; while(da<0)da+=2*Math.PI; while(da>=2*Math.PI)da-=2*Math.PI;
          ctx.setLineDash([]); ctx.font=dimFont; ctx.textAlign='center'; ctx.textBaseline='bottom';
          ctx.fillText(fmt(da*180/Math.PI)+'°', cs[0][0]+10, cs[0][1]-10); } } }
  }
  ctx.restore();
}

// ---------- 对象捕捉（端点 / 中点 / 最近点） ----------
const SNAP_TOL_PX = 11;   // 吸附半径（屏幕像素）
// 递归收集一个 drawable 的捕捉候选（标注块 d.sub 展开到子图元）
function snapCollect(d, out){
  if (d.sub){ for (const s of d.sub) snapCollect(s, out); return; }
  if (d.pts && d.pts.length){
    const P=d.pts;
    if (P.length===1){ out.endpoint.push(P[0]); }        // POINT / 文字插入点 / SOLID 退化
    else {
      // 采样折线（弧/样条/椭圆）只有首尾是真端点；LINE/多段线/引线所有顶点都是端点
      const sampled = d.arc || d.spline || d.ellipse;
      out.endpoint.push(P[0], P[P.length-1]);
      if (!sampled) for (let i=1;i<P.length-1;i++) out.endpoint.push(P[i]);
      for (let i=0;i<P.length-1;i++){
        out.midpoint.push([(P[i][0]+P[i+1][0])/2,(P[i][1]+P[i+1][1])/2]);
        out.segs.push({a:P[i], b:P[i+1], d, idx:i});
      }
      if (!sampled && d.closed && P.length>2){
        out.midpoint.push([(P[P.length-1][0]+P[0][0])/2,(P[P.length-1][1]+P[0][1])/2]);
        out.segs.push({a:P[P.length-1], b:P[0], d, idx:P.length-1});
      }
    }
  }
  if (d.circle && d.center && d.radius>0) out.circles.push([d.center,d.radius]);
}
// 点到线段最近点（投影钳制在段内）
function projSeg(px,py,a,b){
  const dx=b[0]-a[0], dy=b[1]-a[1];
  const L2=dx*dx+dy*dy;
  if (L2<1e-18) return [a[0],a[1]];
  let t=((px-a[0])*dx+(py-a[1])*dy)/L2;
  t=Math.max(0,Math.min(1,t));
  return [a[0]+dx*t, a[1]+dy*t];
}
// 两线段交点（参数法，t/u 钳制在段内）；平行/共线返回 null
function segIntersect(s1, s2){
  const x1=s1.a[0], y1=s1.a[1], x2=s1.b[0], y2=s1.b[1];
  const x3=s2.a[0], y3=s2.a[1], x4=s2.b[0], y4=s2.b[1];
  const dx1=x2-x1, dy1=y2-y1, dx2=x4-x3, dy2=y4-y3;
  const den=dx1*dy2-dy1*dx2;
  if (Math.abs(den)<1e-12) return null;
  const ex=x3-x1, ey=y3-y1;
  const t=(ex*dy2-ey*dx2)/den;
  const u=(ex*dy1-ey*dx1)/den;
  if (t<-1e-9||t>1+1e-9||u<-1e-9||u>1+1e-9) return null;
  return [x1+dx1*t, y1+dy1*t];
}
// 计算屏幕点 (sx,sy) 的捕捉结果：{x,y,kind} 或 null；优先级 端点 > 中点 > 交点 > 最近点
// 候选按 drawable 缓存（WeakMap）：drawable 重建时自动失效，mousemove 不再逐点重算几何
const _snapCache = new WeakMap();
function computeSnap(sx, sy){
  const sp = state.snap;
  if (!sp || !sp.enabled || !(sp.endpoint||sp.midpoint||sp.intersection||sp.nearest)) return null;
  if (!state.drawables || !state.drawables.length) return null;
  const [wx,wy] = S2W(sx,sy);
  const tol = SNAP_TOL_PX / state.view.scale;
  const buckets = [];
  for (const d of state.drawables){
    if (state.layerVisible[d.layer]===false) continue;   // 隐藏图层不捕捉
    let c = _snapCache.get(d);
    if (!c){ c = { endpoint:[], midpoint:[], nearest:[], segs:[], circles:[] }; snapCollect(d, c); _snapCache.set(d, c); }
    buckets.push(c);
  }
  const pick=(getter)=>{
    let best=null, bd=tol;
    for (const b of buckets) for (const c of getter(b)){ const dd=Math.hypot(c[0]-wx,c[1]-wy); if (dd<bd){ bd=dd; best=c; } }
    return best;
  };
  if (sp.endpoint){ const b=pick(b=>b.endpoint); if (b) return {x:b[0],y:b[1],kind:'endpoint'}; }
  if (sp.midpoint){ const b=pick(b=>b.midpoint); if (b) return {x:b[0],y:b[1],kind:'midpoint'}; }
  if (sp.intersection || sp.nearest){
    // 一次遍历：最近点候选 + 收集容差范围内的线段（供交点配对，避免 O(n²) 全量组合）
    const nearSegs=[];
    let nbest=null, nbd=tol;
    for (const b of buckets) for (const s of b.segs){
      const c=projSeg(wx,wy,s.a,s.b); const dd=Math.hypot(c[0]-wx,c[1]-wy);
      if (dd<nbd){ nbd=dd; nbest=c; }
      if (sp.intersection && dd<tol) nearSegs.push(s);
    }
    if (sp.intersection){
      let ibest=null, ibd=tol;
      for (let i=0;i<nearSegs.length;i++) for (let j=i+1;j<nearSegs.length;j++){
        const si=nearSegs[i], sj=nearSegs[j];
        // 同一图元的相邻段共享采样点，不是真交点
        if (si.d===sj.d && Math.abs(si.idx-sj.idx)===1) continue;
        const p=segIntersect(si,sj);
        if (!p) continue;
        const dd=Math.hypot(p[0]-wx,p[1]-wy);
        if (dd<ibd){ ibd=dd; ibest=p; }
      }
      if (ibest) return {x:ibest[0],y:ibest[1],kind:'intersection'};
    }
    if (sp.nearest){
      for (const b of buckets) for (const [c,r] of b.circles){
        const dx=wx-c[0], dy=wy-c[1]; const L=Math.hypot(dx,dy);
        const p = L<1e-9 ? [c[0]+r,c[1]] : [c[0]+dx/L*r, c[1]+dy/L*r];
        const dd=Math.hypot(p[0]-wx,p[1]-wy);
        if (dd<nbd){ nbd=dd; nbest=p; }
      }
    }
    if (sp.nearest && nbest) return {x:nbest[0],y:nbest[1],kind:'nearest'};
  }
  return null;
}
// 捕捉标记：端点=绿方块 中点=青三角 交点=绿X 最近点=橙圆十字（固定屏幕尺寸，不随缩放）
function drawSnapMarker(){
  const m = state.snap && state.snap.marker;
  if (!m) return;
  if (!(isDrawTool(state.tool)||state.tool==='addText')) return;
  const [sx,sy]=W2S(m.x,m.y);
  ctx.save();
  ctx.lineWidth=1.5; ctx.setLineDash([]);
  const R=6;
  if (m.kind==='endpoint'){
    ctx.strokeStyle='#3ddc84'; ctx.fillStyle='rgba(61,220,132,.22)';
    ctx.beginPath(); ctx.rect(sx-R*0.7,sy-R*0.7,R*1.4,R*1.4); ctx.fill(); ctx.stroke();
  } else if (m.kind==='midpoint'){
    ctx.strokeStyle='#37c8e8'; ctx.fillStyle='rgba(55,200,232,.22)';
    ctx.beginPath(); ctx.moveTo(sx,sy-R); ctx.lineTo(sx-R*0.9,sy+R*0.7); ctx.lineTo(sx+R*0.9,sy+R*0.7); ctx.closePath(); ctx.fill(); ctx.stroke();
  } else if (m.kind==='intersection'){
    ctx.strokeStyle='#3ddc84';
    ctx.beginPath();
    ctx.moveTo(sx-R,sy-R); ctx.lineTo(sx+R,sy+R);
    ctx.moveTo(sx-R,sy+R); ctx.lineTo(sx+R,sy-R);
    ctx.stroke();
  } else {
    ctx.strokeStyle='#ff9f43';
    ctx.beginPath(); ctx.arc(sx,sy,R*0.75,0,Math.PI*2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sx-R*1.2,sy); ctx.lineTo(sx+R*1.2,sy); ctx.moveTo(sx,sy-R*1.2); ctx.lineTo(sx,sy+R*1.2); ctx.stroke();
  }
  ctx.restore();
}

// ---------- 命中测试 ----------
function distToSeg(p,a,b){
  const dx=b[0]-a[0], dy=b[1]-a[1];
  const l2=dx*dx+dy*dy;
  if (l2===0) return Math.hypot(p[0]-a[0],p[1]-a[1]);
  let t=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l2;
  t=Math.max(0,Math.min(1,t));
  return Math.hypot(p[0]-(a[0]+t*dx), p[1]-(a[1]+t*dy));
}
function hitOne(d,wx,wy,tol){
  // 标注容器：任一子图元命中即算命中（选中仍是整个标注）
  if (d.sub){ for (const s of d.sub) if (hitOne(s,wx,wy,tol)) return true; return false; }
  if (d.circle){
    if (Math.hypot(wx-d.center[0],wy-d.center[1]) <= d.radius + tol) return true; // 圆内或边界均可选中
  } else if (d.point){
    if (d.pts && Math.hypot(wx-d.pts[0][0],wy-d.pts[0][1])<tol*2) return true;
  } else if (d.text!=null){
    const p=(d.pts && d.pts[0]) || [0,0]; const w=Math.max(20,d.text.length*0.6*d.height);
    if (wx>p[0]-tol && wx<p[0]+w && wy>p[1]-tol && wy<p[1]+d.height+tol) return true;
  } else if (d.pts && d.pts.length>=2){
    for (let k=0;k<d.pts.length-1;k++){
      if (distToSeg([wx,wy],d.pts[k],d.pts[k+1])<tol) return true;
    }
    if (d.closed && d.pts.length>2 && distToSeg([wx,wy],d.pts[d.pts.length-1],d.pts[0])<tol) return true;
  }
  return false;
}
function hitTest(wx,wy){
  const tol = 6/state.view.scale; // 世界单位容差
  // 两轮命中：先普通图元、后标注容器。
  // 标注（尤其延伸线）很长，若同轮竞争会在标注与图元重叠处「抢」走点击，故降一级优先级。
  for (const pass of [0,1]){
    for (let i=state.drawables.length-1;i>=0;i--){
      const d=state.drawables[i];
      if (!state.layerVisible[d.layer]) continue;
      if (pass===0 ? !!d.sub : !d.sub) continue;
      if (hitOne(d,wx,wy,tol)) return d;
    }
  }
  return null;
}

// 实体包围盒（世界坐标 [minx,miny,maxx,maxy]）；递归包含标注匿名块子图元
function entBBox(d){
  let xs=[], ys=[];
  const add=(p)=>{ if (p && p.length>=2){ xs.push(p[0]); ys.push(p[1]); } };
  if (d.pts){ for (const p of d.pts) add(p); }
  if (d.text!=null && d.pts && d.pts.length){
    const h=d.height||2.5; const w=(d.text.length)*h*0.7;
    add([d.pts[0][0]+w, d.pts[0][1]-h]);
  }
  if (d.center && d.radius){ add([d.center[0]-d.radius,d.center[1]-d.radius]); add([d.center[0]+d.radius,d.center[1]+d.radius]); }
  if (d.sub){ for (const s of d.sub){ const b=entBBox(s); if (b){ xs.push(b[0],b[2]); ys.push(b[1],b[3]); } } }
  if (!xs.length) return null;
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
}
// 框选：实体包围盒与框矩形相交即选中
function entInBox(d,x0,y0,x1,y1){
  const b=entBBox(d); if (!b) return false;
  return !(b[2]<x0 || b[0]>x1 || b[3]<y0 || b[1]>y1);
}

// ---------- 加载文件 ----------
function detectAndLoad(buf, name){
  // 读取前几个字节判断是否 DWG
  const head = new Uint8Array(buf.slice(0,6));
  const sig = String.fromCharCode(...head);
  if (/^AC1\d|^AC2\d|^AC3\d|^MC0\.0|^AC1\.5|^AC2\.10|^AC2\.21|^AC2\.24/.test(sig)){
    convertDwgAndLoad(buf, name);
    return;
  }
  // 解码文本（DXF 可能以 999 注释组开头，故不能只认首组 0）
  const looksDXF = (t)=> /^\s*(0|999)\s/.test(t.slice(0,20)) || /\bSECTION\b/.test(t.slice(0,400));
  let text = new TextDecoder('utf-8').decode(buf);
  if (!looksDXF(text)){
    try { text = new TextDecoder('utf-16le').decode(buf); } catch(e){}
  }
  if (!looksDXF(text)){
    if (window.CADExperience) CADExperience.loadFail('不是有效的 DXF/DWG，或编码无法识别', { name });
    else showModal('无法识别的文件', `<p>文件 <b>${escapeHtml(name)}</b> 不是有效的 DXF/DWG，或编码无法识别。</p>`);
    return;
  }
  loadDXF(text, name);
}

// ---------- DWG 支持：浏览器内 acadrust(WASM) 转 DXF，再复用上方渲染管线 ----------
// dwg-runtime.js（与 HTML 同目录）内含 acadrust 胶水 + 内联 wasm，首次打开 DWG 时才懒加载。
// 引擎：acadrust (Rust→WASM, MIT)，支持 DWG R13~R2018 (AC1012~AC1032) 读取。
let _dwgRtPromise = null;
function ensureDwgRuntime(){
  if (window.__dwgRuntime) return Promise.resolve(window.__dwgRuntime);
  if (!_dwgRtPromise){
    _dwgRtPromise = new Promise((resolve, reject)=>{
      const s = document.createElement('script');
      s.src = 'dwg-runtime.js';
      s.onload = ()=> window.__dwgRuntime ? resolve(window.__dwgRuntime)
                                          : reject(new Error('运行时已加载但未就绪'));
      s.onerror = ()=> reject(new Error('无法加载 dwg-runtime.js —— 请确认它与 CADViewer.html 放在同一目录'));
      document.head.appendChild(s);
    });
    _dwgRtPromise.catch(()=>{ _dwgRtPromise=null; });   // 失败不缓存 rejected promise，允许重试
  }
  return _dwgRtPromise;
}

// ---------- DWG 转换 Worker 化 ----------
// 大 DWG 的 WASM 解码是同步重计算，主线程执行会冻结 UI；改为 Blob Worker：
// 运行时源码取自内联 <script type="text/plain" id="c3d-dwg-runtime-src">（单文件版），
// 或 fetch 同目录 dwg-runtime.js（dev 版经 http 访问时）。buffer 以 Transferable 零拷贝传入。
// 附带收益：超时真正生效——主线程 Promise.race 打不断同步 WASM 调用，worker.terminate() 可以。
let _dwgWorkerP = null;
const _DWG_WORKER_DRIVER = `
;onmessage=function(e){
  var d=e.data||{};
  if(d.cmd!=='convert')return;
  var rt=globalThis.__dwgRuntime;
  if(!rt){postMessage({id:d.id,ok:false,err:'DWG 运行时未就绪',cvErr:true});return;}
  var ver=null;
  try{ver=rt.getDwgReleaseName(d.buf);}catch(_){}
  rt.convert(d.buf,{timeout:0}).then(function(dxf){
    postMessage({id:d.id,ok:true,dxf:dxf,ver:ver});
  },function(err){
    postMessage({id:d.id,ok:false,err:String((err&&err.message)||err),ver:ver,cvErr:true});
  });
};`;
function _wrapDwgWorker(w){
  let seq=0; const pending=new Map();
  w.onmessage=(e)=>{
    const d=e.data||{}, p=pending.get(d.id);
    if(!p) return;
    pending.delete(d.id); clearTimeout(p.tid);
    if (d.ok){ p.resolve(d); return; }
    const er=new Error(d.err||'DWG 转换失败');
    er.dwgVer=d.ver||null; er.cvErr=true;
    p.reject(er);
  };
  w.onerror=(e)=>{
    for (const p of pending.values()){ clearTimeout(p.tid); p.reject(new Error('DWG 工作线程异常：'+((e&&e.message)||'unknown'))); }
    pending.clear();
    _dwgWorkerP=null;
  };
  return {
    convert(buf, tms){
      const id=++seq;
      return new Promise((resolve,reject)=>{
        const rec={resolve,reject,tid:0};
        if (tms>0) rec.tid=setTimeout(()=>{
          pending.delete(id);
          try{ w.terminate(); }catch(_){}
          _dwgWorkerP=null;                       // 被杀的 worker 不可复用，下次重建
          const er=new Error('DWG 转换超时（>'+tms+'ms）——文件可能过大或过于复杂');
          er.cvErr=true;
          reject(er);
        },tms);
        pending.set(id,rec);
        try{ w.postMessage({cmd:'convert',id,buf},[buf]); }   // Transferable 零拷贝；此后主线程 buf 已 detach
        catch(ex){ pending.delete(id); clearTimeout(rec.tid); reject(ex); }
      });
    }
  };
}
function ensureDwgWorker(){
  if (_dwgWorkerP) return _dwgWorkerP;
  _dwgWorkerP = (async ()=>{
    let src=null;
    const tag=document.getElementById('c3d-dwg-runtime-src');
    if (tag && tag.textContent.length>1000) src=tag.textContent;
    else {
      const r=await fetch('dwg-runtime.js');
      if (!r.ok) throw new Error('HTTP '+r.status);
      src=await r.text();
    }
    const url=URL.createObjectURL(new Blob([src, _DWG_WORKER_DRIVER],{type:'text/javascript'}));
    try{ return _wrapDwgWorker(new Worker(url)); }
    finally{ setTimeout(()=>URL.revokeObjectURL(url),60000); }
  })();
  _dwgWorkerP.catch(()=>{ _dwgWorkerP=null; });      // 初始化失败可重试，convertDwgAndLoad 会回退主线程
  return _dwgWorkerP;
}

async function convertDwgAndLoad(buf, name){
  const stFile = document.getElementById('stFile');
  const prev = stFile ? stFile.textContent : '';
  let ver = null;
  try{
    if (stFile) stFile.textContent = '正在转换 DWG…（后台线程处理，不卡界面；首次需初始化引擎）';
    let dxf;
    try{
      const facade = await ensureDwgWorker();        // 仅 worker 初始化失败才回退主线程
      const r = await facade.convert(buf, 120000);   // 转换失败/超时（cvErr）直接抛出，不回退
      dxf = r.dxf; ver = r.ver;
    }catch(we){
      if (we && we.cvErr) throw we;
      const rt = await ensureDwgRuntime();
      dxf = await rt.convert(buf, { timeout: 120000 });
      ver = rt.getDwgReleaseName ? rt.getDwgReleaseName(buf) : null;
    }
    if (!dxf || dxf.length < 60 || !/SECTION/.test(dxf)) throw new Error('转换结果不是有效 DXF');
    // 空图保护：DWG 解出 0 个实体时给出明确提示，而不是显示一张空白图
    const entCount = (dxf.match(/^\s*(LINE|LWPOLYLINE|POLYLINE|CIRCLE|ARC|TEXT|MTEXT|INSERT|DIMENSION|SOLID|POINT|SPLINE|ELLIPSE|HATCH|LEADER|3DFACE|ATTDEF|TOLERANCE)\s*$/gm)||[]).length;
    loadDXF(dxf, name.replace(/\.dwg$/i, '.dxf'));
    if (stFile) stFile.textContent = name + '（DWG已转DXF）';
    if (entCount === 0){
      showModal('DWG 已解析，但图面为空',
        `<p>文件 <b>${escapeHtml(name)}</b> 的格式头已成功识别（${escapeHtml(ver || '未知版本')}），但其中没有可渲染的实体。</p>
         <p>常见原因：图纸实体全部位于未加载的外部参照（XREF）、图纸被加密，或该 DWG 由非 Autodesk 内核（如部分国产 CAD）以非标准方式写出。</p>
         <p>备选：用你的 CAD 打开后“另存为 DXF（2013 或更低版本）”再拖进来。</p>`);
    }
  }catch(e){
    if (stFile) stFile.textContent = prev;
    // 注意：worker 路径下 buf 已 Transferable detach，只能用 worker 带回的 dwgVer；主线程路径 buf 完好
    const v2 = ver || (e && e.dwgVer) ||
      ((typeof window.__dwgRuntime !== 'undefined' && window.__dwgRuntime.getDwgReleaseName)
        ? window.__dwgRuntime.getDwgReleaseName(buf) : null);
    showModal('DWG 转换失败',
      `<p>无法在浏览器内解析 <b>${escapeHtml(name)}</b>${v2 ? `（识别为 ${escapeHtml(v2)}）` : ''}。</p>
       <p style="color:#e04b4b">${escapeHtml(String((e && e.message) || e))}</p>
       <p>可能原因：该 DWG 版本超出范围（本工具支持 R13~R2018）、被加密、已损坏；或浏览器限制了后台线程且同目录缺少 <code>dwg-runtime.js</code>。</p>
       <p>备选：用 CAD 另存为 DXF，或用 ODA File Converter 先转换再打开。</p>`);
  }
}

function loadDXF(text, name){
  const model = parseDXF(text);
  state.model = model;
  state.fileName = name;
  state._dimSeq = 1000;
  state.undoStack = []; state.redoStack = [];
  state.layerVisible = {};
  for (const ln in model.layers) state.layerVisible[ln] = true;
  state.drawables = buildDrawables(model);
  // 自动登记实体/块引用的图层，避免未在建表中定义的图层被整体隐藏
  for (const d of state.drawables){
    if (!(d.layer in state.layerVisible)){
      state.layerVisible[d.layer] = true;
      if (!model.layers[d.layer]) model.layers[d.layer] = {color:7, flags:0, linetype:'CONTINUOUS'};
    }
  }
  state.selected = null;
  computeBounds();
  fitView();
  buildLayerUI();
  document.getElementById('hint').style.display='none';
  document.getElementById('stFile').textContent = name;
  document.getElementById('stCount').textContent = state.drawables.length;
  clearSelectionPanel();
  render();
}

function collectPts(d, out){
  if (d.sub){ for (const s of d.sub) collectPts(s, out); return; }
  if (d.pts) for (const p of d.pts) out.push(p);
  if (d.center){ out.push([d.center[0]+(d.radius||0), d.center[1]+(d.radius||0)]); }
}
function computeBounds(){
  let minx=Infinity,miny=Infinity,maxx=-Infinity,maxy=-Infinity;
  const ext = state.model.header['$EXTMIN'], exm=state.model.header['$EXTMAX'];
  for (const d of state.drawables){
    const all = [];
    collectPts(d, all);
    for (const p of all){
      minx=Math.min(minx,p[0]); miny=Math.min(miny,p[1]);
      maxx=Math.max(maxx,p[0]); maxy=Math.max(maxy,p[1]);
    }
  }
  if (!isFinite(minx) && ext!=null){ minx=getN(ext,10); miny=getN(ext,20); maxx=getN(exm,10); maxy=getN(exm,20); }
  if (!isFinite(minx)){ minx=0;miny=0;maxx=100;maxy=100; }
  state.bounds={minx,miny,maxx,maxy};
}
function getN(obj,code){ return obj && obj[code]!=null ? obj[code] : 0; }

function fitView(){
  const b=state.bounds; const r=stage.getBoundingClientRect();
  const w=r.width, h=r.height;
  const bw=Math.max(b.maxx-b.minx, 1e-3), bh=Math.max(b.maxy-b.miny, 1e-3);
  const scale=Math.min(w/bw, h/bh)*0.92;
  state.view.scale=scale;
  state._refScale=scale;
  const cx=(b.minx+b.maxx)/2, cy=(b.miny+b.maxy)/2;
  state.view.ox = w/2 - cx*scale;
  state.view.oy = h/2 + cy*scale;
  updateZoomLabel();
  render();
}

// ---------- UI ----------
function buildLayerUI(){
  const box=document.getElementById('layerList');
  box.innerHTML='';
  const names=Object.keys(state.model.layers);
  if (names.indexOf(state.activeLayer)<0) state.activeLayer='0';
  for (const nm of names){
    const L=state.model.layers[nm];
    const row=document.createElement('div'); row.className='layerRow';
    const vis=document.createElement('span'); vis.className='vis';
    vis.textContent=state.layerVisible[nm]?'👁':'🚫';
    const sw=document.createElement('span'); sw.className='sw';
    sw.style.background=(aciColor(L.color)||'#ccc');
    sw.title='点击选择图层颜色（标准色板 ACI）';
    sw.style.cursor='pointer';
    const nameEl=document.createElement('span'); nameEl.className='nm'+(state.layerVisible[nm]?'':' off');
    nameEl.textContent=nm+(nm===state.activeLayer?' ●':'');
    row.appendChild(vis); row.appendChild(sw); row.appendChild(nameEl);
    row.onclick=()=>{
      // 单击切换可见性；双击设为当前层
      state.layerVisible[nm]=!state.layerVisible[nm];
      buildLayerUI(); render();
    };
    row.ondblclick=(e)=>{ e.stopPropagation(); state.activeLayer=nm; buildLayerUI(); };
    sw.onclick=(e)=>{ e.stopPropagation(); openLayerPalette(nm); };
    box.appendChild(row);
  }
  populateLayerSel();
}
// 工具栏图层下拉：与 activeLayer 双向同步
function populateLayerSel(){
  const sel=document.getElementById('layerSel'); if(!sel||!state.model) return;
  sel.innerHTML='';
  const names=Object.keys(state.model.layers);
  for (const nm of names){ const o=document.createElement('option'); o.value=nm; o.textContent=nm; sel.appendChild(o); }
  if (names.length && names.indexOf(state.activeLayer)<0) state.activeLayer=names[0];
  sel.value=state.activeLayer;
}
// ---------- 图层颜色标准色板（AutoCAD ACI 索引色） ----------
function openLayerPalette(nm){
  const L=state.model.layers[nm]; if(!L) return;
  const cur=(L.color==null)?7:L.color;
  const cell=(i)=>'<div class="pcell'+(i===cur?' cur':'')+'" data-aci="'+i+'" title="ACI '+i+'" style="background:'+(aciColor(i)||'#ffffff')+'"></div>';
  let html='<div class="palWrap">';
  html+='<div class="palRow">';                       // 1-9 基本色 + 250-255 灰度
  for(let i=1;i<=9;i++) html+=cell(i);
  for(let i=250;i<=255;i++) html+=cell(i);
  html+='</div><div class="palGrid">';                // 10-249：24 色 × 10 行
  for(let i=10;i<=249;i++) html+=cell(i);
  html+='</div></div>';
  document.getElementById('mTitle').textContent='图层颜色 — '+nm+'（ACI '+cur+'，点击色块应用）';
  const body=document.getElementById('mBody');
  body.innerHTML=html;
  body.querySelectorAll('.pcell').forEach(c=>{
    c.onclick=()=>{
      state.model.layers[nm].color=+c.dataset.aci;
      document.getElementById('modal').classList.remove('show');
      buildLayerUI(); render();
    };
  });
  document.getElementById('modal').classList.add('show');
}
function updateZoomLabel(){
  const ref = state._refScale || state.view.scale;
  document.getElementById('stZoom').textContent=Math.round(state.view.scale/ref*100)+'%';
}

// 选择面板
// 填充属性面板（针对某个 drawable d）
function fillProp(d){
  const empty=document.getElementById('propEmpty');
  const body=document.getElementById('propBody');
  empty.style.display='none'; body.style.display='block';
  document.getElementById('pType').value=d.type;
  const sel=document.getElementById('pLayer'); sel.innerHTML='';
  for (const nm in state.model.layers){ const o=document.createElement('option'); o.value=nm; o.textContent=nm; sel.appendChild(o);}
  sel.value=getG(d.source,8)||'0';
  // 线型
  const lt=document.getElementById('pLtype'); lt.innerHTML='';
  const ltOpts=['BYLAYER','BYBLOCK','CONTINUOUS'].concat(Object.keys(state.model.linetypes||{}));
  for (const v of ltOpts){ const o=document.createElement('option'); o.value=v; o.textContent=v; lt.appendChild(o); }
  const curLt=getG(d.source,6);
  lt.value=(curLt==null)?'BYLAYER':(curLt||'BYLAYER');
  let col=getG(d.source,62); if (col==null) col=0;
  document.getElementById('pColor').value=col;
  let meta=`句柄: ${getG(d.source,5)||'-'}`;
  if (d.circle) meta+=`<br>圆心: (${fmt(d.center[0])}, ${fmt(d.center[1])})<br>半径: ${fmt(d.radius)}`;
  else if (d.pts && d.pts.length){ meta+=`<br>点数: ${d.pts.length}`; }
  if (d.text!=null) meta+=`<br>内容: ${escapeHtml(d.text.slice(0,40))}`;
  if (state.selection.length>1) meta+=`<br><b style="color:#4a9eff">已选 ${state.selection.length} 个对象（改属性将批量应用）</b>`;
  document.getElementById('pMeta').innerHTML=meta;
}
function clearProp(){
  const e=document.getElementById('propEmpty'), b=document.getElementById('propBody');
  if (e) e.style.display='block'; if (b) b.style.display='none';
}
// 单选某个 drawable
function selectEntity(d){
  state.selected = selectTarget(d);
  state.selection = state.selected ? [state.selected] : [];
  if (!d){ clearProp(); state.selGrips=null; return; }
  state.selGrips = computeGrips(d);
  fillProp(d);
}
// 多选：list 为 source 实体数组
function setSelection(list){
  state.selection = list.filter(Boolean);
  state.selected = state.selection.length ? state.selection[state.selection.length-1] : null;
  const d = state.selected ? state.drawables.find(x=>x.source===state.selected) : null;
  if (!d){ clearProp(); state.selGrips=null; return; }
  state.selGrips = (state.selection.length===1) ? computeGrips(d) : null;
  fillProp(d);
}
// 清空选择（含框选矩形）
function clearSelection(){ state.selection=[]; state.selected=null; state.selGrips=null; state.selBox=null; clearProp(); }
function clearSelectionPanel(){ clearSelection(); }

document.getElementById('pLayer').addEventListener('change',e=>{
  if (!state.selection.length) return;
  const _mr=beginModify(state.selection);
  for (const ent of state.selection) setG(ent,8,e.target.value);
  endModify(_mr);
  render();
});
document.getElementById('pColor').addEventListener('change',e=>{
  if (!state.selection.length) return;
  let v=parseInt(e.target.value,10); if (isNaN(v)) return;
  const _mr=beginModify(state.selection);
  for (const ent of state.selection){
    if (v===0){ ent.groups = ent.groups.filter(g=>g[0]!==62); }
    else { setG(ent,62,v); }
  }
  endModify(_mr);
  render();
});
document.getElementById('pLtype').addEventListener('change',e=>{
  if (!state.selection.length) return;
  const v=e.target.value;
  const _mr=beginModify(state.selection);
  for (const ent of state.selection){
    if (v==='BYLAYER'){ ent.groups = ent.groups.filter(g=>g[0]!==6); }
    else { setG(ent,6,v); }
  }
  endModify(_mr);
  render();
});

// ---------- 编辑操作 ----------
function shiftEntGroups(ent, dx, dy){
  if (!ent || !ent.groups) return;
  for (const g of ent.groups){
    const c=g[0];
    if (c>=10 && c<=19) g[1]+=dx;
    else if (c>=20 && c<=29) g[1]+=dy;
    else if (c>=30 && c<=39) g[1]+=0; // z 不变
    else if (c>=110 && c<=119) g[1]+=dx;
    else if (c>=120 && c<=129) g[1]+=dy;
  }
}
function translateEnt(ent, dx, dy){
  if (ent.type==='TOLERANCE'){
    // 形位公差框格：11/21 组是延伸方向向量而非定位点，只平移 10/20
    for (const g of ent.groups){
      if (g[0]===10) g[1]+=dx;
      else if (g[0]===20) g[1]+=dy;
    }
  } else shiftEntGroups(ent, dx, dy);
  // 标注的实际几何来自匿名块，必须一起平移，否则移动后图形会「弹回去」
  // （每个匿名标注块只被一个 DIMENSION 引用，改动不会波及其他标注）
  if (ent.type === 'DIMENSION' && state.model && state.model.blocks){
    const blk = state.model.blocks[getG(ent,2)];
    if (blk) for (const be of blk) shiftEntGroups(be, dx, dy);
  }
}
// ---------- 修改：格式刷（特性匹配 / Match Properties）----------
function setBrushHint(msg){
  const hint=document.getElementById('hint');
  if (hint){ hint.textContent=msg; hint.style.display='block'; }
}
// 把源实体(src)的颜色(62)/线型(6)/图层(8) 应用到目标实体
function applyBrush(tgtEnt){
  const src=state.brush.src;
  if (!src || !tgtEnt || tgtEnt===src) return;
  const _mr=beginModify([tgtEnt]);
  // 图层（始终同步到目标）
  setG(tgtEnt,8,getG(src,8)||'0');
  // 颜色 62：源无显式色则清除（回到 BYLAYER），有则写入
  const sc=getG(src,62);
  tgtEnt.groups=tgtEnt.groups.filter(g=>g[0]!==62);
  if (sc!=null) setG(tgtEnt,62,sc);
  // 线型 6
  const sl=getG(src,6);
  tgtEnt.groups=tgtEnt.groups.filter(g=>g[0]!==6);
  if (sl!=null) setG(tgtEnt,6,sl);
  endModify(_mr);
  state.drawables=buildDrawables(state.model);
  selectEntity(state.drawables.find(x=>x.source===tgtEnt));
  setBrushHint('已应用格式到 '+tgtEnt.type+'　→　继续点击其他目标，或 Esc 退出');
  const cc=document.getElementById('stCount'); if (cc) cc.textContent=state.drawables.length;
}

// ---------- 修改：偏移（Offset）----------
// 点源对象 → 鼠标移动实时预览偏移侧/距离 → 点击生成等距副本（可连续换源/换距，Esc 退出）。
// LINE 法向平移；CIRCLE/ARC 半径增减；LWPOLYLINE/POLYLINE 尖角(miter)连接；
// SPLINE 控制点沿局部法向近似偏移；其余类型（文字/标注/块等）按光标方向平移副本兜底。
function setOffsetHint(msg){
  const h=document.getElementById('hint');
  if (h){ h.textContent=msg; h.style.display='block'; }
}
// 点到多段线的带符号距离：最近段左法向一侧为正
function _polySignedDist(pts, P, closed){
  let best=null;
  const n=pts.length, lim=closed?n:n-1;
  for (let i=0;i<lim;i++){
    const a=pts[i], b=pts[(i+1)%n];
    const L=Math.hypot(b[0]-a[0], b[1]-a[1]); if (L<1e-9) continue;
    const t=Math.max(0,Math.min(1,((P[0]-a[0])*(b[0]-a[0])+(P[1]-a[1])*(b[1]-a[1]))/(L*L)));
    const qx=a[0]+t*(b[0]-a[0]), qy=a[1]+t*(b[1]-a[1]);
    const d=Math.hypot(P[0]-qx, P[1]-qy);
    const nx=-(b[1]-a[1])/L, ny=(b[0]-a[0])/L;
    const s=(P[0]-qx)*nx+(P[1]-qy)*ny;
    if (!best || d<best.d) best={d, s:(s>=0?d:-d)};
  }
  return best? best.s : 0;
}
// 多段线偏移顶点：相邻偏移线段求交（miter）；近平行时用法向均值兜底
function _offsetPolyPts(pts, dist, closed){
  const n=pts.length, out=[];
  const segN=(a,b)=>{ const L=Math.hypot(b[0]-a[0],b[1]-a[1])||1e-9; return [-(b[1]-a[1])/L,(b[0]-a[0])/L]; };
  const segLine=(i)=>{ const a=pts[i], b=pts[(i+1)%n], [nx,ny]=segN(a,b);
    return {a:[a[0]+nx*dist,a[1]+ny*dist], b:[b[0]+nx*dist,b[1]+ny*dist]}; };
  const isect=(l1,l2)=>{ const d1=[l1.b[0]-l1.a[0],l1.b[1]-l1.a[1]], d2=[l2.b[0]-l2.a[0],l2.b[1]-l2.a[1]];
    const den=d1[0]*d2[1]-d1[1]*d2[0]; if (Math.abs(den)<1e-9) return null;
    const t=((l2.a[0]-l1.a[0])*d2[1]-(l2.a[1]-l1.a[1])*d2[0])/den;
    return [l1.a[0]+d1[0]*t, l1.a[1]+d1[1]*t]; };
  const avg=(i,s0,s1)=>{ let nx=s0[0]+s1[0], ny=s0[1]+s1[1]; const L=Math.hypot(nx,ny)||1;
    out.push([pts[i][0]+nx/L*dist, pts[i][1]+ny/L*dist]); };
  for (let i=0;i<n;i++){
    const prev=closed?(i-1+n)%n:i-1, next=closed?(i+1)%n:i+1;
    if (prev<0||next>=n){                       // 开放端点：沿所属段法向直接平移
      const j=prev<0?0:n-2, [nx,ny]=segN(pts[j],pts[j+1]);
      out.push([pts[i][0]+nx*dist, pts[i][1]+ny*dist]);
    } else {
      const p=isect(segLine(prev),segLine(i));
      if (p) out.push(p);
      else avg(i, segN(pts[prev],pts[i]), segN(pts[i],pts[next]));
    }
  }
  return out;
}
// 生成偏移副本实体；blocksForClone 供 ghost 预览用临时块表（防污染真实块表）。
// 返回 {ent, dist} 或 null（距离无效/类型不可偏移且无法兜底）。
function offsetBuildEnt(ent, P, blocksForClone, forcedDist){
  // forcedDist：键盘输入的距离（取绝对值）；偏移侧仍由光标位置 P 决定
  const t=ent.type;
  const cp=()=>cloneDimEntity(ent, blocksForClone);
  const applyForced=(d)=> forcedDist!=null && isFinite(forcedDist) ? (Math.sign(d)||1)*Math.abs(forcedDist) : d;
  if (t==='LINE'){
    const ax=getG(ent,10)||0, ay=getG(ent,20)||0, bx=getG(ent,11)||0, by=getG(ent,21)||0;
    const L=Math.hypot(bx-ax,by-ay); if (L<1e-9) return null;
    let dist=(P[0]-ax)*(-(by-ay)/L)+(P[1]-ay)*((bx-ax)/L);
    dist=applyForced(dist);
    if (Math.abs(dist)<1e-9) return null;
    const c=cp(), nx=-(by-ay)/L, ny=(bx-ax)/L;
    setG(c,10,ax+nx*dist); setG(c,20,ay+ny*dist); setG(c,11,bx+nx*dist); setG(c,21,by+ny*dist);
    return {ent:c, dist};
  }
  if (t==='CIRCLE'||t==='ARC'){
    const cx=getG(ent,10)||0, cy=getG(ent,20)||0, r=getG(ent,40)||0;
    let dist=Math.hypot(P[0]-cx,P[1]-cy)-r;
    dist=applyForced(dist);
    if (r+dist<=1e-4) return null;              // 半径不能缩为 0/负
    const c=cp(); setG(c,40,r+dist);
    return {ent:c, dist};
  }
  if (t==='LWPOLYLINE'||t==='POLYLINE'){
    const pts=collectVertices(ent); if (pts.length<2) return null;
    const closed=!!((getG(ent,70)||0)&1);
    let dist=_polySignedDist(pts,P,closed); dist=applyForced(dist); if (Math.abs(dist)<1e-9) return null;
    const npts=_offsetPolyPts(pts,dist,closed);
    const c=cp();
    const bulges=[]; for (const g of c.groups) if (g[0]===42) bulges.push(g[1]);
    c.groups=c.groups.filter(g=>g[0]!==10&&g[0]!==20&&g[0]!==42);
    const add=[];
    for (let i=0;i<npts.length;i++){
      add.push([10,+npts[i][0].toFixed(6)],[20,+npts[i][1].toFixed(6)]);
      if (bulges[i]!=null) add.push([42,bulges[i]]);
    }
    c.groups=c.groups.concat(add);
    return {ent:c, dist};
  }
  if (t==='SPLINE'){
    const idx=[]; for (let k=0;k<ent.groups.length;k++) if (ent.groups[k][0]===10) idx.push(k);
    if (idx.length<2) return null;
    const pts=idx.map(k=>[ent.groups[k][1],(ent.groups[k+1]&&ent.groups[k+1][0]===20)?ent.groups[k+1][1]:0]);
    let dist=_polySignedDist(pts,P,false); dist=applyForced(dist); if (Math.abs(dist)<1e-9) return null;
    const npts=_offsetPolyPts(pts,dist,false);
    const c=cp();
    for (let i=0;i<idx.length;i++){
      c.groups[idx[i]][1]=+npts[i][0].toFixed(6);
      if (c.groups[idx[i]+1]&&c.groups[idx[i]+1][0]===20) c.groups[idx[i]+1][1]=+npts[i][1].toFixed(6);
    }
    return {ent:c, dist};
  }
  // 兜底：文字/标注/块/点等 —— 按光标方向平移一份副本
  const d0=state.drawables.find(x=>x.source===ent);
  if (!d0) return null;
  const bb=entBBox(d0);
  const cx=(bb[0]+bb[2])/2, cy=(bb[1]+bb[3])/2;
  const dx=P[0]-cx, dy=P[1]-cy, L=Math.hypot(dx,dy);
  if (L<1e-9) return null;
  const useD = (forcedDist!=null && isFinite(forcedDist)) ? Math.abs(forcedDist) : L;
  const c=cp(); translateEnt(c, dx/L*useD, dy/L*useD);
  return {ent:c, dist:useD};
}
// 当前光标处的偏移 ghost（预览用，克隆写入临时块表防污染）；键入距离时锁定距离、光标只定侧。
// 多源：对 state.offset.ents 里每个对象各自求偏移（各自按光标定侧），返回数组。
function offsetGhost(){
  const o=state.offset; if (!o || !o.ents || !o.ents.length) return null;
  let forced=null;
  if (o.typed){ const v=parseFloat(o.typed); if (isFinite(v) && v>0) forced=v; }
  const gb={}; const out=[];
  const tmpModel=Object.assign({}, state.model, {blocks:Object.assign({}, state.model.blocks, gb)});
  for (const ent of o.ents){
    const src=state.drawables.find(x=>x.source===ent); if (!src) continue;
    const r=offsetBuildEnt(ent, state.cursor, gb, forced);
    if (!r) continue;
    const d=makeDrawable(r.ent, src.layer, tmpModel);
    if (d) out.push({ent:r.ent, drawable:d, dist:r.dist});
  }
  return out.length ? out : null;
}
// 应用偏移：批量对 ents 生成副本（一次撤销）；键入距离时用键入值，偏移侧由光标决定
function commitOffset(){
  const o=state.offset;
  if (!o.ents || !o.ents.length){ setOffsetHint('⇉ 偏移：请先点击对象（或框选后点 ⇉ 偏移）'); render(); return; }
  let forced=null;
  if (o.typed){ const v=parseFloat(o.typed); if (isFinite(v) && v>0) forced=v; }
  const _bk=snapBlockKeys();               // 偏移 DIMENSION 会克隆匿名块，需纳入撤销
  const results=[];
  for (const ent of o.ents){
    const r=offsetBuildEnt(ent, state.cursor, undefined, forced);
    if (r) results.push(r);
  }
  if (!results.length){ setOffsetHint('偏移失败：距离无效（需为正数，圆/弧半径不能缩为 0）'); render(); return; }
  const added=[];
  for (const r of results){ state.model.entities.push(r.ent); added.push(r.ent); }
  recAdd(added, _bk);
  state.drawables=buildDrawables(state.model);
  setSelection(added);
  computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  state.offset.ents=added;                       // 新副本成为新源，可继续偏移
  state.offset.typed='';
  const n=added.length, dist=Math.abs(results[0].dist);
  const nFail=o.ents.length-results.length;
  setOffsetHint('已偏移 '+n+' 个对象（距离 '+dist.toFixed(2)+'）　→　点击对象增/减源，点空白或 Enter 再偏移；Esc 退出'+(nFail?'，'+nFail+' 个对象无法偏移':''));
}

// ---------- 修改：列阵（矩形阵列）----------
// 把选中对象按 行数×列数 批量克隆；行距向右为正/上为正，负值反向；标注经 cloneDimEntity 独立块。
function startArray(){
  const hint=document.getElementById('hint');
  if (!state.selection.length){
    if (hint){ hint.textContent='▦ 列阵：请先选中对象（单击 / 框选 / Shift+点击 多选）'; hint.style.display='block'; }
    return;
  }
  const draws=state.selection.map(e=>findDrawableForEntity(e)).filter(Boolean);
  const bb=bboxOfDraws(draws);
  const w=Math.max(bb[2]-bb[0], 5), hh=Math.max(bb[3]-bb[1], 5);
  showModal('▦ 列阵（矩形阵列）',
    `<div style="display:grid;grid-template-columns:auto 90px auto 90px;gap:8px 10px;align-items:center;font-size:13px">
      <label>行数</label><input id="arRows" type="number" min="1" max="50" value="2">
      <label>列数</label><input id="arCols" type="number" min="1" max="50" value="2">
      <label>行距（向上为正）</label><input id="arRG" type="number" step="any" value="${+hh.toFixed(2)}">
      <label>列距（向右为正）</label><input id="arCG" type="number" step="any" value="${+w.toFixed(2)}">
    </div>
    <p style="font-size:12px;color:#888;margin:10px 0 0">选中 ${state.selection.length} 个对象，将生成 ${state.selection.length}×(行数×列数−1) 个副本；行距/列距为相邻副本间距，负值向反方向阵列。</p>
    <div style="margin-top:14px;text-align:right">
      <button class="tb" id="arOk"><b>确定</b></button>
      <button class="tb" id="arCancel">取消</button>
    </div>`);
  document.getElementById('arOk').onclick=applyArray;
  document.getElementById('arCancel').onclick=()=>document.getElementById('modal').classList.remove('show');
  // 键盘输入支持：自动聚焦行数框，任意输入框内 Enter = 确定
  const first=document.getElementById('arRows');
  if (first){ first.focus(); first.select(); }
  document.getElementById('mBody').onkeydown=(e)=>{
    if (e.key==='Enter' && e.target.tagName==='INPUT'){ e.preventDefault(); applyArray(); }
  };
}
function applyArray(){
  const rows=Math.round(+document.getElementById('arRows').value)||1;
  const cols=Math.round(+document.getElementById('arCols').value)||1;
  const rg=+document.getElementById('arRG').value, cg=+document.getElementById('arCG').value;
  if (rows<1||cols<1||(rows>1&&!rg)||(cols>1&&!cg)||(rows>1&&!isFinite(rg))||(cols>1&&!isFinite(cg))){
    alert('行数/列数需 ≥1，且多行多列时行距/列距不能为 0'); return;
  }
  const srcs=state.selection.slice();
  if (rows*cols*srcs.length>2000){ alert('副本总量过大（上限 2000），请减小行×列或减少选中对象'); return; }
  const _bk=snapBlockKeys();
  const news=[];
  for (let r=0;r<rows;r++) for (let c=0;c<cols;c++){
    if (!r && !c) continue;                     // 原位不复制
    for (const e of srcs){
      const cl=cloneDimEntity(e);               // 真实块表：标注不共享原匿名块
      translateEnt(cl, c*cg, r*rg);
      state.model.entities.push(cl); news.push(cl);
    }
  }
  recAdd(news, _bk);
  state.drawables=buildDrawables(state.model);
  setSelection(news); computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  document.getElementById('modal').classList.remove('show');
  const hint=document.getElementById('hint');
  if (hint){ hint.textContent='▦ 列阵完成：新增 '+news.length+' 个副本（Ctrl+Z 可撤销）'; hint.style.display='block'; }
}

// ---------- 修改：旋转（Rotate）----------
// 把实体绕基点 (cx,cy) 旋转 angRad 弧度（世界坐标，正=逆时针）。
// 位置点对(10-16/20-26)绕基点旋转；方向向量（ELLIPSE/TOLERANCE/MTEXT 的 11/21）绕原点旋转；
// 角度组（ARC 50/51、TEXT/INSERT/MTEXT/DIMENSION 50）按类型累加。
// DIMENSION 同时旋转其匿名块内容（块内容坐标即 WCS）。
function rotateEnt(ent, cx, cy, angRad, blocks){
  const t=ent.type;
  const cos=Math.cos(angRad), sin=Math.sin(angRad), deg=angRad*180/Math.PI;
  const isVecType = (t==='ELLIPSE'||t==='TOLERANCE'||t==='MTEXT'); // 11/21 是方向向量
  const rotP=(x,y,aboutOrigin)=>{
    const ox=aboutOrigin?0:cx, oy=aboutOrigin?0:cy;
    const dx=x-ox, dy=y-oy;
    return [ox+dx*cos-dy*sin, oy+dx*sin+dy*cos];
  };
  const pend={};                                   // x组码 -> 组下标，等 y 组码到位后成对旋转
  for (let i=0;i<ent.groups.length;i++){
    const g=ent.groups[i], c=g[0];
    if (c>=10 && c<=16){
      if (isVecType && c===11) continue;           // 向量类型：跳过位置处理，下面单独转
      pend[c]=i;
    } else if (c>=20 && c<=26 && pend[c-10]!=null){
      const xi=pend[c-10]; delete pend[c-10];
      const x=+ent.groups[xi][1]||0, y=+g[1]||0;
      const [nx,ny]=rotP(x,y,false);
      ent.groups[xi][1]=nx; g[1]=ny;
    } else if (isVecType && c===21){
      const xi=ent.groups.findIndex(q=>q[0]===11);
      if (xi>=0){
        const x=+ent.groups[xi][1]||0, y=+g[1]||0;
        const [nx,ny]=rotP(x,y,true);              // 向量绕原点旋转
        ent.groups[xi][1]=nx; g[1]=ny;
      }
    }
  }
  // 角度组
  if (t==='ARC'){
    for (const g of ent.groups){ if (g[0]===50||g[0]===51) g[1]+=deg; }
  } else if (t==='TEXT'||t==='INSERT'){
    let has=false;
    for (const g of ent.groups) if (g[0]===50){ g[1]+=deg; has=true; }
    if (!has) ent.groups.push([50,+deg.toFixed(6)]);
  } else if (t==='MTEXT'){
    const hasVec = ent.groups.some(g=>g[0]===11);
    if (hasVec){ ent.groups=ent.groups.filter(g=>g[0]!==50); }   // 方向向量已旋转，去掉角度组防双重旋转
    else {
      let has=false;
      for (const g of ent.groups) if (g[0]===50){ g[1]+=deg; has=true; }
      if (!has) ent.groups.push([50,+deg.toFixed(6)]);
    }
  } else if (t==='DIMENSION'){
    for (const g of ent.groups) if (g[0]===50) g[1]+=deg;        // 旋转标注的尺寸线角（仅显式组存在时）
    // 匿名块内容一起旋转：ghost 克隆块在临时表（优先），真实提交用 model.blocks
    const blkMap = blocks || (state.model && state.model.blocks);
    const blk = blkMap && blkMap[getG(ent,2)];
    if (blk) for (const be of blk) rotateEnt(be, cx, cy, angRad, blkMap);
  }
}
// 旋转 ghost：克隆选中实体（标注克隆进临时块表防污染）→ 旋转 → 临时模型重建 drawables
function rotateGhost(){
  const R=state.rotate;
  if (!R || !R.base || !state.selection.length) return null;
  let ang;
  if (R.typed){
    const v=parseFloat(R.typed);
    if (!isFinite(v)) return null;
    ang=v*Math.PI/180;                            // 键入角度：锁定预览
  } else {
    ang=Math.atan2(state.cursor[1]-R.base[1], state.cursor[0]-R.base[0]);
  }
  R.mouseAng=ang;
  const gb={};
  const clones=state.selection.map(e=>cloneDimEntity(e,gb));
  for (const c of clones) rotateEnt(c, R.base[0], R.base[1], ang, gb);
  const tmpModel=Object.assign({}, state.model, {entities:clones, blocks:Object.assign({}, state.model.blocks, gb)});
  return buildDrawables(tmpModel);
}
// 应用旋转：键入角度优先，否则用当前鼠标角；整体一次撤销
function commitRotate(){
  const R=state.rotate;
  if (!R || !R.base || !state.selection.length) return;
  let angDeg;
  if (R.typed!=null && R.typed!==''){
    angDeg=parseFloat(R.typed);
    if (!isFinite(angDeg)){ setOffsetHint('角度无效：请输入数字（正=逆时针，负=顺时针，单位 °）'); return; }
  } else {
    angDeg=(R.mouseAng||0)*180/Math.PI;
  }
  const _mr=beginModify(state.selection);
  const ang=angDeg*Math.PI/180;
  for (const e of state.selection) rotateEnt(e, R.base[0], R.base[1], ang);
  endModify(_mr);
  state.drawables=buildDrawables(state.model);
  setSelection(state.selection.slice());
  computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  state.rotate={base:null,typed:'',mouseAng:0};
  setOffsetHint('已旋转 '+angDeg.toFixed(2)+'°　→　继续：再点基点旋转同一批对象，或 Esc 退出');
}

function deleteSelected(){
  if (!state.selection.length) return;
  if (!doDelete(state.selection)) return;
  state.drawables=buildDrawables(state.model);
  clearSelection(); computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
}

function addLine(p1,p2,layer){
  const g=[[0,'LINE'],[8,layer||state.activeLayer],[10,p1[0]],[20,p1[1]],[30,0],[11,p2[0]],[21,p2[1]],[31,0]];
  const ent={type:'LINE',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  selectEntity(state.drawables.find(x=>x.source===ent));
}
function addCircle(c,r,layer){
  const g=[[0,'CIRCLE'],[8,layer||state.activeLayer],[10,c[0]],[20,c[1]],[30,0],[40,r]];
  const ent={type:'CIRCLE',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  selectEntity(state.drawables.find(x=>x.source===ent));
}
function addText(p,txt,layer){
  const g=[[0,'TEXT'],[8,layer||state.activeLayer],[10,p[0]],[20,p[1]],[30,0],[40,10],[1,txt],[50,0],[7,'STANDARD']];
  const ent={type:'TEXT',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
  selectEntity(state.drawables.find(x=>x.source===ent));
}

// ---------- 导出 DXF ----------
function exportDXF(){
  if (!state.model){ showModal('未打开文件','请先打开一个 DXF 文件。'); return; }
  const m=state.model;
  let out='';
  const w=(code,val)=>{ out += code+'\n'+fmt(val)+'\n'; };
  out += '0\nSECTION\n2\nHEADER\n';
  out += '9\n$ACADVER\n3\nAC1015\n';
  const b=state.bounds;
  out += '9\n$INSBASE\n10\n0\n20\n0\n30\n0\n';
  out += `9\n$EXTMIN\n10\n${fmt(b.minx)}\n20\n${fmt(b.miny)}\n30\n0\n`;
  out += `9\n$EXTMAX\n10\n${fmt(b.maxx)}\n20\n${fmt(b.maxy)}\n30\n0\n`;
  out += '0\nENDSEC\n';
  // TABLES / LTYPE + LAYER
  out += '0\nSECTION\n2\nTABLES\n';
  // LTYPE 表：把解析时收集的线型定义写回，否则引用 HIDDEN 等线型的实体在其它 CAD 里丢线型
  const ltNames = Object.keys(m.linetypes||{});
  out += '0\nTABLE\n2\nLTYPE\n70\n'+(ltNames.length+1)+'\n';
  out += '0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0\n';
  for (const nm of ltNames){
    const lt=m.linetypes[nm];
    out += '0\nLTYPE\n2\n'+nm+'\n70\n0\n3\n\n72\n65\n73\n'+lt.pat.length+'\n40\n'+fmt(lt.total)+'\n';
    for (const seg of lt.pat) out += '49\n'+fmt(seg)+'\n74\n0\n';
  }
  out += '0\nENDTAB\n';
  out += '0\nTABLE\n2\nLAYER\n70\n'+(Object.keys(m.layers).length)+'\n';
  for (const nm in m.layers){
    const L=m.layers[nm];
    out += '0\nLAYER\n';
    out += '2\n'+nm+'\n';
    out += '70\n'+(L.flags||0)+'\n';
    out += '62\n'+(L.color!=null?L.color:7)+'\n';
    out += '6\n'+(L.linetype||'CONTINUOUS')+'\n';
  }
  out += '0\nENDTAB\n0\nENDSEC\n';
  // BLOCKS
  out += '0\nSECTION\n2\nBLOCKS\n';
  for (const bn in m.blocks){
    const bp=(m.blockBase&&m.blockBase[bn])||[0,0,0];
    out += '0\nBLOCK\n2\n'+bn+'\n70\n0\n10\n'+fmt(bp[0])+'\n20\n'+fmt(bp[1])+'\n30\n'+fmt(bp[2])+'\n';
    for (const be of m.blocks[bn]) for (const g of be.groups) w(g[0],g[1]);
    out += '0\nENDBLK\n';
  }
  out += '0\nENDSEC\n';
  // ENTITIES
  out += '0\nSECTION\n2\nENTITIES\n';
  for (const ent of m.entities) for (const g of ent.groups) w(g[0],g[1]);
  out += '0\nENDSEC\n0\nEOF\n';

  const blob=new Blob([out],{type:'application/dxf'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=state.fileName.replace(/\.[^.]+$/,'')+'_edited.dxf';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}

// ================= V2 新增：绘图 / 修改 / 注释 =================
function isDrawTool(t){ return ['addLine','addRect','addCircle','addArc','addPoly','addText','addDim','addDimH','addDimV','addDimR','addDimDia','addDimAng','addLeader'].includes(t); }
function norm2pi(a){ a = a % (Math.PI*2); if (a<0) a += Math.PI*2; return a; }
function findNthGroup(ent, code, n){
  let c=0;
  for (let i=0;i<ent.groups.length;i++){ if (ent.groups[i][0]===code){ if (c===n) return i; c++; } }
  return -1;
}

// ---------- 撤销 / 重做（命令模式）----------
// 不再整模 JSON 快照：每条命令只记录当次操作涉及的实体（引用 / 局部前后像），
// 内存占用与「本次操作触及的实体数」成正比，而非全图实体数 × 撤销深度。
function cmdPush(cmd){
  if (!state.model) return;
  state.undoStack.push(cmd);
  while (state.undoStack.length>100) state.undoStack.shift();
  state.redoStack.length=0;
  updateUndoButtons();
}
function snapBlockKeys(){ return new Set(Object.keys(state.model.blocks)); }
// 修改类：beginModify(ents) 取前像 → 业务代码就地修改 → endModify 取后像、入栈。
// DIMENSION 的匿名块几何会被 translateEnt/rotateEnt 连带修改，必须一并纳入。
function _touchedEnts(ents){
  const out=[];
  for (const e of ents){
    if (!e || !e.groups) continue;
    out.push(e);
    if (e.type==='DIMENSION' && state.model && state.model.blocks){
      const blk=state.model.blocks[getG(e,2)];
      if (blk) for (const be of blk) out.push(be);
    }
  }
  return out;
}
function _deepGroups(e){ return JSON.parse(JSON.stringify(e.groups)); }
function beginModify(ents){ return _touchedEnts(ents).map(e=>({e, before:_deepGroups(e)})); }
function endModify(recs){
  if (!recs || !recs.length) return;
  let dirty=false;
  for (const r of recs){
    r.after=_deepGroups(r.e);
    if (!dirty && JSON.stringify(r.before)!==JSON.stringify(r.after)) dirty=true;
  }
  if (!dirty) return;                    // 实际未改动（旋转 0°、拖回原位等），不留空命令
  cmdPush({
    undo(){ for (const r of recs) r.e.groups=JSON.parse(JSON.stringify(r.before)); },
    redo(){ for (const r of recs) r.e.groups=JSON.parse(JSON.stringify(r.after)); },
  });
}
// 新增类：ents 已追加到 entities 末尾。blocksBefore=操作前块名快照（捕获期间新建的
// 匿名 *Dxx 块，如粘贴/阵列/偏移克隆标注时）；extraBlocks 可直传已知新块名（addDim/finishDim）。
function recAdd(ents, blocksBefore, extraBlocks){
  const list=(ents||[]).filter(Boolean);
  if (!list.length) return;
  const idx0=state.model.entities.length-list.length;
  const names=extraBlocks? extraBlocks.slice():[];
  if (blocksBefore) for (const k in state.model.blocks) if (!blocksBefore.has(k) && names.indexOf(k)<0) names.push(k);
  const blkData={}; for (const k of names) blkData[k]=state.model.blocks[k];
  cmdPush({
    undo(){
      for (const e of list){ const i=state.model.entities.indexOf(e); if (i>=0) state.model.entities.splice(i,1); }
      for (const k of names) delete state.model.blocks[k];
    },
    redo(){
      for (const k of names) state.model.blocks[k]=blkData[k];
      const at=Math.min(Math.max(idx0,0), state.model.entities.length);
      for (let i=0;i<list.length;i++) state.model.entities.splice(at+i,0,list[i]);
    },
  });
}
// 删除类：记录 (实体,原索引) 并执行删除；undo 按原索引升序插回精确复原顺序，redo 按引用再删
function doDelete(ents){
  const recs=[];
  for (const e of ents){ const i=state.model.entities.indexOf(e); if (i>=0) recs.push({e, idx:i}); }
  if (!recs.length) return false;
  recs.sort((a,b)=>b.idx-a.idx);
  for (const r of recs) state.model.entities.splice(r.idx,1);
  recs.sort((a,b)=>a.idx-b.idx);
  cmdPush({
    undo(){ for (const r of recs){ const at=Math.min(r.idx,state.model.entities.length); state.model.entities.splice(at,0,r.e); } },
    redo(){ for (const r of recs){ const i=state.model.entities.indexOf(r.e); if (i>=0) state.model.entities.splice(i,1); } },
  });
  return true;
}
// 拖拽手势可能被打断（双指缩放 / Esc），统一在 state.drag 置空前收尾
function flushDragUndo(){
  if (state.drag && state.drag._mr){ endModify(state.drag._mr); state.drag._mr=null; }
}
function afterUndoRedo(){
  state.drawables=buildDrawables(state.model);
  computeBounds(); clearSelection(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
}
function undo(){
  if (!state.undoStack.length) return;
  const cmd=state.undoStack.pop();
  cmd.undo();
  state.redoStack.push(cmd);
  afterUndoRedo(); updateUndoButtons();
}
function redo(){
  if (!state.redoStack.length) return;
  const cmd=state.redoStack.pop();
  cmd.redo();
  state.undoStack.push(cmd);
  afterUndoRedo(); updateUndoButtons();
}
function updateUndoButtons(){
  const u=document.getElementById('btnUndo'), r=document.getElementById('btnRedo');
  if (u) u.style.opacity = state.undoStack.length? '1':'0.4';
  if (r) r.style.opacity = state.redoStack.length? '1':'0.4';
}

// ---------- 夹点（顶点/圆心/半径）----------
function computeGrips(d){
  if (!d || d.sub) return null;          // 标注容器整体移动，不做夹点
  const g=[];
  if (d.type==='LINE' && d.pts && d.pts.length>=2){
    g.push({wx:d.pts[0][0],wy:d.pts[0][1],kind:'v',idx:0});
    g.push({wx:d.pts[1][0],wy:d.pts[1][1],kind:'v',idx:1});
  } else if (d.type==='LWPOLYLINE' && d.pts){
    d.pts.forEach((p,i)=> g.push({wx:p[0],wy:p[1],kind:'v',idx:i}));
  } else if (d.circle || d.arc){
    g.push({wx:d.center[0],wy:d.center[1],kind:'c'});
    g.push({wx:d.center[0]+d.radius,wy:d.center[1],kind:'r'});
  } else if (d.pts && d.pts.length){
    g.push({wx:d.pts[0][0],wy:d.pts[0][1],kind:'m'});
  }
  return g.length?g:null;
}
function hitGrip(wx,wy){
  if (!state.selGrips) return null;
  const tol=6/state.view.scale;
  for (const g of state.selGrips){ if (Math.hypot(wx-g.wx,wy-g.wy)<=tol) return g; }
  return null;
}
function applyGrip(ent, grip, wx, wy){
  if (grip.kind==='v'){
    if (ent.type==='LINE'){
      if (grip.idx===0){ setG(ent,10,wx); setG(ent,20,wy); }
      else { setG(ent,11,wx); setG(ent,21,wy); }
    } else if (ent.type==='LWPOLYLINE'){
      const pos=findNthGroup(ent,10,grip.idx);
      if (pos>=0){ ent.groups[pos][1]=wx; if (ent.groups[pos+1]&&ent.groups[pos+1][0]===20) ent.groups[pos+1][1]=wy; }
    }
  } else if (grip.kind==='c'){
    setG(ent,10,wx); setG(ent,20,wy);
  } else if (grip.kind==='r'){
    const cx=getG(ent,10)||0, cy=getG(ent,20)||0;
    setG(ent,40, Math.max(1e-4, Math.hypot(wx-cx, wy-cy)));
  }
}
function drawGrips(){
  if (state.tool!=='select' || !state.selGrips) return;
  ctx.save(); ctx.setLineDash([]);
  for (const g of state.selGrips){
    const s=W2S(g.wx,g.wy);
    ctx.fillStyle='#1a1d23'; ctx.strokeStyle='#4a9eff'; ctx.lineWidth=1.5;
    ctx.beginPath(); ctx.rect(s[0]-4,s[1]-4,8,8); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

// ---------- 绘图几何辅助 ----------
function lineGroups(a,b,layer){
  return [[0,'LINE'],[8,layer],[10,a[0]],[20,a[1]],[30,0],[11,b[0]],[21,b[1]],[31,0]];
}
function arrowSolidGroups(tip, ang, s, layer){
  // 闭式实心箭头：长 s（=DIMASZ，缺省同文字高），宽 = s/3（GB/ISO 标准）
  const ha=0.1674;   // 半角 atan(1/6)
  const c1=[tip[0]-s*Math.cos(ang-ha), tip[1]-s*Math.sin(ang-ha)];
  const c2=[tip[0]-s*Math.cos(ang+ha), tip[1]-s*Math.sin(ang+ha)];
  return [[0,'SOLID'],[8,layer],
    [10,tip[0]],[20,tip[1]],[30,0],
    [11,c1[0]],[21,c1[1]],[31,0],
    [12,c2[0]],[22,c2[1]],[32,0],
    [13,c2[0]],[23,c2[1]],[33,0]];
}
function mtextGroups(p, txt, rotDeg, h, layer){
  return [[0,'MTEXT'],[8,layer],[10,p[0]],[20,p[1]],[30,0],[40,h],[71,5],
          [1,txt],[50,rotDeg],[7,'STANDARD'],[210,0],[220,0],[230,1]];
}

// ---------- 新绘图：矩形 / 多段线 / 圆弧 ----------
function addRect(p1,p2){
  const pts=[[p1[0],p1[1]],[p2[0],p1[1]],[p2[0],p2[1]],[p1[0],p2[1]]];
  const layer=state.activeLayer;
  const g=[[0,'LWPOLYLINE'],[8,layer],[90,4],[70,1]];
  for (const p of pts) g.push([10,p[0]],[20,p[1]]);
  const ent={type:'LWPOLYLINE',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===ent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}
function addPoly(pts){
  if (pts.length<2) return;
  const layer=state.activeLayer;
  const g=[[0,'LWPOLYLINE'],[8,layer],[90,pts.length],[70,0]];
  for (const p of pts) g.push([10,p[0]],[20,p[1]]);
  const ent={type:'LWPOLYLINE',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===ent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}
function addArc(c,s,e){
  const r=Math.hypot(s[0]-c[0], s[1]-c[1]);
  if (r<1e-6){ showModal('无法画圆弧','圆心与起点重合。'); return; }
  const a1=Math.atan2(s[1]-c[1], s[0]-c[0]);
  const a2=Math.atan2(e[1]-c[1], e[0]-c[0]);
  let a0,a3;
  if (norm2pi(a2-a1) <= Math.PI){ a0=a1; a3=a2; } else { a0=a2; a3=a1; }
  const layer=state.activeLayer;
  const g=[[0,'ARC'],[8,layer],[10,c[0]],[20,c[1]],[30,0],[40,r],
          [50,a0*180/Math.PI],[51,a3*180/Math.PI]];
  const ent={type:'ARC',groups:g};
  state.model.entities.push(ent);
  recAdd([ent]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===ent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}

// ---------- 新注释：对齐标注 ----------
// GB/ISO 标准文字定位：水平→尺寸线上方；垂直→线左侧、字头朝左（从右读）；
// 对齐→沿可读方向（±180° 归一）的逆时针法线偏移 = 「线上方/左侧」
function dimTextPos(mid, rotDeg, txtH){
  let rot=rotDeg;
  while(rot>90) rot-=180;
  while(rot<=-90) rot+=180;
  const rr=rot*Math.PI/180;
  const noff=[-Math.sin(rr), Math.cos(rr)];
  const gap=txtH*0.75;
  return {rot, pos:[mid[0]+noff[0]*gap, mid[1]+noff[1]*gap]};
}
// 延伸线：起点离测量点留空（DIMEXO），并超出尺寸线一小段（DIMEXE）
function extLineGroups(p, A, layer, txtH){
  const dx=A[0]-p[0], dy=A[1]-p[1]; const L=Math.hypot(dx,dy)||1;
  const exo=Math.min(txtH*0.64, L*0.3), exe=txtH*0.4;
  return lineGroups([p[0]+dx/L*exo, p[1]+dy/L*exo], [A[0]+dx/L*exe, A[1]+dy/L*exe], layer);
}
// 箭头长度 = DIMASZ × DIMSCALE（缺省同文字高）
function dimAsz(txtH){
  const _ds = state.model.dimscale || 1;
  return ((state.model && state.model.dimasz) || txtH || 2.5) * _ds;
}

function addDim(p1,p2,p3){
  const dx=p2[0]-p1[0], dy=p2[1]-p1[1];
  const L=Math.hypot(dx,dy); if (L<1e-6) return;
  const dir=[dx/L, dy/L];
  const n=[-dir[1], dir[0]];
  const off=(p3[0]-p1[0])*n[0] + (p3[1]-p1[1])*n[1];      // 尺寸线偏移（带符号）
  const A=[p1[0]+n[0]*off, p1[1]+n[1]*off];
  const B=[p2[0]+n[0]*off, p2[1]+n[1]*off];
  const mid=[(A[0]+B[0])/2, (A[1]+B[1])/2];
  const ang=Math.atan2(dir[1], dir[0]);                   // 尺寸线世界角
  const _ds = state.model.dimscale || 1;
  const txtH=(state.model && state.model.dimtxt)? (state.model.dimtxt * _ds) : 2.5;
  const s=dimAsz(txtH);
  const rotDeg=ang*180/Math.PI;
  const tp=dimTextPos(mid, rotDeg, txtH);
  const blk='*D'+(++state._dimSeq);
  const layer=state.activeLayer;
  const ents=[
    {type:'LINE',  groups: extLineGroups(p1,A,layer,txtH)},
    {type:'LINE',  groups: extLineGroups(p2,B,layer,txtH)},
    {type:'LINE',  groups: lineGroups(A,B,layer)},
    {type:'SOLID', groups: arrowSolidGroups(A, ang, s, layer)},
    {type:'SOLID', groups: arrowSolidGroups(B, ang+Math.PI, s, layer)},
    {type:'MTEXT', groups: mtextGroups(tp.pos, fmt(L), tp.rot, txtH, layer)}
  ];
  state.model.blocks[blk]=ents;
  const dim=[[0,'DIMENSION'],[8,layer],[2,blk],[70,1],[1,'<>'],
    [13,p1[0]],[23,p1[1]],[33,0],
    [14,p2[0]],[24,p2[1]],[34,0],
    [10,A[0]],[20,A[1]],[30,0],
    [11,mid[0]],[21,mid[1]],[31,0],
    [50,rotDeg],
    [100,'AcDbEntity'],[100,'AcDbDimension'],[100,'AcDbAlignedDimension']];
  const ent={type:'DIMENSION',groups:dim};
  state.model.entities.push(ent);
  recAdd([ent], null, [blk]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===ent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}

// ---------- 尺寸标注：水平/垂直/半径/直径/角度（对齐见上方 addDim） ----------
function dimTool(){ const m={addDim:'aligned',addDimH:'h',addDimV:'v',addDimR:'r',addDimDia:'dia',addDimAng:'ang'}; return m[state.tool]||null; }
function dimNeed(k){ return k==='ang'?4:3; }

// 通用线性尺寸块（延伸线 p1→A、p2→B，尺寸线 A→B，两端箭头，中部文字）
function buildDimBlock(p1,p2,A,B,measure,rotOverride){
  const dx=B[0]-A[0], dy=B[1]-A[1]; const L=Math.hypot(dx,dy)||1; const dir=[dx/L,dy/L]; const ang=Math.atan2(dir[1],dir[0]);
  const txtH=(state.model&&state.model.dimtxt)?state.model.dimtxt:2.5; const s=dimAsz(txtH);
  const mid=[(A[0]+B[0])/2,(A[1]+B[1])/2];
  const rot=(rotOverride!=null)?rotOverride:ang*180/Math.PI;
  const tp=dimTextPos(mid, rot, txtH);
  const blk='*D'+(++state._dimSeq); const layer=state.activeLayer;
  const ents=[
    {type:'LINE', groups: extLineGroups(p1,A,layer,txtH)},
    {type:'LINE', groups: extLineGroups(p2,B,layer,txtH)},
    {type:'LINE', groups: lineGroups(A,B,layer)},
    {type:'SOLID',groups: arrowSolidGroups(A, ang, s, layer)},
    {type:'SOLID',groups: arrowSolidGroups(B, ang+Math.PI, s, layer)},
    {type:'MTEXT',groups: mtextGroups(tp.pos, fmt(measure), tp.rot, txtH, layer)}
  ];
  return {blk, ents, A, B, mid, ang, rot};
}
function makeDimEnt(blk,p1,p2,typeName,type70,extra,A,mid,rot){
  const g=[[0,'DIMENSION'],[8,state.activeLayer],[2,blk],[70,type70],[1,'<>'],
    [13,p1[0]],[23,p1[1]],[33,0],
    [14,p2[0]],[24,p2[1]],[34,0],
    [10,A[0]],[20,A[1]],[30,0],
    [11,mid[0]],[21,mid[1]],[31,0],
    [50,rot]];
  if (extra) for (const e of extra) g.push(e);
  g.push([100,'AcDbEntity'],[100,'AcDbDimension'],[100,typeName]);
  return {type:'DIMENSION',groups:g};
}
function finishDim(blk, ents, ent){
  state.model.blocks[blk]=ents;
  state.model.entities.push(ent);
  recAdd([ent], null, [blk]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===ent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}

function createDimAndAdd(kind, P){
  if (kind==='aligned'){ addDim(P[0],P[1],P[2]); return; }
  const txtH=(state.model&&state.model.dimtxt)?state.model.dimtxt:2.5;
  const s=dimAsz(txtH);
  const blk='*D'+(++state._dimSeq); const layer=state.activeLayer;
  let ents=[], g=[];
  if (kind==='h'){
    const p1=P[0],p2=P[1],p3=P[2];
    const m=Math.abs(p2[0]-p1[0]); if(m<1e-6){ showModal('无法标注','两测量点重合。'); return; }
    const A=[p1[0],p3[1]], B=[p2[0],p3[1]];
    const b=buildDimBlock(p1,p2,A,B,m,0);
    finishDim(b.blk, b.ents, makeDimEnt(b.blk,p1,p2,'AcDbRotatedDimension',0,[[50,0]],b.A,b.mid,b.rot));
  } else if (kind==='v'){
    const p1=P[0],p2=P[1],p3=P[2];
    const m=Math.abs(p2[1]-p1[1]); if(m<1e-6){ showModal('无法标注','两测量点重合。'); return; }
    const A=[p3[0],p1[1]], B=[p3[0],p2[1]];
    const b=buildDimBlock(p1,p2,A,B,m,90);
    finishDim(b.blk, b.ents, makeDimEnt(b.blk,p1,p2,'AcDbRotatedDimension',0,[[50,90]],b.A,b.mid,b.rot));
  } else if (kind==='r'){
    const c=P[0],p=P[1],pl=P[2];
    const r=Math.hypot(p[0]-c[0],p[1]-c[1]); if(r<1e-6){ showModal('无法标注','圆心与圆上点重合。'); return; }
    const ang=Math.atan2(pl[1]-c[1], pl[0]-c[0]);
    ents=[{type:'LINE',  groups: lineGroups(c,pl,layer)},
          {type:'SOLID', groups: arrowSolidGroups(pl, ang, s, layer)},
          {type:'MTEXT', groups: mtextGroups(pl, 'R'+fmt(r), 0, txtH, layer)}];
    g=[[0,'DIMENSION'],[8,layer],[2,blk],[70,4],[1,'<>'],
       [15,c[0]],[25,c[1]],[35,0],
       [16,p[0]],[26,p[1]],[36,0],
       [40,Math.hypot(pl[0]-c[0],pl[1]-c[1])],
       [100,'AcDbEntity'],[100,'AcDbDimension'],[100,'AcDbRadialDimension']];
    finishDim(blk, ents, {type:'DIMENSION',groups:g});
  } else if (kind==='dia'){
    const a=P[0],b2=P[1],pl=P[2];
    const d=Math.hypot(b2[0]-a[0],b2[1]-a[1]); if(d<1e-6){ showModal('无法标注','两端点重合。'); return; }
    const ctr=[(a[0]+b2[0])/2,(a[1]+b2[1])/2];
    const angA=Math.atan2(a[1]-ctr[1], a[0]-ctr[0]);
    const angB=Math.atan2(b2[1]-ctr[1], b2[0]-ctr[0]);
    ents=[{type:'LINE',  groups: lineGroups(a,b2,layer)},
          {type:'SOLID', groups: arrowSolidGroups(a, angA, s, layer)},
          {type:'SOLID', groups: arrowSolidGroups(b2, angB, s, layer)},
          {type:'MTEXT', groups: mtextGroups(pl, '⌀'+fmt(d), 0, txtH, layer)}];
    g=[[0,'DIMENSION'],[8,layer],[2,blk],[70,3],[1,'<>'],
       [15,a[0]],[25,a[1]],[35,0],
       [16,b2[0]],[26,b2[1]],[36,0],
       [10,ctr[0]],[20,ctr[1]],[30,0],
       [40,Math.hypot(pl[0]-ctr[0],pl[1]-ctr[1])],
       [100,'AcDbEntity'],[100,'AcDbDimension'],[100,'AcDbDiametricDimension']];
    finishDim(blk, ents, {type:'DIMENSION',groups:g});
  } else if (kind==='ang'){
    const v=P[0],a=P[1],b=P[2],pl=P[3];
    let a1=Math.atan2(a[1]-v[1], a[0]-v[0]);
    let a2=Math.atan2(b[1]-v[1], b[0]-v[0]);
    let da=a2-a1; while(da<0)da+=2*Math.PI; while(da>=2*Math.PI)da-=2*Math.PI;
    if(da<1e-4){ showModal('无法标注','角度过小。'); return; }
    const deg=da*180/Math.PI;
    const rr=Math.max(12, Math.min(Math.hypot(a[0]-v[0],a[1]-v[1]),Math.hypot(b[0]-v[0],b[1]-v[1]))*0.4);
    const arc=sampleArc(v, rr, a1, a1+da);
    const arcG=[[0,'LWPOLYLINE'],[8,layer],[90,arc.length],[70,0]];
    for(const p of arc) arcG.push([10,p[0]],[20,p[1]]);
    ents=[{type:'LINE',     groups: lineGroups(v,a,layer)},
          {type:'LINE',     groups: lineGroups(v,b,layer)},
          {type:'LWPOLYLINE',groups: arcG},
          {type:'SOLID',    groups: arrowSolidGroups(arc[arc.length-1], a1+da, s, layer)},
          {type:'SOLID',    groups: arrowSolidGroups(arc[0], a1, s, layer)},
          {type:'MTEXT',    groups: mtextGroups(pl, fmt(deg)+'°', 0, txtH, layer)}];
    g=[[0,'DIMENSION'],[8,layer],[2,blk],[70,2],[1,'<>'],
       [13,v[0]],[23,v[1]],[33,0],
       [14,a[0]],[24,a[1]],[34,0],
       [15,b[0]],[25,b[1]],[35,0],
       [16,pl[0]],[26,pl[1]],[36,0],
       [100,'AcDbEntity'],[100,'AcDbDimension'],[100,'AcDb3PointAngularDimension']];
    finishDim(blk, ents, {type:'DIMENSION',groups:g});
  }
}

// ---------- 新注释：引线文字 ----------
function addLeader(pts){
  if (pts.length<2){ showModal('无法画引线','引线至少需要两个点。'); return; }
  const txt=prompt('引线文字：','说明');
  if (txt==null) return;
  const layer=state.activeLayer;
  const g=[[0,'LEADER'],[8,layer],[70,1],[71,0],[72,1],[73,pts.length]];
  for (const p of pts) g.push([10,p[0]],[20,p[1]],[30,0]);
  g.push([40,0],[41,0]);
  const ent={type:'LEADER',groups:g};
  state.model.entities.push(ent);
  const last=pts[pts.length-1];
  const th=(state.model && state.model.dimtxt)? state.model.dimtxt:2.5;
  const tg=[[0,'TEXT'],[8,layer],[10,last[0]],[20,last[1]],[30,0],
            [40,th*1.2],[1,txt],[50,0],[7,'STANDARD']];
  const tent={type:'TEXT',groups:tg};
  state.model.entities.push(tent);
  recAdd([ent,tent]);
  state.drawables=buildDrawables(state.model); computeBounds();
  selectEntity(state.drawables.find(x=>x.source===tent));
  document.getElementById('stCount').textContent=state.drawables.length; render();
}

// ---------- 修改：复制 / 粘贴 / 格式刷 ----------
// 剪贴板（内存），存放实体深拷贝
let clipboard = [];
// 深拷贝实体；若为 DIMENSION，连带克隆其匿名 *Dxx 块并重命名（++_dimSeq），
// 避免复制后的标注与原标注共享同一块（否则平移新标注会把原标注一起带走）。
// blocks 可指定写入的块表（默认 state.model.blocks）；ghost 预览用临时块表时传入。
function cloneDimEntity(e, blocks){
  const c = JSON.parse(JSON.stringify(e));
  blocks = blocks || (state.model && state.model.blocks);
  if (c.type === 'DIMENSION' && blocks){
    const oldName = getG(c, 2);
    if (oldName && blocks[oldName]){
      const newName = '*D' + (++state._dimSeq);
      blocks[newName] = JSON.parse(JSON.stringify(blocks[oldName]));
      setG(c, 2, newName);
    }
  }
  return c;
}
// Ctrl+C：把当前选中（可多选）复制到剪贴板（不偏移）
function copyClip(){
  if (!state.selection.length) return;
  clipboard = state.selection.map(e=>JSON.parse(JSON.stringify(e)));
  const hint=document.getElementById('hint');
  if (hint){ hint.textContent=`已复制 ${clipboard.length} 个对象，按 Ctrl+V（或📋粘贴）后在目标位置点击落点`; hint.style.display='block'; }
}
// 平移一个 drawable 的可视坐标（用于粘贴 ghost 预览，返回新对象、不改动原对象）
function translateDrawableClone(d, dx, dy){
  const t = Object.assign({}, d);
  if (t.pts) t.pts = t.pts.map(p=>[p[0]+dx, p[1]+dy]);
  if (t.center) t.center = [t.center[0]+dx, t.center[1]+dy];
  if (t.sub) t.sub = t.sub.map(s=>translateDrawableClone(s, dx, dy));
  return t;
}
// 计算一组 drawable 的世界包围盒 [minx,miny,maxx,maxy]
function bboxOfDraws(draws){
  let minx=Infinity,miny=Infinity,maxx=-Infinity,maxy=-Infinity;
  const scan=(d)=>{
    if (d.sub){ d.sub.forEach(scan); return; }
    for (const p of (d.pts||[])){ if(p[0]<minx)minx=p[0]; if(p[0]>maxx)maxx=p[0]; if(p[1]<miny)miny=p[1]; if(p[1]>maxy)maxy=p[1]; }
    if (d.center){ const r=d.radius||0; if(d.center[0]-r<minx)minx=d.center[0]-r; if(d.center[0]+r>maxx)maxx=d.center[0]+r; if(d.center[1]-r<miny)miny=d.center[1]-r; if(d.center[1]+r>maxy)maxy=d.center[1]+r; }
  };
  draws.forEach(scan);
  if (!isFinite(minx)){ minx=miny=0; maxx=maxy=0; }
  return [minx,miny,maxx,maxy];
}
// Ctrl+V / 📋 粘贴：进入“放置”模式，ghost 预览跟随光标，左键点击落点
function startPaste(){
  if (!clipboard.length){ const hint=document.getElementById('hint'); if(hint){hint.textContent='剪贴板为空，请先 Ctrl+C 复制'; hint.style.display='block';} return; }
  const ghostBlocks = {};
  const ents = clipboard.map(e=>cloneDimEntity(e, ghostBlocks));
  const tmpModel = Object.assign({}, state.model, { entities: ents, blocks: Object.assign({}, state.model.blocks, ghostBlocks) });
  const gdraws = buildDrawables(tmpModel);
  const [minx,miny,maxx,maxy] = bboxOfDraws(gdraws);
  const cx=(minx+maxx)/2, cy=(miny+maxy)/2;
  state.pasteRef = [cx, cy];                                   // 锚点：剪贴板几何中心
  state.pasteGhost = gdraws.map(d=>translateDrawableClone(d, -cx, -cy));  // 归一化到原点
  state.pastePending = true;
  state.pastePos = [cx, cy];
  state.tool='select';
  document.querySelectorAll('[data-tool]').forEach(b=>b.classList.toggle('active', b.dataset.tool==='select'));
  cv.style.cursor='crosshair';
  const hint=document.getElementById('hint');
  if (hint){ hint.style.display='block'; hint.textContent='📋 粘贴：移动鼠标到目标位置 → 左键点击落点（右键 / Esc 取消）'; }
  render();
}
// 落点提交：把剪贴板几何中心放到 (wx,wy)，整体平移粘贴并选中
function commitPaste(wx, wy){
  const P = state.pastePos || [wx, wy];
  const off = [P[0]-state.pasteRef[0], P[1]-state.pasteRef[1]];
  const _bk=snapBlockKeys();
  const news=[];
  for (const e of clipboard){
    const c=cloneDimEntity(e);            // 用真实块表，避免共享原标注块
    translateEnt(c, off[0], off[1]);
    state.model.entities.push(c); news.push(c);
  }
  recAdd(news, _bk);
  state.drawables=buildDrawables(state.model);
  setSelection(news);
  computeBounds();
  cancelPaste();
  render();
  document.getElementById('stCount').textContent=state.drawables.length;
}
// 退出放置模式（不粘贴）
function cancelPaste(){
  state.pastePending=false; state.pasteGhost=null; state.pastePos=null;
  const hint=document.getElementById('hint'); if (hint) hint.style.display='none';
  render();
}
// ⧉ 复制按钮 / Ctrl+D：复制选中并立即偏移（旧行为）
function duplicateSelected(){
  if (!state.selection.length) return;
  const _bk=snapBlockKeys();
  const step=20/state.view.scale;
  const news=[];
  for (const e of state.selection){
    const c=cloneDimEntity(e);
    translateEnt(c, step, step);
    state.model.entities.push(c); news.push(c);
  }
  recAdd(news, _bk);
  state.drawables=buildDrawables(state.model);
  setSelection(news);
  computeBounds(); render();
  document.getElementById('stCount').textContent=state.drawables.length;
}

// 小工具：屏幕两点连线（drawPending 用）
function cvLine(a,b){ ctx.beginPath(); ctx.moveTo(a[0],a[1]); ctx.lineTo(b[0],b[1]); ctx.stroke(); }

// ---------- 交互：缩放/平移/选择/绘制 ----------
function zoomAt(sx,sy,factor){
  const [wx,wy]=S2W(sx,sy);
  state.view.scale*=factor;
  // 保持鼠标处世界坐标不动
  state.view.ox = sx - wx*state.view.scale;
  state.view.oy = sy + wy*state.view.scale;
  updateZoomLabel(); render();
}
cv.addEventListener('wheel',e=>{
  e.preventDefault();
  const r=cv.getBoundingClientRect();
  const sx=e.clientX-r.left, sy=e.clientY-r.top;
  const factor = e.deltaY<0 ? 1.12 : 1/1.12;
  zoomAt(sx,sy,factor);
},{passive:false});

let pointerDown=false, lastPt=null, downPt=null, moved=false;
state.cursor=[0,0];

cv.addEventListener('pointerdown',e=>{
  cv.setPointerCapture(e.pointerId);
  pointerDown=true; moved=false;
  const r=cv.getBoundingClientRect();
  const sx=e.clientX-r.left, sy=e.clientY-r.top;
  downPt=[sx,sy]; lastPt=[sx,sy];
  const [wx0,wy0]=S2W(sx,sy); state.cursor=[wx0,wy0];
  // 绘图/标注/文字取点应用对象捕捉（吸附到端点/中点/最近点）
  let wx=wx0, wy=wy0;
  if (isDrawTool(state.tool) || state.tool==='addText'){
    const sn=computeSnap(sx,sy);
    if (sn){ wx=sn.x; wy=sn.y; state.cursor=[wx,wy]; state.snap.marker=sn; }
  }
  // 粘贴放置模式：移动鼠标到目标位置，左键点击落点（右键 / 中键 / Esc 取消）
  if (state.pastePending){
    if (e.button===2 || e.button===1){ e.preventDefault(); cancelPaste(); return; }
    commitPaste(wx, wy); return;
  }

  // ---- 绘图 / 标注工具（按工具分派）----
  if (isDrawTool(state.tool)){
    state.pending.push([wx,wy]);
    const P=state.pending;
    if (state.tool==='addLine' && P.length===2){ addLine(P[0],P[1]); state.pending=[]; setTool('select'); }
    else if (state.tool==='addCircle' && P.length===2){ addCircle(P[0], Math.hypot(P[1][0]-P[0][0],P[1][1]-P[0][1])); state.pending=[]; setTool('select'); }
    else if (state.tool==='addRect' && P.length===2){ addRect(P[0],P[1]); state.pending=[]; setTool('select'); }
    else if (state.tool==='addArc' && P.length===3){ addArc(P[0],P[1],P[2]); state.pending=[]; setTool('select'); }
    else if (dimTool() && P.length===dimNeed(dimTool())){ createDimAndAdd(dimTool(), P.slice()); state.pending=[]; setTool('select'); }
    // addPoly / addLeader 需双击或回车结束（见 dblclick / keydown）
    render();
    return;
  }
  if (state.tool==='addText'){
    const txt=prompt('输入文字内容（多行用 \\n 分隔）：','文字');
    if (txt!=null && txt!=='') addText([wx,wy], txt.replace(/\\n/g,'\n'));
    state.pending=[]; setTool('select');
    return;
  }
  // 格式刷：点源 → 点目标（可连续多次）
  if (state.tool==='matchProp'){
    const hit=hitTest(wx,wy);
    if (hit){
      const hitEnt = selectTarget(hit);
      if (!state.brush.src){
        state.brush.src=hitEnt; selectEntity(hit);
        setBrushHint('已拾取源：'+hit.type+'　→　点击目标对象应用格式（可连续；Esc 退出）');
      } else if (hitEnt===state.brush.src){
        setBrushHint('不能把源刷给自己，点击其他目标对象');
      } else {
        applyBrush(hitEnt);
      }
    } else {
      setBrushHint(state.brush.src ? '未命中实体，源已保留　→　点击目标应用' : '请点击源对象拾取格式');
    }
    render(); return;
  }
  // 偏移：点击对象=添加源（框选后点 ⇉ 偏移 可批量带入）→ 移动定侧/键入距离 → 点空白/点源对象/Enter 应用；Shift+点击源=移除
  if (state.tool==='offset'){
    const hit=hitTest(wx,wy);
    if (hit){
      const hitEnt = selectTarget(hit);
      const i=state.offset.ents.indexOf(hitEnt);
      if (i>=0){
        if (e.shiftKey){
          state.offset.ents.splice(i,1);
          setOffsetHint('已移除源：'+hit.type+'　→　当前 '+state.offset.ents.length+' 个源；点击对象添加，点空白/源对象应用，Esc 退出');
          render(); return;
        }
        commitOffset(); return;                // 点击已是源的对象=按当前光标位置应用偏移（圆内缩等场景）
      }
      state.offset.ents.push(hitEnt);
      setOffsetHint('已添加源：'+hit.type+'　→　当前 '+state.offset.ents.length+' 个源；移动鼠标预览（橙色 ghost），点空白/源对象或键入距离后 Enter 应用；Shift+点击源可移除');
      render(); return;
    }
    if (state.offset.ents.length){ commitOffset(); return; }
    setOffsetHint('未命中实体　→　点击对象作为偏移源（线/圆/弧/多段线/样条可等距偏移；其他类型按光标方向平移副本）；也可先框选再多源偏移');
    render(); return;
  }
  // 旋转：选中对象 → 点基点 → 移动预览/键入角度 → 点击或 Enter 应用
  if (state.tool==='rotate'){
    if (!state.selection.length){
      const hit=hitTest(wx,wy);
      if (hit){ selectEntity(hit); setOffsetHint('已选中 '+hit.type+'　→　点击旋转基点'); }
      else setOffsetHint('↻ 旋转：请先选中对象（单击 / 框选 / Shift+点击 多选）');
      render(); return;
    }
    if (!state.rotate.base){
      state.rotate.base=[wx,wy]; state.rotate.typed=''; state.rotate.mouseAng=0;
      setOffsetHint('基点已设 ('+fmt(wx)+', '+fmt(wy)+')　→　移动鼠标预览角度，点击应用；或直接键入角度（°，正=逆时针）后 Enter');
      render(); return;
    }
    commitRotate(); return;
  }
  // 夹点优先（选中实体后拖动端点/圆心/半径）
  if (state.tool==='select' && state.selected && state.selGrips){
    const g=hitGrip(wx,wy);
    if (g){
      state.drag={mode:'grip', grip:g, ent:state.selected};
      render(); return;
    }
  }
  // select / pan
  const hit=hitTest(wx,wy);
  if (state.tool==='pan' || (e.button===1) || (e.button===2)){
    state.drag={mode:'pan', sx, sy, ox:state.view.ox, oy:state.view.oy, emptyClick:false};
  } else if (!hit){
    // 选择工具左键空白：进入框选（拖拽=框选，单击=取消选中）；平移仍走中键/右键或 pan 工具
    state.drag={mode:'box', sx, sy, wx0:wx, wy0:wy};
  } else {
    if (e.shiftKey){
      // Shift+点击：在选集中切换该实体（增减多选）
      const src=selectTarget(hit); const idx=state.selection.indexOf(src);
      if (idx>=0){
        state.selection.splice(idx,1);
        state.selected = state.selection.length ? state.selection[state.selection.length-1] : null;
        state.selGrips=null;
        const d=state.selected ? findDrawableForEntity(state.selected) : null;
        if (d) fillProp(d); else clearProp();
      } else {
        state.selection.push(src); state.selected=src; state.selGrips=null; fillProp(hit);
      }
      render();
    } else {
      selectEntity(hit); render();
    }
    state.drag={mode:'move', startW:[wx,wy], ents: state.selection.slice()};
  }
});

cv.addEventListener('pointermove',e=>{
  const r=cv.getBoundingClientRect();
  const sx=e.clientX-r.left, sy=e.clientY-r.top;
  const [wx,wy]=S2W(sx,sy); state.cursor=[wx,wy];
  document.getElementById('stXY').textContent=`${fmt(wx)}, ${fmt(wy)}`;
  if (!pointerDown){
    if (state.pastePending){
      state.pastePos=[wx,wy]; render(); return;   // ghost 预览跟随光标
    }
    if (state.tool==='offset' && state.offset && state.offset.ents.length){
      render(); return;                            // 偏移 ghost 预览跟随光标
    }
    if (state.tool==='rotate' && state.rotate && state.rotate.base){
      const R=state.rotate;
      if (!R.typed){
        const a=Math.atan2(wy-R.base[1], wx-R.base[0])*180/Math.PI;
        setOffsetHint('旋转角度 '+a.toFixed(1)+'°（相对基点，逆时针为正）　→　点击应用；或键入角度后 Enter');
      }
      render(); return;                            // 旋转 ghost 预览跟随光标
    }
    if (isDrawTool(state.tool) || state.tool==='addText'){
      state.snap.marker = computeSnap(sx,sy);   // 移动时刷新捕捉标记
      render();
    }
    return;
  }
  if (Math.hypot(sx-downPt[0],sy-downPt[1])>3) moved=true;
  if (state.drag && state.drag.mode==='pan'){
    state.view.ox = state.drag.ox + (sx-state.drag.sx);
    state.view.oy = state.drag.oy + (sy-state.drag.sy);
    render();
  } else if (state.drag && state.drag.mode==='box'){
    state.selBox=[Math.min(state.drag.wx0,wx),Math.min(state.drag.wy0,wy),Math.max(state.drag.wx0,wx),Math.max(state.drag.wy0,wy)];
    render();
  } else if (state.drag && state.drag.mode==='grip'){
    if (!state.drag._mr) state.drag._mr=beginModify([state.drag.ent]);
    applyGrip(state.drag.ent, state.drag.grip, wx, wy);
    rebuildDrawablesFor([state.drag.ent]);
    state.selGrips=computeGrips(state.drawables.find(x=>x.source===state.drag.ent));
    render();
  } else if (state.drag && state.drag.mode==='move' && state.drag.ents && state.drag.ents.length){
    if (!state.drag._mr) state.drag._mr=beginModify(state.drag.ents);
    const [swx,swy]=state.drag.startW;
    const dx=wx-swx, dy=wy-swy;
    if (dx||dy){
      for (const ent of state.drag.ents) translateEnt(ent, dx, dy);
      state.drag.startW=[wx,wy];
      rebuildDrawablesFor(state.drag.ents);
      render();
    }
  } else if (isDrawTool(state.tool)){
    state.snap.marker = computeSnap(sx,sy);
    render();
  }
});

function endPointer(e){
  pointerDown=false;
  if (state.drag && state.drag.mode==='move'){
    state.drawables=buildDrawables(state.model);   // 拖拽期间用的是增量重建，结束后全量一次恢复绘制顺序
    computeBounds();
  } else if (state.drag && state.drag.mode==='grip'){
    state.drawables=buildDrawables(state.model);
    computeBounds();
  } else if (state.drag && state.drag.mode==='box'){
    if (moved && state.selBox){
      const [x0,y0,x1,y1]=state.selBox;
      if (Math.abs(x1-x0)>1/state.view.scale && Math.abs(y1-y0)>1/state.view.scale){
        const list=[];
        for (const d of state.drawables){
          if (state.layerVisible[d.layer]===false) continue;
          if (entInBox(d,x0,y0,x1,y1)){
            const tgt = selectTarget(d);
            if (tgt && !list.includes(tgt)) list.push(tgt);  // 去重（同一 INSERT 的多个子实体）
          }
        }
        setSelection(list);
      } else { clearSelection(); }
      state.selBox=null; render();
    } else {
      clearSelection(); render();   // 单击空白 = 取消选中
    }
  }
  flushDragUndo();      // 手势结束：落地一条修改命令（move/grip）
  state.drag=null;
}
cv.addEventListener('pointerup',endPointer);
cv.addEventListener('pointercancel',endPointer);
cv.addEventListener('contextmenu',e=>e.preventDefault());
// 双击结束多段线 / 引线
cv.addEventListener('dblclick',e=>{
  if ((state.tool==='addPoly'||state.tool==='addLeader') && state.pending.length>=2){
    const pts=state.pending.slice();
    while (pts.length>=2){ const a=pts[pts.length-1], b=pts[pts.length-2]; if (Math.hypot(a[0]-b[0],a[1]-b[1])<1e-9) pts.pop(); else break; }
    const t=state.tool; state.pending=[]; setTool('select');
    if (t==='addPoly') addPoly(pts); else addLeader(pts);
  }
});

// 触摸双指缩放
let pinch=null;
cv.addEventListener('touchstart',e=>{
  if (e.touches.length===2){
    const [a,b]=e.touches;
    const r=cv.getBoundingClientRect();
    const ax=a.clientX-r.left, ay=a.clientY-r.top, bx=b.clientX-r.left, by=b.clientY-r.top;
    pinch={ d0:Math.hypot(ax-bx,ay-by), scale0:state.view.scale, mx:(ax+bx)/2, my:(ay+by)/2 };
    flushDragUndo(); pointerDown=false; state.drag=null;
  }
},{passive:false});
cv.addEventListener('touchmove',e=>{
  if (e.touches.length===2 && pinch){
    e.preventDefault();
    const [a,b]=e.touches;
    const r=cv.getBoundingClientRect();
    const ax=a.clientX-r.left, ay=a.clientY-r.top, bx=b.clientX-r.left, by=b.clientY-r.top;
    const d=Math.hypot(ax-bx,ay-by);
    const f=d/pinch.d0;
    const ns=Math.max(0.001, pinch.scale0*f);
    const [wx,wy]=S2W(pinch.mx,pinch.my);
    state.view.scale=ns;
    state.view.ox=pinch.mx-wx*ns;
    state.view.oy=pinch.my+wy*ns;
    updateZoomLabel(); render();
  }
},{passive:false});
cv.addEventListener('touchend',e=>{ if (e.touches.length<2) pinch=null; });

// 键盘
window.addEventListener('keydown',e=>{
  const tg=e.target;
  if (tg.tagName==='INPUT'||tg.tagName==='SELECT'||tg.tagName==='TEXTAREA'||tg.isContentEditable) return;
  if (window.CAD3D && window.CAD3D.isActive && window.CAD3D.isActive()) return; // 3D 覆盖层激活时不穿透到 2D
  const mod = e.ctrlKey||e.metaKey;
  if (mod && e.key.toLowerCase()==='z'){ e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && e.key.toLowerCase()==='y'){ e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase()==='d'){ e.preventDefault(); duplicateSelected(); return; }
  // Shift+D = 内建诊断（HATCH 边界 + 真彩色 + 图层 + 视图识别）
  if (e.shiftKey && !mod && e.key.toLowerCase()==='d'){ e.preventDefault(); showDiagnostic(); return; }
  if (mod && e.key.toLowerCase()==='c'){ e.preventDefault(); copyClip(); return; }
  if (mod && e.key.toLowerCase()==='v'){ e.preventDefault(); startPaste(); return; }
  // 偏移距离 / 旋转角度 的键盘输入（必须在 Delete 分支前拦截 Backspace）
  const numCtx = (state.tool==='offset' && state.offset && state.offset.ents.length) ? {obj:state.offset, kind:'dist'}
               : (state.tool==='rotate' && state.rotate && state.rotate.base) ? {obj:state.rotate, kind:'ang'} : null;
  if (numCtx && !mod){
    if (/^[0-9.\-]$/.test(e.key)){
      e.preventDefault();
      numCtx.obj.typed=(numCtx.obj.typed||'')+e.key;
      setOffsetHint(numCtx.kind==='dist'
        ? '⇉ 偏移距离：'+numCtx.obj.typed+'　（Enter 确认 · Backspace 删除 · Esc 清除；光标位置决定偏移侧）'
        : '↻ 旋转角度：'+numCtx.obj.typed+'°　（Enter 确认 · Backspace 删除 · Esc 清除；正=逆时针）');
      render(); return;
    }
    if (e.key==='Backspace' && numCtx.obj.typed){
      e.preventDefault();
      numCtx.obj.typed=numCtx.obj.typed.slice(0,-1);
      setOffsetHint((numCtx.kind==='dist'?'⇉ 偏移距离：':'↻ 旋转角度：')+(numCtx.obj.typed||'（空）')+'　（Enter 确认）');
      render(); return;
    }
    if (e.key==='Enter'){
      e.preventDefault();
      if (numCtx.kind==='dist') commitOffset(); else commitRotate();
      return;
    }
  }
  if ((e.key==='Delete'||e.key==='Backspace') && state.selection.length){ e.preventDefault(); deleteSelected(); }
  else if (e.key==='Enter' && state.pending.length>=2 && (state.tool==='addPoly'||state.tool==='addLeader')){
    e.preventDefault();
    const pts=state.pending.slice(); const t=state.tool;
    // 去掉双击产生的重复末点
    while (pts.length>=2){ const a=pts[pts.length-1], b=pts[pts.length-2]; if (Math.hypot(a[0]-b[0],a[1]-b[1])<1e-9) pts.pop(); else break; }
    state.pending=[]; setTool('select');
    if (t==='addPoly') addPoly(pts); else addLeader(pts);
  }
  else if (e.key==='Escape'){
    if (document.getElementById('modal').classList.contains('show')){
      document.getElementById('modal').classList.remove('show');
    } else if (state.tool==='offset' && state.offset && state.offset.typed){
      state.offset.typed='';   // 先清键入距离，再按一次才退出工具
      setOffsetHint('⇉ 偏移：已清除键入距离　→　点击源对象，移动鼠标定距或键入距离后 Enter；再按 Esc 退出');
      render();
    } else if (state.tool==='rotate' && state.rotate && state.rotate.typed){
      state.rotate.typed='';   // 第一级：只清键入角度，保留基点
      setOffsetHint('↻ 旋转：已清除键入角度　→　点击应用（按鼠标角度）或重新键入；再按 Esc 重置基点');
      render();
    } else if (state.tool==='rotate' && state.rotate && state.rotate.base){
      state.rotate={base:null,typed:'',mouseAng:0};   // 第二级：重置基点，第三次才退出工具
      setOffsetHint('↻ 旋转：已重置基点　→　重新点击基点继续旋转；再按 Esc 退出');
      render();
    } else {
      state.pending=[]; flushDragUndo(); state.drag=null; state.grip=null; state.brush.src=null; cancelPaste(); clearSelection(); setTool('select'); render();
    }
  }
  else if (state.selection.length && (e.key==='ArrowUp'||e.key==='ArrowDown'||e.key==='ArrowLeft'||e.key==='ArrowRight')){
    const step=1/state.view.scale* (e.shiftKey?10:1);
    let dx=0,dy=0;
    if (e.key==='ArrowUp') dy=step; else if (e.key==='ArrowDown') dy=-step;
    else if (e.key==='ArrowLeft') dx=-step; else if (e.key==='ArrowRight') dx=step;
    const _mr=beginModify(state.selection);
    for (const ent of state.selection) translateEnt(ent,dx,dy);
    endModify(_mr);
    state.drawables=buildDrawables(state.model);
    computeBounds(); render(); e.preventDefault();
  }
});

// ---------- 工具栏绑定 ----------
function setTool(t){
  state.tool=t; state.pending=[]; state.grip=null; state.offset={ents:[],typed:''};
  state.rotate={base:null,typed:'',mouseAng:0};
  const bb=document.getElementById('btnBrush'); if (bb) bb.classList.toggle('active', t==='matchProp');
  const bo=document.getElementById('btnOffset'); if (bo) bo.classList.toggle('active', t==='offset');
  const br=document.getElementById('btnRotate'); if (br) br.classList.toggle('active', t==='rotate');
  document.querySelectorAll('[data-tool]').forEach(b=>b.classList.toggle('active', b.dataset.tool===t));
  cv.style.cursor = (t==='pan')?'grab':((t.startsWith('add')||t==='matchProp'||t==='offset'||t==='rotate')?'crosshair':'default');
  const hint=document.getElementById('hint');
  if (isDrawTool(t)){
    hint.style.display='block';
    if (t==='addPoly'||t==='addLeader') hint.textContent='连续点击添加点，双击或回车结束，Esc 取消';
    else if (t==='addArc') hint.textContent='圆弧：点击圆心 → 起点 → 终点';
    else if (t==='addDim') hint.textContent='对齐标注：点击两测量点 → 移动放置尺寸线 → 点击确定';
    else if (t==='addDimH') hint.textContent='水平标注：点击两测量点 → 移动放置尺寸线 → 点击确定（量水平距离）';
    else if (t==='addDimV') hint.textContent='垂直标注：点击两测量点 → 移动放置尺寸线 → 点击确定（量垂直距离）';
    else if (t==='addDimR') hint.textContent='半径标注：点击圆心 → 点击圆上一点 → 移动放置文字 → 点击确定';
    else if (t==='addDimDia') hint.textContent='直径标注：点击直径一端 → 另一端 → 移动放置文字 → 点击确定';
    else if (t==='addDimAng') hint.textContent='角度标注：点击顶点 → 第一条边终点 → 第二条边终点 → 移动放置文字 → 点击确定';
    else if (t==='addText') hint.textContent='点击放置文字，随后输入内容（多行用 \\n）';
    else hint.textContent='依次点击放置点（两点）';
  } else if (t==='matchProp'){
    hint.style.display='block';
    hint.textContent='格式刷：先点击源对象拾取格式，再点击目标对象应用（可连续；Esc 退出）';
  } else if (t==='offset'){
    hint.style.display='block';
    hint.textContent='⇉ 偏移：点击源对象 → 移动鼠标选择偏移侧与距离（橙色预览），点击生成；或直接键入距离后 Enter（光标定侧）；可连续偏移/换源，Esc 退出';
  } else if (t==='rotate'){
    hint.style.display='block';
    hint.textContent='↻ 旋转：先选中对象（单击/框选/Shift多选）→ 点击基点 → 移动鼠标预览角度，点击应用；或键入角度（°，正=逆时针）后 Enter；Esc 退出';
  } else {
    hint.style.display='none';
  }
  render();
}
document.querySelectorAll('[data-tool]').forEach(b=> b.onclick=()=>setTool(b.dataset.tool));
// ---------- 3D 懒加载入口（在线分包版由 CADLoad3D 动态加载；单文件版直接已有 CAD3D） ----------
const CAD_3D_EXT_RE = /\.(step|stp|iges|igs|stl|obj|gltf|glb|ply|dae|3mf|fbx|brep|brp|sldprt|sldasm|slddrw|prt|asm|drw|creo|x_t|x_b|sat|sab|ifc)$/i;
function isCAD3DFileName(name){
  if (window.CAD3D && typeof CAD3D.is3D === 'function') return CAD3D.is3D(name);
  return CAD_3D_EXT_RE.test(String(name || ''));
}
function isPDFFilename(name){ return /\.pdf$/i.test(String(name || '')); }
async function ensureCAD3DLoaded(){
  if (window.CAD3D) return window.CAD3D;
  if (typeof window.CADLoad3D !== 'function') return null;
  const sf = document.getElementById('stFile');
  const prev = sf ? sf.textContent : '';
  if (sf) sf.textContent = '正在加载 3D 内核…';
  try{
    await window.CADLoad3D();
    return window.CAD3D || null;
  }catch(e){
    showModal('3D 加载失败', '<p>' + escapeHtml(e && e.message ? e.message : String(e)) + '</p><p>2D 功能仍可继续使用；请检查网络后重试。</p>');
    return null;
  }finally{
    if (sf && !window.CAD3D) sf.textContent = prev;
  }
}

// --- UI 整理：btn3D 从"文件组"移到"视图组"（它是视图切换，不是打开文件）---
(function reposition3DButton(){
  const btn3 = document.getElementById('btn3D');
  if (!btn3) return;
  btn3.title = '🧊 切换 3D 视图（打开 .step/.stp/.iges/.stl 等 3D 文件会自动进入 3D 模式）';
  btn3.textContent = '🧊 3D';
  btn3.style.borderColor = '#ff9f43';
  btn3.style.color = '#ff9f43';
  const btnHome = document.getElementById('btnHome');
  if (btnHome){
    // 从当前 grp 摘出，插到 btnHome 后面（视图操作组）
    btn3.remove();
    btnHome.after(btn3);
  }
})();

document.getElementById('btnOpen').onclick=()=>document.getElementById('fileInput').click();
document.getElementById('btn3D').onclick=async()=>{
  const c3d = await ensureCAD3DLoaded();
  if (c3d){ c3d.show(); return; }
  if (typeof window.CADLoad3D !== 'function') showModal('3D 模块未就绪','<p>请使用最新单文件成品，或在开发版中确认依赖已加载。</p>');
};
function confirm2DFileSize(f){
  const MB=1024*1024;
  const hard=250*MB, warn=50*MB;
  if (f.size>hard){
    showModal('文件过大', `<p>文件 <b>${escapeHtml(f.name)}</b> 大小为 ${(f.size/MB).toFixed(1)} MB，超过 250 MB 上限。</p><p>请先清理图纸、拆分子图或另存为更低版本 DXF 后再打开。</p>`);
    return false;
  }
  if (f.size>warn && !window.confirm(`文件较大（${(f.size/MB).toFixed(1)} MB），解析可能占用较多内存。是否继续加载？`)) return false;
  return true;
}
document.getElementById('fileInput').onchange=async e=>{
  const f=e.target.files[0]; if (!f) return;
  if (!confirm2DFileSize(f)){ e.target.value=''; if (window.CADExperience) CADExperience.loadFail('文件超过大小限制或已取消', f); return; }
  const exp = window.CADExperience;
  if (exp){ exp.applyToolkit(exp.classify(f.name)); }
  if (isPDFFilename(f.name)){
    e.target.value='';
    if (exp) exp.beginLoad(f);
    try { if (window.CADPDF) await CADPDF.openFile(f); if (exp) exp.loadDone(); }
    catch(err){ if (exp) exp.loadFail(String(err && err.message || err), f); else throw err; }
    return;
  }
  if (window.CADPDF && CADPDF.isActive()) CADPDF.close();
  if (isCAD3DFileName(f.name)){
    e.target.value='';
    if (exp) exp.beginLoad(f);
    try { const c3d = await ensureCAD3DLoaded(); if (c3d) c3d.open(f); if (exp) exp.loadDone(); }
    catch(err){ if (exp) exp.loadFail(String(err && err.message || err), f); else throw err; }
    return;
  }
  const rd=new FileReader();
  if (exp) exp.beginLoad(f, rd);
  rd.onload=()=>{ detectAndLoad(rd.result, f.name); if (exp) exp.loadDone(); };
  rd.onerror=()=>{ if (exp) exp.loadFail('文件读取失败', f); };
  rd.readAsArrayBuffer(f);
  e.target.value='';
};
document.getElementById('btnSave').onclick=exportDXF;
document.getElementById('btnFit').onclick=fitView;
document.getElementById('btnZin').onclick=()=>{const r=stage.getBoundingClientRect();zoomAt(r.width/2,r.height/2,1.25);};
document.getElementById('btnZout').onclick=()=>{const r=stage.getBoundingClientRect();zoomAt(r.width/2,r.height/2,1/1.25);};
document.getElementById('btnHome').onclick=()=>{ if(state.bounds) fitView(); };
function refreshDisplayButtons(){
  const hb=document.getElementById('btnHatchVis'), gb=document.getElementById('btnGdtVis');
  if (hb) hb.classList.toggle('active', !!state.showHatch);
  if (gb) gb.classList.toggle('active', !!state.showGdt);
}
function rebuildAfterDisplayToggle(){
  if (state.model){
    state.drawables=buildDrawables(state.model);
    computeBounds();
    clearSelection();
    const cc=document.getElementById('stCount'); if (cc) cc.textContent=state.drawables.length;
  }
  refreshDisplayButtons();
  render();
}
document.getElementById('btnHatchVis').onclick=()=>{ state.showHatch=!state.showHatch; rebuildAfterDisplayToggle(); };
document.getElementById('btnGdtVis').onclick=()=>{ state.showGdt=!state.showGdt; rebuildAfterDisplayToggle(); };
refreshDisplayButtons();
// ⧉ 复制按钮：复制选中 → 进入放置模式，落点由鼠标点击确定（Ctrl+D 仍是快速复制偏移）
document.getElementById('btnDup').onclick=()=>{
  if (!state.selection.length){
    const hint=document.getElementById('hint');
    if (hint){ hint.textContent='⧉ 复制：请先选中对象（单击 / 框选 / Shift+点击 多选）'; hint.style.display='block'; }
    return;
  }
  copyClip();
  startPaste();
};
document.getElementById('btnPaste').onclick=startPaste;
document.getElementById('btnUndo').onclick=undo;
document.getElementById('btnRedo').onclick=redo;
document.getElementById('btnDel').onclick=deleteSelected;
document.getElementById('btnBrush').onclick=()=>{ state.brush.src=null; setTool('matchProp'); };
document.getElementById('btnAddLayer').onclick=()=>{
  const nm=(prompt('新图层名称：','图层1')||'').trim(); if(!nm) return;
  if (!state.model.layers[nm]){
    state.model.layers[nm]={color:7, flags:0, linetype:'CONTINUOUS'};
    state.layerVisible[nm]=true;
  }
  state.activeLayer=nm; buildLayerUI(); render();
};
document.getElementById('layerSel').onchange=(e)=>{ state.activeLayer=e.target.value; buildLayerUI(); };
// ---------- 侧栏面板折叠 + 图层批量显隐 ----------
// 点击「图层/属性」标题折叠/展开内容；状态存 localStorage 跨会话保持。
// 标题行右侧 👁/🚫 = 全部显示/全部隐藏图层（点按钮不触发折叠）。
function setupPanelFold(hId, bodyIds, storeKey){
  const h=document.getElementById(hId); if(!h) return;
  const apply=()=>{
    const fold=(localStorage.getItem(storeKey)==='1');
    const arr=h.querySelector('.arr'); if(arr) arr.textContent=fold?'▸':'▾';
    for (const id of bodyIds){ const el=document.getElementById(id); if(el) el.style.display=fold?'none':''; }
  };
  h.onclick=(e)=>{
    if (e.target && e.target.closest && e.target.closest('.miniB')) return;  // 批量按钮不触发折叠
    localStorage.setItem(storeKey, (localStorage.getItem(storeKey)==='1')?'0':'1');
    apply();
  };
  apply();
}
setupPanelFold('hLayers', ['layerList'], 'cv2_fold_layers');
setupPanelFold('hProps', ['propEmpty','propBody'], 'cv2_fold_props');
document.getElementById('btnLayersAllOn').onclick=(e)=>{
  e.stopPropagation(); if(!state.model) return;
  for (const nm in state.layerVisible) state.layerVisible[nm]=true;
  buildLayerUI(); render();
};
document.getElementById('btnLayersAllOff').onclick=(e)=>{
  e.stopPropagation(); if(!state.model) return;
  for (const nm in state.layerVisible) state.layerVisible[nm]=false;
  buildLayerUI(); render();
};
document.getElementById('btnOffset').onclick=()=>{
  setTool('offset');
  if (state.selection.length){
    state.offset.ents=state.selection.slice();   // 框选/多选结果直接作为偏移源
    setOffsetHint('已带入 '+state.offset.ents.length+' 个选中对象作为偏移源　→　移动鼠标预览，点空白或键入距离后 Enter 应用；点击对象可增/减源，Esc 退出');
  }
};
document.getElementById('btnRotate').onclick=()=>setTool('rotate');
document.getElementById('btnArray').onclick=startArray;
// 捕捉开关（默认开：端点/中点/最近点）
document.getElementById('btnSnap').onclick=function(){
  state.snap.enabled=!state.snap.enabled;
  this.classList.toggle('active', state.snap.enabled);
  if (!state.snap.enabled) state.snap.marker=null;
  render();
};
document.getElementById('menuBtn').onclick=()=>document.getElementById('sidebar').classList.toggle('open');
function buildDiagnosticInfo(){
  const meta = n => document.querySelector('meta[name="'+n+'"]')?.content || '';
  return [
    '应用版本: ' + (meta('cad-viewer-version') || '未知'),
    '构建时间: ' + (meta('cad-viewer-build') || '未知'),
    '部署模式: ' + (meta('cad-viewer-deployment') || '未知'),
    '页面地址: ' + location.origin + location.pathname,
    '浏览器: ' + navigator.userAgent,
    '语言: ' + navigator.language,
    '时间: ' + new Date().toISOString(),
  ].join('\n');
}
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); return true; }
  catch(_e){
    try{ const ta=document.createElement('textarea'); ta.value=text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); return true; }
    catch(_e2){ return false; }
  }
}
async function showFeedbackDialog(){
  const text=buildDiagnosticInfo();
  const copied=await copyText(text);
  showModal('反馈与诊断信息','<p>诊断信息已'+(copied?'尝试复制':'生成')+'。请将问题现象和诊断信息提交给测试负责人。</p>'
    +'<div class="code">'+escapeHtml(text).replace(/\n/g,'<br>')+'</div>'
    +'<p><b>请勿附带：</b>涉密图纸、API Key、分享码或客户隐私信息。</p>');
}(function injectFeedbackButton(){if(document.getElementById('btnFeedback'))return;const help=document.getElementById('btnHelp');if(!help)return;const btn=document.createElement('button');btn.className='tb';btn.id='btnFeedback';btn.title='复制版本和浏览器诊断信息，便于反馈问题';btn.textContent='💬 反馈';btn.onclick=showFeedbackDialog;help.after(btn);})();
document.getElementById('btnHelp').onclick=()=>showModal('机械图纸智能审查平台 · 使用帮助 · V1.9.4',
  `<p><b>机械图纸智能审查平台</b>——面向图纸规范性审查与可加工性审查的一体化工具。<br>图纸规范性审查 · 可加工性审查 · 2D/3D 查看 · AI 辅助</p>
   <p><b>打开</b>：点工具栏“打开”或直接把 .dxf / .dwg / .pdf 拖入窗口。PDF 图纸为查看型：分页预览、缩放/平移/翻页、导出当前页 PNG。</p>
   <p><b>查看</b>：滚轮缩放；拖空白处/“平移”工具平移；触屏双指缩放。</p>
   <p><b>审图入口</b>：工具栏「📐 图纸规范性审查」直接运行并出结果；「⚙️ 可加工性审查」需先在侧栏向导确认加工方式 / 材料 / 批量，未确认时只提示并展开向导（不评分、不写会话）。3D 视图覆盖层提供同名两个入口；审查结果侧栏保留「⚙ 配置制造上下文」与「合并导出」，切换模块请回到工具栏或 3D 覆盖层。</p>
   <p><b>选择</b>：单击对象，右侧显示属性，可改图层 / 线型 / 颜色。</p>
   <p><b>夹点修改</b>：选中后实体上出现方块夹点，拖动端点/圆心/半径即可改形（Ctrl+Z 撤销）。</p>
   <p><b>移动</b>：选中后拖动整体移动；方向键微移（Shift 加速）；Delete 删除。</p>
   <p><b>复制</b>：选中后点“复制”或 Ctrl+D，自动偏移一份。</p>
   <p><b>绘图</b>：线 / 矩形 / 圆 / 圆弧 / 多段线 / 文字；多段线连续点击，双击或回车结束。</p>
   <p><b>捕捉</b>：绘图/标注取点时自动吸附 端点(绿□) / 中点(青△) / 交点(绿X) / 最近点(橙⊙)，工具栏“🧲 捕捉”可开关（默认开）。</p>
   <p><b>格式刷</b>：点“🖌 格式刷”→ 点源对象拾取其 颜色/线型/图层 → 再点目标对象应用（可连续刷多个；Esc 退出）。</p>
   <p><b>偏移</b>：先选中对象（可框选/多选）→ 点“⇉ 偏移”批量带入为偏移源；或在偏移工具下点击对象增/减源 → 移动鼠标选择偏移侧（橙色半透明预览实时跟随）→ 点空白生成等距副本；或<b>直接键入距离数字，按 Enter</b> 精确偏移。线按法向、圆/弧按半径增减、多段线按尖角连接、样条近似偏移；文字/标注等其他类型按光标方向平移副本。Esc 退出。</p>
   <p><b>复制/粘贴</b>：选中对象 → 点“⧉ 复制”（或 Ctrl+C 后 Ctrl+V / 📋粘贴）→ ghost 预览跟随光标移动 → <b>左键点击确定粘贴位置</b>（右键/Esc 取消）；Ctrl+D 为快速原位偏移复制。</p>
   <p><b>旋转</b>：先选中对象（可多选）→ 点“↻ 旋转”→ 点击<b>基点</b> → 移动鼠标预览旋转（橙色半透明 ghost 跟随光标转角）→ 点击应用；或<b>键入角度数字（°，正=逆时针，负=顺时针）按 Enter</b> 精确旋转。标注随其匿名块整体旋转，可撤销（Ctrl+Z）。</p>
   <p><b>列阵</b>：先选中对象（可多选）→ 点“▦ 列阵”→ 键盘输入 行数/列数/行距/列距（输入框内 Enter=确定）→ 批量生成 (行×列−1) 组副本；行距向右向上为正，负值反向；标注副本自动克隆独立匿名块，可整体撤销（Ctrl+Z）。</p>
   <p><b>注释</b>：尺寸标注含 对齐 / 水平 / 垂直 / 半径(R⌀) / 直径 / 角度 六种，均生成真 DIMENSION 实体 + 匿名块，可导出被其他 CAD 识别；另有引线（连续点击 + 输入文字）。</p>
   <p><b>框选与多选</b>：选择工具下在空白处按住左键拖出蓝色矩形，框内实体（包围盒与框相交）全部选中；Shift+点击 可在选集中增减；单击空白或 Esc 取消选中。平移请改用 中键/右键 或“✋ 平移”工具。</p>
   <p><b>复制 / 粘贴</b>：Ctrl+C 复制选中（可多选）；Ctrl+V 或“📋 粘贴”进入<b>放置模式</b>——半透明预览跟随光标，移动到目标位置后<b>左键点击落点</b>（右键/Esc 取消）。“⧉ 复制”/Ctrl+D 仍是复制并立即偏移一份。选中后可在右侧面板批量改 颜色/线型/图层，或 Delete 删除。</p>
   <p><b>取消选中</b>：选择工具下点击空白处，或按 Esc。</p>
   <p><b>撤销 / 重做</b>：Ctrl+Z / Ctrl+Y（或工具栏按钮）。</p>
   <p><b>保存</b>：“另存DXF”导出修改后的文件（含新建的标注与几何，R2000 格式）。</p>
   <p><b>图层</b>：单击图层名切换显示/隐藏，双击设为当前层（新实体归入该层）；点「图层/属性」标题可<b>折叠/展开</b>面板（状态自动记忆）；标题右侧 👁/🚫 一键<b>显示/隐藏全部图层</b>。工具栏「绘图」组有图层下拉框与「＋层」新建按钮，画图时可直接切换图层。点击图层行左侧的<b>颜色方块</b>弹出 AutoCAD 标准色板（ACI 1-255），点色块即应用为该图层颜色。</p>
   <p><b>DWG</b>：浏览器内 acadrust(WASM) 转 DXF，支持 R13~R2018。</p>
   <p><b>3D 模式（V1.3.3）</b>：工具栏「🧊 3D 视图」可随时切回当前模型；支持前/后/左/右/俯视与等轴测、PNG 截图，支持 STEP/STP · IGES/IGS · STL · OBJ · GLTF/GLB · PLY · DAE · 3MF · FBX。点选模型后可 移动(M)/旋转(R)/缩放(S)、改色、复制、删除、重置（↺），Ctrl+Z 撤销；编辑完成点「⬇ 导出 GLB」保存为通用格式。注意：.gltf 需内嵌资源（推荐 GLB）。</p>
   <p><b>AI 工程助手</b>：点工具栏「✨ AI 工程助手」打开面板，可解释当前审图问题、汇总设计与工艺风险、生成整改清单、解析技术要求和标题栏；草图与 3D 生成保留为 Beta。工艺相关分析只使用审图侧栏明确勾选的加工方式。</p>
   <p>${window.CAD_PUBLIC_AI_MODE === 'byok-only'
      ? '— <b>公开版 AI</b>：平台 AI 未公开提供，请使用自定义 OpenAI 兼容 API 或本地 Ollama。必须主动勾选数据发送确认后才能使用；确认仅在当前浏览器会话有效。'
      : '— <b>WorkBuddy 模型</b>：在线版锁定平台指定模型 <b>Hy3（混元思考）</b>。必须主动勾选数据发送确认后才能使用；确认仅在当前浏览器会话有效。'}</p>
   <p>— <b>2D 绘图</b>：输入文字描述 → 大模型输出几何 JSON → 自动插入当前图纸的 <b>AI_GEN</b> 图层（未打开文件时自动新建图纸），随后可用 偏移/列阵/标注/导出DXF 全套能力。</p>
   <p>— <b>3D 建模</b>：输入形体描述 → 生成 基本图元（box/cylinder/sphere/cone/torus）与 轮廓挤出（extrude）实体 → 加入 3D 场景（命名 AI_GEN_*），可 点选/变换/改色/导出 GLB。</p>
   <p>— <b>CORS 提示</b>：file:// 本地页面请求第三方 API 时 Origin 为 null，部分服务商可能拒绝；若报错请换支持 CORS 的服务商，或使用本地 Ollama（设置 <code>OLLAMA_ORIGINS=*</code>，Base URL 填 <code>http://localhost:11434/v1</code>）。AI 生成结果以 JSON 校验后入库，非法内容会被拦截并在面板中显示原始返回供调试。</p>`);

// 拖放
['dragover','drop'].forEach(ev=>stage.addEventListener(ev,async e=>{
  e.preventDefault();
  if (ev==='drop' && e.dataTransfer.files[0]){
    const f=e.dataTransfer.files[0];
    const exp = window.CADExperience;
    if (exp) exp.applyToolkit(exp.classify(f.name));
    if (isPDFFilename(f.name)){
      if (exp) exp.beginLoad(f);
      try { if (window.CADPDF) await CADPDF.openFile(f); if (exp) exp.loadDone(); }
      catch(err){ if (exp) exp.loadFail(String(err && err.message || err), f); else throw err; }
      return;
    }
    if (window.CADPDF && CADPDF.isActive()) CADPDF.close();
    if (isCAD3DFileName(f.name)){
      if (exp) exp.beginLoad(f);
      try { const c3d = await ensureCAD3DLoaded(); if (c3d) c3d.open(f); if (exp) exp.loadDone(); }
      catch(err){ if (exp) exp.loadFail(String(err && err.message || err), f); else throw err; }
      return;
    }
    const rd=new FileReader();
    if (exp) exp.beginLoad(f, rd);
    rd.onload=()=>{ detectAndLoad(rd.result,f.name); if (exp) exp.loadDone(); };
    rd.onerror=()=>{ if (exp) exp.loadFail('文件读取失败', f); };
    rd.readAsArrayBuffer(f);
  }
}));

// ---------- 模态 ----------
// DXF 文件名/实体文字/错误消息均为不可信输入，拼进 innerHTML 前必须转义
function escapeHtml(s){ return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function showModal(title,bodyHtml){
  document.getElementById('mTitle').textContent=title;
  document.getElementById('mBody').innerHTML=bodyHtml;
  document.getElementById('modal').classList.add('show');
}
document.getElementById('mClose').onclick=()=>document.getElementById('modal').classList.remove('show');

// ---------- 启动 ----------
window.addEventListener('resize',resize);
state._refScale=null;
state.offset={ents:[],typed:''};
state.rotate={base:null,typed:'',mouseAng:0};
resize();
updateZoomLabel();
updateUndoButtons();
