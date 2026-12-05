"""Compare the official client's unusual-device flow against the pinned core.

The 140022011 challenge NeoLuna answers with a QR is not an invention of the
third-party implementation: the official `wrapper.node` carries the same login
commands and the same signature field. This script asks the binary directly, so
the claim in `docs/risk-control-route-v3.md` can be re-checked instead of
trusted.

    python scripts/scan-verification-symbols.py --module <wrapper.node> [--json]

It prints, for each build:
  * which login / unusual-device commands and fields exist, and how often;
  * the printable runs that mention UnusualDevice / NewDevice / verify;
  * whether the QR lifetime (`expire`) and the one-click signature are visible
    in the manager strings — the two values the JS API does not expose.
"""
import argparse
import json
import re
from pathlib import Path

# Leaf symbols that exist in the client's own login service. A protocol
# reimplementation can only claim to mirror the official flow if these are here.
TOKENS = [
    'SsoNTLoginEasyLogin',
    'SsoNTLoginEasyLoginUnusualDevice',
    'SsoNTLoginPasswordLoginUnusualDevice',
    'SsoNTLoginAuthNewDevice',
    'unusualDeviceCheckSig',
    'verifyNewDeviceSig',
    'verifyNewDeviceWithPwd',
    'one_click_succeed_sig',
]

# 'KickNT' is the forced-offline push: two strings, no code, no timestamp.
KICK = 'trpc.qq_new_tech.status_svc.StatusService.KickNT'

CLUSTER = re.compile(rb'[\x20-\x7e]{5,120}')


def runs(blob, pattern):
    seen, out = set(), []
    for match in CLUSTER.finditer(blob):
        text = match.group().decode('ascii')
        if not re.search(pattern, text):
            continue
        key = re.sub(r'\d+', '#', text)
        if key in seen:
            continue
        seen.add(key)
        out.append({'offset': match.start(), 'text': text})
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--module', type=Path, required=True)
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    blob = args.module.read_bytes()

    report = {
        'module': args.module.name,
        'size': len(blob),
        'tokens': {token: blob.count(token.encode()) for token in TOKENS},
        'kick_command_present': blob.count(KICK.encode()),
        'manager_strings': runs(blob, r'UnusualDevice|NewDevice|NewDeviceLogin|verifyNewDevice'),
        'qr_lifetime_exposed_by_manager': blob.count(b'expire:'),
    }

    if args.json:
        print(json.dumps(report, indent=2))
        return

    print(f"{report['module']}  {report['size']:,} bytes\n")
    print('[login symbols]')
    for token, count in report['tokens'].items():
        print(f"   {token:<40} x{count}")
    print(f"   {'KickNT command':<40} x{report['kick_command_present']}")
    print()
    print('[unusual-device manager strings]')
    for entry in report['manager_strings']:
        print(f"   {entry['offset']:>10}  {entry['text']}")
    print()
    print(f"manager strings naming a QR lifetime: x{report['qr_lifetime_exposed_by_manager']}")


if __name__ == '__main__':
    main()
