#!/usr/bin/env python3
"""Project-wide STE sweep: find prose files, score them, hand out one at a time.

This is the deterministic half of the ste-sweep skill. It gives the model one
file to rewrite, checks the result, and names the next file. There is no batch
size and no limit: the sweep works through every prose file in the project.

    python3 ste-sweep.py <root>                    # the file to work on now
    python3 ste-sweep.py <root> --json             # same, machine readable
    python3 ste-sweep.py <root> --done docs/a.md   # confirm a file, get the next
    python3 ste-sweep.py <root> --reset            # forget the state, start again

Every run saves a score and a content hash for each file, so the next run knows
what you rewrote. The run after a rewrite says what the rewrite did:

    passed     the file is at or below the threshold. It leaves the worklist.
    over       the score moved, but not far enough. The file stays.
    unchanged  you confirmed a file that you did not rewrite.
    given_up   two rewrites did not fix it. The sweep moves on.

A file stays the current file until it passes or the sweep gives up on it, so
the model always finishes one file before it starts the next.

Two rules make the loop end:

  - Give up on a file after two rewrites that leave it over the threshold.
  - Give up on the sweep after three runs that find no changed file at all.

An attempt costs a file only when the content of that file changed. A file that
waits in the queue is never given up before you touch it.

State lives in the system temp directory, keyed by the project path, so a sweep
never writes into the repository it is cleaning.

Exit codes: 0 = every file passes, 1 = work remains, 3 = the loop converged but
some files never reached the threshold, 2 = error.
"""

import argparse
import fnmatch
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile

PROSE_SUFFIXES = {".md", ".mdx", ".markdown", ".txt", ".rst", ".adoc"}

# Directories that never hold prose we own: dependency trees, build output,
# vendored copies, and tool state. One list prunes the walk and filters the
# file list that git returns.
EXCLUDE_DIRS = {
    ".git", ".venv", "venv", "__pycache__", "node_modules", "site-packages",
    "dist", "build", "out", "target", "vendor", "third_party",
    ".pi", ".claude",
}

# Prose that is not ours to rewrite: legal text and generated logs.
EXCLUDE_NAMES = ("LICENSE*", "COPYING*", "NOTICE*", "THIRD-PARTY*", "CHANGELOG*", "*.min.*")

IGNORE_FILE = ".ste-sweepignore"
TARGETS_FILE = "ste-targets.json"

# A file that two rewrites cannot get under the threshold is given up. The
# linter is heuristic: its long-paragraph rule penalizes the short sentences
# that STE itself produces, so some files never pass and must not be retried
# forever.
MAX_ATTEMPTS = 2

# A run that finds no changed file is idle. After this many idle runs the sweep
# stops, because the loop no longer makes progress.
MAX_IDLE = 3

EXIT_CLEAN, EXIT_WORK, EXIT_ERROR, EXIT_STOPPED = 0, 1, 2, 3


def fail(message):
    """Exit with the error code. Code 1 means that work remains, so an error
    must never use it."""
    print(message, file=sys.stderr)
    sys.exit(EXIT_ERROR)


def package_targets():
    """Read the two thresholds from the package root, so the extension, this
    script, and the skills cannot drift apart. Falls back to the defaults."""
    here = os.path.dirname(os.path.abspath(__file__))
    path = os.path.normpath(os.path.join(here, "..", "..", TARGETS_FILE))
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return float(data["flavored"]), float(data["strict"])
    except (OSError, ValueError, KeyError, TypeError):
        return 2.5, 1.5


