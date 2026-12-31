// Verify extension loading in an extracted bundle without invoking a model.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadExtensions } from "../app/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.PI_CODING_AGENT_DIR = resolve(root, "profile");
process.env.PI_TELEMETRY = "0";
process.env.PI_OFFLINE = "1";
const settings = JSON.parse(readFileSync(resolve(root, "profile/settings.json"), "utf8"));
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
console.log(JSON.stringify({ extensions: loaded.extensions.length, tools: names }, null, 2));
