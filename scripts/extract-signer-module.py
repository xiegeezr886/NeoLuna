"""Extract a hash-verified signer module from an official Linux QQ package.

Supports the two formats Tencent ships: Debian archives (parsed here) and RPM
packages (unpacked with libarchive's tar, which reads RPM containers). The
entry-point offset for each supported build lives in signer/server.py, so this
script cannot invent one.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

project = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(project / 'signer'))
from server import DEFAULT_VERSION, PROFILES

parser = argparse.ArgumentParser()
parser.add_argument('--package', type=Path, required=True)
parser.add_argument('--version', default=DEFAULT_VERSION, choices=sorted(PROFILES))
parser.add_argument('--output', type=Path)
parser.add_argument('--expect-sha512')
args = parser.parse_args()

expected = PROFILES[args.version]
output = args.output or project / 'data/signer-env' / f'module-{args.version}'
blob = args.package.read_bytes()
digest = hashlib.sha512(blob).hexdigest()
if args.expect_sha512 and digest != args.expect_sha512:
    raise ValueError('QQ archive SHA-512 mismatch')

TARGETS = ('wrapper.node', 'libbugly.so', 'libcrbase.so')


def from_debian(package, blob):
    if not blob.startswith(b'!<arch>\n'):
        raise ValueError('Not a Debian archive')
    parts, position = {}, 8
    while position + 60 <= len(blob):
        header = blob[position:position + 60]
        name = header[:16].decode().strip().rstrip('/')
        length = int(header[48:58])
        parts[name] = blob[position + 60:position + 60 + length]
        position += 60 + length + length % 2
    control_name = next(x for x in parts if x.startswith('control.tar.'))
    with tarfile.open(fileobj=io.BytesIO(parts[control_name]), mode='r:*') as tar:
        member = next(x for x in tar if x.name.lstrip('./') == 'control')
        control = tar.extractfile(member).read().decode()
    fields = dict(line.split(': ', 1) for line in control.splitlines() if ': ' in line and not line.startswith(' '))
    if fields.get('Version') != args.version:
        raise ValueError(f"Package declares {fields.get('Version')}, not {args.version}")
    data_name = next(x for x in parts if x.startswith('data.tar.'))
    found, extracted = [], {}
    with tarfile.open(fileobj=io.BytesIO(parts[data_name]), mode='r|*') as tar:
        for member in tar:
            base = member.name.rsplit('/', 1)[-1]
            if member.isfile() and base in TARGETS and '/resources/app/' in member.name:
                if base == 'wrapper.node':
                    found.append(member.name)
                extracted.setdefault(base, tar.extractfile(member).read())
    if len(found) != 1:
        raise ValueError('Expected exactly one wrapper.node under resources/app')
    return extracted, found[0], fields.get('Architecture', '')


def from_rpm(package, directory):
    members = [f'./opt/QQ/resources/app/{name}' for name in TARGETS + ('package.json',)]
    subprocess.run(['tar', '-xf', str(package), '-C', str(directory), *members], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    app = directory / 'opt/QQ/resources/app'
    meta = json.loads((app / 'package.json').read_text())
    if meta.get('version') != args.version:
        raise ValueError(f"Package declares {meta.get('version')}, not {args.version}")
    extracted = {name: (app / name).read_bytes() for name in TARGETS}
    # The RPM layout puts the module beside its dependencies; other copies of
    # libbugly/libcrbase exist under avsdk/ and must not be mixed in.
    return extracted, './opt/QQ/resources/app/wrapper.node', meta.get('eleArch', '')


if args.package.suffix.lower() == '.rpm':
    with tempfile.TemporaryDirectory() as directory:
        extracted, member, architecture = from_rpm(args.package, Path(directory))
else:
    extracted, member, architecture = from_debian(args.package, blob)

module = extracted['wrapper.node']
if module[:5] != b'\x7fELF\x02':
    raise ValueError('Module is not ELF64')
if hashlib.sha256(module).hexdigest() != expected['module']:
    raise ValueError('Module hash does not match the pinned profile for this build')
for name, value in expected['dependencies'].items():
    if hashlib.sha256(extracted[name]).hexdigest() != value:
        raise ValueError(f'Dependency hash mismatch: {name}')

output.mkdir(parents=True, exist_ok=True)
manifest = {'version': args.version, 'architecture': 'linux-x86_64', 'offset': expected['offset'],
            'sha256': expected['module'], 'size': len(module), 'package_sha512': digest,
            'package_member': member, 'package': args.package.name,
            'dependencies': expected['dependencies']}
if architecture:
    manifest['package_architecture'] = architecture
for name, value in extracted.items():
    (output / name).write_bytes(value)
(output / 'module.json').write_text(json.dumps(manifest, indent=2) + '\n')
for name in extracted:
    if name != 'package.json':
        print(f'{name} {hashlib.sha256(extracted[name]).hexdigest()}')
print(json.dumps(manifest))
