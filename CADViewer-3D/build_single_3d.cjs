// 构建单文件版 CADViewer-3D：将 4 个依赖 script 内联进 HTML
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

const dev = fs.readFileSync(path.join(DIR, 'CADViewer-3D-dev.html'), 'utf8');
const inline = [
  ['deps/package/build/three.min.js', false],
  ['deps/package/examples/js/controls/OrbitControls.js', false],
  ['deps/package/dist/occt-import-js.js', false],
  ['deps/occt_wasm_base64.js', false],
];

let out = dev;
for (const [rel] of inline) {
  const tag = `<script src="${rel}"></script>`;
  if (!out.includes(tag)) throw new Error('script tag not found: ' + tag);
  const code = fs.readFileSync(path.join(DIR, rel), 'utf8');
  // 防止代码中含 </script> 提前闭合
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  out = out.replace(tag, '<script>\n' + safe + '\n</script>');
}

const dest = path.join(DIR, 'CADViewer-3D.html');
fs.writeFileSync(dest, out);
console.log('BUILT:', dest, (fs.statSync(dest).size / 1048576).toFixed(2) + ' MB');
