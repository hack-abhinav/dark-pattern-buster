#!/bin/sh
set -eu

tool_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
source_root=$(CDPATH='' cd -- "$tool_dir/../.." && pwd -P)

if [ "$#" -eq 0 ]; then
    repo=$source_root
    hooks_path=.githooks
elif [ "$#" -eq 2 ] && [ "$1" = "--global" ]; then
    repo=$(git -C "$2" rev-parse --show-toplevel)
    install_dir=$(git -C "$repo" rev-parse --absolute-git-dir)/whack-commit
    hooks_path=$install_dir/.githooks
    installed_tool=$install_dir/tools/whack-commit
    mkdir -p "$hooks_path" "$installed_tool"
    cp "$source_root/.githooks/prepare-commit-msg" "$source_root/.githooks/commit-msg" "$hooks_path/"
    cp "$tool_dir/whack-commit" "$tool_dir/hooks.py" "$tool_dir/classifier.py" \
        "$tool_dir/staged_diff.py" "$tool_dir/claude.py" "$installed_tool/"
    chmod +x "$hooks_path/prepare-commit-msg" "$hooks_path/commit-msg" "$installed_tool/whack-commit"
else
    printf '%s\n' 'Usage: install.sh [--global <repo-path>]' >&2
    exit 2
fi

git_dir=$(git -C "$repo" rev-parse --absolute-git-dir)
common_dir=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)
if [ "$git_dir" != "$common_dir" ]; then
    git -C "$repo" config --local extensions.worktreeConfig true
fi
scope=--local
if [ "$(git -C "$repo" config --get --bool extensions.worktreeConfig || true)" = true ]; then
    scope=--worktree
fi
git -C "$repo" config "$scope" core.hooksPath "$hooks_path"
printf 'wHACKiest: installed hooks at %s\n' "$hooks_path"
