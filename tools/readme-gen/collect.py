"""Collect project evidence without executing repository code."""

from __future__ import annotations

import json
import os
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

try:
    import tomllib
except ModuleNotFoundError:  # Python 3.10
    try:
        import tomli as tomllib
    except ModuleNotFoundError:
        tomllib = None

SKIP_DIRS = {
    ".git", ".venv", "venv", "node_modules", "vendor", "build", "dist", "out",
    "_build", "target", "coverage", "__pycache__", ".pytest_cache", ".mypy_cache",
    ".ruff_cache", ".next", ".nuxt", ".tox", ".svelte-kit", ".idea",
}
LANGUAGES = {
    ".py": "Python", ".js": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
    ".jsx": "JavaScript", ".ts": "TypeScript", ".tsx": "TypeScript", ".vue": "Vue",
    ".svelte": "Svelte", ".html": "HTML", ".css": "CSS", ".scss": "SCSS",
    ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".swift": "Swift",
    ".dart": "Dart", ".rb": "Ruby", ".php": "PHP", ".c": "C", ".h": "C",
    ".cpp": "C++", ".cs": "C#", ".sh": "Shell", ".sql": "SQL", ".r": "R",
    ".ipynb": "Jupyter Notebook",
}
CODE = set(LANGUAGES) - {".ipynb"}
FENCE = re.compile(r"^ {0,3}(\x60{3,}|~{3,})(.*)$")
ATX = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.+?)\s*$")
REQUIREMENT = re.compile(r"^[ \t]*([A-Za-z0-9][A-Za-z0-9_.-]*)\s*(?=[\[<>=!~@;#\s]|$)")
SHELL = re.compile(r"^(?:cd |(?:\S*/)?(?:python(?:3(?:\.\d+)?)?|pip3?|node|npm|pnpm|yarn|bun|uv|uvicorn|pytest|go|cargo|docker|docker-compose|make|flutter|gradle|poetry) )")
ENTRY_NAMES = set("""main.py app.py __main__.py cli.py train.py inference.py predict.py evaluate.py
                  main.go main.rs lib.rs main.dart index.html index.js index.ts server.js server.ts
                  app.js app.ts app.tsx main.jsx main.ts main.tsx manage.py""".split())


@dataclass(frozen=True)
class Reference:
    text: str
    path: str


@dataclass(frozen=True)
class Note:
    heading: str
    text: str
    path: str


@dataclass(frozen=True)
class Manifest:
    path: str
    kind: str
    dependencies: tuple[str, ...] = ()
    name: str = ""
    description: str = ""
    scripts: tuple[tuple[str, str], ...] = ()
    cli: tuple[tuple[str, str], ...] = ()
    permissions: tuple[str, ...] = ()
    hosts: tuple[str, ...] = ()
    sites: tuple[str, ...] = ()


@dataclass(frozen=True)
class Context:
    name: str
    files: tuple[str, ...]
    tree: tuple[str, ...]
    languages: tuple[tuple[str, int], ...]
    manifests: tuple[Manifest, ...]
    problem: Reference | None
    intro: Reference | None
    notes: tuple[Note, ...]
    commands: tuple[Reference, ...]
    entries: tuple[str, ...]
    tests: tuple[str, ...]
    ci: tuple[str, ...]
    facts: tuple[Note, ...]


def read_text(path: Path) -> str:
    with path.open("rb") as handle:
        data = handle.read(48_000)
    return "" if b"\x00" in data else data.decode("utf-8", errors="replace")


def walk_files(root: Path) -> tuple[str, ...]:
    files = []
    for folder, subdirs, names in os.walk(root):
        relative = Path(folder).relative_to(root)
        subdirs[:] = sorted(
            name for name in subdirs
            if len(relative.parts) < 7
            and name not in SKIP_DIRS
            and (not name.startswith(".") or name in {".github", ".circleci"})
            and (relative / name).as_posix() != "tools/readme-gen"
            and not (Path(folder) / name).is_symlink()
        )
        for name in sorted(names):
            path = (relative / name).as_posix()
            if path in {"README.md", ".github/workflows/readme.yml"}:
                continue
            if name.startswith(".") and name not in {".gitlab-ci.yml", ".travis.yml"}:
                continue
            if name.lower().endswith((".pem", ".p12", ".key", ".env")):
                continue
            item = root / path
            if not item.is_symlink() and item.is_file():
                files.append(path)
    return tuple(sorted(files))


