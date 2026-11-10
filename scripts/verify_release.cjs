'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const infoPath = path.join(root, 'release', 'release-info.json');
function fail(msg){ console.error('FAIL | ' + msg); process.exitCode = 1; }
function ok(msg){ console.log('PASS | ' + msg); }
function hash(file){ return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
if (!fs.existsSync(infoPath)) { fail('缺少 release/release-info.json，请先运行 npm run build'); process.exit(); }
let info;
try { info = JSON.parse(fs.readFileSync(infoPath, 'utf8')); }
catch (e) { fail('release-info.json 不是合法 JSON: ' + e.message); process.exit(); }
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (info.version === pkg.version) ok('版本一致: ' + info.version); else fail('发布版本 ' + info.version + ' 与 package.json ' + pkg.version + ' 不一致');
const files = [
  ['CADViewer-全能版.html', info.files.canonical.sha256],
  ['CAD编辑器.html', info.files.mirror.sha256],
  ['release/CADViewer-全能版-' + info.version + '.html', info.files.archive.sha256]
];
for (const [rel, expected] of files) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) { fail('缺少发布文件: ' + rel); continue; }
  const actual = hash(p);
  if (actual === expected) ok('SHA-256 一致: ' + rel); else fail('SHA-256 不一致: ' + rel);
}
const html = fs.readFileSync(path.join(root, 'CADViewer-全能版.html'), 'utf8');
if (html.includes('__BUILD_TIME__') || html.includes('__APP_VERSION__')) fail('成品仍含未替换的构建占位符');
else ok('构建占位符已全部替换');
if (html.includes('name="cad-viewer-version"')) ok('版本元数据存在'); else fail('缺少版本元数据');
if (html.includes('window.CAD3D') && html.includes('window.CADAI') && html.includes('window.CADReview')) ok('核心模块已内联');
else fail('核心模块未完整内联');
