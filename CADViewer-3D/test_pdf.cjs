// test_pdf.cjs — 查看型 PDF 图纸回归测试
// 生成多页示例 PDF → 用 Playwright 打开单文件成品 → 断言渲染/翻页/缩放/关闭。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveEdge, resolvePlaywright, pageUrl } = require('./test_helpers.cjs');
const { chromium } = resolvePlaywright();
const EDGE = resolveEdge();

// ---------- 生成最小有效多页 PDF（无第三方依赖） ----------
function buildSamplePDF() {
  const pages = ['Page 1 / CAD Viewer', 'Page 2 / PDF 支持', 'Page 3 / 审图'];
  const objs = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push('<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>');
  // 每页：Page + Content + Font（共享 9 号字体对象）
  const content = (txt) =>
    'BT /F1 28 Tf 50 770 Td (' + txt + ') Tj ET\n' +
    '1 0 0 RG 3 w 50 700 m 360 700 l 360 470 l 50 470 l 50 700 l S\n' +
    '0 0 1 RG 2 w 90 640 m 320 640 l 320 510 l 90 510 l 90 640 l S';
  const pageObj = (contentRef) =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents ' + contentRef + ' 0 R >>';
  const streamObj = (body) => {
    const b = Buffer.from(body, 'latin1');
    return '<< /Length ' + b.length + ' >>\nstream\n' + body + '\nendstream';
  };
  objs.push(pageObj(4)); objs.push(streamObj(content(pages[0])));
  objs.push(pageObj(6)); objs.push(streamObj(content(pages[1])));
  objs.push(pageObj(8)); objs.push(streamObj(content(pages[2])));
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets[i] = Buffer.byteLength(pdf, 'latin1');
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n';
  });
  const xrefStart = Buffer.byteLength(pdf, 'latin1');
  const n = objs.length + 1;
  let xref = 'xref\n0 ' + n + '\n';
  xref += '0000000000 65535 f \n';
  for (let i = 0; i < objs.length; i++) {
    xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += xref;
  pdf += 'trailer\n<< /Size ' + n + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF';
  return Buffer.from(pdf, 'latin1');
}

const SHOT_DIR = 'C:/Users/53667/workbuddy_shots';

function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name);
  if (!cond) process.exitCode = 1;
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const pdfPath = path.join(os.tmpdir(), 'cad_pdf_sample_' + Date.now() + '.pdf');
  fs.writeFileSync(pdfPath, buildSamplePDF());
  console.log('sample PDF →', pdfPath, fs.statSync(pdfPath).size, 'bytes');

  const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push('console:' + m.text()); });

  await page.goto(pageUrl('CADViewer-全能版.html'), { waitUntil: 'load' });
  await page.waitForFunction(() => window.CADPDF && document.getElementById('fileInput'), null, { timeout: 30000 });

  // 打开 PDF
  await page.setInputFiles('#fileInput', pdfPath);
  await page.waitForFunction(() => {
    const ov = document.getElementById('pdfOverlay');
    const st = document.getElementById('stFile');
    return ov && ov.style.display !== 'none' && st && /PDF/.test(st.textContent);
  }, null, { timeout: 30000 });
  check('PDF 查看层已显示', true);

  // 状态显示第 1 / 3 页
  const status1 = await page.textContent('#pdfOverlay > div');
  check('状态显示第 1 / 3 页', /第\s*1\s*\/\s*3\s*页/.test(status1 || ''));

  // 画布真实渲染（存在非白像素）
  const nonWhite = await page.evaluate(() => {
    const c = document.getElementById('pdfCanvas');
    if (!c || !c.width) return -1;
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let nw = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) { nw++; if (nw > 50) break; }
    }
    return nw;
  });
  check('画布已渲染（非白像素>50）', nonWhite > 50);

  // 翻到下一页
  await page.click('#pdfNext');
  await page.waitForFunction(() => /第\s*2\s*\/\s*3\s*页/.test(document.querySelector('#pdfOverlay > div').textContent || ''), null, { timeout: 10000 });
  check('翻页到 2 / 3', true);

  // 放大
  const zoomBefore = await page.textContent('#pdfZoomLabel');
  await page.click('#pdfZoomIn');
  await page.waitForTimeout(400);
  const zoomAfter = await page.textContent('#pdfZoomLabel');
  check('缩放比例变化', zoomBefore !== zoomAfter);

  await page.screenshot({ path: path.join(SHOT_DIR, 'pdf_view.png') });

  // 关闭
  await page.click('#pdfClose');
  await page.waitForFunction(() => {
    const ov = document.getElementById('pdfOverlay');
    return !ov || ov.style.display === 'none';
  }, null, { timeout: 10000 });
  check('关闭 PDF 查看层', true);

  // CADPDF.fit() 接口存在 + 打开损坏 PDF 不残留遮罩
  const badPdf = path.join(os.tmpdir(), 'cad_pdf_broken_' + Date.now() + '.pdf');
  fs.writeFileSync(badPdf, 'NOT_A_VALID_PDF');
  await page.setInputFiles('#fileInput', badPdf);
  await page.waitForTimeout(800);
  const brokenState = await page.evaluate(() => {
    const ov = document.getElementById('pdfOverlay');
    const hidden = !ov || ov.style.display === 'none';
    const m = document.getElementById('modal');
    if (m) m.classList.remove('show');
    return { hidden, active: window.CADPDF.isActive(), hasFit: typeof window.CADPDF.fit === 'function' };
  });
  try { fs.unlinkSync(badPdf); } catch(_e){}
  check('CADPDF 暴露 fit() 且损坏 PDF 不残留遮罩', brokenState.hasFit && brokenState.hidden && !brokenState.active);

  // 关闭后仍可打开 DXF（回归：PDF 激活态清理）
  check('无页面运行错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  console.log('PDF TEST DONE. exitCode =', process.exitCode || 0);
})().catch(e => { console.error('TEST CRASH:', e); process.exit(1); });
