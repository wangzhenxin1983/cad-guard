# WorkBuddy 云发布适配

当前 WorkBuddy sharecode 网关不能把访问鉴权传播给浏览器加载的子资源，因此生产在线版必须使用单文件自包含 HTML。

## 生产发布

```powershell
npm run publish:online
```

上传目录：

```text
release/workbuddy-stage/single/site/
```

产物：

- `index.html`：单文件自包含版
- `release-info-online.json`：版本、哈希和 deploymentMode=single-file

## 分包研发预览

```powershell
npm run publish:online:split
```

输出：

```text
release/workbuddy-stage/split-preview/site/
```

该包标记为 `deployable=false`，不得上传当前 WorkBuddy 生产环境。

阻断原因：

- 入口 URL 的 `?sharecode` 不会自动继承到 `dist/3d-runtime.*.js`
- 无 sharecode 的子资源返回 403
- 带 sharecode 的子资源仍返回 404

## 平台侧待确认

- sharecode 是否支持 Cookie 或 Session 鉴权
- 是否支持路径级分享码
- 是否支持签名子资源 URL
- 自定义安全响应头
- Brotli/Gzip
- 版本回滚

平台能力满足前，多文件分包方案冻结。

## 部署后检查

```powershell
$env:CAD_ONLINE_URL='完整线上访问地址'
npm run test:online
```

检查脚本会读取 `cad-viewer-deployment` 元数据：

- `single-file`：验证 3D 已内联、无 runtime 子资源请求
- `split`：验证首屏不加载 3D、首次进入 3D 时 runtime 可访问
