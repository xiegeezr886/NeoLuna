# NeoLuna 便携包 · Windows / macOS / Linux / Android

在 GitHub Releases 的 **Assets** 下载与你的操作系统和 CPU 对应的归档，解压到自己可写的目录（不要直接在压缩包内运行）。桌面包包含固定版本 Node.js、SQLite 支持和运行依赖，不用预装 Node、pnpm 或 Python；Android 包用 Termux 自带的 Node，见下。包中没有 QQ 客户端、签名服务、个人配置、账号会话或访问令牌。

| 系统 | 选择的文件名后缀 | 离线体检 |
| --- | --- | --- |
| Windows x64 | `win-x64.zip` | 双击 `NeoLuna.cmd` |
| macOS Apple Silicon / Intel | `darwin-arm64.tar.gz` / `darwin-x64.tar.gz` | 在 Finder 打开 `NeoLuna.command` 或在终端运行 `./NeoLuna.command` |
| Linux x64 / ARM64 | `linux-x64.tar.gz` / `linux-arm64.tar.gz` | 终端运行 `./NeoLuna.sh` |
| Android ARM64（Termux） | `android-arm64.tar.gz` | 终端运行 `./install-termux.sh`，再 `./NeoLuna.sh` |

Unix 用 `tar -xzf 文件名.tar.gz` 保留可执行权限；Linux 包使用 Node 官方 glibc 构建，不是 Alpine/musl 包。macOS 包未做应用公证，若系统提示来源无法验证，请先核对下载来源及校验和，不要关闭系统安全防护。`SHA256SUMS.txt` 列出全部归档的 SHA-256；解压前在下载目录用 `Get-FileHash -Algorithm SHA256 文件名`（PowerShell）、`shasum -a 256 文件名`（macOS）或 `sha256sum 文件名`（Linux/Termux）核对。

**无参数只运行 Acidify 依赖体检，不会连接 QQ。** 输出 `offlinePackageCheck: "passed"` 表示依赖检查通过，不代表登录成功。

### Android / Termux

Android 包**不带 Node 运行时**——Termux 上由 `pkg install nodejs` 提供（需要 Node 24；`node:sqlite` 从 22.5 起内置）。所以它是一份归档加一个前置检查脚本，不是可执行二进制：

```sh
pkg install nodejs
tar -xzf NeoLuna-vX.Y.Z-android-arm64.tar.gz
cd NeoLuna-vX.Y.Z-android-arm64
./install-termux.sh          # 检查 node 版本、node:sqlite、依赖完整性
cp config.acidify.example.json config.local.json
./NeoLuna.sh --check --config config.local.json
./NeoLuna.sh --live  --config config.local.json
```

三个 Android 特有的约束：

1. **没有桌面。** 登录与设备确认的二维码不会弹窗也不会响铃，把 `acidify.qrAlert` 设成 `{"open": false, "sound": false}`，扫码时用文件管理器打开 `data/<账号>/login-qr.png`。
2. **没有签名服务。** Acidify 需要一个能提供签名的对端（[本地签名环境](local-signer.md)）；Android 上通常把它跑在同一局域网的 Linux 机器上，把 `acidify.signer.url` 指向那台机器。
3. **进程会被系统回收。** Termux 不是常驻服务宿主；要长期在线需要 `termux-wake-lock` 并关闭电池优化，掉线仍属预期。

Android 上 `process.platform` 是 `linux`，平台一致性检查会通过，但**这不等于更安全**：设备本身是手机，而声明的客户端是「QQ 桌面版-Linux」，服务端看到的组合依然自相矛盾。风控边界见 [技术路线 v6](risk-control-route-v6.md)。

### 签名服务：按运行端内嵌

签名服务要加载官方 Linux QQ 的模块（`wrapper.node`，x86_64 glibc）。包里带什么，取决于这个运行端的内核能不能加载它，以及**构建机上有没有这个模块**：

