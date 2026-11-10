# CAD 浏览工具

单文件、无后端的 CAD 查看/编辑工具，支持 2D DWG/DXF、3D 模型、AI 绘图和机械图纸规则审查。

## 当前版本

V1.4.0

主要能力：

- 2D：DXF/DWG、图层、捕捉、绘图、标注、移动/复制/偏移/旋转/列阵、撤销/重做、导出 DXF
- 3D：STEP/IGES/STL/OBJ/GLB/PLY/DAE/3MF/FBX，编辑、标准视图、两点测量、截图、导出 GLB
- AI：OpenAI 兼容接口，2D/3D 生成先预览后插入
- 审图：70 条本地硬规则，先选择钣金/激光/CNC/3D打印/模具工艺；未选择时只运行通用图纸规范
- 审图：支持图面标记、报告导出、误报忽略/恢复和工艺范围持久化

## 目录约定

- `CADViewer-3D/CADViewer-V3-dev.html`：开发入口
- `CADViewer-3D/cad2d_module.js`：2D 主逻辑
- `CADViewer-3D/c3d_module.js`：3D 模块
- `CADViewer-3D/ai_module.js`：AI 绘图模块
- `CADViewer-3D/review_layout.js`：视图/图框布局识别 V1
- `CADViewer-3D/review_module.js`：审图模块
- `CADViewer-全能版.html`：最新发布成品
- `CAD编辑器.html`：兼容旧快捷方式的同步副本
- `release/`：版本化成品和发布元数据

## 构建

```powershell
npm run build
npm run verify
```

构建会完成源码和依赖内联、版本及构建时间写入、双副本同步、SHA-256 计算和发布元数据生成。任何副本哈希不一致都会失败。

## 测试

```powershell
npm test
npm run test:full
```

- `npm test`：语法、发布一致性和无头 Edge 冒烟测试
- `npm run test:full`：额外覆盖 2D/3D 切换、全 3D 格式、3D 测量、AI 预览与安全、审图误报管理

可选环境变量：

```text
CAD_TEST_PAGE
CAD_TEST_EDGE
CAD_TEST_PLAYWRIGHT
CAD_TEST_DWG
CAD_TEST_STEP
CAD_TEST_SHIP_A
CAD_TEST_SHIP_B
```

真实企业图纸不进入仓库；默认测试使用 `CADViewer-3D/samples` 和 `tests/fixtures`。

## 发布规则

1. 只修改开发源码和模块文件。
2. 不手工修改根目录成品。
3. 每次发布必须运行 `npm run build`、`npm run verify`、`npm test`；高风险改动运行 `npm run test:full`。
4. 发布信息以 `release/release-info.json` 为准。
