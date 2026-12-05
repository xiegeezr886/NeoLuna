#!/bin/sh
# Move the NeoLuna protocol worker and the local signer onto a WSL2 kernel.
#
# Why: the 2026-12-04 live session was answered with "设备存在外挂或其他软件，影响QQ正常使用" while AppInfo declared a Linux client, the device name was a
# Windows host name, and the TCP connection came from the Windows stack. Under
# WSL2 `process.platform` is linux, the socket is produced by a Linux kernel, and
# the signer runs on the same kernel as the worker.
#
# NeoLuna is an OneBot v11 reverse-WebSocket client and nothing more: this script
# does not assume any particular application. ONEBOT_URL can point at AstrBot,
# NapCat's adapter, a self-written bot, or the observer that
# `node scripts/live-test.js --live` starts for you.
#
# Run INSIDE WSL2 as your normal user (it uses sudo where needed).
#   PROJECT_SRC=/mnt/c/Users/<you>/Documents/NeoLuna ACCOUNT=<your QQ number> \
#     sh "$PROJECT_SRC/scripts/wsl/bootstrap-neoluna.sh"
set -eu

PROJECT_SRC=${PROJECT_SRC:?set PROJECT_SRC to the repo path as WSL sees it, e.g. /mnt/c/Users/<you>/Documents/NeoLuna}
TARGET=${TARGET:-$HOME/NeoLuna}
ACCOUNT=${ACCOUNT:?set ACCOUNT to the QQ number this instance should run as}
SIGNER_PROFILE=${SIGNER_PROFILE:-module-3.2.35-54395}
SIGNER_VERSION=${SIGNER_VERSION:-3.2.35-54395}
NODE_VER=${NODE_VER:-v24.21.0}
SIGNER_PORT=${SIGNER_PORT:-8080}
# Any OneBot v11 implementation that *serves* a reverse WebSocket can be the peer.
# 6700 is this project's own default; change it with ONEBOT_URL=... for yours.
ONEBOT_URL=${ONEBOT_URL:-ws://127.0.0.1:6700/onebot/v11/ws}
ONEBOT_TOKEN_FILE=${ONEBOT_TOKEN_FILE:-}

say() { printf '\n== %s\n' "$*"; }

say "0. 确认这是 WSL2（不是 WSL1）"
if ! mount | grep -q 'type 9p'; then
  echo "这不是 WSL2：WSL1 的 TCP 仍由 Windows 协议栈发出，本脚本的目的一次也达不到。" >&2
  echo "用 'wsl -l -v' 确认 VERSION 是 2。" >&2
  exit 1
fi
uname -a

say "1. 安装构建/运行依赖（wrapper.node 需要官方 Linux 客户端的运行库）"
echo "   sudo 已由 provision-ubuntu.sh 配成免密；若你改了 sudoers，下面会提示输密码。"
sudo apt-get update -o Acquire::Retries=2
for pkg in ca-certificates curl xz-utils gcc libc6-dev python3 rsync; do
  sudo env DEBIAN_FRONTEND=noninteractive apt-get -y install --no-install-recommends "$pkg"
done
# Ubuntu 24.04 把这几个运行库做了 t64 重命名，Debian 12 没有；逐个尝试，装到哪个算哪个。
for pkg in libgnutls30t64 libvips42t64 libx11-6 libx11-xcb1 libxext6 libunwind8 \
           libgnutls30 libvips42; do
  sudo env DEBIAN_FRONTEND=noninteractive apt-get -y install --no-install-recommends "$pkg" 2>/dev/null || true
done

say "2. Node $NODE_VER（官方 tarball；本机已有缓存时直接用缓存，避免再下一次）"
# dist/cache 里已经有构建便携包时下载并校验过的同一份运行时，可直接复用。
NODE_CACHE=${NODE_CACHE:-$PROJECT_SRC/dist/cache}
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  if [ -f "$NODE_CACHE/node-$NODE_VER-linux-x64.tar.gz" ]; then
    echo "   using cached runtime: $NODE_CACHE/node-$NODE_VER-linux-x64.tar.gz"
    sudo tar -xzf "$NODE_CACHE/node-$NODE_VER-linux-x64.tar.gz" -C /usr/local --strip-components=1
  else
    curl -fsSL "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz" -o /tmp/node.tar.xz
    sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
    rm -f /tmp/node.tar.xz
  fi
fi
node --version
command -v pnpm >/dev/null 2>&1 || sudo npm i -g pnpm
pnpm --version

say "3. 复制项目到 WSL 原生文件系统（9p 上跑 node_modules 又慢又容易出符号链接问题）"
mkdir -p "$TARGET"
rsync -a --delete \
  --exclude node_modules --exclude data --exclude .git --exclude 'config.*.local.json' \
  "$PROJECT_SRC"/ "$TARGET"/
cd "$TARGET"
pnpm install --frozen-lockfile --ignore-scripts

say "4. 部署本地签名器（与协议进程同一个 Linux 内核）"
BUILD=$HOME/neoluna-signer-build
rm -rf "$BUILD"; mkdir -p "$BUILD"
cp "$PROJECT_SRC"/signer/server.py "$PROJECT_SRC"/signer/check_ready.py \
   "$PROJECT_SRC"/signer/native.c "$PROJECT_SRC"/signer/neoluna-signer.service \
   "$PROJECT_SRC"/signer/LICENSE "$BUILD"/
# The archive may carry the pinned module itself (0.11.0+ bundles it per target);
# fall back to the repository copy when running from a source checkout.
if [ -f "$TARGET/signer/module/wrapper.node" ]; then
  MODULE_SRC="$TARGET/signer/module"
else
  MODULE_SRC="$PROJECT_SRC/data/signer-env/$SIGNER_PROFILE"
fi
echo "   module: $MODULE_SRC"
cp "$MODULE_SRC"/wrapper.node "$MODULE_SRC"/libbugly.so "$MODULE_SRC"/libcrbase.so "$MODULE_SRC"/module.json "$BUILD"/
cp "$PROJECT_SRC/data/signer-env/signer.token" "$BUILD"/signer.token
cd "$BUILD"
gcc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,relro,-z,now \
  -o libneoluna-sign.so native.c -ldl
printf 'wrapper.node sha256: '; sha256sum wrapper.node | cut -d' ' -f1

sudo install -d -m 0755 /opt/neoluna-signer
sudo install -m 0644 server.py check_ready.py libneoluna-sign.so wrapper.node libbugly.so libcrbase.so module.json LICENSE /opt/neoluna-signer/
sudo install -m 0400 signer.token /opt/neoluna-signer/signer.token

if [ -d /run/systemd/system ]; then
  id neoluna-sign >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin neoluna-sign
  sudo install -o neoluna-sign -g neoluna-sign -m 0400 signer.token /etc/neoluna-signer.token
  sudo install -m 0644 neoluna-signer.service /etc/systemd/system/neoluna-signer.service
  sudo systemctl daemon-reload
  sudo systemctl enable --now neoluna-signer.service
  sudo systemctl is-active neoluna-signer.service
else
  # No systemd yet in this distribution: run it detached and record the pid.
  sudo pkill -f '/opt/neoluna-signer/server.py' 2>/dev/null || true
  sudo sh -c 'cd /opt/neoluna-signer && LD_LIBRARY_PATH=/opt/neoluna-signer nohup python3 server.py \
    --directory /opt/neoluna-signer --token-file /opt/neoluna-signer/signer.token \
    >/var/log/neoluna-signer.log 2>&1 & echo $! > /run/neoluna-signer.pid'
  sleep 1
fi
# check_ready.py runs as the normal user, but the token copies under /opt and /etc are
# 0400 root / neoluna-sign. Put a 0600 copy in the project's data directory and check
# against that one — the same file NeoLuna itself will use.
mkdir -p "$TARGET/data"
install -m 0600 "$BUILD/signer.token" "$TARGET/data/signer.token"
python3 /opt/neoluna-signer/check_ready.py \
  --token-file "$TARGET/data/signer.token" --directory /opt/neoluna-signer

say "5. 生成配置（签名器在 127.0.0.1:$SIGNER_PORT，OneBot 端点由 ONEBOT_URL 决定）"
mkdir -p "$TARGET/data"
if [ -n "$ONEBOT_TOKEN_FILE" ] && [ -f "$ONEBOT_TOKEN_FILE" ]; then
  tr -d '\r\n' < "$ONEBOT_TOKEN_FILE" > "$TARGET/data/onebot.token"
  echo "OneBot token: 取自 $ONEBOT_TOKEN_FILE"
elif [ -f "$TARGET/data/onebot.token" ]; then
  echo "OneBot token: 复用 $TARGET/data/onebot.token"
else
  node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))' > "$TARGET/data/onebot.token"
  echo "OneBot token: 已生成 $TARGET/data/onebot.token"
  echo "  把它配到你自己的 OneBot v11 应用里；用 live-test 时不需要（它会自己生成一个随机值）。"
