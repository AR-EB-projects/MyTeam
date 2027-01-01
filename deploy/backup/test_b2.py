import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from urllib.parse import parse_qs, unquote, urlsplit
from unittest.mock import patch

import b2

SECRET = "K005synthetic/never+print"
TOKEN = "token-never-print"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, body, status=200):
        self.send_response(status)
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def do_GET(self):
        server = self.server
        server.requests.append((self.path, self.headers["Authorization"]))
        if self.path == b2.API + "authorize_account":
            key_id = base64.b64decode(self.headers["Authorization"].split()[1]).decode().split(":")[0]
            allowed = server.allowed
            if key_id in server.keys:
                key = server.keys[key_id]
                allowed = {"capabilities": key["capabilities"], "namePrefix": None,
                           "buckets": [{"id": value} for value in key["bucketIds"]]}
            storage = {"apiUrl": server.base, "downloadUrl": server.base, "allowed": allowed}
            self.reply({"accountId": "account", "authorizationToken": TOKEN,
                        "apiInfo": {"storageApi": storage}}, server.auth_status)
        else:
            file_id = parse_qs(urlsplit(self.path).query).get("fileId", [""])[0]
            data = server.contents.get(file_id, server.data)
            digest = hashlib.sha1(data).hexdigest() if file_id in server.contents else server.digest
            self.send_response(200)
            self.send_header("Content-Length", str(len(data) + server.extra))
            self.send_header("X-Bz-Content-Sha1", digest)
            self.end_headers()
            self.wfile.write(data)

    def do_POST(self):
        server = self.server
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path.startswith("/upload"):
            server.uploads.append((self.path, self.headers, body))
            if server.errors:
                self.reply(SECRET, server.errors.pop(0))
                return
            data = {"bucketId": server.bucket, "fileName": unquote(self.headers["X-Bz-File-Name"]),
                    "contentLength": len(body), "contentSha1": hashlib.sha1(body).hexdigest()}
            self.reply({**data, **server.override})
            return
        params = json.loads(body)
        server.calls.append((self.path, params))
        if self.path == b2.API + "get_upload_url":
            if server.url_errors:
                self.reply(SECRET, server.url_errors.pop(0))
                return
            server.bucket = params["bucketId"]
            url = f"{server.base}/upload/{len(server.calls)}?token={TOKEN}"
            self.reply({"bucketId": server.bucket, "uploadUrl": url, "authorizationToken": TOKEN})
        elif self.path in (b2.API + "list_file_names", b2.API + "list_file_versions") and server.files:
            files = server.files[params["bucketId"]]
            if files is None:
                self.reply(SECRET, 503)
                return
            if self.path.endswith("names"):
                files = [file for file in files if file["action"] == "upload" and not file.get("old")]
            if "startFileId" in params:
                files = [file for file in files if file["fileId"] == params["startFileId"]]
            next_file = files[1] if len(files) > 1 and server.page_versions else None
            self.reply({"files": files[:1] if next_file else files,
                        "nextFileName": next_file["fileName"] if next_file else None,
                        "nextFileId": next_file["fileId"] if next_file else None})
        elif self.path == b2.API + "list_file_names":
            self.reply({"files": [{"fileName": params.get("startFileName", "a")}],
                        "nextFileName": None if "startFileName" in params else "b"})
        elif self.path == b2.API + "create_bucket":
            server.created = params
            self.reply({"bucketId": "one" if not server.buckets else "two", "revision": 1})
        elif self.path == b2.API + "update_bucket":
            lock = {"isFileLockEnabled": True, "defaultRetention": params["defaultRetention"]}
            bucket = {**server.created, "bucketId": params["bucketId"], "fileLockConfiguration": {"value": lock}}
            server.buckets.append(bucket)
            self.reply(bucket)
        elif self.path == b2.API + "list_buckets":
            self.reply({"buckets": server.buckets})
        elif self.path == b2.API + "list_keys":
            self.reply({"keys": list(server.keys.values()), "nextApplicationKeyId": None})
        else:
            key_id = "key" + str(len(server.keys))
            server.keys[key_id] = {**params, "applicationKeyId": key_id}
            self.reply({**server.keys[key_id], "applicationKey": SECRET})


