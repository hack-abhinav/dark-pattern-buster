"""Turn the selected section plan and verified evidence into Markdown."""

from __future__ import annotations

import html
import json
import re
import shlex
from pathlib import Path, PurePosixPath
from urllib.parse import quote

from classify import AI_CLIENTS, ML_LIBRARIES, Assessment, Claim
from collect import Context, Manifest, Reference, headings

PLAN = json.loads((Path(__file__).parent / "templates" / "plans.json").read_text(encoding="utf-8"))
SECTIONS = PLAN["sections"]
TICK = chr(96)
PERMISSIONS = {
    "activeTab": "Temporary access to the current tab when the user invokes the extension",
    "alarms": "Schedules background work",
    "contextMenus": "Adds extension commands to the context menu",
    "declarativeNetRequest": "Applies declared rules to network requests",
    "downloads": "Works with browser downloads",
    "notifications": "Displays browser notifications",
    "offscreen": "Runs tasks that need a document outside the visible tab",
    "scripting": "Injects packaged scripts into pages the extension may access",
    "storage": "Persists extension data in the browser",
    "tabs": "Reads tab metadata such as tab URLs and titles",
    "webNavigation": "Observes browser navigation events",
}


def escape(text: str) -> str:
    text = " ".join(text.split())
    return re.sub(r"([\\*\[\]_~" + TICK + r"])", r"\\\1", html.escape(text, quote=False))


def code(value: str) -> str:
    value = re.sub(r"[\r\n]+", " ", value).strip()
    fence = TICK * (1 + max((len(run) for run in re.findall(TICK + "+", value)), default=0))
    pad = " " if value.startswith(TICK) or value.endswith(TICK) else ""
    return f"{fence}{pad}{value}{pad}{fence}"


def link(path: str) -> str:
    return f"[{code(path)}]({quote(path, safe='/-_.~')})"


def refs(paths) -> str:
    return ", ".join(link(path) for path in dict.fromkeys(paths))


def bullets(rows) -> str:
    return "\n".join(f"- {row}" for row in dict.fromkeys(rows) if row)


def cite(text: str, paths) -> str:
    return f"{text} ({refs(paths)})"


def claims(items: tuple[Claim, ...]) -> str:
    return bullets(cite(escape(item.text), item.paths) for item in items)


def repo_paths(paths, limit: int = 5) -> str:
    return refs(tuple(dict.fromkeys(paths))[:limit])


def notes(context: Context, pattern: str, limit: int = 3) -> str:
    matching = dict.fromkeys(
        (note.text, note.path) for note in context.notes
        if note.path != "README.md" and re.search(pattern, note.heading, re.I)
    )
    return bullets(cite(escape(text), (path,)) for text, path in list(matching)[:limit])


def facts(context: Context, kind: str, limit: int = 8) -> str:
    return bullets(cite(code(note.text), (note.path,)) for note in
                   [item for item in context.facts if item.heading == kind][:limit])


def combine(*parts: str) -> str:
    return "\n\n".join(part for part in parts if part)


def dep_list(manifests: tuple[Manifest, ...], only: set[str] | None = None) -> str:
    lines = []
    for item in manifests:
        if item.kind not in {"package.json", "requirements", "pyproject.toml", "go.mod", "cargo.toml", "pubspec.yaml"}:
            continue
        deps = [dep for dep in item.dependencies if only is None or dep.lower() in only][:12]
        if deps:
            lines.append(cite(", ".join(code(dep) for dep in deps), (item.path,)))
    return bullets(lines[:8])


def command_rows(commands: list[Reference], limit: int = 5) -> str:
    seen = set()
    rows = []
    for item in commands:
        if item.text in seen:
            continue
        seen.add(item.text)
        rows.append(cite(code(item.text), (item.path,)))
    return bullets(rows[:limit])


def canonical_path(path: str) -> str:
    return PurePosixPath(path).parent.as_posix()


def in_directory(path: str, command: str) -> str:
    directory = canonical_path(path)
    return f"cd {shlex.quote(directory)} && {command}" if directory != "." else command


def package_manager(context: Context, path: str) -> str:
    folder = PurePosixPath(path).parent
    for manager, lock in [("pnpm", "pnpm-lock.yaml"), ("yarn", "yarn.lock"), ("bun", "bun.lock"), ("bun", "bun.lockb")]:
        if (folder / lock).as_posix() in context.files:
            return manager
    return "npm"


