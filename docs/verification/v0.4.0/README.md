# v0.4.0 验证记录

日期：2026-12-01（Asia/Shanghai）。Node.js v24.22.3；固定 Acidify 1.7.3、ws 8.23.1。

| 检查 | 结果 | 记录 |
| --- | --- | --- |
| 完整回归 | 80 项通过，0 失败/取消/跳过 | `tests.tap` |
| JavaScript 语法 | 41 个文件通过 | `syntax.json` |
| OneBot v11 离线演示 | 查询、模拟收发、快照和不支持消息段报错正常；持久化消息 ID 9、10 | `demo.txt` |
| 核心和命令证据核查 | 指纹、18 个服务定义、16 个不同命令通过 | `doctor.json` |
| Linux 39038 profile | 9 条无需签名命令、完整命令决策与 11 处流程证据 | `profile-linux-39038.json` |
| Linux 46494 profile | 同一有限清单，绑定不同完整 AppInfo | `profile-linux-46494.json` |
| 含 profile 的独立离线预检 | 正确绑定完整 AppInfo，生效 9 条，未启动网络 | `probe-profile-offline.json` |
| 默认模拟配置预检 | 通过，未启动网络 | `preflight-mock.json` |

新增测试覆盖：源码文件哈希与证据行、固定 JS 服务构造函数对应关系、两套真实 bundled AppInfo、profile 不默认启用、错误平台/版本/AppId/SubAppId 拒绝、手动清单合并去重、受保护命令禁止豁免、未审查命令默认要求签名、目录证据改动检出、审核报告拒绝覆盖。

离线预检进一步在构造 Bot 前取消父作用域；测试拦截 Node TCP、DNS、HTTP、HTTPS、TLS、fetch 入口，调用真实核心预检后继续等待事件循环，连接尝试数为 0。此项是本地行为验证，不是操作系统网络沙箱。

独立预检材料保存在 `data/probe-verification-v0.4.0/`，只有固定包 AppInfo 和回环占位 URL，没有真实账号、会话或 token。原先各版本的验证文件保留。

未验证：真实签名服务、签名有效性、QQ 当前支持的协议身份、实际登录及消息收发。本轮没有运行官方组件或操作真实账号。新增 profile 只经过静态来源核对与本地测试，不能描述为已验证可上线。
