// sync_html.cjs — 从 modules.cjs 重新生成 CADViewer-V3-dev.html 的 <script> 模块块
// 仅替换 <!-- MODULES:START --> 与 <!-- MODULES:END --> 之间的内容，其余 HTML 不动。
const fs = require('fs');
const path = require('path');
const { htmlBlock } = require('./modules.cjs');

const DIR = __dirname;
const htmlPath = path.join(DIR, 'CADViewer-V3-dev.html');
let html = fs.readFileSync(htmlPath, 'utf8');

const START = '<!-- MODULES:START';
const END = '<!-- MODULES:END -->';
const i = html.indexOf(START);
const j = html.indexOf(END);
if (i < 0 || j < 0) throw new Error('dev HTML 缺少 MODULES:START / MODULES:END 标记');
// START 标记所在行的开头（含注释整行）
const lineStart = html.lastIndexOf('\n', i) + 1;
// END 标记所在行的结尾
const lineEnd = html.indexOf('\n', j);
const endPos = lineEnd < 0 ? html.length : lineEnd;
const before = html.slice(0, lineStart);
const after = html.slice(endPos);
const block = '<!-- MODULES:START（由 modules.cjs 生成，修改加载顺序请改 modules.cjs 后跑 node sync_html.cjs） -->\n'
  + htmlBlock() + '\n'
  + '<!-- MODULES:END -->';
const next = before + block + after;
fs.writeFileSync(htmlPath, next, 'utf8');
console.log('SYNCED dev HTML 脚本块 →', (htmlBlock().match(/<script/g) || []).length, '个模块标签');
