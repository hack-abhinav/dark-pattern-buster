# wHACKiest commit messages

wHACKiest reads the staged Git diff and suggests a commit subject in the form
`<prefix>: <description>`. A plain `git commit` opens the editor with the subject
and comments showing the scores, runner-up categories, and evidence for each file.
Edit the subject or save it as shown.

| Prefix | Use it for |
| --- | --- |
| `whack` | New features |
| `unbreak` | Bug fixes |
| `polish` | UI and UX |
| `brainwave` | AI and ML |
| `experiment` | Experiments and prototypes |
| `blueprint` | Architecture and refactoring |
| `scribble` | Documentation |
| `tune` | Performance |
| `checkpoint` | Testing and validation |

## Install

Use Git 2.31 or newer, Python 3.10 or newer, and a POSIX shell. On Windows, run
the shell commands in Git Bash.

From the dark-pattern-buster checkout, enable both Git hooks.

```sh
./tools/whack-commit/install.sh
```

Git uses `.githooks` as `core.hooksPath`. From the same checkout, install a copy
into another repository with this command.

```sh
./tools/whack-commit/install.sh --global /path/to/another-repo
```

The external installer copies the tool and hooks into that repository's Git
directory and sets `core.hooksPath` there. Run it again to update the copy. In a
linked worktree, the installer sets the path for that worktree.

### pre-commit

With pre-commit 3.2 or newer and Python 3.10+ on `PATH`, add
this entry to the consuming repository's `.pre-commit-config.yaml`. Use a commit
SHA or tag that contains the hook manifest.

```yaml
repos:
  - repo: https://github.com/hack-abhinav/dark-pattern-buster
    rev: <commit-sha-or-tag>
    hooks:
      - id: whack-prepare-commit-msg
      - id: whack-commit-msg
```

Use either pre-commit or the direct installer. If switching from the direct
installer, remove its `core.hooksPath` with `git config --local --unset core.hooksPath`
or `git config --worktree --unset core.hooksPath` if it was set for a worktree.
Then enable both pre-commit hook stages.

```sh
pre-commit install --hook-type prepare-commit-msg --hook-type commit-msg
```

## Use

```sh
git add src/yatra_fare_adapter.py
./tools/whack-commit/whack-commit suggest
git commit
```

Use `suggest` before committing to print the subject for the current index.
Add `tools/whack-commit` from this checkout to your `PATH` to run
`whack-commit suggest` from any repository.

For `git commit -m "add yatra fare adapter"`, the hook adds a prefix and
prints the updated subject. A valid supplied prefix is kept, along with the
body and trailers such as `Co-Authored-By:`. The final subject is validated after
editing. Git's standard editor cleanup removes the comments.

The hooks pass through merge and squash commits, reused commit messages
including `git commit --amend --no-edit`, and Git's `Merge`, `Revert`,
`fixup!`, `squash!`, and `amend!` subjects. A message-only amend
(`git commit --amend -m …`) keeps the supplied message. Git exposes the
same hook arguments when creating an empty commit with `-m` on an existing
branch, so the same rule applies there.

## Classification

The offline classifier scores file paths, renames, declarations, routes, and
keywords in the staged changes. Each file's scores are multiplied by
`min(1 + changed_lines / 20, 4)`, counting additions and deletions. Try/catch
and null checks contribute to `unbreak` when they appear in a small hunk of
a modified file with at most 30 added lines.

The subject names a new endpoint first, then the largest new declaration,
then the changed file and its context. Descriptions use an imperative verb,
fit within 60 characters, and capitalize HTTP methods in route names.

If scores are within two points or 10% of the leader, whichever range is
larger, the classifier prefers this order:

```text
brainwave > unbreak > whack > polish > tune > experiment > blueprint > checkpoint > scribble
```

Tests and docs that share identifiers with an implementation change give
their category one point when that category has no independent work. The
editor shows the runner-ups and suggests a split for unrelated groups. Each
group gets a `git restore --staged` command that unstages its exact paths
while retaining the working tree edits.

Install the optional SDK with `python -m pip install anthropic`. With the SDK
and an API key, Claude receives file
stats and up to 200 changed lines per file in a summary of at most 12,000
characters. Secret-like paths such as `.env*`, `*.pem`, `*key*`, and
`credentials*`, plus lockfiles, binaries, or nonregular entries, are excluded.
Both paths of a rename are checked. A valid, confident result can refine the
suggestion. The offline winner takes precedence for close scores and split
groups. Requests time out after eight seconds, and failures silently use the
offline result. [Anthropic Python SDK docs](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/python)

| Environment variable | Effect |
| --- | --- |
| `ANTHROPIC_API_KEY` | Enables Claude when the `anthropic` SDK is installed. |
| `WHACK_MODEL` | Overrides the model, which defaults to `claude-haiku-5-5`. |
| `WHACK_STRICT=1` | Rejects a supplied message without a valid prefix and prints a suggested subject. |
| `WHACK_SKIP=1` | Bypasses both Git hooks for the invocation. |

## Editor transcript

Captured from a test repository after staging a fare adapter and its
supporting docs and test.

```text
whack: adapt yatra fare

# wHACKiest suggestion
# Scores: whack=11, unbreak=0, polish=0, brainwave=0, experiment=0, blueprint=0, scribble=1, tune=0, checkpoint=1
# Runner-up categories:
#   checkpoint: test or spec path
#   scribble: documentation path
# Files:
#   docs/yatra_fares.md -> scribble (documentation path, supports src/yatra_fare_adapter.py)
#   src/yatra_fare_adapter.py -> whack (new file, new declarations)
#   tests/test_yatra_fare_adapter.py -> checkpoint (test or spec path, supports src/yatra_fare_adapter.py)
```

Saving that message commits `whack: adapt yatra fare`.

## Tests

```sh
python -m pip install pytest
python -m pytest tools/whack-commit/tests
```

The tests run without an API key. They use temporary Git repositories for
hook behavior and replay representative commits from the checkout's history.
