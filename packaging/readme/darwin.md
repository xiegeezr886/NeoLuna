# NeoLuna {{VERSION}} · macOS {{ARCH}}

一个把**普通 QQ 个人号**接成 OneBot v11 网关的独立程序。这个归档自带 Node.js 运行时和全部依赖，不用预装 Node、pnpm 或 Python。

```text
NeoLuna.command      启动器（Finder 双击，或终端 ./NeoLuna.command）
setup-signer.sh      在 Linux VM 里安装签名服务（见下）
signer\              {{SIGNER_TREE}}
config.acidify.example.json   配置模板
runtime/node         自带的 Node.js
```

## 这个包的边界：签名必须跑在 Linux VM 里

官方签名模块是 Linux glibc 的 ELF 共享库，macOS 加载不了。构建机上有这个模块时归档会内嵌一份，就是为了让你把它拷进一台 Linux VM；没有时按 `signer/MODULE-NOT-BUNDLED.txt` 在你自己的 Linux VM 上用官方安装包提取——总之签名不在 macOS 本地跑。

所以 macOS 上的完整形态是：

```text
macOS  ──→  NeoLuna（协议 + 网关，本地跑）
   │
   └──→  Linux VM（签名服务，127.0.0.1:8080 经转发）
```

**VM 的网络模式很关键**：必须是 bridged / 内核态 NAT（UTM 的 Bridged，或 lima/colima 的 `socket_vmnet`）。默认的 slirp 用户态转发会在 macOS 上重新发起 TCP，`--check` 会判 `PLATFORM_MISMATCH`，那台会话在 QQ 服务端看来仍是一台"自称 Linux 的 Mac"。

## 安装步骤

### 1. 解压并放行

```sh
tar -xzf NeoLuna-{{VERSION}}-darwin-{{ARCH}}.tar.gz
cd NeoLuna-{{VERSION}}-darwin-{{ARCH}}
chmod +x NeoLuna.command setup-signer.sh
```

归档没有做 Apple 公证。若双击被拦，在「系统设置 → 隐私与安全性」里选"仍要打开"，或直接终端运行。

### 2. 准备 Linux VM（一次性）

用 UTM 或 lima 装一台 Ubuntu 24.04，**网络选 Bridged**（lima：`--network-address` + `socket_vmnet`）。然后把本归档整个目录拷进 VM（共享目录或 `scp`）。

在 VM 里：

```sh
cd NeoLuna-{{VERSION}}-darwin-{{ARCH}}
./setup-signer.sh
```

（VM 是 x86_64 或 arm64 均可；arm64 VM 加载不了 x86_64 模块——请用 x86_64 VM，或在那台 VM 上改用 `scripts/extract-signer-module.py` 提取对应构建。）

### 3. 让 macOS 侧连到签名服务

VM 内的服务只监听 `127.0.0.1:8080`。最省事的做法是 SSH 转发到 macOS 本地：

```sh
ssh -N -L 8080:127.0.0.1:8080 user@<vm-ip>
```

于是 `acidify.signer.url` 保持 `http://127.0.0.1:8080/`。

### 4. 配置

```sh
cp config.acidify.example.json config.local.json
# 填 account、reverseWs.url、signer 段
export NEOLUNA_ONEBOT_TOKEN='<OneBot 应用里的 token>'
export NEOLUNA_SIGNER_TOKEN='<setup-signer.sh 打印的 token>'
```

### 5. 先检查，再连接

```sh
./NeoLuna.command --check --config config.local.json
./NeoLuna.command --live  --config config.local.json
```

`--check` 打印 `identity` / `platform_consistency` / `blockers`。**在 macOS 本地跑一定是 `platform_consistent: false`**——协议进程的 TCP 由 macOS 内核发出。要让它变 `true`，只能让协议进程也跑在 Linux VM 里（那时你该用 linux 归档）。

## 扫码提醒自检

```sh
./runtime/node scripts/qr-alert-selftest.mjs
```

## 校验下载

```sh
shasum -a 256 NeoLuna-{{VERSION}}-darwin-{{ARCH}}.tar.gz
```

## 升级

解压到新目录，迁移 `config.local.json` 与 `data/`。

## 边界

包里没有 QQ 客户端、没有账号会话、没有令牌。风控上限与判据见项目文档 `docs/risk-control-route-v6.md`。
