# SPDX-License-Identifier: AGPL-3.0-only
"""Bounded readiness check. Never prints credentials or HTTP response bodies."""
import argparse
import http.client
import json
from pathlib import Path
import re
import time
from server import manifest_profile


def wait_for_ready(token, version, module_sha256, timeout=30, port=8080):
    if not re.fullmatch(r'[0-9a-f]{64}', token):
        raise ValueError('Invalid signer token file')
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=min(1, max(0.01, deadline - time.monotonic())))
        try:
            connection.request('GET', '/health', headers={'Authorization': 'Bearer ' + token})
            response = connection.getresponse()
            data = json.loads(response.read(4097))
            if response.status == 200 and isinstance(data, dict) and data.get('ready') is True \
                    and data.get('version') == version and data.get('module_sha256') == module_sha256:
                return
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(min(0.2, max(0, deadline - time.monotonic())))
    raise TimeoutError('Signer did not pass the authenticated readiness check')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--directory', type=Path, default=Path('.'))
    args = parser.parse_args()
    try:
        version, expected = manifest_profile(args.directory)
        wait_for_ready(args.token_file.read_text().strip(), version, expected['module'])
    except (OSError, ValueError, TimeoutError):
        raise SystemExit('SIGNER_NOT_READY: inspect the service status; no login has been attempted')
    print(f'SIGNER_READY: authenticated health and pinned module identity verified ({version})')
