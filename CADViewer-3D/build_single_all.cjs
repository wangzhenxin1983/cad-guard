// 构建全能版单文件：内联 DWG 运行时、three.js、OCCT WASM 和业务模块
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const DIR = __dirname;
const ROOT = path.join(DIR, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = pkg.version;
const BUILD_TIME = new Date().toISOString();
const PUBLISH_ONLINE = process.argv.includes('--publish-online');

function gitValue(args, fallback){
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout || '').trim() || fallback : fallback;
}
const gitCommit = gitValue(['rev-parse', 'HEAD'], null);
const gitTag = gitValue(['describe', '--tags', '--exact-match', '--abbrev=0'], null);
const gitDirty = gitValue(['status', '--porcelain', '--untracked-files=no'], '') !== '';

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
  'deps/package/examples/js/exporters/STLExporter.js',
  'deps/package/examples/js/exporters/OBJExporter.js',
  'deps/package/dist/occt-import-js.js',
  'deps/occt_wasm_base64.js',
  'c3d_module.js',
  // WorkBuddy 云服务 SDK：必须先于 ai_module.js，加载期不发起网络请求
  'wbc_sdk.global.js',
  // AI 工程助手：审图解释/整改建议 + 受控 2D/3D 生成 Beta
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
  // 用函数替换，避免 fflate 等源码中的 $ 序列）
  out = out.replace(tag, () => '<script>\n' + safe + '\n</script>');
}

if (out.includes('__APP_VERSION__') || out.includes('__BUILD_TIME__')) throw new Error('成品仍含未替换的构建占位符');
for (const marker of ['CADAI', 'wbpk_REMOVED']){
  if (!out.includes(marker)) throw new Error('成品缺少关键标记: ' + marker + '（模块内联不完整，禁止交付）');
}

const dest = path.join(ROOT, 'CADViewer-全能版.html');
const releaseDir = path.join(ROOT, 'release');
fs.mkdirSync(releaseDir, { recursive: true });
const archive = path.join(releaseDir, 'CADViewer-全能版-' + APP_VERSION + '.html');
fs.writeFileSync(dest, out, 'utf8');
fs.copyFileSync(dest, archive);

const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const md5 = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const stat = f => fs.statSync(f).size;
const fileInfo = f => ({
  path: path.relative(ROOT, f).replace(/\\/g, '/'),
  size: stat(f), sha256: sha256(f), md5: md5(f),
});
const canonical = fileInfo(dest);
const archived = fileInfo(archive);
if (canonical.sha256 !== archived.sha256) throw new Error('成品与版本归档哈希不一致，禁止交付');
for (const f of [dest, archive]){
  const t = fs.readFileSync(f, 'utf8');
  for (const marker of ['CADAI', 'wbpk_REMOVED']){
    if (!t.includes(marker)) throw new Error('发布副本缺少关键标记 ' + marker + ': ' + f);
  }
}

const deploymentTargets = [];
if (PUBLISH_ONLINE){
  const targetDir = process.env.CAD_ONLINE_OUTPUT_DIR
    ? path.resolve(process.env.CAD_ONLINE_OUTPUT_DIR)
    : path.join(ROOT, '..', 'CAD编辑器在线版');
  const onlineFile = path.join(targetDir, 'index.html');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(dest, onlineFile);
  const onlineSha = sha256(onlineFile);
  if (onlineSha !== canonical.sha256) throw new Error('线上发布副本哈希不一致，禁止交付');
  deploymentTargets.push({
    id: 'workbuddy-online',
    fileName: 'index.html',
    publishedAt: BUILD_TIME,
    sha256: onlineSha,
  });
  console.log('ONLINE:', onlineFile);
} else {
  console.log('ONLINE: 跳过（使用 npm run publish:online 显式发布）');
}

const info = {
  name: 'CADViewer-全能版',
  version: APP_VERSION,
  buildTime: BUILD_TIME,
  builtAt: BUILD_TIME,
  gitCommit,
  gitTag,
  gitDirty,
  sha256: canonical.sha256,
  files: { canonical, archive: archived },
  deploymentTargets,
};
fs.writeFileSync(path.join(releaseDir, 'release-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
console.log('BUILT:', dest, (canonical.size / 1048576).toFixed(2) + ' MB');
console.log('ARCHIVE:', archive);
console.log('SHA-256:', canonical.sha256);
console.log('GIT:', gitCommit || 'unknown', gitTag || 'untagged', gitDirty ? 'dirty' : 'clean');
console.log('BUILD INFO:', path.join(releaseDir, 'release-info.json'));
