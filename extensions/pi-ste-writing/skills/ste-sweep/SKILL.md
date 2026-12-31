---
name: ste-sweep
description: Run an explicitly requested project-wide documentation sweep, one file at a time.
---

# Project documentation sweep

1. Read the [writing skill](../ste-writing/SKILL.md). Check `git status --short`. Ask before editing a dirty tree. Keep existing work intact.
2. Call `ste_sweep` with the requested `root` (default current directory), `strict`, `threshold`, `only` and `exclude` settings. Repeat the same settings on every call. Inspect the file list before editing. Exclude generated, third-party, legal and deliberately quoted examples. Use temporary globs for extra exclusions and explain them. Respect `.ste-sweepignore`, which accepts one glob per line.
3. Read the file named on `NEXT FILE`. Edit only its prose. Preserve the structure, actors, modal words, negations, conditions, numbers, paths, links, front matter, quoted text and code. Review any guard warning against the source. Stop if there is no safe improvement.
4. Confirm the edit by calling `ste_sweep` again with `done` set to the exact path. Report the file and its before and after scores. Read the verdict and continue with the named file. An `unchanged` verdict means no change was detected. For `over` or `worse`, revise only your own edits. Never discard the working copy or change a requirement to improve a score.
5. Stop on `done` or `stopped`. The sweep gives up after two failed edits per file or three idle runs. Do not raise the threshold, edit exclusions or reset progress to force a pass. Report totals, unresolved files, unreadable files and `git diff --stat`. Do not commit.

The Python helper saves scores and attempt counts in the system temporary directory. A change to mode, threshold or score version invalidates that state. Use `reset: true` only when asked to clear it. For a manual run, call `python ste-sweep.py <root> --json` from this skill directory. Add `--done <file>` to confirm a rewrite. Exit codes are 0 for all pass, 1 for work remaining, 2 for error and 3 for stopped with unresolved files.
