import json
from pathlib import Path
import shlex
import subprocess
import sys

import pytest


TOOL = Path(__file__).resolve().parents[1]
ROOT = TOOL.parents[1]
sys.path.insert(0, str(TOOL))

import claude
from classifier import CATEGORIES, classify
from staged_diff import DIFF_OPTIONS, parse_diff, read_changes


def git(*args, check=True, env=None):
    return subprocess.run(
        ["git", *args], check=check, capture_output=True, text=True, encoding="utf-8", env=env,
    )


def write(path, content):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode("utf-8") if isinstance(content, str) else content)


def stage(files):
    for path, content in files.items():
        write(path, content)
    git("add", "--", *files)


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    for name in ("ANTHROPIC_API_KEY", "WHACK_SKIP", "WHACK_STRICT", "GIT_EDITOR",
                 "GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(name, raising=False)
    git("init", "-q", "-b", "main")
    git("config", "core.hooksPath", ".git/hooks")
    git("config", "user.name", "Test Developer")
    git("config", "user.email", "developer@example.test")
    git("config", "commit.gpgsign", "false")
    git("config", "commit.cleanup", "strip")
    git("config", "core.commentChar", "#")
    git("config", "core.autocrlf", "false")
    stage({"src/checkout.py": "def total(subtotal):\n    return subtotal\n",
           "src/invoice.py": "def invoice():\n    return 'invoice'\n"})
    git("commit", "-qm", "initial checkout")
    return tmp_path


@pytest.mark.parametrize(("prefix", "files"), [
    ("whack", {"src/yatra_fare_adapter.py": "def adapt_yatra_fare(quote):\n    return quote.total\n"}),
    ("unbreak", {"src/checkout.py": "def total(subtotal):\n    if subtotal is None:\n"
                                  "        return 0  # fix guest checkout\n    return subtotal\n"}),
    ("polish", {"src/components/FareCard.tsx": "export function FareCard() { return <aside />; }\n"}),
    ("brainwave", {"src/embeddings/search.py": "def encode_ticket(ticket):\n    return model.encode(ticket)\n"}),
    ("experiment", {"experiments/seat_map.py": "def simulate_seat_map():\n    return []\n"}),
    ("scribble", {"docs/installation.md": "# Install\nRun the installer before enabling hooks.\n"}),
    ("tune", {"src/checkout.py": "from functools import lru_cache\n\n@lru_cache\n"
                               "def total(subtotal):\n    return subtotal\n"}),
    ("checkpoint", {"src/checkout_test.py": "def test_guest_total():\n    assert total(0) == 0\n"}),
])
def test_each_category(repo, prefix, files):
    stage(files)
    result = classify(read_changes())
    assert set(result.scores) == set(CATEGORIES)
    assert result.scores[prefix] > 0
    assert result.prefix == prefix
    assert result.description == result.description.lower()
    assert len(result.description) <= 60


def test_pure_rename_scores_as_refactor(repo):
    git("mv", "src/invoice.py", "src/invoice_renderer.py")
    result = classify(read_changes())
    assert result.subject == "blueprint: move invoice renderer"
    assert result.files[0].change.old_path == "src/invoice.py"


def test_existing_file_with_new_route_scores_as_feature(repo):
    stage({"src/routes.py": "router.get('/status', status)\n"})
    git("commit", "-qm", "status route")
    stage({"src/routes.py": "router.get('/status', status)\nrouter.get('/fare-quote', quote)\n"})
    assert classify(read_changes()).subject == "whack: add GET fare-quote endpoint"


@pytest.mark.parametrize(("revision", "title", "expected"), [
    ("5af1d77ad85a3e384a9ba9a4d1f61174d4036b18", "Add traveller profile to Chrome extension", "whack"),
    ("0295869f84126888057cbc3a849809e028f4a1d0", "Add POST /lookahead-result", "whack"),
    ("99a4fa6dbe656c6c2b791045af872760d5ac632f", "Tidy the README test notes", "scribble"),
    ("4356d4ae0699b9af8339ebd39966706ab391147e", "Accept discount lines in POST /lookahead-result", "unbreak"),
], ids=["traveller-profile", "lookahead-endpoint", "readme-test-notes", "lookahead-discounts"])
def test_classification_replays_main_history(revision, title, expected):
    parent = f"{revision}^"
    source = ["git", "-C", str(ROOT)]
    if git("-C", str(ROOT), "cat-file", "-e", parent, check=False).returncode:
        pytest.skip(f"History for {revision[:7]} is unavailable in this checkout")
    assert git("-C", str(ROOT), "show", "-s", "--format=%s", revision).stdout.startswith(title)
    patch = subprocess.check_output([*source, "diff", parent, revision, *DIFF_OPTIONS])
    result = classify(parse_diff(patch))
    assert result.prefix == expected, result.subject
    if title.startswith("Add POST"):
        assert result.description == "add POST lookahead-result endpoint"


def test_plain_script_and_typescript_declarations(repo):
    stage({
        "extension/checkout.ts": (
            "export const defaultFare = 10;\n"
            "function quoteFare() { return defaultFare; }\n"
            "async function loadQuote() { return quoteFare(); }\n"
            "const renderQuote = (quote: number) => quote.toString();\n"
            "let formatFare = async (fare: number): Promise<string> => fare.toFixed(2);\n"
            "const submitQuote = function (quote: number) { return quote; };\n"
            "class Checkout {\n"
            "  async startCheckout(quote: number): Promise<number> {\n"
            "    if (quote < 0) { return 0; }\n"
            "    return quote;\n"
            "  }\n"
            "}\n"
            "chrome.runtime.onMessage.addListener((request) => loadQuote());\n"
        ),
    })
    result = classify(read_changes())
    assert {item.name for item in result.files[0].declarations} == {
        "defaultFare", "quoteFare", "loadQuote", "renderQuote", "formatFare", "submitQuote",
        "Checkout", "startCheckout", "runtime message listener",
    }
    assert result.prefix == "whack"


@pytest.mark.parametrize("new_file", [True, False], ids=["new-script", "large-modified-script"])
def test_continue_feature_outweighs_small_html_edit(repo, new_file):
    baseline = "const ledger = [];\n"
    initial = {"extension/popup.html": "<main>Review fare</main>\n"}
    if not new_file:
        initial["extension/ledger.js"] = baseline
    stage(initial)
    git("commit", "-qm", "show fare review")
    workflow = (
        "function continueCheckout(fare) {\n"
        "  try {\n"
        "    if (fare === null) { return; }\n"
        + "    ledger.push(fare);\n" * 200
        + "  } catch (error) { return; }\n}\n"
    )
    stage({
        "extension/ledger.js": baseline + workflow,
        "extension/popup.html": initial["extension/popup.html"] + "<button>Continue</button>\n",
    })
    result = classify(read_changes())
    assert result.scores["unbreak"] == 0
    assert result.scores["whack"] > result.scores["polish"]
    assert result.subject == "whack: add continue checkout in extension ledger"


def test_small_null_check_in_modified_file_scores_as_bug_fix(repo):
    stage({"src/checkout.py": "def total(subtotal):\n    if subtotal is None:\n"
                              "        return 0\n    return subtotal\n"})
    assert classify(read_changes()).prefix == "unbreak"


def test_numbered_document_title_uses_meaningful_name(repo):
    stage({"docs/08-real-site-recon.md": "# Reconnaissance\n"})
    assert classify(read_changes()).subject == "scribble: document real site recon"


def test_largest_new_declaration_names_feature(repo):
    stage({"src/checkout.js": "function quote() { return 1; }\n"
                              "function calculateFare() {\n"
                              "  const subtotal = quote();\n"
                              "  const taxes = subtotal * 0.2;\n"
                              "  return subtotal + taxes;\n}\n"})
    assert classify(read_changes()).subject == "whack: calculate fare in checkout"


def test_supporting_docs_and_tests_stay_with_feature(repo):
    stage({
        "src/yatra_fare_adapter.py": "def adapt_yatra_fare(quote):\n    return quote.total\n",
        "docs/yatra_fares.md": "# Yatra fares\nUse the adapter to read a quote.\n",
        **{f"tests/test_yatra_{variant}.py": "def test_quote():\n    assert True\n"
           for variant in range(12)},
    })
    result = classify(read_changes())
    assert result.subject == "whack: adapt yatra fare"
    assert result.scores["scribble"] == result.scores["checkpoint"] == 1
    assert result.groups == {}
    assert {file.prefix for file in result.files} == {"scribble", "checkpoint", "whack"}


def test_unrelated_changes_get_split_groups(repo):
    stage({
        "src/yatra_fare_adapter.py": "def adapt_yatra_fare(quote):\n    return quote.total\n",
        "docs/releases.md": "# Releases\nTag the version before publishing.\n",
        "tests/test_invoice.py": "def test_invoice_number():\n    assert True\n",
    })
    result = classify(read_changes())
    assert result.prefix == "whack"
    assert result.groups == {
        "checkpoint": ["tests/test_invoice.py"],
        "scribble": ["docs/releases.md"],
        "whack": ["src/yatra_fare_adapter.py"],
    }
    assert {prefix for prefix, _ in result.secondary} == {"scribble", "checkpoint"}


def test_close_scores_prefer_more_specific_category(repo):
    stage({"src/prompt_cache.py": "def render_prompt():\n    return cache.get('prompt')\n",
           "docs/operations.md": "# Operations\nRotate production logs daily.\n"})
    result = classify(read_changes())
    assert result.prefix == "brainwave"
    assert result.scores["whack"] > 0
    assert {prefix for prefix, _ in result.secondary} >= {"whack", "scribble"}
    # A close bug-fix signal wins even when feature evidence has more points.
    stage({"src/checkout.py": "def total(subtotal):\n    return subtotal\n\n"
                              "def safe_total(subtotal):\n    return subtotal or 0  # fix missing totals\n"})
    patched = next(file for file in classify(read_changes()).files if file.change.path == "src/checkout.py")
    assert patched.prefix == "unbreak"


def test_staged_index_ignores_worktree_changes(repo):
    stage({"docs/operations.md": "# Staged documentation\n"})
    write("docs/operations.md", "private work in progress\n")
    write("src/untracked.py", "def untracked(): pass\n")
    changes = read_changes()
    assert [(change.path, change.lines) for change in changes] == [
        ("docs/operations.md", [("+", "# Staged documentation")]),
    ]


def test_claude_summary_filters_both_rename_paths_and_limits_payload(repo):
    stage({"credentials-old.txt": "rename secret\n", "old-safe.txt": "reverse rename secret\n"})
    git("commit", "-qm", "fixtures")
    git("mv", "credentials-old.txt", "renamed-to-safe.txt")
    git("mv", "old-safe.txt", "backup.pem")
    stage({
        ".env.local": "env secret\n",
        "config/API-KEYS.json": "api key secret\n",
        "nested/credentials/settings.json": "nested secret\n",
        "package-lock.json": "npm lock content\n",
        "pnpm-lock.yaml": "yarn lock content\n",
        "go.sum": "go lock content\n",
        "data/blob.dat": b"\0binary payload",
        "visible.txt": "\n".join(f"line {number}" for number in range(300)) + "\n",
    })
    summary = claude.diff_summary(read_changes())
    assert summary.startswith("A visible.txt (+300 -0)\n")
    assert "+line 199\n" in summary and "+line 200" not in summary
    for forbidden in ("secret", ".env", "blob.dat", "lock", "go.sum", ".pem", "renamed-to-safe"):
        assert forbidden not in summary
    stage({"another.txt": "x" * 2001 + "\n" + ("y" * 1000 + "\n") * 200})
    assert len(claude.diff_summary(read_changes())) == 12_000


def test_claude_refines_from_a_valid_response(repo, monkeypatch):
    stage({"src/yatra_fare_adapter.py": "def adapt(quote):\n    return quote.total\n"})
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    changes = read_changes()

    def fake_worker(command, **options):
        assert command[-1] == "--request"
        assert options["timeout"] == 8
        assert options["input"].startswith(b"A src/yatra_fare_adapter.py (+2 -0)")
        payload = {
            "prefix": "whack", "description": "add yatra fare mapping", "confidence": 0.9,
            "secondary": [{"prefix": "blueprint", "reason": "introduces an adapter"}],
            "split_suggestion": None,
        }
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps(payload).encode())

    monkeypatch.setattr(claude.subprocess, "run", fake_worker)
    result = claude.refine(classify(changes), changes)
    assert result.subject == "whack: add yatra fare mapping"
    assert result.secondary == [("blueprint", "introduces an adapter")]


