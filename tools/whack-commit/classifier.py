"""Score staged changes and suggest a concrete commit subject."""

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import PurePosixPath
import re

from staged_diff import Change


SPECIFICITY = (
    "brainwave", "unbreak", "whack", "polish", "tune", "experiment",
    "blueprint", "checkpoint", "scribble",
)
CATEGORIES = {
    "whack": "new features",
    "unbreak": "bug fixes",
    "polish": "UI and UX",
    "brainwave": "AI and ML",
    "experiment": "experiments and prototypes",
    "blueprint": "architecture and refactoring",
    "scribble": "documentation",
    "tune": "performance",
    "checkpoint": "testing and validation",
}
SUPPORT = {"scribble", "checkpoint"}
GENERIC_WORDS = set(
    "app code component components config doc docs documentation file files guide index "
    "init main module readme screen script spec src test tests testing tools ui view".split()
)
JAVASCRIPT = {".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx"}
KEYWORDS = {
    "unbreak": (7, r"\b(?:fix(?:es|ed)?|bug|regression|workaround)\b",
                "bug-fix wording"),
    "tune": (8, r"\b(?:cach(?:e|ed|ing)|memo(?:ize|ized|ization)?|batch(?:ing)?|lazy)\b"
             r"|\bO\([^)]+\)|\b(?:useMemo|lru_cache|lazyLoad)\b", "performance wording"),
    "experiment": (8, r"\b(?:prototype|spike|poc|experimental)\b",
                   "experiment wording"),
    "blueprint": (7, r"\b(?:refactor|restructure|extract helper|deduplicate|consolidate)\b",
                  "refactoring wording"),
}
STRUCTURE = re.compile(
    r"^[ \t]*(?:export[ \t]+(?:default[ \t]+)?)?"
    r"(?:(?:async[ \t]+)?(?:def[ \t]+|function(?=[ \t*])[ \t]*\*?[ \t]*)"
    r"|class[ \t]+|pub[ \t]+(?:async[ \t]+)?(?:fn|struct)[ \t]+)"
    r"([A-Za-z_$][\w$]*)(?=[ \t(<:{]|\Z)"
    r"|^[ \t]*(?:export[ \t]+)?(?:const|let)[ \t]+([A-Za-z_$][\w$]*)"
    r"[ \t]*(?::[ \t]*[^=]+)?=[ \t]*(?:async[ \t]+)?"
    r"(?:function\b|(?:\([^\n]*\)|[\w$]+)[ \t]*(?::[ \t]*[^=]+)?[ \t]*=>)",
)
EXPORTED_BINDING = re.compile(r"^[ \t]*export[ \t]+(?:const|let)[ \t]+([A-Za-z_$][\w$]*)")
METHOD = re.compile(
    r"^[ \t]*(?:(?:static|async|get|set|public|private|protected|override)[ \t]+)*"
    r"(#?[A-Za-z_$][\w$]*)[ \t]*(?:<[^>]+>)?\([^;\n]*\)"
    r"[ \t]*(?::[ \t]*[^={]+)?[ \t]*\{"
)
CONTROL_WORDS = {"if", "for", "while", "switch", "catch", "with", "function"}
LISTENER = re.compile(r"^[ \t]*chrome\.runtime\.onMessage\.addListener\(")
ROUTE = re.compile(
    r"""^[ \t]*@?(?:app|router|route)\.(get|post|put|patch|delete|head|options|route)"""
    r"""\(\s*['"](/[^'"]*)['"]"""
)
ERROR_HANDLING = re.compile(
    r"\b(?:try\s*[:{]|catch\s*\(|except\b|null[-_ ]check|is(?: not)? None\b)"
    r"|[!=]==?\s*(?:null|undefined)\b|\b(?:null|undefined)\s*[!=]==?"
)
VALIDATION_BOUND = re.compile(
    r"\b(\w+)[ \t]*:[^=\n]+=\s*Field\([^)]*\b(?:ge|gt|le|lt|min_length|max_length)\s*="
)
COMPARISON_GUARD = re.compile(r"^[ \t]*if\b.*(?:<=|>=|<|>)\s*-?\d")
PATCH_IDENTIFIER = re.compile(
    r"""(?:^[ \t]*(?:(?:const|let|var)[ \t]+)?(\w+)[ \t]*(?::[^=]+)?=(?!=)"""
    r"""|\bid=['"]([^'"]+)['"])"""
)
DOC_LABEL = re.compile(r"^(?:#{1,6} +(.+)|\*\*([^*]+)\*\*)")
VERBS = {
    "whack": "add", "unbreak": "fix", "polish": "refine", "brainwave": "update",
    "experiment": "prototype", "blueprint": "refactor", "scribble": "document",
    "tune": "optimize", "checkpoint": "test",
}
DECLARATION_VERBS = {
    "adapt", "add", "append", "apply", "build", "calculate", "check", "create", "find",
    "get", "handle", "initialize", "load", "make", "open", "read", "render", "save",
    "send", "show", "start", "update", "validate",
}


