// WorkBuddy 在线分包构建：按 modules.cjs 的唯一顺序构建。
// WorkBuddy split：runtime 携带入口 sharecode；--public-split：runtime 不带分享码且 AI 仅 BYOK。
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
const ONLINE_DIR = path.join(ROOT, 'online');
const PUBLIC_SPLIT = process.argv.includes('--public-split');
const DEPLOYMENT_MODE = PUBLIC_SPLIT ? 'public-split' : 'split';

const OLD_DIST = path.join(ONLINE_DIR, 'dist');
if (fs.existsSync(OLD_DIST)) fs.rmSync(OLD_DIST, { recursive: true, force: true });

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
      p.startsWith('online/dist/')
    );
  });
}
const gitCommit = gitValue(['rev-parse', 'HEAD'], null);
const gitTag = gitValue(['describe', '--tags', '--exact-match', '--abbrev=0'], null);
const gitDirty = gitSourceDirty();

fs.mkdirSync(ONLINE_DIR, { recursive: true });
for (const name of fs.readdirSync(ONLINE_DIR)){
  if (/^3d-runtime\.[0-9a-f]+\.js$/.test(name) || /^pdf-runtime\.[0-9a-f]+\.js$/.test(name)) fs.unlinkSync(path.join(ONLINE_DIR, name));
}
let html = fs.readFileSync(path.join(DIR, 'CADViewer-V3-dev.html'), 'utf8');
if (!html.includes('V' + APP_VERSION)) throw new Error('页面版本与 package.json 不一致: ' + APP_VERSION);
html = html.split('__BUILD_TIME__').join(BUILD_TIME);
html = html.split('__DEPLOYMENT_MODE__').join(DEPLOYMENT_MODE);

const engine = fs.readFileSync(path.join(ROOT, 'dwg-runtime.js'), 'utf8');
if (/<\/script/i.test(engine)) throw new Error('dwg-runtime.js 含未转义的 </script>');
const engineTag = '<script type="text/plain" id="c3d-dwg-runtime-src">\n' + engine + '\n</script>';
const lazyModules = MODULES.filter(m => m.lazy3D);
const lazyPDFModules = MODULES.filter(m => m.lazyPDF);
const PUBLIC_OMIT_MODULES = PUBLIC_SPLIT ? new Set(['wbc_sdk.global.js']) : new Set();
for (const src of PUBLIC_OMIT_MODULES){
  const tag = '<script src="' + src + '"></script>';
  if (!html.includes(tag)) throw new Error('待移除的公开版模块标签不存在: ' + src);
  html = html.replace(tag, '');
}
const inlineModules = MODULES.filter(m => !m.lazy3D && !m.lazyPDF && !PUBLIC_OMIT_MODULES.has(m.src));
if (!lazyModules.length) throw new Error('modules.cjs 未声明 lazy3D 模块');
const firstLazyTag = '<script src="' + lazyModules[0].src + '"></script>';
if (!html.includes(firstLazyTag)) throw new Error('首个 lazy3D 标签不存在');
html = html.replace(firstLazyTag, () => engineTag + '\n' + firstLazyTag);

let runtime = '';
for (const m of lazyModules){
  const tag = '<script src="' + m.src + '"></script>';
  if (!html.includes(tag)) throw new Error('lazy3D tag not found: ' + tag);
  html = html.replace(tag, '');
  runtime += '\n/* ===== ' + m.src + ' ===== */\n';
  runtime += fs.readFileSync(path.join(DIR, m.src), 'utf8') + '\n;\n';
}
const runtimeHash = crypto.createHash('sha256').update(runtime).digest('hex');
const runtimeRel = '3d-runtime.' + runtimeHash.slice(0, 16) + '.js';
const runtimeFile = path.join(ONLINE_DIR, runtimeRel);
fs.writeFileSync(runtimeFile, runtime, 'utf8');
if (PUBLIC_SPLIT && (runtime.includes('wbpk_') || runtime.includes('sharecode=') || runtime.includes('wbc_sdk.global.js'))) throw new Error('3D runtime 含公开版禁止字符串');

// ---- PDF 运行时（查看型 PDF 图纸）：lazyPDF 模块抽成根级 pdf-runtime.<hash>.js ----
let pdfRuntime = '';
for (const m of lazyPDFModules){
  const tag = '<script src="' + m.src + '"></script>';
  if (!html.includes(tag)) throw new Error('lazyPDF tag not found: ' + tag);
  html = html.replace(tag, '');
  pdfRuntime += '\n/* ===== ' + m.src + ' ===== */\n';
  pdfRuntime += fs.readFileSync(path.join(DIR, m.src), 'utf8') + '\n;\n';
}
let pdfRuntimeRel = null, pdfRuntimeFile = null;
if (pdfRuntime){
  const pdfHash = crypto.createHash('sha256').update(pdfRuntime).digest('hex');
  pdfRuntimeRel = 'pdf-runtime.' + pdfHash.slice(0, 16) + '.js';
  pdfRuntimeFile = path.join(ONLINE_DIR, pdfRuntimeRel);
  if (PUBLIC_SPLIT && (pdfRuntime.includes('wbpk_') || pdfRuntime.includes('sharecode=') || pdfRuntime.includes('wbc_sdk.global.js'))) throw new Error('PDF runtime 含公开版禁止字符串');
  fs.writeFileSync(pdfRuntimeFile, pdfRuntime, 'utf8');
}