def load_linter(script_dir):
    """Import lint() from the sibling ste-lint.py. Its filename is not a valid
    module name, so load it by path."""
    candidates = [
        os.path.join(script_dir, "..", "ste-writing", "ste-lint.py"),
        os.path.join(script_dir, "ste-lint.py"),
    ]
    for path in candidates:
        path = os.path.normpath(path)
        if os.path.exists(path):
            spec = importlib.util.spec_from_file_location("ste_lint", path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module.lint, path, getattr(module, "SCORE_VERSION", 0)
    fail("ste-lint.py not found next to ste-sweep.py or in ../ste-writing/")


# --- state -------------------------------------------------------------------


def state_path(root):
    digest = hashlib.sha256(os.path.abspath(root).encode("utf-8")).hexdigest()[:16]
    return os.path.join(tempfile.gettempdir(), f"ste-sweep-{digest}.json")


def empty_state(mode, threshold, score_version):
    return {"pass": 0, "mode": mode, "threshold": threshold,
            "score_version": score_version, "idle": 0, "current": None, "files": {}}


def load_state(root, mode, threshold, score_version):
    """Read the saved state. A different mode, threshold, or linter makes the
    saved scores and attempt counts wrong, so start again and say so."""
    try:
        with open(state_path(root), encoding="utf-8") as fh:
            state = json.load(fh)
    except (OSError, ValueError):
        return empty_state(mode, threshold, score_version), False
    if (state.get("mode") != mode or state.get("threshold") != threshold
            or state.get("score_version") != score_version):
        return empty_state(mode, threshold, score_version), True
    state.setdefault("pass", 0)
    state.setdefault("idle", 0)
    state.setdefault("current", None)
    state.setdefault("files", {})
    return state, False


def save_state(root, state):
    """Returns an error message, or None. A sweep must not stop because the
    temp directory is not writable."""
    try:
        with open(state_path(root), "w", encoding="utf-8") as fh:
            json.dump(state, fh, indent=2)
    except OSError as err:
        return f"Could not save state to {state_path(root)}: {err}"
    return None


# --- discovery ---------------------------------------------------------------


def git_files(root):
    """Tracked plus untracked-but-not-ignored files. Returns None outside git."""
    try:
        out = subprocess.run(
            ["git", "-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            capture_output=True, timeout=30,
        )
        if out.returncode != 0:
            return None
        return [name.decode("utf-8") for name in out.stdout.split(b"\0") if name]
    except (OSError, subprocess.SubprocessError):
        return None


def walk_files(root):
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS]
        for name in filenames:
            rel = os.path.relpath(os.path.join(dirpath, name), root)
            found.append(rel.replace(os.sep, "/"))
    return found


def read_ignore_file(root):
    """Per-project excludes, one glob for each line. Use it for vendored prose,
    generated docs, and any text that must stay byte-identical. There is no
    negation: a line can exclude a file, but no line can bring one back."""
    patterns = []
    try:
        with open(os.path.join(root, IGNORE_FILE), encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#"):
                    patterns.append(line)
                    # A bare directory prefix excludes everything below it.
                    if not any(ch in line for ch in "*?["):
                        patterns.append(line.rstrip("/") + "/*")
    except OSError:
        pass
    return patterns


def excluded(rel, patterns):
    parts = rel.split("/")
    if any(part in EXCLUDE_DIRS for part in parts[:-1]):
        return True
    if any(fnmatch.fnmatch(parts[-1], pat) for pat in EXCLUDE_NAMES):
        return True
    return any(fnmatch.fnmatch(rel, pat) for pat in patterns)


def discover(root, extra_excludes, include_only):
    files = git_files(root)
    if files is None:
        files = walk_files(root)
    patterns = read_ignore_file(root) + list(extra_excludes)
    real_root = os.path.realpath(root)
    out = []
    for rel in files:
        rel = rel.replace(os.sep, "/")
        if os.path.splitext(rel)[1].lower() not in PROSE_SUFFIXES:
            continue
        if excluded(rel, patterns):
            continue
        if include_only and not any(fnmatch.fnmatch(rel, pat) for pat in include_only):
            continue
        path = os.path.join(root, rel)
        # A link in a document path can point outside the requested tree.
        expected = os.path.join(real_root, os.path.normpath(rel))
        if os.path.isfile(path) and os.path.normcase(os.path.realpath(path)) == os.path.normcase(expected):
            out.append(rel)
    return sorted(out)


def relative_to(root, path):
    """The model can name a file any way it likes. Bring it back to the form
    that the worklist uses."""
    if not path:
        return None
    cleaned = path.replace(os.sep, "/")
    if os.path.isabs(cleaned):
        try:
            cleaned = os.path.relpath(cleaned, root)
        except ValueError:
            return None
    return os.path.normpath(cleaned).replace(os.sep, "/")


def read_file(path):
    """Text plus a content hash. Bad bytes become replacement characters: a
    file with one bad byte is still prose, and its score is still usable."""
    with open(path, "rb") as fh:
        raw = fh.read()
    return raw.decode("utf-8", errors="replace"), hashlib.sha256(raw).hexdigest()[:16]


def top_categories(report, limit=4):
    hits = [(name, count) for name, count in report["violations"].items() if count > 0]
    hits.sort(key=lambda item: -item[1])
    return [f"{name}={count}" for name, count in hits[:limit]]


# --- the sweep ---------------------------------------------------------------


def scan(root, files, lint, strict, threshold, state, max_attempts):
    """Score each file and apply the attempt rule. Mutates state."""
    results, failing, stalled, unreadable = [], [], [], []
    changed, known = 0, 0

    for rel in files:
        try:
            text, digest = read_file(os.path.join(root, rel))
        except OSError as err:
            unreadable.append({"file": rel, "error": str(err)})
            continue

        history = state["files"].get(rel, {})
        previous = history.get("score")
        attempts = history.get("attempts", 0)

        # A rewrite is a content change, not a pass of the loop. This is what
        # keeps a file that nobody touched out of the give-up list.
        seen_before = "hash" in history
        rewritten = seen_before and history["hash"] != digest
        if seen_before:
            known += 1

        # The sweep hands out one file at a time, so it runs once for each file
        # in the project. To score every file on every run would cost the square
        # of the file count. The hash says which files need a new score.
        snapshot = history.get("snapshot")
        if seen_before and not rewritten and snapshot:
            score = snapshot["score"]
            words = snapshot["words"]
            top = snapshot["top"]
            longest = snapshot["longest"]
        else:
            report = lint(text, strict=strict)
            score = report["total_per100w"]
            words = report["words"]
            top = top_categories(report)
            longest = report["longest_sentence_words"]

        passes = score <= threshold
        if rewritten:
            changed += 1
            if not passes:
                attempts += 1

        entry = {
            "file": rel,
            "score": score,
            "previous": previous,
            "delta": None if previous is None else round(score - previous, 2),
            "attempts": attempts,
            "rewritten": rewritten,
            "words": words,
            "passes": passes,
            "top": top,
            "longest_sentence_words": longest,
        }
        results.append(entry)
        state["files"].setdefault(rel, {}).update({
            "hash": digest, "score": score, "attempts": attempts,
            "snapshot": {"score": score, "words": words, "top": top, "longest": longest},
        })

        if passes:
            continue
        if attempts >= max_attempts:
            entry["given_up"] = True
            entry["reason"] = f"rewritten {attempts} times, still over the threshold"
            stalled.append(entry)
        else:
            failing.append(entry)

    failing.sort(key=lambda e: -e["score"])
    stalled.sort(key=lambda e: -e["score"])
    return results, failing, stalled, unreadable, changed, known


def make_verdict(target, results, threshold, max_attempts, claimed):
    """What happened to the file the model worked on last. This is the answer
    to the confirmation that the model sends with --done."""
    if not target:
        return None
    entry = next((e for e in results if e["file"] == target), None)
    verdict = {"file": target, "confirmed": bool(claimed)}
    if entry is None:
        verdict["status"] = "gone"
        verdict["message"] = f"{target} is no longer in the sweep. It was deleted, excluded, or ignored."
        return verdict

    verdict.update({"before": entry["previous"], "after": entry["score"],
                    "delta": entry["delta"], "attempts": entry["attempts"]})
    move = "" if entry["previous"] is None else f"{entry['previous']} -> {entry['score']}"
    if entry["passes"]:
        verdict["status"] = "passed"
        verdict["message"] = f"{target} {move} DONE. It is at or below {threshold}."
    elif not entry["rewritten"]:
        verdict["status"] = "unchanged"
        verdict["message"] = (f"{target} is {entry['score']} and its content did not change. "
                              "Revise the prose if you can preserve its meaning.")
    elif entry.get("given_up"):
        verdict["status"] = "given_up"
        verdict["message"] = (f"{target} {move} still over {threshold} after {entry['attempts']} rewrites. "
                              f"The sweep gives up on it. Do not touch it again.")
    elif entry["delta"] is not None and entry["delta"] > 0:
        verdict["status"] = "worse"
        verdict["message"] = (f"{target} {move} WORSE than before. Revise only your latest edits. "
                              "Preserve existing work and technical meaning. "
                              f"Attempt {entry['attempts']} of {max_attempts}.")
    else:
        verdict["status"] = "over"
        verdict["message"] = (f"{target} {move} better, but still over {threshold}. "
                              f"Attempt {entry['attempts']} of {max_attempts}. Rewrite it again.")
    return verdict


def pick_current(failing, previous):
    """One file at a time. A file stays current until it passes or the sweep
    gives up on it, so the model finishes what it started."""
    if previous:
        for entry in failing:
            if entry["file"] == previous:
                return entry
    return failing[0] if failing else None


def main():
    flavored_target, strict_target = package_targets()
    ap = argparse.ArgumentParser(description="Project-wide STE sweep, one file at a time.")
    ap.add_argument("root", nargs="?", default=".", help="Project root (default: .)")
    ap.add_argument("--done", metavar="FILE",
                    help="Confirm that you rewrote this file. The sweep checks it and names the next one.")
    ap.add_argument("--threshold", type=float, default=None,
                    help=f"Violations per 100 words that a file must not exceed "
                         f"(default {flavored_target}, or {strict_target} with --strict)")
    ap.add_argument("--strict", action="store_true", help="Score in strict mode")
    ap.add_argument("--json", action="store_true", dest="as_json", help="Machine-readable output")
    ap.add_argument("--reset", action="store_true", help="Forget the saved state and exit")
    ap.add_argument("--exclude", action="append", default=[], metavar="GLOB",
                    help=f"Extra exclude glob (repeatable). See also {IGNORE_FILE}")
    ap.add_argument("--only", action="append", default=[], metavar="GLOB",
                    help="Limit the sweep to files matching this glob (repeatable)")
    ap.add_argument("--max-attempts", type=int, default=MAX_ATTEMPTS,
                    help=f"Give up on a file after this many rewrites (default {MAX_ATTEMPTS})")
    ap.add_argument("--max-idle", type=int, default=MAX_IDLE,
                    help=f"Stop after this many runs with no changed file (default {MAX_IDLE})")
    # Removed. Every run records now, and a run that does not change a file
    # costs that file nothing. Accepted so a loop in flight does not break.
    ap.add_argument("--record", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()

    if args.record:
        print("Note: --record is no longer necessary. Every run saves the scores.",
              file=sys.stderr)

    root = os.path.abspath(args.root)
    if not os.path.isdir(root):
        fail(f"Not a directory: {root}")

    if args.reset:
        try:
            os.remove(state_path(root))
            print(f"State cleared for {root}")
        except OSError:
            print(f"No state to clear for {root}")
        return EXIT_CLEAN

    mode = "strict" if args.strict else "flavored"
    threshold = args.threshold
    if threshold is None:
        threshold = strict_target if args.strict else flavored_target

    lint, linter_path, score_version = load_linter(os.path.dirname(os.path.abspath(__file__)))
    state, state_reset = load_state(root, mode, threshold, score_version)
    files = discover(root, args.exclude, args.only)

    results, failing, stalled, unreadable, changed, known = scan(
        root, files, lint, args.strict, threshold, state, args.max_attempts
    )

    # Check the file the model worked on last. --done is the confirmation, and
    # the saved current file is the fallback when the model sends none.
    claimed = relative_to(root, args.done)
    handed_out = state.get("current")
    verdict = make_verdict(claimed or handed_out, results, threshold, args.max_attempts, claimed)
    if claimed and handed_out and claimed != handed_out:
        verdict["note"] = f"You confirmed {claimed}, but the file to work on was {handed_out}."

    # A run that changed nothing is idle. Three of those and the sweep stops,
    # because the per-file rule cannot end a loop that never edits a file.
    idle = state.get("idle", 0)
    if failing and changed == 0 and known > 0:
        idle += 1
    else:
        idle = 0
    state["idle"] = idle
    if changed > 0:
        state["pass"] = state.get("pass", 0) + 1

    if failing and idle >= args.max_idle:
        for entry in failing:
            entry["given_up"] = True
            entry["reason"] = f"no file changed in {idle} runs"
        stalled.extend(failing)
        stalled.sort(key=lambda e: -e["score"])
        failing = []

    current = pick_current(failing, handed_out)
    state["current"] = current["file"] if current else None

    # Files that are gone must not keep a history forever.
    state["files"] = {rel: hist for rel, hist in state["files"].items()
                      if os.path.isfile(os.path.join(root, rel))}
    state_error = save_state(root, state)

    instruction = None
    if current:
        remaining = len(failing) - 1
        current = dict(current)
        current["attempt"] = current["attempts"] + 1
        current["max_attempts"] = args.max_attempts
        current["remaining_after"] = remaining
        target = os.path.normpath(os.path.join(root, current["file"]))
        instruction = (
            f"Rewrite {json.dumps(target, ensure_ascii=False)} and nothing else. "
            f"Work on {', '.join(current['top'])} first. "
            f"Then call ste_sweep with the same root and options and done set to "
            f"{json.dumps(current['file'], ensure_ascii=False)}. "
            f"{remaining} more file(s) after this one."
        )

    summary = {
        "root": root,
        "linter": linter_path,
        "mode": mode,
        "threshold": threshold,
        "pass": state.get("pass", 0),
        "files_scanned": len(results),
        "files_passing": sum(1 for e in results if e["passes"]),
        "files_failing": len(failing),
        "files_given_up": len(stalled),
        "files_rewritten_since_last_run": changed,
        "idle_runs": idle,
        # The one file to work on now, and what happened to the last one.
        "verdict": verdict,
        "current": current,
        "instruction": instruction,
        "worklist": failing,
        "given_up": stalled,
        "unreadable": unreadable,
        # done = the loop has no actionable work left and must stop.
        # all_pass = the project is actually clean. They are not the same:
        # a sweep that gives up on a file is done, but it is not clean.
        "done": not failing,
        "all_pass": not failing and not stalled and not unreadable,
    }
    if state_reset:
        summary["state_reset"] = (f"{mode} mode at threshold {threshold} with score "
                                  f"version {score_version} is new, so the scores and "
                                  f"the attempt counts start again")
    if state_error:
        summary["state_error"] = state_error

    if args.as_json:
        print(json.dumps(summary, indent=2))
    else:
        print(f"STE sweep - {root}")
        print(f"  mode={mode} threshold={threshold} pass={summary['pass']}")
        print(f"  {summary['files_passing']}/{summary['files_scanned']} files pass"
              f"  ({changed} rewritten since the last run)")
        if state_reset:
            print(f"  Note: {summary['state_reset']}")
        if state_error:
            print(f"  Warning: {state_error}")
        if verdict:
            print(f"\n  Last file: [{verdict['status']}] {verdict['message']}")
            if verdict.get("note"):
                print(f"    {verdict['note']}")
        if current:
            print(f"\n  NEXT FILE: {current['file']}"
                  f"  score {current['score']:.2f}  ({', '.join(current['top'])})"
                  f"  attempt {current['attempt']} of {current['max_attempts']}")
            print(f"    {instruction}")
        if failing:
            print(f"\n  Queue ({len(failing)} file(s), worst first):")
            for e in failing:
                mark = "->" if current and e["file"] == current["file"] else "  "
                print(f"  {mark}{e['score']:6.2f}  {e['file']}  ({', '.join(e['top'])})")
        if stalled:
            print("\n  Given up:")
            for e in stalled:
                print(f"    {e['score']:6.2f}  {e['file']}  ({', '.join(e['top'])})  [{e['reason']}]")
        if unreadable:
            print("\n  Unreadable:")
            for e in unreadable:
                print(f"    {e['file']}: {e['error']}")
        print()
        if summary["all_pass"]:
            print("  DONE - every file passes.")
        elif summary["done"]:
            unresolved = len(stalled) + len(unreadable)
            print(f"  STOPPED - no work left, but {unresolved} file(s) never reached "
                  f"the threshold. They are listed above. Decide those by hand.")
        else:
            note = "" if idle == 0 else f"  No file changed in the last {idle} run(s)."
            print(f"  {len(failing)} file(s) still to fix.{note}")

    if summary["all_pass"]:
        return EXIT_CLEAN
    return EXIT_WORK if failing else EXIT_STOPPED


if __name__ == "__main__":
    sys.exit(main())
