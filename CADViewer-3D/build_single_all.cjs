// 构建全能版单文件：内联 DWG 运行时、three.js、OCCT WASM 和业务模块
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const DIR = __dirname;
const ROOT = path.join(DIR, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = pkg.version;
const BUILD_TIME = new Date().toISOString();

let out = fs.readFileSync(path.join(DIR, 'CADViewer-V3-dev.html'), 'utf8');
if (!out.includes('V' + APP_VERSION)) throw new Error('页面版本与 package.json 不一致: ' + APP_VERSION);
out = out.split('__BUILD_TIME__').join(BUILD_TIME);

// ---- DWG 引擎内联（V2 原为懒加载同目录 dwg-runtime.js；单文件版必须内联，否则换目录后 DWG 打不开）----
const enginePath = path.join(DIR, '..', 'dwg-runtime.js');
const engine = fs.readFileSync(enginePath, 'utf8');
if (/<\/script/i.test(engine)) throw new Error('dwg-runtime.js 含 </script>，需先转义');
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
if (!out.includes(threeTag)) throw new Error('three tag not found');
out = out.replace(threeTag, engineTag + '\n' + threeTag);

const inlines = [
  'cad2d_module.js',
  'deps/package/build/three.min.js',
  'deps/package/examples/js/controls/OrbitControls.js',
  // fflate：3MF/FBX/AMF/VTK 等加载器依赖全局 fflate，必须在其之前
  'deps/package/examples/js/libs/fflate.min.js',
  // TGALoader：ColladaLoader 的 TGA 贴图依赖，必须在其之前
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
  'deps/package/dist/occt-import-js.js',
  'deps/occt_wasm_base64.js',
  'c3d_module.js',
  // AI 绘图模块：面板 + LLM 调用 + 2D/3D 几何生成，依赖 DOM 与 CAD3D
  'ai_module.js',
  // 审图视图/图框识别：提供跨视图隔离
  'review_layout.js',
  // 机械图纸硬规则审查：只读 model，纯本地
  'review_module.js',
];
for (const rel of inlines) {
  const tag = `<script src="${rel}"></script>`;
  if (!out.includes(tag)) throw new Error('script tag not found: ' + tag);
  let code = fs.readFileSync(path.join(DIR, rel), 'utf8');
  if (rel === 'cad2d_module.js'){
    if (!code.includes(loaderOld)) throw new Error('dwg lazy loader not found in cad2d_module.js');
    code = code.replace(loaderOld, loaderNew);
  }
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  // 用函数替换，避免 fflate 等源码中的 $ 序列（如 $'、$&）被 replace 当作特殊占位符
  out = out.replace(tag, () => '<script>\n' + safe + '\n</script>');
}

if (out.includes('__APP_VERSION__') || out.includes('__BUILD_TIME__')) throw new Error('成品仍含未替换的构建占位符');
const dest = path.join(ROOT, 'CADViewer-全能版.html');
const MIRROR = path.join(ROOT, 'CAD编辑器.html');
const releaseDir = path.join(ROOT, 'release');
fs.mkdirSync(releaseDir, { recursive: true });
const archive = path.join(releaseDir, 'CADViewer-全能版-' + APP_VERSION + '.html');
fs.writeFileSync(dest, out, 'utf8');
fs.copyFileSync(dest, MIRROR);
fs.copyFileSync(dest, archive);
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const md5 = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const stat = f => fs.statSync(f).size;
const canonical = { path: path.relative(ROOT, dest).replace(/\\/g, '/'), size: stat(dest), sha256: sha256(dest), md5: md5(dest) };
const mirror = { path: path.relative(ROOT, MIRROR).replace(/\\/g, '/'), size: stat(MIRROR), sha256: sha256(MIRROR), md5: md5(MIRROR) };
const archived = { path: path.relative(ROOT, archive).replace(/\\/g, '/'), size: stat(archive), sha256: sha256(archive), md5: md5(archive) };
if (canonical.sha256 !== mirror.sha256 || canonical.sha256 !== archived.sha256) throw new Error('发布副本哈希不一致，禁止交付');
const info = { name: 'CADViewer-全能版', version: APP_VERSION, builtAt: BUILD_TIME, files: { canonical, mirror, archive: archived } };
fs.writeFileSync(path.join(releaseDir, 'release-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
console.log('BUILT:', dest, (canonical.size / 1048576).toFixed(2) + ' MB');
console.log('MIRROR:', MIRROR);
console.log('ARCHIVE:', archive);
console.log('SHA-256:', canonical.sha256);
console.log('BUILD INFO:', path.join(releaseDir, 'release-info.json'));
