'use strict';
// 生产发布门禁：串联 build → verify → test → (publish:online) → (test:online)
// 任何一步失败立即 exit 1，发布时保留上一版本产物（不覆盖唯一可回滚目标）
//
// 用法:
//   node scripts/publish.cjs              # 本地全量门禁（不做 online 实际发布）
//   node scripts/publish.cjs --online     # 包含 online 发布 + 线上检查
//
// 环境变量（online 模式需要）:
//   CAD_ONLINE_OUTPUT_DIR  线上发布目标目录（默认 ../CAD编辑器在线版）
//   CAD_ONLINE_URL         线上检查目标 URL（test:online 用）
//
// 验收标准（来自 release-info.json）:
//   - gitDirty=false（tag 或 clean build）
//   - gitCommit 与构建记录一致
//   - sha256 双副本一致
//   - 安全头全 PASS（online 模式）
//   - 移动端无横向溢出
//   - 审图规则 >= 70

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ONLINE = process.argv.includes('--online');

let step = 0, ok = 0, fail = 0;
function run(label, cmd, args, opts = {}){
  step++;
  console.log(`\n[STEP ${step}] ${label}`);
  console.log(`  $ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: opts.timeout || 120000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const last = out.trim().split('\n').slice(-6).join('\n');
  if (r.status !== 0){
    fail++;
    console.log(`  FAIL (exit ${r.status})`);
    console.log(last.replace(/^/gm, '    '));
    return false;
  }
  ok++;
  console.log(`  PASS`);
  console.log(last.replace(/^/gm, '    '));
  return true;
}

// ---- STEP 0: 前置检查 ----
console.log(`\n====== CAD Guard v${PKG.version} 生产发布门禁 ======`);
console.log(`模式: ${ONLINE ? '在线（含 online 发布）' : '本地（仅门禁）'}`);
if (ONLINE){
  const url = process.env.CAD_ONLINE_URL || '';
  const out = process.env.CAD_ONLINE_OUTPUT_DIR || '';
  if (!url && !out){
    console.error('ERR: --online 模式需要 CAD_ONLINE_URL 或 CAD_ONLINE_OUTPUT_DIR 环境变量');
    process.exit(1);
  }
}

// ---- STEP 1: build ----
if (!run('构建（clean build，写入 release-info.json）', 'node', [
  'CADViewer-3D/build_single_all.cjs',
  ...(ONLINE ? ['--publish-online'] : []),
])) process.exit(1);

// ---- STEP 2: verify release（SHA、gitCommit、占位符） ----
if (!run('本地发布指纹验证（verify_release）', 'node', ['scripts/verify_release.cjs'])) process.exit(1);

// ---- STEP 3: test:shipped（md5 双副本、步骤完整） ----
if (!run('发布完整性测试（test_shipped）', 'node', ['CADViewer-3D/test_shipped.cjs'])) process.exit(1);

// ---- STEP 4: review_e2e（审图规则数量 + 核心路径） ----
if (!run('审图规则 E2E（review_e2e）', 'node', ['CADViewer-3D/review_e2e.cjs'])) process.exit(1);

// ---- STEP 5: online gate（仅 --online） ----
if (ONLINE){
  if (!run('线上安全头 + 移动端溢出 + 版本元数据（test_online）', 'node', ['scripts/check_online.cjs'])) process.exit(1);
}

// ---- 总结 ----
const infoPath = path.join(ROOT, 'release', 'release-info.json');
const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
console.log(`\n====== 发布门禁通过 ${ok}/${ok+fail} ======`);
console.log(`版本:      ${info.version}`);
console.log(`构建时间:  ${info.builtAt}`);
console.log(`Git:       ${info.gitCommit?.slice(0,8)} ${info.gitTag || 'untagged'} ${info.gitDirty ? 'DIRTY ⚠️' : 'clean ✓'}`);
console.log(`SHA-256:   ${info.sha256?.slice(0,16)}...`);
console.log(`文件大小:  ${(info.files?.canonical?.size || 0)/1048576}.2 MB`);
if (info.gitDirty) {
  console.warn('\n⚠️  gitDirty=true：构建开始时有未提交改动，产物无法由 Git commit 完全重建');
}
if (fail) { process.exit(1); }
