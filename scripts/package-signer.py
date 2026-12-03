"""Package current sources and a verified module copy for our independent VM."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import tarfile

project = Path(__file__).resolve().parent.parent
root = project / 'data/signer-env'
sys.path.insert(0, str(project / 'signer'))
from server import DEFAULT_VERSION, PROFILES

parser = argparse.ArgumentParser()
parser.add_argument('--version', default=DEFAULT_VERSION, choices=sorted(PROFILES))
args = parser.parse_args()

expected = PROFILES[args.version]
module = root / f'module-{args.version}'
manifest = json.loads((module / 'module.json').read_text())
if (manifest.get('version') != args.version or manifest.get('sha256') != expected['module']
        or manifest.get('dependencies') != expected['dependencies'] or manifest.get('offset') != expected['offset']):
    raise ValueError('Unexpected signer module manifest')
for name, digest in {'wrapper.node': expected['module'], **expected['dependencies']}.items():
    if hashlib.sha256((module / name).read_bytes()).hexdigest() != digest:
        raise ValueError('Signer module file hash mismatch: ' + name)
if not re.fullmatch(rb'[0-9a-f]{64}', (root / 'signer.token').read_bytes().strip()):
    raise ValueError('Invalid local signer token file')
files = {name: project / 'signer' / name for name in [
    'native.c', 'server.py', 'check_ready.py', 'test_server.py', 'install.sh',
    'bootstrap.sh', 'neoluna-signer.service', 'LICENSE']}
files.update({name: module / name for name in ['wrapper.node', 'libbugly.so', 'libcrbase.so', 'module.json']})
files['signer.token'] = root / 'signer.token'
staging = root / 'staging'
staging.mkdir(exist_ok=True)
with tarfile.open(root / 'signer.tar', 'w') as archive:
    for name, source in files.items():
        target = staging / name
        shutil.copyfile(source, target)
        info = archive.gettarinfo(str(target), arcname=name)
        info.mode = 0o600 if name == 'signer.token' else 0o644
        info.uid = info.gid = 0
        info.uname = info.gname = ''
        with target.open('rb') as stream:
            archive.addfile(info, stream)
print(json.dumps({'result': 'SIGNER_PACKAGE_CREATED', 'version': args.version, 'file_count': len(files),
                  'contains_local_secret': True, 'redistributable': False}))
# Record which build this package carries: the local signer check must expect the
# same identity the VM was last given, without the operator re-typing it.
(root / 'active-module.json').write_text(json.dumps({'version': args.version}) + '\n')
