'use strict';
// 生成公开静态托管专用包：Cloudflare Pages / Nginx / Caddy。
// 源始终使用 online/ 的 public-split 产物；不读取、不注入 sharecode。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const ONLINE = path.join(ROOT, 'online');
const INFO_PATH = path.join(ONLINE, 'release-info-online.json');
const OUT_ROOT = path.join(ROOT, 'release', 'public-host');
const PROVIDERS = {
  cloudflare: { dir: 'cloudflare-pages', label: 'Cloudflare Pages' },
  nginx: { dir: 'nginx', label: 'Nginx' },
  caddy: { dir: 'caddy', label: 'Caddy' },
};
const argv = process.argv.slice(2);
const providerKey = ['cloudflare', 'nginx', 'caddy'].find(k => argv.includes('--' + k));
if (!providerKey){
  console.error('用法: node scripts/stage_public_host.cjs --cloudflare|--nginx|--caddy');
  process.exit(2);
}
const provider = PROVIDERS[providerKey];
const OUT = path.join(OUT_ROOT, provider.dir);
const SITE = path.join(OUT, 'site');
const HASH_RE = /^(3d|pdf)-runtime\.[0-9a-f]+\.js$/;

function fail(message){ console.error('FAIL | ' + message); process.exit(1); }
function sha256(file){ return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
// 鲁棒文件操作：应对实时杀软（如 360）对批量增删的锁/拦截，避免原生层崩溃（0xC0000409 / STATUS_STACK_BUFFER_OVERRUN）
function retry(op, label){
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++){
    try { return op(); }
    catch (e){
      lastErr = e;
      if (e && (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'ENOENT')){
        const t = 80 * (attempt + 1);
        const buf = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(buf, 0, 0, t);
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}
function mkdirp(dir){ retry(() => fs.mkdirSync(dir, { recursive: true }), 'mkdir ' + dir); }
function copyFile(src, dst){ mkdirp(path.dirname(dst)); retry(() => fs.copyFileSync(src, dst), 'copy ' + dst); }
function removeRobust(target){
  try {
    const st = fs.statSync(target);
    if (st.isDirectory()){
      for (const c of fs.readdirSync(target)) removeRobust(path.join(target, c));
      retry(() => fs.rmdirSync(target), 'rmdir ' + target);
    } else {
      retry(() => fs.unlinkSync(target), 'unlink ' + target);
    }
  } catch (e){ if (!(e && e.code === 'ENOENT')) console.warn('WARN | 清理跳过: ' + target + ' (' + (e && e.code) + ')'); }
}
function cpDirRobust(src, dst){
  mkdirp(dst);
  for (const name of fs.readdirSync(src)){
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) cpDirRobust(s, d); else copyFile(s, d);
  }
}
function walk(dir, base){
  const out = [];
  for (const name of fs.readdirSync(dir)){
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) out.push(...walk(file, base));
    else out.push({ path: path.relative(base, file).replace(/\\/g, '/'), size: stat.size, sha256: sha256(file) });
  }
  return out;
}
function assertPublicText(file){
  const ext = path.extname(file).toLowerCase();
  if (!['.html', '.js', '.json', ''].includes(ext)) return;
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('wbpk_')) fail('公开托管包含 WorkBuddy key: ' + file);
  if (/[?&]sharecode=/.test(text)) fail('公开托管包含 sharecode 注入: ' + file);
  if (text.includes('wbc_sdk.global.js')) fail('公开托管包引用 WorkBuddy SDK: ' + file);
  if (text.includes('cad-editor.app.workbuddy.host')) fail('公开托管包含已停用域名 cad-editor.app.workbuddy.host: ' + file);
}

if (!fs.existsSync(INFO_PATH)) fail('缺少 online/release-info-online.json，请先运行 npm run build:online');
const info = JSON.parse(fs.readFileSync(INFO_PATH, 'utf8'));
if (info.deploymentMode !== 'public-split' || info.publicAccess !== true || info.shareCodeAssetSupport !== false || info.aiMode !== 'byok-only'){
  fail('在线产物不是 public-split / publicAccess / byok-only');
}
const runtimeFiles = fs.readdirSync(ONLINE).filter(n => HASH_RE.test(n)).sort();
if (!runtimeFiles.some(n => /^3d-runtime\./.test(n))) fail('缺少 3D runtime');
if (!runtimeFiles.some(n => /^pdf-runtime\./.test(n))) fail('缺少 PDF runtime');
if (!fs.existsSync(path.join(ONLINE, 'index.html'))) fail('缺少 online/index.html');