const loader = [
  '<script>',
  '(function(){',
  ...(PUBLIC_SPLIT ? ['  window.CAD_PUBLIC_AI_MODE = \'byok-only\';'] : []),
  '  window.CAD_LAZY_3D = true;',
  '  window.CAD_3D_RUNTIME = ' + JSON.stringify(runtimeRel) + ';',
  '  let pending = null;',
  '  window.CADLoad3D = function(){',
  '    if (window.CAD3D) return Promise.resolve(window.CAD3D);',
  '    if (pending) return pending;',
  '    pending = new Promise(function(resolve, reject){',
  '      const s = document.createElement(\'script\');',
      ...(PUBLIC_SPLIT ? ['      s.src = window.CAD_3D_RUNTIME;'] : [
              '      let _src = window.CAD_3D_RUNTIME;',
              '      try {',
              '        const _sc = new URLSearchParams(location.search).get(\'sharecode\');',
              '        if (_sc) _src += (_src.indexOf(\'?\') >= 0 ? \'&\' : \'?\') + \'sharecode=\' + encodeURIComponent(_sc);',
              '      } catch (e) {}',
              '      s.src = _src;',
      ]),
      '      s.async = true;',
  '      s.charset = \'utf-8\';',
  '      s.onload = function(){',
  '        if (window.CAD3D) resolve(window.CAD3D);',
  '        else { pending = null; reject(new Error(\'3D 运行时已加载但未注册 CAD3D\')); }',
  '      };',
  '      s.onerror = function(){ pending = null; reject(new Error(\'3D 运行时下载失败：\' + s.src)); };',
  '      document.head.appendChild(s);',
  '    });',
  '    return pending;',
  '  };',
  '})();',
  '</script>'
].join('\n');

const pdfLoader = pdfRuntimeRel ? [
  '<script>',
  '(function(){',
  '  window.CAD_PDF_RUNTIME = ' + JSON.stringify(pdfRuntimeRel) + ';',
  '  let pendingPDF = null;',
  '  window.CADLoadPDF = function(){',
  '    if (window.pdfjsLib && window.pdfjsLib.getDocument) return Promise.resolve(window.pdfjsLib);',
  '    if (pendingPDF) return pendingPDF;',
  '    pendingPDF = new Promise(function(resolve, reject){',
  '      const s = document.createElement(\'script\');',
      ...(PUBLIC_SPLIT ? ['      s.src = window.CAD_PDF_RUNTIME;'] : [
              '      let _src = window.CAD_PDF_RUNTIME;',
              '      try {',
              '        const _sc = new URLSearchParams(location.search).get(\'sharecode\');',
              '        if (_sc) _src += (_src.indexOf(\'?\') >= 0 ? \'&\' : \'?\') + \'sharecode=\' + encodeURIComponent(_sc);',
              '      } catch (e) {}',
              '      s.src = _src;',
      ]),
  '      s.async = true;',
  '      s.charset = \'utf-8\';',
  '      s.onload = function(){',
  '        if (window.pdfjsLib) resolve(window.pdfjsLib);',
  '        else { pendingPDF = null; reject(new Error(\'PDF 运行时已加载但未注册 pdfjsLib\')); }',
  '      };',
  '      s.onerror = function(){ pendingPDF = null; reject(new Error(\'PDF 运行时下载失败：\' + s.src)); };',
  '      document.head.appendChild(s);',
  '    });',
  '    return pendingPDF;',
  '  };',
  '})();',
  '</script>'
].join('\n') : '';

const drawingTag = '<script src="core/drawing-model.js"></script>';
if (!html.includes(drawingTag)) throw new Error('drawing model tag not found');
html = html.replace(drawingTag, loader + '\n' + pdfLoader + '\n' + drawingTag);

