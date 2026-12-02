# 本地网页控制台

在项目根目录运行 `pnpm console`，打开 `http://127.0.0.1:6712/`。需要 Node.js 24 或更高版本。内置界面无需前端构建；另行配置的本机界面使用预先构建的静态文件。若要指定网关配置或使用其他端口：

```powershell
node scripts/console.js --config config.local.json --port 6713
```

默认选择 `config.local.json`，其次是唯一的 `config.<账号>.local.json`，否则使用 `config.mock.json`。存在多个账号配置且没有默认配置时，必须显式选一个。此命令不会启动或重启网关。

- **总览**：消息流量可切换最近 6、12、24 个自然小时（含当前小时），数值来自所选账号已保存的接收事件。待投递数是尚未标记 WebSocket 写入成功的事件数。
- **事件日志**：按类型筛选最近 100 条事件或诊断，导出当前筛选结果。页面只返回元数据，不返回正文、好友标识、申请凭据和底层日志。
- **连接自检**：检查配置里的本机 OneBot TCP 端口、消息库可读性与账号观测状态。端口检查不会调用 QQ 动作。
- **动作目录**：搜索扩展动作，查看必填和可选参数，复制 OneBot 请求模板；不会执行模板。
- **设置**：选择深色、浅色或跟随系统，设置刷新间隔或暂停自动刷新。偏好保存在当前浏览器。

SQLite 以只读方式打开，缺库与读取故障不显示为零流量。在线标记来自所选配置数据目录的 `live-test.log`：日志末尾必须是足够新的在线状态记录；无日志、过期或无法证明状态仍有效时显示“无近期心跳”。模拟模式单独标记。顶部刷新只重新读取数据，不触发登录。

## 选择本机界面

没有额外配置时使用仓库自带的 NeoLuna 界面。可以用 `node scripts/console.js --ui-dir <dist目录>` 单次加载其他本机前端，或在项目根目录的 `config.console-ui.local.json` 写入 `{"directory":"data/console-ui/dist"}` 作为本机默认值（相对路径以项目根目录为准）。要临时恢复内置界面，运行 `node scripts/console.js --builtin`。更改构建后只需重启控制台，不需要重启网关。

服务只提供构建目录中的 `index.html`、`assets/app.js`、`assets/index.css`、`logo.png`、`favicon.svg` 和 `LICENSE.txt`。这六个文件都应存在。前端沿用原有的同源只读接口和账号数据范围。

本私有仓库的 `private/snowluma-webui` 分支单独备份了所有者自用的 SnowLuma 网页源码与原许可。要在新机器恢复，从本仓库检出该分支到另一个目录，运行 `pnpm install --frozen-lockfile --ignore-scripts` 和 `pnpm build`，然后在 `main` 的工作目录用 `--ui-dir` 指向生成的 `dist`。两个分支都不包含实号配置或消息数据库。
