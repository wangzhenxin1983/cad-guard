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
      /^online\/(3d|pdf)-runtime\.[0-9a-f]+\.js$/.test(p) ||
      p === 'online/privacy.html' ||
      p === 'online/terms.html' ||
      p === 'online/known-limitations.html' ||
      p === 'online/beta-testing.html' ||
      p === 'online/licenses.html' ||
      p.startsWith('online/licenses/') ||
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
    // 2026-11：WB 模型通道依赖的在线域名 cad-editor.app.workbuddy.host 已下线（404）。
    // 公开版本就不走该通道（BYOK-only），此处擦除全部对该失效域名的引用，避免部署包残留死链接。
    code = code.replace(/cad-editor\.app\.workbuddy\.host/g, '(已下线)');
    if (code === before) throw new Error('公开版未移除 WorkBuddy publishable key');
  }
  const safe = code.replace(/<\/script>/gi, '<\\/script>');
  html = html.replace(tag, function(){ return '<script>\n' + safe + '\n</script>'; });
}
if (html.includes('__APP_VERSION__') || html.includes('__BUILD_TIME__') || html.includes('__DEPLOYMENT_MODE__')) throw new Error('成品仍含未替换占位符');
if (!html.includes('CADLoad3D') || !html.includes('CADAI') || !html.includes('CADReview') || !html.includes('CADPDF')) throw new Error('在线成品缺少关键模块');
if (PUBLIC_SPLIT){
  if (!html.includes('CAD_PUBLIC_AI_MODE')) throw new Error('公开版缺少 BYOK-only 标志');
  if (html.includes('wbpk_') || /[?&]sharecode=/.test(html) || html.includes('wbc_sdk.global.js') || html.includes('cad-editor.app.workbuddy.host')) throw new Error('公开版仍含 WorkBuddy key、sharecode、SDK 引用或已停用域名 cad-editor.app.workbuddy.host');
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
// 在 #app 底部（#status 之后）注入合规页脚：body 为 height:100%;overflow:hidden，若放到 #app 外会被裁切不可见
const legalFooter = '<footer id="cadguard-legal-footer" style="flex:none;background:var(--panel,#22272e);border-top:1px solid var(--line,#3a414c);text-align:center;padding:3px 10px;color:var(--muted,#9aa4b2);font-size:11px;line-height:1.5;white-space:nowrap;overflow-x:auto">' +
  '<a href="privacy.html" target="_blank" style="color:var(--muted,#9aa4b2)">隐私说明</a> · ' +
  '<a href="terms.html" target="_blank" style="color:var(--muted,#9aa4b2)">使用条款</a> · ' +
  '<a href="licenses.html" target="_blank" style="color:var(--muted,#9aa4b2)">第三方许可证</a> · ' +
  '<a href="known-limitations.html" target="_blank" style="color:var(--muted,#9aa4b2)">已知限制</a> · ' +
  '<a href="beta-testing.html" target="_blank" style="color:var(--muted,#9aa4b2)">Beta 测试说明</a>' +
  '</footer>';
const statusEndAnchor = '  </div>\n</div>\n\n<div class="modal" id="modal"';
if (html.includes(statusEndAnchor)){
  html = html.replace(statusEndAnchor, () => '  </div>\n  ' + legalFooter + '\n</div>\n\n<div class="modal" id="modal"');
} else {
  const bodyEnd = html.lastIndexOf('</body>');
  if (bodyEnd < 0) throw new Error('未找到页面末尾的 </body> 锚点');
  html = html.slice(0, bodyEnd) + legalFooter + '\n' + html.slice(bodyEnd);
}
fs.writeFileSync(htmlOut, html, 'utf8');
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const stat = f => fs.statSync(f).size;
const distFiles = fs.readdirSync(ONLINE_DIR).filter(f => /^(3d|pdf)-runtime\.[0-9a-f]+\.js$/.test(f)).map(f => path.join(ONLINE_DIR, f));
const allFiles = [htmlOut, ...distFiles];
const info = {
  name: PUBLIC_SPLIT ? 'CADViewer-公开分包版' : 'CADViewer-WorkBuddy分包版', version: APP_VERSION,
  deploymentMode: DEPLOYMENT_MODE, onlineAssetStrategy: 'multi-file', shareCodeAssetSupport: !PUBLIC_SPLIT, publicAccess: PUBLIC_SPLIT, aiMode: PUBLIC_SPLIT ? 'byok-only' : 'platform-and-byok', workBuddySdkIncluded: !PUBLIC_SPLIT, deployable: true,
  // 平台能力按部署模式如实记录：Cloudflare Pages 由 _headers 下发完整安全响应头、
  // 由平台管理 Brotli 压缩与内容哈希 immutable 缓存；WorkBuddy 托管不具备这些能力。
  platformSecurity: PUBLIC_SPLIT
    ? { customHeadersSupported: true, compressionManagedByPlatform: true, httpsEnforced: true, immutableCacheConfigured: true, headerSource: '_headers', compression: 'br', riskAccepted: true, riskOwner: '史塔克（Stark）', reviewDate: '2026-11-14', verification: 'npm run test:online:platform 7/7' }
    : { customHeadersSupported: false, compressionManagedByPlatform: false, httpsEnforced: true, immutableCacheConfigured: false, riskAccepted: true, riskOwner: '史塔克（Stark）', reviewDate: '2026-11-14' },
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

// ── 法律静态页生成（不依赖 markdown 库，最小渲染） ──────────
const LEGAL_PAGES = [
  { src: path.join(ROOT, 'PRIVACY.md'),           dst: 'privacy.html',          title: '隐私说明' },
  { src: path.join(ROOT, 'TERMS-OF-USE.md'),      dst: 'terms.html',            title: '使用条款' },
  { src: path.join(ROOT, 'KNOWN-LIMITATIONS.md'), dst: 'known-limitations.html',title: '已知限制' },
  { src: path.join(ROOT, 'BETA-TESTING.md'),      dst: 'beta-testing.html',     title: 'Beta 测试说明' },
];
function mdToSimpleHtml(mdText, pageTitle){
  const escaped = mdText.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const lines = escaped.split(/\r?\n/);
  const body = lines.map(line => {
    if (/^#\s+/.test(line)) return '<h1>' + line.replace(/^#\s+/,'') + '</h1>';
    if (/^##\s+/.test(line)) return '<h2>' + line.replace(/^##\s+/,'') + '</h2>';
    if (/^###\s+/.test(line)) return '<h3>' + line.replace(/^###\s+/,'') + '</h3>';
    if (/^[-*]\s+/.test(line)) return '<li>' + line.replace(/^[-*]\s+/,'') + '</li>';
    if (/^\d+\.\s+/.test(line)) return '<li>' + line.replace(/^\d+\.\s+/,'') + '</li>';
    if (line.trim() === '') return '<br>';
    return '<p>' + line + '</p>';
  }).join('\n');
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>CAD Guard — ' + pageTitle + '</title>' +
    '<style>body{font-family:-apple-system,Segoe UI,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.8;color:#222}' +
    'h1{border-bottom:2px solid #3498db;padding-bottom:8px}h2{color:#2980b9;margin-top:32px}' +
    'li{margin:4px 0}a{color:#3498db}code{background:#f4f4f4;padding:1px 5px;border-radius:3px;font-size:0.9em}' +
    'footer{margin-top:48px;padding-top:16px;border-top:1px solid #ddd;color:#888;font-size:0.9em}' +
    '</style></head><body>' + body +
    '<footer><a href="index.html">← 返回应用</a></footer></body></html>';
}
for (const pg of LEGAL_PAGES){
  if (fs.existsSync(pg.src)){
    const md = fs.readFileSync(pg.src, 'utf8');
    fs.writeFileSync(path.join(ONLINE_DIR, pg.dst), mdToSimpleHtml(md, pg.title), 'utf8');
  }
}

// OCCT / occt-import-js 原始许可证（LGPL-2.1 合规）
const LICENSES_DIR = path.join(ONLINE_DIR, 'licenses');
fs.mkdirSync(LICENSES_DIR, { recursive: true });
const OCCT_LICENSE_SRC = path.join(ROOT, 'CADViewer-3D', 'deps', 'package', 'dist');
['license.occt.txt', 'license.occt-import-js.txt'].forEach(name => {
  const src = path.join(OCCT_LICENSE_SRC, name);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(LICENSES_DIR, name));
});
const occtPkgLicense = path.join(ROOT, 'CADViewer-3D', 'deps', 'package', 'LICENSE.md');
if (fs.existsSync(occtPkgLicense)) fs.copyFileSync(occtPkgLicense, path.join(LICENSES_DIR, 'occt-package-LICENSE.md'));

// 第三方许可证汇总页
const licensesHtml = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>CAD Guard — 第三方许可证</title>' +
  '<style>body{font-family:-apple-system,Segoe UI,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;line-height:1.8;color:#222}' +
  'h1{border-bottom:2px solid #3498db;padding-bottom:8px}h2{color:#2980b9;margin-top:32px}' +
  'pre{background:#f7f7f7;padding:16px;border-radius:6px;overflow-x:auto;font-size:0.85em;white-space:pre-wrap;word-break:break-all}' +
  'footer{margin-top:48px;padding-top:16px;border-top:1px solid #ddd;color:#888;font-size:0.9em}' +
  '</style></head><body>' +
  '<h1>第三方许可证</h1>' +
  '<p>本项目在线公开版分发了以下开源组件。原始许可证文本已随同分发，点击链接可查看。</p>' +
  '<h2>OCCT / Open CASCADE Technology</h2>' +
  '<p>许可证：<strong>LGPL-2.1</strong>。occt-import-js 将 OCCT 核心编译为 WebAssembly，遵循相同许可证分发义务。</p>' +
  '<ul>' +
  '<li><a href="licenses/license.occt.txt">license.occt.txt</a> — OCCT 核心许可证</li>' +
  '<li><a href="licenses/license.occt-import-js.txt">license.occt-import-js.txt</a> — occt-import-js 许可证</li>' +
  '<li><a href="licenses/occt-package-LICENSE.md">occt-package-LICENSE.md</a> — npm 包完整许可证</li>' +
  '</ul>' +
  '<h2>Three.js</h2>' +
  '<p>许可证：<a href="https://opensource.org/licenses/MIT" target="_blank">MIT License</a>。内嵌于离线单文件版与在线 <code>3d-runtime</code> 分包中（不依赖外部 CDN）。</p>' +
  '<h2>其他组件</h2>' +
  '<p>fflate、acadrust/dwgdxf 为 MIT 许可证；pdf.js 为 Apache-2.0 许可证。详见仓库 <code>CADViewer-3D/deps/package/</code> 目录与 <code>THIRD_PARTY_LICENSES.md</code>。</p>' +
  '<h2>LGPL-2.1 合规说明</h2>' +
  '<p>本项目将 OCCT（LGPL-2.1）以 WebAssembly 形式作为独立可加载模块分发，遵循 LGPL-2.1 Section 6（"Combined Work"）的动态链接合规路径。许可证原文已在同目录分发，源代码请求请 <a href="mailto:53667636@qq.com">联系作者（53667636@qq.com）</a>。</p>' +
  '<footer><a href="index.html">← 返回应用</a></footer></body></html>';
fs.writeFileSync(path.join(ONLINE_DIR, 'licenses.html'), licensesHtml, 'utf8');

console.log('==== CAD Guard Online Split Build (' + DEPLOYMENT_MODE + ') ====');
console.log('HTML:', (info.htmlSize / 1048576).toFixed(2) + ' MB');
console.log('LAZY 3D:', path.basename(runtimeRel), (info.runtime.size / 1048576).toFixed(2) + ' MB');
if (pdfRuntimeRel) console.log('LAZY PDF:', path.basename(pdfRuntimeRel), (info.pdfRuntime.size / 1048576).toFixed(2) + ' MB');
console.log('TOTAL DIST:', (info.totalSize / 1048576).toFixed(2) + ' MB');
console.log('SHA-256:', info.sha256);
console.log('GIT:', gitCommit ? gitCommit.slice(0,8) : 'unknown', gitTag || 'untagged', gitDirty ? 'dirty' : 'clean');