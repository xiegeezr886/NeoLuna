# SPDX-License-Identifier: AGPL-3.0-only
"""Loopback signer for one pinned Linux QQ module. Never logs request bytes."""
import argparse
import ctypes
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import re
import socket
import signal

# One entry per supported official client build. The entry point offset is a
# property of the build, so it is pinned here together with the module hash;
# nothing about the signature path is discovered at runtime.
PROFILES = {
    '3.2.19-39038': {
        'offset': '0x5ADE220',
        'module': '129a5f92575a3ca86e00e03359df48abb40357234f67813bf5cfb1113022068b',
        'dependencies': {'libbugly.so': 'b4c78ae60326e7c68b9f026d5c43a8db1ad19ab4069a11a3468a498b9ee8599d',
                         'libcrbase.so': '5c4ef5b297291301eb40c4ae48d31083830132b146bac3c21a68e080ec71fc8e'},
    },
    '3.2.35-54395': {
        'offset': '0x6856284',
        'module': 'dc5209e20002735e31a20c9cded0a807d1db4779277dec66c9221ea28a870328',
        'dependencies': {'libbugly.so': 'b4c78ae60326e7c68b9f026d5c43a8db1ad19ab4069a11a3468a498b9ee8599d',
                         'libcrbase.so': '5c4ef5b297291301eb40c4ae48d31083830132b146bac3c21a68e080ec71fc8e'},
    },
}
DEFAULT_VERSION = '3.2.19-39038'
# Compatibility exports: the default profile is what an unversioned tool means.
VERSION = DEFAULT_VERSION
MODULE_SHA256 = PROFILES[DEFAULT_VERSION]['module']
DEPENDENCIES = PROFILES[DEFAULT_VERSION]['dependencies']
MAX_BODY = 2 * 1048576 + 4096


def parse_request(payload):
    value = json.loads(payload)
    if not isinstance(value, dict) or set(value) != {'cmd', 'seq', 'src'}:
        raise ValueError('invalid fields')
    if not isinstance(value['cmd'], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,256}', value['cmd']):
        raise ValueError('invalid command')
    if type(value['seq']) is not int or not -(2**31) <= value['seq'] < 2**31:
        raise ValueError('invalid sequence')
    if not isinstance(value['src'], str) or len(value['src']) > 2 * 1048576 or len(value['src']) % 2 or not re.fullmatch(r'[0-9a-fA-F]*', value['src']):
        raise ValueError('invalid body')
    return value['cmd'].encode('ascii'), value['seq'], bytes.fromhex(value['src'])


def profile(version):
    if version not in PROFILES:
        raise ValueError('Unsupported signer profile; add the build before deploying it')
    return PROFILES[version]


def manifest_profile(directory):
    """Select the pinned profile from the manifest, never from the module bytes."""
    version = json.loads((Path(directory) / 'module.json').read_text()).get('version')
    return version, profile(version)


class NativeSigner:
    def __init__(self, directory, version=None):
        expected = profile(version) if version else manifest_profile(directory)[1]
        version = version or next(key for key, value in PROFILES.items() if value is expected)
        self.version = version
        manifest = json.loads((directory / 'module.json').read_text())
        if manifest.get('version') != version or manifest.get('offset') != expected['offset']:
            raise ValueError('Unrecognized module profile')
        module = directory / 'wrapper.node'
        self.module_sha256 = hashlib.sha256(module.read_bytes()).hexdigest()
        if self.module_sha256 != expected['module'] or manifest.get('sha256') != expected['module']:
            raise ValueError('Module hash mismatch')
        if manifest.get('dependencies') != expected['dependencies'] or any(
                hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest
                for name, digest in expected['dependencies'].items()):
            raise ValueError('Module dependency hash mismatch')
        self.offset = int(expected['offset'], 16)
        self.lib = ctypes.CDLL(str(directory / 'libneoluna-sign.so'), mode=ctypes.RTLD_GLOBAL)
        self.lib.neoluna_init.argtypes = [ctypes.c_char_p, ctypes.c_ulonglong]
        self.lib.neoluna_init.restype = ctypes.c_int
        self.lib.neoluna_sign.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
        self.lib.neoluna_sign.restype = ctypes.c_int
        result = self.lib.neoluna_init(str(module).encode(), self.offset)
        if result:
            self.lib.neoluna_error.restype = ctypes.c_char_p
            detail = self.lib.neoluna_error().decode('utf8', errors='replace')
            raise RuntimeError(f'Module initialization failed: {result}; {detail}')

    def sign(self, command, seq, body):
        packet = ctypes.create_string_buffer(body)
        result = (ctypes.c_ubyte * 0x300)()
        signal.alarm(4)
        try:
            if self.lib.neoluna_sign(command, packet, len(body), seq, result):
                raise ValueError('Signature unavailable for this request')
        finally:
            signal.alarm(0)
        return {name: bytes(result[offset:offset + result[offset + 0xff]]).hex()
                for name, offset in [('token', 0), ('extra', 0x100), ('sign', 0x200)]}


def make_handler(signer, token):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'NeoLunaSigner/1'
        sys_version = ''
        protocol_version = 'HTTP/1.0'

        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, *_):
            pass

        def respond(self, code, data):
            body = json.dumps(data, separators=(',', ':')).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def authenticated(self):
            supplied = self.headers.get('Authorization', '').encode()
            return hmac.compare_digest(supplied, b'Bearer ' + token)

        def do_GET(self):
            if not self.authenticated():
                return self.respond(401, {'error': 'UNAUTHORIZED'})
            if self.path != '/health':
                return self.respond(404, {'error': 'NOT_FOUND'})
            self.respond(200, {'ready': True, 'version': signer.version, 'module_sha256': signer.module_sha256,
                               'signature_validity': 'NOT_VERIFIED_WITH_QQ'})

        def do_POST(self):
            if not self.authenticated():
                return self.respond(401, {'error': 'UNAUTHORIZED'})
            if self.path != '/':
                return self.respond(404, {'error': 'NOT_FOUND'})
            try:
                if self.headers.get('Transfer-Encoding') or self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                    raise ValueError()
                lengths = self.headers.get_all('Content-Length', [])
                if len(lengths) != 1 or not lengths[0].isdigit() or not 1 <= int(lengths[0]) <= MAX_BODY:
                    raise ValueError()
                payload = self.rfile.read(int(lengths[0]))
                if len(payload) != int(lengths[0]):
                    raise ValueError()
                command, seq, body = parse_request(payload)
                value = signer.sign(command, seq, body)
            except (ValueError, UnicodeError, socket.timeout):
                return self.respond(400, {'error': 'SIGNING_REQUEST_REJECTED'})
            self.respond(200, {'version': signer.version, 'value': value})

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--token-file', type=Path, required=True)
    parser.add_argument('--version', default=None,
                        help='pin a supported build; omit to use the version declared by module.json')
    args = parser.parse_args()
    token = args.token_file.read_bytes().strip()
    if not re.fullmatch(rb'[0-9a-f]{64}', token):
        raise ValueError('Invalid signer token file')
    signer = NativeSigner(args.directory.resolve(), args.version)
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    server = HTTPServer(('127.0.0.1', 8080), make_handler(signer, token))
    print(json.dumps({'event': 'signer_ready', 'version': signer.version}), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
