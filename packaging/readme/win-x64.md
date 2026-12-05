# NeoLuna {{VERSION}} · Windows x64

一个把**普通 QQ 个人号**接成 OneBot v11 网关的独立程序。这个归档自带 Node.js 运行时和全部依赖，不用预装 Node、pnpm 或 Python。

```text
NeoLuna.cmd          启动器（无参数 = 离线体检）
setup-signer.ps1     在 WSL2 里安装随包携带的签名服务
scripts\wsl\         首次使用时的环境准备（启用 WSL2、装 Ubuntu、建账户）
signer\              {{SIGNER_TREE}}
config.acidify.example.json   配置模板
runtime\node.exe     自带的 Node.js
```

## 安装步骤

### 1. 解压

解压到**自己的可写目录**（例如 `D:\NeoLuna`）。不要直接在压缩包里双击运行。

### 2. 准备 Linux 环境（推荐，一次即可）

QQ 服务端记录的是"设备名 + 声明的客户端 + 产生 TCP 的内核"。Windows 上直接跑会让这三者互相矛盾，2026-12-04 的实号就是因此被判"设备存在外挂或其他软件"并下线。所以推荐把协议进程放进 WSL2：

```powershell
# 管理员 PowerShell
powershell -ExecutionPolicy Bypass -File .\scripts\wsl\install-wsl2.ps1
# 提示需要重启 → 重启 → 用同样命令再跑一次（会跳过已启用的功能）
```

脚本会：启用 WSL 功能 → `wsl --update` → 安装 Ubuntu → 创建 Linux 用户 `Neoluna`（密码 `admin`，sudo 免密）→ 开启 systemd → 打印 `default user in Ubuntu: Neoluna`。

### 3. 安装签名服务

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-signer.ps1
```

它把归档目录映射进 WSL，在 Ubuntu 里编译桥、安装 systemd 服务并跑带鉴权的就绪检查，最后打印两行：

```text
"signer": { "url": "http://127.0.0.1:8080/" }
NEOLUNA_SIGNER_TOKEN=<64 位 hex>
```

### 4. 配置

复制 `config.acidify.example.json` 为 `config.local.json`，填入自己的账号、OneBot 应用的反向 WebSocket 地址，以及第 3 步拿到的签名服务地址。

### 5. 先检查，再连接

```powershell
$env:NEOLUNA_ONEBOT_TOKEN = '<OneBot 应用里的 token>'
$env:NEOLUNA_SIGNER_TOKEN  = '<第 3 步打印的 token>'
.\NeoLuna.cmd --check --config config.local.json
.\NeoLuna.cmd --live  --config config.local.json
```

`--check` 只做离线校验并打印 `identity` / `platform_consistency` / `blockers`，不联网。

## 不装 WSL 也能跑

直接在 Windows 上 `--live` 会被拒绝：

```text
PLATFORM_MISMATCH: Run the protocol worker on the platform AppInfo declares (Linux)...
```

要绕过这条拦截，在配置里加：

```json
"acidify": { "allowForeignPlatform": true }
```

这只关掉检查，不改服务端的判定——它仍会看到一个声明 Linux、却由 Windows 内核发起连接的会话。

## 扫码提醒自检

登录与设备确认的二维码会自动弹窗并响铃。第一次用先确认这台机器能被提醒：

```powershell
.\runtime\node.exe scripts\qr-alert-selftest.mjs
```

看不到图、听不到声，说明当前环境没有可用桌面（远程会话、计划任务），挑战期间请保持日志可见。

## 校验下载

`SHA256SUMS.txt` 列出全部归档的 SHA-256：

```powershell
Get-FileHash -Algorithm SHA256 .\NeoLuna-{{VERSION}}-win-x64.zip
```

## 升级

解压到新目录，把旧的 `config.local.json` 与 `data\` 迁过去；不要用新包覆盖会话文件。

## 边界

包里没有 QQ 客户端、没有账号会话、没有令牌。签名模块是官方 Linux QQ 的二进制副本，用**你自己的**那份：构建机上有它时归档会内嵌同一份并按其 SHA-256 校验，没有时见 `signer\MODULE-NOT-BUNDLED.txt`。风控上限与判据见项目文档 `docs/risk-control-route-v6.md`。
