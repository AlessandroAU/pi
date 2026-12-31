import assert from "node:assert/strict";
import test from "node:test";
import { MAX_ANALYSIS_BYTES, protectedChanges } from "../lib/protected.ts";
import { project } from "./harness.mjs";

const mutations = [
	["The client calls the server.", "The server calls the client.", "actor reversal"],
	["The client must call the server.", "The server must call the client.", "actor reversal"],
	["The client may not call the server.", "The server may not call the client.", "actor reversal"],
	["Only start if ready.", "Start if ready.", "qualifier"],
	["Use 10 mV.", "Use 10 V.", "numeric-token"],
	["Use 10mA.", "Use 10A.", "numeric-token"],
	["Edit src/app.ts.", "Edit src/other.ts.", "path"],
	["Edit src\\app.ts.", "Edit src\\other.ts.", "path"],
	["Stop at more than 25 files.", "Stop at 25 files.", "limit"],
	["Stop at >= 10.", "Stop at > 10.", "limit"],
	["Use -5.", "Use 5.", "numeric-token"],
	["Operators should back up files.", "Back up files.", "modal-phrase"],
	["You may run it.", "You can run it.", "modal-phrase"],
	["The client shall stop.", "The client should stop.", "modal-phrase"],
	["You must not restart.", "You must restart.", "negation"],
	["Do not retry.", "Retry.", "negation"],
	["Use `cachectl --dry-run`.", "Use `cachectl`.", "inline-code"],
	["~~~sh\nrun fast\n~~~", "~~~sh\nrun slow\n~~~", "fenced-code"],
	["[help](docs/a(b))", "[help](docs/a(c))", "link-destination"],
	["Call https://abc.dev", "Call https://def.dev", "bare-url"],
	["Edit /var/config", "Edit /var/log", "path"],
	["Set $CACHE", "Set $DATA", "environment-variable"],
	["Pass --old", "Pass --new", "cli-flag"],
	['Read "Server busy"', 'Read "Timeout"', "quoted-text"],
	["Read “Server busy”", "Read “Timeout”", "quoted-text"],
	["Wait 5 seconds and read for 30 seconds.", "Wait 30 seconds and read for 5 seconds.", "numeric-token"],
	["Send HTTP requests.", "Send POST requests.", "identifier"],
];

test("technical edits are detected even if the style score improves", () => {
	for (const [from, to, kind] of mutations) {
		const changes = protectedChanges(`Title\n${from}`, `Title\n\n${to}`);
		assert.ok(
			changes.some((change) => change.startsWith(`${kind} (`)),
			from,
		);
	}
});

test("soft wraps, list numbering, CRLF and prose around code are not technical changes", () => {
	assert.deepEqual(
		protectedChanges(
			"1. You must not leverage `foo`.\r\n\r\n~~~sh\r\ncmd\r\n~~~",
			"2. You must\nnot use `foo`.\n\n~~~sh\ncmd\n~~~",
		),
		[],
	);
});

test("the guard preserves tool output, flags changes without Python, and forgets originals after a run", async (t) => {
	const p = project(t, () => {
		throw new Error("Python missing");
	});
	await p.command("ste-auto", "on");
	const first = "Private\nYou should wait 9 seconds. Use `secret-a`.";
	const changed = "Private\nWait 12 seconds. Use `secret-b`.";
	p.save("a.md", first);
	await p.start("a.md");
	p.save("a.md", changed);
	const result = await p.finish();
	assert.equal(result.content[0].text, "Saved");
	assert.match(result.content[1].text, /modal-phrase \(source L2\)/);
	assert.match(result.content[1].text, /numeric-token \(source L2, current L2\)/);
	assert.doesNotMatch(JSON.stringify(result), /Private|secret|seconds/);
	await p.start("a.md");
	p.save("a.md", first);
	assert.equal(await p.finish(), undefined);
	p.handlers.agent_end();
	p.save("a.md", changed);
	await p.start("a.md");
	p.save("a.md", first);
	assert.match((await p.finish()).content[1].text, /modal-phrase/);
});