if (!OUT.startsWith(OUT_ROOT + path.sep)) fail('输出目录越界');
// 不再整树 rmSync（360 等实时杀软环境下会触发原生层崩溃 0xC0000409）；改为：确保目录存在 → 覆盖写入 → 末步清理陈旧文件
mkdirp(SITE);

const sourceFiles = ['index.html', ...runtimeFiles, 'release-info-online.json'];
// 自动包含所有额外静态页（legal/licenses/等），保留 online/ 目录结构
for (const name of fs.readdirSync(ONLINE)){
  const f = path.join(ONLINE, name);
  const stat = fs.statSync(f);
  if (stat.isDirectory()){
    // 子目录如 licenses/ 整体拷贝
    cpDirRobust(f, path.join(SITE, name));
  } else if (!sourceFiles.includes(name)){
    copyFile(f, path.join(SITE, name));
  }
}
for (const name of sourceFiles) copyFile(path.join(ONLINE, name), path.join(SITE, name));

// 清理 SITE 中源已不存在的陈旧文件（如旧 hash runtime / 旧合规页），删除失败不致命。
// 期望集动态取自 online/ 目录实际条目：凡是已正确复制到 SITE 的静态页（含 privacy/terms/licenses/
// known-limitations/beta-testing 等 legal 页与 licenses/ 子目录）一律保留，避免硬编码遗漏导致清理
// 循环误删已部署页面（此前因 desired 硬编码缺失这些 html 页，曾被清理步骤删除）。
const onlineEntries = new Set(fs.readdirSync(ONLINE));
const desired = new Set([...onlineEntries, '_headers', 'nginx.conf', 'Caddyfile']);
if (fs.existsSync(SITE)){
  for (const name of fs.readdirSync(SITE)){
    const p = path.join(SITE, name);
    if (!desired.has(name)) removeRobust(p);
  }
}

let configFiles = [];
if (providerKey === 'cloudflare'){
  const headers = path.join(ROOT, 'deploy', 'public-static', 'cloudflare-pages', '_headers');
  if (!fs.existsSync(headers)) fail('缺少 Cloudflare _headers 配置');
  copyFile(headers, path.join(SITE, '_headers'));
  configFiles = ['_headers'];
} else if (providerKey === 'nginx'){
  const config = path.join(ROOT, 'deploy', 'public-static', 'nginx', 'nginx.conf');
  if (!fs.existsSync(config)) fail('缺少 Nginx 配置');
  copyFile(config, path.join(OUT, 'nginx.conf'));
  configFiles = ['nginx.conf'];
} else {
  const config = path.join(ROOT, 'deploy', 'public-static', 'caddy', 'Caddyfile');
  if (!fs.existsSync(config)) fail('缺少 Caddy 配置');
  copyFile(config, path.join(OUT, 'Caddyfile'));
  configFiles = ['Caddyfile'];
}

const files = walk(SITE, SITE);
for (const file of files) assertPublicText(path.join(SITE, file.path));
for (const name of runtimeFiles){
  const expected = info.distFiles.find(f => f.path === name);
  const actual = files.find(f => f.path === name);
  if (!expected || !actual || expected.sha256 !== actual.sha256) fail('runtime SHA-256 与 release-info 不一致: ' + name);
}
const index = files.find(f => f.path === 'index.html');
if (!index || index.sha256 !== info.sha256) fail('index.html SHA-256 与 release-info 不一致');

const manifest = {
  provider: provider.label,
  providerKey,
  deploymentMode: 'public-split',
  publicAccess: true,
  shareCodeRequired: false,
  aiMode: 'byok-only',
  version: info.version,
  buildTime: info.buildTime,
  gitCommit: info.gitCommit,
  gitTag: info.gitTag,
  gitDirty: info.gitDirty,
  deployDirectory: 'site',
  entry: 'index.html',
  files,
  configFiles,
  requiredHeaders: {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-Frame-Options': 'DENY',
  },
  note: '公开静态托管包：无分享码，AI 仅 BYOK / 本地 Ollama。',
};
fs.writeFileSync(path.join(OUT, 'deploy-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log('STAGED:', OUT);
console.log('PROVIDER:', provider.label);
console.log('DEPLOY DIRECTORY:', SITE);
console.log('FILES:', files.length, 'CONFIG:', configFiles.join(', '));
console.log('VERSION:', info.version, info.buildTime);
if (providerKey === 'cloudflare') console.log('NEXT: npx wrangler pages deploy "' + SITE + '" --project-name <项目名>');
if (providerKey === 'nginx') console.log('NEXT: 替换 nginx.conf 中 __SERVER_NAME__ / __SITE_ROOT__ / __TLS_CERT__ / __TLS_KEY__');
if (providerKey === 'caddy') console.log('NEXT: 替换 Caddyfile 中 __DOMAIN__ / __SITE_ROOT__');
