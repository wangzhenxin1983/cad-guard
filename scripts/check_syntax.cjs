'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const files = [
  'CADViewer-3D/core/drawing-model.js',
  'CADViewer-3D/core/feedback.js',
  'CADViewer-3D/core/experience.js',
  'CADViewer-3D/core/renderer.js',
  'CADViewer-3D/ai/knowledge-base.js',
  'CADViewer-3D/ai/process-capability.js',
  'CADViewer-3D/ai/title-block-extractor.js',
  'CADViewer-3D/ai/model-gateway.js',
  'CADViewer-3D/review/view-layout.js',
  'CADViewer-3D/review/rule-registry.js',
  'CADViewer-3D/review/review-session.js',
  'CADViewer-3D/review/rule-engine.js',
  'CADViewer-3D/platform/auth.js',
  'CADViewer-3D/platform/persistence.js',
  'CADViewer-3D/platform/audit.js',
  'CADViewer-3D/platform/share-link.js',
  'CADViewer-3D/platform/observability.js',
  'CADViewer-3D/modules.cjs',
  'CADViewer-3D/sync_html.cjs',
  'scripts/verify_rule_registry.cjs',
  'CADViewer-3D/build_single_all.cjs',
  'CADViewer-3D/build_online_split.cjs',
  'CADViewer-3D/build_single_3d.cjs',
  'CADViewer-3D/test_helpers.cjs',
  'CADViewer-3D/test_smoke.cjs',
  'CADViewer-3D/test_review_session.cjs',
  'CADViewer-3D/test_ai_engineer_v14.cjs',
  'CADViewer-3D/test_ai_gateway_v15.cjs',
  'CADViewer-3D/test_xss_regression.cjs',
  'CADViewer-3D/test_experience_v1.cjs',
  'CADViewer-3D/test_experience_p0.cjs',
  'scripts/pdf_fixture.cjs',
  'scripts/check_online.cjs',
  'scripts/check_online_bundle.cjs',
  'scripts/stage_workbuddy.cjs',
  'scripts/stage_public_host.cjs',
  'scripts/publish.cjs',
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
