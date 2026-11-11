// CADReviewLayout —— 审图视图/图框识别 V0.2.0
// 只分析顶层实体，不修改图纸；将邻近几何聚类为视图，并把标注归到最近视图。
// V0.2.0 升级：增强 SKIP_LAYER 覆盖中文图框/标题栏变体 + gap 自适应 + 小簇合并 + 0 宽 bbox 过滤。
'use strict';
(function(){
  if (window.CADReviewLayout) return;
  const VERSION = '0.2.0';
  // V0.2: 补 外框|边框|FORMAT|圖框|標注（繁体）|圖框_外框|圖框_標題|图框外框|图框_外框线 等中文变体
  const SKIP_LAYER = /defpoints|图框|圖框|外框|边框|边框线|外框线|FORMAT|frame|title|border|table|\bdim\b|标注|標注|尺寸|中心线|中心線|center|hidden|虚线|虛線|text|文字|剖面线|hatch|填充|标题栏|標題栏|圖框_標題|圖框_外框|图框_标题|图框_外框/i;
  const ANNOTATION = new Set(['TEXT','MTEXT','DIMENSION','LEADER','TOLERANCE','ATTRIB','ATTDEF']);

  function getG(e, code){
    for (const g of ((e && e.groups) || [])) if (g[0] === code) return g[1];
    return null;
  }
  function n(v, d){
    const x = Number(v);
    return Number.isFinite(x) ? x : d;
  }
  function cleanLayer(e){
    return String(getG(e, 8) || '0').replace(/[\u200b-\u200f\ufeff\u00a0]/g, '').trim();
  }
  function xyPairs(e){
    const out = [];
    let x = null;
    for (const g of ((e && e.groups) || [])){
      if (g[0] === 10) x = n(g[1], null);
      else if (g[0] === 20 && x != null){
        const y = n(g[1], null);
        if (y != null) out.push([x, y]);
        x = null;
      }
    }
    return out;
  }
  function bboxFromPoints(pts){
    if (!pts || !pts.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts){
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
    return [x0, y0, x1, y1];
  }
  function bboxOfEntity(e){
    if (!e || !e.type) return null;
    const t = e.type;
    if (t === 'LINE'){
      return bboxFromPoints([[n(getG(e,10),0), n(getG(e,20),0)], [n(getG(e,11),0), n(getG(e,21),0)]]);
    }
    if (t === 'CIRCLE' || t === 'ARC'){
      const x = n(getG(e,10),0), y = n(getG(e,20),0), r = Math.abs(n(getG(e,40),0));
      return r > 0 ? [x-r,y-r,x+r,y+r] : [x,y,x,y];
    }
    if (t === 'TEXT' || t === 'MTEXT' || t === 'ATTRIB' || t === 'ATTDEF'){
      const x = n(getG(e,10),0), y = n(getG(e,20),0), h = Math.max(1, Math.abs(n(getG(e,40),2.5)));
      const text = String(getG(e,1) || getG(e,3) || '');
      const w = Math.max(h, text.length * h * 0.62);
      return [x, y-h, x+w, y+h];
    }
    if (t === 'DIMENSION'){
      const pts = [];
      for (const [cx,cy] of [[10,20],[11,21],[13,23],[14,24]]){
        const x = n(getG(e,cx),null), y = n(getG(e,cy),null);
        if (x != null && y != null) pts.push([x,y]);
      }
      return bboxFromPoints(pts);
    }
    return bboxFromPoints(xyPairs(e));
  }
  function unionBBox(a,b){
    if (!a) return b ? b.slice() : null;
    if (!b) return a.slice();
    return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
  }
  function center(b){ return [(b[0]+b[2])/2, (b[1]+b[3])/2]; }
  function inside(pt,b,m){ return pt[0] >= b[0]-m && pt[0] <= b[2]+m && pt[1] >= b[1]-m && pt[1] <= b[3]+m; }
  function pointRectDist(pt,b){
    const dx = Math.max(b[0]-pt[0], 0, pt[0]-b[2]);
    const dy = Math.max(b[1]-pt[1], 0, pt[1]-b[3]);
    return Math.hypot(dx,dy);
  }
  function gapBetween(a,b){
    const dx = Math.max(b[0]-a[2], 0, a[0]-b[2]);
    const dy = Math.max(b[1]-a[3], 0, a[1]-b[3]);
    return Math.hypot(dx,dy);
  }
  function isLayoutEntity(e){
    if (!e || !e.type) return false;
    if (SKIP_LAYER.test(cleanLayer(e))) return false;
    if (e.type === 'VIEWPORT' || e.type === 'XLINE' || e.type === 'RAY') return false;
    return true;
  }

  function build(model, options){
    const opts = options || {};
    const ents = (model && model.entities) || [];
    const boxes = [];
    const allPage = [];
    const entBox = new Map();
    for (const e of ents){
      const b = bboxOfEntity(e);
      if (!b) continue;
      entBox.set(e,b);
      allPage.push(b);
    }
    const page = unionBBox(null, bboxFromPoints(allPage.map(b => [[b[0],b[1]],[b[2],b[3]]]).flat()));
    if (!page) return emptyLayout();

    const pageW = Math.max(page[2]-page[0], 1);
    const pageH = Math.max(page[3]-page[1], 1);
    const diag = Math.hypot(pageW,pageH);

    const items = [];
    for (const e of ents){
      if (!isLayoutEntity(e)) continue;
      if (ANNOTATION.has(e.type)) continue;
      const b = entBox.get(e);
      if (!b) continue;
      const bw = b[2]-b[0], bh = b[3]-b[1];
      if (bw <= 0 && bh <= 0) continue;  // V0.2: 只过滤真·点实体（线/圆弧的 bbox 允许一维退化）
      if (bw > pageW * 0.82 && bh > pageH * 0.82) continue; // 图框/整页边框
      items.push({ e, b });
    }
    if (!items.length) return emptyLayout();

    // V0.2: gap 自适应——先按默认值跑一次，若视图过多则收紧，过少则放宽
    let gap = Math.max(1, Number(opts.gap) || Math.max(5, Math.min(200, diag * 0.015)));
    function clusterWith(g){
      items.sort((a,b) => a.b[0]-b.b[0]);
      const parent = items.map((_,i) => i);
      const find = i => { while (parent[i] !== i){ parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
      const unite = (a,b) => { a=find(a); b=find(b); if (a!==b) parent[b]=a; };
      for (let i=0; i<items.length; i++){
        const a = items[i].b;
        for (let j=i+1; j<items.length; j++){
          const b = items[j].b;
          if (b[0] > a[2] + g) break;
          if (gapBetween(a,b) <= g) unite(i,j);
        }
      }
      const comps = new Map();
      for (let i=0; i<items.length; i++){
        const r = find(i);
        if (!comps.has(r)) comps.set(r, []);
        comps.get(r).push(items[i]);
      }
      const raw = [];
      for (const comp of comps.values()){
        const bb = comp.reduce((u,it) => unionBBox(u,it.b), null);
        if (bb && bb[2] > bb[0] && bb[3] > bb[1]) raw.push({ bbox: bb, entities: comp.map(it=>it.e) });
      }
      return raw;
    }

    let rawViews = clusterWith(gap);
    // V0.2: 自适应迭代——视图过多说明 gap 太小，过少说明 gap 太大
    if (!opts.gap){
      let iter = 0;
      while (iter++ < 3){
        if (rawViews.length > 6 && gap > 0.5){
          gap = Math.max(0.5, gap * 0.6);
          rawViews = clusterWith(gap);
        } else if (rawViews.length <= 1 && gap < diag * 0.04){
          gap = Math.min(diag * 0.04, gap * 1.8);
          rawViews = clusterWith(gap);
        } else break;
      }
    }

    // V0.2: 小簇合并——geometryCount < 3 的视图并入最近大视图
    if (rawViews.length > 1){
      rawViews.sort((a,b) => (b.entities.length - a.entities.length));
      const keepers = rawViews.filter(v => v.entities.length >= 3);
      const tiny = rawViews.filter(v => v.entities.length < 3);
      const finalViews = [...keepers];
      for (const t of tiny){
        let best = null, bestD = Infinity;
        for (const k of finalViews){
          const d = gapBetween(t.bbox, k.bbox);
          if (d < bestD){ bestD = d; best = k; }
        }
        if (best){
          best.bbox = unionBBox(best.bbox, t.bbox);
          best.entities.push(...t.entities);
        } else {
          finalViews.push(t);
        }
      }
      rawViews = finalViews;
    }

    rawViews.sort((a,b) => (b.bbox[3]-a.bbox[3]) || (a.bbox[0]-b.bbox[0]));
    const viewOf = new WeakMap();
    const views = rawViews.map((v,i) => {
      const id = 'V' + (i+1);
      for (const e of v.entities) viewOf.set(e,id);
      return { id, index:i+1, bbox:v.bbox, geometryCount:v.entities.length, annotationCount:0, textCount:0, layers:[] };
    });
    const byId = new Map(views.map(v => [v.id,v]));
    function nearestView(e){
      const b = entBox.get(e);
      if (!b) return null;
      const c = center(b);
      const containing = views.filter(v => inside(c,v.bbox,gap));
      if (containing.length) containing.sort((a,b) => (a.bbox[2]-a.bbox[0])*(a.bbox[3]-a.bbox[1]) - (b.bbox[2]-b.bbox[0])*(b.bbox[3]-b.bbox[1]));
      const pool = containing.length ? containing : views;
      let best = null, bestD = Infinity;
      for (const v of pool){
        const d = pointRectDist(c,v.bbox);
        if (d < bestD){ bestD=d; best=v; }
      }
      const maxAssign = Math.max(gap * 5, diag * 0.18);
      return best && bestD <= maxAssign ? best : null;
    }
    for (const e of ents){
      if (viewOf.has(e)) continue;
      if (!ANNOTATION.has(e.type) && SKIP_LAYER.test(cleanLayer(e))) continue;
      const v = nearestView(e);
      if (v) viewOf.set(e,v.id);
    }
    for (const e of ents){
      const id = viewOf.get(e);
      if (!id || !byId.has(id)) continue;
      const v = byId.get(id);
      if (ANNOTATION.has(e.type)) v.annotationCount++;
      if (e.type === 'TEXT' || e.type === 'MTEXT' || e.type === 'ATTRIB' || e.type === 'ATTDEF') v.textCount++;
      const layer = cleanLayer(e);
      if (!v.layers.includes(layer)) v.layers.push(layer);
    }
    const layout = {
      version: VERSION,
      views,
      page,
      gap,
      viewOf: e => viewOf.get(e) || null,
      sameView: (a,b) => {
        const va = viewOf.get(a), vb = viewOf.get(b);
        return va && vb ? va === vb : null;
      },
      viewForPoint: (x,y) => {
        const pt = [Number(x), Number(y)];
        let best = null, bestD = Infinity;
        for (const v of views){
          if (inside(pt,v.bbox,gap)) return v.id;
          const d = pointRectDist(pt,v.bbox);
          if (d < bestD){ bestD=d; best=v; }
        }
        return best && bestD <= Math.max(gap * 5, diag * 0.18) ? best.id : null;
      },
      summary: () => ({ views: views.length, entities: viewOf.size, gap, page }),
    };
    return layout;
  }

  function emptyLayout(){
    return {
      version: VERSION, views: [], page: null, gap: 0,
      viewOf: () => null, sameView: () => null, viewForPoint: () => null,
      summary: () => ({ views: 0, entities: 0, gap: 0, page: null }),
    };
  }

  window.CADReviewLayout = { version: VERSION, build, bboxOfEntity, SKIP_LAYER };
})();