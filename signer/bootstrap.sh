#!/bin/sh
set -eu
# Debian's signed InRelease and package hashes remain mandatory. No unsigned or
# trusted=yes repository and no disabled certificate checks are used.
printf '%s\n' 'http://deb.debian.org/debian' | sudo tee /etc/apt/mirrors/debian.list >/dev/null
printf '%s\n' 'http://deb.debian.org/debian-security' | sudo tee /etc/apt/mirrors/debian-security.list >/dev/null
sudo env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o APT::Update::Error-Mode=any update
sudo env DEBIAN_FRONTEND=noninteractive apt-get -y -o Acquire::Retries=2 install --no-install-recommends gcc libc6-dev libgnutls30 libvips42 libx11-6 libx11-xcb1 libxext6 libunwind8
mkdir -p /home/neoluna/signer
tar -xf /home/neoluna/signer.tar -C /home/neoluna/signer
cd /home/neoluna/signer
sh install.sh