def markdown_lines(text: str):
    """Yield each line's offset and whether it belongs to a fenced code block."""
    offset = 0
    fence = ""
    for line in text.splitlines(keepends=True):
        marker = FENCE.fullmatch(line.rstrip("\r\n"))
        inside = bool(fence or marker)
        if marker:
            ticks, rest = marker.groups()
            if not fence:
                fence = ticks
            elif ticks[0] == fence[0] and len(ticks) >= len(fence) and not rest.strip():
                fence = ""
        yield offset, line, inside
        offset += len(line)


def headings(text: str):
    """Return Markdown headings with their level and character offsets."""
    previous = None
    for start, line, fenced in markdown_lines(text):
        value = line.rstrip("\r\n")
        atx = ATX.fullmatch(value) if not fenced else None
        if atx:
            marks, title = atx.groups()
            yield len(marks), re.sub(r"\s+#+$", "", title), start, start + len(line)
            previous = None
        elif not fenced and previous and re.fullmatch(r" {0,3}(=+|-+)[ \t]*", value):
            title, location = previous
            yield 1 if value.lstrip().startswith("=") else 2, title, location, start + len(line)
            previous = None
        elif not fenced and value.strip() and not value.lstrip().startswith(("<", "|", ">", "- ", "* ")):
            previous = (value.strip(), start)
        else:
            previous = None


def plain(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"<!--.*?-->|</?[A-Za-z][^>]*>", "", text)
    text = re.sub(r"\*\*([^*]+)\*\*|__([^_]+)__|\x60([^\x60]+)\x60",
                  lambda match: next(part for part in match.groups() if part is not None), text)
    return " ".join(text.split())


def paragraph_notes(text: str, path: str) -> tuple[Note, ...]:
    found = list(headings(text))
    notes = []
    sections = [("", 0, found[0][2] if found else len(text))]
    sections.extend(
        (title, after, found[index + 1][2] if index + 1 < len(found) else len(text))
        for index, (_, title, _, after) in enumerate(found)
    )
    for title, begin, end in sections:
        paragraphs = []
        for _, line, fenced in markdown_lines(text[begin:end]):
            stripped = line.strip()
            if fenced or not stripped or stripped.startswith(("|", "<!--", "[←", "![", "> [!")):
                paragraphs.append("")
                continue
            if re.match(r"^(?:[-*+]\s|\d+[.)]\s)", stripped):
                paragraphs.append("")
            paragraphs.append(re.sub(r"^(?:>\s*|[-*+]\s+|\d+[.)]\s+)", "", stripped))
        sentences = []
        for block in re.split(r"\n\n+", "\n".join(paragraphs)):
            prose = plain(block)
            if prose and not re.fullmatch(r"[-─*· ]+|\[[^\]]+\]", prose):
                sentences.append(prose[:480])
        notes.extend(Note(plain(title), prose, path) for prose in sentences[:3])
    return tuple(notes)


def requirements(lines) -> tuple[str, ...]:
    return tuple(sorted({match[1].lower().replace("_", "-") for line in lines
                         if isinstance(line, str) and (match := REQUIREMENT.match(line))}))


def strings(values) -> tuple[str, ...]:
    return tuple(value for value in values if isinstance(value, str)) if isinstance(values, list) else ()


def pairs(values) -> tuple[tuple[str, str], ...]:
    return tuple(sorted((key, value) for key, value in table(values).items() if isinstance(value, str)))


def string(value) -> str:
    return value if isinstance(value, str) else ""


def table(value) -> dict:
    return value if isinstance(value, dict) else {}


