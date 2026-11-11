'use strict';
// 发布门禁：构建单文件版与在线分包版，执行本地/审图/懒加载检查，并生成 WorkBuddy 云暂存包。
// 不自动上传云端。云端上传由 WorkBuddy 控制台、API 或同步目录流程完成。
// npm run publish
// npm run publish:online
// npm run test:online  (部署后独立执行)
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ONLINE = process.argv.includes('--online');
const VERIFY_LIVE = process.argv.includes('--verify-live');
let step = 0, ok = 0, fail = 0;
function run(label, args, opts = {}){
  step++;
  console.log(`\n[STEP ${step}] ${label}`);
  console.log(`  $ node ${args.join(' ')}`);
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: opts.timeout || 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const tail = out.trim().split('\n').slice(-12).join('\n');
  if (r.status !== 0){ fail++; console.log(`  FAIL (exit ${r.status})`); console.log(tail.replace(/^/gm, '    ')); return false; }
  ok++; console.log('  PASS'); if (tail) console.log(tail.replace(/^/gm, '    ')); return true;
}
function stop(){ process.exit(1); }
console.log(`\n====== CAD Guard v${PKG.version} 发布门禁 ======`);
console.log(`模式: ${ONLINE ? 'WorkBuddy 云暂存包' : '本地构建'}`);
if (!run('规则注册表一致性', ['scripts/verify_rule_registry.cjs'])) stop();
if (!run('构建离线单文件版', ['CADViewer-3D/build_single_all.cjs'])) stop();
if (!run('发布指纹校验', ['scripts/verify_release.cjs'])) stop();
if (!run('发布完整性测试', ['CADViewer-3D/test_shipped.cjs'])) stop();
if (!run('审图 E2E', ['CADViewer-3D/review_e2e.cjs'])) stop();
if (ONLINE){
  if (!run('构建在线分包版（3D 懒加载）', ['CADViewer-3D/build_online_split.cjs'])) stop();
  if (!run('在线分包本地门禁', ['scripts/check_online_bundle.cjs'])) stop();
  if (!run('生成 WorkBuddy 云暂存包', ['scripts/stage_workbuddy.cjs'])) stop();
  if (VERIFY_LIVE){
    if (!process.env.CAD_ONLINE_URL){ console.error('ERR: --verify-live 需要 CAD_ONLINE_URL'); stop(); }
    if (!run('已部署线上门禁', ['scripts/check_online.cjs'])) stop();
  }
}
const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'release', 'release-info.json'), 'utf8'));
console.log(`\n====== 发布门禁通过 ${ok}/${ok + fail} ======`);
console.log(`版本:      ${info.version}`);
console.log(`构建时间:  ${info.builtAt}`);
console.log(`Git:       ${info.gitCommit?.slice(0,8)} ${info.gitTag || 'untagged'} ${info.gitDirty ? 'DIRTY' : 'clean'}`);
console.log(`SHA-256:   ${info.sha256?.slice(0,16)}...`);
if (ONLINE) console.log('云暂存包:  release/workbuddy-stage');
if (info.gitDirty) console.warn('\nWARN: gitDirty=true，当前产物不能由 Git commit 完全重建。');