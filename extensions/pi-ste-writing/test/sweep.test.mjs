import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { project } from "./harness.mjs";

test("a Git subtree names the exact edit target and accepts Unicode file names", async (t) => {
	const p = project(t);
	execFileSync("git", ["init", "-q"], { cwd: p.cwd });
	mkdirSync(join(p.cwd, "docs"));
	p.save("README.md", "Leverage robust tools.");
	p.save("docs/README.md", "Leverage robust tools.");
	p.save("docs/café.md", "Leverage the tool to work with files.");
	const sweep = (done) => p.tool("ste_sweep", { root: "docs", done });
	const initial = await sweep();
	assert.equal(initial.details.files_scanned, 2);
	const target = join(p.cwd, "docs", "README.md");
	assert.ok(initial.content[0].text.includes(`NEXT FILE: ${JSON.stringify(target)}`));
	assert.ok(initial.content[0].text.includes(`Rewrite ${JSON.stringify(target)}`));
	p.save("docs/README.md", "Use tools.");
	const next = await sweep(target);
	assert.equal(next.details.verdict.status, "passed");
	assert.equal(next.details.current.file, "café.md");
	p.save("docs/café.md", "Use tools.");
	assert.equal((await sweep("café.md")).details.all_pass, true);
});

test("sweep respects exclusions, checks actual edits and retries without directing a checkout", async (t) => {
	const p = project(t);
	const sweep = async (params = {}) => {
		const result = await p.tool("ste_sweep", params);
		assert.ok(!result.isError, result.content[0].text);
		return result.details;
	};
	p.save("doc.md", "Leverage the tool to work with files.");
	p.save("THIRD-PARTY.txt", "Leverage robust.");
	p.save("code.py", "Leverage robust.");
	p.save("ignored.md", "Leverage robust.");
	p.save(".ste-sweepignore", "ignored.md\n");
	const initial = await sweep();
	assert.equal(initial.files_scanned, 1);
	assert.equal(initial.current.file, "doc.md");
	const done = { done: "doc.md" };
	const unchanged = await sweep(done);
	assert.equal(unchanged.verdict.status, "unchanged");
	assert.equal(unchanged.current.attempts, 0);
	p.save("doc.md", "Leverage robust tools.");
	const worse = await sweep(done);
	assert.equal(worse.verdict.status, "worse");
	assert.doesNotMatch(worse.verdict.message, /checkout|revert/i);
	assert.equal(worse.current.attempts, 1);
	assert.equal(readFileSync(join(p.cwd, "doc.md"), "utf8"), "Leverage robust tools.");
	p.save("doc.md", "You should use the tool.");
	const pass = await sweep(done);
	assert.equal(pass.verdict.status, "passed");
	assert.equal(pass.all_pass, true);
	assert.equal(pass.done, true);
});

test("strict mode accepts permissions and stops after two unsuccessful attempts", async (t) => {
	const p = project(t);
	const sweep = async (params = {}) => (await p.tool("ste_sweep", { strict: true, ...params })).details;
	p.save("a.md", "You may stop. You should check. The server shall wait.");
	p.save("b.md", "However, run this.");
	const initial = await sweep();
	assert.equal(initial.files_passing, 1);
	assert.equal(initial.current.file, "b.md");
	p.save("b.md", "However, start this.");
	await sweep({ done: "b.md" });
	p.save("b.md", "However, stop this.");
	const end = await sweep({ done: "b.md" });
	assert.equal(end.done, true);
	assert.equal(end.all_pass, false);
	assert.equal(end.files_given_up, 1);
	assert.equal(end.given_up[0].attempts, 2);
	await sweep({ reset: true });
	assert.equal((await sweep()).current.attempts, 0);
});