def manifest_kind(path: str) -> str:
    name = PurePosixPath(path).name.lower()
    if name in {"package.json", "manifest.json", "pyproject.toml", "go.mod", "cargo.toml", "pubspec.yaml"}:
        return name
    if name.startswith("requirements") and name.endswith(".txt"):
        return "requirements"
    if name == "dockerfile" or name.startswith("dockerfile."):
        return "docker"
    if name in {"docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml"}:
        return "compose"
    if name in {"template.yaml", "template.yml", "serverless.yaml", "serverless.yml", "serverless.json"}:
        return "serverless"
    if name == "androidmanifest.xml" or name in {"build.gradle", "build.gradle.kts"}:
        return "mobile"
    return ""


def parse_manifest(path: str, kind: str, content: str) -> Manifest | None:
    if kind in {"package.json", "manifest.json"}:
        try:
            data = table(json.loads(content))
        except ValueError:
            return None
        if kind == "manifest.json":
            if not isinstance(data.get("manifest_version"), int):
                return None
            scripts = data.get("content_scripts")
            sites = {site for item in scripts if isinstance(item, dict) for site in strings(item.get("matches"))} if isinstance(scripts, list) else set()
            permissions = strings(data.get("permissions"))
            hosts = set(strings(data.get("host_permissions"))) | {item for item in permissions if "://" in item or item == "<all_urls>"}
            return Manifest(path, "extension", name=string(data.get("name")),
                            description=string(data.get("description")), permissions=tuple(p for p in permissions if p not in hosts),
                            hosts=tuple(sorted(hosts)), sites=tuple(sorted(sites)))
        deps = set(table(data.get("dependencies"))) | set(table(data.get("peerDependencies")))
        dev = set(table(data.get("devDependencies"))) & {"vitest", "jest", "@playwright/test", "webpack", "vite", "typescript"}
        entry = data.get("bin")
        cli = ((string(data.get("name")).rsplit("/", 1)[-1], entry),) if isinstance(entry, str) else pairs(entry)
        return Manifest(path, kind, tuple(sorted(deps | dev)), string(data.get("name")),
                        string(data.get("description")), pairs(data.get("scripts")), cli)
    if kind == "requirements":
        return Manifest(path, kind, requirements(content.splitlines()))
    if kind in {"pyproject.toml", "cargo.toml"}:
        if tomllib is None:
            raise ValueError("Install tomli to read TOML manifests with Python 3.10")
        try:
            data = tomllib.loads(content)
        except ValueError:
            return None
        if kind == "cargo.toml":
            package = table(data.get("package"))
            deps = set(table(data.get("dependencies"))) | set(table(data.get("dev-dependencies")))
            bins = data.get("bin")
            cli = tuple((string(item.get("name")), string(item.get("path"))) for item in bins
                        if isinstance(item, dict) and item.get("name")) if isinstance(bins, list) else ()
            return Manifest(path, kind, tuple(sorted(deps)), string(package.get("name")),
                            string(package.get("description")), cli=cli)
        poetry = table(table(data.get("tool")).get("poetry"))
        project = table(data.get("project"))
        deps = set(requirements(strings(project.get("dependencies"))))
        deps.update(key for key in table(poetry.get("dependencies")) if key.lower() != "python")
        deps.update(requirements(dep for group in table(project.get("optional-dependencies")).values() for dep in strings(group)))
        return Manifest(path, kind, tuple(sorted(deps)), string(project.get("name") or poetry.get("name")),
                        string(project.get("description") or poetry.get("description")),
                        cli=pairs(project.get("scripts") or poetry.get("scripts")))
    if kind == "go.mod":
        module = re.search(r"(?m)^module\s+(\S+)", content)
        deps = re.findall(r"(?m)^(?:require[ \t]+|[ \t]+)([^\s()]+)\s+v[0-9][^\s]*", content)
        return Manifest(path, kind, tuple(sorted(set(deps))), name=module[1].rsplit("/", 1)[-1] if module else "")
    if kind == "docker":
        return Manifest(path, kind, tuple(dict.fromkeys(re.findall(r"(?im)^\s*FROM\s+(?:--\S+\s+)*([^\s]+)", content))))
    if kind == "pubspec.yaml":
        deps = []
        in_dependencies = False
        for line in content.splitlines():
            if re.match(r"^\S", line):
                in_dependencies = line.strip() == "dependencies:"
            elif in_dependencies and (item := re.match(r"^  ([\w-]+):", line)):
                deps.append(item[1])
        name = re.search(r"(?m)^name:\s*(\S+)", content)
        return Manifest(path, kind, tuple(sorted(set(deps))), name=name[1] if name else "")
    provider = re.search(r"(?m)^\s*(?:Transform|Runtime):\s*([\w.-]+)", content)
    if kind == "serverless" and not (provider or re.search(r"(?m)^(?:provider|functions):", content)):
        return None
    return Manifest(path, kind, (provider[1],) if provider else ())


