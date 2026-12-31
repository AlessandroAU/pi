/** Pi writing tools and a non-blocking check for prose edits. */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MAX_ANALYSIS_BYTES, protectedChanges } from "../lib/protected.ts";

const EXTENSION_DIR = dirname(fileURLToPath(import.meta.url));
const LINTER = join(EXTENSION_DIR, "..", "skills", "ste-writing", "ste-lint.py");
const SWEEPER = join(EXTENSION_DIR, "..", "skills", "ste-sweep", "ste-sweep.py");
const TARGETS = join(EXTENSION_DIR, "..", "ste-targets.json");

/** Files the write guard looks at. Code is out of scope for STE. */
const PROSE_EXTENSIONS = new Set([".md", ".mdx", ".markdown", ".txt", ".rst", ".adoc"]);

/**
 * Targets from the skill: flavored prose vs strict procedures. One file feeds
 * this extension and `ste-sweep.py`, so the two cannot drift apart.
 */
function readTargets(): { flavored: number; strict: number } {
	try {
		const parsed = JSON.parse(readFileSync(TARGETS, "utf-8")) as Record<string, unknown>;
		const flavored = Number(parsed.flavored);
		const strict = Number(parsed.strict);
		if (Number.isFinite(flavored) && Number.isFinite(strict)) return { flavored, strict };
	} catch {
		// Missing or broken file. Use the published defaults.
	}
	return { flavored: 2.5, strict: 1.5 };
}

const { flavored: FLAVORED_TARGET, strict: STRICT_TARGET } = readTargets();

/**
 * How much worse a file must get before the guard speaks. A rewrite shifts the
 * word count, so a score moves a little even when the prose does not change.
 */
const WORSE_BY = 0.25;

/** Worklist rows printed to the model. The rest stays in `details`. */
const SWEEP_ROWS = 15;

const PYTHON_CANDIDATES: Array<{ cmd: string; args: string[] }> = [
	{ cmd: "python3", args: [] },
	{ cmd: "python", args: [] },
	{ cmd: "py", args: ["-3"] },
];

interface LintReport {
	score_version: number;
	mode: string;
	words: number;
	sentences: number;
	violations: Record<string, number>;
	total: number;
	total_per100w: number;
	"em_dash(slop-marker)": number;
	"noun_train(>=4w,marker)": number;
	longest_sentence_words: number;
	sample_marketing: string[];
	sample_banned: string[];
}

interface SweepEntry {
	file: string;
	score: number;
	previous: number | null;
	delta: number | null;
	attempts: number;
	rewritten: boolean;
	words: number;
	passes: boolean;
	top: string[];
	longest_sentence_words: number;
	given_up?: boolean;
	reason?: string;
	// Set on the current file only.
	attempt?: number;
	max_attempts?: number;
	remaining_after?: number;
}

/** What happened to the file the model worked on last. */
interface SweepVerdict {
	file: string;
	status: "passed" | "over" | "worse" | "unchanged" | "given_up" | "gone";
	message: string;
	confirmed: boolean;
	before?: number | null;
	after?: number;
	delta?: number | null;
	attempts?: number;
	note?: string;
}

interface SweepSummary {
	root: string;
	mode: string;
	threshold: number;
	pass: number;
	files_scanned: number;
	files_passing: number;
	files_failing: number;
	files_given_up: number;
	files_rewritten_since_last_run: number;
	idle_runs: number;
	verdict: SweepVerdict | null;
	current: SweepEntry | null;
	instruction: string | null;
	worklist: SweepEntry[];
	given_up: SweepEntry[];
	unreadable: Array<{ file: string; error: string }>;
	done: boolean;
	all_pass: boolean;
	state_reset?: string;
	state_error?: string;
}

function documentPath(cwd: string, path: string): string {
	if (path.startsWith("file://")) return fileURLToPath(path);
	if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
		return join(homedir(), path.slice(2));
	}
	return resolve(cwd, path);
}