test("code, disabled checks, failed writes and unmatched tool results are silent", async (t) => {
	let calls = 0;
	const p = project(t, () => {
		calls++;
		throw new Error();
	});
	await p.command("ste-auto", "on");
	p.save("a.ts", "5");
	await p.start("a.ts");
	p.save("a.ts", "8");
	assert.equal(await p.finish(), undefined);
	assert.equal(calls, 0);
	await p.start("new.md", "a", "write");
	await p.command("ste-auto", "off");
	p.save("new.md", "should");
	await p.start("new.md", "b");
	p.save("new.md", "must");
	await p.command("ste-auto", "on");
	assert.equal(await p.finish("a"), undefined);
	assert.equal(await p.finish("b"), undefined);
	await p.start("new.md");
	assert.equal(await p.finish("a", true), undefined);
	assert.equal(await p.finish(), undefined);
});

test("interleaved calls keep separate baselines and ignore unchanged technical content", async (t) => {
	const p = project(t);
	await p.command("ste-auto", "1000");
	p.save("a.md", "Wait 5 seconds.");
	p.save("b.txt", "You may begin.");
	await Promise.all([p.start("a.md", "one"), p.start("b.txt", "two", "write")]);
	p.save("b.txt", "You may start.");
	p.save("a.md", "Wait 8 seconds.");
	assert.equal(await p.finish("two"), undefined);
	assert.match((await p.finish("one")).content[1].text, /numeric-token/);
});

test("style feedback is limited to new or worsening prose above threshold", async (t) => {
	const p = project(t);
	await p.command("ste-auto", "2.5");
	await p.start("a.md", "a", "write");
	p.save("a.md", "Leverage robust tools.");
	assert.match((await p.finish()).content[1].text, /STE style/);
	await p.start("a.md");
	p.save("a.md", "Leverage robust tools for all requests.");
	assert.equal(await p.finish(), undefined);
	await p.start("a.md");
	p.save("a.md", "Leverage robust tools.");
	assert.match((await p.finish()).content[1].text, /STE style/);
});

test("the guard starts no Python process before a write, on failure or for unchanged content", async (t) => {
	let probes = 0;
	const p = project(t, () => {
		probes++;
		throw new Error("Python missing");
	});
	await p.command("ste-auto", "on");
	p.save("test.md", "Wait 5 seconds.");
	await p.start("test.md");
	assert.equal(await p.finish("a", true), undefined);
	await p.start("test.md");
	assert.equal(await p.finish(), undefined);
	assert.equal(probes, 0);
});

test("oversized or invalid UTF-8 sources never block editing", async (t) => {
	const p = project(t);
	await p.command("ste-auto", "on");
	for (const bytes of [Buffer.alloc(MAX_ANALYSIS_BYTES + 1), Buffer.from([0xff])]) {
		p.save("old.md", bytes);
		await p.start("old.md");
		p.save("old.md", "Clean.");
		assert.match((await p.finish()).content[1].text, /Check the diff manually/);
	}
});

test("strict lint protects obligation words, code, links and quoted diagnostics", async (t) => {
	const p = project(t);
	const text = [
		"You should start. You may retry. The client shall wait. You must not stop.",
		"",
		'Read "Cannot begin; try again — however". Use `leverage; robust`.',
		"See https://example.org/leverage.",
		"~~~text",
		"however; robust —",
		"~~~",
		"```sh",
		"echo 'however; robust —'",
		"```",
	].join("\n");
	const { details } = await p.tool("ste_lint", { text, strict: true });
	assert.equal(details.score_version, 3);
	assert.equal(details.total, 0);
	const long = await p.tool("ste_lint", { text: "Read it. ".repeat(7) });
	assert.equal(long.details.violations["long_paragraph(>6s)"], 1);
	assert.equal(details["em_dash(slop-marker)"], 0);
	assert.equal((await p.tool("ste_lint", { path: "x", text })).isError, true);
});

test("strict command accepts quoted file names, and wrapped sentences keep their word count", async (t) => {
	const p = project(t);
	p.save("file [1].md", "However, use it.");
	await p.command("ste-lint", '"file [1].md" --strict');
	assert.match(p.notifications[0].message, /strict target 1\.5/);
	assert.match(p.notifications[0].message, /strict_banned_word=1/);
	const text =
		"Read the file and check the date before you start the server\nand then wait for the first request to arrive.";
	const before = (await p.tool("ste_lint", { text })).details;
	const after = (await p.tool("ste_lint", { text: text.replace("\n", " ") })).details;
	assert.equal(before.violations["long_sentence(>20w)"], 1);
	assert.deepEqual(after.violations, before.violations);
});