@dataclass(frozen=True)
class Declaration:
    name: str
    size: int
    method: str = ""


@dataclass
class FileScore:
    change: Change
    scores: dict[str, int] = field(default_factory=lambda: dict.fromkeys(CATEGORIES, 0))
    reasons: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))
    declarations: list[Declaration] = field(default_factory=list)

    @property
    def weight(self) -> float:
        return min(1 + (self.change.added + self.change.removed) / 20, 4)

    def add(self, prefix: str, points: int, reason: str) -> None:
        self.scores[prefix] += points
        self.reasons[prefix].append(reason)

    @property
    def prefix(self) -> str:
        return rank(self.scores)[0]


@dataclass
class Suggestion:
    prefix: str
    description: str
    scores: dict[str, float]
    files: list[FileScore]
    secondary: list[tuple[str, str]]
    groups: dict[str, list[str]]
    claude_note: str = ""

    @property
    def subject(self) -> str:
        return f"{self.prefix}: {self.description}"


def close_range(highest: float) -> float:
    return max(2, highest * 0.10)


def rank(scores: Mapping[str, float]) -> list[str]:
    by_score = sorted(SPECIFICITY, key=scores.get, reverse=True)
    highest = scores[by_score[0]]
    close = close_range(highest)
    winner = next(
        (prefix for prefix in SPECIFICITY if scores[prefix] > 0 and highest - scores[prefix] <= close),
        "whack",
    )
    return [winner, *(prefix for prefix in by_score if prefix != winner and scores[prefix] > 0)]


def words(value: str) -> list[str]:
    separated = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", value)
    return re.findall(r"[^\W_]+", separated.lower())


def declaration_name(line: str, javascript: bool) -> tuple[str, str] | None:
    route = ROUTE.match(line)
    if route:
        return route[2], route[1]
    named = STRUCTURE.match(line)
    if named:
        return named[1] or named[2], ""
    if javascript:
        binding = EXPORTED_BINDING.match(line)
        if binding:
            return binding[1], ""
        if LISTENER.match(line):
            return "runtime message listener", ""
        method = METHOD.match(line)
        if method and method[1] not in CONTROL_WORDS:
            return method[1], ""
    return None


def hunk_lines(change: Change) -> list[list[tuple[str, str]]]:
    return [change.lines[hunk.offset:hunk.offset + hunk.size] for hunk in change.hunks] or [change.lines]


def declarations(change: Change) -> list[Declaration]:
    javascript = PurePosixPath(change.path).suffix.lower() in JAVASCRIPT
    added = []
    removed = set()
    for hunk in hunk_lines(change):
        lines = [line for sign, line in hunk if sign == "+" and line.strip()]
        active = []
        for index, line in enumerate(lines):
            indent = len(line) - len(line.lstrip())
            while active and active[-1][0] >= indent:
                _, start, name, method = active.pop()
                added.append(Declaration(name, index - start, method))
            declaration = declaration_name(line, javascript)
            if declaration:
                active.append((indent, index, *declaration))
        for _, start, name, method in active:
            added.append(Declaration(name, len(lines) - start, method))
        for sign, line in hunk:
            if sign == "-":
                name = declaration_name(line, javascript)
                if name:
                    removed.add(name)
    return [item for item in added if (item.name, item.method) not in removed]


