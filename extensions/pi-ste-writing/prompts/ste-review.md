---
description: Review documentation and suggest edits without changing files.
argument-hint: "[file or empty for the git diff]"
---
Review the requested prose. Do not write files.

$ARGUMENTS

With no target, inspect staged and unstaged documentation changes. Skip code. Read the `ste-writing` skill and use `ste_lint` for each file. Compare changed passages to the original where available. Check actors, conditions, negation, modal words, values, commands and diagnostics before considering style.

Report a score per file and a short table of actionable findings with location, problem and suggested wording. Preserve meaning even if a style warning remains.
