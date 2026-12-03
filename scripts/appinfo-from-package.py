"""Build a protocol AppInfo from an official Linux QQ package, and prove each field.

Every value is taken from the package itself or verified against bytes inside the
client's own native module. Nothing here is guessed: fields that cannot be proven
from the package are named in the report instead of being silently carried over.

    python scripts/appinfo-from-package.py --unpacked <dir with resources/app>
    python scripts/appinfo-from-package.py --package QQ_3.2.35_261103_x86_64_01.rpm --output x.json

Supported input: an RPM (unpacked with libarchive's tar) or a Debian archive
(parsed here), or a directory that already contains wrapper.node + package.json.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tarfile
import tempfile

TARGET = ('wrapper.node', 'package.json')
RPM_PATHS = [f'./opt/QQ/resources/app/{name}' for name in TARGET]
DEB_MARKERS = ('resources/app/wrapper.node', 'resources/app/package.json')

# Constant, platform-level fields. They are not build specific, and each one is
# either checked against the module below or reported as unproven.
PLATFORM_FIELDS = {
    'Os': 'Linux', 'Kernel': 'Linux', 'VendorOs': 'linux',
    'MiscBitmap': 32764, 'PtVersion': '2.0.0', 'SsoVersion': 19,
    'PackageName': 'com.tencent.qq', 'WtLoginSdk': 'nt.wtlogin.0.0.1',
    'MainSigMap': 169742560, 'SubSigMap': 0, 'NTLoginType': 1,
}
APP_ID = 1600001615


def from_archive(package):
    if package.suffix.lower() == '.rpm':
        with tempfile.TemporaryDirectory() as directory:
            subprocess.run(['tar', '-xf', str(package), '-C', directory, *RPM_PATHS], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            app = Path(directory) / 'opt/QQ/resources/app'
            return {name: (app / name).read_bytes() for name in TARGET}
    blob = package.read_bytes()
    if not blob.startswith(b'!<arch>\n'):
        raise SystemExit('Not an RPM or Debian archive')
    parts, position = {}, 8
    while position + 60 <= len(blob):
        header = blob[position:position + 60]
        name = header[:16].decode().strip().rstrip('/')
        length = int(header[48:58])
        parts[name] = blob[position + 60:position + 60 + length]
        position += 60 + length + length % 2
    data_name = next(x for x in parts if x.startswith('data.tar.'))
    found = {}
    with tarfile.open(fileobj=io.BytesIO(parts[data_name]), mode='r|*') as tar:
        for member in tar:
            for marker in DEB_MARKERS:
                if member.isfile() and member.name.endswith(marker):
                    found[Path(marker).name] = tar.extractfile(member).read()
    return found


def from_directory(directory):
    root = Path(directory)
    if (root / 'wrapper.node').exists():
        return {name: (root / name).read_bytes() for name in TARGET}
    app = root / 'resources/app'
    if app.exists():
        return {name: (app / name).read_bytes() for name in TARGET}
    raise SystemExit(f'{directory} has neither wrapper.node nor resources/app/wrapper.node')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--package', type=Path)
    parser.add_argument('--unpacked', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not args.package and not args.unpacked:
        raise SystemExit('Pass --package or --unpacked')
    files = from_archive(args.package) if args.package else from_directory(args.unpacked)
    if 'wrapper.node' not in files or 'package.json' not in files:
        raise SystemExit('Package does not contain resources/app/wrapper.node + package.json')

    module, meta = files['wrapper.node'], json.loads(files['package.json'])
    version, build = meta.get('version'), meta.get('buildVersion')
    raw_appid = (meta.get('appid') or {}).get('linux')
    # Tencent ships these as decimal strings in some builds and numbers in others.
    try:
        appid = int(raw_appid)
        build_number = int(build)
    except (TypeError, ValueError):
        raise SystemExit('Package has no usable version/buildVersion/appid.linux')
    if meta.get('platform') != 'linux' or not version or str(build_number) not in str(version):
        raise SystemExit(f'Package is not a Linux QQ build with a consistent version '
                         f'(platform={meta.get("platform")}, version={version}, build={build})')

    checks = []
    appid_hits = module.count(struct.pack('<I', APP_ID))
    checks.append(('AppId in module', appid_hits > 0, f'{appid_hits} occurrence(s) of {APP_ID}'))
    build_hits = module.count(struct.pack('<I', build_number))
    checks.append(('build in module', build_hits > 0, f'{build_hits} occurrence(s) of {build_number}'))
    sigmap_imm = module.count(struct.pack('<I', PLATFORM_FIELDS['MainSigMap']))
    checks.append(('MainSigMap in module', sigmap_imm > 0, f'{sigmap_imm} occurrence(s) of 0x0a1e10e0'))
    checks.append(('nt.wtlogin string', b'nt.wtlogin' in module, 'module carries the login SDK tag'))
    checks.append(('com.tencent.qq string', b'com.tencent.qq' in module, 'module carries the package id'))

    app_info = dict(PLATFORM_FIELDS)
    app_info.update({'CurrentVersion': str(version), 'AppId': APP_ID, 'SubAppId': appid,
                     'AppClientVersion': build_number})
    ordered = {key: app_info[key] for key in
               ['Os', 'Kernel', 'VendorOs', 'CurrentVersion', 'MiscBitmap', 'PtVersion', 'SsoVersion',
                'PackageName', 'WtLoginSdk', 'AppId', 'SubAppId', 'AppClientVersion', 'MainSigMap',
                'SubSigMap', 'NTLoginType']}

    provenance = {
        'package_version': version, 'package_build': build_number, 'appid_linux': appid,
        'module_sha256': hashlib.sha256(module).hexdigest(), 'module_size': len(module),
        'checks': [{'name': name, 'ok': bool(ok), 'detail': detail} for name, ok, detail in checks],
        'sourced_from_package': ['CurrentVersion', 'AppClientVersion', 'SubAppId'],
        'verified_in_module': [name for name, ok, _ in checks if ok],
        'carried_over_unverified': ['MiscBitmap', 'PtVersion', 'SsoVersion', 'SubSigMap',
                                     'NTLoginType', 'Os', 'Kernel', 'VendorOs'],
        'note': 'Fields under carried_over_unverified are platform-level constants taken from the '
                'verified Linux profile; they are not derived from this package. A login is the only proof.'
    }
    if not all(ok for _, ok, _ in checks):
        failed = [name for name, ok, _ in checks if not ok]
        raise SystemExit(f'Identity checks failed: {", ".join(failed)}')

    text = json.dumps(ordered, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        if args.output.exists():
            raise SystemExit(f'{args.output} already exists; refusing to overwrite')
        args.output.write_text(text)
        print(json.dumps(provenance, indent=2))
        print(f'\nwrote {args.output} ({ordered["CurrentVersion"]})')
    else:
        sys.stdout.write(text)
        sys.stderr.write(json.dumps(provenance, indent=2) + '\n')


if __name__ == '__main__':
    main()
