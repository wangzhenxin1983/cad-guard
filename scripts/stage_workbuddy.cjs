'use strict';
// WorkBuddy 云暂存包：默认生产模式=split（根级 3D runtime）；--single 为回退模式。
const fs=require('fs');const path=require('path');const crypto=require('crypto');
const ROOT=path.resolve(__dirname,'..');
const SINGLE=process.argv.includes('--single');
const SPLIT=process.argv.includes('--split')||!SINGLE;
const MODE=SINGLE?'single':'split';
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
if(SINGLE){
 const single=path.join(ROOT,'CADViewer-全能版.html');const releaseInfoPath=path.join(ROOT,'release','release-info.json');
 if(!fs.existsSync(single)||!fs.existsSync(releaseInfoPath))fail('单文件成品不完整，请先运行 npm run build');
 const ri=JSON.parse(fs.readFileSync(releaseInfoPath,'utf8'));const sha=hash(single);if(sha!==ri.sha256)fail('单文件成品与发布指纹不一致');
 fs.copyFileSync(single,path.join(SITE,'index.html'));
 info={name:'CADViewer-单文件回退版',version:ri.version,buildTime:ri.buildTime,builtAt:ri.builtAt,gitCommit:ri.gitCommit,gitTag:ri.gitTag,gitDirty:ri.gitDirty,deploymentMode:'single-file',onlineAssetStrategy:'inline',shareCodeAssetSupport:false,lazy3D:false,sha256:sha,htmlSize:fs.statSync(single).size,totalSize:fs.statSync(single).size};
 fs.writeFileSync(path.join(SITE,'release-info-online.json'),JSON.stringify(info,null,2)+'\n','utf8');
 manifest={target:'workbuddy-cloud',deploymentMode:'single-file',deployable:true,entry:'index.html',uploadDirectory:'site',requiredPlatformCapabilities:['custom-security-headers-or-platform-approved-equivalent','brotli-or-gzip-compression','share-code-server-side-authorization','versioned-rollback'],note:'回退模式：单文件自包含。'};
}else{
 const infoPath=path.join(ROOT,'online','release-info-online.json');if(!fs.existsSync(infoPath))fail('分包信息不存在，请先运行 npm run build:online');
 info=JSON.parse(fs.readFileSync(infoPath,'utf8'));fs.copyFileSync(path.join(ROOT,'online','index.html'),path.join(SITE,'index.html'));
 const runtimeFiles=fs.readdirSync(path.join(ROOT,'online')).filter(n=>/^(3d|pdf)-runtime\.[0-9a-f]+\.js$/.test(n));
 if(!runtimeFiles.length)fail('online 缺少根级 3D runtime');
 for(const n of runtimeFiles)fs.copyFileSync(path.join(ROOT,'online',n),path.join(SITE,n));
 fs.copyFileSync(infoPath,path.join(SITE,'release-info-online.json'));
 if(!info.runtime||!runtimeFiles.includes(path.basename(info.runtime.path)))fail('release-info runtime 与文件不一致');
 if(info.pdfRuntime&&(!runtimeFiles.includes(path.basename(info.pdfRuntime.path))||hash(path.join(SITE,path.basename(info.pdfRuntime.path)))!==info.pdfRuntime.sha256))fail('PDF runtime SHA-256 不一致');
 if(hash(path.join(SITE,path.basename(info.runtime.path)))!==info.runtime.sha256)fail('runtime SHA-256 不一致');
 manifest={target:'workbuddy-cloud',deploymentMode:'split',deployable:true,entry:'index.html',uploadDirectory:'site',shareCodePropagation:'loader-appends-query-to-root-runtime',requiredPlatformCapabilities:['root-level-multi-file-hosting','sharecode-query-on-root-assets','custom-security-headers-or-platform-approved-equivalent','brotli-or-gzip-compression','javascript-mime','versioned-rollback'],note:'生产模式：根级 3D runtime + sharecode 查询参数传播。'};
}
const platformSecurity = {
  customHeadersSupported: false,
  compressionManagedByPlatform: false,
  httpsEnforced: true,
  riskAccepted: true,
  riskOwner: '待指定',
  reviewDate: '2026-11-12',
  strictGateCommand: 'npm run test:online:platform:strict',
};
manifest.platformSecurity = platformSecurity;
const files=walk(SITE,SITE);
Object.assign(manifest,{version:info.version,buildTime:info.buildTime,gitCommit:info.gitCommit,gitTag:info.gitTag,gitDirty:info.gitDirty,files,requiredHeaders:{'Strict-Transport-Security':'max-age=31536000; includeSubDomains','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=()','X-Frame-Options':'DENY'}});
fs.writeFileSync(path.join(STAGE,'deploy-manifest.json'),JSON.stringify(manifest,null,2)+'\n','utf8');
const outDir=SINGLE?(process.env.CAD_WORKBUDDY_SINGLE_OUTPUT_DIR||''):(process.env.CAD_WORKBUDDY_OUTPUT_DIR||'');
if(outDir){const target=path.resolve(outDir);fs.mkdirSync(target,{recursive:true});copyTree(SITE,target);console.log('COPIED TO OUTPUT:',target);}
console.log('STAGED:',STAGE);console.log('UPLOAD DIRECTORY:',SITE);console.log('MODE:',manifest.deploymentMode,'DEPLOYABLE:',manifest.deployable);console.log('VERSION:',info.version,info.buildTime);console.log('FILES:',files.length);
// 发布运维加固：生成 split 上传包的同时，把该目录同步为「本地生产包镜像」
// （check_online.cjs 的 SHA 比对基准）。避免 online/ 被 test:full 重写后产生漂移误报。
// 仅 split 生效；single 回退包绝不污染生产镜像。可用 CAD_SYNC_PROD_MIRROR=0 禁用。
if(SPLIT&&process.env.CAD_SYNC_PROD_MIRROR!=='0'){
 const {syncProdMirror}=require('./sync_prod_mirror.cjs');
 const r=syncProdMirror({site:SITE});
 if(!r.ok)fail('本地生产镜像同步失败: '+r.reason);
 console.log('PROD MIRROR:',r.mirror,r.files.length+' 文件'+(r.removed&&r.removed.length?('，清理旧 runtime: '+r.removed.join(',')):''));
 console.log('  NOTE: 若线上尚未部署该 split/site，请先上传再执行 test:online:app');
}