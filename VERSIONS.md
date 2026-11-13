# 版本与依赖记录

## 应用

| 组件 | 版本 | 说明 |
|---|---:|---|
| 机械图纸设计及工艺审查平台 | 1.9.2 | 移除侧栏重复的模块入口卡片，保留制造上下文向导与合并导出 |
| 机械图纸设计及工艺审查平台 | 1.9.1 | 主页面与 3D 覆盖层双审查入口、取消全量审图按钮、可加工性门禁可见性修复 |
| 机械图纸设计及工艺审查平台 | 1.9.0 | 审查中心双模块拆分、可加工性审查 MVP（工艺必选门禁 / D1～D5 难度 / 相对成本估算） |
| CADReview | 0.21.0 | 70 条规则、审查会话与整改状态、模块分流与评估记录 |

## 运行依赖

| 依赖 | 版本 | 许可证 | 用途 |
|---|---:|---|---|
| three.js | 0.128.0 | MIT | WebGL 3D 渲染 |
| occt-import-js | 随 deps/package 提供 | LGPL-2.1 | STEP/IGES B-rep 解析 |
| OpenCascade | 随 occt-import-js WASM 提供 | LGPL-2.1 | CAD 几何内核 |
| fflate | 随 three.js examples 提供 | MIT | 3MF/FBX 等解压 |
| acadrust/dwgdxf | 随 dwg-runtime.js 提供 | MIT（以源文件声明为准） | DWG 转 DXF |

发布前应重新核对 `deps` 中许可证原文及实际版本。
