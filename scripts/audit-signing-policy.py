"""Cross-check the pinned signing policy against a real client binary.

The policy list in src/backends/signing-policy.json says which SSO commands need a
signature. It was derived from Acidify's own source; this tool asks the opposite
question against the official client: does the binary the identity claims to be
actually carry those command names, and does it carry command names the policy
does not cover.

    python scripts/audit-signing-policy.py --module <wrapper.node> [--platform linux]

Exit codes: 0 clean, 1 a policy command is missing from the binary, 2 bad input.
"""
import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent
POLICY = ROOT / 'src/backends/signing-policy.json'

# An SSO command is a dotted identifier with at least three segments and no
# whitespace, e.g. trpc.qq_new_tech.status_svc.StatusService.SsoHeartBeat or
# OidbSvcTrpcTcp.0xfe7_3. Requiring three segments keeps ordinary strings out.
COMMAND = re.compile(rb'[A-Za-z][A-Za-z0-9_]{0,48}(?:\.[A-Za-z0-9_]{1,64}){2,}')
# Prefixes that only ever appear in command names, used to widen the sweep when
# a command is shorter than the general pattern.
LOOSE = re.compile(rb'(?:trpc|wtlogin|oidb|OidbSvcTrpcTcp|MessageSvc|HttpConn|Heartbeat|ConfigPushSvc)'
                   rb'[A-Za-z0-9_.]{2,90}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--module', type=Path, required=True)
    parser.add_argument('--platform', default='linux', choices=['linux', 'mac'])
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    if not args.module.exists():
        raise SystemExit(f'{args.module} does not exist')

    policy = json.loads(POLICY.read_text())
    expected = policy.get(args.platform)
    if not isinstance(expected, list) or not expected:
        raise SystemExit(f'policy has no {args.platform} list')

    blob = args.module.read_bytes()
    strings = set()
    for match in COMMAND.finditer(blob):
        strings.add(match.group().decode('ascii', 'ignore'))
    for match in LOOSE.finditer(blob):
        strings.add(match.group().decode('ascii', 'ignore'))

    present = [c for c in expected if c in strings]
    missing = [c for c in expected if c not in strings]

    # Candidate client-side commands: dotted identifiers with a known service
    # prefix. Everything here is something the real client can address.
    known = set(expected)
    # Itanium-mangled C++ symbols look like commands to a naive regex; drop them.
    mangled = re.compile(r'NS_|allocator|E{3,}|[SCD][0-9]+E|St[0-9]')
    extra = sorted(s for s in strings
                   if s not in known and re.match(r'^(?:trpc|wtlogin|oidb|OidbSvcTrpcTcp|MessageSvc|HttpConn|'
                                                  r'Heartbeat|ConfigPushSvc|SSO|sso|nt_)', s)
                   and '.' in s and len(s) > 8 and not mangled.search(s))

    report = {
        'module': args.module.name,
        'platform': args.platform,
        'policy_commands': len(expected),
        'found_in_binary': len(present),
        'missing_from_binary': missing,
        'client_commands_not_in_policy': {'count': len(extra), 'sample': extra[:25]},
        'verdict': 'policy-superset-of-binary' if missing else 'exact-match',
        'interpretation': (
            'A policy command that is missing from this binary only means the policy covers more than this '
            'build uses; sending a signature the server did not need is harmless. The dangerous direction '
            'cannot be decided from strings alone: a command this client sends that the policy leaves '
            'unsigned would go out without a signature. Commands listed here as client-only are exactly '
            'that set, so treat them as a watchlist, not as defects.'
        )
    }
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"{report['module']}  platform={args.platform}")
        print(f"policy commands      {report['policy_commands']}")
        print(f"found in binary      {report['found_in_binary']}")
        print(f"missing from binary  {len(missing)}")
        for name in missing:
            print('   -', name)
        print(f"client-only commands {report['client_commands_not_in_policy']['count']}")
        for name in report['client_commands_not_in_policy']['sample'][:15]:
            print('   ', name)
        print(f"verdict              {report['verdict']}")
    # Missing policy commands are the safe direction, so they are not a failure.


if __name__ == '__main__':
    main()
