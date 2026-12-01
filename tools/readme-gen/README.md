# Personalized README generator

The generator builds and refreshes evidence-backed README sections for a checked-out project. It reads manifests, selected project docs, source signals, tests and CI. When the project has a problem statement, the generator uses it to explain why the project exists.

## Use it in another repository

Check out the caller repository first. The action reads and updates `README.md` in that checkout. The optional secret enables Claude analysis. This example prints the proposed diff.

```yaml
name: Preview README
on: workflow_dispatch
permissions:
  contents: read
jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: hack-abhinav/dark-pattern-buster@main
        with:
          problem-statement-path: docs/problem.md
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          dry-run: 'true'
```

| Action input | Default | Behavior |
| --- | --- | --- |
| `problem-statement-path` | empty | Use the supplied file, relative to the caller repository. Otherwise try `PROBLEM.md`, `PROBLEM_STATEMENT.md`, `docs/*problem*.md`, then a Problem section in `README.md`. |
| `anthropic-api-key` | empty | Use Claude Sonnet 5.5 to review the heuristic result. Leave empty to use local heuristics. |
| `dry-run` | `'false'` | Set to `'true'` to print a unified diff without editing `README.md`. |

Outputs are `changed` (`true` or `false`), `category` (the primary category), and `tags` (comma-separated secondary categories). The action edits the checkout. The caller decides how to publish the result.

The included [workflow](../../.github/workflows/readme.yml) runs on selected code, manifest, and docs changes to `main`. Its `workflow_dispatch` inputs are `mode` (`commit` or `pr`) and the optional `problem-statement-path`. Commit mode pushes the README to the branch that ran the workflow. PR mode uses `peter-evans/create-pull-request` to propose the README change on that branch. PR mode needs `contents: write`, `pull-requests: write`, and the repository setting that lets GitHub Actions create pull requests.

## Run locally

From this repository, run the generator with Python 3.10 or newer. Install the requirements for TOML support on Python 3.10. To generate for a different checkout, point `--repo` at its root.

```sh
python -m pip install -r tools/readme-gen/requirements.txt
python tools/readme-gen/generate.py --repo . --dry-run
```

Drop `--dry-run` to write the README. For local Claude analysis, install `tools/readme-gen/requirements-ai.txt` and set `ANTHROPIC_API_KEY` in your environment. The optional call sends bounded project evidence, including selected documentation and the problem statement, to Anthropic. Use a key only for repositories whose project context you can share with Anthropic. An unavailable SDK or API falls back to local heuristics.

```sh
python -m pip install -r tools/readme-gen/requirements-dev.txt
python -m pytest tools/readme-gen/tests
```

## Generated and hand-written sections

Generated content lives between paired marker comments. Section identifiers come from [the section plan](templates/plans.json).

```markdown
<!-- whack:readme:start:models -->
## Models

- `tiny-vision` ([`train.py`](train.py))
<!-- whack:readme:end:models -->
```

On the first run, existing headings and common equivalents such as **How it works** and **Getting started** cover their matching sections. Missing sections are inserted around the project content. Text outside the marker pairs is preserved, including whitespace and line endings. To keep a section fully hand-written, remove its two markers and keep the heading and your own content. If a previously generated section loses its evidence, its marker pair stays in place with an empty body. Mismatched, duplicate or nested markers cause the generator to stop before writing.

## How categories are chosen

The collector inventories the first three levels of the tree, finds relevant files deeper in standard project layouts, and skips dependency caches, build outputs, and this generator’s own directory. It counts languages by file extension and records manifests, declared dependencies, documented commands, entry points, tests and CI.

Heuristics rank `ai-ml`, `fintech`, `web-app`, `developer-tool`, `browser-extension`, `mobile-app`, `data-pipeline`, and `api-service`. A browser manifest with extension settings, a declared CLI, ML or payment dependencies, API routes, and relevant problem wording contribute to the score. Projects without strong signals use a general plan. Secondary tags add applicable sections, and each section needs evidence before it is rendered.

With an API key, Claude reviews the category and extracts purpose, audiences, features and stack. Accepted claims cite existing paths. The response is cached inside a generated marker and reused when the collected evidence is unchanged, keeping repeat runs stable.
