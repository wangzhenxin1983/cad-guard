'use strict';
// 生成 WorkBuddy 云上传暂存包。不会调用云端 API，也不会把未验证文件自动上线。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..');
const ONLINE = path.join(ROOT, 'online');
const INFO_PATH = path.join(ONLINE, 'release-info-online.json');
const STAGE = path.join(ROOT, 'release', 'workbuddy-stage');
const SITE = path.join(STAGE, 'site');

function fail(msg){ console.error('FAIL | ' + msg); process.exit(1); }
function hash(file){ return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
if (!fs.existsSync(INFO_PATH)) fail('缺少 online/release-info-online.json，请先运行 npm run build:online');
if (!STAGE.startsWith(ROOT + path.sep)) fail('暂存目录越界');
if (fs.existsSync(STAGE)) fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(SITE, { recursive: true });

function copyTree(src, dst){
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)){
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}const info = JSON.parse(fs.readFileSync(INFO_PATH, 'utf8'));
fs.copyFileSync(path.join(ONLINE, 'index.html'), path.join(SITE, 'index.html'));
copyTree(path.join(ONLINE, 'dist'), path.join(SITE, 'dist'));
fs.copyFileSync(INFO_PATH, path.join(SITE, 'release-info-online.json'));

const files = [];
function walk(dir){
  for (const name of fs.readdirSync(dir)){
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else files.push({ path: path.relative(SITE, p).replace(/\\/g, '/'), size: st.size, sha256: hash(p) });
  }
}
walk(SITE);
const manifest = {
  target: 'workbuddy-cloud',
  version: info.version,
  buildTime: info.buildTime,
  gitCommit: info.gitCommit,
  gitTag: info.gitTag,
  gitDirty: info.gitDirty,
  lazy3D: info.lazy3D === true,
  entry: 'index.html',
  uploadDirectory: 'site',
  files,
  requiredPlatformCapabilities: [
    'multi-file-static-hosting',
    'custom-security-headers-or-platform-approved-equivalent',
    'brotli-or-gzip-compression',
    'javascript-mime',
    'share-code-server-side-authorization',
    'model-endpoint-origin-and-quota-controls',
    'versioned-rollback',
  ],
  requiredHeaders: {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-Frame-Options': 'DENY',
  },
  note: '仅生成暂存包，未执行 WorkBuddy 云上传。完成平台能力确认后再上传 site 目录。',
};
fs.writeFileSync(path.join(STAGE, 'deploy-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const outDir = process.env.CAD_WORKBUDDY_OUTPUT_DIR || '';
if (outDir){
  const target = path.resolve(outDir);
  fs.mkdirSync(target, { recursive: true });
  copyTree(SITE, target);
  console.log('COPIED TO CAD_WORKBUDDY_OUTPUT_DIR:', target);
}
console.log('STAGED:', STAGE);
console.log('UPLOAD DIRECTORY:', SITE);
console.log('VERSION:', info.version, info.buildTime);
console.log('FILES:', files.length, 'LAZY3D:', manifest.lazy3D);