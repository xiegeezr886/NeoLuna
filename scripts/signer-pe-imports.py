import json
import os
from pathlib import Path
import sys

root = Path('data/signer-env').resolve()
sys.path.insert(0, str(root / 'tools/python'))
import pefile

binary_dir = root / 'tools/ucrt64/bin'
available = {p.name.lower(): p for p in binary_dir.glob('*')}
queue = ['qemu-system-x86_64.exe', 'qemu-img.exe']
seen, missing = set(), set()
while queue:
    name = queue.pop().lower()
    if name in seen:
        continue
    seen.add(name)
    if name not in available:
        missing.add(name)
        continue
    pe = pefile.PE(str(available[name]), fast_load=True)
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_IMPORT']])
    for entry in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', []):
        dep = entry.dll.decode('ascii').lower()
        if dep.startswith(('api-ms-', 'ext-ms-')) or (Path(os.environ['SystemRoot']) / 'System32' / dep).exists():
            continue
        queue.append(dep)
    pe.close()
(root / 'missing-dlls.json').write_text(json.dumps(sorted(missing)))
print(json.dumps({'checked': len(seen), 'missing': sorted(missing)}))