@pytest.mark.parametrize("failure", [b"not JSON", b'{"prefix":"invalid"}', None])
def test_claude_errors_leave_offline_suggestion(repo, monkeypatch, failure):
    stage({"src/yatra_fare_adapter.py": "def adapt(quote):\n    return quote.total\n"})
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    changes = read_changes()

    def fake_worker(command, **options):
        if failure is None:
            raise subprocess.TimeoutExpired(command, options["timeout"])
        return subprocess.CompletedProcess(command, 0, stdout=failure)

    monkeypatch.setattr(claude.subprocess, "run", fake_worker)
    suggestion = classify(changes)
    assert claude.refine(suggestion, changes) is suggestion
    assert suggestion.subject == "whack: add yatra fare adapter"


@pytest.fixture
def hooked(repo):
    git("config", "core.hooksPath", (ROOT / ".githooks").as_posix())
    stage({"src/yatra_fare_adapter.py": "def adapt_yatra_fare(quote):\n    return quote.total\n"})
    return repo


def mock_editor(repo, code):
    editor = repo / "editor.py"
    editor.write_text("from pathlib import Path\nimport sys\npath = Path(sys.argv[1])\n" + code)
    return [
        "-c", f"core.editor='{Path(sys.executable).as_posix()}' '{editor.as_posix()}'",
    ]


