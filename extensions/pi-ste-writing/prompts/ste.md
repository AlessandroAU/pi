---
description: Edit documentation for clarity and compare STE scores.
argument-hint: "[file or instruction]"
---
Rewrite the specified prose in clear technical English.

$ARGUMENTS

For an empty target, use the supplied prose or ask which file to edit. Read the original and the `ste-writing` skill. Run `ste_lint` before and after editing, using `path` for a file or `text` for a draft.

Preserve actors, conditions, thresholds, quoted text, code, links and exact modal words such as “should”, “may”, “shall” and “must not”. Remove filler. Check the result against the source and correct any accidental change flagged by the guard. Never change technical meaning for a better score. Limit style work to two passes.

For a file, give a short summary and the before and after scores per 100 words. For inline prose, include the rewritten text. Mention any remaining accuracy concern.
