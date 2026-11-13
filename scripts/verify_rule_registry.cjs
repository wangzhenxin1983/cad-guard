'use strict';
// 只读校验：rule-registry.js 的规则键必须与 rule-engine.js run() 中注册的规则调用一致。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const registryPath = path.join(ROOT, 'CADViewer-3D/review/rule-registry.js');
const enginePath = path.join(ROOT, 'CADViewer-3D/review/rule-engine.js');
const registry = fs.readFileSync(registryPath, 'utf8');
const engine = fs.readFileSync(enginePath, 'utf8');
const start = registry.indexOf('const RULE_META =');
const end = registry.indexOf('\n};', start);
if (start < 0 || end < 0) throw new Error('无法解析 rule-registry.js 的 RULE_META');
const sandbox = {};
vm.runInNewContext(registry.slice(start, end + 3) + '\nresult = RULE_META;', sandbox, { filename: registryPath });
const meta = sandbox.result;
if (!meta || typeof meta !== 'object') throw new Error('RULE_META 解析失败');
// run() 自模块拆分起带 options 参数，解析式需兼容形参（校验断言不变）
const runMatch = engine.match(/function run\([^)]*\)\{[\s\S]*?\n  \}/);
if (!runMatch) throw new Error('无法解析 rule-engine.js run()');
const calls = [...runMatch[0].matchAll(/rule(\w+)\(/g)].map(m => m[1]);
const registered = [...new Set(calls)];
const metaKeys = Object.keys(meta);
const missingMeta = registered.filter(k => !meta[k]);
const unusedMeta = metaKeys.filter(k => !registered.includes(k));
const ids = metaKeys.map(k => meta[k].id);
const duplicateIds = ids.filter((id, i) => id && ids.indexOf(id) !== i);
let failed = 0;
function chk(name, ok, detail){ console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); if (!ok) failed++; }
chk('规则注册表数量为 70', metaKeys.length === 70, String(metaKeys.length));
chk('run() 规则调用数量为 70', registered.length === 70, String(registered.length));
chk('所有规则调用有元数据', missingMeta.length === 0, missingMeta.join(', '));
chk('不存在未调用元数据', unusedMeta.length === 0, unusedMeta.join(', '));
chk('规则 ID 唯一', duplicateIds.length === 0, duplicateIds.join(', '));
if (failed) process.exit(1);