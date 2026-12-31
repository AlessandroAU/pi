import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import steWritingExtension from "../extensions/ste.ts";

export function project(t, executor) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-ste-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const notifications = [];
	const ctx = { cwd, ui: { notify: (message, level) => notifications.push({ message, level }) } };
	const handlers = {};
	const tools = {};
	const commands = {};
	const exec =
		executor ??
		((cmd, args) => {
			const r = spawnSync(cmd, args, {
				cwd,
				env: { ...process.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd, PYTHONDONTWRITEBYTECODE: "1" },
				windowsHide: true,
				encoding: "utf8",
				timeout: 15000,
			});
			if (r.error) throw r.error;
			return { code: r.status, stdout: r.stdout, stderr: r.stderr };
		});
	steWritingExtension({
		on: (type, handler) => {
			handlers[type] = handler;
		},
		registerTool: (tool) => {
			tools[tool.name] = tool;
		},
		registerCommand: (name, command) => {
			commands[name] = command;
		},
		exec,
	});
	const save = (path, text) => writeFileSync(join(cwd, path), text);
	const command = (name, args) => commands[name].handler(args, ctx);
	const tool = (name, params) => tools[name].execute("test", params, undefined, undefined, ctx);
	const start = (path, toolCallId = "a", toolName = "edit") =>
		handlers.tool_call({ toolCallId, toolName, input: { path } }, ctx);
	const finish = (toolCallId = "a", isError = false) =>
		handlers.tool_result({ toolCallId, isError, content: [{ type: "text", text: "Saved" }] }, ctx);
	return { cwd, notifications, handlers, save, command, tool, start, finish };
}