class FakeB2(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        server = self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        server.base = f"http://127.0.0.1:{server.server_port}"
        server.requests, server.calls, server.uploads, server.errors = [], [], [], []
        server.override = {}
        server.files, server.contents, server.keys = {}, {}, {}
        server.buckets = []
        server.page_versions = False
        server.url_errors = []
        server.auth_status = 200
        server.allowed = {"capabilities": ["writeFiles"], "namePrefix": None, "buckets": [{"id": "one"}]}
        server.data = b"encrypted"
        server.digest = hashlib.sha1(server.data).hexdigest()
        server.extra = 0
        self.waits = []
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

    def client(self, key_id="id", key=SECRET):
        return b2.B2(key_id, key, test_base=self.server.base, wait=self.waits.append)


class ClientTests(FakeB2):
    def setUp(self):
        super().setUp()
        self.path = self.root / "file"
        self.path.write_bytes(self.server.data)
        self.b2 = self.client()

    def test_auth_and_rights(self):
        auth = base64.b64encode(f"id:{SECRET}".encode()).decode()
        self.assertEqual(self.server.requests[0], (b2.API + "authorize_account", "Basic " + auth))
        self.b2.check_writer("one")
        for change in ({"capabilities": ["writeFiles", "readFiles"]}, {"capabilities": []},
                       {"namePrefix": "x"}, {"buckets": None}, {"buckets": [{"id": "two"}]},
                       {"buckets": [{"id": "one"}, {"id": "two"}]}):
            with self.subTest(change=change), self.assertRaises(b2.Error):
                self.b2.allowed = {**self.server.allowed, **change}
                self.b2.check_writer("one")

    def test_bucket_and_keys(self):
        bucket = self.b2.create_bucket("example", 30)
        self.assertEqual(bucket["bucketType"], "allPrivate")
        self.assertTrue(bucket["fileLockEnabled"])
        self.assertEqual(bucket["lifecycleRules"], [{"fileNamePrefix": "", "daysFromUploadingToHiding": 30,
                                                     "daysFromHidingToDeleting": 1}])
        self.assertEqual(self.server.calls[1][1]["defaultRetention"],
                         {"mode": "compliance", "period": {"duration": 30, "unit": "days"}})
        key = self.b2.create_key("reader", ["listFiles", "readFiles"], ["one", "two"])
        self.assertEqual(key["bucketIds"], ["one", "two"])

    def test_retry_with_fresh_url_and_full_body(self):
        self.server.errors = [401, 408, 429, 503]
        entry = self.b2.upload("one", "db/a b", self.path)
        self.assertEqual(self.waits, [1, 2, 3, 4])
        self.assertEqual(entry, {"name": "db/a b", "size": 9, "sha1": self.server.digest})
        for index, (url, headers, data) in enumerate(self.server.uploads, 1):
            self.assertEqual(url, f"/upload/{index}?token={TOKEN}")
            self.assertEqual(headers["Authorization"], TOKEN)
            self.assertEqual(headers["X-Bz-File-Name"], "db/a%20b")
            self.assertEqual(headers["X-Bz-Content-Sha1"], self.server.digest)
            self.assertEqual(data, self.server.data)

    def test_url_retry_and_shared_limit(self):
        self.server.url_errors = [401, 408, 429, 503]
        self.b2.upload("one", "file", self.path)
        self.assertEqual(len(self.server.calls), 5)
        self.server.calls.clear()
        self.server.url_errors = [503] * 4
        self.server.errors = [401]
        with self.assertRaises(b2.Error):
            self.b2.upload("one", "file", self.path)
        self.assertEqual(len(self.server.calls), 5)

    def test_connection_and_timeout(self):
        request = b2.request
        failures = iter([ConnectionError(), None, TimeoutError()])

        def flaky(*args, **kwargs):
            error = next(failures, None)
            if error:
                raise error
            return request(*args, **kwargs)

        with patch.object(b2, "request", flaky):
            self.b2.upload("one", "file", self.path)
        self.assertEqual(self.waits, [1, 2])

    def test_limit_and_no_retry(self):
        for status, count in [(500, 5), (599, 5), (400, 1), (403, 1), (302, 1)]:
            self.server.uploads.clear()
            self.server.errors = [status] * 6
            with self.assertRaises(b2.Error) as error:
                self.b2.upload("one", "file", self.path)
            self.assertEqual(len(self.server.uploads), count)
            self.assertNotIn(SECRET, str(error.exception))
            self.assertNotIn(TOKEN, str(error.exception))

    def test_bad_confirmation(self):
        for field in ("bucketId", "contentLength", "contentSha1", "fileName"):
            self.server.override = {field: SECRET}
            with self.assertRaisesRegex(b2.Error, "Invalid upload confirmation"):
                self.b2.upload("one", "file", self.path)

    def test_no_http_or_secret_in_errors(self):
        self.server.auth_status = 401
        with self.assertRaisesRegex(b2.Error, "^B2 error 401$"):
            self.client()
        self.b2.test_base = None
        with self.assertRaisesRegex(b2.Error, "^Invalid B2 address$"):
            self.b2.list_names("one")

    def test_list_and_download(self):
        self.assertEqual(self.b2.list_names("one"), [{"fileName": "a"}, {"fileName": "b"}])
        self.assertEqual(self.server.calls[1][1]["startFileName"], "b")
        output = self.root / "download"
        self.b2.download("bucket", "db/a b", output)
        self.assertEqual(output.read_bytes(), self.server.data)
        self.assertEqual(self.server.requests[-1], ("/file/bucket/db/a%20b", TOKEN))
        output.unlink()
        self.server.extra = 1
        with self.assertRaises(b2.Error):
            self.b2.download("bucket", "file", output)
        self.assertFalse(output.exists())
        self.server.extra = 0
        self.server.digest = "wrong"
        with self.assertRaises(b2.Error):
            self.b2.download("bucket", "file", output)
        self.assertFalse(output.exists())
