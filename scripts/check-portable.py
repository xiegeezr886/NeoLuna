"""Check produced release assets (never extract an untrusted downloaded asset)."""
import argparse
import hashlib
import json
import os
import platform
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
ASSETS = ROOT / 'dist' / f'v{VERSION}' / 'assets'
# Every archive that ships. Android has no bundled runtime and cannot be smoke-run
# on a desktop host, so it gets a structural check instead of a launch test.
TARGETS = ['win-x64', 'darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'android-arm64']
SMOKE_TARGETS = [target for target in TARGETS if not target.startswith('android-')]
# Targets whose kernel can load the bundled official module. The others ship the
# signer source plus a note instead.
SIGNER_MODULE_HOSTS = {'win-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64'}
SIGNER_MODULE_SHA256 = 'dc5209e20002735e31a20c9cded0a807d1db4779277dec66c9221ea28a870328'


def asset(target):
    return ASSETS / (f'NeoLuna-v{VERSION}-{target}' + ('.zip' if target.startswith('win-') else '.tar.gz'))


def sums():
    rows = []
    for path in sorted(map(asset, TARGETS)):
        with path.open('rb') as f:
            digest = hashlib.file_digest(f, 'sha256').hexdigest()
        rows.append(f'{digest}  {path.name}\n')
    (ASSETS / 'SHA256SUMS.txt').write_bytes(''.join(rows).encode('ascii'))


def extract(path, tmp):
    windows = path.name.endswith('.zip')
    with (zipfile.ZipFile(path) if windows else tarfile.open(path)) as bundle:
        if windows:
            bundle.extractall(tmp)
        else:
            bundle.extractall(tmp, filter='data')


def verify(target):
    """Structural check that works on any host: names, contents, launcher, runtime."""
    path = asset(target)
    if not path.is_file():
        raise ValueError(f'missing asset: {path.name}')
    with tempfile.TemporaryDirectory(prefix='NeoLuna verify ') as tmp:
        tmp = Path(tmp)
        extract(path, tmp)
        folder, = tmp.iterdir()
        if folder.name != path.name.removesuffix('.zip').removesuffix('.tar.gz'):
            raise ValueError('archive root name does not match the asset name')
        if (folder / 'data').exists() or list(folder.glob('*.local.json')):
            raise ValueError('Archive contains operator data')
        required = ['src/cli.js', 'package.json', 'config.acidify.example.json',
                    'node_modules/@acidify/core', 'docs/verification/appinfo-linux-54395.json',
                    'signer/server.py', 'scripts/extract-signer-module.py']
        missing = [name for name in required if not (folder / name).exists()]
        if missing:
            raise ValueError('Archive missing: ' + ', '.join(missing))
        version = json.loads((folder / 'package.json').read_text(encoding='utf-8'))['version']
        if f'-v{version}-' not in folder.name:
            raise ValueError('package.json version does not match the archive name')
        launcher = 'NeoLuna.cmd' if target.startswith('win-') else ('NeoLuna.command' if target.startswith('darwin-') else 'NeoLuna.sh')
        if not (folder / launcher).is_file():
            raise ValueError(f'launcher {launcher} is missing')
        if not (folder / 'setup-signer.sh').is_file():
            raise ValueError('archive is missing setup-signer.sh')
        readme = folder / 'README.md'
        if not readme.is_file():
            raise ValueError('archive is missing its README.md at the root')
        # Each archive documents its own platform; a generic copy would pass a weaker
        # check but tell the operator the wrong install steps.
        mark = {'win': 'Windows', 'linux': 'Linux', 'darwin': 'macOS', 'android': 'Android'}[target.split('-')[0]]
        text = readme.read_text(encoding='utf-8')
        if f'NeoLuna {version}' not in text or mark not in text:
            raise ValueError(f'README does not look like the {target} install guide')
        # The official module is not redistributable with the repository, so an
        # archive built from a checkout carries the signer source only. Either form
        # is valid: with the module (verified against the pinned hash) or with the
        # note that tells the operator how to produce it from their own package.
        module = folder / 'signer' / 'module' / 'wrapper.node'
        note = folder / 'signer' / 'MODULE-NOT-BUNDLED.txt'
        if module.is_file():
            with module.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != SIGNER_MODULE_SHA256:
                    raise ValueError('bundled signer module does not match the pinned SHA-256')
        elif not note.is_file():
            raise ValueError('archive carries neither the signer module nor signer/MODULE-NOT-BUNDLED.txt')
        if target.startswith('win-') and not (folder / 'setup-signer.ps1').is_file():
            raise ValueError('windows archive is missing setup-signer.ps1')
        if target.startswith('android-'):
            if not (folder / 'install-termux.sh').is_file():
                raise ValueError('android archive is missing install-termux.sh')
            if (folder / 'runtime').exists():
                raise ValueError('android archive must not bundle a Node runtime')
            retired = ['src/backends/mock.js', 'src/backends/upstream.js', 'scripts/demo.js',
                       'config.mock.json', 'config.upstream.example.json']
            if any((folder / name).exists() for name in retired):
                raise ValueError('Retired backend included in asset')
        elif not (folder / 'runtime' / ('node.exe' if target.startswith('win-') else 'node')).is_file():
            raise ValueError('desktop archive is missing its bundled runtime')
        print(f'Verified: {target}, {folder.name}')


def smoke(target):
    os_name = {'win32': 'win', 'darwin': 'darwin', 'linux': 'linux'}[sys.platform]
    arch = {'amd64': 'x64', 'x86_64': 'x64', 'arm64': 'arm64', 'aarch64': 'arm64'}[platform.machine().lower()]
    if target != f'{os_name}-{arch}':
        raise ValueError('Run smoke on the matching native platform')
    windows = os_name == 'win'
    with tempfile.TemporaryDirectory(prefix='NeoLuna package smoke ') as tmp:
        tmp = Path(tmp)
        extract(asset(target), tmp)
        folder, = tmp.iterdir()
        if (folder / 'data').exists() or list(folder.glob('*.local.json')):
            raise ValueError('Archive contains operator data')
        launcher = folder / {'win': 'NeoLuna.cmd', 'darwin': 'NeoLuna.command', 'linux': 'NeoLuna.sh'}[os_name]
        env = {**os.environ, 'CI': 'true'}
        def run(cmd, cwd):
            return subprocess.run(cmd, cwd=cwd, env=env, check=True, timeout=60, stdout=subprocess.PIPE).stdout.decode('utf8')
        # Start from outside the app directory, with a space in the extraction path.
        forbidden = ['src/backends/mock.js', 'src/backends/upstream.js', 'scripts/demo.js', 'config.mock.json', 'config.upstream.example.json']
        if any((folder / f).exists() for f in forbidden):
            raise ValueError('Retired backend included in asset')
        config = json.loads((folder / 'config.acidify.example.json').read_text(encoding='utf-8'))
        config['account'] = '10001'
        (folder / 'config.local.json').write_text(json.dumps(config))
        env[config['reverseWs']['tokenEnv']] = 'offline-smoke-only'
        check = json.loads(run([str(launcher), '--check'], tmp))
        if check['backend'] != 'acidify' or check['network_started'] or (folder / 'data').exists():
            raise ValueError('Expected offline Acidify config validation')
        doctor = json.loads(run([str(launcher)], tmp))
        if doctor['offlinePackageCheck'] != 'passed':
            raise ValueError('Bundled protocol core did not pass offline checks')
        print(f'Passed: {target}, {doctor["node"]}, SQLite {doctor["sqlite"]}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('sums')
    commands.add_parser('smoke').add_argument('target', choices=SMOKE_TARGETS)
    commands.add_parser('verify').add_argument('target', choices=TARGETS)
    args = parser.parse_args()
    if args.action == 'sums':
        sums()
    elif args.action == 'verify':
        verify(args.target)
    else:
        smoke(args.target)
