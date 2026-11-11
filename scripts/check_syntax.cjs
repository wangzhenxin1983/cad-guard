'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const files = [
  'CADViewer-3D/cad2d_module.js',
  'CADViewer-3D/c3d_module.js',
  'CADViewer-3D/ai_module.js',
  'CADViewer-3D/review_layout.js',
  'CADViewer-3D/review_module.js',
  'CADViewer-3D/build_single_all.cjs',
  'CADViewer-3D/build_single_3d.cjs',
  'CADViewer-3D/test_helpers.cjs',
  'CADViewer-3D/test_smoke.cjs',
  'CADViewer-3D/test_ai_engineer_v14.cjs',
  'CADViewer-3D/test_wb_v13.cjs',
  'scripts/check_online.cjs',
  'scripts/verify_release.cjs'
];
let failed = 0;
for (const rel of files) {
  const p = path.join(root, rel);
  try {
    const s = fs.readFileSync(p, 'utf8');
    new vm.Script(s, { filename: p });
    console.log('PASS | 语法 | ' + rel);
  } catch (e) {
    failed++;
    console.error('FAIL | 语法 | ' + rel + ' | ' + e.message);
  }
}
if (failed) process.exitCode = 1;
