#!/bin/sh
# Provision the WSL distribution: default Linux user, sudo, and boot settings.
#
# Runs as root inside the distribution (the installer calls
# `wsl -d <distro> -u root -- sh provision-ubuntu.sh`), so it must be safe to run
# twice: every step is either idempotent or overwrites a value it owns.
set -eu

USER_NAME=${USER_NAME:-Neoluna}
USER_PASS=${USER_PASS:-admin}

# The account exists for the operator, not for a service: keep the shell and the
# home directory, and let it be the default entry point.
id "$USER_NAME" >/dev/null 2>&1 || useradd -m -s /bin/bash "$USER_NAME"

# Set the password through usermod -p with an explicit SHA-512 crypt hash.
# `chpasswd` would run the distribution's password-quality module, which rejects
# short passwords and would make this step interactive-free only by accident.
HASH=$(openssl passwd -6 "$USER_PASS")
usermod -p "$HASH" "$USER_NAME"

# sudo is what bootstrap-neoluna.sh needs. Granting it without a password keeps
# the whole install unattended; take it back with:
#   rm /etc/sudoers.d/90-neoluna
if getent group sudo >/dev/null 2>&1; then usermod -aG sudo "$USER_NAME"; fi
printf '%s ALL=(ALL) NOPASSWD:ALL\n' "$USER_NAME" > /etc/sudoers.d/90-neoluna
chmod 0440 /etc/sudoers.d/90-neoluna

# systemd is required by the signer unit; the default user is what `wsl -d <distro>`
# lands on. Both belong to the distribution, so they are written here rather than
# by the Windows-side installer.
printf '[boot]\nsystemd=true\n[user]\ndefault=%s\n' "$USER_NAME" > /etc/wsl.conf

printf 'ok 用户 %s 已就绪（密码已设置，sudo 免密），/etc/wsl.conf 已写入\n' "$USER_NAME"
id "$USER_NAME"