| 归档 | 带签名服务源码 | 带官方模块 | 一键安装 |
| --- | --- | --- | --- |
| `win-x64.zip` | 是 | 看构建机 | `setup-signer.ps1` → 在 WSL2 里装 |
| `linux-x64.tar.gz` | 是 | 看构建机 | `./setup-signer.sh` |
| `darwin-arm64/x64.tar.gz` | 是 | 看构建机 | 拷进 bridged Linux VM 后 `./setup-signer.sh` |
| `linux-arm64.tar.gz` | 是 | 否（x86_64 模块加载不了） | 指向同网段的 x86_64 Linux |
| `android-arm64.tar.gz` | 是 | 否（Termux 是 bionic） | 指向同网段的 x86_64 Linux |

**"看构建机"是刻意的**：官方模块不随仓库分发（`data/signer-env/` 不入库），所以从仓库直接构建——比如 GitHub Actions 打 tag——出来的归档**只有源码**，`signer/MODULE-NOT-BUNDLED.txt` 会说明怎么用你自己的官方安装包生成它；维护者在本机（`data/signer-env/module-3.2.35-54395/` 在位）构建时才会把模块内嵌进去。归档根目录的 `README.md` 会写明这一个包属于哪种情况。

`setup-signer.sh` 做四件事：确认本机是 x86_64、生成随机 `signer.token`、把 `signer/module/*` 放到服务目录、执行 `signer/install.sh`（编译 `libneoluna-sign.so`、装 systemd 单元、跑带鉴权的就绪检查）。全程不联网。

```sh
./setup-signer.sh
# 输出：
#   "signer": { "url": "http://127.0.0.1:8080/" }
#   NEOLUNA_SIGNER_TOKEN=<64 位 hex>
```

