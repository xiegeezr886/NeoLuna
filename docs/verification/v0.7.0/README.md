# 干净下线、下线退避与诊断验证

日期：2026-12-03，Windows 本地验证。Node.js v24.21.0。本轮没有启动真实 QQ 登录、没有发送消息、没有请求签名服务，也没有重启现有网关。

## 范围

延续 [风控面复核与调整](../../risk-control-route.md) 的结论——个人号协议路线无法做到“不触发风控”，只能降低暴露面、留下证据、降低恢复成本——本轮处理三件“不要跟服务端对着干”的事：

1. **干净下线**：停止网关时先调用核心 `offline()`（上报下线并关闭连接，最多等 1.5 秒），而不是直接 `process.exit` 丢弃 socket；主动停止期间的离线事件不计为“被踢”。
2. **下线退避**：同一天内每多一次确认下线，下一次冷却翻倍（30 分钟 → 1 小时 → 2 小时 → 4 小时 → 上限 6 小时），24 小时内无新下线后回到基数。反复被踢后快速重登会放大暴露面，退避是刻意的。
3. **下线诊断**：新增 `scripts/session-report.js`（`pnpm report`），汇总下线分类、在线时长、票据年龄、心跳/重连计数与本次会话的风险计数，并按分类给出处置提示；只读本地文件，不联网。

## 结果

| 检查 | 结果 | 文件 |
| --- | --- | --- |
| 最终完整测试 | 203 项通过，0 失败/取消/跳过，退出码 0（在 v0.6.0 的 199 项基础上新增 4 项） | `full-tests.tap` |
| `node scripts/doctor.js` | 退出码 0，`offlinePackageCheck=passed` | `doctor.json` |
| 当前 AstrBot 配置离线预检 | 退出码 0，`network_started=false`，`adapter_methods` 含 `offline`，AppInfo 平台警告存在 | `preflight-astrbot.json` |
| 当前账号目录诊断样本 | 退出码 0，读出下线分类与原文，提示先对照手机时间 | `session-report.txt` |

关键用例：

- `worker closes the QQ session cleanly instead of dropping the socket`：以替代核心验证停止路径确实调用了 `offline()`，且停止后不产生终端故障码。
- `repeated kicks double the offline backoff within one day and are capped`：验证 30m/1h/2h/4h/6h/6h 的序列、跨进程持久、24 小时窗口回退到基数。
- 诊断脚本覆盖有快照、无文件、损坏 JSON 三种输入；无文件与损坏 JSON 都以退出码 1 结束并给出明确提示。

## 未验证

- 干净下线只在替代核心上验证。固定核心 `offline()` 的真实上报效果、以及它是否改变服务端对会话的信任判断，只有实号长期在线才能观察。
- 退避参数是本地策略，不是腾讯阈值；本轮不能证明它降低触发概率。
- 没有真实账号数据，`session-report.txt` 来自已有的一次旧记录（不含 `session_health` 快照），只用于展示输出形状。
- 固定核心内部的 TCP 重连与心跳仍不受本地策略控制，见 [个人号稳定性调整](../../personal-account-stability.md) 的边界一节。