def is_test(path: str) -> bool:
    parts = PurePosixPath(path).parts
    name = parts[-1]
    return any(part.lower() in {"tests", "test", "__tests__", "spec", "specs"} for part in parts[:-1]) or (
        name.startswith("test_") or bool(re.search(r"(?:[._-](?:test|spec)|_tests?)\.[^.]+$", name))
    )


def document_commands(text: str, path: str) -> tuple[Reference, ...]:
    commands = []
    shell = False
    for _, line, fenced in markdown_lines(text):
        code_fence = FENCE.fullmatch(line.rstrip("\r\n"))
        if code_fence:
            shell = code_fence[2].strip().lower() in {"sh", "bash", "shell", "console", "zsh", "powershell", "fish"}
        elif fenced and shell:
            command = line.strip().removeprefix("$ ")
            if len(command) <= 200 and SHELL.match(command):
                commands.append(Reference(command, path))
    return tuple(commands)


def source_facts(path: str, text: str) -> list[Note]:
    facts = []
    patterns = {
        "models": r"""(?i)\b(?:DEFAULT_MODEL|MODEL_NAME|MODEL_ID)\s*=\s*["']([\w./:-]{3,90})["']|\.from_pretrained\(\s*["']([\w./:-]{3,90})["']""",
        "storage": r"""(?m)^(?:from|import)\s+(sqlite3|sqlalchemy|psycopg|pymongo|redis|duckdb)\b""",
        "browser-storage": r"""\b(chrome\.storage\.local)\.(?:set|remove)\(""",
        "metrics": r"""\b(accuracy_score|f1_score|roc_auc_score|precision_score|recall_score|mean_squared_error)\b""",
        "env": r"""\b(?:os\.getenv|os\.environ\.get|env::var)\(\s*["']([A-Z][A-Z0-9_]{2,63})["']|\bprocess\.env\.([A-Z][A-Z0-9_]{2,63})\b""",
        "flags": r"""(?:add_argument|\.option)\(\s*["'](--[\w-]{1,45})["']""",
    }
    for kind, pattern in patterns.items():
        found = dict.fromkeys(next(group for group in match.groups() if group is not None)
                             for match in re.finditer(pattern, text))
        facts.extend(Note(kind, value, path) for value in list(found)[:10])
    routes = re.findall(
        r"""(?:@[\w.]+\.|\b(?:app|router)\.)(get|post|put|patch|delete)\(\s*["'](/[A-Za-z0-9_./:{}-]*)["']""",
        text, re.I,
    )
    facts.extend(Note("routes", f"{method.upper()} {route}", path)
                 for method, route in list(dict.fromkeys(routes))[:12])
    if re.search(r"\b(?:argparse\.ArgumentParser|Typer|clap::Parser|click\.command|cobra\.Command)\b", text):
        facts.append(Note("cli", "CLI entry point", path))
    return facts


