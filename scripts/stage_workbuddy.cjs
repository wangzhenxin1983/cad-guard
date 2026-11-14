'use strict';
// WorkBuddy 暂存包：仅 public-split（公开静态托管）。
// 旧的 --single / --split（WorkBuddy 分享码发布，sync_prod_mirror 本地镜像）已于 2026-11 停用并移除。
const fs=require('fs');const path=require('path');const crypto=require('crypto');
const ROOT=path.resolve(__dirname,'..');
const PUBLIC_SPLIT=process.argv.includes('--public-split');
const MODE='public-split';
const STAGE_ROOT=path.join(ROOT,'release','workbuddy-stage');
const STAGE=path.join(STAGE_ROOT,MODE);
const SITE=path.join(STAGE,'site');
function fail(msg){console.error('FAIL | '+msg);process.exit(1);}
function hash(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function copyTree(src,dst){fs.mkdirSync(dst,{recursive:true});for(const n of fs.readdirSync(src)){const s=path.join(src,n),d=path.join(dst,n);if(fs.statSync(s).isDirectory())copyTree(s,d);else fs.copyFileSync(s,d);}}
function walk(dir,base){const out=[];for(const n of fs.readdirSync(dir)){const p=path.join(dir,n),st=fs.statSync(p);if(st.isDirectory())out.push(...walk(p,base));else out.push({path:path.relative(base,p).replace(/\\/g,'/'),size:st.size,sha256:hash(p)});}return out;}
if(!STAGE_ROOT.startsWith(ROOT+path.sep))fail('暂存根目录越界');
if(fs.existsSync(STAGE))fs.rmSync(STAGE,{recursive:true,force:true});fs.mkdirSync(SITE,{recursive:true});
let info,manifest;
if(!PUBLIC_SPLIT)fail('暂存包仅支持 --public-split（旧的 --single / --split WorkBuddy 分享码发布已停用）');
const infoPath=path.join(ROOT,'online','release-info-online.json');if(!fs.existsSync(infoPath))fail('分包信息不存在，请先运行 npm run build:online');
info=JSON.parse(fs.readFileSync(infoPath,'utf8'));
if(info.deploymentMode!=='public-split'||info.publicAccess!==true||info.shareCodeAssetSupport!==false)fail('在线产物不是 public-split 或仍声明分享码依赖');
fs.copyFileSync(path.join(ROOT,'online','index.html'),path.join(SITE,'index.html'));
const runtimeFiles=fs.readdirSync(path.join(ROOT,'online')).filter(n=>/^(3d|pdf)-runtime\.[0-9a-f]+\.js$/.test(n));
if(!runtimeFiles.some(n=>/^3d-runtime\./.test(n)))fail('online 缺少根级 3D runtime');
if(!runtimeFiles.some(n=>/^pdf-runtime\./.test(n)))fail('online 缺少根级 PDF runtime');
for(const n of runtimeFiles)fs.copyFileSync(path.join(ROOT,'online',n),path.join(SITE,n));
fs.copyFileSync(infoPath,path.join(SITE,'release-info-online.json'));
if(!info.runtime||!runtimeFiles.includes(path.basename(info.runtime.path)))fail('release-info runtime 与文件不一致');
if(info.pdfRuntime&&(!runtimeFiles.includes(path.basename(info.pdfRuntime.path))||hash(path.join(SITE,path.basename(info.pdfRuntime.path)))!==info.pdfRuntime.sha256))fail('PDF runtime SHA-256 不一致');
if(hash(path.join(SITE,path.basename(info.runtime.path)))!==info.runtime.sha256)fail('runtime SHA-256 不一致');
const splitHtml=fs.readFileSync(path.join(SITE,'index.html'),'utf8');
for(const n of runtimeFiles){const code=fs.readFileSync(path.join(SITE,n),'utf8');if(code.includes('wbpk_')||code.includes('sharecode=')||code.includes('wbc_sdk.global.js'))fail('公开 runtime 含禁止字符串: '+n);}
if(splitHtml.includes('wbpk_'))fail('公开包仍含 WorkBuddy publishable key');
if(/[?&]sharecode=/.test(splitHtml))fail('公开包仍含 sharecode 注入');
if(splitHtml.includes('wbc_sdk.global.js'))fail('公开包仍引用 WorkBuddy SDK');
if(splitHtml.includes('cad-editor.app.workbuddy.host'))fail('公开包仍含已停用域名 cad-editor.app.workbuddy.host');
manifest={target:'public-static-host',deploymentMode:'public-split',publicAccess:true,shareCodeRequired:false,aiMode:'byok-only',deployable:true,entry:'index.html',uploadDirectory:'site',requiredPlatformCapabilities:['public-https-root-hosting','root-level-multi-file-hosting','javascript-mime','custom-security-headers-or-platform-approved-equivalent','brotli-or-gzip-compression','versioned-rollback'],note:'公开静态托管：根级 3D/PDF runtime；入口和运行时均不携带分享码；AI 仅 BYOK/本地 Ollama。'};
// 平台能力按实际目标记录：公开静态托管（Cloudflare Pages）由 _headers 下发安全响应头、
// 由平台管理 Brotli 压缩与 immutable 缓存；WorkBuddy 托管不具备这些能力。
const isPublicStatic = manifest.target === 'public-static-host';
const platformSecurity = {
  customHeadersSupported: isPublicStatic,
  compressionManagedByPlatform: isPublicStatic,
  httpsEnforced: true,
  immutableCacheConfigured: isPublicStatic,
  riskAccepted: true,
  riskOwner: '史塔克（Stark）',
  reviewDate: '2026-11-14',
  strictGateCommand: 'npm run test:online:platform:strict',
};
manifest.platformSecurity = platformSecurity;
const files=walk(SITE,SITE);
Object.assign(manifest,{version:info.version,buildTime:info.buildTime,gitCommit:info.gitCommit,gitTag:info.gitTag,gitDirty:info.gitDirty,files,requiredHeaders:{'Strict-Transport-Security':'max-age=31536000; includeSubDomains','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=()','X-Frame-Options':'DENY'}});
fs.writeFileSync(path.join(STAGE,'deploy-manifest.json'),JSON.stringify(manifest,null,2)+'\n','utf8');
const outDir=process.env.CAD_WORKBUDDY_OUTPUT_DIR||'';
if(outDir){const target=path.resolve(outDir);fs.mkdirSync(target,{recursive:true});copyTree(SITE,target);console.log('COPIED TO OUTPUT:',target);}
console.log('STAGED:',STAGE);console.log('UPLOAD DIRECTORY:',SITE);console.log('MODE:',manifest.deploymentMode,manifest.publicAccess===true?'PUBLIC: true':'SHARECODE: true','DEPLOYABLE:',manifest.deployable);console.log('VERSION:',info.version,info.buildTime);console.log('FILES:',files.length);
// 2026-11：旧的本地生产镜像同步（sync_prod_mirror，服务于已停用的 WorkBuddy 分享码发布）已移除。
