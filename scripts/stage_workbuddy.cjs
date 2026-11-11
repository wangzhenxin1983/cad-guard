'use strict';
// WorkBuddy 云暂存包：默认生产模式=单文件；--split 仅生成不可部署的研发预览。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..');
const SPLIT = process.argv.includes('--split');
const ALLOW_SPLIT_OUTPUT = process.argv.includes('--allow-split-output');
const MODE = SPLIT ? 'split-preview' : 'single';
const STAGE_ROOT = path.join(ROOT, 'release', 'workbuddy-stage');
const STAGE = path.join(STAGE_ROOT, MODE);
const SITE = path.join(STAGE, 'site');
function fail(msg){ console.error('FAIL | ' + msg); process.exit(1); }
function hash(file){ return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function copyTree(src, dst){
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)){
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}
function walk(dir, base){
  const out = [];
  for (const name of fs.readdirSync(dir)){
    const p = path.join(dir, name), st = fs.statSync(p);
    if (st.isDirectory()) out.push(...walk(p, base));
    else out.push({ path: path.relative(base, p).replace(/\\/g, '/'), size: st.size, sha256: hash(p) });
  }
  return out;
}
if (!STAGE_ROOT.startsWith(ROOT + path.sep)) fail('暂存根目录越界');
if (fs.existsSync(STAGE)) fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(SITE, { recursive: true });

let info, manifest;
if (!SPLIT){
  const single = path.join(ROOT, 'CADViewer-全能版.html');
  const releaseInfoPath = path.join(ROOT, 'release', 'release-info.json');
  if (!fs.existsSync(single) || !fs.existsSync(releaseInfoPath)) fail('单文件成品不完整，请先运行 npm run build');
  const releaseInfo = JSON.parse(fs.readFileSync(releaseInfoPath, 'utf8'));
  const singleSha = hash(single);
  if (singleSha !== releaseInfo.sha256) fail('单文件成品与发布指纹不一致');
  fs.copyFileSync(single, path.join(SITE, 'index.html'));
  info = {
    name: 'CADViewer-单文件在线版',
    version: releaseInfo.version,
    buildTime: releaseInfo.buildTime,
    builtAt: releaseInfo.builtAt,
    gitCommit: releaseInfo.gitCommit,
    gitTag: releaseInfo.gitTag,
    gitDirty: releaseInfo.gitDirty,
    deploymentMode: 'single-file',
    onlineAssetStrategy: 'inline',
    shareCodeAssetSupport: false,
    lazy3D: false,
    sha256: singleSha,
    htmlSize: fs.statSync(single).size,
    totalSize: fs.statSync(single).size,
  };
  fs.writeFileSync(path.join(SITE, 'release-info-online.json'), JSON.stringify(info, null, 2) + '\n', 'utf8');
  manifest = {
    target: 'workbuddy-cloud', deploymentMode: 'single-file', deployable: true,
    entry: 'index.html', uploadDirectory: 'site',
    requiredPlatformCapabilities: ['custom-security-headers-or-platform-approved-equivalent','brotli-or-gzip-compression','share-code-server-side-authorization','model-endpoint-origin-and-quota-controls','versioned-rollback'],
    note: '生产模式：单文件自包含，所有子资源已内联，兼容当前 sharecode 网关。',
  };
} else {
  const onlineInfoPath = path.join(ROOT, 'online', 'release-info-online.json');
  if (!fs.existsSync(onlineInfoPath)) fail('分包信息不存在，请先运行 npm run build:online');
  info = JSON.parse(fs.readFileSync(onlineInfoPath, 'utf8'));
  fs.copyFileSync(path.join(ROOT, 'online', 'index.html'), path.join(SITE, 'index.html'));
  copyTree(path.join(ROOT, 'online', 'dist'), path.join(SITE, 'dist'));
  fs.copyFileSync(onlineInfoPath, path.join(SITE, 'release-info-online.json'));
  info.deploymentMode = 'split-preview';
  info.deployable = false;
  manifest = {
    target: 'workbuddy-cloud', deploymentMode: 'split-preview', deployable: false,
    blockedReason: '当前 WorkBuddy sharecode 网关不能授权浏览器子资源；dist/3d-runtime chunk 会返回 403/404。',
    entry: 'index.html', uploadDirectory: 'site',
    requiredPlatformCapabilities: ['multi-file-static-hosting','sharecode-propagation-to-subresources-or-equivalent-auth','custom-security-headers-or-platform-approved-equivalent','brotli-or-gzip-compression','javascript-mime','versioned-rollback'],
    note: '研发预览包，不得部署到当前 WorkBuddy 生产环境，除非平台确认子资源鉴权能力。',
  };
}
const files = walk(SITE, SITE);
Object.assign(manifest, {
  version: info.version, buildTime: info.buildTime, gitCommit: info.gitCommit, gitTag: info.gitTag, gitDirty: info.gitDirty,
  files,
  requiredHeaders: {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-Frame-Options': 'DENY',
  },
});
fs.writeFileSync(path.join(STAGE, 'deploy-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const output = SPLIT ? process.env.CAD_WORKBUDDY_SPLIT_OUTPUT_DIR : process.env.CAD_WORKBUDDY_OUTPUT_DIR;
if (output && (!SPLIT || ALLOW_SPLIT_OUTPUT)){
  const target = path.resolve(output);
  fs.mkdirSync(target, { recursive: true });
  copyTree(SITE, target);
  console.log('COPIED TO OUTPUT:', target);
}
console.log('STAGED:', STAGE);
console.log('UPLOAD DIRECTORY:', SITE);
console.log('MODE:', manifest.deploymentMode, 'DEPLOYABLE:', manifest.deployable);
console.log('VERSION:', info.version, info.buildTime);
console.log('FILES:', files.length);
if (!manifest.deployable) console.warn('WARN:', manifest.blockedReason);