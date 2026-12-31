---
description: Edit a procedure with strict STE checks.
argument-hint: "[file or instruction]"
---
Edit the specified procedure in strict mode. Use one action per step and preserve warning placement.

$ARGUMENTS

For an empty target, use the supplied prose or ask which file to edit. Read the original and the `ste-writing` skill. Run `ste_lint` with `strict: true` before and after editing, using `path` for a file or `text` for a draft.

Preserve actors, conditions, thresholds, quoted text, code, links and exact modal words such as “should”, “may”, “shall” and “must not”. Remove filler. Check the result against the source and correct any accidental change flagged by the guard. Never change technical meaning for a better score. Limit style work to two passes.

For a file, give a short summary and the before and after scores per 100 words. For inline prose, include the rewritten text. Mention any remaining accuracy concern.
