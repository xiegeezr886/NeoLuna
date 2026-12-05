#!/bin/sh
# Install the bundled signer on a Linux host: native Linux, WSL2, or a Linux VM.
# The archive carries signer/ as source plus signer/module/ (the pinned official
# module) on x86_64 targets. Nothing here downloads anything.
set -eu
cd "$(dirname "$0")"

fail() { printf 'x %s\n' "$*" >&2; exit 1; }

[ -f signer/module/wrapper.node ] \
  || fail '这个归档没有内嵌签名模块（arm64 / Android 归档不带）。见 signer/MODULE-NOT-BUNDLED.txt'
[ "$(uname -m)" = "x86_64" ] \
  || fail "官方模块是 x86_64 glibc ELF，本机是 $(uname -m)，加载不了"
command -v python3 >/dev/null 2>&1 || fail '需要 python3（apt install python3）'
command -v gcc >/dev/null 2>&1 || fail '需要 gcc（apt install gcc libc6-dev）'

cd signer
if [ ! -f signer.token ]; then
  node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))' > signer.token
  chmod 600 signer.token
  printf 'ok 已生成 signer.token\n'
fi
cp module/wrapper.node module/libbugly.so module/libcrbase.so module/module.json .
sh install.sh

printf '\n签名服务已就绪。把这两项填进 NeoLuna 的配置：\n'
printf '  "signer": { "url": "http://127.0.0.1:8080/" }\n'
printf '  NEOLUNA_SIGNER_TOKEN=%s\n' "$(cat signer.token)"
