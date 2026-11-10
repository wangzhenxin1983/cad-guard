'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const projectRoot = path.resolve(__dirname, '..');
function firstExisting(list){ return list.find(p => p && fs.existsSync(p)) || ''; }
function resolvePlaywright(){
  const candidates = [process.env.CAD_TEST_PLAYWRIGHT, 'playwright-core', 'C:/Users/53667/.workbuddy/binaries/node/workspace/node_modules/playwright-core'];
  for (const p of candidates) {
    if (!p) continue;
    try { return require(p); } catch (_e) {}
  }
  throw new Error('找不到 playwright-core；请设置 CAD_TEST_PLAYWRIGHT 或运行 npm install');
}
function resolveEdge(){
  const p = firstExisting([process.env.CAD_TEST_EDGE, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe']);
  if (!p) throw new Error('找不到 Microsoft Edge；请设置 CAD_TEST_EDGE');
  return p;
}
function pageUrl(rel){
  const relPath = rel || 'CADViewer-全能版.html';
  const p = path.isAbsolute(relPath) ? relPath : path.join(projectRoot, relPath);
  if (!fs.existsSync(p)) throw new Error('页面不存在: ' + p);
  return pathToFileURL(p).href;
}
function sample(name){ return path.join(__dirname, 'samples', name); }
function fixture(name){ return path.join(projectRoot, 'tests', 'fixtures', name); }
function optionalDwg(){ return process.env.CAD_TEST_DWG || ''; }
module.exports = { projectRoot, resolvePlaywright, resolveEdge, pageUrl, sample, fixture, optionalDwg };
