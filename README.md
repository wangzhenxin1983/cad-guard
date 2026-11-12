# 机械图纸设计及工艺审查平台

单文件离线版 + WorkBuddy 在线分包版的 CAD 查看、编辑、审图与 AI 工程助手。

## 当前版本

V1.8.0

## 主要能力

- 2D：DXF/DWG、图层、捕捉、绘图、标注、编辑、撤销/重做、DXF 导出。
- PDF：打开即查看，分页/缩放/平移/翻页、导出当前页 PNG（查看型，纯本地解析）。
- 3D：STEP/IGES/STL/OBJ/GLB/PLY/DAE/3MF/FBX，编辑、测量、截图和多格式导出。
- 审查会话：保存审图版本、Issue 状态和整改历史，支持新增/已修复/持续存在/重新检出差异
- 审图：70 条本地硬规则，显式选择钣金、激光、CNC、3D 打印或模具工艺后执行对应规则。
- 分类：设计审图与加工审图分开展示，支持报告、CSV、Markdown、标记和误报管理。
- AI：解释问题、设计/工艺风险汇总、整改清单、技术要求和标题栏解析。
- 受控生成：2D 草图和 3D 基本体生成为 Beta，必须预览确认后插入。
- 在线分包：2D 首屏不加载 Three.js、OCCT 和 WASM；首次进入 3D 时才加载 3D 运行时。

## 源码结构

- `CADViewer-3D/modules.cjs`：模块加载顺序唯一真源。
- `CADViewer-3D/core/drawing-model.js`：2D 解析、编辑、渲染和导出。
- `CADViewer-3D/core/renderer.js`：3D 场景和模型操作。
- `CADViewer-3D/ai/model-gateway.js`：AI 工程助手与模型调用。
- `CADViewer-3D/review/rule-engine.js`：70 条审图规则。
- `CADViewer-3D/review/rule-registry.js`：规则元数据唯一运行时来源。
- `CADViewer-3D/ai/title-block-extractor.js`：标题栏和技术要求结构化。
- `CADViewer-3D/ai/knowledge-base.js`：本地知识库原型。
- `CADViewer-3D/ai/process-capability.js`：工艺能力配置原型。

## 构建

```powershell
npm run build
npm run build:online
```

输出：

- 离线版：`CADViewer-全能版.html`
- 离线归档：`release/CADViewer-全能版-1.8.0.html`
- 在线版：`online/index.html`
- 在线 3D 懒加载运行时：`online/3d-runtime.<hash>.js`
- 在线 PDF 懒加载运行时：`online/pdf-runtime.<hash>.js`

## WorkBuddy 云发布

生产模式使用根级 3D runtime 分包版，加载器会把入口 sharecode 传给 runtime：

```powershell
npm run publish:online
```

生产上传目录：

```text
release/workbuddy-stage/split/site/
```

单文件版保留为回退模式：

```powershell
npm run publish:online:single
```

回退目录：

```text
release/workbuddy-stage/single/site/
```

### 本地生产包镜像（线上 SHA 门禁基准）

`npm run publish:online` / `npm run stage:workbuddy:split` 生成上传包时，会把
`split/site` 的 4 个根级文件自动同步到 `工作/CAD编辑器在线版/`，使
`test:online:app` 的「SHA-256 与本地生产包一致」基准恒等于实际部署目录。
`test:full` 末尾会重写 `online/`，但不会触碰该镜像或上传包。

```powershell
npm run sync:prod-mirror:check   # 只读比对，不一致退出码 1
npm run sync:prod-mirror         # 手动补同步（部署后）
```

可用 `CAD_PROD_MIRROR_DIR` 覆盖镜像目录、`CAD_SYNC_PROD_MIRROR=0` 关闭自动同步。
注意：重新构建后若**尚未上传**，`test:online:app` 会因线上仍是旧版而报 SHA 不一致，属预期提示。


## 测试

```powershell
npm test
npm run test:full
```

- `npm test`：规则注册表、语法、发布指纹和冒烟测试。
- `npm run test:full`：2D/3D、AI、WorkBuddy、审图、在线分包和 3D 懒加载。
- `npm run test:online`：部署后的平台安全能力、版本、懒加载和移动端检查。

真实企业图纸、分享码和模型密钥不得进入仓库。

## 免费 Beta 文档

- `PRIVACY.md`
- `TERMS-OF-USE.md`
- `KNOWN-LIMITATIONS.md`
- `BETA-TESTING.md`
