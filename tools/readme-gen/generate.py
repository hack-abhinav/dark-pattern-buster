#!/usr/bin/env python3
"""Generate marker-owned README sections for a checked-out repository."""

from __future__ import annotations

import argparse
import difflib
import os
import stat
import sys
import tempfile
from pathlib import Path

from classify import classify
from collect import collect
from markdown import blocks, covered_sections, read_cache, unmarked, update
from render import SECTIONS, render


def generate(root: Path, original: str, problem_path: str = "", api_key: str = "") -> tuple[str, str, tuple[str, ...]]:
    owned = blocks(original)
    manual = unmarked(original, owned)
    context = collect(root, manual, problem_path)
    assessment, digest, analysis = classify(context, api_key, read_cache(original, owned, SECTIONS))
    bodies = render(context, assessment, manual, covered_sections(manual, SECTIONS), set(owned))
    return update(original, owned, bodies, SECTIONS, digest, analysis), assessment.primary, assessment.tags


def diff(before: str, after: str) -> str:
    lines = difflib.unified_diff(before.splitlines(keepends=True), after.splitlines(keepends=True),
                                 fromfile="a/README.md", tofile="b/README.md")
    return "".join(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n" for line in lines)


def write_atomic(path: Path, text: str) -> None:
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(text.encode("utf-8", errors="surrogateescape"))
        mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644
        temporary.chmod(mode)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd(), help="repository root (default: current directory)")
    parser.add_argument("--problem-statement-path", default="", help="problem statement path relative to --repo")
    parser.add_argument("--dry-run", action="store_true", help="print a unified diff without writing README.md")
    args = parser.parse_args()
    root = args.repo.resolve()
    path = root / "README.md"
    try:
        if not root.is_dir():
            raise ValueError(f"repository directory does not exist: {root}")
        if path.is_symlink():
            raise ValueError("refusing to update a symlinked README.md")
        original = path.read_bytes().decode("utf-8", errors="surrogateescape") if path.exists() else ""
        updated, primary, tags = generate(root, original, args.problem_statement_path, os.getenv("ANTHROPIC_API_KEY", ""))
        changed = updated != original
        if args.dry_run:
            sys.stdout.buffer.write(diff(original, updated).encode("utf-8", errors="surrogateescape"))
        elif changed:
            write_atomic(path, updated)
        if output := os.getenv("GITHUB_OUTPUT"):
            with open(output, "a", encoding="utf-8") as handle:
                handle.write(f"changed={str(changed).lower()}\ncategory={primary}\ntags={','.join(tags)}\n")
        print(f"README category: {primary}" + (f" (tags: {', '.join(tags)})" if tags else ""), file=sys.stderr)
    except (OSError, ValueError) as error:
        print(f"README generation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
