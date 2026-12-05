"""Extract the SSO command lists the official signer engine builds for itself.

Round-4 static analysis found that the official Linux client's wrapper.node
constructs command-name lists inside the signing engine, next to the signature
entry (research/2026-12-05/phase4/第四轮静态分析.md, section 1.1). Their head is
the trpc.o3.* group and their order follows Acidify's Linux whitelist, so they
are read as the engine's own "which commands carry a signature" sets. That
reading is an inference: the code that consults the lists was not traced.

    python scripts/extract-engine-sign-list.py --module <wrapper.node> --check
    python scripts/extract-engine-sign-list.py --module <wrapper.node> --output src/backends/official-sign-list.json

The scan windows are virtual addresses in one exact build, so the module hash is
pinned and any other file is refused. Needs objdump and readelf (binutils). The
module is only read as bytes for hashing and disassembly; it is never loaded.

Exit codes: 0 ok, 1 mismatch or uncovered policy command, 2 bad input.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent
POLICY = ROOT / 'src/backends/signing-policy.json'
DEFAULT_OUTPUT = ROOT / 'src/backends/official-sign-list.json'

PROTOCOL_VERSION = '3.2.35-54395'
MODULE_SHA256 = 'dc5209e20002735e31a20c9cded0a807d1db4779277dec66c9221ea28a870328'
# (list, first va, end va) of the engine code that constructs each list copy:
# list A is built twice, list B twice with one entry differing between copies.
WINDOWS = [('A', 0x351FB00, 0x3525000), ('A', 0x6671600, 0x6678000),
           ('B', 0x685A500, 0x685E800), ('B', 0x685F880, 0x6865000)]
# A reference is a string head (preceded by NUL) that reads as an SSO command.
COMMAND = re.compile(r'^(trpc\.[A-Za-z0-9_.]+|[A-Za-z0-9_]*Svc[A-Za-z0-9_.]*|wtlogin[A-Za-z0-9_.]*'
                     r'|QQConnectLogin\.[A-Za-z_]+|ConnAuthSvr\.[A-Za-z0-9_.]+'
                     r'|[A-Za-z0-9_]+\.[A-Za-z0-9_][A-Za-z0-9_.]*)$')
# Source file names are the only other dotted strings in these windows.
SOURCE_FILE = re.compile(r'\.(?:cc|cpp|h|hpp|c|so|node|json)$')
# The engine emits unrelated code between list segments; a larger gap ends one.
GAP = 0x200
MAX_NAME = 120


def sections(module):
    text = subprocess.run(['readelf', '-SW', str(module)], capture_output=True, text=True, check=True).stdout
    rows = []
    for line in text.splitlines():
        m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)', line)
        if m:
            rows.append((int(m.group(3), 16), int(m.group(4), 16), int(m.group(5), 16)))
    if not rows:
        raise SystemExit('readelf returned no section table')
    return rows


def to_offset(rows, va):
    for addr, off, size in rows:
        if addr <= va < addr + size:
            return off + (va - addr)
    return None


def scan(module, data, rows, start, end):
    disasm = subprocess.run(['objdump', '-d', '--no-show-raw-insn', f'--start-address={start:#x}',
                             f'--stop-address={end:#x}', '-M', 'intel', str(module)],
                            capture_output=True, text=True, check=True).stdout
    sites = []
    for line in disasm.splitlines():
        m = re.match(r'\s*([0-9a-f]+):\s+(?:lea|movups|movaps)\s.*#\s+([0-9a-f]+)', line)
        if not m:
            continue
        site, target = int(m.group(1), 16), int(m.group(2), 16)
        offset = to_offset(rows, target)
        # NOBITS sections (such as .bss) map past the end of the file.
        if offset is None or offset == 0 or offset >= len(data) or data[offset - 1] != 0:
            continue
        stop = data.find(b'\x00', offset, offset + MAX_NAME)
        name = data[offset:stop if stop != -1 else offset + MAX_NAME].decode('latin-1')
        if COMMAND.match(name) and not SOURCE_FILE.search(name):
            sites.append((site, name))
    if not sites:
        raise SystemExit(f'no command list found in {start:#x}-{end:#x}')
    return sites


def extract(module):
    data = Path(module).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != MODULE_SHA256:
        raise SystemExit(f'{module} is not the pinned build: sha256 {digest[:16]}... != {MODULE_SHA256[:16]}...')
    rows = sections(module)
    lists = {}
    for list_id, start, end in WINDOWS:
        sites = scan(module, data, rows, start, end)
        blocks = 1
        for (previous, _), (site, _) in zip(sites, sites[1:]):
            if site - previous > GAP:
                blocks += 1
        names = list(dict.fromkeys(name for _, name in sites))
        lists.setdefault(list_id, []).append({'start': f'{sites[0][0]:#x}', 'end': f'{sites[-1][0]:#x}',
                                              'blocks': blocks, 'commandCount': len(names), 'commands': names})
    signed = sorted({name for copies in lists.values() for copy in copies for name in copy['commands']})
    policy = json.loads(POLICY.read_text(encoding='utf-8'))
    missing = sorted(command for command in policy['linux'] if command not in signed)
    return {'schemaVersion': 1, 'protocolVersion': PROTOCOL_VERSION, 'moduleSha256': digest,
            'basis': 'OFFICIAL_ENGINE_COMMAND_LIST', 'liveVerified': False,
            'note': ('Command lists constructed by the signing engine of the official Linux client, read as the set '
                     'of commands it signs. Static evidence only: in this build the lists are built into a '
                     'std::unordered_set<std::string> that is never queried, and the module performs string-key '
                     'membership tests only at two std::set<std::string>::find sites (0x6ea33a0, 0x6eb9054), so the '
                     'consumer is not located. Nothing here was observed on a live session.'),
            'lists': [{'id': list_id, 'copies': copies} for list_id, copies in sorted(lists.items())],
            'signed': signed,
            'policyCoverage': {'platform': 'linux', 'required': len(policy['linux']),
                               'covered': len(policy['linux']) - len(missing), 'missing': missing}}


def same(report, pinned):
    copies = lambda value: [[copy['commands'] for copy in lst['copies']] for lst in value['lists']]
    return (report['moduleSha256'] == pinned.get('moduleSha256') and report['protocolVersion'] == pinned.get('protocolVersion')
            and report['signed'] == pinned.get('signed') and copies(report) == copies(pinned))


def summary(report, module):
    print(f"module            {module.name}  sha256 {report['moduleSha256'][:16]}...")
    for lst in report['lists']:
        for copy in lst['copies']:
            print(f"list {lst['id']}           {copy['commandCount']} commands  {copy['start']}-{copy['end']}  blocks {copy['blocks']}")
    print(f"signed (union)    {len(report['signed'])}")
    coverage = report['policyCoverage']
    print(f"linux policy      {coverage['covered']}/{coverage['required']} required commands covered")
    for name in coverage['missing']:
        print('   not in any official list:', name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--module', type=Path, required=True)
    parser.add_argument('--output', type=Path, help='write the list; an existing file is never overwritten')
    parser.add_argument('--check', action='store_true',
                        help=f'compare the module with the pinned list (default {DEFAULT_OUTPUT.name}; --output selects another file)')
    parser.add_argument('--json', action='store_true', help='print the full report instead of a summary')
    args = parser.parse_args()
    if not args.module.is_file():
        raise SystemExit(f'{args.module} does not exist')
    report = extract(args.module)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        summary(report, args.module)
    failed = bool(report['policyCoverage']['missing'])
    if failed:
        print('UNCOVERED: pinned required-signature commands are absent from every official list')
    target = args.output or DEFAULT_OUTPUT
    if args.check:
        if not target.is_file():
            raise SystemExit(f'{target} does not exist')
        if not same(report, json.loads(target.read_text(encoding='utf-8'))):
            print(f'MISMATCH: {target} does not describe this module')
            return 1
        print(f'check             {target.name} matches this module')
    elif args.output:
        # The list is evidence for one exact build: never replace it silently.
        try:
            with args.output.open('x', encoding='utf-8', newline='\n') as handle:
                handle.write(json.dumps(report, indent=2, ensure_ascii=False) + '\n')
        except FileExistsError:
            raise SystemExit(f'{args.output} already exists; the list is never overwritten')
        print(f'written           {target}')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