def problem_reference(root: Path, files: tuple[str, ...], readme: str, explicit: str) -> Reference | None:
    if explicit:
        requested = root / explicit
        resolved = requested.resolve()
        if Path(explicit).is_absolute() or not resolved.is_relative_to(root) or not resolved.is_file() or requested.is_symlink():
            raise ValueError("problem-statement-path must point to a file inside the repository")
        path = resolved.relative_to(root).as_posix()
        if any(part.startswith(".") for part in PurePosixPath(path).parts):
            raise ValueError("problem-statement-path must point to a visible project file")
        if resolved.suffix.lower() not in {".md", ".txt", ".rst", ".adoc", ""}:
            raise ValueError("problem-statement-path must point to a text or Markdown document")
        candidates = [path]
    else:
        discovered = {path.lower(): path for path in files}
        candidates = [discovered[name] for name in ("problem.md", "problem_statement.md") if name in discovered]
        candidates.extend(path for path in files if PurePosixPath(path).match("docs/*.md") and "problem" in PurePosixPath(path).name.lower())
    for path in candidates:
        text = readme if path == "README.md" else read_text(root / path)
        notes = paragraph_notes(text, path)
        if notes:
            useful = next((note for note in notes if re.search(r"\bproblem\b", note.heading, re.I)), notes[0])
            return Reference(re.sub(r"(?i)^problem statement[.:]\s*", "", useful.text), path)
        if explicit:
            raise ValueError("the requested problem statement has no readable prose")
    for note in paragraph_notes(readme, "README.md"):
        if re.search(r"\bproblem\b", note.heading, re.I):
            return Reference(note.text, note.path)
    return None


def collect(root: Path, readme: str = "", problem_path: str = "") -> Context:
    files = walk_files(root)
    manifests, docs, facts, entries, tests, ci, commands = [], [], [], [], [], [], []
    languages: Counter[str] = Counter()
    if readme.strip():
        docs.extend(paragraph_notes(readme, "README.md"))
        commands.extend(document_commands(readme, "README.md"))
    for path in files:
        item = PurePosixPath(path)
        name, suffix = item.name.lower(), item.suffix.lower()
        if path.startswith((".github/workflows/", ".circleci/")) or name in {".gitlab-ci.yml", ".travis.yml", "jenkinsfile", "azure-pipelines.yml"}:
            ci.append(path)
        if suffix in LANGUAGES:
            languages[LANGUAGES[suffix]] += 1
            if is_test(path):
                tests.append(path)
        if kind := manifest_kind(path):
            if manifest := parse_manifest(path, kind, read_text(root / path)):
                manifests.append(manifest)
        if (path.startswith("docs/") and suffix in {".md", ".rst"}) or name.startswith(("usage.", "installation.", "contributing.")):
            content = read_text(root / path)
            docs.extend(paragraph_notes(content, path))
            commands.extend(document_commands(content, path))
        if suffix in CODE and not is_test(path):
            if name in ENTRY_NAMES or re.search(r"(?:checkout|payment|ledger|store|pipeline|routes|background|overlay|adapters/)", path, re.I):
                entries.append(path)
            if suffix not in {".css", ".scss", ".html", ".sql"}:
                facts.extend(source_facts(path, read_text(root / path)))

    priority = sorted(manifests, key=lambda item: (item.kind != "extension", item.path.count("/"), item.path))
    title = next((plain(title) for level, title, _, _ in headings(readme) if level == 1), "")
    name = title or next((item.name for item in priority if item.name and not item.name.startswith("__MSG_")), root.name)
    intro = next((Reference(plain(item.description), item.path) for item in priority if item.description), None)
    if not intro and title:
        intro = next((Reference(note.text, note.path) for note in docs if note.path == "README.md" and note.heading == title), None)
    if not intro:
        intro = next((Reference(note.text, note.path) for note in docs if re.fullmatch(
            r"(?:\d+\.\s*)?(?:(?:our |the )?solution|project overview|purpose)", note.heading, re.I
        )), None)
    return Context(
        name=name, files=files, tree=tuple(path for path in files if path.count("/") < 3),
        languages=tuple(sorted(languages.items(), key=lambda item: (-item[1], item[0]))),
        manifests=tuple(manifests), problem=problem_reference(root, files, readme, problem_path),
        intro=intro, notes=tuple(docs), commands=tuple(dict.fromkeys(commands)),
        entries=tuple(entries), tests=tuple(tests), ci=tuple(ci), facts=tuple(facts),
    )


def existing_paths(context: Context) -> set[str]:
    paths = set(context.files)
    paths.update(note.path for note in context.notes)
    if context.problem:
        paths.add(context.problem.path)
    if context.intro:
        paths.add(context.intro.path)
    return paths
