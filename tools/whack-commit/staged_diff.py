"""Read the index and its changes without inspecting the working tree."""

from dataclasses import dataclass, field
from pathlib import PurePosixPath
import re
import subprocess


@dataclass(frozen=True)
class Hunk:
    offset: int
    added: int
    removed: int
    heading: str

    @property
    def size(self) -> int:
        return self.added + self.removed


@dataclass
class Change:
    path: str
    status: str
    added: int
    removed: int
    old_path: str | None = None
    binary: bool = False
    regular: bool = True
    lines: list[tuple[str, str]] = field(default_factory=list)
    hunks: list[Hunk] = field(default_factory=list)


def git(*args: str, check: bool = True) -> bytes:
    return subprocess.run(
        ["git", *args], check=check, stdout=subprocess.PIPE, stderr=subprocess.PIPE
    ).stdout


DIFF_OPTIONS = (
    "--raw", "--numstat", "--patch", "-z", "--no-color", "--no-ext-diff",
    "--no-textconv", "--no-relative", "--find-renames", "--ignore-submodules=none",
    "--submodule=short", "--unified=0", "--output-indicator-new=+",
    "--output-indicator-old=-", "--output-indicator-context= ", "--",
)
HUNK_HEADER = re.compile(rb"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: (.*))?$")


def read_changes() -> list[Change]:
    return parse_diff(git("diff", "--cached", *DIFF_OPTIONS))


def parse_diff(output: bytes) -> list[Change]:
    metadata, _, patch = output.partition(b"\0\0")
    records = iter(metadata.split(b"\0"))
    changes = []
    record = next(records, b"")
    while record.startswith(b":"):
        old_mode, mode, _, _, status = record[1:].split()
        path = next(records).decode("utf-8", "surrogateescape")
        old_path = None
        if status[:1] in (b"R", b"C"):
            old_path = path
            path = next(records).decode("utf-8", "surrogateescape")
        changes.append(Change(
            path, status[:1].decode(), 0, 0, old_path,
            regular=all(part.startswith((b"000", b"100")) for part in (old_mode, mode)),
        ))
        record = next(records, b"")

    by_path = {change.path: change for change in changes}
    while record:
        added, removed, path = record.split(b"\t", 2)
        if not path:  # Rename/copy numstat records have both paths after the counts.
            next(records)
            path = next(records)
        change = by_path[path.decode("utf-8", "surrogateescape")]
        change.binary = added == b"-" or removed == b"-"
        if not change.binary:
            change.added, change.removed = int(added), int(removed)
        record = next(records, b"")

    # Git emits patch sections in the same order as raw entries. Keep the stats
    # alone if Git suppresses a section (for example, for an unmerged path).
    sections = re.split(rb"(?m)^diff --git ", patch)[1:]
    if len(sections) == len(changes):
        for change, section in zip(changes, sections):
            if b"\0" in section:
                change.binary = True
            if not change.binary and change.regular:
                read_hunks(change, section)
    return changes


def read_hunks(change: Change, section: bytes) -> None:
    for line in section.split(b"\n"):
        match = HUNK_HEADER.match(line)
        if match:
            removed, added, heading = match.groups()
            change.hunks.append(Hunk(
                len(change.lines), int(added or 1), int(removed or 1),
                (heading or b"").decode("utf-8", "replace"),
            ))
        elif change.hunks and line[:1] in (b"+", b"-"):
            # Bound the retained width of minified one-line changes.
            change.lines.append((chr(line[0]), line[1:2001].decode("utf-8", "replace")))


def display_path(path: str) -> str:
    """Render unusual filenames on one line without terminal escapes."""
    return "".join(char if char.isprintable() else ascii(char)[1:-1] for char in path)


def excluded_from_claude(change: Change) -> bool:
    if change.binary or not change.regular:
        return True
    for path in (change.path, change.old_path):
        if path and any(
            part.startswith((".env", "credentials", "secrets"))
            or "key" in part
            or part.endswith((".pem", ".p12", ".pfx", ".crt", ".cer", ".der"))
            or part.startswith(("id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"))
            or part.endswith((".lock", "-lock.json", "-lock.yaml", ".lockb", ".lck"))
            or part in {"lockfile", "npm-shrinkwrap.json", "go.sum", "cargo.lock",
                        "pdm.lock", ".terraform.lock.hcl", "composer.lock"}
            for part in PurePosixPath(path.lower()).parts
        ):
            return True
    return False
