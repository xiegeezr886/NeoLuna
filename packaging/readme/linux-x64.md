# NeoLuna {{VERSION}} · Linux x64

一个把**普通 QQ 个人号**接成 OneBot v11 网关的独立程序。这个归档自带 Node.js 运行时和全部依赖，不用预装 Node、pnpm 或 Python。

```text
NeoLuna.sh          启动器（无参数 = 离线体检）
setup-signer.sh     安装随包携带的签名服务（systemd）
signer\             {{SIGNER_TREE}}
config.acidify.example.json   配置模板
runtime\node        自带的 Node.js（glibc 构建，不是 musl/Alpine）
```

## 安装步骤

### 1. 解压并保留权限

```sh
tar -xzf NeoLuna-{{VERSION}}-linux-x64.tar.gz
cd NeoLuna-{{VERSION}}-linux-x64
chmod +x NeoLuna.sh setup-signer.sh
```

这个归档用 Node 官方 glibc 构建。Alpine 等 musl 发行版用不了自带运行时，需要自己装 Node 24 并把 `runtime/node` 换成系统 `node`。

### 2. 安装签名服务

```sh
./setup-signer.sh
```

它会确认本机是 x86_64、生成随机 `signer.token`、编译 `libneoluna-sign.so`、安装 `neoluna-signer.service`，并跑带鉴权的就绪检查，最后打印配置要用的两行。

### 3. 配置

```sh
cp config.acidify.example.json config.local.json
# 填 account、reverseWs.url、以及 signer 段
export NEOLUNA_ONEBOT_TOKEN='<OneBot 应用里的 token>'
export NEOLUNA_SIGNER_TOKEN='<setup-signer.sh 打印的 token>'
```

### 4. 先检查，再连接

```sh
./NeoLuna.sh --check --config config.local.json
./NeoLuna.sh --live  --config config.local.json
```

`--check` 只做离线校验并打印 `identity` / `platform_consistency` / `blockers`，不联网。Linux 上三者同源，`platform_consistent` 应为 `true`。

### 5. 常驻（可选）

```sh
sudo tee /etc/systemd/system/neoluna.service >/dev/null <<'EOF'
[Unit]
Description=NeoLuna OneBot gateway
After=network.target

[Service]
Type=simple
User=%i
WorkingDirectory=/opt/NeoLuna
Environment=NEOLUNA_ONEBOT_TOKEN=...
Environment=NEOLUNA_SIGNER_TOKEN=...
ExecStart=/opt/NeoLuna/NeoLuna.sh --live --config config.local.json
Restart=no

[Install]
WantedBy=multi-user.target
EOF
```

`Restart=no` 是有意的：被踢后由 `acidify.safety` 的退避决定下一次尝试，自动重启会绕过它。

## 扫码提醒自检

```sh
./runtime/node scripts/qr-alert-selftest.mjs
```

无桌面环境（systemd 服务、无 X/Wayland）看不到弹窗，靠 `data/<账号>/login-qr.png` 扫码。

## 校验下载

```sh
sha256sum -c SHA256SUMS.txt --ignore-missing
```

## 升级

解压到新目录，迁移 `config.local.json` 与 `data/`；不要覆盖会话文件。

## 边界

包里没有 QQ 客户端、没有账号会话、没有令牌。签名模块是官方 Linux QQ 的二进制副本：构建机上有它时归档会内嵌一份并按其 SHA-256 校验，没有时见 `signer/MODULE-NOT-BUNDLED.txt`（用你自己的安装包提取）。风控上限与判据见项目文档 `docs/risk-control-route-v6.md`。
