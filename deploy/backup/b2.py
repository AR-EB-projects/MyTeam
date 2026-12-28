"""Backblaze B2 native API v4. Never include a response or URL in an error."""
import base64
from contextlib import contextmanager
from functools import wraps
import hashlib
import http.client
import json
import os
from pathlib import Path
import tempfile
import re
import shutil
import time
from urllib.parse import quote, urlsplit

API = "/b2api/v4/b2_"
RESERVE = 1024**3
MAX_SETTINGS = 50 * 1024**2


class Error(Exception):
    pass


class Retry(Error):
    pass


def require(condition, message):
    if not condition:
        raise Error(message)


def save(path, data, exclusive=False):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(data, file)
            file.flush()
            os.fsync(file.fileno())
            file.close()
            if exclusive:
                os.link(temporary, path)
            else:
                temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    directory = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def space(folder, size):
    require(shutil.disk_usage(folder).free >= RESERVE + 3 * size, "Insufficient temporary space")


def safe(function):
    @wraps(function)
    def call(*args, **kwargs):
        try:
            return function(*args, **kwargs)
        except Error:
            raise
        except Exception:
            raise Error("B2 request failed") from None
    return call


@contextmanager
def request(url, token, body=None, headers=None, test_base=None):
    target = urlsplit(url)
    if test_base and target.scheme == "http" and target.netloc == urlsplit(test_base).netloc:
        connection = http.client.HTTPConnection(target.netloc, timeout=30)
    else:
        require(target.scheme == "https" and re.fullmatch(
            r"[a-z0-9.-]+\.backblaze(?:b2)?\.com", target.netloc), "Invalid B2 address")
        connection = http.client.HTTPSConnection(target.netloc, timeout=30)
    try:
        resource = target.path + ("?" + target.query if target.query else "")
        connection.request("GET" if body is None else "POST", resource,
                           body, {"Authorization": token, **(headers or {})})
        with connection.getresponse() as response:
            yield response
    finally:
        connection.close()


def result(response):
    if response.status in (401, 408, 429) or 500 <= response.status < 600:
        raise Retry(f"B2 error {response.status}")
    require(response.status == 200, f"B2 error {response.status}")
    return json.load(response)