/** Keep source text in memory only. A missing file is a new draft. */
async function readDraft(file: string): Promise<string | null> {
	try {
		const handle = await open(file, "r");
		try {
			const info = await handle.stat();
			if (!info.isFile() || info.size > MAX_ANALYSIS_BYTES) throw new RangeError();
			const bytes = Buffer.alloc(info.size);
			const { bytesRead } = await handle.read(bytes);
			if (bytesRead !== info.size || bytes.includes(0)) throw new RangeError();
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} finally {
			await handle.close();
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

interface PendingEdit {
	file: string;
	original?: string | null;
	before?: string | null;
}

export default function steWritingExtension(pi: ExtensionAPI) {
	// undefined = not looked for yet, null = looked for and not found.
	let python: { cmd: string; args: string[] } | null | undefined;

	let autoLint = process.env.PI_STE_AUTO !== "0";
	const envThreshold = Number.parseFloat(process.env.PI_STE_THRESHOLD ?? "");
	// Number.isFinite, not `||`, so that PI_STE_THRESHOLD=0 means "report everything".
	let autoThreshold = Number.isFinite(envThreshold) && envThreshold >= 0 ? envThreshold : FLAVORED_TARGET;

	async function resolvePython(signal?: AbortSignal) {
		if (python !== undefined) return python;
		for (const candidate of PYTHON_CANDIDATES) {
			try {
				const result = await pi.exec(candidate.cmd, [...candidate.args, "--version"], {
					signal,
					timeout: 5000,
				});
				if (result.code === 0 && /Python 3/.test(result.stdout + result.stderr)) {
					python = candidate;
					return python;
				}
			} catch {
				// Interpreter is missing or not executable. Try the next one.
			}
		}
		python = null;
		return null;
	}

	/** Lint a file on disk. Returns the report, or a message that says why it failed. */
	async function lintFile(
		file: string,
		strict: boolean,
		signal?: AbortSignal,
	): Promise<{ report?: LintReport; error?: string }> {
		const interpreter = await resolvePython(signal);
		if (!interpreter) {
			return {
				error: "No Python 3 interpreter found (tried python3, python, py -3). Install Python 3 to use ste_lint.",
			};
		}
		if (!existsSync(LINTER)) {
			return { error: `Linter not found at ${LINTER}. The pi-ste-writing-local package is incomplete.` };
		}

		const args = [...interpreter.args, LINTER, "--json"];
		if (strict) args.push("--strict");
		args.push(file);

		const result = await pi.exec(interpreter.cmd, args, { signal, timeout: 30000 });
		// The linter exits non-zero only for --fail-over, which this extension never passes.
		if (result.code !== 0) {
			return { error: `Linter failed (exit ${result.code}): ${result.stderr.trim() || "no output"}` };
		}
		try {
			return { report: JSON.parse(result.stdout) as LintReport };
		} catch {
			return { error: `Could not parse linter output: ${result.stdout.slice(0, 300)}` };
		}
	}

	// Send both versions to one process after a successful edit. No draft is written to disk.
	async function compareStyle(before: string | null, after: string, signal?: AbortSignal) {
		const interpreter = await resolvePython(signal);
		if (!interpreter) return;
		return new Promise<{ score: number | null; report: LintReport }>((accept, reject) => {
			const child = execFile(
				interpreter.cmd,
				[...interpreter.args, LINTER, "--compare"],
				{ signal, timeout: 30000, windowsHide: true, encoding: "utf8" },
				(error, stdout) => {
					if (error) return reject(error);
					try {
						accept(JSON.parse(stdout));
					} catch (error) {
						reject(error);
					}
				},
			);
			child.stdin?.on("error", reject);
			child.stdin?.end(JSON.stringify([before, after]));
		});
	}

	/** Explicit inline lint uses the same file interface as a named document. */
	async function lintText(text: string, strict: boolean, signal?: AbortSignal) {
		const dir = mkdtempSync(join(tmpdir(), "ste-lint-"));
		const file = join(dir, "draft.md");
		try {
			writeFileSync(file, text, "utf-8");
			return await lintFile(file, strict, signal);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	function topCategories(report: LintReport, limit: number): string {
		const hits = Object.entries(report.violations)
			.filter(([, count]) => count > 0)
			.sort((a, b) => b[1] - a[1])
			.slice(0, limit)
			.map(([name, count]) => `${name}=${count}`);
		return hits.length > 0 ? hits.join(", ") : "none";
	}

	function formatReport(report: LintReport, label: string): string {
		const target = report.mode === "strict" ? STRICT_TARGET : FLAVORED_TARGET;
		const verdict = report.total_per100w <= target ? "at or under target" : "over target";
		const lines = [
			`ste-lint ${label} - ${report.total_per100w} violations per 100 words (${report.mode} target ${target}, ${verdict})`,
			`words=${report.words} sentences=${report.sentences} total=${report.total} score_version=${report.score_version}`,
			`top categories: ${topCategories(report, 5)}`,
			`markers: em_dash=${report["em_dash(slop-marker)"]} noun_train=${report["noun_train(>=4w,marker)"]} longest_sentence=${report.longest_sentence_words}w`,
		];
		const samples: string[] = [];
		if (report.sample_banned.length > 0) samples.push(`banned: ${report.sample_banned.join(", ")}`);
		if (report.sample_marketing.length > 0) samples.push(`marketing: ${report.sample_marketing.join(", ")}`);
		if (samples.length > 0) lines.push(samples.join(" | "));
		return lines.join("\n");
	}

	// --- the sweep -----------------------------------------------------------

	/** Run ste-sweep.py. Exit 1 and 3 are states of the loop, not failures. */
	async function runSweep(
		args: string[],
		signal?: AbortSignal,
	): Promise<{ summary?: SweepSummary; text?: string; error?: string }> {
		const interpreter = await resolvePython(signal);
		if (!interpreter) {
			return {
				error: "No Python 3 interpreter found (tried python3, python, py -3). Install Python 3 to use ste_sweep.",
			};
		}
		if (!existsSync(SWEEPER)) {
			return { error: `Sweep script not found at ${SWEEPER}. The pi-ste-writing package is incomplete.` };
		}

		const result = await pi.exec(interpreter.cmd, [...interpreter.args, SWEEPER, ...args], {
			signal,
			timeout: 120000,
		});
		if (result.code === 2) {
			return { error: `Sweep failed: ${result.stderr.trim() || result.stdout.trim() || "no output"}` };
		}
		if (!args.includes("--json")) return { text: result.stdout.trim() || result.stderr.trim() };
		try {
			return { summary: JSON.parse(result.stdout) as SweepSummary };
		} catch {
			return { error: `Could not parse sweep output: ${result.stdout.slice(0, 300)}` };
		}
	}

	function formatSweepRow(entry: SweepEntry): string {
		const parts = [`${entry.score.toFixed(2).padStart(6)}  ${entry.file}  (${entry.top.join(", ") || "none"})`];
		if (entry.delta !== null) parts.push(`delta=${entry.delta > 0 ? "+" : ""}${entry.delta}`);
		if (entry.attempts > 0) parts.push(`attempts=${entry.attempts}`);
		if (entry.reason) parts.push(`[${entry.reason}]`);
		return `  ${parts.join("  ")}`;
	}

	function formatSweep(summary: SweepSummary): string {
		const lines = [
			`ste-sweep ${summary.mode} threshold ${summary.threshold} - ` +
				`${summary.files_passing}/${summary.files_scanned} files pass, ` +
				`${summary.files_failing} to fix, ${summary.files_given_up} given up ` +
				`(pass ${summary.pass}, ${summary.files_rewritten_since_last_run} rewritten since the last run)`,
		];
		if (summary.state_reset) lines.push(`note: ${summary.state_reset}`);
		if (summary.state_error) lines.push(`warning: ${summary.state_error}`);

		if (summary.verdict) {
			lines.push(`last file: [${summary.verdict.status}] ${summary.verdict.message}`);
			if (summary.verdict.note) lines.push(`  ${summary.verdict.note}`);
		}

		// One file at a time. The model gets a name, a target, and one order.
		const current = summary.current;
		if (current && summary.instruction) {
			lines.push(
				`NEXT FILE: ${JSON.stringify(resolve(summary.root, current.file))}  score ${current.score}  (${current.top.join(", ") || "none"})  ` +
					`attempt ${current.attempt} of ${current.max_attempts}`,
			);
			lines.push(summary.instruction);
		}
		if (summary.files_failing > 1) {
			lines.push(`queue: ${summary.files_failing} file(s) left, worst first (the full list is in details).`);
		}
		if (summary.given_up.length > 0) {
			lines.push("given up:");
			for (const entry of summary.given_up.slice(0, SWEEP_ROWS)) lines.push(formatSweepRow(entry));
		}
		for (const bad of summary.unreadable) lines.push(`unreadable: ${bad.file}: ${bad.error}`);

		if (summary.all_pass) {
			lines.push("status: done - every file passes. Report the totals and stop.");
		} else if (summary.done) {
			const left = summary.given_up.length + summary.unreadable.length;
			lines.push(
				`status: stopped - ${left} file(s) never reached the threshold. Report them and stop. ` +
					"Do not rewrite them again and do not raise the threshold.",
			);
		} else {
			lines.push(
				"status: work remains - rewrite the one file named above, then call ste_sweep again with done. " +
					"Do not batch files and do not stop until the sweep says done or stopped.",
			);
		}
		if (summary.idle_runs > 0 && !summary.done) {
			lines.push(`warning: no file changed in the last ${summary.idle_runs} run(s). The sweep stops after 3.`);
		}
		return lines.join("\n");
	}

	// --- tools ---------------------------------------------------------------

	pi.registerTool({
		name: "ste_lint",
		label: "STE Lint",
		description: "Score one prose file or text sample on explicit STE or lint requests.",
		promptSnippet: "Score prose on request",
		promptGuidelines: [
			"Preserve document facts, actors, commands, values, negations and exact modal words (should, shall, must, may) unless the user asks to change them.",
			"Use STE tools and report scores only on explicit STE or lint requests. Skip them for chat and code.",
		],
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "File path. Omit if sending text." })),
			text: Type.Optional(Type.String({ description: "Inline prose." })),
			strict: Type.Optional(Type.Boolean({ description: "Extra style checks for procedures." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const strict = params.strict === true;
			const hasPath = typeof params.path === "string" && params.path.length > 0;
			const hasText = typeof params.text === "string" && params.text.length > 0;

			if (hasPath === hasText) {
				return {
					content: [{ type: "text" as const, text: "Give exactly one of path or text." }],
					details: {},
					isError: true,
				};
			}

			let outcome: { report?: LintReport; error?: string };
			let label: string;

			if (hasPath) {
				const cwd = ctx?.cwd ?? process.cwd();
				const file = documentPath(cwd, params.path as string);
				if (!existsSync(file)) {
					return {
						content: [{ type: "text" as const, text: `File not found: ${file}` }],
						details: {},
						isError: true,
					};
				}
				label = basename(file);
				outcome = await lintFile(file, strict, signal);
			} else {
				label = "(inline text)";
				outcome = await lintText(params.text as string, strict, signal);
			}

			if (outcome.error || !outcome.report) {
				return {
					content: [{ type: "text" as const, text: outcome.error ?? "Lint failed." }],
					details: {},
					isError: true,
				};
			}

			return {
				content: [{ type: "text" as const, text: formatReport(outcome.report, label) }],
				details: outcome.report as unknown as Record<string, unknown>,
			};
		},
	});

	pi.registerTool({
		name: "ste_sweep",
		label: "STE Sweep",
		description: "Run a requested documentation sweep. Edit only NEXT FILE and repeat with done until stopped.",
		promptSnippet: "Sweep project prose on request",
		parameters: Type.Object({
			root: Type.Optional(Type.String({ description: "Project directory." })),
			done: Type.Optional(Type.String({ description: "File just edited, absolute or relative to the sweep root." })),
			strict: Type.Optional(Type.Boolean()),
			threshold: Type.Optional(Type.Number({ minimum: 0, description: "Maximum violations per 100 words." })),
			only: Type.Optional(Type.Array(Type.String(), { description: "Include globs." })),
			exclude: Type.Optional(Type.Array(Type.String(), { description: "Exclude globs." })),
			reset: Type.Optional(Type.Boolean({ description: "Clear saved progress and stop." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd ?? process.cwd();
			const root = params.root ? (isAbsolute(params.root) ? params.root : resolve(cwd, params.root)) : cwd;

			const args = [root];
			if (params.reset === true) {
				const outcome = await runSweep([...args, "--reset"], signal);
				return {
					content: [{ type: "text" as const, text: outcome.error ?? outcome.text ?? "State cleared." }],
					details: {},
					isError: Boolean(outcome.error),
				};
			}

			if (typeof params.done === "string" && params.done.length > 0) args.push("--done", params.done);
			if (params.strict === true) args.push("--strict");
			if (typeof params.threshold === "number") args.push("--threshold", String(params.threshold));
			for (const glob of params.only ?? []) args.push("--only", glob);
			for (const glob of params.exclude ?? []) args.push("--exclude", glob);
			args.push("--json");

			const outcome = await runSweep(args, signal);
			if (outcome.error || !outcome.summary) {
				return {
					content: [{ type: "text" as const, text: outcome.error ?? "Sweep failed." }],
					details: {},
					isError: true,
				};
			}
			return {
				content: [{ type: "text" as const, text: formatSweep(outcome.summary) }],
				details: outcome.summary as unknown as Record<string, unknown>,
			};
		},
	});

	// --- commands ------------------------------------------------------------

	pi.registerCommand("ste-lint", {
		description: "Lint a prose file for STE violations. Add --strict for procedures and error messages.",
		handler: async (args: string, ctx: ExtensionContext) => {
			const flag = /^--strict(?:\s+|$)|\s+--strict$/;
			const strict = flag.test(args.trim());
			const target = args
				.trim()
				.replace(flag, "")
				.trim()
				.replace(/^(["'])(.*)\1$/, "$2");

			if (!target) {
				ctx.ui.notify("Usage: /ste-lint <path> [--strict]", "warning");
				return;
			}

			const file = documentPath(ctx.cwd, target);
			if (!existsSync(file)) {
				ctx.ui.notify(`File not found: ${file}`, "error");
				return;
			}

			const outcome = await lintFile(file, strict, ctx.signal);
			if (outcome.error || !outcome.report) {
				ctx.ui.notify(outcome.error ?? "Lint failed.", "error");
				return;
			}

			const report = outcome.report;
			const target100 = report.mode === "strict" ? STRICT_TARGET : FLAVORED_TARGET;
			ctx.ui.notify(formatReport(report, basename(file)), report.total_per100w <= target100 ? "info" : "warning");
		},
	});

	pi.registerCommand("ste-auto", {
		description: "Turn the STE write guard on or off, or set its threshold. Usage: /ste-auto [on|off|<number>]",
		getArgumentCompletions: (prefix: string) => {
			const items = [
				{ value: "on", label: "on" },
				{ value: "off", label: "off" },
			].filter((item) => item.value.startsWith(prefix));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: ExtensionContext) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on") autoLint = true;
			else if (arg === "off") autoLint = false;
			else if (arg.length > 0) {
				const value = Number(arg);
				if (!Number.isFinite(value) || value < 0) {
					ctx.ui.notify("Usage: /ste-auto [on|off|<number>]", "warning");
					return;
				}
				autoThreshold = value;
				autoLint = true;
			} else {
				autoLint = !autoLint;
			}
			if (!autoLint) clearDrafts();
			ctx.ui.notify(
				autoLint
					? `STE write guard on. It checks technical changes and style regressions above ${autoThreshold} per 100 words.`
					: "STE write guard off.",
				"info",
			);
		},
	});

	// --- the write guard -----------------------------------------------------

	// Pair tool events by ID. Keep the first version across a model's corrections
	// so that repairing an accidental change does not trigger a reverse warning.
	const pending = new Map<string, PendingEdit>();
	const originals = new Map<string, string>();
	function remember(file: string, source: string) {
		const oldest = originals.keys().next().value;
		if (oldest !== undefined && originals.size >= 8 && !originals.has(file)) originals.delete(oldest);
		originals.set(file, source);
	}
	function clearDrafts() {
		pending.clear();
		originals.clear();
	}
	pi.on("agent_end", clearDrafts);
	pi.on("session_shutdown", clearDrafts);

	pi.on("tool_call", async (event, ctx) => {
		if (!autoLint || (event.toolName !== "write" && event.toolName !== "edit")) return;
		const path = event.input.path;
		if (typeof path !== "string" || !PROSE_EXTENSIONS.has(extname(path).toLowerCase())) return;
		try {
			const file = documentPath(ctx.cwd, path);
			const edit: PendingEdit = { file };
			pending.set(event.toolCallId, edit);
			const current = await readDraft(file);
			if (pending.get(event.toolCallId) !== edit) return;
			edit.original = originals.get(file) ?? current;
			edit.before = current;
		} catch {
			// A failed read must never prevent a write.
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		const edit = pending.get(event.toolCallId);
		pending.delete(event.toolCallId);
		if (!edit || !autoLint || event.isError) return;
		const { file, original, before } = edit;
		const notes: string[] = [];
		let current: string | null;
		try {
			current = await readDraft(file);
			if (current === null || original === undefined || before === undefined) throw new Error();
			remember(file, original ?? current);
			if (original !== null) {
				const changes = protectedChanges(original, current);
				if (changes.length) {
					notes.push(
						`STE review ${basename(file)}: ${changes.slice(0, 5).join(", ")} changed. ` +
							"Keep requested changes. Restore unintended changes to technical details and obligation words. " +
							"Check against the original before finishing. Omit routine checks from your reply.",
					);
				}
			}
		} catch {
			return {
				content: [
					...event.content,
					{
						type: "text" as const,
						text: `STE could not compare ${basename(file)}. Check the diff manually.`,
					},
				],
			};
		}
		try {
			if (before !== current) {
				const result = await compareStyle(before, current, ctx.signal);
				if (
					result &&
					result.report.total_per100w > autoThreshold &&
					(result.score === null || result.report.total_per100w > result.score + WORSE_BY)
				) {
					const { report } = result;
					notes.push(
						`STE style: ${basename(file)} scores ${report.total_per100w} per 100 words. ${topCategories(report, 4)}. ` +
							"Only address issues in the requested prose. Preserve meaning over score.",
					);
				}
			}
		} catch {
			// Style checks are optional. Always deliver technical warnings.
		}
		if (notes.length) return { content: [...event.content, { type: "text" as const, text: notes.join("\n") }] };
	});
}
