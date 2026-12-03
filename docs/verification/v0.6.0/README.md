# 风险面收敛验证

日期：2026-12-03，Windows 本地验证。Node.js v24.21.0。本轮没有启动真实 QQ 登录、没有发送消息、没有请求签名服务，也没有重启现有网关。

## 范围

新增 `acidify.risk`：在协议 Worker 的 RPC 入口、先于 `acidify.safety` 的频率预算执行活跃时段、登录预热、敏感面默认拒绝、小时与单会话发送预算、单会话时长标记和请求抖动；本次会话的风险计数写入 `session-health.json`，下线时进入 `last-offline.json`。

目标不是“零风控”。它只减少可观测的机器化特征，并为下一次下线留下可归因证据。逐步说明见 [风控面复核与调整](../../risk-control-route.md)。

## 结果

| 检查 | 结果 | 文件 |
| --- | --- | --- |
| 最终完整测试 | 199 项通过，0 失败/取消/跳过，退出码 0 | `full-tests.tap` |
| 新增风险策略单元测试 | 10 项通过 | `risk-control.tap` |
| `node scripts/doctor.js` | 退出码 0，`offlinePackageCheck=passed` | `doctor.json` |
| 当前 AstrBot 配置离线预检 | 退出码 0，`network_started=false`，`risk.enabled=true`，AppInfo 平台警告存在 | `preflight-astrbot.json` |

Worker 级用例验证：登录预热期内发送在进入协议核心前被拒绝（`RISK_WARMUP`，retcode 1429），只读查询不受影响；敏感动作默认被拒绝（`SENSITIVE_ACTION_BLOCKED`，retcode 1405）。两项都通过 `get_status.neoluna.risk_control` 暴露策略、计数与拦截次数。

## 未验证

- 没有真实账号长时间在线数据，不能证明触发概率下降，也不能证明风控根因。
- 当前真实配置未填写 `acidify.risk.activeHours`，因此 `--check` 显示 `activeHours: null`；本轮没有替用户启用时段限制。
- 固定核心的心跳、登录初始化、事件补全查询和传输重连不受本地风险策略控制。
- 预检中的平台警告说明协议进程运行在 Windows 而 AppInfo 声明 Linux；本轮没有迁移部署。
