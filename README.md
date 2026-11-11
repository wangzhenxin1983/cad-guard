# CAD 浏览工具

单文件、无后端的 CAD 查看/编辑工具，支持 2D DWG/DXF、3D 模型、AI 工程助手和机械图纸规则审查。

## 当前版本

V1.5.2

主要能力：

- 2D：DXF/DWG、图层、捕捉、绘图、标注、移动/复制/偏移/旋转/列阵、撤销/重做、导出 DXF
- 显示：剖面线和形位公差默认显示，可通过工具栏按需隐藏，原始数据和 DXF 导出不受影响
- 3D：STEP/IGES/STL/OBJ/GLB/PLY/DAE/3MF/FBX，编辑、标准视图、两点测量、截图、导出 GLB
- AI：工程助手解释审图问题、汇总设计与工艺风险、生成整改清单、解析技术要求和标题栏；2D/3D 生成保留为 Beta 并先预览后插入
- 审图：70 条本地硬规则，先选择钣金/激光/CNC/3D打印/模具工艺；未选择时只运行通用图纸规范
- 审图：结果分为“设计审图”和“加工审图”，支持分类筛选、图面标记、报告导出、误报忽略/恢复和工艺范围持久化

## 目录约定

- `CADViewer-3D/CADViewer-V3-dev.html`：开发入口
- `CADViewer-3D/cad2d_module.js`：2D 主逻辑
- `CADViewer-3D/c3d_module.js`：3D 模块
- `CADViewer-3D/ai_module.js`：AI 工程助手与受控生成 Beta 模块
- `CADViewer-3D/review_layout.js`：视图/图框布局识别 V1
- `CADViewer-3D/review_module.js`：审图模块
- `CADViewer-全能版.html`：最新发布成品
- `release/`：版本化成品和发布元数据

## 构建

```powershell
npm run build
npm run verify
```

`npm run build` 只生成仓库内成品和版本归档，不覆盖任何外部目录。发布到 WorkBuddy 在线目录必须显式运行 `npm run publish:online`。发布元数据包含 Git commit、tag、构建时间、SHA-256 和部署目标。

## 测试

```powershell
npm test
npm run test:full
```

- `npm test`：语法、发布一致性和无头 Edge 冒烟测试
- `npm run test:full`：额外覆盖 2D/3D 切换、全 3D 格式、3D 测量、AI 工程助手、AI 预览与安全、WorkBuddy 通道和审图误报管理

可选环境变量：

```text
CAD_TEST_PAGE
CAD_TEST_EDGE
CAD_TEST_PLAYWRIGHT
CAD_TEST_DWG
CAD_TEST_STEP
CAD_TEST_SHIP_A
CAD_TEST_OPENSSL
```

真实企业图纸不进入仓库；默认测试使用 `CADViewer-3D/samples` 和 `tests/fixtures`。

## 发布规则

1. 只修改开发源码和模块文件。
2. 不手工修改根目录成品。
3. 每次发布必须运行 `npm run build`、`npm run verify`、`npm test`；高风险改动运行 `npm run test:full`。
4. 线上发布必须显式运行 `npm run publish:online`，随后用 `CAD_ONLINE_URL` 执行 `npm run test:online`。
5. 网关安全头按 `deploy/security-headers.md` 配置；模型服务按 `docs/workbuddy-llm-security-checklist.md` 复核。
6. 发布信息以 `release/release-info.json` 为准。

## 线上检查

```powershell
$env:CAD_ONLINE_URL='完整访问地址（可含分享码）'
npm run test:online
```

分享码只通过环境变量传入，不写入源码、文档或发布元数据。
