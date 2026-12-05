#!/bin/sh
set -eu
cd "$(dirname "$0")"
python3 -m unittest -v test_server.py
gcc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,relro,-z,now -o libneoluna-sign.so native.c -ldl
id neoluna-sign >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin neoluna-sign
sudo install -d -m 0755 /opt/neoluna-signer
sudo install -m 0644 server.py check_ready.py libneoluna-sign.so wrapper.node libbugly.so libcrbase.so module.json LICENSE /opt/neoluna-signer/
sudo install -o neoluna-sign -g neoluna-sign -m 0400 signer.token /etc/neoluna-signer.token
sudo install -m 0644 neoluna-signer.service /etc/systemd/system/neoluna-signer.service
sudo systemctl daemon-reload
sudo systemctl enable neoluna-signer.service
sudo systemctl restart neoluna-signer.service
sudo systemctl is-active neoluna-signer.service
sudo -u neoluna-sign /usr/bin/python3 /opt/neoluna-signer/check_ready.py --token-file /etc/neoluna-signer.token
