#!/usr/bin/env python3
"""Command line and git hooks for wHACKiest commit messages."""

import argparse
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

from classifier import CATEGORIES, Suggestion, classify
from claude import refine
from staged_diff import Change, display_path, git, read_changes


VALID = re.compile(rf"^(?:{'|'.join(CATEGORIES)}): .+")
SPECIAL = re.compile(r"^(?:Merge |Revert\b|(?:fixup|squash|amend)! )")
TRAILER = re.compile(
    r"^(?:co-authored-by|signed-off-by|reviewed-by|acked-by|tested-by|"
    r"suggested-by|reported-by|approved-by|helped-by|cc):",
    re.IGNORECASE,
)


def suggest(changes: list[Change] | None = None) -> Suggestion:
    if changes is None:
        changes = read_changes()
    return refine(classify(changes), changes)


def config(key: str) -> str:
    return git("config", "--get", key, check=False).decode("utf-8").rstrip("\n")


def comment_prefix(message: str) -> str:
    prefix = config("core.commentString") or config("core.commentChar") or "#"
    if prefix == "auto":
        match = re.search(r"(?m)^([#;@!$%^&|:]) (?:Please |On branch |HEAD )", message)
        return match[1] if match else "#"
    return prefix


def subject_index(lines: list[str], comment: str, *, ignore_comments: bool = True) -> int | None:
    return next(
        (index for index, line in enumerate(lines)
         if line.strip() and not (ignore_comments and line.startswith(comment))),
        None,
    )


def merge_or_squash() -> bool:
    paths = git("rev-parse", "--git-path", "MERGE_HEAD", "--git-path", "SQUASH_MSG")
    return any(Path(os.fsdecode(path)).is_file() for path in paths.splitlines())


def restore_command(paths: list[str]) -> str:
    args = ["git", "restore", "--staged"]
    if not git("rev-parse", "--verify", "HEAD", check=False):
        # A root commit has no HEAD to restore from. Git recognizes its empty tree.
        empty_tree = git("hash-object", "-t", "tree", os.devnull).strip().decode()
        args.append(f"--source={empty_tree}")
    args.append("--")
    for path in paths:
        literal = f":(top,literal){path}"
        if literal.isprintable():
            args.append(shlex.quote(literal))
        else:
            escaped = "".join(f"\\{byte:03o}" for byte in literal.encode("utf-8", "surrogateescape"))
            args.append(f"$'{escaped}'")
    return " ".join(args)


def comments(suggestion: Suggestion, comment: str) -> list[str]:
    lines = [
        "wHACKiest suggestion",
        "Scores: " + ", ".join(f"{prefix}={points:g}" for prefix, points in suggestion.scores.items()),
    ]
    if suggestion.secondary:
        lines.append("Runner-up categories:")
        for prefix, reason in suggestion.secondary:
            lines.append(f"  {prefix}: {display_path(reason)}")
    if suggestion.claude_note:
        lines.append(suggestion.claude_note)
    if suggestion.files:
        lines.append("Files:")
        for file in suggestion.files:
            change = file.change
            path = display_path(change.path)
            if change.old_path:
                path = f"{display_path(change.old_path)} -> {path}"
            reason = ", ".join(display_path(detail) for detail in file.reasons[file.prefix])
            lines.append(f"  {path} -> {file.prefix} ({reason})")
    if suggestion.groups:
        lines.append("Consider splitting these unrelated changes. Run in Git Bash or a POSIX shell.")
        for prefix, paths in suggestion.groups.items():
            lines.append(f"  To unstage the {prefix} group:")
            lines.append(f"    {restore_command(paths)}")
    return [f"{comment} {line}" for line in lines]


def skip_marker(path: Path) -> Path:
    return path.with_name(path.name + ".whack-skip")


