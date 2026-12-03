# AstrBot 本机接入

2026-12-02 安装 AstrBot 4.30.0（官方 PyPI wheel），使用独立 Python 3.12 环境。程序和数据位于 `data/AstrBot/`，安装来源及 SHA-256 在 `installation.json`，依赖版本在 `requirements.lock.txt`。

运行：

```powershell
& ./scripts/start-astrbot.ps1
# 仅离线检查配置
& ./scripts/start-astrbot.ps1 -Check
# 登录已终止或二维码过期后，重新启动账号网关
& ./scripts/start-astrbot.ps1 -RestartGateway
# 停止本次安装的 AstrBot、NeoLuna；签名 VM 保持运行
& ./scripts/stop-astrbot.ps1
```

管理面板：<http://127.0.0.1:6185/>。用户名为 `astrbot`，随机密码保存在 `data/AstrBot/dashboard-login.txt`。面板与 OneBot 服务均只监听本机回环地址。

AstrBot 的平台配置位于 `data/AstrBot/data/cmd_config.json`，平台 ID 为 `neoluna`，类型为 OneBot v11，监听 `127.0.0.1:6199`。NeoLuna 使用独立的 `config.astrbot.local.json`，连接 `ws://127.0.0.1:6199/ws`；双方 token 一致，由启动脚本从 `data/AstrBot/onebot.token` 加载。原账号测试配置保持可用。

NeoLuna 复用 `data/live-[ACCOUNT]/` 的账号会话。启动前应停止该账号的其他 NeoLuna 测试实例，目录锁与同一系统用户下的账号锁会拒绝重复占用。如日志显示 `awaiting_user`，使用 QQ 扫描 `data/live-[ACCOUNT]/login-qr.png` 并确认。二维码过期后运行 `start-astrbot.ps1 -RestartGateway`，已终止的登录不会在旧进程中自动恢复。新版默认两次协议启动间隔至少 5 分钟，明确下线后冷却至少 30 分钟；`-RestartGateway` 不能清除冷却，提前重启会报 `LOGIN_COOLDOWN`。详细范围见 [个人号稳定性调整](personal-account-stability.md)。

日志：`data/AstrBot/stdout.log`、`stderr.log` 为 AstrBot，`neoluna.stdout.log`、`neoluna.stderr.log` 为 NeoLuna。`OneBot reverse WebSocket connected` 仅代表应用连接，`Backend state: online` 才代表 QQ 登录完成。

尚未填写 AI 模型服务商、API Key 和模型。登录 AstrBot 后，在模型服务商页面配置；不配置模型时，AI 对话不可用。安装过程中只进行连接、鉴权及只读检查，没有发送测试 QQ 消息。

AstrBot 官方包采用 AGPL-3.0-or-later；本机安装目录已由项目现有 `data/` 忽略规则排除。