def install(context: Context) -> str:
    pattern = r"\b(?:pip3? install|uv sync|poetry install|npm (?:i|ci|install)|pnpm install|yarn install|bundle install|flutter pub get)\b"
    documented = [item for item in context.commands if re.search(pattern, item.text)]
    if documented:
        return command_rows(documented)
    commands = []
    for item in context.manifests:
        if item.kind == "package.json":
            manager = package_manager(context, item.path)
            npm_lock = (PurePosixPath(item.path).parent / "package-lock.json").as_posix() in context.files
            command = "npm ci" if manager == "npm" and npm_lock else f"{manager} install"
            commands.append(Reference(in_directory(item.path, command), item.path))
        elif item.kind == "requirements" and PurePosixPath(item.path).name == "requirements.txt":
            commands.append(Reference(f"python -m pip install -r {shlex.quote(item.path)}", item.path))
        elif item.kind == "pyproject.toml" and (item.name or item.cli):
            commands.append(Reference(in_directory(item.path, "python -m pip install ."), item.path))
        elif item.kind == "pubspec.yaml" and "flutter" in item.dependencies:
            commands.append(Reference(in_directory(item.path, "flutter pub get"), item.path))
        elif item.kind in {"cargo.toml", "go.mod"}:
            command = "cargo build" if item.kind == "cargo.toml" else "go build ./..."
            commands.append(Reference(in_directory(item.path, command), item.path))
    return command_rows(commands)


def npm_scripts(context: Context, names: set[str]) -> list[Reference]:
    return [
        Reference(in_directory(item.path, f"{package_manager(context, item.path)} run {name}"), item.path)
        for item in context.manifests if item.kind == "package.json"
        for name, _ in item.scripts if name in names
    ]


def usage(context: Context) -> str:
    commands = [item for item in context.commands if re.search(
        r"\brun\b|(?:^|/|\s)uvicorn\b|python3? -m http\.server|cargo run|go run|^node\b|^flutter run", item.text
    ) and not re.search(r"\b(?:test|pytest|build|deploy|lint)\b", item.text)]
    commands.extend(npm_scripts(context, {"start", "dev", "serve", "preview"}))
    return command_rows(commands)


def deployment(context: Context) -> str:
    documented = [item for item in context.commands if re.search(r"(?:docker|sam|serverless|vercel|flyctl| deploy\b)", item.text)]
    if body := command_rows(documented):
        return body
    manifests = {item.kind: [] for item in context.manifests}
    for item in context.manifests:
        manifests[item.kind].append(item.path)
    lines = []
    if paths := manifests.get("docker"):
        lines.append(f"Container build instructions are in {repo_paths(paths)}.")
    if paths := manifests.get("compose"):
        lines.append(f"Service and container configuration is in {repo_paths(paths)}.")
    if paths := manifests.get("serverless"):
        lines.append(f"Serverless deployment configuration is in {repo_paths(paths)}.")
    if body := command_rows(npm_scripts(context, {"build", "deploy"})):
        lines.append(body)
    return combine(*lines)


def extension_sites(context: Context, item: Manifest) -> str:
    lines = []
    if item.description:
        lines.append(cite(escape(item.description), (item.path,)))
    if item.sites:
        lines.append(f"Automatic content-script matches in {link(item.path)}:\n\n" + bullets(code(site) for site in item.sites))
    adapter_paths = [path for path in context.entries if "/adapters/" in path]
    if adapter_paths:
        lines.append(f"Site-specific adapters are in {repo_paths(adapter_paths)}.")
    return combine(*lines)


def extension_permissions(item: Manifest) -> str:
    items = [
        f"{code(permission)} — {PERMISSIONS[permission]}" if permission in PERMISSIONS else code(permission)
        for permission in item.permissions
    ]
    permissions = f"Declared in {link(item.path)}:\n\n{bullets(items)}" if items else ""
    hosts = f"Host access declared in {link(item.path)}: {', '.join(code(host) for host in item.hosts)}." if item.hosts else ""
    return combine(permissions, hosts)


def source_locations(context: Context, pattern: str, description: str) -> str:
    paths = [path for path in context.entries if re.search(pattern, path, re.I)]
    return f"{description} {repo_paths(paths)}." if paths else ""


