// Verify extension loading in an extracted bundle without invoking a model.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadExtensions } from "../app/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.PI_CODING_AGENT_DIR = resolve(root, "profile");
process.env.PI_TELEMETRY = "0";
process.env.PI_OFFLINE = "1";
const python = process.platform === "win32" ? "runtime/python" : "runtime/python/bin";
process.env.PATH = resolve(root, python) + delimiter + process.env.PATH;
const settings = JSON.parse(readFileSync(resolve(root, "profile/settings.json"), "utf8"));
assert.ok(settings.packages.includes("./npm/node_modules/pi-ste-writing-local"));
const paths = [];
for (const source of settings.packages) {
	const directory = resolve(root, "profile", source);
	const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
	for (const entry of manifest.pi?.extensions ?? []) {
		const target = resolve(directory, entry);
		if (/\.[cm]?[jt]s$/.test(entry)) paths.push(target);
		else {
			for (const child of readdirSync(target)) {
				if (/\.[cm]?[jt]s$/.test(child)) paths.push(resolve(target, child));
			}
		}
	}
}
const loaded = await loadExtensions(paths, root);
assert.deepEqual(loaded.errors, []);
const names = loaded.extensions.flatMap((extension) => [...extension.tools.keys()]);
assert.equal(new Set(names).size, names.length, "Duplicate extension tool names");
for (const expected of ["ask_user_question", "ste_lint", "ste_sweep"]) assert.ok(names.includes(expected), expected);
const writing = loaded.extensions.find((extension) => extension.tools.has("ste_lint"));
assert.ok(writing.commands.has("ste-auto") && writing.commands.has("ste-lint"));
const lint = writing.tools.get("ste_lint").definition;
const result = await lint.execute("verify", { text: "You should wait.", strict: true }, undefined, undefined, { cwd: root });
assert.equal(result.details.score_version, 3, result.content[0].text);
assert.equal(result.details.total, 0);
console.log(JSON.stringify({ extensions: loaded.extensions.length, tools: names }, null, 2));