def test_editor_gets_subject_scores_and_file_reasons(hooked):
    stage({"docs/yatra_fares.md": "# Yatra fares\n",
           "tests/test_yatra_fare_adapter.py": "def test_quote():\n    assert True\n"})
    editor = mock_editor(hooked, "Path('editor-transcript').write_bytes(path.read_bytes())\n")
    git(*editor, "commit", "-q")
    transcript = Path("editor-transcript").read_text()
    assert transcript.startswith("whack: adapt yatra fare\n")
    assert "# Scores:" in transcript and "# Runner-up categories:" in transcript
    assert "#   docs/yatra_fares.md -> scribble (documentation path, supports " in transcript
    assert git("log", "-1", "--format=%B").stdout.strip() == "whack: adapt yatra fare"


def test_editor_split_command_handles_literal_paths_without_head(repo):
    git("switch", "--orphan", "root")
    git("config", "core.hooksPath", (ROOT / ".githooks").as_posix())
    stage({"src/fare [adapter].py": "def adapt_fare(quote):\n    return quote.total\n",
           "docs/release notes.md": "# Releases\nTag the version before publishing.\n"})
    editor = mock_editor(
        repo, "Path('editor-transcript').write_bytes(path.read_bytes())\nsys.exit(1)\n",
    )
    result = git(*editor, "commit", "-q", check=False)
    assert result.returncode != 0
    transcript = Path("editor-transcript").read_text()
    commands = [line.removeprefix("#     ") for line in transcript.splitlines()
                if line.startswith("#     git restore --staged ")]
    assert len(commands) == 2
    command = next(command for command in commands if "release notes.md" in command)
    git(*shlex.split(command)[1:])
    assert git("diff", "--cached", "--name-only").stdout.strip() == "src/fare [adapter].py"


