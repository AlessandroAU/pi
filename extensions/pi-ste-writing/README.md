# Local STE writing plugin for Pi

This repository maintains `pi-ste-writing-local` 0.2.0, based on the custom 0.1.0 plugin in the portable profile. The separate name avoids a collision with the public npm package `pi-ste-writing`. Load one writing plugin at a time because they register overlapping commands.

## Select this version

Portable installations load a snapshot from `./npm/node_modules/pi-ste-writing-local` in the installed profile. To work on the extension in a checkout with a `.runtime` installation, replace the writing entry in `.runtime/profile/settings.json` under `packages` with `"../../extensions/pi-ste-writing"`. For profiles elsewhere, use the absolute path to this package directory. Restart Pi after switching. Keep the other entries.

To switch back, restore the previous entry. Older installations use `./npm/node_modules/pi-ste-writing`. The portable builder always tests and packages the checkout version.

Pi supplies the extension API and TypeBox. Style scores and sweeps require Python 3. The extension tries `python3`, `python` and `py -3`. Technical comparisons run in TypeScript even when Python is unavailable.

## Commands

| Command | Effect |
| --- | --- |
| `/ste README.md` | Rewrite a file and report the before and after scores. |
| `/ste-strict docs/runbook.md` | Apply stricter procedure rules with the same preservation checks. |
| `/ste-review [file]` | Suggest changes without editing. Omit the file to review documentation in the Git diff. |
| `/ste-lint "docs/setup guide.md" --strict` | Print a local report without asking the model. Omit `--strict` for general prose. |
| `/ste-auto on` or `/ste-auto off` | Enable or disable both automatic checks. With no argument, toggle them. |
| `/ste-auto 3` | Enable both checks and set the style threshold to 3 issues per 100 words. |
| `/ste-sweep docs/` | Ask Pi to work through documentation one file at a time. |

The `ste_lint` tool accepts a file `path` or inline `text`. The `ste_sweep` tool returns the next file and checks changes on confirmation. The model performs the edits. See the [sweep instructions](skills/ste-sweep/SKILL.md) for exclusions, retry limits and saved progress.

## Automatic review

Pi checks successful `edit` and `write` operations on Markdown, MDX, text, reStructuredText and AsciiDoc files. The guard sends the before and after text to one local Python process through standard input when the contents change. Set `PI_STE_AUTO=0` to start with the guard off. Use `PI_STE_THRESHOLD` for the initial style threshold.

- **Technical changes.** The guard compares the edited file with the original. It checks modal verbs, negation, common numeric limits, ordered values and units, code, flags, links, paths, environment variables, quoted messages and some identifiers. It catches simple reversals such as changing “the client calls the server” to “the server calls the client”. The warning names categories and line numbers. Pi can keep requested changes and repair accidental ones.
- **Style.** A new file above the configured threshold triggers a warning. An existing file must also worsen by more than 0.25 issues per 100 words. General prose defaults to 2.5. Explicit strict lint defaults to 1.5. Scoring version 3 preserves `should`, `shall` and `may`, masks common code and literal spans and joins soft-wrapped sentences. Older scores are not directly comparable. The sweep invalidates old score caches.
- **Conversation.** The instructions reserve score reports for explicit STE and lint requests. Ordinary chat and code-only tasks need no writing tools.

The guard never rolls back or blocks edits. It may flag an intentional change. It can miss changes to meaning, especially changes to conditions or actors that leave the same words in place. Review the actual diff. These checks do not certify ASD-STE100 compliance.

The guard retains up to eight original documents in memory between edits. It clears them at the end of the agent run, on shutdown or when disabled. It adds no source snapshot to tool results. Pi's own read and edit history can still contain text. Shell writes and other tools bypass the guard. The comparison supports UTF-8 files up to 2 MiB, with limits for long lines and excessive matches. If comparison fails, the result asks for manual review.

## Development

Use Node 26, Python 3 and the repository's installed dependencies. From this directory, run the focused tests without an endpoint.

```sh
node --test test/extension.test.mjs test/sweep.test.mjs
```

The tests exercise the extension hooks, Python linter, sweep state and technical comparisons in temporary projects. Run `npm pack --dry-run --ignore-scripts` to inspect the package file list.

## Credits

The original [writing kit](https://github.com/woosal1337/blog) is credited in [LICENSE](LICENSE). The protected Markdown inventory adapts code from [pi-ste-writing 0.1.2](https://www.npmjs.com/package/pi-ste-writing/v/0.1.2) under the [MIT notice](THIRD-PARTY.txt).