def prepare(path: Path, source: str | None, commit_object: str | None) -> int:
    if os.getenv("WHACK_SKIP") == "1":
        return 0
    marker = skip_marker(path)
    marker.unlink(missing_ok=True)
    if source in {"merge", "squash"} or (source == "commit" and commit_object) or merge_or_squash():
        # commit-msg does not receive the source or object arguments.
        marker.touch()
        return 0

    original = path.read_bytes().decode("utf-8", "surrogateescape")
    newline = "\r\n" if "\r\n" in original else "\n"
    lines = original.split(newline)
    comment = comment_prefix(original)
    index = subject_index(lines, comment, ignore_comments=source != "message")
    current = lines[index].rstrip() if index is not None else ""
    if SPECIAL.match(current) or (source == "message" and VALID.fullmatch(current)):
        return 0

    changes = read_changes()
    if source == "message" and not changes and git("rev-parse", "--verify", "HEAD", check=False):
        # Git exposes message-only amends and explicit empty commits identically.
        marker.touch()
        return 0

    suggestion = suggest(changes)
    if source == "message":
        if os.getenv("WHACK_STRICT") == "1":
            print(f"wHACKiest: missing a valid prefix. Suggested subject: {suggestion.subject}", file=sys.stderr)
            return 1
        if index is not None and not TRAILER.match(current):
            lines[index] = f"{suggestion.prefix}: {lines[index].lstrip()}"
            updated = newline.join(lines)
            subject = lines[index].rstrip()
        else:
            separator = newline * 2 if original.strip() else newline
            updated = suggestion.subject + separator + original
            subject = suggestion.subject
        print(f"wHACKiest: added prefix: {subject}", file=sys.stderr)
    else:
        if not VALID.fullmatch(current):
            lines = [suggestion.subject, "", *lines] if original.strip() else [suggestion.subject]
        if os.getenv("GIT_EDITOR") != ":":
            start = next((i for i, line in enumerate(lines) if line.startswith(comment)), len(lines))
            while start and not lines[start - 1].strip():
                start -= 1
            block = comments(suggestion, comment)
            lines[start:start] = ["", *block]
        updated = newline.join(lines).rstrip("\r\n") + newline
    path.write_bytes(updated.encode("utf-8", "surrogateescape"))
    return 0


def validate(path: Path) -> int:
    if os.getenv("WHACK_SKIP") == "1":
        return 0
    marker = skip_marker(path)
    if marker.exists():
        marker.unlink(missing_ok=True)
        return 0
    if merge_or_squash():
        return 0
    message = path.read_bytes().decode("utf-8", "surrogateescape")
    lines = message.split("\n")
    comment = comment_prefix(message)
    index = subject_index(lines, comment, ignore_comments=os.getenv("GIT_EDITOR") != ":")
    subject = lines[index].rstrip() if index is not None else ""
    if VALID.fullmatch(subject) or SPECIAL.match(subject):
        return 0
    print(f"wHACKiest: use <prefix>: <description> ({', '.join(CATEGORIES)}).", file=sys.stderr)
    return 1


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] in {"_prepare", "_validate"}:
        path = Path(sys.argv[2])
        if sys.argv[1] == "_validate":
            return validate(path)
        args = sys.argv[3:]
        source = args[0] if args else os.getenv("PRE_COMMIT_COMMIT_MSG_SOURCE")
        commit_object = args[1] if len(args) > 1 else os.getenv("PRE_COMMIT_COMMIT_OBJECT_NAME")
        return prepare(path, source, commit_object)

    parser = argparse.ArgumentParser(prog="whack-commit")
    parser.add_argument("command", choices=["suggest"], help="suggest a subject for the staged changes")
    parser.parse_args()
    print(suggest().subject)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.CalledProcessError) as error:
        detail = str(error)
        if isinstance(error, subprocess.CalledProcessError) and error.stderr:
            detail = error.stderr.decode("utf-8", "replace").strip()
        print(f"wHACKiest: {detail}", file=sys.stderr)
        sys.exit(1)
