// 构建全能版单文件：按 modules.cjs 顺序内联全部业务模块、three.js、OCCT WASM。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { MODULES } = require('./modules.cjs');
const DIR = __dirname;
const ROOT = path.join(DIR, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = pkg.version;
const BUILD_TIME = new Date().toISOString();

function gitValue(args, fallback){
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout || '').trim() || fallback : fallback;
}
function gitSourceDirty(){
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return true;
  return String(r.stdout || '').split(/\r?\n/).filter(Boolean).some(line => {
    const p = line.slice(3).trim().replace(/^"|"$/g, '');
    return !(
      p === 'CADViewer-全能版.html' ||
      p === 'release/release-info.json' ||
      p.startsWith('release/CADViewer-全能版-') ||
      p === 'online/index.html' ||
      p === 'online/release-info-online.json' ||
      p.startsWith('online/dist/') ||
      p.startsWith('_tmp_') ||
      p === '.wrangler-home/' ||
      p === '.gitignore'
    );
  });
}
const gitCommit = gitValue(['rev-parse', 'HEAD'], null);
const gitTag = gitValue(['describe', '--tags', '--exact-match', '--abbrev=0'], null);
const gitDirty = gitSourceDirty();

let out = fs.readFileSync(path.join(DIR, 'CADViewer-V3-dev.html'), 'utf8');
if (!out.includes('V' + APP_VERSION)) throw new Error('页面版本与 package.json 不一致: ' + APP_VERSION);
out = out.split('__BUILD_TIME__').join(BUILD_TIME);
out = out.split('__DEPLOYMENT_MODE__').join('single-file');

const engine = fs.readFileSync(path.join(ROOT, 'dwg-runtime.js'), 'utf8');
if (/<\/script/i.test(engine)) throw new Error('dwg-runtime.js 含未转义的 </script>');
const engineTag = '<script type="text/plain" id="c3d-dwg-runtime-src">\n' + engine + '\n</script>';
// PDF worker 源码内联（查看型 PDF 图纸）：运行时转为 Blob URL 交给 pdf.js，file:// 与在线均可用
const pdfWorker = fs.readFileSync(path.join(DIR, 'deps/pdfjs/pdf.worker.js'), 'utf8');
if (/<\/script/i.test(pdfWorker)) throw new Error('pdf.worker.js 含未转义的 </script>');
const pdfWorkerTag = '<script type="text/plain" id="c3d-pdf-worker-src">\n' + pdfWorker + '\n</script>';
out = out.replace(/<script type="text\/plain" id="c3d-pdf-worker-src">[\s\S]*?<\/script>/, () => pdfWorkerTag);
const first3D = MODULES.find(m => m.lazy3D);
if (!first3D) throw new Error('modules.cjs 未声明 lazy3D 模块');
const first3DTag = '<script src="' + first3D.src + '"></script>';
if (!out.includes(first3DTag)) throw new Error('首个 3D 模块标签不存在');
out = out.replace(first3DTag, () => engineTag + '\n' + first3DTag);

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

for (const m of MODULES){
  const tag = '<script src="' + m.src + '"></script>';
  if (!out.includes(tag)) throw new Error('script tag not found: ' + tag);
  let code = fs.readFileSync(path.join(DIR, m.src), 'utf8');
  if (m.src === 'core/drawing-model.js'){
    if (!code.includes(loaderOld)) throw new Error('dwg lazy loader not found');
    code = code.replace(loaderOld, loaderNew);
  }
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  out = out.replace(tag, function(){ return '<script>\n' + safe + '\n</script>'; });
}
if (out.includes('__APP_VERSION__') || out.includes('__BUILD_TIME__') || out.includes('__DEPLOYMENT_MODE__')) throw new Error('成品仍含未替换占位符');
for (const marker of ['CADAI', 'CADReview', 'CAD3D', 'CADPDF', 'wbpk_REMOVED']){
  if (!out.includes(marker)) throw new Error('成品缺少关键标记: ' + marker);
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
const fileInfo = f => ({ path: path.relative(ROOT, f).replace(/\\/g, '/'), size: stat(f), sha256: sha256(f), md5: md5(f) });
const canonical = fileInfo(dest);
const archived = fileInfo(archive);
if (canonical.sha256 !== archived.sha256) throw new Error('成品与版本归档哈希不一致');
const info = {
  name: 'CADViewer-全能版', version: APP_VERSION,
  deploymentMode: 'single-file', onlineAssetStrategy: 'inline', shareCodeAssetSupport: false,
  buildTime: BUILD_TIME, builtAt: BUILD_TIME,
  gitCommit, gitTag, gitDirty,
  sha256: canonical.sha256,
  files: { canonical, archive: archived },
  deploymentTargets: [],
};
fs.writeFileSync(path.join(releaseDir, 'release-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
console.log('BUILT:', dest, (canonical.size / 1048576).toFixed(2) + ' MB');
console.log('ARCHIVE:', archive);
console.log('SHA-256:', canonical.sha256);
console.log('GIT:', gitCommit || 'unknown', gitTag || 'untagged', gitDirty ? 'dirty' : 'clean');