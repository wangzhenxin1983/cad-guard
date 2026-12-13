// core/pdf-viewer.js — 查看型 PDF 图纸支持（V1.7.2）
// 设计约束：
//   - 纯本地解析：PDF 以 ArrayBuffer 读入，不离开浏览器；支持 file:// 与在线分包版。
//   - PDF.js 走 legacy UMD 全局 pdfjsLib；worker 源码由构建脚本以内联 text/plain 注入，
//     运行时以 Blob URL 形式交给 pdfjsLib.GlobalWorkerOptions.workerSrc（与 dwg-runtime 同构）。
//   - 在线分包版：pdf.min.js 由 build_online_split.cjs 抽成 pdf-runtime.<hash>.js，
//     首次打开 PDF 时由 CADLoadPDF() 懒加载；单文件版则直接内联，无需懒加载。
//   - 仅查看：分页渲染 + 缩放/平移/翻页 + 导出当前页 PNG。不做几何提取/标注/测量。
(function () {
  'use strict';

  var stage = null;
  var wrap = null;       // 滚动容器（overflow:auto）
  var canvas = null;     // 当前页画布
  var ctx = null;
  var bar = null;        // 顶部控制条
  var statusEl = null;   // 状态文字
  var overlay = null;    // 整个 PDF 视图层

  var pdfDoc = null;
  var numPages = 0;
  var pageNum = 1;
  var baseFit = 1;       // 适应宽度时的 scale
  var zoom = 1;          // 用户缩放倍率
  var renderTask = null;
  var renderSeq = 0;
  var openSeq = 0;
  var openedLabel = '';
  var libReady = false;

  function $(id) { return document.getElementById(id); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function readArrayBuffer(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = function () { rej(r.error || new Error('读取文件失败')); };
      r.readAsArrayBuffer(file);
    });
  }

  // 确保 PDF.js 主库可用（在线版可能尚未懒加载）
  async function ensureLib() {
    if (window.pdfjsLib && window.pdfjsLib.getDocument) {
      setupWorker();
      return;
    }
    if (typeof window.CADLoadPDF === 'function') {
      await window.CADLoadPDF();
      if (window.pdfjsLib && window.pdfjsLib.getDocument) { setupWorker(); return; }
    }
    throw new Error('PDF 引擎未加载：请使用最新成品，或检查网络后重试。');
  }

  // 将内联的 worker 源码转为 Blob URL（最稳健、跨 file:// 与在线）
  function setupWorker() {
    if (!window.pdfjsLib || !window.pdfjsLib.GlobalWorkerOptions) return;
    if (window.pdfjsLib.GlobalWorkerOptions.workerSrc) return;
    var wsrc = $('c3d-pdf-worker-src');
    var text = wsrc && wsrc.textContent ? wsrc.textContent.trim() : '';
    if (!text || text.indexOf('PDF_WORKER') >= 0) {
      // dev 回退：尝试相对路径（http 本地服务器有效）
      try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'deps/pdfjs/pdf.worker.js'; } catch (e) {}
      return;
    }
    try {
      var blob = new Blob([text], { type: 'application/javascript' });
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob);
    } catch (e) {
      // 极少数环境 Blob 失败则退回相对路径
      try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'deps/pdfjs/pdf.worker.js'; } catch (e2) {}
    }
  }

  function buildUI() {
    if (overlay) return;
    stage = $('stage');
    if (!stage) return;
    overlay = document.createElement('div');
    overlay.id = 'pdfOverlay';
    overlay.style.cssText = 'position:absolute;inset:0;display:none;flex-direction:column;background:#15181d;z-index:5;';

    bar = document.createElement('div');
    bar.style.cssText = 'display:flex;align-items:center;gap:6px;padding:6px 8px;background:#22272e;border-bottom:1px solid #3a414c;flex:0 0 auto;overflow-x:auto;';
    var btn = function (label, title, fn, id) {
      var b = document.createElement('button');
      b.className = 'tb'; b.style.cssText = 'background:#2b313a;color:#e6e9ef;border:1px solid #3a414c;border-radius:6px;padding:5px 10px;cursor:pointer;font-size:13px;white-space:nowrap;';
      b.textContent = label; if (title) b.title = title; if (id) b.id = id;
      b.onclick = fn; return b;
    };
    bar.appendChild(btn('‹ 上一页', '上一页', function () { goPage(pageNum - 1); }, 'pdfPrev'));
    statusEl = document.createElement('span');
    statusEl.style.cssText = 'color:#9aa4b2;font-size:12px;min-width:84px;text-align:center;white-space:nowrap;';
    bar.appendChild(statusEl);
    bar.appendChild(btn('下一页 ›', '下一页', function () { goPage(pageNum + 1); }, 'pdfNext'));
    bar.appendChild(btn('－', '缩小', function () { setZoom(zoom / 1.2); }, 'pdfZoomOut'));
    var zoomLabel = document.createElement('span');
    zoomLabel.id = 'pdfZoomLabel';
    zoomLabel.style.cssText = 'color:#9aa4b2;font-size:12px;min-width:46px;text-align:center;';
    bar.appendChild(zoomLabel);
    bar.appendChild(btn('＋', '放大', function () { setZoom(zoom * 1.2); }, 'pdfZoomIn'));
    bar.appendChild(btn('⤢ 适应宽度', '适应宽度', function () { zoom = 1; renderPage(); }, 'pdfFit'));
    bar.appendChild(btn('⬇ 导出PNG', '导出当前页为 PNG', exportPNG, 'pdfExport'));
    bar.appendChild(btn('✕ 关闭', '关闭 PDF 返回图纸', function () { close(); }, 'pdfClose'));

    wrap = document.createElement('div');
    wrap.style.cssText = 'flex:1;overflow:auto;position:relative;padding:12px;display:flex;justify-content:center;align-items:flex-start;';
    canvas = document.createElement('canvas');
    canvas.id = 'pdfCanvas';
    ctx = canvas.getContext('2d');
    wrap.appendChild(canvas);

    overlay.appendChild(bar);
    overlay.appendChild(wrap);
    stage.appendChild(overlay);

    // 拖拽平移 + 滚轮
    var dragging = false, lastX = 0, lastY = 0;
    canvas.addEventListener('pointerdown', function (e) {
      dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.style.cursor = 'grabbing';
      try { canvas.setPointerCapture(e.pointerId); } catch (x) {}
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      wrap.scrollLeft -= (e.clientX - lastX); wrap.scrollTop -= (e.clientY - lastY);
      lastX = e.clientX; lastY = e.clientY;
    });
    var endDrag = function (e) { dragging = false; canvas.style.cursor = 'grab'; try { canvas.releasePointerCapture(e.pointerId); } catch (x) {} };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.style.cursor = 'grab';
    wrap.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
      }
    }, { passive: false });
  }

  async function openFile(file) {
    if (!file) return false;
    if (!/\.pdf$/i.test(file.name)) return false;
    var seq = ++openSeq;
    try {
      buildUI();
      if (!overlay) throw new Error('PDF 视图初始化失败');
      setStatus('正在解析 ' + file.name + ' …');
      await ensureLib();
      if (seq !== openSeq) return false;
      var buf = await readArrayBuffer(file);
      if (seq !== openSeq) return false;
      // 释放旧文档
      if (pdfDoc && pdfDoc.destroy) { try { await pdfDoc.destroy(); } catch (e) {} }
      var nextDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;
      if (seq !== openSeq) {
        if (nextDoc && nextDoc.destroy) { try { await nextDoc.destroy(); } catch (e) {} }
        return false;
      }
      pdfDoc = nextDoc;
      numPages = pdfDoc.numPages;
      pageNum = 1; zoom = 1;
      overlay.style.display = 'flex';
      await renderPage();
      openedLabel = file.name + '（PDF）';
      var sf = $('stFile'); if (sf) sf.textContent = openedLabel;
      return true;
    } catch (e) {
      if (seq !== openSeq) return false;
      if (!pdfDoc && overlay) overlay.style.display = 'none';
      setStatus('PDF 打开失败：' + (e && e.message ? e.message : e));
      if (window.showModal) window.showModal('PDF 打开失败', '<p>' + escapeHtml(e && e.message ? e.message : String(e)) + '</p>');
      return false;
    }
  }

  function setStatus(t) { if (statusEl) statusEl.textContent = t; }

  async function renderPage() {
    if (!pdfDoc) return;
    var seq = ++renderSeq;
    var prevTask = renderTask;
    renderTask = null;
    if (prevTask && prevTask.cancel) {
      try { prevTask.cancel(); } catch (e) {}
      try { await prevTask.promise; } catch (e) {}
    }
    if (seq !== renderSeq || !pdfDoc) return;
    var page = await pdfDoc.getPage(pageNum);
    if (seq !== renderSeq || !pdfDoc) return;
    var dpr = window.devicePixelRatio || 1;
    var base = page.getViewport({ scale: 1 });
    // 适应宽度：以容器可视宽度为准
    var avail = (wrap.clientWidth || 800) - 24;
    baseFit = Math.max(0.05, avail / base.width);
    var scale = baseFit * zoom;
    var viewport = page.getViewport({ scale: scale * dpr });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    canvas.style.width = Math.round(viewport.width / dpr) + 'px';
    canvas.style.height = Math.round(viewport.height / dpr) + 'px';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    var task = page.render({ canvasContext: ctx, viewport: viewport });
    renderTask = task;
    try { await task.promise; } catch (e) { if (e && e.name !== 'RenderingCancelledException') throw e; }
    if (renderTask === task) renderTask = null;
    if (seq !== renderSeq) return;
    setStatus('第 ' + pageNum + ' / ' + numPages + ' 页');
    var zl = $('pdfZoomLabel'); if (zl) zl.textContent = Math.round(zoom * 100) + '%';
    if (typeof window.updateZoomLabel === 'function') { /* noop for pdf */ }
  }

  function fit() {
    if (!pdfDoc) return;
    zoom = 1;
    renderPage();
  }

  function goPage(n) {
    if (!pdfDoc) return;
    n = Math.max(1, Math.min(numPages, n | 0));
    if (n === pageNum) return;
    pageNum = n; renderPage();
  }
  function setZoom(z) { zoom = Math.max(0.2, Math.min(8, z)); renderPage(); }

  function exportPNG() {
    if (!canvas) return;
    try {
      var url = canvas.toDataURL('image/png');
      var a = document.createElement('a');
      a.href = url;
      a.download = 'pdf-page-' + pageNum + '.png';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) {
      if (window.showModal) window.showModal('导出失败', '<p>' + escapeHtml(e && e.message ? e.message : String(e)) + '</p>');
    }
  }

  function close() {
    openSeq++;
    renderSeq++;
    if (renderTask && renderTask.cancel) { try { renderTask.cancel(); } catch (e) {} renderTask = null; }
    if (pdfDoc && pdfDoc.destroy) { try { pdfDoc.destroy(); } catch (e) {} }
    pdfDoc = null; numPages = 0; pageNum = 1; zoom = 1;
    if (overlay) overlay.style.display = 'none';
    var sf = $('stFile'); if (sf && openedLabel && sf.textContent === openedLabel) sf.textContent = '无';
    openedLabel = '';
  }

  function isActive() { return !!(overlay && overlay.style.display !== 'none' && pdfDoc); }

  window.CADPDF = {
    openFile: openFile,
    close: close,
    isActive: isActive,
    goPage: goPage,
    setZoom: setZoom,
    fit: fit,
    exportPNG: exportPNG
  };
})();
