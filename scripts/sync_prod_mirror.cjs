'use strict';
// 本地生产镜像同步（发布运维加固）
//
// 背景：check_online.cjs 的「SHA-256 与本地生产包一致」门禁，默认基准是
//   工作/CAD编辑器在线版/index.html
// 而实际部署目录是
//   release/workbuddy-stage/single/site（WorkBuddy 生产）或 public-split/site（未来公开托管）
// online/ 会被 test:full 末尾的 build_online_split 重写，与上述两者发生漂移，
// 导致门禁误报。此模块以「实际上传目录」为唯一权威源同步镜像，消除漂移。
//
// 用法：
//   node scripts/sync_prod_mirror.cjs          同步（幂等）
//   node scripts/sync_prod_mirror.cjs --check  只比对，不一致退出码 1
//   CAD_PROD_MIRROR_DIR=<dir> 覆盖镜像目录；CAD_SPLIT_SITE_DIR=<dir> 覆盖源目录
//   CAD_SYNC_PROD_MIRROR=0    供 stage 调用方禁用自动同步
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SITE = path.join(ROOT, 'release', 'workbuddy-stage', 'single', 'site');
const DEFAULT_MIRROR = path.resolve(ROOT, '..', 'CAD编辑器在线版');
const RUNTIME_RE = /^(3d|pdf)-runtime\.[0-9a-f]+\.js$/;
const SYNC_RE = /^(index\.html|release-info-online\.json|(3d|pdf)-runtime\.[0-9a-f]+\.js)$/;

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function resolveTargets(opts) {
  const site = path.resolve(opts.site || process.env.CAD_WORKBUDDY_SITE_DIR || process.env.CAD_PUBLIC_SITE_DIR || process.env.CAD_SPLIT_SITE_DIR || DEFAULT_SITE);
  const mirror = path.resolve(opts.mirror || process.env.CAD_PROD_MIRROR_DIR || DEFAULT_MIRROR);
  return { site, mirror };
}

// single：index.html + release-info；public-split：额外要求 3D/PDF runtime。
function inspect(site) {
  if (!fs.existsSync(site)) return { ok: false, reason: '上传暂存目录不存在: ' + site };
  const all = fs.readdirSync(site);
  const names = all.filter(n => fs.statSync(path.join(site, n)).isFile() && SYNC_RE.test(n)).sort();
  if (!names.includes('index.html')) return { ok: false, reason: '暂存目录缺少 index.html' };
  if (!names.includes('release-info-online.json')) return { ok: false, reason: '暂存目录缺少 release-info-online.json' };
  const infoPath = path.join(site, 'release-info-online.json');
  let info; try { info = JSON.parse(fs.readFileSync(infoPath, 'utf8')); } catch (e) { return { ok: false, reason: 'release-info-online.json 不可解析: ' + e.message }; }
  const single = info.deploymentMode === 'single-file';
  if (!single) {
    if (!names.some(n => /^3d-runtime\./.test(n))) return { ok: false, reason: '暂存目录缺少 3d-runtime' };
    if (!names.some(n => /^pdf-runtime\./.test(n))) return { ok: false, reason: '暂存目录缺少 pdf-runtime（禁止发布）' };
  }
  const files = names.map(n => ({
    name: n,
    sha256: sha256(path.join(site, n)),
    size: fs.statSync(path.join(site, n)).size,
  }));
  // 额外根级项（例如误放的 dist/）不同步，仅告警，避免静默上传脏文件
  const extras = all.filter(n => !SYNC_RE.test(n)).sort();
  return { ok: true, files, extras };
}

function compare(mirror, src) {
  const diffs = [];
  for (const f of src.files) {
    const p = path.join(mirror, f.name);
    if (!fs.existsSync(p)) { diffs.push(f.name + ': 缺失'); continue; }
    const h = sha256(p);
    if (h !== f.sha256) diffs.push(f.name + ': SHA 不一致 (' + h.slice(0, 8) + ' vs ' + f.sha256.slice(0, 8) + ')');
  }
  const stale = fs.existsSync(mirror)
    ? fs.readdirSync(mirror).filter(n => RUNTIME_RE.test(n) && !src.files.some(f => f.name === n)).sort()
    : [];
  return { diffs, stale };
}

function syncProdMirror(opts = {}) {
  const { site, mirror } = resolveTargets(opts);
  // 护栏：镜像不得与源目录、项目根、工作区根重合
  const bad = [site, ROOT, path.resolve(ROOT, '..')].map(p => path.resolve(p));
  if (bad.includes(path.resolve(mirror))) {
    return { ok: false, site, mirror, reason: '镜像路径非法（与上传目录/项目根/工作区根重合）' };
  }
  const src = inspect(site);
  if (!src.ok) return { ok: false, site, mirror, reason: src.reason };

  if (opts.checkOnly) {
    const { diffs, stale } = compare(mirror, src);
    const ok = fs.existsSync(mirror) && diffs.length === 0 && stale.length === 0;
    const reasons = diffs.concat(stale.map(n => n + ': 多余旧 runtime'));
    return {
      ok, checkOnly: true, site, mirror, files: src.files, extras: src.extras, diffs, stale,
      reason: ok ? '' : (reasons.length ? reasons.join('; ') : '镜像目录不存在: ' + mirror),
    };
  }

  fs.mkdirSync(mirror, { recursive: true });
  // 只清理旧 hash 的 runtime：绝不递归删除、绝不触碰其他文件、绝不删除镜像目录本身
  const { stale } = compare(mirror, src);
  for (const n of stale) fs.unlinkSync(path.join(mirror, n));
  for (const f of src.files) fs.copyFileSync(path.join(site, f.name), path.join(mirror, f.name));

  // 逐文件回读校验，fail-loud
  const after = compare(mirror, src);
  if (after.diffs.length) {
    return { ok: false, site, mirror, files: src.files, removed: stale, reason: '同步后校验失败: ' + after.diffs.join('; ') };
  }
  return { ok: true, site, mirror, files: src.files, extras: src.extras, removed: stale };
}

module.exports = { syncProdMirror, resolveTargets, DEFAULT_SITE, DEFAULT_MIRROR };

if (require.main === module) {
  const checkOnly = process.argv.includes('--check');
  const r = syncProdMirror({ checkOnly });
  const tag = checkOnly ? 'CHECK' : 'SYNC';
  if (!r.ok) {
    console.error('FAIL | ' + tag + ' | ' + r.reason);
    process.exit(1);
  }
  console.log('PASS | ' + tag + ' | 源=' + r.site);
  console.log('     | 镜像=' + r.mirror);
  if (r.files) for (const f of r.files) {
    console.log('     | ' + f.name + '  ' + f.size + 'B  ' + f.sha256.slice(0, 16) + '…');
  }
  if (r.removed && r.removed.length) console.log('     | 清理旧 runtime: ' + r.removed.join(', '));
  if (r.extras && r.extras.length) console.log('WARN | 暂存目录存在未同步的根级项: ' + r.extras.join(', '));
  if (!checkOnly) console.log('NOTE | 默认镜像为 WorkBuddy single；public-split 仍可通过 CAD_PUBLIC_SITE_DIR 指定。');
}
