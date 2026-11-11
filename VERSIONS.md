# 版本与依赖记录

## 应用

| 组件 | 版本 | 说明 |
|---|---:|---|
| 机械图纸设计及工艺审查平台 | 1.6.2 | 单文件生产发布、分包预览隔离、AI 证据链 |
| CADReview | 0.19.0 | 70 条机械图纸规则 |

## 运行依赖

| 依赖 | 版本 | 许可证 | 用途 |
|---|---:|---|---|
| three.js | 0.128.0 | MIT | WebGL 3D 渲染 |
| occt-import-js | 随 deps/package 提供 | LGPL-2.1 | STEP/IGES B-rep 解析 |
| OpenCascade | 随 occt-import-js WASM 提供 | LGPL-2.1 | CAD 几何内核 |
| fflate | 随 three.js examples 提供 | MIT | 3MF/FBX 等解压 |
| acadrust/dwgdxf | 随 dwg-runtime.js 提供 | MIT（以源文件声明为准） | DWG 转 DXF |

发布前应重新核对 `deps` 中许可证原文及实际版本。
