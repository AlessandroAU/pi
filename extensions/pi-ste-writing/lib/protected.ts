// Protected Markdown inventory adapted from pi-ste-writing 0.1.2 (MIT, see THIRD-PARTY.txt).
// Compare occurrences in order so that swapping two timeouts also triggers a review.
export const MAX_ANALYSIS_BYTES = 2 * 1024 * 1024;
const MAX_REGEX_MATCHES = 100_000;
const MAX_LINE_LENGTH = 8192;

function normalizeCodeValue(value: string): string {
	return value.replace(/\r\n?/g, "\n");
}

interface MatchSpan {
	start: number;
	end: number;
}

interface ValueSpan extends MatchSpan {
	valueStart: number;
	value: string;
}

interface Occurrence {
	value: string;
	offset: number;
}

interface ProtectedEntry {
	value: string;
	container: string;
	offset: number;
}

const INLINE_CODE_RE = /(?<!`)(?<ticks>`+)(?!`)(?<value>[^\n]*?)\k<ticks>(?!`)/g;
const FENCE_OPEN_RE = /^(?<indent>[ \t]{0,3})(?<marker>`{3,}|~{3,})[^\n]*(?:\n|$)/gm;
const INDENTED_CODE_RE = /(?:^(?: {4}|\t)[^\n]*(?:\n|$))+/gm;
const LINK_OPEN_RE = /\[[^\]\n]*\]\(/g;
const DIAGNOSTIC_RE = /^>\s*(?:Error|Log|Test):[^\n]*$/gim;
const URL_RE = /https?:\/\/[^\s)>]+/g;
const NUMBER_RE =
	/(?<![\p{L}\p{N}_.])(?:\p{Nd}{1,2}:\p{Nd}{2}(?::\p{Nd}{2})?|[-+−]?v?\p{Nd}[\p{Nd},]*(?:\.\p{Nd}+)*(?:-\p{Nd}[\p{Nd},]*(?:\.\p{Nd}+)*)*%?(?:\s*(?:ms|seconds?|minutes?|hours?|days?|[KMGT]i?B|s|min|h|[pnuµμmkMG]?(?:V|A|W|Hz|Ω|F)|[µμmk]?m|kg|°[CF])\b)?)/giu;
const PATH_RE =
	/(?<![\p{L}\p{N}_])(?:\/|[A-Za-z0-9._~-]+[\\/])[A-Za-z0-9._~${}-]+(?:[\\/][A-Za-z0-9._~${}-]+)*|\b[A-Za-z]:\\[^\s`"']+/gu;
const LIMIT_RE =
	/(?:\b(?:at\s+(?:least|most)|(?:more|less|greater|fewer)\s+than|up\s+to|above|below|over|under|exactly)|[<>]=?|[≤≥])(?=\s*[-+]?\d)/giu;
const MODAL_PHRASE_RE =
	/(?<![\p{L}\p{N}_])(?:shall(?:\s+not)?|must(?:\s+not)?|should(?:\s+not)?|can(?:not|\s+not)?|may(?:\s+not)?|might(?:\s+not)?|could(?:\s+not)?)(?![\p{L}\p{N}_])/giu;
const CLI_FLAG_RE = /(?<![\p{L}\p{N}_-])--[A-Za-z0-9][A-Za-z0-9-]*(?:=[^\s`]+)?/gu;
const ENVIRONMENT_VARIABLE_RE = /(?<![\p{L}\p{N}_])(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*)/gu;
const LINK_LABEL_RE = /\[([^\]\n]*)\]\(/g;
const BOLD_TEXT_RE = /(?<!\*)\*\*(?!\*)([^\n]+?)(?<!\*)\*\*(?!\*)|(?<!_)__(?!_)([^\n]+?)(?<!_)__(?!_)/g;
const JSON_KEY_RE = /"((?:\\.|[^"\\])*)"\s*:/g;
const IDENTIFIER_RE =
	/(?<![\p{L}\p{N}_])(?:[A-Z]{2,}[A-Z0-9_-]*|[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+)(?![\p{L}\p{N}_])/gu;
const MODAL_IDENTIFIER_WORDS = new Set(["shall", "must", "not", "should", "can", "cannot", "may", "might", "could"]);

function matches(regex: RegExp, text: string): RegExpExecArray[] {
	const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
	const copy = new RegExp(regex.source, flags);
	const result: RegExpExecArray[] = [];
	for (const match of text.matchAll(copy)) {
		if (result.length >= MAX_REGEX_MATCHES) {
			throw new RangeError(`Analysis regex work limit exceeded (${MAX_REGEX_MATCHES} matches)`);
		}
		result.push(match);
	}
	return result;
}

function rangeResolver(candidates: MatchSpan[]): (offset: number) => boolean {
	const sorted = [...candidates].sort((left, right) => left.start - right.start || left.end - right.end);
	const merged: MatchSpan[] = [];
	for (const candidate of sorted) {
		const previous = merged.at(-1);
		if (previous && candidate.start <= previous.end) previous.end = Math.max(previous.end, candidate.end);
		else merged.push({ ...candidate });
	}
	return (offset: number) => {
		let low = 0;
		let high = merged.length - 1;
		while (low <= high) {
			const middle = Math.floor((low + high) / 2);
			const range = merged[middle]!;
			if (offset < range.start) high = middle - 1;
			else if (offset >= range.end) low = middle + 1;
			else return true;
		}
		return false;
	};
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fencedCodeSpans(text: string): ValueSpan[] {
	const spans: ValueSpan[] = [];
	const openerRegex = new RegExp(FENCE_OPEN_RE.source, FENCE_OPEN_RE.flags);
	let position = 0;
	while (position <= text.length) {
		openerRegex.lastIndex = position;
		const opener = openerRegex.exec(text);
		if (!opener) break;
		const marker = opener.groups?.marker ?? "```";
		const indent = opener.groups?.indent ?? "";
		const closerRegex = new RegExp(
			`^[ \\t]{0,3}${escapeRegex(marker[0] ?? "`")}{${marker.length},}[ \\t]*(?:\\r?\\n|$)`,
			"gm",
		);
		closerRegex.lastIndex = opener.index + opener[0].length;
		const closer = closerRegex.exec(text);
		const valueStart = opener.index + opener[0].length;
		const end = closer ? closer.index + closer[0].length : text.length;
		const rawValue = text.slice(valueStart, closer?.index ?? text.length);
		const value = normalizeCodeValue(
			indent ? rawValue.replace(new RegExp(`^${escapeRegex(indent)}`, "gm"), "") : rawValue,
		);
		spans.push({ start: opener.index, end, valueStart, value });
		if (!closer) break;
		position = end;
	}
	return spans;
}

function linkDestinationSpans(text: string): ValueSpan[] {
	const closers = new Map<number, number>();
	const stack: number[] = [];
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];
		if (character === "\\" && index + 1 < text.length) {
			index += 1;
			continue;
		}
		if (character === "\n") {
			stack.length = 0;
			continue;
		}
		if (character === "(") stack.push(index);
		else if (character === ")") {
			const opener = stack.pop();
			if (opener !== undefined) closers.set(opener, index);
		}
	}

	const spans: ValueSpan[] = [];
	for (const opener of matches(LINK_OPEN_RE, text)) {
		const openingParenthesis = opener.index + opener[0].length - 1;
		const close = closers.get(openingParenthesis);
		if (close === undefined) continue;
		const start = openingParenthesis + 1;
		spans.push({
			start: opener.index,
			end: close + 1,
			valueStart: start,
			value: text.slice(start, close),
		});
	}
	return spans;
}

