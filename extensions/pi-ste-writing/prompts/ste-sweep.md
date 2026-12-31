---
description: Sweep project documentation one file at a time.
argument-hint: "[path and optional flags]"
---
Use the `ste-sweep` and `ste-writing` skills to revise project prose.

$ARGUMENTS

Default to the current project. Check `git status --short` first and ask before editing a dirty tree. Work on the one file named by `ste_sweep` and confirm it with `done`. Keep facts, obligation words, conditions, commands, diagnostics, numbers and links unchanged. Revise only your own edits on a retry. Stop at the sweep's stop condition or if further edits would change meaning.

Report before and after scores, unresolved files and `git diff --stat`. Do not commit, discard existing work, change exclusions or raise the threshold.
