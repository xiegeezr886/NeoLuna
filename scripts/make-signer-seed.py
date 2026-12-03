import io
from pathlib import Path
import sys

root = Path('data/signer-env').resolve()
sys.path.insert(0, str(root / 'tools/python'))
import pycdlib

key = (root / 'vm/id_ed25519.pub').read_text().strip()
user_data = f'''#cloud-config
hostname: neoluna-signer
manage_etc_hosts: true
users:
  - name: neoluna
    groups: [sudo]
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    lock_passwd: true
    ssh_authorized_keys:
      - {key}
ssh_pwauth: false
disable_root: true
package_update: false
package_upgrade: false
write_files:
  - path: /etc/ssh/sshd_config.d/60-neoluna.conf
    permissions: '0644'
    content: |
      PasswordAuthentication no
      PermitRootLogin no
      AllowUsers neoluna
      AllowTcpForwarding local
      PermitOpen 127.0.0.1:8080
      X11Forwarding no
      AllowAgentForwarding no
runcmd:
  - [systemctl, restart, ssh]
'''
metadata = 'instance-id: neoluna-signer-001\nlocal-hostname: neoluna-signer\n'
iso = pycdlib.PyCdlib()
iso.new(interchange_level=3, joliet=3, rock_ridge='1.09', vol_ident='cidata')
for name, data in [('user-data', user_data), ('meta-data', metadata)]:
    encoded = data.encode()
    iso.add_fp(io.BytesIO(encoded), len(encoded), iso_path='/' + name.upper().replace('-', '_') + ';1',
               rr_name=name, joliet_path='/' + name)
iso.write(str(root / 'vm/seed.iso'))
iso.close()
print('Created cloud-init seed; no password credentials.')