Windows：解压后运行

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-signer.ps1
```

它把归档目录映射成 WSL 路径，在发行版里执行同一个 `setup-signer.sh`。

**没有内嵌模块的归档**（arm64 / Android）里有一份 `signer/MODULE-NOT-BUNDLED.txt` 说明为什么，以及怎么在别处补上：`scripts/extract-signer-module.py` 能从你自己已有的官方安装包里提取并校验 SHA-256。包里同时带了这个提取器。

### 签名服务跑在哪：要 Linux 用户态 + glibc

`wrapper.node` 是 Linux ELF，只认 glibc。所以签名服务必须落在一个真实 Linux 环境里，其他平台通过 `acidify.signer.url` 连过去：

| 运行端 | 能否本地承载签名服务 | 说明 |
| --- | --- | --- |
| Linux（任意发行版） | 可以 | 原生，`signer/install.sh` 直接装 |
| Windows | 可以（WSL2 内） | WSL2 是真实 Linux 内核 + glibc |
| macOS | 可以（Linux VM 内） | UTM/lima/Multipass/Docker 都行，但网络方式有讲究，见下 |
| Android | 不行 | Termux 用 bionic，加载不了 glibc 模块；签名服务放局域网另一台 Linux |

### 「跑 Ubuntu」不是目的，内核态 NAT 才是

签名与协议都不在乎发行版名字，在乎的是**TCP 由谁的内核建立**。用户态转发（QEMU slirp、Multipass 默认、Docker Desktop 的 vpnkit）会在宿主重新发起连接，指纹回到宿主；WSL2 与 bridged/内核态 NAT 的 VM 不会。

| 方案 | TCP 由谁建立 | 平台一致性 |
| --- | --- | --- |
| WSL2 | WSL2 的 Linux 内核 | 通过 |
| 原生 Linux / Linux 容器 | 宿主 Linux 内核 | 通过 |
| VM bridged 网卡 / socket_vmnet | guest Linux 内核 | 通过 |
| QEMU 用户态网络（slirp）、Multipass 默认、Docker Desktop vpnkit | 宿主（Windows/macOS） | 不通过（`PLATFORM_MISMATCH`） |

macOS 上要满足这一条，用 UTM 的 bridged 模式或 lima/colima 的 `socket_vmnet`；默认的 slirp 转发会被 `--check` 判成平台不一致。

### 配置自己的网关

复制 `config.acidify.example.json` 为 `config.local.json`，填写自己的账号、OneBot 地址，通过环境变量提供令牌。Acidify 需要匹配的 AppInfo 和签名服务；包内附带与示例路径一致的 AppInfo。包的操作系统与 QQ 协议身份是两回事，启动器不会自动改写设备或签名配置。先检查，再显式连接：

```powershell
.\NeoLuna.cmd --check --config config.local.json
.\NeoLuna.cmd --live --config config.local.json
```

```sh
./NeoLuna.sh --check --config config.local.json
./NeoLuna.sh --live --config config.local.json
# macOS 把 NeoLuna.sh 换成 NeoLuna.command
```

启动器以包目录为工作目录；配置中的相对路径以配置文件目录为准。`--check` 不代表真实 QQ 验收。升级时解压到新目录，再迁移自己的配置和 `data/`；不要用新包覆盖会话文件。协议身份与风控边界的说明见项目 README。没有打包网页控制台或 Windows 签名 VM。

### 扫码提醒自检

登录和设备确认的二维码会自动弹到桌面并响铃（`acidify.qrAlert`）。第一次使用前确认这台机器能被提醒——包内自带自检，会弹一张蓝色测试图并响一声：

```powershell
.\runtime\node.exe scripts\qr-alert-selftest.mjs
```

```sh
./runtime/node scripts/qr-alert-selftest.mjs
```

看不到图、听不到声，说明这个环境没有可用桌面（远程会话、服务、计划任务）；挑战期间请保持日志可见。

### 维护者：生成与发布

从干净 checkout 使用 Node 24、pnpm 10、Python 3.12 和 curl，执行 `pnpm install --frozen-lockfile --ignore-scripts`，再运行 `python scripts/build-portable.py all`（也可指定上表的目标，如 `win-x64`、`android-arm64`）。构建器从 Node 官方站点下载固定版本，用仓库固定的 SHA-256 验证后只提取可执行文件及许可证；Android 目标不下载运行时。归档在 `dist/v<版本>/assets/`，不会收集工作目录中的私有配置或会话。

**每个归档根目录的 `README.md` 由 `packaging/readme/<平台>.md` 生成**，不是同一份通用文档：Windows 写 WSL 与 `setup-signer.ps1`，Linux 写 `setup-signer.sh` 与 systemd，macOS 写 bridged VM 与端口转发，Android 写 Termux 与 bionic 限制。文件名统一为 `README.md`。改安装流程改模板，不要改归档。`check-portable.py verify` 会核对 `README.md` 存在、且里面出现该平台名与包版本。

校验分两种：`python scripts/check-portable.py smoke <target>` 在对应原生平台实际运行解压后的启动器（仅桌面）；`python scripts/check-portable.py verify <target>` 只做结构检查（名称、必需文件、启动器、运行时、内嵌签名模块的 SHA-256、README、无操作者数据），任何平台都能跑，Android 走这一条。`python scripts/check-portable.py sums` 生成完整校验清单。

发布时先提交并审核改动，将与 `package.json` 版本相同的 `vX.Y.Z` 标签推到 GitHub。`Portable release` 工作流在五个原生 runner 上分别构建、解压并做离线烟测，Android 归档在 `ubuntu-24.04` 上构建后做结构检查；全部成功后才上传全部归档和清单到该标签的 Release Assets。也可在 Actions 手动选择**该标签**重新运行（会替换同名资产）。普通分支推送不会发布。

> **工作流的产物永远不带签名模块。** 它 checkout 的树里没有 `data/signer-env/`，所以归档只有源码。要用本机那份内嵌 `wrapper.node` 的构建替换发布页上的资产，就在本机 `python scripts/build-portable.py all` 后重新生成清单再上传（`gh release upload <tag> dist/<tag>/assets/* --clobber`，或直接调 `POST https://uploads.github.com/repos/<owner>/<repo>/releases/<id>/assets`）。**替换之后不要再重跑工作流**——它会把同名资产换回无模块的版本，而清单也会一起被换掉。
