import difflib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import classify
from collect import collect
from generate import generate
from markdown import blocks

FIXTURES = Path(__file__).parent / "fixtures"
MANUAL = "# Hand-written project\r\n\r\nKeep **my wording** and its whitespace.  \r\n\r\n## Contributing\r\nMy closing notes.\r\n"


@pytest.mark.parametrize(
    ("category", "sections", "evidence"),
    [
        ("ai-ml", ("Models", "Datasets", "Training and inference", "Evaluation metrics", "Limitations"), "train.py"),
        ("fintech", ("Financial use case", "Transaction workflow", "Security and compliance", "Data handling"), "docs/transactions.md"),
        ("web-app", ("Architecture", "Installation", "Usage", "Deployment"), "npm run dev"),
        ("developer-tool", ("Installation", "Commands and CLI reference", "Integrations", "Configuration"), "PACKCHECK_LIMIT"),
    ],
)
def test_fixture_categories_sections_preservation_and_idempotence(tmp_path, category, sections, evidence):
    repo = tmp_path / category
    shutil.copytree(FIXTURES / category, repo)
    readme = repo / "README.md"
    readme.write_bytes(MANUAL.encode())
    original = readme.read_bytes().decode()
    generated, primary, _ = generate(repo, original)
    assert primary == category
    assert all(f"## {title}\r\n" in generated for title in sections)
    assert evidence in generated
    assert "## Problem\r\n" in generated
    assert generated.endswith("## Contributing\r\nMy closing notes.\r\n")
    # Every byte of every original line remains, in order, including CRLF and trailing spaces.
    changes = difflib.SequenceMatcher(None, original.splitlines(keepends=True), generated.splitlines(keepends=True)).get_opcodes()
    assert all(operation in {"equal", "insert"} for operation, *_ in changes)
    readme.write_bytes(generated.encode())
    assert generate(repo, generated)[0] == generated


def test_new_readme_and_cli_dry_run(tmp_path):
    shutil.copytree(FIXTURES / "web-app", tmp_path, dirs_exist_ok=True)
    readme = tmp_path / "README.md"
    environment = {key: value for key, value in os.environ.items() if key not in {"ANTHROPIC_API_KEY", "GITHUB_OUTPUT"}}
    cli = [sys.executable, str(TOOLS / "generate.py"), "--repo", str(tmp_path)]
    first = subprocess.run([*cli, "--dry-run"], env=environment, capture_output=True, check=True)
    assert b"+++ b/README.md" in first.stdout
    assert b"# shift-board" in first.stdout
    assert not readme.exists()
    subprocess.run(cli, env=environment, capture_output=True, check=True)
    content = readme.read_bytes()
    second = subprocess.run([*cli, "--dry-run"], env=environment, capture_output=True, check=True)
    assert second.stdout == b""
    assert readme.read_bytes() == content


def test_problem_path_precedence_and_readme_fallback(tmp_path):
    statement = "## The Problem\nPeople need shorter queues at busy clinics.\n"
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "01-problem.md").write_text("# Problem\nA local report describes appointment booking.\n")
    override = tmp_path / "brief.txt"
    override.write_text("A hospital needs reminders for patients with an appointment.\n")
    assert collect(tmp_path, statement, "brief.txt").problem.path == "brief.txt"
    (tmp_path / "PROBLEM_STATEMENT.md").write_text("# Problem\nVisitors need reminders for clinic days.\n")
    (tmp_path / "PROBLEM.md").write_text("# Problem\nNurses need a calendar for weekly visits.\n")
    assert collect(tmp_path, statement).problem.path == "PROBLEM.md"
    (tmp_path / "PROBLEM.md").unlink()
    assert collect(tmp_path, statement).problem.path == "PROBLEM_STATEMENT.md"
    (tmp_path / "PROBLEM_STATEMENT.md").unlink()
    assert collect(tmp_path, statement).problem.path == "docs/01-problem.md"
    (tmp_path / "docs" / "01-problem.md").unlink()
    assert collect(tmp_path, statement).problem.text == "People need shorter queues at busy clinics."
    with pytest.raises(ValueError, match="inside the repository"):
        collect(tmp_path, statement, "../brief.txt")