def test_message_prefix_and_trailers(hooked):
    message = "add fare adapter\n\nExplain the quote mapping.\n\nCo-Authored-By: Pat <pat@example.test>"
    result = git("commit", "-qm", message)
    assert "wHACKiest: added prefix: whack: add fare adapter" in result.stderr
    assert git("log", "-1", "--format=%B").stdout.strip() == "whack: " + message


def test_signoff_is_kept_with_generated_subject(hooked):
    editor = mock_editor(hooked, "assert 'Signed-off-by: Test Developer' in path.read_text()\n")
    git(*editor, "commit", "-qs")
    assert git("log", "-1", "--format=%B").stdout.strip() == (
        "whack: adapt yatra fare\n\nSigned-off-by: Test Developer <developer@example.test>"
    )


def test_trailer_only_message_gets_its_own_subject(hooked):
    trailer = "Co-Authored-By: Pat <pat@example.test>"
    git("commit", "-qm", trailer)
    assert git("log", "-1", "--format=%B").stdout.strip() == f"whack: adapt yatra fare\n\n{trailer}"


def test_already_prefixed_message_stays_as_written(hooked, monkeypatch):
    monkeypatch.setenv("WHACK_STRICT", "1")
    result = git("commit", "-qm", "polish: revise fare labels")
    assert result.stderr == ""
    assert git("log", "-1", "--format=%s").stdout.strip() == "polish: revise fare labels"


