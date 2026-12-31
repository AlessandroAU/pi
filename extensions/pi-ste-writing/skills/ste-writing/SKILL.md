---
name: ste-writing
description: Edit or review technical documentation on request. Skip chat, explanations and code-only work.
---

# Technical writing for Pi

Use these guidelines when drafting, editing or reviewing documentation. Follow the user's requested scope and format. Leave code, ordinary conversation and short answers alone.

## Preserve meaning first

1. Read the original. Keep the same actor, actions, order, conditions, exceptions and consequences. Do not add promises or drop details.
2. Keep **should**, **shall**, **must**, **may**, **might**, **can**, **could** and negations exactly. “Operators should create a backup” is advice. “Create a backup” changes it to an instruction. Keep permission distinct from ability.
3. Keep each number with its original unit, limit and operation. Preserve commands, flags, paths, identifiers, variables, links, diagnostics, code blocks and front matter verbatim.
4. Apply an intentional technical change only where the user requested it. Check the final diff against that request. If the write guard reports a change, repair unintended edits before finishing. Keep requested changes even when the guard flags them.

## Write clearly

- Use one term per concept. Prefer familiar, concrete verbs. Write “use” for “utilize” and “to” for “in order to” when the meaning stays the same.
- Remove sales claims and empty introductions. Keep necessary qualifiers. Give the reader the condition before the action.
- Prefer active voice and simple tenses when the actor and timing are known. Keep articles. Split long noun groups. Use descriptive headings and short paragraphs of up to six sentences.
- In general documentation, keep a natural tone. Aim for at most 25 words per descriptive sentence. The linter flags sentences over 20 for review.
- For strict procedures, use numbered steps in execution order and one action per step. Aim for 20 words per instruction. Use the imperative only for actual instructions. Preserve warnings, their placement and the consequence of ignoring them.
- Prefer periods to semicolons. Avoid contractions and em dashes in strict prose. The [word guide](ste-recurring-errors.md) lists optional alternatives.

## Check the result

Compare the final text to the original even if the score is zero. A style score cannot certify accuracy or ASD-STE100 compliance. Never change a requirement to meet a target.

Use `ste_lint` and give scores only if the user requests STE, linting or a score. Use `path` for files or `text` for a draft. Targets are 2.5 issues per 100 words for general prose and 1.5 with `strict: true`. For a review, report suggestions without writing. For ordinary edits, give a brief summary of the requested changes.
