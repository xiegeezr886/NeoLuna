# 小号真实接入测试

更新于 **2026-12-02，Asia/Shanghai**。小号 **[ACCOUNT]** 曾通过网关登录并核对账号。归档的 `live-test.05-group-receive.log` 在同一会话内记录了 3 次返回消息编号的私聊发送和 2 条入站群消息。这能证明接口实际收过消息、受理过发送，不能证明每条都送达对端。另一次会话失效，最近一次 AstrBot 尝试停在二维码过期。这些记录不能合并为持续在线时长。

## 连续收发怎么验收

先约定观察时长、测试时段和一个双方同意的测试会话。每个时段由对端发送不同的测试编号，核对 OneBot 收到该编号；再从小号回复，让对端核对回复编号和到达时间。分别保留两个方向的确认。任一时段漏测，就标记为缺证；出现离线或需要重新验证，就结束本轮，记录原因。重新登录后另起一轮。

`scripts/live-test.js` 的记录带 UTC 时间。身份核对成功后，`status` 和 `observation_ended` 的 `observed_online_ms` 是从核对身份到最后一次有效在线状态的单调时钟时长。心跳间隔超过「配置周期的三倍加五秒」时结束观察，空白时段不计入；OneBot 重连也会开始新一段。`received_events` 统计本段观察到的入站消息事件（可能含网关补投），`send_actions_accepted` 只统计本测试器收到消息编号的发送。两者都不是端到端送达回执。

同一测试进程内，重连不重放启动计划。收件箱计划执行前移入 `live-inbox/running/`；因连接或发送结果不明而中断的计划移到 `interrupted/`。进程意外退出可能留下 `running/` 文件；两处都不会自动重跑。先在对端核对最后一条消息，再决定是否新建计划。

本机另提供的 RPM 经只读解析，包头为 `linuxqq 3.2.35_54395-1 (x86_64)`，文件 SHA-256 为 `dfd8d3dd6b699e5f1ad6855e4f3e5a6a76683d4cfeaf0052f5514c26e6aa5077`。该指纹仅用于辨认本次文件，未验证发行者签名，也未安装或切换网关版本。

## 本机启动

在项目根目录运行：

```powershell
# 离线配置与依赖检查
& ./scripts/start-qq-test.ps1
# 启动独立 VM、SSH 隧道、签名就绪检查，然后开始真实登录
& ./scripts/start-qq-test.ps1 -Live
```

配置为 `config.[ACCOUNT].local.json`，数据目录为 `data/live-[ACCOUNT]/`。AppInfo、签名服务和原版模块副本均固定为 Linux `3.2.19-39038`。来源、哈希和维护步骤见 [本地签名环境](local-signer.md)。

启动器在自身进程中从 `data/signer-env/signer.token` 读取签名鉴权值，结束后恢复原环境变量。OneBot token 每次随机生成，只在内存中交给本轮接收端和网关。

OneBot 接收端监听 `ws://127.0.0.1:6701/onebot/v11/ws`，检查 Bearer token、账号、Universal 角色及完整路径。自动动作限于 `get_version_info`、`get_status` 和在线后的 `get_login_info`；测试配置要求 `scripts: []`。

## 扫码与判定

1. 程序显示 `Independent QQ login QR` 后，打开 `data/live-[ACCOUNT]/login-qr.png`。
2. 手机 QQ 切换到 **[ACCOUNT]**，扫码并确认。程序不会操作已安装 QQ 的窗口或读取其会话。
3. `qr_state` 报告等待扫码、等待确认及确认等状态变化；确认二维码仍不等于完成核心上线初始化。
4. 必须看到 `backend_state=online`，再看到 `account_verified` 且账号匹配，才记录登录验证通过。

二维码有效期由服务端决定，15 分钟总登录期限不会延长二维码寿命。过期或取消会终止本次尝试并删除二维码；处理原因后重新运行 `-Live`。不要同时启动两个测试进程或删除运行中的目录锁。

`account_verified` 仅核对自身账号，不证明消息送达或底层 TCP 当前连通。后续收发先指定测试对方或测试群；管理、审批、空间发布需要明确对象和内容。当前入口不自动执行这些操作。

日志只显示状态、错误类别、有限数值错误码、消息类型/编号/段数，不打印正文、昵称、申请 flag、token、服务器错误文本或签名字节。SQLite 仍按网关行为保存收到的消息。凭据、二维码和 token 在 `data/`，不纳入源码。

Ctrl+C 结束网关测试。签名环境保留；需要停止时执行 `node scripts/signer-vm-control.mjs stop`，核对 VM 名称后请求正常关机。SSH 隧道随后退出。

## 诊断

| 结果 | 含义 |
| --- | --- |
| `OFFLINE_CHECK_PASSED` | 配置、依赖、AppInfo、签名策略通过离线检查 |
| `LOCAL_SIGNER_READY` | 带鉴权 health 检查通过，版本和模块哈希匹配 |
| `LOCAL_SIGNER_CONTRACT_PASSED` | 本地样本返回非空且格式正确的签名；不是 QQ 认可证明 |
| `QR_EXPIRED` / `QR_CANCELLED` | 二维码过期 / 用户取消 |
| `LOGIN_REJECTED` / `LOGIN_NETWORK_UNSTABLE` | 核心报告登录拒绝 / 网络验证异常；如存在另附数值 `server_code` |
| `LOGIN_ONLINE_REJECTED` / `LOGIN_SESSION_REJECTED` | 上线 / 会话续约被拒绝 |
| `LOGIN_SERVICE_FAILED` / `LOGIN_WEB_API_FAILED` | 核心服务 / Web 初始化失败 |
| `LOGIN_FAILED` | 尚未分类的异常，不输出原始异常文本 |
| `ACCOUNT_MISMATCH` | 实际账号不符，停止运行 |

二维码状态事件可能晚于登录 Promise 失败。适配器对固定核心三条二维码异常文本精确分类，避免把过期竞态一律记为 `LOGIN_FAILED`；未知异常保持通用分类。

## 已执行验证

- 完整 Node 回归：**139 项通过，0 失败**，包含 8 项只读测试入口检查、错误分类及二维码异常竞态检查。
- Python 签名服务测试：**9 项通过**，Windows 与独立 Debian VM 内均已运行。
- Linux C 桥以 `-Wall -Wextra -Werror` 编译成功；鉴权 health 和真实原生签名通过。
- VM 正常关机、重启、SSH 主机密钥验证、隧道恢复、重新签名通过。
- 真实网络尝试：有扫码过期、成功登录、入站消息、发送返回消息编号和会话失效的独立记录；尚无长期连续收发的对端验收。

记录见 `docs/verification/local-signer/`。离线回归不计为实号功能验证。