class B2:
    @safe
    def __init__(self, key_id, key, *, test_base=None, wait=time.sleep):
        self.test_base = test_base
        self.wait = wait
        credentials = base64.b64encode(f"{key_id}:{key}".encode()).decode()
        url = (test_base or "https://api.backblazeb2.com") + API + "authorize_account"
        with request(url, "Basic " + credentials, test_base=test_base) as response:
            auth = result(response)
        self.token = auth["authorizationToken"]
        self.account = auth["accountId"]
        storage = auth["apiInfo"]["storageApi"]
        self.api = storage["apiUrl"]
        self.download_url = storage["downloadUrl"]
        self.allowed = storage["allowed"]

    @safe
    def check_writer(self, bucket_id):
        buckets = self.allowed["buckets"]
        require(self.allowed["capabilities"] == ["writeFiles"] and
                self.allowed["namePrefix"] is None and len(buckets) == 1 and
                buckets[0]["id"] == bucket_id, "Invalid writer rights")

    progress = None

    def call(self, operation, **params):
        try:
            name = params.get("bucketName") or params.get("keyName") or params.get("bucketId", "")
            if self.progress:
                self.progress(operation, name)
            data = self._call(operation, **params)
            if self.progress:
                self.progress(operation, name, data)
            return data
        except Error:
            raise
        except Exception:
            raise Error("B2 request failed") from None

    def _call(self, operation, **params):
        body = json.dumps(params).encode()
        with request(self.api + API + operation, self.token, body,
                     {"Content-Type": "application/json"}, self.test_base) as response:
            return result(response)

    @safe
    def create_bucket(self, name, days):
        rules = [{"fileNamePrefix": "", "daysFromUploadingToHiding": days,
                  "daysFromHidingToDeleting": 1}]
        bucket = self.call("create_bucket", accountId=self.account, bucketName=name,
                           bucketType="allPrivate", fileLockEnabled=True, lifecycleRules=rules)
        retention = {"mode": "compliance", "period": {"duration": days, "unit": "days"}}
        bucket = self.call("update_bucket", accountId=self.account, bucketId=bucket["bucketId"],
                           ifRevisionIs=bucket["revision"], defaultRetention=retention)
        self.check_bucket(bucket, name, days)
        return bucket

    @staticmethod
    @safe
    def check_bucket(bucket, name, days):
        lock = bucket["fileLockConfiguration"]["value"]
        retention = {"mode": "compliance", "period": {"duration": days, "unit": "days"}}
        rules = [{"fileNamePrefix": "", "daysFromUploadingToHiding": days,
                  "daysFromHidingToDeleting": 1}]
        actual = bucket["lifecycleRules"]
        require(bucket["bucketType"] == "allPrivate" and bucket["bucketName"] == name and
                len(actual) == 1 and all(actual[0][key] == value for key, value in rules[0].items())
                and lock["isFileLockEnabled"] is True and
                lock["defaultRetention"] == retention, "Invalid bucket settings")

    def list_buckets(self):
        return self.call("list_buckets", accountId=self.account)["buckets"]

    @safe
    def list_keys(self):
        keys = []
        params = {"accountId": self.account}
        while True:
            page = self.call("list_keys", **params)
            keys.extend(page["keys"])
            start = page["nextApplicationKeyId"]
            if start is None:
                return keys
            require(start != params.get("startApplicationKeyId"), "Invalid key list")
            params["startApplicationKeyId"] = start

    def create_key(self, name, capabilities, bucket_ids):
        return self.call("create_key", accountId=self.account, keyName=name,
                         capabilities=capabilities, bucketIds=bucket_ids)

    @safe
    def upload(self, bucket_id, name, path):
        with path.open("rb") as file:
            digest = hashlib.file_digest(file, "sha1").hexdigest()
            size = file.tell()
            headers = {"Content-Length": str(size), "Content-Type": "application/octet-stream",
                       "X-Bz-File-Name": quote(name), "X-Bz-Content-Sha1": digest}
            for attempt in range(5):
                if attempt:
                    self.wait(attempt)
                try:
                    target = self._call("get_upload_url", bucketId=bucket_id)
                    require(target["bucketId"] == bucket_id, "Wrong upload bucket")
                    file.seek(0)
                    with request(target["uploadUrl"], target["authorizationToken"], file,
                                 headers, self.test_base) as response:
                        data = result(response)
                except (Retry, ConnectionError, TimeoutError, http.client.IncompleteRead):
                    continue
                require(data["bucketId"] == bucket_id and data["fileName"] == name and
                        data["contentLength"] == size and data["contentSha1"] == digest,
                        "Invalid upload confirmation")
                return {"name": name, "size": size, "sha1": digest}
        raise Error("Upload failed after 5 tries")

    @safe
    def list_names(self, bucket_id, versions=False):
        files = []
        operation = "list_file_versions" if versions else "list_file_names"
        params = {"bucketId": bucket_id}
        while True:
            page = self.call(operation, **params)
            files.extend(page["files"])
            next_name = page["nextFileName"]
            if next_name is None:
                return files
            cursor = {"startFileName": next_name}
            if versions:
                cursor["startFileId"] = page["nextFileId"]
            require(next_name and any(params.get(k) != v for k, v in cursor.items()), "Invalid file list")
            params.update(cursor)

    @safe
    def download(self, bucket_name, name, path, file_id=None):
        if file_id:
            url = self.download_url + API + "download_file_by_id?fileId=" + quote(file_id, safe="")
        else:
            url = self.download_url + "/file/" + quote(bucket_name, safe="") + "/" + quote(name)
        with request(url, self.token, test_base=self.test_base) as response:
            require(response.status == 200, f"B2 error {response.status}")
            length = int(response.headers["Content-Length"])
            digest = hashlib.sha1()
            with path.open("xb") as file:
                try:
                    while chunk := response.read(65536):
                        file.write(chunk)
                        digest.update(chunk)
                    require(file.tell() == length and digest.hexdigest() ==
                            response.headers["X-Bz-Content-Sha1"], "Invalid download")
                except Exception:
                    path.unlink()
                    raise
