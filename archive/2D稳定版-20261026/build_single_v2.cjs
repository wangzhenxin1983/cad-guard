const fs = require('fs');
const DIR      = 'C:/Users/53667/WorkBuddy/工作/CAD浏览工具/';
const htmlPath = DIR + 'CADViewer-V2.html';
const rtPath   = DIR + 'dwg-runtime.js';
const outPath  = DIR + 'CADViewer-V2-单文件版.html';

let html = fs.readFileSync(htmlPath, 'utf8');
const rt  = fs.readFileSync(rtPath, 'utf8');

if (html.includes('__ACAD_WASM_B64')) { console.error('源 HTML 已内联，跳过'); process.exit(1); }
if (!html.includes('</body>')) { console.error('未找到 </body>'); process.exit(1); }
if (!html.includes("s.src = 'dwg-runtime.js'")) { console.error('源 HTML 未见 dwg-runtime.js 懒加载锚点'); process.exit(1); }

const banner = [
  '<script>',
  '/* ===== 内联 DWG 运行时（acadrust / Rust→WASM，MIT）—— 使本文件成为可双击打开的单一文件 ===== */',
  rt,
  '/* ===== 内联结束 ===== */',
  '</script>',
].join('\n');

html = html.replace('</body>', banner + '\n</body>');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`[out] ${outPath}  ${(html.length / 1048576).toFixed(2)}MB`);
