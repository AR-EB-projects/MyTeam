"""Check the contents of a settings archive without extracting it."""
import tarfile

from b2 import require


def check_settings(path, paths):
    with tarfile.open(path, "r:") as archive:
        members = {member.name: member for member in archive}
    require(paths, "Missing settings")
    for source in paths:
        name = str(source).lstrip("/")
        member = members.get(name)
        require(member and (member.isfile() and member.size or member.isdir() and any(
            child.isfile() and child.name.startswith(name + "/") for child in members.values())),
            f"Missing or empty settings {source}")
