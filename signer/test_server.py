import ctypes
import http.client
from http.server import HTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from server import make_handler, parse_request, NativeSigner, VERSION, MAX_BODY, MODULE_SHA256, PROFILES, manifest_profile
from check_ready import wait_for_ready


class StubSigner:
    module_sha256 = 'a' * 64
    version = VERSION
    def __init__(self):
        self.calls = []
    def sign(self, *args):
        self.calls.append(args)
        return {'sign': 'aa', 'token': '', 'extra': ''}


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.signer = StubSigner()
        self.server = HTTPServer(('127.0.0.1', 0), make_handler(self.signer, b'test-secret'))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
    def request(self, method, path, body=None, authorized=True, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=2)
        h = {'Content-Type': 'application/json'}
        if authorized:
            h['Authorization'] = 'Bearer test-secret'
        h.update(headers or {})
        conn.request(method, path, body, h)
        response = conn.getresponse()
        result = response.status, json.loads(response.read())
        conn.close()
        return result
    def test_auth_before_signing(self):
        self.assertEqual(self.request('POST', '/', b'{}', authorized=False)[0], 401)
        self.assertEqual(self.request('GET', '/health', authorized=False)[0], 401)
        self.assertEqual(self.signer.calls, [])
    def test_contract_and_exact_bytes(self):
        code, body = self.request('POST', '/', json.dumps({'cmd': 'wtlogin.trans_emp', 'seq': -1, 'src': '0001fF'}))
        self.assertEqual(code, 200)
        self.assertEqual(body, {'version': VERSION, 'value': {'sign': 'aa', 'token': '', 'extra': ''}})
        self.assertEqual(self.signer.calls, [(b'wtlogin.trans_emp', -1, b'\0\x01\xff')])
    def test_health_is_not_signature_validation(self):
        code, body = self.request('GET', '/health')
        self.assertEqual(code, 200)
        self.assertEqual(body['signature_validity'], 'NOT_VERIFIED_WITH_QQ')
        self.assertEqual(self.signer.calls, [])
    def test_invalid_inputs_never_reach_native(self):
        inputs = [None, [], {}, {'cmd': 'a\0b', 'seq': 1, 'src': ''},
                  {'cmd': 'a', 'seq': True, 'src': ''}, {'cmd': 'a', 'seq': 2**31, 'src': ''},
                  {'cmd': 'a', 'seq': 1, 'src': 'a'}, {'cmd': 'a', 'seq': 1, 'src': 'gg'},
                  {'cmd': 'a', 'seq': 1, 'src': '', 'url': 'ignored'}]
        for value in inputs:
            self.assertEqual(self.request('POST', '/', json.dumps(value))[0], 400)
        self.assertEqual(self.signer.calls, [])
    def test_oversize_headers_rejected_before_read(self):
        self.assertEqual(self.request('POST', '/', headers={'Content-Length': str(MAX_BODY + 1)})[0], 400)
        self.assertEqual(self.signer.calls, [])
    def test_unknown_endpoint_rejected(self):
        self.assertEqual(self.request('POST', '/sign', '{}')[0], 404)
        self.assertEqual(self.request('GET', '/')[0], 404)

    def test_readiness_rejects_wrong_module_identity(self):
        self.server.RequestHandlerClass = make_handler(self.signer, b'a' * 64)
        with self.assertRaises(TimeoutError):
            wait_for_ready('a' * 64, VERSION, MODULE_SHA256, timeout=0.1, port=self.server.server_port)

    def test_readiness_requires_correct_token_and_module(self):
        self.signer.module_sha256 = MODULE_SHA256
        self.server.RequestHandlerClass = make_handler(self.signer, b'a' * 64)
        with self.assertRaises(TimeoutError):
            wait_for_ready('b' * 64, VERSION, MODULE_SHA256, timeout=0.1, port=self.server.server_port)
        wait_for_ready('a' * 64, VERSION, MODULE_SHA256, timeout=1, port=self.server.server_port)


class NativeTests(unittest.TestCase):
    def test_mismatched_hash_prevents_loading(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'wrapper.node').write_bytes(b'not the official module')
            (root / 'module.json').write_text(json.dumps({'version': VERSION, 'offset': '0x5ADE220', 'sha256': '0' * 64}))
            with patch.object(ctypes, 'CDLL') as loader:
                with self.assertRaisesRegex(ValueError, 'hash mismatch'):
                    NativeSigner(root)
                loader.assert_not_called()

    def test_manifest_selects_a_pinned_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for version, expected in PROFILES.items():
                (root / 'module.json').write_text(json.dumps({'version': version, 'offset': expected['offset']}))
                selected, profile = manifest_profile(root)
                self.assertEqual(selected, version)
                self.assertIs(profile, expected)

    def test_unknown_manifest_version_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'module.json').write_text(json.dumps({'version': '9.9.9-00001', 'offset': '0x0'}))
            with self.assertRaisesRegex(ValueError, 'Unsupported signer profile'):
                NativeSigner(root)


if __name__ == '__main__':
    unittest.main()