def test_manual_sections_and_fenced_markers(tmp_path):
    shutil.copytree(FIXTURES / "web-app", tmp_path, dirs_exist_ok=True)
    readme = (
        "# Our application\n\nFeatures I wrote.\n\nFeatures\n--------\n\nThe exact description.\n\n"
        "## Getting started\n\nUse our existing steps.\n\n"
        "~~~md\n<!-- whack:readme:start:deployment -->\n### A literal example\n~~~\n\n"
        "End of file without newline."
    )
    generated, _, _ = generate(tmp_path, readme)
    assert generated.startswith("# Our application\n\nFeatures I wrote.\n\n")
    assert "~~~md\n<!-- whack:readme:start:deployment -->\n### A literal example\n~~~\n\nEnd of file without newline." in generated
    assert "features" not in blocks(generated)
    assert "installation" not in blocks(generated)
    assert "usage" not in blocks(generated)
    assert "deployment" in blocks(generated)
    assert generate(tmp_path, generated)[0] == generated


def test_updates_owned_regions_only_and_drops_missing_evidence(tmp_path):
    shutil.copytree(FIXTURES / "web-app", tmp_path, dirs_exist_ok=True)
    original = (
        "## Hand written\r\n"
        "<!-- whack:readme:start:deployment -->\r\nOutdated deployment text.\r\n"
        "<!-- whack:readme:end:deployment -->\r\n"
        "<!-- whack:readme:start:my-extra -->\r\nI own this text.\r\n<!-- whack:readme:end:my-extra -->\r\n"
    )
    generated, _, _ = generate(tmp_path, original)
    assert "Outdated deployment text." not in generated
    assert "I own this text.\r\n" in generated
    assert "## Hand written\r\n<!-- whack:readme:start:deployment -->\r\n" in generated
    (tmp_path / "Dockerfile").unlink()
    manifest = tmp_path / "package.json"
    data = json.loads(manifest.read_text())
    del data["scripts"]["build"]
    manifest.write_text(json.dumps(data))
    updated, _, _ = generate(tmp_path, generated)
    deployment = blocks(updated)["deployment"]
    assert deployment.body_start == deployment.body_end
    assert "I own this text.\r\n" in updated
    assert generate(tmp_path, updated)[0] == updated


@pytest.mark.parametrize(
    "contents",
    [
        "<!-- whack:readme:start:features -->\n",
        "<!-- whack:readme:end:features -->\n",
        "<!-- whack:readme:start:features -->\n<!-- whack:readme:start:models -->\n",
        "<!-- whack:readme:start:features -->\n<!-- whack:readme:end:features -->\n"
        "<!-- whack:readme:start:features -->\n<!-- whack:readme:end:features -->\n",
    ],
)
def test_malformed_markers_fail_without_overwriting(tmp_path, contents):
    path = tmp_path / "README.md"
    path.write_text(contents)
    with pytest.raises(ValueError, match="marker"):
        generate(tmp_path, contents)
    assert path.read_text() == contents


def test_model_is_grounded_and_reuses_result_without_request(tmp_path, monkeypatch):
    shutil.copytree(FIXTURES / "web-app", tmp_path, dirs_exist_ok=True)
    calls = []

    def fake(payload, key):
        calls.append(payload)
        return {
            "primary": "web-app",
            "tags": ["api-service"],
            "purpose": {"text": "Help volunteer coordinators see shift coverage.", "paths": ["package.json"]},
            "audience": [{"text": "Volunteer coordinators", "paths": ["PROBLEM.md"]}],
            "features": [
                {"text": "A dashboard with <img src=example.invalid>", "paths": ["src/App.tsx"]},
                {"text": "Invented feature", "paths": ["nonexistent.js"]},
            ],
            "stack": [{"text": "React", "paths": ["package.json"]}],
        }

    monkeypatch.setattr(classify, "ask_claude", fake)
    original = ""
    generated, category, tags = generate(tmp_path, original, api_key="fake")
    assert category == "web-app"
    assert "api-service" in tags
    assert "Volunteer coordinators" in generated
    assert "<img" not in generated
    assert "Invented feature" not in generated
    assert "Help volunteer coordinators see shift coverage." in generated
    assert generate(tmp_path, generated, api_key="fake")[0] == generated
    assert len(calls) == 1
    assert collect(tmp_path).tree
    assert not any(path.startswith("tools/") for path in calls[0]["tree"])


def test_model_failure_falls_back(tmp_path, monkeypatch):
    shutil.copytree(FIXTURES / "ai-ml", tmp_path, dirs_exist_ok=True)

    def unavailable(*_):
        raise OSError("API unavailable")

    monkeypatch.setattr(classify, "ask_claude", unavailable)
    assert generate(tmp_path, "", api_key="fake") == generate(tmp_path, "")
