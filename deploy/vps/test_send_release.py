"""Exercise the trusted sender with fake SSH and curl commands."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SENDER = Path(__file__).with_name("send-release")
STATUS = Path(__file__).with_name("staging-status")
COMMIT = "a" * 40
ID = "20260101-0001-" + COMMIT[:12]
OTHER = "20260101-0000-" + "b" * 12
NEWER = "20260101-0002-" + "b" * 12
KEY = "synthetic-private-key"
HOST = "staging.myteam7.com"
ADDRESS = Path(__file__).with_name("server-address").read_text().strip()

SSH = '''#!/usr/bin/env python3
import json, os, stat, sys
from pathlib import Path
args = sys.argv[1:]
state_path = Path(os.environ["FAKE_STATE"])
state = json.loads(state_path.read_text())
key = Path(args[args.index("-i") + 1])
assert stat.S_IMODE(key.stat().st_mode) == 0o600
assert key.read_text() == "synthetic-private-key\\n"
assert "STAGING_SSH_KEY" not in os.environ
assert "synthetic-private-key" not in args
for option in ("StrictHostKeyChecking=yes", "IdentityAgent=none", "ForwardAgent=no", "ClearAllForwardings=yes", "BatchMode=yes", "HostKeyAlgorithms=ssh-ed25519"):
    assert option in args
assert args[args.index("-l") + 1] == "deploy"
assert args[args.index("-p") + 1] == "2222"
host = os.environ.get("STAGING_SSH_HOST", "staging.myteam7.com")
assert args[-2] == host
state["fixed"] = [option for option in args if option.startswith(("HostName=", "HostKeyAlias="))]
command = args[-1]
state["calls"].append(command)
state["key_file"] = str(key)
if command == "status":
    print(f'Staging current: {state["current"]}; previous: {state["previous"]}.')
    print(f'Maintenance active: {state["maintenance"]}.')
    if state["maintenance"] == "yes":
        print(f'Maintenance release: {state["candidate"]}.')
        print(f'Maintenance operation: {state["operation"]}.')
    if state["pending"] != "none":
        print(f'Pending upload: {state["pending"]}.')
    print(f'Service active: {state["active"]}.')
elif command.startswith("upload "):
    import hashlib
    _, release, digest = command.split()
    assert hashlib.sha256(sys.stdin.buffer.read()).hexdigest() == digest
    if not state.get("upload_failed"):
        state["pending"] = release
elif command.startswith("deploy "):
    _, release = command.split()
    assert state["pending"] == release or state["candidate"] == release
    if not state.get("deploy_failed"):
        state.update(current=release, pending="none", maintenance="no", active="yes")
else:
    raise AssertionError(command)
state_path.write_text(json.dumps(state))
if command.startswith("upload ") and state.get("upload_failed") or command.startswith("deploy ") and state.get("deploy_failed"):
    sys.exit(1)
'''
CURL = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
state_path = Path(os.environ["FAKE_STATE"])
state = json.loads(state_path.read_text())
host = os.environ.get("STAGING_SSH_HOST", "staging.myteam7.com")
assert sys.argv[-1] == f"https://{host}/"
state["resolve"] = sys.argv[sys.argv.index("--resolve") + 1] if "--resolve" in sys.argv else None
assert "--location" not in sys.argv and "--user" not in sys.argv
state["calls"].append("curl")
state_path.write_text(json.dumps(state))
print(state.get("code", "401"), end="")
'''


class SenderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.release = self.base / "release"
        self.release.mkdir()
        self.archive = self.release / f"{ID}.tar.gz"
        self.archive.write_bytes(b"synthetic archive")
        self.digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.checksum = self.release / f"{ID}.sha256"
        self.checksum.write_text(f"{self.digest}  {ID}.tar.gz\n")
        self.manifest = self.release / "RELEASE.json"
        self.manifest.write_text(json.dumps({"id": ID, "commit": COMMIT}))
        self.known_hosts = self.base / "known_hosts"
        self.known_hosts.write_text("localhost ssh-ed25519 synthetic-host-key\n")
        for name, script in (("ssh", SSH), ("curl", CURL)):
            path = self.base / name
            path.write_text(script)
            path.chmod(0o700)
        self.state = self.base / "state.json"
        self.env = {"PATH": f"{self.base}:{os.environ['PATH']}", "FAKE_STATE": str(self.state),
                    "STAGING_SSH_KEY": KEY, "STAGING_SSH_HOST": "localhost", "STAGING_SSH_PORT": "2222",
                    "STAGING_KNOWN_HOSTS": str(self.known_hosts), "TMPDIR": str(self.base)}
        self.set_state()

    def set_state(self, **changes):
        self.state.write_text(json.dumps(dict({"current": OTHER, "previous": "none", "candidate": "none",
                                             "pending": "none", "maintenance": "no", "operation": "none",
                                             "active": "yes", "calls": []}, **changes)))

    def send(self, commit=COMMIT, success=True):
        result = subprocess.run([SENDER, self.release, commit], env=self.env, text=True, capture_output=True, timeout=10)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode == 0, success, output)
        self.assertNotIn(KEY, output)
        state = json.loads(self.state.read_text())
        if "key_file" in state:
            self.assertFalse(Path(state["key_file"]).exists())
        return state["calls"], output

    def test_normal_deploy(self):
        calls, _ = self.send()
        self.assertEqual(calls, ["status", f"upload {ID} {self.digest}", f"deploy {ID}", "status", "curl"])

    def test_fixed_address_only_for_the_real_host(self):
        self.send()
        state = json.loads(self.state.read_text())
        self.assertEqual((state["fixed"], state["resolve"]), ([], None))
        del self.env["STAGING_SSH_HOST"]
        self.set_state()
        self.test_normal_deploy()
        state = json.loads(self.state.read_text())
        self.assertEqual(state["fixed"], [f"HostName={ADDRESS}", f"HostKeyAlias={HOST}"])
        self.assertEqual(state["resolve"], f"{HOST}:443:{ADDRESS}")

    def test_invalid_address_before_ssh(self):
        folder = self.base / "scripts"
        folder.mkdir()
        for name in ("send-release", "staging-ssh.sh"):
            shutil.copy(SENDER.with_name(name), folder)
        del self.env["STAGING_SSH_HOST"]
        for address in (None, "", "example.com", "192.0.2.1 -oProxyCommand=x", "192.0.2.1\n192.0.2.2"):
            with self.subTest(address=address):
                if address is not None:
                    (folder / "server-address").write_text(address)
                result = subprocess.run([folder / "send-release", self.release, COMMIT], env=self.env, text=True,
                                        capture_output=True, timeout=10)
                self.assertEqual(result.returncode, 1)
                self.assertIn("erver address", result.stderr)
                self.assertEqual(json.loads(self.state.read_text())["calls"], [])

    def test_release_output_only_after_confirmation(self):
        output = self.base / "github-output"
        self.env["GITHUB_OUTPUT"] = str(output)
        self.set_state(code="200")
        self.send(success=False)
        self.assertFalse(output.exists())
        self.set_state(current=ID)
        self.send()
        self.assertEqual(output.read_text(), f"release={ID}\n")

    def test_read_only_status(self):
        self.set_state(current=ID, maintenance="yes", candidate=ID, operation="deploy", active="no")
        result = subprocess.run([STATUS], env=self.env, text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, f"{ID}\nyes\nno\n")
        self.assertNotIn(KEY, result.stdout + result.stderr)
        state = json.loads(self.state.read_text())
        self.assertEqual(state["calls"], ["status"])
        self.assertFalse(Path(state["key_file"]).exists())

    def test_same_id_active_and_pending(self):
        self.set_state(current=ID)
        self.assertEqual(self.send()[0], ["status", "curl"])
        self.set_state(pending=ID)
        self.assertEqual(self.send()[0], ["status", f"deploy {ID}", "status", "curl"])

    def test_interrupted_upload(self):
        self.set_state(upload_failed=True)
        self.assertEqual(self.send(success=False)[0], ["status", f"upload {ID} {self.digest}"])
        self.set_state()
        self.test_normal_deploy()

    def test_other_pending_and_recorded_release(self):
        for changes in ({"pending": OTHER}, {"current": ID, "active": "no"}, {"previous": ID}):
            with self.subTest(changes=changes):
                self.set_state(**changes)
                self.assertEqual(self.send(success=False)[0], ["status"])

    def test_load_maintenance_stops_before_upload(self):
        self.set_state(maintenance="yes", operation="load-data", candidate=OTHER, active="no")
        calls, output = self.send(success=False)
        self.assertEqual(calls, ["status"])
        self.assertIn("Staging data load maintenance is active", output)

    def test_maintenance(self):
        for changes in ({"operation": "seed", "candidate": ID}, {"operation": "reset"},
                        {"operation": "deploy", "candidate": NEWER}):
            with self.subTest(changes=changes):
                self.set_state(maintenance="yes", active="no", **changes)
                self.assertEqual(self.send(success=False)[0], ["status"])
        self.set_state(maintenance="yes", operation="deploy", candidate=ID, active="no")
        self.assertEqual(self.send()[0], ["status", f"deploy {ID}", "status", "curl"])
        self.set_state(maintenance="yes", operation="deploy", candidate=OTHER, active="no")
        self.test_normal_deploy()
        self.set_state(maintenance="yes", operation="deploy", candidate=OTHER, pending=OTHER, active="no")
        self.test_normal_deploy()
        self.set_state(maintenance="yes", operation="deploy", candidate=ID, pending=ID, active="no")
        self.assertEqual(self.send()[0], ["status", f"deploy {ID}", "status", "curl"])
        self.set_state(maintenance="yes", operation="deploy", candidate=OTHER, pending=NEWER, active="no")
        self.assertEqual(self.send(success=False)[0], ["status"])
        self.set_state(maintenance="yes", operation="deploy", candidate="none", active="no")
        self.test_normal_deploy()

    def test_failure_checks_status_and_public_auth(self):
        self.set_state(deploy_failed=True)
        calls, output = self.send(success=False)
        self.assertEqual(calls, ["status", f"upload {ID} {self.digest}", f"deploy {ID}", "status"])
        self.assertIn("Pending upload:", output)
        self.set_state(code="200")
        self.assertEqual(self.send(success=False)[0][-1], "curl")
        self.set_state(code="302")
        self.assertEqual(self.send(success=False)[0][-1], "curl")

    def test_invalid_inputs_before_ssh(self):
        for commit in ("invalid", "b" * 40, COMMIT[:12] + "b" * 28):
            self.assertEqual(self.send(commit, success=False)[0], [])
        self.checksum.write_text(f"{'0' * 64}  {ID}.tar.gz\n")
        self.assertEqual(self.send(success=False)[0], [])
        self.checksum.write_text(f"{self.digest}  {ID}.tar.gz\n")
        self.archive.write_bytes(b"modified")
        self.assertEqual(self.send(success=False)[0], [])
        self.archive.write_bytes(b"synthetic archive")
        extra = self.release / ".extra"
        extra.touch()
        self.assertEqual(self.send(success=False)[0], [])
        extra.unlink()
        self.manifest.unlink()
        self.manifest.symlink_to(self.checksum)
        self.assertEqual(self.send(success=False)[0], [])
        self.manifest.unlink()
        self.manifest.mkdir()
        self.assertEqual(self.send(success=False)[0], [])

    def test_placeholder_host_key(self):
        self.known_hosts.write_text("localhost ssh-ed25519 STAGING_HOST_KEY\n")
        self.assertEqual(self.send(success=False)[0], [])


if __name__ == "__main__":
    unittest.main()
