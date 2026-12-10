// modules.cjs — 单一加载顺序真源
// 所有脚本（项目模块 + 第三方依赖 + SDK）的加载顺序唯一来源。
// - CADViewer-V3-dev.html 的 <script> 块由 sync_html.cjs 生成
// - build_single_all.cjs 全部内联
// - build_online_split.cjs 将 lazy3D=true 的模块打包为按需加载的 3D 运行时
//
// 约定：
//   src: 相对 CADViewer-3D/ 的路径
//   note: 可选注释
//   lazy3D: 在线版首次进入 3D 时才加载；单文件版仍全部内联

const MODULES = [
  { src: 'core/drawing-model.js' },

  { src: 'deps/package/build/three.min.js', lazy3D: true },
  { src: 'deps/package/examples/js/controls/OrbitControls.js', lazy3D: true },
  { src: 'deps/package/examples/js/libs/fflate.min.js', lazy3D: true, note: 'fflate：3MF/FBX/AMF/VTK 等加载器依赖全局 fflate，必须在其之前' },
  { src: 'deps/package/examples/js/loaders/TGALoader.js', lazy3D: true, note: 'TGALoader：ColladaLoader 的 TGA 贴图依赖，必须在其之前' },
  { src: 'deps/package/examples/js/loaders/STLLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/OBJLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/GLTFLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/PLYLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/ColladaLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/3MFLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/loaders/FBXLoader.js', lazy3D: true },
  { src: 'deps/package/examples/js/controls/TransformControls.js', lazy3D: true },
  { src: 'deps/package/examples/js/exporters/GLTFExporter.js', lazy3D: true },
  { src: 'deps/package/examples/js/exporters/STLExporter.js', lazy3D: true },
  { src: 'deps/package/examples/js/exporters/OBJExporter.js', lazy3D: true },

  { src: 'deps/package/dist/occt-import-js.js', lazy3D: true },
  { src: 'deps/occt_wasm_base64.js', lazy3D: true },
  { src: 'core/renderer.js', lazy3D: true },

  { src: 'wbc_sdk.global.js', note: 'WorkBuddy 云服务 SDK（IIFE 全局 WorkBuddyCloud）：AI 面板「WorkBuddy 模型」通道依赖，必须先于 ai/model-gateway.js' },
  { src: 'ai/knowledge-base.js', note: '阶段 4：企业规范知识库（window.CADKB），必须在 ai/model-gateway.js 前' },
  { src: 'ai/process-capability.js', note: '阶段 4：工艺能力配置（window.CADProcessCapability），必须在 ai/model-gateway.js 前' },
  { src: 'ai/model-gateway.js', note: 'AI 工程助手：审图解释/整改建议 + 受控 2D/3D 生成 Beta' },
  { src: 'review/view-layout.js', note: '审图视图/图框识别：提供跨视图隔离' },
  { src: 'review/review-session.js', note: '审查会话与整改状态持久化，必须在 rule-engine.js 前' },
  { src: 'review/rule-registry.js', note: 'RULE_META Registry：70 条规则元数据 + 中文规则名映射表，必须在 review/rule-engine.js 前' },
  { src: 'ai/title-block-extractor.js', note: 'STRUCTURED_EXTRACT：标题栏结构化抽取 + 技术要求分条 + 企业模板配置，必须在 review/rule-engine.js 前' },
  { src: 'review/manufacturing-context.js', note: '第二阶段：制造上下文（工艺必选门禁），必须在 review/rule-engine.js 前' },
  { src: 'review/difficulty-model.js', note: '第二阶段：加工难度 D1～D5 确定性模型，必须在 review/rule-engine.js 前' },
  { src: 'review/economics-model.js', note: '第二阶段：相对成本指数（估算，非报价），必须在 review/rule-engine.js 前' },
  { src: 'review/rule-engine.js', note: '机械图纸硬规则审查：只读 model，纯本地' },

  { src: 'deps/pdfjs/pdf.min.js', lazyPDF: true, note: 'PDF.js 主库（查看型 PDF 图纸）：在线版首次打开 PDF 时懒加载为 pdf-runtime；单文件版内联' },
  { src: 'core/pdf-viewer.js', note: 'PDF 查看器控制器（查看型 PDF 图纸）：打开/翻页/缩放/平移/导出当前页 PNG，纯本地解析' },
  { src: 'core/feedback.js', note: '正式反馈入口（💬 反馈）：诊断信息复制 + 邮件指引，纯本地，不含图纸内容' },
  { src: 'core/experience.js', note: '首次体验增强：三步引导/示例图纸/加载阶段进度/工具栏分级/移动端底栏与审查抽屉，全本地' },
];

function scriptTag(m) {
  return `<script src="${m.src}"></script>`;
}
function noteComment(m) {
  return m.note ? `<!-- ${m.note} -->` : '';
}
function htmlBlock() {
  return MODULES.map(m => {
    const c = noteComment(m);
    return (c ? c + '\n' : '') + scriptTag(m);
  }).join('\n');
}
module.exports = { MODULES, scriptTag, noteComment, htmlBlock };