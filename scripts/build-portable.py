"""Build one relocatable NeoLuna asset. Requires Python 3.10+, node, curl, and locked pnpm deps."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
NODE = '24.23.0'
# From https://nodejs.org/dist/v24.23.0/SHASUMS256.txt. Never execute a downloaded runtime when building.
TARGETS = {
    'win-x64': '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
    'darwin-arm64': 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
    'darwin-x64': 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
    'linux-arm64': 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
    'linux-x64': '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
}
# Android ships no runtime: Node comes from Termux (`pkg install nodejs`), which is
# also why this package is an archive plus a preflight instead of a binary. The
# JavaScript dependencies are portable, so the same node_modules works unchanged.
ANDROID = 'android-arm64'
ALL_TARGETS = [*TARGETS, ANDROID]


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def runtime(target, stage, tmp):
    windows = target.startswith('win-')
    prefix = f'node-v{NODE}-{target}'
    filename = prefix + ('.zip' if windows else '.tar.gz')
    cached = DIST / 'cache' / filename
    if not cached.is_file() or sha(cached) != TARGETS[target]:
        download = tmp / filename
        subprocess.run(['curl', '--fail', '--location', '--retry', '2', '--proto', '=https', '-o', str(download),
                        f'https://nodejs.org/dist/v{NODE}/{filename}'], check=True)
        if sha(download) != TARGETS[target]:
            raise ValueError(f'Node archive checksum mismatch: {filename}')
        cached.parent.mkdir(parents=True, exist_ok=True)
        download.replace(cached)
    out = stage / 'runtime'
    out.mkdir()
    with (zipfile.ZipFile(cached) if windows else tarfile.open(cached, 'r:gz')) as archive:
        for key in ['node.exe' if windows else 'bin/node', 'LICENSE']:
            name = prefix + '/' + key
            with closing(archive.open(name) if windows else archive.extractfile(name)) as src, (out / Path(key).name).open('wb') as dst:
                shutil.copyfileobj(src, dst)


# Positive list. Never copy a checkout, a data directory, user scripts or a pnpm store wholesale.
# package.json is written by stage_app instead of copied. Every local module reachable from
# the entry points (cli, the forked workers, doctor, the self-test) has to appear here.
FILES = '''pnpm-lock.yaml config.acidify.example.json docs/verification/appinfo-linux-54395.json
examples/custom-actions.mjs scripts/doctor.js scripts/export-appinfo.js scripts/qr-alert-selftest.mjs
src/account-safety.js src/actions.js src/builtin-commands.js src/cli.js src/config.js src/device-name.js src/gateway.js
src/instance-lock.js src/media.js src/message-sender.js src/message.js src/offline-history.js src/operations.js
src/preflight.js src/protocol-events.js src/qr-alert.js src/qzone.js src/read-budget.js src/read-cache.js src/risk-control.js
src/script-worker.js src/scripts.js src/session-renewal.js src/signing-scope.js src/store.js src/traffic.js src/util.js src/verification-lane.js src/version.js
src/backends/acidify-adapter.js src/backends/acidify-worker.js src/backends/acidify.js src/backends/command-catalog.json
src/backends/core-diagnostics.js src/backends/login-errors.js src/backends/official-sign-list.json src/backends/signer-errors.js
src/backends/signer.js src/backends/signing-policy.js src/backends/signing-policy.json src/backends/unsigned-profiles.js
docs/licenses/NOTICE.md docs/licenses/acidify-GPL-3.0.txt
signer/server.py signer/check_ready.py signer/test_server.py signer/native.c signer/install.sh signer/neoluna-signer.service signer/LICENSE
scripts/extract-signer-module.py'''.split()

# The signer *service* ships as source. Where the package's own kernel can load the
# official Linux module (x86_64 glibc), the pinned module itself is bundled too, so a
# single archive is enough to stand the signer up. arm64 and Android archives carry
# the source only: their kernels cannot load an x86_64 glibc module.
WSL_SETUP = ['scripts/wsl/install-wsl2.ps1', 'scripts/wsl/provision-ubuntu.sh', 'scripts/wsl/bootstrap-neoluna.sh']
SIGNER_MODULE_DIR = ROOT / 'data/signer-env/module-3.2.35-54395'
SIGNER_MODULE_FILES = ['wrapper.node', 'libbugly.so', 'libcrbase.so', 'module.json']
SIGNER_MODULE_HOSTS = {'win-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64'}


def stage_signer_module(stage, target, available):
    """Return True when the official module was bundled for this target."""
    if target not in SIGNER_MODULE_HOSTS or not available:
        return False
    for name in SIGNER_MODULE_FILES:
        dest = stage / 'signer' / 'module' / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SIGNER_MODULE_DIR / name, dest)
    return True


def module_available():
    """Whether this machine holds the official module to bundle.

    The module is not redistributable with the repository, so a checkout has no
    data/signer-env/... and the archive carries the signer source only: the readme
    then says so and signer/MODULE-NOT-BUNDLED.txt names the fix. A build machine
    that holds the module still produces an archive that bundles it.
    """
    return all((SIGNER_MODULE_DIR / name).is_file() for name in SIGNER_MODULE_FILES)


def verify_imports(stage):
    """Every relative import inside the staged modules must resolve inside the archive.

    The positive list is easy to forget when a new module lands: the first sign is a
    packaged app that dies with ERR_MODULE_NOT_FOUND before it prints anything. Fail
    the build here instead, naming the file that is missing from FILES.
    """
    import_re = re.compile(r'''(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.[^'"]*)['"]''')
    missing = {}
    for path in sorted(stage.rglob('*')):
        if path.suffix not in {'.js', '.mjs'} or not path.is_file():
            continue
        if 'node_modules' in path.parts:
            continue
        text = path.read_text(encoding='utf-8', errors='replace')
        for spec in import_re.findall(text):
            base = (path.parent / spec).resolve()
            candidates = [base, base.with_name(base.name + '.js'), base.with_name(base.name + '.json'),
                          base / 'index.js']
            if not any(candidate.is_file() and stage in candidate.parents for candidate in candidates):
                key = os.path.relpath(str(base), str(stage)) if str(base).startswith(str(stage)) else str(base)
                missing.setdefault(key, set()).add(os.path.relpath(str(path), str(stage)))
    if missing:
        lines = ['staged app imports files that are not packaged:']
        for key in sorted(missing):
            lines.append(f'  {key}  <- {", ".join(sorted(missing[key]))}')
        lines.append('Add them to FILES in scripts/build-portable.py.')
        raise SystemExit('\n'.join(lines))


def stage_readme(stage, target, version, bundled):
    """Each archive gets its own README.md: the install flow differs per platform.

    Upper-case name on purpose — it is the one file every archive must carry at its
    root, and a fixed name keeps the check (and the operator's first glance) simple.
    """
    key = 'android-arm64' if target == ANDROID else ('darwin' if target.startswith('darwin-') else target)
    text = (ROOT / 'packaging' / 'readme' / f'{key}.md').read_text(encoding='utf-8')
    separator = '\\' if target.startswith(('win-', 'darwin-')) else '/'
    tree = ('签名服务源码 + 内嵌的官方模块（module' + separator + 'wrapper.node）' if bundled
            else '签名服务源码（**未**内嵌官方模块，见 signer' + separator + 'MODULE-NOT-BUNDLED.txt）')
    text = text.replace('{{SIGNER_TREE}}', tree)
    text = text.replace('{{VERSION}}', version).replace('{{ARCH}}', target.rsplit('-', 1)[-1])
    (stage / 'README.md').write_text(text, encoding='utf-8')


def stage_app(stage, target, version):
    bundled = module_available()
    for name in FILES:
        dest = stage / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, dest)
    # Resolve transitive fflate from its actual consumer, including an isolated pnpm installation.
    paths = subprocess.check_output(['node', '-e', '''const fs=require('fs'),p=require('path');
      const child=require('module').createRequire(require.resolve('@acidify/core'));
      console.log(JSON.stringify(['@acidify/core','ws','fflate'].map(name=>{
        let dir=p.dirname(child.resolve(name));
        while (!(fs.existsSync(p.join(dir,'package.json')) && JSON.parse(fs.readFileSync(p.join(dir,'package.json'))).name===name)) {
          if (dir===p.dirname(dir)) throw Error(name); dir=p.dirname(dir);
        } return [name,dir];
      })));'''], cwd=ROOT, text=True)
    for name, source in json.loads(paths):
        shutil.copytree(source, stage / 'node_modules' / name, ignore=shutil.ignore_patterns('node_modules', '.git'))
    # The archive is driven by its launcher and the bundled runtime, not by pnpm, and most
    # repository scripts name files that are deliberately not packaged. `type` must stay:
    # the sources are ES modules.
    package = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    package.pop('scripts', None)
    (stage / 'package.json').write_text(json.dumps(package, indent=2) + '\n', encoding='utf-8')
    stage_readme(stage, target, version, bundled)
    launcher = 'NeoLuna.cmd' if target.startswith('win-') else ('NeoLuna.command' if target.startswith('darwin-') else 'NeoLuna.sh')
    src = ROOT / 'packaging' / ('launch.cmd' if target.startswith('win-') else 'launch.sh')
    (stage / launcher).write_bytes(src.read_text(encoding='utf-8').replace('\n', '\r\n' if target.startswith('win-') else '\n').encode())
    if target == ANDROID:
        # Termux has no bundled runtime and no desktop: ship the preflight that says
        # what the package cannot do for the operator, next to the launcher.
        shutil.copyfile(ROOT / 'packaging/install-termux.sh', stage / 'install-termux.sh')
    elif target.startswith('win-'):
        # A portable archive cannot install WSL: enabling the optional feature needs
        # administrator rights and a reboot. It ships the scripts instead.
        for name in WSL_SETUP:
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
    # Signer setup: the same script works on native Linux, WSL2 and a macOS Linux VM.
    staged_module = stage_signer_module(stage, target, bundled)
    (stage / 'setup-signer.sh').write_bytes((ROOT / 'packaging/setup-signer.sh').read_text(encoding='utf-8').replace('\r\n', '\n').encode())
    if target.startswith('win-'):
        # PowerShell 5.1 reads a BOM-less UTF-8 script as GBK; the Chinese messages
        # would then break the parser. The BOM is written here so the archive is safe
        # to run as-is.
        content = (ROOT / 'packaging/setup-signer.ps1').read_text(encoding='utf-8').replace('\n', '\r\n').encode()
        (stage / 'setup-signer.ps1').write_bytes(b'\xef\xbb\xbf' + content)
    if not staged_module:
        (stage / 'signer' / 'MODULE-NOT-BUNDLED.txt').write_text(
            'This archive does not bundle the official Linux QQ module: its kernel cannot load an\n'
            'x86_64 glibc shared object. Run the signer on an x86_64 Linux host (native, WSL2, or a\n'
            'bridged VM) and point acidify.signer.url at it. To build the module there, use\n'
            'scripts/extract-signer-module.py with an official package you already have.\n', encoding='utf-8')
    # Last step of staging: nothing else writes modules into the archive after this.
    verify_imports(stage)


def build(target):
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?', version):
        raise ValueError('invalid package version')
    name = f'NeoLuna-v{version}-{target}'
    out = DIST / f'v{version}' / 'assets'
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        tmp = Path(tmp)
        stage = tmp / name
        stage_app(stage, target, version)
        if target != ANDROID:
            runtime(target, stage, tmp)
        files = sorted(f for f in stage.rglob('*') if f.is_file())
        if target.startswith('win-'):
            archive = tmp / (name + '.zip')
            with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as z:
                for f in files:
                    z.write(f, f.relative_to(tmp))
        else:
            archive = tmp / (name + '.tar.gz')
            executable = {'node', 'NeoLuna.sh', 'NeoLuna.command', 'install-termux.sh', 'setup-signer.sh'}
            with tarfile.open(archive, 'w:gz') as t:
                for f in files:
                    info = t.gettarinfo(str(f), arcname=f.relative_to(tmp).as_posix())
                    info.mode = 0o755 if f.name in executable else 0o644
                    info.uid = info.gid = 0
                    info.uname = info.gname = ''
                    with f.open('rb') as stream:
                        t.addfile(info, stream)
        dest = out / archive.name
        archive.replace(dest)
        print(dest, flush=True)
        return dest


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('target', choices=[*ALL_TARGETS, 'all'])
    target = parser.parse_args().target
    for item in (ALL_TARGETS if target == 'all' else [target]):
        build(item)
