'use strict';
// WorkBuddy 发布门禁：默认 split 生产；single 为回退；public-split 为未来公开静态托管可选模式。
// npm run publish:online
// npm run publish:online:single
const {spawnSync}=require('child_process');const fs=require('fs');const path=require('path');
const ROOT=path.resolve(__dirname,'..');const PKG=JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8'));const A=process.argv.slice(2);
const ONLINE_PUBLIC_SPLIT=A.includes('--online:public-split');const ONLINE_SINGLE=A.includes('--online:single');const ONLINE_SPLIT=A.includes('--online:split')||A.includes('--online:workbuddy')||(A.includes('--online')&&!ONLINE_SINGLE&&!ONLINE_PUBLIC_SPLIT);const ONLINE=ONLINE_SINGLE||ONLINE_SPLIT;const VERIFY_LIVE=A.includes('--verify-live');
let step=0,ok=0,fail=0;
function run(label,args,opts={}){step++;console.log(`\n[STEP ${step}] ${label}`);console.log(`  $ node ${args.join(' ')}`);const r=spawnSync(process.execPath,args,{cwd:ROOT,encoding:'utf8',stdio:'pipe',timeout:opts.timeout||180000});const out=(r.stdout||'')+(r.stderr||'');const tail=out.trim().split('\n').slice(-12).join('\n');if(r.status!==0){fail++;console.log(`  FAIL (exit ${r.status})`);console.log(tail.replace(/^/gm,'    '));return false;}ok++;console.log('  PASS');if(tail)console.log(tail.replace(/^/gm,'    '));return true;}
function stop(){process.exit(1);}
console.log(`\n====== CAD Guard v${PKG.version} 发布门禁 ======`);console.log(`模式: ${ONLINE_SPLIT?(ONLINE_PUBLIC_SPLIT?'public-split 公开静态可选暂存':'split WorkBuddy 生产暂存'):(ONLINE_SINGLE?'single 回退暂存':'本地构建')}`);
if(!run('规则注册表一致性',['scripts/verify_rule_registry.cjs']))stop();
if(!run('构建离线单文件版',['CADViewer-3D/build_single_all.cjs']))stop();
if(!run('发布指纹校验',['scripts/verify_release.cjs']))stop();
if(!run('发布完整性测试',['CADViewer-3D/test_shipped.cjs']))stop();
if(!run('审图 E2E',['CADViewer-3D/review_e2e.cjs']))stop();
if(ONLINE_SPLIT){const buildArgs=['CADViewer-3D/build_online_split.cjs'];if(ONLINE_PUBLIC_SPLIT)buildArgs.push('--public-split');if(!run(ONLINE_PUBLIC_SPLIT?'构建 public-split 公开分包':'构建 WorkBuddy split 生产分包',buildArgs))stop();if(!run('在线分包本地门禁',['scripts/check_online_bundle.cjs']))stop();if(!run(ONLINE_PUBLIC_SPLIT?'生成 public-split 公开静态暂存包':'生成 WorkBuddy split 生产暂存包',['scripts/stage_workbuddy.cjs',ONLINE_PUBLIC_SPLIT?'--public-split':'--split']))stop();}
if(ONLINE_SINGLE){if(!run('生成 WorkBuddy single 回退暂存包',['scripts/stage_workbuddy.cjs','--single']))stop();}
if(VERIFY_LIVE){if(!process.env.CAD_ONLINE_URL){console.error('ERR: --verify-live 需要 CAD_ONLINE_URL');stop();}if(!run('已部署线上应用门禁',['scripts/check_online.cjs','--app']))stop();}
const info=JSON.parse(fs.readFileSync(path.join(ROOT,'release','release-info.json'),'utf8'));console.log(`\n====== 发布门禁通过 ${ok}/${ok+fail} ======`);console.log(`版本:      ${info.version}`);console.log(`构建时间:  ${info.builtAt}`);console.log(`Git:       ${info.gitCommit?.slice(0,8)} ${info.gitTag||'untagged'} ${info.gitDirty?'DIRTY':'clean'}`);console.log(`SHA-256:   ${info.sha256?.slice(0,16)}...`);if(ONLINE_SPLIT&&!ONLINE_PUBLIC_SPLIT)console.log('WorkBuddy 生产暂存: release/workbuddy-stage/split/site');
if(ONLINE_SINGLE)console.log('WorkBuddy 回退暂存: release/workbuddy-stage/single/site');
if(ONLINE_PUBLIC_SPLIT)console.log('公开静态可选暂存: release/workbuddy-stage/public-split/site');if(info.gitDirty)console.warn('\nWARN: gitDirty=true，当前产物不能由 Git commit 完全重建。');