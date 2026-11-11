'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const infoPath = path.join(root, 'release', 'release-info.json');
let failed = 0;
function fail(msg){ failed++; console.error('FAIL | ' + msg); }
function ok(msg){ console.log('PASS | ' + msg); }
function hash(file){ return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

if (!fs.existsSync(infoPath)) { fail('缺少 release/release-info.json，请先运行 npm run build'); process.exit(1); }
let info;
try { info = JSON.parse(fs.readFileSync(infoPath, 'utf8')); }
catch (e) { fail('release-info.json 不是合法 JSON: ' + e.message); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (info.version === pkg.version) ok('版本一致: ' + info.version); else fail('发布版本 ' + info.version + ' 与 package.json ' + pkg.version + ' 不一致');
for (const key of ['buildTime', 'gitCommit', 'sha256', 'files', 'deploymentTargets']){
  if (info[key] !== undefined && info[key] !== null) ok('发布元数据存在: ' + key); else fail('缺少发布元数据: ' + key);
}
if (info.sha256 === info.files?.canonical?.sha256) ok('顶层 SHA-256 与成品一致'); else fail('顶层 SHA-256 与成品不一致');

const entries = Object.entries(info.files || {});
if (!entries.length) fail('release-info.json 没有文件清单');
for (const [name, item] of entries){
  if (!item || !item.path || !item.sha256){ fail('文件元数据不完整: ' + name); continue; }
  const p = path.resolve(root, item.path);
  const rel = path.relative(root, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)){ fail('发布文件路径越界: ' + item.path); continue; }
  if (!fs.existsSync(p)){ fail('缺少发布文件: ' + item.path); continue; }
  const actual = hash(p);
  if (actual === item.sha256) ok('SHA-256 一致: ' + item.path); else fail('SHA-256 不一致: ' + item.path);
}
const htmlPath = path.join(root, 'CADViewer-全能版.html');
if (!fs.existsSync(htmlPath)) fail('缺少成品 CADViewer-全能版.html');
else {
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (html.includes('__BUILD_TIME__') || html.includes('__APP_VERSION__')) fail('成品仍含未替换的构建占位符');
  else ok('构建占位符已全部替换');
  if (html.includes('name="cad-viewer-version"')) ok('版本元数据存在'); else fail('缺少版本元数据');
  if (html.includes('name="referrer"') && html.includes('rel="icon"')) ok('安全与 favicon 元数据存在'); else fail('缺少 referrer/favicon 元数据');
  if (html.includes('window.CAD3D') && html.includes('window.CADAI') && html.includes('window.CADReview')) ok('核心模块已内联');
  else fail('核心模块未完整内联');
}
const currentCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
if (currentCommit.status === 0 && info.gitCommit){
  const head = currentCommit.stdout.trim();
  if (head === info.gitCommit){
    ok('Git commit 与构建记录完全一致');
  } else {
    const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', info.gitCommit, 'HEAD'], { cwd: root, windowsHide: true });
    if (ancestor.status === 0) ok('构建源码提交是当前 HEAD 的祖先: ' + info.gitCommit.slice(0, 8));
    else fail('构建源码提交不在当前 HEAD 历史中，请重新构建');
  }
}
if (failed) process.exitCode = 1;
