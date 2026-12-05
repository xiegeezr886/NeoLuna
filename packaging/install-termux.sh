#!/bin/sh
# NeoLuna on Android / Termux: preflight only.
#
# This package does not bundle a Node runtime and does not bundle a signer. On
# Android the runtime comes from Termux, so the archive can only check that the
# environment can carry the worker — it cannot install it for you.
set -eu
cd "$(dirname "$0")"

fail() { printf 'x %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || fail '没有 node。先执行：pkg install nodejs'
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' \
  || fail "Node 版本过低：$(node -v)。NeoLuna 需要 Node >= 24（Termux: pkg install nodejs）"
node -e 'require("node:sqlite")' >/dev/null 2>&1 \
  || fail "当前 Node 没有内置 node:sqlite（$(node -v)）。换用 Termux 官方 nodejs 包，需要 >= 22.5，推荐 24"
[ -f src/cli.js ] || fail '归档不完整：缺 src/cli.js，请重新解压完整包'
[ -d node_modules/@acidify/core ] || fail '归档不完整：缺 node_modules/@acidify/core，请重新解压完整包'

printf 'ok 前置检查通过：%s / node:sqlite 可用\n' "$(node -v)"
cat <<'NEXT'

下一步：

  1) 复制示例配置，填入账号与 OneBot 反向 WS 地址
       cp config.acidify.example.json config.local.json

  2) Android 没有桌面，关掉二维码弹窗与响铃，改为自己打开 PNG
       "acidify": { "qrAlert": { "open": false, "sound": false } }

  3) 离线检查，再显式连接
       ./NeoLuna.sh --check --config config.local.json
       ./NeoLuna.sh --live  --config config.local.json

  二维码落在 data/<账号>/login-qr.png。用文件管理器打开它，再用手机 QQ 扫。

注意：包里有签名服务的源码（signer/）和提取脚本（scripts/extract-signer-module.py），
但没有腾讯的 wrapper.node 二进制——它必须从你自己的官方 Linux QQ 安装包里提取，
并校验固定的 SHA-256：

    python3 scripts/extract-signer-module.py --package linuxqq_<版本>_amd64.deb

Android/Termux 用的是 bionic，加载不了官方 glibc 模块，所以签名服务要跑在
局域网里另一台 Linux 上（WSL2、原生 Linux 或 bridged 的 VM 都行），
再把 acidify.signer.url 指向那台机器。
NEXT