function protectedSpans(text: string): Record<string, Occurrence[]> {
	const fenced = fencedCodeSpans(text);
	const fencedRanges = fenced.map(({ start, end }) => ({ start, end }));
	const inFencedCode = rangeResolver(fencedRanges);
	const indented = matches(INDENTED_CODE_RE, text).filter((match) => !inFencedCode(match.index));
	const codeRanges = [
		...fencedRanges,
		...indented.map((match) => ({ start: match.index, end: match.index + match[0].length })),
	];
	const inCode = rangeResolver(codeRanges);
	const inline = matches(INLINE_CODE_RE, text).filter((match) => !inCode(match.index));
	const links = linkDestinationSpans(text);
	const diagnostics = matches(DIAGNOSTIC_RE, text);
	const literals = matches(/"[^"\n]+"|“[^”\n]+”/gu, text).filter((match) => !inCode(match.index));
	const urls = matches(URL_RE, text);
	const urlRanges = urls.map((match) => ({ start: match.index, end: match.index + match[0].length }));
	const nonBareUrlRanges = [
		...codeRanges,
		...inline.map((match) => ({ start: match.index, end: match.index + match[0].length })),
		...links.map(({ start, end }) => ({ start, end })),
		...diagnostics.map((match) => ({ start: match.index, end: match.index + match[0].length })),
	];
	const inNonBareUrl = rangeResolver(nonBareUrlRanges);
	const inUrl = rangeResolver(urlRanges);
	const fencedValues: Occurrence[] = fenced.map((span) => ({ value: span.value, offset: span.valueStart }));
	for (const match of indented) {
		const value = normalizeCodeValue(
			match[0]
				.split(/(?<=\n)/)
				.map((line) => (line.startsWith("    ") ? line.slice(4) : line.slice(1)))
				.join(""),
		);
		fencedValues.push({ value, offset: match.index + (match[0].startsWith("    ") ? 4 : 1) });
	}
	return {
		"inline-code": inline.map((match) => {
			const value = match.groups?.value ?? "";
			return { value, offset: match.index + match[0].indexOf(value) };
		}),
		"fenced-code": fencedValues,
		"link-destination": links.map((span) => ({ value: span.value, offset: span.valueStart })),
		"quoted-text": literals.map((match) => ({ value: match[0], offset: match.index })),
		limit: matches(LIMIT_RE, text)
			.filter((match) => !inNonBareUrl(match.index) && !inUrl(match.index))
			.map((match) => ({ value: match[0].toLowerCase().replace(/\s+/g, " "), offset: match.index })),
		qualifier: matches(/\b(?:only|except|until|if)\b/giu, text)
			.filter((match) => !inNonBareUrl(match.index) && !inUrl(match.index))
			.map((match) => ({ value: match[0].toLowerCase(), offset: match.index })),
		negation: matches(/\b(?:never|not|cannot|no|without|unless|\w+n['’]t)\b/giu, text)
			.filter((match) => !inNonBareUrl(match.index))
			.map((match) => ({ value: match[0].toLowerCase(), offset: match.index })),
		"quoted-diagnostic": diagnostics.map((match) => ({ value: match[0].trim(), offset: match.index })),
		"bare-url": urls
			.filter((match) => !inNonBareUrl(match.index))
			.map((match) => ({ value: match[0], offset: match.index })),
		"numeric-token": matches(NUMBER_RE, text).map((match) => ({ value: match[0], offset: match.index })),
		"modal-phrase": matches(MODAL_PHRASE_RE, text)
			.filter((match) => !inNonBareUrl(match.index))
			.map((match) => ({ value: match[0].toLowerCase().replace(/\s+/g, " "), offset: match.index })),
		path: matches(PATH_RE, text)
			.filter((match) => !inUrl(match.index))
			.map((match) => ({ value: match[0], offset: match.index })),
	};
}

interface LineIndex {
	containerAt(offset: number): string;
	onlyWhitespaceBefore(offset: number): boolean;
}

function createLineIndex(text: string): LineIndex {
	const starts: number[] = [];
	const firstContent: number[] = [];
	const containers: string[] = [];
	let start = 0;
	while (start <= text.length) {
		const newline = text.indexOf("\n", start);
		const end = newline < 0 ? text.length : newline;
		if (end - start > MAX_LINE_LENGTH) throw new RangeError("Analysis line length exceeded");
		const line = text.slice(start, end);
		const stripped = line.trimStart();
		const heading = /^(#{1,6})\s+/.exec(stripped);
		starts.push(start);
		firstContent.push(start + line.length - stripped.length);
		containers.push(
			heading ? `heading-${heading[1]?.length ?? 1}` : stripped.startsWith(">") ? "blockquote" : "flow",
		);
		if (newline < 0) break;
		start = newline + 1;
	}
	const lineAt = (offset: number) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if ((starts[middle] ?? 0) <= offset) low = middle;
			else high = middle - 1;
		}
		return low;
	};
	return {
		containerAt: (offset) => containers[lineAt(offset)] ?? "flow",
		onlyWhitespaceBefore: (offset) => (firstContent[lineAt(offset)] ?? offset) >= offset,
	};
}

function isOrderedListMarker(text: string, value: string, offset: number, lines: LineIndex): boolean {
	return /^[.)]\s+/.test(text.slice(offset + value.length)) && lines.onlyWhitespaceBefore(offset);
}

function groupOccurrence(match: RegExpExecArray, group: string): Occurrence {
	const relative = match[0].indexOf(group);
	return { value: group, offset: match.index + Math.max(relative, 0) };
}

function protectedInventory(text: string): Record<string, ProtectedEntry[]> {
	const lines = createLineIndex(text);
	const occurrences = protectedSpans(text);
	occurrences["numeric-token"] = (occurrences["numeric-token"] ?? [])
		.filter(({ value, offset }) => !isOrderedListMarker(text, value, offset, lines))
		.map(({ value, offset }) => ({ value: value.replace(/,+$/, "").replace(/\s+/g, " "), offset }));
	const cliFlags = matches(CLI_FLAG_RE, text);
	const environments = matches(ENVIRONMENT_VARIABLE_RE, text);
	occurrences["cli-flag"] = cliFlags.map((match) => ({ value: match[0], offset: match.index }));
	occurrences["environment-variable"] = environments.map((match) => ({ value: match[0], offset: match.index }));
	occurrences["link-label"] = matches(LINK_LABEL_RE, text).map((match) => groupOccurrence(match, match[1] ?? ""));
	occurrences["bold-text"] = matches(BOLD_TEXT_RE, text).map((match) =>
		groupOccurrence(match, match[1] ?? match[2] ?? ""),
	);
	occurrences["json-key"] = matches(JSON_KEY_RE, text).map((match) => groupOccurrence(match, match[1] ?? ""));
	const environmentRanges = environments.map((match) => ({ start: match.index, end: match.index + match[0].length }));
	const inEnvironment = rangeResolver(environmentRanges);
	occurrences.identifier = matches(IDENTIFIER_RE, text)
		.filter((match) => !inEnvironment(match.index))
		.filter((match) => !MODAL_IDENTIFIER_WORDS.has(match[0].toLowerCase()))
		.map((match) => ({ value: match[0], offset: match.index }));
	return Object.fromEntries(
		Object.entries(occurrences).map(([kind, values]) => [
			kind,
			values.map(({ value, offset }) => ({ value, container: lines.containerAt(offset), offset })),
		]),
	);
}

// Catch direct reversals such as "the client calls the server". Restrict the
// warning to the same verb with the two nouns exchanged, not a general rewrite.
function reversedActor(before: string, after: string): string | undefined {
	const clause = /\bthe\s+([\w-]+)\s+(?:(?:must|should|shall|may|might|can|cannot|could|will|would)\s+(?:not\s+)?)?([a-z]+)\s+the\s+([\w-]+)\b/gi;
	const subjects = new Map<string, number>();
	for (const match of matches(clause, before)) {
		subjects.set(match.slice(1).join(" ").toLowerCase(), match.index);
	}
	if (!subjects.size) return;
	for (const match of matches(clause, after)) {
		const words = match.slice(1);
		if (subjects.has(words.join(" ").toLowerCase())) continue;
		const offset = subjects.get(words.reverse().join(" ").toLowerCase());
		if (offset !== undefined) {
			return (
				"actor reversal (source L" +
				lineNumber(before, offset) +
				", current L" +
				lineNumber(after, match.index) +
				")"
			);
		}
	}
}

/** Describe the first change of each kind without exposing any source text to the session. */
export function protectedChanges(before: string, after: string): string[] {
	if (before === after) return [];
	const original = protectedInventory(before);
	const current = protectedInventory(after);
	const reversal = reversedActor(before, after);
	const changes: string[] = reversal ? [reversal] : [];
	for (const [kind, left] of Object.entries(original)) {
		const right = current[kind] ?? [];
		for (let i = 0; i < Math.max(left.length, right.length); i++) {
			const a = left[i];
			const b = right[i];
			if (a && b && a.value === b.value && a.container === b.container) continue;
			const from = a ? `source L${lineNumber(before, a.offset)}` : "";
			const to = b ? `current L${lineNumber(after, b.offset)}` : "";
			changes.push(`${kind} (${[from, to].filter(Boolean).join(", ")})`);
			break;
		}
	}
	return changes;
}

function lineNumber(text: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset; i++) if (text[i] === "\n") line++;
	return line;
}
