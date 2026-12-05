# NeoLuna {{VERSION}} · Linux ARM64

一个把**普通 QQ 个人号**接成 OneBot v11 网关的独立程序。这个归档自带 Node.js 运行时和全部依赖，不用预装 Node、pnpm 或 Python。

## 这个包和 x64 包的区别

协议侧全部是 JavaScript，ARM64 上跑没有问题。**签名服务不在这个包里**——官方签名模块是 x86_64 glibc 的共享库，ARM64 内核加载不了它。

```text
signer\MODULE-NOT-BUNDLED.txt   ← 说明与补救方式（就是从你自己已有的官方包里提取）
```

所以你需要一台 x86_64 Linux（裸机、WSL2、bridged VM 都行）来跑签名服务，然后把 `acidify.signer.url` 指向它。同一台 ARM64 机器只跑网关。

## 安装步骤

### 1. 解压

```sh
tar -xzf NeoLuna-{{VERSION}}-linux-arm64.tar.gz
cd NeoLuna-{{VERSION}}-linux-arm64
chmod +x NeoLuna.sh
```

### 2. 准备签名服务（在另一台 x86_64 Linux 上）

在那台机器上解压 **x64** 归档，然后：

```sh
./setup-signer.sh
```

它会打印 `signer.url` 和 token。让这台 ARM64 机器能访问到它（局域网直连，或 `ssh -L 8080:127.0.0.1:8080 user@signer-host` 转发到本机）。

### 3. 配置

```sh
cp config.acidify.example.json config.local.json
# "signer": { "url": "http://<签名服务地址>:8080/" }
export NEOLUNA_ONEBOT_TOKEN='<OneBot 应用里的 token>'
export NEOLUNA_SIGNER_TOKEN='<签名服务那台打印的 token>'
```

### 4. 先检查，再连接

```sh
./NeoLuna.sh --check --config config.local.json
./NeoLuna.sh --live  --config config.local.json
```

`--check` 会打印 `identity` / `platform_consistency` / `blockers`；Linux 上 `platform_consistent` 应为 `true`（签名服务在哪里不影响这一项）。

## 扫码提醒自检

```sh
./runtime/node scripts/qr-alert-selftest.mjs
```

无桌面环境的机器看不到弹窗，靠 `data/<账号>/login-qr.png` 扫码。

## 校验下载

```sh
sha256sum -c SHA256SUMS.txt --ignore-missing
```

## 升级

解压到新目录，迁移 `config.local.json` 与 `data/`。

## 边界

包里没有 QQ 客户端、没有账号会话、没有令牌，也没有签名用的官方模块。风控上限与判据见项目文档 `docs/risk-control-route-v6.md`。
