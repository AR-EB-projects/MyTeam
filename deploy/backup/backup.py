"""Shared file and key checks for the owner commands."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import stat

from b2 import B2, require

HOME = Path.home() / ".config/myteam-backup"
DAYS = {"hourly": 7, "daily": 30}
RIGHTS = {"hourly-writer": ["writeFiles"], "daily-writer": ["writeFiles"],
          "checker": ["listFiles"], "reader": ["listFiles", "readFiles"]}
STAMP = "%Y-%m-%dT%H-%M-%SZ"
ITEMS = {"hourly": ("myteam", "checkin"), "daily": ("myteam", "checkin", "settings")}


def private(path, directory=False):
    info = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    require(kind(info.st_mode) and info.st_uid == os.getuid() and
            stat.S_IMODE(info.st_mode) == (0o700 if directory else 0o600), "Invalid file mode")


def read(path):
    private(path.parent, directory=True)
    private(path)
    return json.loads(path.read_text())


def scope(role, buckets):
    if role.endswith("-writer"):
        return [buckets[role.split("-")[0]]]
    return list(buckets.values())


def authorize(config, role, client=B2):
    buckets = config["buckets"]
    require(buckets.keys() == DAYS.keys() and len(set(buckets.values())) == 2, "Invalid buckets")
    api = client(config["key_id"], config["key"])
    allowed = api.allowed
    actual = [bucket["id"] for bucket in allowed["buckets"]]
    require(sorted(actual) == sorted(scope(role, buckets)) and
            sorted(allowed["capabilities"]) == sorted(RIGHTS[role]) and
            allowed["namePrefix"] is None, "Invalid key rights")
    return api


def timestamp(name, item):
    extension = "tar" if item in ("settings", "settings-partial") else "dump"
    match = re.fullmatch(rf"{item}/(\d{{4}}-\d\d-\d\dT\d\d-\d\d-\d\dZ)\.{extension}\.age", name)
    if match:
        try:
            return datetime.strptime(match[1], STAMP).replace(tzinfo=timezone.utc)
        except ValueError:
            pass


def copies(records, item, now):
    files = []
    for record in records:
        name = record["fileName"]
        if stamp := timestamp(name, item):
            require((stamp - now).total_seconds() <= 600, "Future copy")
            require(type(record["contentLength"]) is int and record["contentLength"] > 0, "Invalid size")
            files.append((stamp, record))
    require(files, "Missing copy")
    files.sort(key=lambda pair: pair[0], reverse=True)
    return files


def newest(records, bucket, item, now):
    files = copies(records, item, now)
    stamp, latest = files[0]
    limit = 3 if bucket == "hourly" else 26
    require((now - stamp).total_seconds() <= limit * 3600, "Old copy")
    if len(files) > 1:
        require(latest["contentLength"] * 2 >= files[1][1]["contentLength"], "Small copy")
    return latest