def bug_fix_signals(change: Change, result: FileScore) -> None:
    if change.status != "M" or change.added > 30:
        return
    error_handling = False
    validation = False
    for hunk in hunk_lines(change):
        if len(hunk) > 12:
            continue
        added = [line for sign, line in hunk if sign == "+"]
        removed = [line for sign, line in hunk if sign == "-"]
        error_handling |= any(ERROR_HANDLING.search(line) for line in added)
        old_bounds = {match[1] for line in removed if (match := VALIDATION_BOUND.search(line))}
        validation |= any(
            match[1] in old_bounds for line in added if (match := VALIDATION_BOUND.search(line))
        ) or (any(COMPARISON_GUARD.match(line) for line in removed) and any(
            re.match(r"^[ \t]*if\b", line) for line in added
        ))
    if error_handling:
        result.add("unbreak", 4, "small hunk adds error handling or a null check")
    if validation:
        result.add("unbreak", 8, "changed an existing validation bound or comparison guard")


def score_file(change: Change) -> FileScore:
    result = FileScore(change)
    path = PurePosixPath(change.path.lower())
    name = path.name
    tokens = set(words(change.path))
    path_dirs = set(path.parts[:-1])
    if change.status == "R" and change.added == change.removed == 0:
        result.add("blueprint", 12, "move with no line changes")
        return result
    if (path_dirs & {"test", "tests", "__tests__", "spec", "specs", "e2e"}
            or re.search(r"(?:^test[_-]|[_.-](?:test|spec)\.)", name)):
        result.add("checkpoint", 10, "test or spec path")
        return result
    if (path.suffix in {".md", ".mdx", ".rst", ".adoc"}
            or path_dirs & {"docs", "documentation"}
            or path.stem in {"readme", "changelog", "contributing"}):
        result.add("scribble", 10, "documentation path")
        return result

    if (path.suffix in {".css", ".scss", ".sass", ".less", ".html", ".vue", ".svelte", ".jsx", ".tsx"}
            or path_dirs & {"ui", "components", "views", "widgets", "styles", "templates"}):
        result.add("polish", 13, "UI path or extension")
    if tokens & {"ai", "ml", "model", "models", "train", "training", "prompt", "prompts",
                 "embedding", "embeddings", "llm", "claude", "inference"}:
        result.add("brainwave", 13, "AI or ML path")
    if tokens & {"experiment", "experiments", "prototype", "prototypes", "spike", "poc"}:
        result.add("experiment", 13, "experiment path")
    if change.status == "R":
        points = 11 if change.added == change.removed else 7
        result.add("blueprint", points, "renamed with line changes")
    if change.status == "D":
        result.add("blueprint", 4, "removed file")
    elif change.status in {"A", "C"}:
        result.add("whack", 3, "new file")

    added = "\n".join(line for sign, line in change.lines if sign == "+")
    if change.status == "M" and change.added == change.removed and change.added >= 2:
        removed_lines = {line.strip() for sign, line in change.lines if sign == "-" and line.strip()}
        moved_lines = {line.strip() for line in added.splitlines() if line.strip()} & removed_lines
        if len(moved_lines) >= max(2, change.added // 2):
            result.add("blueprint", 8, "existing lines moved with no net new lines")
    for prefix, (points, pattern, reason) in KEYWORDS.items():
        if re.search(pattern, added, re.IGNORECASE):
            result.add(prefix, points, reason)
    bug_fix_signals(change, result)
    result.declarations = declarations(change)
    if any(item.method for item in result.declarations):
        result.add("whack", 13, "new route")
    elif result.declarations:
        additional = 0 if result.scores["polish"] else min(2 * (len(result.declarations) - 1), 6)
        result.add("whack", 7 + additional, "new declarations")
    if not any(result.scores.values()):
        result.add("whack", 2, "general implementation change")
    return result


def related(left: FileScore, right: FileScore) -> bool:
    left_path = PurePosixPath(left.change.path)
    right_path = PurePosixPath(right.change.path)
    left_terms = set(words(f"{left_path.parent.name} {left_path.stem}")) - GENERIC_WORDS
    right_terms = set(words(f"{right_path.parent.name} {right_path.stem}")) - GENERIC_WORDS
    if left_terms & right_terms:
        return True
    if left.prefix not in SUPPORT:
        left, right = right, left
        right_terms = left_terms
    if left.prefix not in SUPPORT or right.prefix in SUPPORT:
        return False
    text = " ".join(line for sign, line in left.change.lines if sign == "+")
    references = set(words(text))
    right_terms.update(
        word for item in right.declarations for word in words(item.name)
        if word not in GENERIC_WORDS
    )
    javascript = PurePosixPath(right.change.path).suffix.lower() in JAVASCRIPT
    for hunk in right.change.hunks:
        declaration = declaration_name(hunk.heading, javascript)
        if declaration:
            right_terms.update(set(words(declaration[0])) - GENERIC_WORDS)
    return any(len(term) >= 4 and term in references for term in right_terms)


def patch_context(change: Change) -> str:
    javascript = PurePosixPath(change.path).suffix.lower() in JAVASCRIPT
    scope = []
    for hunk in sorted(change.hunks, key=lambda hunk: hunk.size, reverse=True):
        name = declaration_name(hunk.heading, javascript)
        if name:
            scope = words(name[0])
            if scope and scope[0] in DECLARATION_VERBS:
                scope = scope[1:]
            if set(scope) - GENERIC_WORDS:
                break
        heading = DOC_LABEL.match(hunk.heading)
        if heading:
            return " ".join(words(heading[1] or heading[2]))
    for sign, line in change.lines:
        if sign != "+":
            continue
        heading = DOC_LABEL.match(line)
        if heading:
            return " ".join(words(heading[1] or heading[2]))
        match = PATCH_IDENTIFIER.search(line)
        if match:
            tokens = words(match[1] or match[2])
            if len(tokens) > 1:
                return " ".join(dict.fromkeys(scope + tokens))
    return " ".join(scope)


def file_subject(change: Change) -> str:
    path = PurePosixPath(change.path)
    stem = re.sub(r"^\d+[\W_]+", "", path.stem)
    tokens = [word for word in words(stem) if word not in {"test", "tests", "spec"}]
    target = " ".join(tokens) or " ".join(words(path.name))
    folder = next((" ".join(words(part)) for part in reversed(path.parts[:-1])
                   if set(words(part)) - GENERIC_WORDS), "")
    context = patch_context(change) if len(tokens) <= 1 and change.status == "M" else ""
    if context and context != target:
        if path.suffix.lower() in {".md", ".mdx", ".rst", ".adoc"}:
            return f"{target} {context}" if target else context
        return context if set(words(target)) & set(words(context)) else f"{context} in {target}"
    if folder and not set(words(folder)) <= set(tokens):
        return f"{folder} {target}" if target else folder
    if len(tokens) == 1 and path.suffix.lower() not in {".md", ".mdx", ".rst", ".adoc"}:
        kind = "style" if path.suffix.lower() in {".css", ".scss", ".sass", ".less"} else "module"
        return f"{target} {kind}"
    return target or "staged change"


def describe(prefix: str, files: list[FileScore]) -> str:
    if not files:
        return "record empty commit"
    primary = max(files, key=lambda file: (
        file.prefix == prefix, file.scores[prefix] * file.weight, file.change.status != "D",
        file.change.added + file.change.removed,
    ))
    change = primary.change
    verb = VERBS[prefix]
    target = file_subject(change)
    candidates = [(item, file.change) for file in files if file.scores[prefix]
                  for item in file.declarations]
    new_route = max((item for item, _ in candidates if item.method),
                    key=lambda item: item.size, default=None)
    largest = max(candidates, key=lambda entry: (entry[0].size, len(entry[0].name)), default=None)
    if prefix == "blueprint" and change.status == "R":
        verb = "move"
    elif change.status == "D":
        verb = "remove"
    elif new_route:
        method = "" if new_route.method == "route" else f"{new_route.method.upper()} "
        path = new_route.name.strip("/").lower() or "root"
        path_limit = 60 - len(f"{verb} {method} endpoint")
        target = f"{method}{path[:path_limit]} endpoint"
    elif largest:
        declaration, owner = largest
        tokens = words(declaration.name)
        if tokens:
            target = " ".join(tokens)
            if len(tokens) == 1:
                subject = file_subject(owner)
                if target in DECLARATION_VERBS or target in words(subject):
                    target = subject
                else:
                    target = f"{target} in {subject}"
            else:
                path = PurePosixPath(owner.path)
                stem = words(path.stem)
                if set(stem) - GENERIC_WORDS and not set(stem) & set(tokens):
                    folder = words(path.parent.name)
                    context = folder + stem if set(folder) - GENERIC_WORDS else stem
                    target = f"{target} in {' '.join(dict.fromkeys(context))}"
            if prefix == "whack" and tokens[0] in DECLARATION_VERBS and target.startswith(tokens[0] + " "):
                verb, target = tokens[0], target[len(tokens[0]) + 1:]
    elif prefix == "whack" and change.status != "A":
        verb = "update"
    elif prefix == "brainwave" and change.status == "A":
        verb = "add"
    elif prefix == "scribble" and PurePosixPath(change.path).stem.lower() == "readme":
        verb = "update"
    description = f"{verb} {target}"
    if len(description) > 60:
        clipped = description[:60]
        description = clipped.rsplit(" ", 1)[0] if " " in clipped[len(verb) + 1:] else clipped
    return description


def split_groups(buckets: dict[str, list[FileScore]]) -> dict[str, list[str]]:
    groups: dict[str, list[FileScore]] = {}
    for prefix, files in buckets.items():
        linked = [group for group, members in groups.items() if any(
            related(left, right) for left in files for right in members
        )]
        if linked:
            first, *rest = linked
            groups[first].extend(files)
            for group in rest:
                groups[first].extend(groups.pop(group))
        else:
            groups[prefix] = list(files)
    if len(groups) < 2:
        return {}
    return {
        prefix: list(dict.fromkeys(
            path for file in files for path in (file.change.old_path, file.change.path) if path
        ))
        for prefix, files in groups.items()
    }


def classify(changes: list[Change]) -> Suggestion:
    files = [score_file(change) for change in changes]
    scores = dict.fromkeys(CATEGORIES, 0.0)
    implementation = [file for file in files if file.prefix not in SUPPORT]
    buckets: dict[str, list[FileScore]] = defaultdict(list)
    supporting = set()
    for file in files:
        owner = next(
            (other for other in implementation if file.prefix in SUPPORT and related(file, other)),
            None,
        )
        if owner:
            supporting.add(file.prefix)
            file.reasons[file.prefix].append(f"supports {owner.change.path}")
        else:
            for prefix, points in file.scores.items():
                scores[prefix] += points * file.weight
        buckets[(owner or file).prefix].append(file)
    for option in supporting:
        scores[option] = max(1, scores[option])
    prefix, *alternatives = rank(scores)
    secondary = [
        (option, next(reason for file in files for reason in file.reasons[option]))
        for option in alternatives[:3]
    ]
    return Suggestion(prefix, describe(prefix, files), scores, files, secondary, split_groups(buckets))
