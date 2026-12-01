"""Score staged changes and suggest a concrete commit subject."""

from collections import defaultdict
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
KEYWORDS = {
    "unbreak": (7, r"\b(?:fix(?:es|ed)?|bug|regression|workaround|null[-_ ]check)\b",
                "bug-fix wording"),
    "tune": (8, r"\b(?:cach(?:e|ed|ing)|memo(?:ize|ized|ization)?|batch(?:ing)?|lazy)\b"
             r"|\bO\([^)]+\)|\b(?:useMemo|lru_cache|lazyLoad)\b", "performance wording"),
    "experiment": (8, r"\b(?:prototype|spike|poc|experimental)\b",
                   "experiment wording"),
    "blueprint": (7, r"\b(?:refactor|restructure|extract helper|deduplicate|consolidate)\b",
                  "refactoring wording"),
}
STRUCTURE = re.compile(
    r"^\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:const|let|function|class)\s+"
    r"|(?:async\s+)?(?:def|class)\s+|pub\s+(?:async\s+)?(?:fn|struct)\s+)"
    r"([A-Za-z]\w*)"
)
ROUTE = re.compile(
    r"""\b(?:app|router|route)\.(?:get|post|put|patch|delete|route)\(\s*['"](/[^'"]*)"""
)
VERBS = {
    "whack": "add", "unbreak": "fix", "polish": "refine", "brainwave": "update",
    "experiment": "prototype", "blueprint": "refactor", "scribble": "document",
    "tune": "optimize", "checkpoint": "test",
}


@dataclass
class FileScore:
    change: Change
    scores: dict[str, int] = field(default_factory=lambda: dict.fromkeys(CATEGORIES, 0))
    reasons: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))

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
    scores: dict[str, int]
    files: list[FileScore]
    secondary: list[tuple[str, str]]
    groups: dict[str, list[str]]
    claude_note: str = ""

    @property
    def subject(self) -> str:
        return f"{self.prefix}: {self.description}"


def rank(scores: dict[str, int]) -> list[str]:
    by_score = sorted(SPECIFICITY, key=scores.get, reverse=True)
    highest = scores[by_score[0]]
    close = max(2, highest // 10)
    winner = next(
        (prefix for prefix in SPECIFICITY if scores[prefix] > 0 and highest - scores[prefix] <= close),
        "whack",
    )
    return [winner, *(prefix for prefix in by_score if prefix != winner and scores[prefix] > 0)]


def words(value: str) -> list[str]:
    separated = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", value)
    return re.findall(r"[^\W_]+", separated.lower())


def declarations(change: Change) -> list[str]:
    added, removed = [], set()
    for sign, line in change.lines:
        match = STRUCTURE.search(line) or ROUTE.search(line)
        if match and sign == "+":
            added.append(match[1])
        elif match:
            removed.add(match[1])
    return [name for name in added if name not in removed]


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
    if re.search(r"\btry\s*[:{]|\bcatch\s*\(|\bexcept\b|"
                 r"\b(?:is(?: not)? None|[!=]==?\s*(?:null|undefined))\b", added):
        result.add("unbreak", 4, "added error handling or a null check")
    if declarations(change):
        result.add("whack", 7, "new declaration or route")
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
    names = {name for name in declarations(right.change) if len(name) >= 4}
    return any(len(term) >= 4 and term in references for term in right_terms) or any(
        name in text for name in names
    )


def file_subject(change: Change) -> str:
    path = PurePosixPath(change.path)
    tokens = [word for word in words(path.stem) if word not in {"test", "tests", "spec"}]
    if not tokens or set(tokens) <= GENERIC_WORDS or path.stem.lower() in {"readme", "__init__"}:
        parents = [word for word in words(path.parent.name) if word not in GENERIC_WORDS]
        tokens = parents or tokens
    return " ".join(tokens) or " ".join(words(path.name)) or "staged change"


def describe(prefix: str, files: list[FileScore]) -> str:
    if not files:
        return "record empty commit"
    primary = max(files, key=lambda file: (
        file.prefix == prefix, file.scores[prefix], file.change.status != "D",
        file.change.added + file.change.removed,
    ))
    change = primary.change
    target = file_subject(change)
    verb = VERBS[prefix]
    if prefix == "blueprint" and change.status == "R":
        verb = "move"
    elif change.status == "D":
        verb = "remove"
    elif prefix == "whack" and change.status != "A":
        names = declarations(change)
        if names:
            target = " ".join(words(names[0])) or target
        else:
            verb = "update"
    elif prefix == "brainwave" and change.status == "A":
        verb = "add"
    elif prefix == "scribble" and PurePosixPath(change.path).stem.lower() == "readme":
        verb, target = "update", f"{target} readme" if target != "readme" else target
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
    scores = dict.fromkeys(CATEGORIES, 0)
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
                scores[prefix] += points
        buckets[(owner or file).prefix].append(file)
    for option in supporting:
        scores[option] = max(1, scores[option])
    prefix, *alternatives = rank(scores)
    secondary = [
        (option, next(reason for file in files for reason in file.reasons[option]))
        for option in alternatives[:3]
    ]
    return Suggestion(prefix, describe(prefix, files), scores, files, secondary, split_groups(buckets))
