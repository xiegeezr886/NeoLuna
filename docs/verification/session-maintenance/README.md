# 会话维护与安全提示诊断验证

日期：2026-12-02，Windows 本地验证。保留普通个人号、纯外置、不注入；本轮未启动真实 QQ 登录、续期或消息发送，未重启已有真实网关。

用户报告约 2.5 小时和 6 小时下线，并在手机 QQ 收到安全提示或设备确认。本机已有离线记录仅显示登录失效，尚不足以确定根因。A1 续期目前是默认关闭的实验能力，不能据此声称已解决风控。

## 验证范围

单元测试覆盖按凭据年龄调度、默认六小时不认证、重复续期、在途请求排空、超时和失败停止、不产生立即重试循环。真实 Worker 配合替代核心验证新票据落盘、业务暂停与恢复、在途发送回执保留、设备验证失败终止且不再生成二维码，以及心跳/重连证据进入离线快照。所有测试账号状态隔离在临时主目录。

传输日志提取仅匹配固定核心 `PacketContext` 模板，测试拒绝原始异常、附带秘密的文字、其他标签和越界数字。预检使用取消的协程作用域构造核心，只核查配置与 API，不请求签名或联网。

| 检查 | 结果 | 文件 |
| --- | --- | --- |
| 最终完整测试 | 187 项通过，0 失败/取消/跳过，退出码 0 | `full-tests.tap` |
| GitHub 发布目录独立回归 | 187 项通过，0 失败/取消/跳过，退出码 0 | `published-tests.tap` |
| 当前 AstrBot 配置离线预检 | 退出码 0，`network_started=false`，`session_renewal.policy.enabled=false` | `preflight.json` |
| 增加传输快照集成测试前完整测试 | 186 项通过 | `prior-full-tests.tap` |
| 早期调度及相关测试 | 43 项通过 | `targeted-tests.tap` |

以最终完整测试为准。上述文件均不含真实会话密钥。当前网关没有重启，新增代码将在下次正常启动时加载，不能把源码修改当作已部署到现有进程。

发布目录另通过 `node scripts/doctor.js` 与 `node scripts/demo.js`，均退出码 0。发布测试使用仓库自带的来源核对资料，不依赖开发环境的 `research/` 目录。

## 本地源码依据

- 已安装核心声明：`node_modules/@acidify/core/dist/acidify-acidify-core.d.ts` 的 `renewSession()`。
- 开发环境的固定研究源码（未随发布仓库附带）：`research/2026-12-01/phase2/LagrangeDev--acidify/acidify-core/src/commonMain/kotlin/org/ntqqrev/acidify/LoginOps.kt`，续期使用 A1、发布新票据、注册，以及初次登录的二维码回退。
- 同一路径下 `internal/context/PacketContext.kt` 的心跳错误、普通传输重连和固定日志模板，以及 `logging/Logger.kt` 的日志处理器接口。

预检通过不代表签名被服务端持续接受；源码行为、替代核心测试也不能证明手机安全提示的触发原因。真实账号的 2.5 小时与 6 小时问题仍未通过长期在线验收。