def section_content(context: Context, assessment: Assessment, first_title: bool) -> dict[str, str]:
    ext = next((item for item in context.manifests if item.kind == "extension"), None)
    problem = context.problem
    purpose = assessment.purpose
    entry_points = f"Project entry points include {repo_paths(context.entries)}." if context.entries else ""
    data_files = [
        path for path in context.files if not path.startswith(("test/", "tests/")) and re.search(
            r"(?:^|/)(?:datasets?|data)/.+\.(?:csv|tsv|jsonl|parquet|arff|feather|npz|json)$", path, re.I
        )
    ]
    ci = f"Automation is configured in {repo_paths(context.ci)}." if context.ci else ""
    tests = f"Test sources include {repo_paths(context.tests)}." if context.tests else ""
    test_commands = [item for item in context.commands if re.search(r"\b(?:pytest|cargo test|go test|npm test|npm run test)\b", item.text)]
    test_commands.extend(npm_scripts(context, {"test"}))
    stack = claims(assessment.stack) or dep_list(context.manifests)
    if context.languages:
        counts = ", ".join(f"{name} ({count})" for name, count in context.languages[:5])
        sample = repo_paths(context.entries or context.tests or context.tree, limit=3)
        if sample:
            stack = combine(stack, f"Source files by extension: {counts}. Representative files: {sample}.")
    workflow = source_locations(context, r"checkout|payment|ledger|settlement|billing|transaction", "Transaction and price-tracking implementation:")
    configured = facts(context, "env")
    source_training = source_locations(context, r"(?:train|predict|infer|model|analysis)", "Model execution entry points:")
    route_inference = bullets(cite(code(fact.text), (fact.path,)) for fact in context.facts
                              if fact.heading == "routes" and re.search(r"predict|inference|analyse|classif", fact.text, re.I))
    commands = [
        Reference(code_name + (f" → {target}" if target else ""), manifest.path)
        for manifest in context.manifests for code_name, target in manifest.cli if code_name
    ]
    if not commands:
        commands = [Reference(f"python {shlex.quote(fact.path)}", fact.path) for fact in context.facts
                    if fact.heading == "cli" and PurePosixPath(fact.path).name == "cli.py"]
    requirements_source = tuple(manifest.path for manifest in context.manifests
                                if manifest.kind in {"pubspec.yaml", "mobile"} or {"expo", "react-native"} & set(manifest.dependencies))
    data_notes = notes(context, r"data (handling|we store|storage|retention)|persistence", limit=2)
    storage_body = [item for item in context.facts if item.heading == "storage"]
    storage = bullets(cite(f"Uses {code(item.text)} for storage", (item.path,)) for item in storage_body[:5])
    if ext and "storage" in ext.permissions:
        browser_store = [item.path for item in context.facts if item.heading == "browser-storage"]
        storage = combine(storage, f"Browser-side storage is enabled in {link(ext.path)}."
                          + (f" Local writes are implemented in {repo_paths(browser_store)}." if browser_store else ""))
    feature_body = claims(assessment.features) or notes(context, r"features|capabilities", limit=4)
    if not feature_body and context.entries:
        feature_body = f"Implementation entry points: {repo_paths(context.entries, limit=5)}."
    body = {
        "overview": combine(cite(escape(purpose.text), purpose.paths) if purpose else "",
                            claims(assessment.audience)),
        "problem": cite(escape(problem.text), (problem.path,)) if problem else "",
        "features": feature_body,
        "financial-use-case": notes(context, r"financial use case|billing overview|payments overview") or
                              (cite(escape(problem.text), (problem.path,)) if problem else workflow),
        "sites": extension_sites(context, ext) if ext else "",
        "permissions": extension_permissions(ext) if ext else "",
        "transaction-workflow": notes(context, r"transaction workflow|payment flow|checkout workflow") or workflow or facts(context, "routes", 4),
        "architecture": combine(notes(context, r"architecture|how it works", 2), entry_points),
        "tech-stack": stack,
        "models": combine(facts(context, "models", 4), dep_list(context.manifests, AI_CLIENTS | ML_LIBRARIES)),
        "datasets": combine(notes(context, r"\bdatasets?\b|data sources"),
                            f"Repository datasets: {repo_paths(data_files)}." if data_files else ""),
        "training-inference": combine(notes(context, r"\btraining\b|\binference\b"),
                                      command_rows([item for item in context.commands if re.search(r"\b(?:train|predict|infer)[\w.-]*\.py\b", item.text)], 4),
                                      route_inference or source_training),
        "evaluation": combine(notes(context, r"evaluation|metrics|benchmarks"), facts(context, "metrics", 5)),
        "limitations": notes(context, r"limitations|known issues|unsupported"),
        "security-compliance": notes(context, r"security|compliance|privacy|works safely", 4),
        "data-handling": storage or data_notes,
        "mobile-platforms": f"Mobile build and dependency configuration: {refs(requirements_source)}." if requirements_source else "",
        "pipeline": combine(notes(context, r"pipeline stages|data flow"),
                            source_locations(context, r"ingest|transform|pipeline|etl|dags|flows", "Pipeline entry points:")),
        "api": facts(context, "routes"),
        "load-unpacked": (
            f"Open {code('chrome://extensions')}, enable **Developer mode**, choose **Load unpacked**, "
            f"and select the folder containing {link(ext.path)}."
        ) if ext else "",
        "installation": install(context),
        "usage": usage(context),
        "commands": combine(command_rows(commands), facts(context, "flags", 10)),
        "configuration": configured,
        "integrations": combine(notes(context, r"integrations|continuous integration"), ci),
        "deployment": deployment(context),
        "testing": combine(command_rows(test_commands), tests, ci),
    }
    if first_title:
        body["overview"] = combine(f"# {escape(context.name)}", body["overview"])
    return body


def render(context: Context, assessment: Assessment, readme: str, covered: set[str], existing: set[str]) -> dict[str, str]:
    categories = PLAN["categories"]
    selected = set(categories["general"])
    for category in (assessment.primary, *assessment.tags):
        selected.update(categories[category])
    titles = list(headings(readme))
    has_title = any(level == 1 for level, *_ in titles)
    manual_intro = any(note.path == "README.md" and note.heading in {"", context.name} for note in context.notes)
    first_title = not has_title and not readme.strip()
    if manual_intro:
        covered = covered | {"overview"}
    content = section_content(context, assessment, first_title)
    result = {}
    for section, metadata in SECTIONS.items():
        if section not in selected or not content[section] or (section in covered and section not in existing):
            continue
        heading = "" if section == "overview" and first_title else f"## {metadata['title']}"
        result[section] = combine(heading, content[section])
    return result
