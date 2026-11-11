// 在线分包版构建：three.min.js / occt-import-js.js / occt_wasm_base64.js 不内联，
// 单独放在 online/dist/ 下按需加载。业务模块 + DWG runtime 仍内联。
// 输出: online/index.html + online/dist/{three.min.js, occt-import-js.js, occt_wasm_base64.js}
//       online/release-info-online.json
//
// 与 build_single_all.cjs 关系: 离线单文件版保留（本地/受限环境），
// 在线分包版单独产出（首屏压缩传输体积下降 ~82%）。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const ROOT = path.join(DIR, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = pkg.version;
const BUILD_TIME = new Date().toISOString();

function gitValue(args, fallback){
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout || '').trim() || fallback : fallback;
}
const gitCommit = gitValue(['rev-parse', 'HEAD'], null);
const gitTag = gitValue(['describe', '--tags', '--exact-match', '--abbrev=0'], null);
const gitDirty = gitValue(['status', '--porcelain', '--untracked-files=no'], '') !== '';

// ---- 输出目录 ----
const ONLINE_DIR = path.join(ROOT, 'online');
const ONLINE_DIST = path.join(ONLINE_DIR, 'dist');
fs.mkdirSync(ONLINE_DIST, { recursive: true });

// ---- 读 dev.html ----
let html = fs.readFileSync(path.join(DIR, 'CADViewer-V3-dev.html'), 'utf8');
html = html.split('__BUILD_TIME__').join(BUILD_TIME);

// ---- DWG runtime 内联（和单文件版一样） ----
const enginePath = path.join(DIR, '..', 'dwg-runtime.js');
const engine = fs.readFileSync(enginePath, 'utf8');
const engineTag = '<script type="text/plain" id="c3d-dwg-runtime-src">\n' + engine + '\n</script>';
const loaderOld = "      s.src = 'dwg-runtime.js';";
const loaderNew = [
  "      const _eng = document.getElementById('c3d-dwg-runtime-src');",
  "      if (_eng){",
  "        s.textContent = _eng.textContent;",
  "        document.head.appendChild(s);",
  "        if (window.__dwgRuntime) resolve(window.__dwgRuntime);",
  "        else reject(new Error('内置 DWG 引擎数据异常'));",
  "      } else {",
  "        s.src = 'dwg-runtime.js';",
  "      }"
].join('\n');
const threeTag = '<script src="deps/package/build/three.min.js"></script>';
if (!html.includes(threeTag)) throw new Error('three tag not found');
html = html.replace(threeTag, engineTag + '\n' + threeTag);

// ---- 大依赖列表：拆出去不内联 ----
// 这三个合计 ~10.34 MB（three 0.58 + occt 0.09 + occt_wasm_base64 9.67）
// 占单文件 82%，拆出去后 HTML 只剩 ~2.2 MB
const BIG_DEPS = [
  'deps/package/build/three.min.js',
  'deps/package/dist/occt-import-js.js',
  'deps/occt_wasm_base64.js',
];

// 复制到 online/dist/，HTML 里保留 script src 标签但改路径
for (const rel of BIG_DEPS){
  const srcPath = path.join(DIR, rel);
  const fileName = path.basename(rel);
  const destPath = path.join(ONLINE_DIST, fileName);
  fs.copyFileSync(srcPath, destPath);
  // 把 HTML 里原来的 deps/package/.../xxx.js 改成 dist/xxx.js
  const oldTag = `<script src="${rel}"></script>`;
  const newTag = `<script src="dist/${fileName}"></script>`;
  if (html.includes(oldTag)){
    html = html.replace(oldTag, newTag);
  }
}

// ---- 内联列表（除了三个大依赖外，其他全部内联）----
const inlines = [
  'cad2d_module.js',
  // 注意 three.min.js / occt-import-js.js / occt_wasm_base64.js 已从这里移除
  'deps/package/examples/js/controls/OrbitControls.js',
  'deps/package/examples/js/libs/fflate.min.js',
  'deps/package/examples/js/loaders/TGALoader.js',
  'deps/package/examples/js/loaders/STLLoader.js',
  'deps/package/examples/js/loaders/OBJLoader.js',
  'deps/package/examples/js/loaders/GLTFLoader.js',
  'deps/package/examples/js/loaders/PLYLoader.js',
  'deps/package/examples/js/loaders/ColladaLoader.js',
  'deps/package/examples/js/loaders/3MFLoader.js',
  'deps/package/examples/js/loaders/FBXLoader.js',
  'deps/package/examples/js/controls/TransformControls.js',
  'deps/package/examples/js/exporters/GLTFExporter.js',
  'deps/package/examples/js/exporters/STLExporter.js',
  'deps/package/examples/js/exporters/OBJExporter.js',
  'c3d_module.js',
  'wbc_sdk.global.js',
  'ai_module.js',
  'review_layout.js',
  'review_module.js',
];

for (const rel of inlines) {
  const oldTag = `<script src="${rel}"></script>`;
  // online 版 three.min.js 的路径已经被改成 dist/three.min.js，跳过
  if (!html.includes(oldTag)) continue;
  let code = fs.readFileSync(path.join(DIR, rel), 'utf8');
  if (rel === 'cad2d_module.js'){
    if (!code.includes(loaderOld)) throw new Error('dwg lazy loader not found in cad2d_module.js');
    code = code.replace(loaderOld, loaderNew);
  }
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  html = html.replace(oldTag, () => '<script>\n' + safe + '\n</script>');
}

if (html.includes('__APP_VERSION__') || html.includes('__BUILD_TIME__')) throw new Error('成品仍含未替换的构建占位符');
for (const marker of ['CADAI', 'wbpk_REMOVED']){
  if (!html.includes(marker)) throw new Error('成品缺少关键标记: ' + marker);
}

// ---- 输出 ----
const htmlOut = path.join(ONLINE_DIR, 'index.html');
fs.writeFileSync(htmlOut, html, 'utf8');

const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const md5 = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const stat = f => fs.statSync(f).size;

const distFiles = fs.readdirSync(ONLINE_DIST).map(f => path.join(ONLINE_DIST, f));
const allFiles = [htmlOut, ...distFiles];

const info = {
  name: 'CADViewer-在线分包版',
  version: APP_VERSION,
  buildTime: BUILD_TIME,
  builtAt: BUILD_TIME,
  gitCommit, gitTag, gitDirty,
  sha256: sha256(htmlOut),
  totalSize: allFiles.reduce((s, f) => s + stat(f), 0),
  htmlSize: stat(htmlOut),
  distFiles: distFiles.map(f => ({
    path: path.relative(ONLINE_DIR, f).replace(/\\/g, '/'),
    size: stat(f), sha256: sha256(f),
  })),
};
fs.writeFileSync(path.join(ONLINE_DIR, 'release-info-online.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');

console.log('==== CAD Guard Online Split Build ====');
console.log('BUILT:', htmlOut, (info.htmlSize/1048576).toFixed(2) + ' MB (HTML)');
console.log('DIST:');
for (const d of info.distFiles) console.log('  ' + d.path + '  ' + (d.size/1048576).toFixed(2) + ' MB');
console.log('TOTAL:', (info.totalSize/1048576).toFixed(2), 'MB（在线传输按需加载，首屏仅 HTML 2.2 MB）');
console.log('SHA-256:', info.sha256);
console.log('GIT:', gitCommit?.slice(0,8) || 'unknown', gitTag || 'untagged', gitDirty ? 'dirty' : 'clean');
console.log('INFO:', path.join(ONLINE_DIR, 'release-info-online.json'));