fi
cp "$PROJECT_SRC/data/signer-env/signer.token" "$TARGET/data/signer.token"
chmod 600 "$TARGET/data/signer.token"

DEVICE=$(uname -n | tr -cd 'A-Za-z0-9._-' | cut -c1-32)
[ ${#DEVICE} -ge 3 ] || DEVICE=linux-pc
cat > "$TARGET/config.wsl.local.json" <<JSON
{
  "backend": "acidify",
  "account": "$ACCOUNT",
  "dataDir": "data/live-wsl",
  "scripts": [],
  "reverseWs": {
    "url": "$ONEBOT_URL",
    "tokenEnv": "NEOLUNA_ONEBOT_TOKEN",
    "heartbeatMs": 15000,
    "reconnectMs": 3000
  },
  "acidify": {
    "loginTimeoutMs": 900000,
    "deviceName": "$DEVICE",
    "sessionRenewal": { "enabled": true, "intervalMs": 7200000, "jitterMs": 600000, "timeoutMs": 90000, "drainTimeoutMs": 30000 },
    "verification": { "enabled": true, "deadlineMs": 180000, "cooldownMs": 1800000, "maxPerDay": 4, "queryIntervalMs": 5000 },
    "risk": { "enabled": true },
    "readBudget": { "enabled": true, "membersPerMinute": 15, "profilePerMinute": 8, "listsPerMinute": 15 },
    "commands": { "enabled": true, "statusTrigger": "#nl" },
    "appInfoPath": "docs/verification/appinfo-linux-54395.json",
    "signer": {
      "url": "http://127.0.0.1:$SIGNER_PORT/",
      "format": "legacy",
      "protocolVersion": "$SIGNER_VERSION",
      "tokenEnv": "NEOLUNA_SIGNER_TOKEN",
      "unsignedProfile": "linux-54395-basic",
      "timeoutMs": 5000,
      "unsignedCommands": []
    }
  }
}
JSON
cat > "$TARGET/scripts/wsl/run-neoluna.sh" <<'RUN'
#!/bin/sh
# Start the WSL2 worker with its two tokens read from files in data/.
set -eu
cd "$(dirname "$0")/../.."
NEOLUNA_ONEBOT_TOKEN=$(tr -d '\r\n' < data/onebot.token)
NEOLUNA_SIGNER_TOKEN=$(tr -d '\r\n' < data/signer.token)
export NEOLUNA_ONEBOT_TOKEN NEOLUNA_SIGNER_TOKEN
exec node src/cli.js --config config.wsl.local.json "$@"
RUN
chmod +x "$TARGET/scripts/wsl/run-neoluna.sh"

say "6. 离线检查：平台一致性必须为 true"
# Step 4 leaves the shell in the signer build directory; the check has to run from
# the project root or node resolves src/cli.js against the wrong path.
cd "$TARGET"
NEOLUNA_ONEBOT_TOKEN=$(tr -d '\r\n' < "$TARGET/data/onebot.token")
NEOLUNA_SIGNER_TOKEN=$(tr -d '\r\n' < "$TARGET/data/signer.token")
export NEOLUNA_ONEBOT_TOKEN NEOLUNA_SIGNER_TOKEN
node src/cli.js --config config.wsl.local.json --check > /tmp/neoluna-check.json
node --input-type=module -e '
import { readFileSync } from "node:fs";
const r = JSON.parse(readFileSync("/tmp/neoluna-check.json", "utf8"));
console.log(JSON.stringify({ identity: r.identity, platform_consistency: r.platform_consistency, blockers: r.blockers ?? [] }, null, 2));
if (r.blockers?.length) { console.error("BLOCKED: " + r.blockers.map(b => b.code).join(",")); process.exit(2); }
if (!r.platform_consistency?.consistent) { console.error("platform still not consistent"); process.exit(2); }
'

cat <<'NEXT'

OK。两条路，任选一条（都不依赖 AstrBot）：

  A. 先用自带的 OneBot v11 观察器验证登录链路（不需要任何外部应用）
       cd ~/NeoLuna
       cp config.wsl.local.json config.wsl.livetest.json   # 端口保持 6700 即可
       NEOLUNA_SIGNER_TOKEN=$(tr -d '\r\n' < data/signer.token) \
         node scripts/live-test.js --config config.wsl.livetest.json --live
     二维码写到 data/live-wsl/login-qr.png，用手机 QQ 扫码。
  B. 接你自己的 OneBot v11 应用（AstrBot / NapCat / 自写实现都行）：把它的反向 WebSocket 地址填进 ONEBOT_URL 重跑本脚本，或用 run-neoluna.sh：
       ./scripts/wsl/run-neoluna.sh --live
NEXT