// 注入 PDF worker 源码（内联 text/plain，运行时转 Blob URL；与 dwg-runtime 同构）
{
  const w = fs.readFileSync(path.join(DIR, 'deps/pdfjs/pdf.worker.js'), 'utf8');
  if (/<\/script/i.test(w)) throw new Error('pdf.worker.js 含未转义的 </script>');
  const re = /<script type="text\/plain" id="c3d-pdf-worker-src">[\s\S]*?<\/script>/;
  if (!re.test(html)) throw new Error('PDF worker 占位符缺失');
  html = html.replace(re, () => '<script type="text/plain" id="c3d-pdf-worker-src">\n' + w + '\n</script>');
}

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
for (const m of inlineModules){
  const tag = '<script src="' + m.src + '"></script>';
  if (!html.includes(tag)) throw new Error('inline tag not found: ' + tag);
  let code = fs.readFileSync(path.join(DIR, m.src), 'utf8');
  if (m.src === 'core/drawing-model.js'){
    if (!code.includes(loaderOld)) throw new Error('dwg lazy loader not found');
    code = code.replace(loaderOld, loaderNew);
  }
  if (PUBLIC_SPLIT && m.src === 'ai/model-gateway.js'){
    const before = code;
    code = code.replace(/publishableKey:\s*'wbpk_[^']*'/, "publishableKey: ''");
    if (code === before) throw new Error('公开版未移除 WorkBuddy publishable key');
  }
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  html = html.replace(tag, function(){ return '<script>\n' + safe + '\n</script>'; });
}
if (html.includes('__APP_VERSION__') || html.includes('__BUILD_TIME__') || html.includes('__DEPLOYMENT_MODE__')) throw new Error('成品仍含未替换占位符');
if (!html.includes('CADLoad3D') || !html.includes('CADAI') || !html.includes('CADReview') || !html.includes('CADPDF')) throw new Error('在线成品缺少关键模块');
if (PUBLIC_SPLIT){
  if (!html.includes('CAD_PUBLIC_AI_MODE')) throw new Error('公开版缺少 BYOK-only 标志');
  if (html.includes('wbpk_') || /[?&]sharecode=/.test(html) || html.includes('wbc_sdk.global.js')) throw new Error('公开版仍含 WorkBuddy key、sharecode 或 SDK 引用');
} else {
  if (!html.includes('wbpk_REMOVED') || !html.includes('WorkBuddyCloud') || !/sharecode/.test(html)) throw new Error('WorkBuddy split 缺少平台 AI 或分享码传播');
}
for (const m of lazyModules){
  if (html.includes('<script src="' + m.src + '"></script>')) throw new Error('lazy3D 模块仍在首屏: ' + m.src);
}
for (const m of lazyPDFModules){
  if (html.includes('<script src="' + m.src + '"></script>')) throw new Error('lazyPDF 模块仍在首屏: ' + m.src);
}

const htmlOut = path.join(ONLINE_DIR, 'index.html');
fs.writeFileSync(htmlOut, html, 'utf8');
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const stat = f => fs.statSync(f).size;
const distFiles = fs.readdirSync(ONLINE_DIR).filter(f => /^(3d|pdf)-runtime\.[0-9a-f]+\.js$/.test(f)).map(f => path.join(ONLINE_DIR, f));
const allFiles = [htmlOut, ...distFiles];
const info = {
  name: PUBLIC_SPLIT ? 'CADViewer-公开分包版' : 'CADViewer-WorkBuddy分包版', version: APP_VERSION,
  deploymentMode: DEPLOYMENT_MODE, onlineAssetStrategy: 'multi-file', shareCodeAssetSupport: !PUBLIC_SPLIT, publicAccess: PUBLIC_SPLIT, aiMode: PUBLIC_SPLIT ? 'byok-only' : 'platform-and-byok', workBuddySdkIncluded: !PUBLIC_SPLIT, deployable: true,
  platformSecurity: { customHeadersSupported: false, compressionManagedByPlatform: false, riskAccepted: true, reviewDate: '2026-11-12' },
  buildTime: BUILD_TIME, builtAt: BUILD_TIME,
  gitCommit, gitTag, gitDirty,
  lazy3D: true,
  lazyPDF: !!pdfRuntimeRel,
  sha256: sha256(htmlOut),
  totalSize: allFiles.reduce((s, f) => s + stat(f), 0),
  htmlSize: stat(htmlOut),
  runtime: { path: runtimeRel, size: stat(runtimeFile), sha256: sha256(runtimeFile) },
  pdfRuntime: pdfRuntimeRel ? { path: pdfRuntimeRel, size: stat(pdfRuntimeFile), sha256: sha256(pdfRuntimeFile) } : null,
  distFiles: distFiles.map(f => ({ path: path.relative(ONLINE_DIR, f).replace(/\\/g, '/'), size: stat(f), sha256: sha256(f) })),
};
fs.writeFileSync(path.join(ONLINE_DIR, 'release-info-online.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
console.log('==== CAD Guard Online Split Build (' + DEPLOYMENT_MODE + ') ====');
console.log('HTML:', (info.htmlSize / 1048576).toFixed(2) + ' MB');
console.log('LAZY 3D:', path.basename(runtimeRel), (info.runtime.size / 1048576).toFixed(2) + ' MB');
if (pdfRuntimeRel) console.log('LAZY PDF:', path.basename(pdfRuntimeRel), (info.pdfRuntime.size / 1048576).toFixed(2) + ' MB');
console.log('TOTAL DIST:', (info.totalSize / 1048576).toFixed(2) + ' MB');
console.log('SHA-256:', info.sha256);
console.log('GIT:', gitCommit ? gitCommit.slice(0,8) : 'unknown', gitTag || 'untagged', gitDirty ? 'dirty' : 'clean');