def test_strict_rejects_and_skip_overrides(hooked, monkeypatch):
    monkeypatch.setenv("WHACK_STRICT", "1")
    result = git("commit", "-qm", "add fare adapter", check=False)
    assert result.returncode != 0
    assert "Suggested subject: whack: adapt yatra fare" in result.stderr
    monkeypatch.setenv("WHACK_SKIP", "1")
    git("commit", "-qm", "add fare adapter")
    assert git("log", "-1", "--format=%s").stdout.strip() == "add fare adapter"


def test_validator_rejects_bad_editor_subject(hooked):
    editor = mock_editor(hooked, "path.write_text('bad subject\\n')\n")
    result = git(*editor, "commit", "-q", check=False)
    assert result.returncode != 0
    assert "use <prefix>: <description>" in result.stderr
    assert git("log", "-1", "--format=%s").stdout.strip() == "initial checkout"


def test_custom_comment_prefix(hooked):
    editor = mock_editor(hooked, "assert '! Scores:' in path.read_text()\n")
    git("config", "core.commentChar", "!")
    git(*editor, "commit", "-q")
    assert git("log", "-1", "--format=%B").stdout.strip() == "whack: adapt yatra fare"


def test_merge_keeps_custom_subject_in_strict_mode(hooked, monkeypatch):
    git("switch", "-qc", "feature")
    git("commit", "-qm", "whack: add fare adapter")
    git("switch", "-q", "main")
    monkeypatch.setenv("WHACK_STRICT", "1")
    git("merge", "--no-ff", "--no-commit", "feature")
    git("commit", "-qm", "combine branches")
    assert git("log", "-1", "--format=%s").stdout.strip() == "combine branches"


def test_squash_commit_keeps_subject(hooked, monkeypatch):
    git("switch", "-qc", "feature")
    git("commit", "-qm", "whack: add fare adapter")
    git("switch", "-q", "main")
    git("merge", "--squash", "feature")
    monkeypatch.setenv("WHACK_STRICT", "1")
    git("commit", "-qm", "squash the feature")
    assert git("log", "-1", "--format=%s").stdout.strip() == "squash the feature"


def test_amend_reuses_existing_subject(hooked):
    git("commit", "--amend", "--no-edit", "-q")
    assert git("log", "-1", "--format=%s").stdout.strip() == "initial checkout"


def test_message_only_amend_keeps_supplied_subject_in_strict_mode(hooked, monkeypatch):
    git("commit", "-qm", "whack: add fare adapter")
    tree = git("rev-parse", "HEAD^{tree}").stdout
    monkeypatch.setenv("WHACK_STRICT", "1")
    message = "clarify the fare adapter\n\nCo-Authored-By: Pat <pat@example.test>"
    result = git("commit", "--amend", "-qm", message)
    assert result.stderr == ""
    assert git("log", "-1", "--format=%B").stdout.strip() == message
    assert git("rev-parse", "HEAD^{tree}").stdout == tree


@pytest.mark.parametrize("subject", ["fixup! initial checkout", "Revert \"initial checkout\""])
def test_standard_git_subjects_pass(hooked, subject):
    git("commit", "-qm", subject)
    assert git("log", "-1", "--format=%s").stdout.strip() == subject
