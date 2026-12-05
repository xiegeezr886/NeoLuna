# NeoLuna {{VERSION}} · Android ARM64（Termux）

一个把**普通 QQ 个人号**接成 OneBot v11 网关的独立程序。Android 上它跑在 Termux 里，用的是 Termux 提供的 Node，**这个归档不带 Node 运行时，也不带签名服务**。

```text
install-termux.sh    前置检查（Node 版本、node:sqlite、依赖完整性）
NeoLuna.sh           启动器（找 PATH 里的 node）
signer\              签名服务源码（供你在 Linux 机器上安装）
scripts\extract-signer-module.py   从官方安装包提取签名模块
config.acidify.example.json        配置模板
```

## 安装步骤

### 1. 装 Termux 与 Node

从 F-Droid 安装 Termux（不要用 Play 商店的旧版本），然后：

```sh
pkg update
pkg install nodejs
node -v            # 需要 24.x；node:sqlite 从 22.5 起内置
```

### 2. 解压并检查

```sh
cd ~
tar -xzf NeoLuna-{{VERSION}}-android-arm64.tar.gz
cd NeoLuna-{{VERSION}}-android-arm64
chmod +x NeoLuna.sh install-termux.sh
./install-termux.sh
```

`install-termux.sh` 会确认 Node 版本、`node:sqlite` 可用、依赖完整，并告诉你怎么配。

### 3. 准备签名服务（在另一台 x86_64 Linux 上）

Termux 用的是 bionic，加载不了官方 glibc 模块，所以签名服务必须在别处：

```sh
# 在那台 Linux 上
tar -xzf NeoLuna-{{VERSION}}-linux-x64.tar.gz
cd NeoLuna-{{VERSION}}-linux-x64 && ./setup-signer.sh
```

如果那台机器是 ARM 或 macOS，用本包里的提取器从你自己的官方安装包生成模块：

```sh
python3 scripts/extract-signer-module.py --package linuxqq_3.2.35-54395_amd64.rpm --version 3.2.35-54395
```

### 4. 配置

```sh
cp config.acidify.example.json config.local.json
# account、reverseWs.url、signer.url 指向那台 Linux
# Android 没有桌面：关掉二维码弹窗与响铃
#   "acidify": { "qrAlert": { "open": false, "sound": false } }
export NEOLUNA_ONEBOT_TOKEN='<OneBot 应用里的 token>'
export NEOLUNA_SIGNER_TOKEN='<签名服务那台打印的 token>'
```

### 5. 先检查，再连接

```sh
./NeoLuna.sh --check --config config.local.json
./NeoLuna.sh --live  --config config.local.json
```

二维码写到 `data/<账号>/login-qr.png`，用文件管理器打开再扫。

### 6. 防止被系统回收

```sh
termux-wake-lock
# 并在 Android 设置里对本应用关闭电池优化
```

Termux 不是常驻服务宿主，掉线属于预期。

## 校验下载

```sh
sha256sum NeoLuna-{{VERSION}}-android-arm64.tar.gz
```

## 边界

`process.platform` 在 Termux 里是 `linux`，平台一致性检查会通过，但**这不等于更安全**：设备本身是手机，而声明的客户端是「QQ 桌面版-Linux」，服务端看到的组合依旧自相矛盾。判据见项目文档 `docs/risk-control-route-v6.md`。
