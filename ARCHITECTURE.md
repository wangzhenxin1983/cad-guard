# 架构说明

## 开发源码

- `CADViewer-V3-dev.html`：DOM、样式和模块装配入口
- `cad2d_module.js`：2D 解析、渲染、选择、编辑、标注、导出和状态历史
- `c3d_module.js`：独立 3D 覆盖层、格式加载、编辑、标准视图和 GLB/PNG 导出
- `ai_module.js`：AI 配置、请求、JSON 校验、生成预览和插入
- `review_module.js`：70 条本地审图规则、报告、标记和误报管理

## 发布构建

`build_single_all.cjs` 按顺序将 2D 模块、three.js、模型加载器、OCCT WASM、3D/AI/审图模块内联到单个 HTML。最终输出：

- `CADViewer-全能版.html`
- `CAD编辑器.html`（逐字节相同）
- `release/CADViewer-全能版-<version>.html`
- `release/release-info.json`

## 后续演进

下一步建议继续拆分 2D 模块内部职责，但不改变当前全局导出和单文件交付方式：

- 解析器与 DXF 导出
- Canvas 渲染器
- 命令与撤销历史
- 空间索引与命中测试
- 图层、属性与标注编辑

拆分完成后可逐步增加 TypeScript/JSDoc 类型检查和更细粒度单元测试。
