# SPDX-License-Identifier: MPL-2.0
"""Production Swift USB framing/HTTP against the actual Manager phone API."""
import base64
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

manager = Path(os.environ['NBT_MANAGER_DIR']).resolve()
sys.path.insert(0, str(manager / 'tests'))
from phone_client import SoftwarePhone  # noqa: E402

with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary) / 'managed'
    for part in ('state/manager', 'trust/apps', 'apps', 'data'):
        (root / part).mkdir(parents=True, mode=0o700, exist_ok=True)
    for path in [root, *root.rglob('*')]:
        path.chmod(0o700)
    control, child = socket.socketpair()
    raw, stream = socket.socketpair()
    replacement, next_stream = socket.socketpair()
    worker = subprocess.Popen([manager / 'build/phone-usb-probe', root,
        str(child.fileno()), str(stream.fileno()), str(next_stream.fileno())],
        pass_fds=[child.fileno(), stream.fileno(), next_stream.fileno()], stderr=subprocess.PIPE)
    child.close(); stream.close(); next_stream.close()
    control.settimeout(5)
    commands = control.makefile('rb')
    phone = subprocess.Popen([sys.argv[1], str(raw.fileno())], pass_fds=[raw.fileno()],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    def command(text):
        control.sendall(text.encode() + b'\n')
        return commands.readline().decode().strip()
    def http(host, method, route, body=b'', headers=None):
        assert host == target
        phone.stdin.write(json.dumps(dict(method=method, route=route,
            body=base64.b64encode(body).decode(), headers={key: value for key, value in (headers or {}).items() if key.startswith("X-NBT-")})) + '\n')
        phone.stdin.flush()
        reply = json.loads(phone.stdout.readline())
        return reply['status'], base64.b64decode(reply['body']), {'X-NBT-Nonce': reply['nonce']}
    try:
        target = phone.stdout.readline().strip()
        assert target == 'usb:0123456789abcdef0123456789abcdef:worker', target
        signer = SoftwarePhone(temporary)
        signer.domain = 'NBT-REQ-USB-1'
        signer.http = http
        assert command('PHONE OPEN USB') == 'OK'
        assert signer.pair_request(target) == (202, b'PAIR\tpending\tusb\n')
        pending = command('PHONE STATUS').split('\t')
        assert pending[1] == 'pair' and pending[4] == 'usb', pending
        assert signer.request(target, 'GET', '/v1/apps')[0] == 403
        assert command('PHONE YES ' + pending[2]) == 'OK paired'
        assert signer.request(target, 'GET', '/v1/status')[0] == 200
        for _ in range(3):
            assert signer.request(target, 'GET', '/v1/apps') == (200, b'APPS\t0\n')
        assert signer.request(target, 'GET', '/v1/apps', bad_signature=True)[0] == 403
        assert command('FORGET ' + signer.id) == 'OK'
        assert signer.request(target, 'GET', '/v1/apps')[0] == 403
        print('Swift USB / real Manager pairing, approvals and signatures: OK')
    finally:
        phone.stdin.close()
        try:
            phone.wait(timeout=5)
        except subprocess.TimeoutExpired:
            phone.kill(); phone.wait()
        command('QUIT')
        worker.wait(timeout=5)
        raw.close(); replacement.close(); commands.close(); control.close()
        errors = phone.stderr.read() + worker.stderr.read().decode()
        assert phone.returncode == worker.returncode == 0, errors
