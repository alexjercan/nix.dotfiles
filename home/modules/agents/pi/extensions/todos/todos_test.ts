// Runs the todos extension against a minimal fake Pi runtime.
// Run with: npm test
import { validateToolArguments } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { test } from "node:test";

import extension, { type Ledger } from "./todos.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Entry = { id: string; type: string; customType?: string; data?: unknown };
type ToolResult = { content: { type?: string; text: string }[]; details?: { summary: string } };
type Rendered = { render(width: number): string[] };
type Tool = {
	description: string;
	promptGuidelines: string[];
	parameters: { required?: string[]; properties: Record<string, { enum?: string[]; minimum?: number }> };
	execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<ToolResult>;
	renderCall: (args: Record<string, unknown>, theme: { fg: (color: string, text: string) => string }) => Rendered;
	renderResult: (
		result: ToolResult,
		options: { expanded: boolean },
		theme: { fg: (color: string, text: string) => string },
		context: { isError: boolean },
	) => Rendered;
};
type Command = { handler: (args: string, ctx: unknown) => Promise<void> };
type Shortcut = { handler: (ctx: unknown) => Promise<void> };
type ListComponent = { handleInput(data: string): void; render(width: number): string[] };

const KEY = { up: "\x1b[A", down: "\x1b[B", pageUp: "\x1b[5~", pageDown: "\x1b[6~", home: "\x1b[H", end: "\x1b[F", space: " ", escape: "\x1b", altT: "\x1bt" };

function fakePi(branch: Entry[] = []) {
	const handlers = new Map<string, Handler[]>();
	const tools = new Map<string, Tool>();
	const renderers = new Map<string, (message: { content: string }, options: { expanded: boolean; outputPad: number; keyHint: (...args: string[]) => string }, theme: unknown) => Rendered>();
	const commands = new Map<string, Command>();
	const shortcuts = new Map<string, Shortcut>();
	const notes: { message: string; type?: string }[] = [];
	const widgets = new Map<string, string[] | undefined>();
	const statuses = new Map<string, string | undefined>();
	// Rendered lines of the /todos list after each key.
	const screens: string[][] = [];
	const inputs: string[] = [];
	// Each element holds the keys for one opening of the /todos list.
	const keys: string[][] = [];

	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerTool(tool: Tool & { name: string }) {
			tools.set(tool.name, tool);
		},
		registerEntryRenderer(name: string, renderer: typeof renderers extends Map<string, infer R> ? R : never) {
			renderers.set(name, renderer);
		},
		registerMessageRenderer(name: string, renderer: typeof renderers extends Map<string, infer R> ? R : never) {
			renderers.set(name, renderer);
		},
		registerCommand(name: string, command: Command) {
			commands.set(name, command);
		},
		registerShortcut(key: string, shortcut: Shortcut) {
			shortcuts.set(key, shortcut);
		},
		appendEntry(customType: string, data: unknown) {
			branch.push({ id: `e${branch.length + 1}`, type: "custom", customType, data: structuredClone(data) });
		},
	};

	const ctx = {
		mode: "tui",
		hasUI: true,
		ui: {
			notify(message: string, type?: string) {
				notes.push({ message, type });
			},
			setStatus(key: string, text: string | undefined) {
				statuses.set(key, text);
			},
			setWidget(key: string, content: string[] | undefined) {
				widgets.set(key, content);
			},
			async input() {
				return inputs.shift();
			},
			custom<T>(factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (value: T) => void) => ListComponent) {
				return new Promise<T>((resolve) => {
					let closed = false;
					const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
					const component = factory({ requestRender() {} }, theme, {}, (value) => {
						closed = true;
						resolve(value);
					});
					for (const key of keys.shift() ?? [KEY.escape]) {
						if (closed) break;
						component.handleInput(key);
						screens.push(component.render(200));
					}
					assert.ok(closed, "the key script must close the list");
				});
			},
		},
		sessionManager: { getBranch: () => branch },
	};

	extension(pi as never);

	async function emit(event: string, fields: Record<string, unknown> = {}) {
		let result: unknown;
		for (const handler of handlers.get(event) ?? []) {
			result = (await handler({ type: event, ...fields }, ctx)) ?? result;
		}
		return result as Record<string, unknown> | undefined;
	}

	async function tool(name: string, params: Record<string, unknown> = {}) {
		const result = await tools.get(name)!.execute("call", params, undefined, undefined, ctx);
		return result.content[0]!.text;
	}

	function ledger(): Ledger {
		const snapshots = branch.filter((entry) => entry.customType === "tasks-ledger");
		return snapshots.at(-1)?.data as Ledger;
	}

	return { branch, renderers, notes, widgets, statuses, inputs, keys, ctx, emit, tool, tools, ledger, handlers, commands, shortcuts, screen: () => screens.at(-1) ?? [], screens };
}

test("records messages before the agent selects actionable todos", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "Fix the parser and update docs", source: "interactive" });
	await pi.emit("input", { text: "  Thanks ", source: "extension", streamingBehavior: "steer" });
	await pi.emit("input", { text: "Fix the parser and update docs", source: "rpc" });
	const snapshots = pi.branch.length;
	await pi.emit("input", { text: " \n ", source: "interactive" });
	assert.equal(pi.branch.length, snapshots, "empty input must not write snapshots");
	assert.deepEqual(pi.ledger().tasks, [], "input does not create todos");
	assert.deepEqual(pi.ledger().prompts.map((prompt) => [prompt.id, prompt.source]),
		[[1, "interactive"], [2, "extension"], [3, "rpc"]]);

	await pi.tool("todo_add", { title: "Fix parser" });
	await pi.tool("todo_add", { title: "Update docs" });
	await pi.tool("todo_add_subtodo", { title: "Read parser", parentId: 1 });
	assert.deepEqual(pi.ledger().tasks.map((task) => [task.title, task.parentId]),
		[["Fix parser", undefined], ["Update docs", undefined], ["Read parser", 1]]);
	assert.equal(pi.ledger().tasks.length, 3);
	await pi.tool("todo_update", {id: 3, status: "closed" });
	await pi.tool("todo_update", {id: 1, status: "closed" });
	const listing = await pi.tool("todo_list", { includeRequests: true });
	assert.match(listing, /P2: Thanks/);
	assert.match(listing, /\[x\] #1 Fix parser/);
	assert.match(listing, /\[ \] #2 Update docs/);

	// A replacement is a delete followed by a new todo.
	await pi.tool("todo_delete", {id: 2 });
	const replaced = await pi.tool("todo_add", { title: "Revise documentation" });
	assert.doesNotMatch(replaced, /Update docs/);
	assert.match(replaced, /\[ \] #4 Revise documentation/);
});

test("has only open and closed todos, without waiting, blocked, or resume behavior", async () => {
	const pi = fakePi();
	for (const event of ["message_start"]) {
		assert.equal(pi.handlers.has(event), false, `no ${event} handler`);
	}
	const update = pi.tools.get("todo_update")!;
	assert.deepEqual(update.parameters.properties.status!.enum, ["open", "closed"]);
	assert.deepEqual([...pi.tools.keys()], ["todo_list", "todo_plan", "todo_stop", "todo_add", "todo_add_subtodo", "todo_update", "todo_delete"]);
	assert.match(pi.tools.get("todo_list")!.promptGuidelines.join(" "), /todo_stop/);
	assert.match(pi.tools.get("todo_list")!.description, /not Tatr repository issues/);
	const add = pi.tools.get("todo_add")!.parameters;
	const subtodo = pi.tools.get("todo_add_subtodo")!.parameters;
	assert.deepEqual(add.required, ["title"]);
	assert.deepEqual(Object.keys(add.properties), ["title"]);
	assert.deepEqual(subtodo.required, ["parentId", "title"]);
	assert.deepEqual(Object.keys(subtodo.properties), ["parentId", "title"]);
	assert.equal(subtodo.properties.parentId!.minimum, 1);
	assert.equal(update.parameters.properties.id!.minimum, 1);

	// w, b, i, and p no longer open dialogs or change todos.
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Open work" });
	const snapshots = pi.branch.length;
	pi.keys.push(["w", "b", "i", "p", KEY.escape]);
	pi.inputs.push("unused");
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.equal(pi.branch.length, snapshots);
	assert.deepEqual(pi.inputs, ["unused"]);
	const screen = pi.screen().join("\n");
	assert.match(screen, /> \[ \] #1 Open work/);
	assert.doesNotMatch(screen, /waiting|blocked/);
});

test("/todos shows the checklist but not the recorded message history", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "Fix parser", source: "interactive" });
	await pi.emit("input", { text: "Thanks for the help", source: "interactive" });
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.match(pi.screen().join("\n"), /No todos\./);
	assert.doesNotMatch(pi.screen().join("\n"), /Fix parser|Thanks for the help/);

	await pi.tool("todo_add", { title: "Fix parser" });
	await pi.commands.get("todos")!.handler("", pi.ctx);
	const screen = pi.screen().join("\n");
	assert.match(screen, /> \[ \] #1 Fix parser/);
	assert.equal((screen.match(/Fix parser/g) ?? []).length, 1);
	assert.doesNotMatch(screen, /Thanks for the help/);
	assert.match(await pi.tool("todo_list", { includeRequests: true }), /P2: Thanks for the help/, "history remains in the ledger");
});

test("limits the checklist to ten rows and scrolls with the selected todo", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	for (let id = 1; id <= 25; id++) await pi.tool("todo_add", { title: `Task ${id}` });
	const snapshots = pi.branch.length;
	pi.keys.push(["?", ...Array(10).fill(KEY.down), "k", "j", KEY.pageDown, KEY.pageDown, KEY.pageUp, KEY.home, KEY.end, KEY.escape]);
	await pi.commands.get("todos")!.handler("", pi.ctx);
	const screen = (index: number) => pi.screens[index]!.join("\n");
	for (const lines of pi.screens) {
		assert.equal(lines.filter((line) => /\[[ x]\] #/.test(line)).length, 10);
		assert.equal(lines.filter((line) => line.startsWith("> ")).length, 1);
	}
	assert.match(screen(0), /Todos 1-10 of 25/);
	assert.doesNotMatch(screen(0), /#11 Task/);
	assert.match(screen(10), /Todos 2-11 of 25/);
	assert.match(screen(10), /> \[ \] #11 Task 11/);
	assert.match(screen(11), /> \[ \] #10 Task 10/);
	assert.match(screen(13), /Todos 12-21 of 25/);
	assert.match(screen(13), /> \[ \] #21 Task 21/);
	assert.match(screen(14), /Todos 16-25 of 25/);
	assert.match(screen(15), /Todos 6-15 of 25/);
	assert.match(screen(15), /> \[ \] #15 Task 15/);
	assert.match(screen(16), /Todos 1-10 of 25/);
	assert.match(screen(16), /> \[ \] #1 Task 1/);
	assert.match(screen(17), /> \[ \] #25 Task 25/);
	assert.equal(pi.branch.length, snapshots, "scrolling must not change the ledger");
	assert.match(await pi.tool("todo_list"), /#25 Task 25/, "model-facing listing is not truncated");
});

test("counts subtodos in the viewport and clamps it after deleting a subtree", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", { title: "Parent" });
	for (let id = 2; id <= 15; id++) await pi.tool("todo_add_subtodo", { parentId: 1, title: `Child ${id}` });
	await pi.tool("todo_add", { title: "Tail" });
	pi.keys.push([KEY.end, KEY.home, "x", KEY.space, "x", KEY.up, KEY.pageDown, KEY.escape]);
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.match(pi.screens[0]!.join("\n"), /Todos 7-16 of 16/);
	assert.equal(pi.screens[0]!.filter((line) => /\[[ x]\] #/.test(line)).length, 10);
	assert.match(pi.screens[0]!.join("\n"), /^    \[ \] #7 Child 7/m);
	assert.match(pi.screens[2]!.join("\n"), /> \[ \] #16 Tail/);
	assert.doesNotMatch(pi.screens[2]!.join("\n"), /of 16|Child|Parent/);
	assert.match(pi.screens[3]!.join("\n"), /> \[x\] #16 Tail/);
	assert.match(pi.screen().join("\n"), /No todos\./);
	assert.deepEqual(pi.ledger().tasks, []);
});

test("keeps the scrolled viewport when returning from an add dialog", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	for (let id = 1; id <= 20; id++) await pi.tool("todo_add", { title: `Task ${id}` });
	pi.keys.push([...Array(14).fill(KEY.down), "a"], ["?", KEY.escape]);
	pi.inputs.push("New task");
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.match(pi.screen().join("\n"), /Todos 6-15 of 21/);
	assert.match(pi.screen().join("\n"), /> \[ \] #15 Task 15/);
	assert.equal(pi.ledger().tasks.at(-1)!.title, "New task");
});

test("Alt+T opens the same checklist as /todos", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Verify shortcut" });
	await pi.commands.get("todos")!.handler("", pi.ctx);
	const commandScreen = pi.screen();
	await pi.shortcuts.get("alt+t")!.handler(pi.ctx);
	assert.deepEqual(pi.screen(), commandScreen);
	assert.match(pi.screen().join("\n"), /> \[ \] #1 Verify shortcut/);
});

test("Alt+T closes an open checklist and can reopen it", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Toggle checklist" });
	pi.keys.push([KEY.altT]);
	await pi.shortcuts.get("alt+t")!.handler(pi.ctx);
	assert.match(pi.screen().join("\n"), /alt\+t \/ esc close/);
	pi.keys.push([KEY.escape]);
	await pi.shortcuts.get("alt+t")!.handler(pi.ctx);
	assert.match(pi.screen().join("\n"), /> \[ \] #1 Toggle checklist/);
});

test("clips long recorded messages without generating todo titles", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "x".repeat(2000), source: "interactive" });
	assert.equal(pi.ledger().prompts[0]!.text, `${"x".repeat(1000)}...`);
	assert.deepEqual(pi.ledger().tasks, []);
});

test("restores recorded messages and agent-selected todos without duplicates", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "First request", source: "interactive" });
	await pi.emit("input", { text: "Second request", source: "extension" });
	await pi.tool("todo_add", { title: "Do first" });
	await pi.tool("todo_update", {id: 1, status: "closed" });

	const restored = fakePi([...pi.branch]);
	await restored.emit("session_start", { reason: "resume" });
	await restored.emit("session_tree", { newLeafId: null, oldLeafId: null });
	await restored.emit("session_start", { reason: "reload" });
	assert.equal(await restored.tool("todo_list"), await pi.tool("todo_list"));
	await restored.emit("input", { text: "Third request", source: "interactive" });
	await restored.tool("todo_add", { title: "Do third" });
	assert.deepEqual(restored.ledger().tasks.map((task) => [task.id, task.status]),
		[[1, "closed"], [2, "open"]]);
	assert.deepEqual(restored.ledger().prompts.map((prompt) => prompt.id), [1, 2, 3]);
});

test("deletes a todo with its subtodos for good", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "Old request", source: "interactive" });
	await pi.tool("todo_add", { title: "Old request" });
	await pi.tool("todo_add_subtodo", {title: "Step", parentId: 1 });
	await pi.tool("todo_add_subtodo", {title: "Detail", parentId: 2 });
	await pi.tool("todo_add", {title: "Keep" });

	const deleted = await pi.tool("todo_delete", {id: 1 });
	assert.match(deleted, /^Deleted #1, #2, #3\./);
	assert.doesNotMatch(deleted, /P1:/, "mutations omit request history");
	assert.match(await pi.tool("todo_list", { includeRequests: true }), /P1: Old request/, "prompt history stays available");
	assert.deepEqual(pi.ledger().tasks.map((task) => task.id), [4]);
	assert.equal(pi.statuses.get("todos"), "todos 0/1");

	const snapshots = pi.branch.length;
	await assert.rejects(pi.tool("todo_delete", {id: 1 }), /todo #1 does not exist/);
	await assert.rejects(pi.tool("todo_update", {id: 2, status: "closed" }), /todo #2 does not exist/);
	await assert.rejects(pi.tool("todo_add_subtodo", { title: "Late", parentId: 1 }), /todo #1 does not exist/);
	await assert.rejects(pi.tool("todo_add_subtodo", { title: "Zero", parentId: 0 }), /todo #0 does not exist/);
	assert.equal(pi.branch.length, snapshots, "failed changes must not write snapshots");

	// Ids are not reused after a delete.
	await pi.tool("todo_add", {title: "New" });
	assert.deepEqual(pi.ledger().tasks.map((task) => task.id), [4, 5]);

	// Deleting an open subtodo lets its parent close.
	await pi.tool("todo_add_subtodo", {title: "Child", parentId: 5 });
	await assert.rejects(pi.tool("todo_update", {id: 5, status: "closed" }), /open subtodos: #6/);
	await pi.tool("todo_delete", {id: 6 });
	await pi.tool("todo_update", {id: 5, status: "closed" });
	assert.equal(pi.ledger().tasks[1]!.status, "closed");
});

test("reopens closed parents when a subtodo reopens", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Parent" });
	await pi.tool("todo_add_subtodo", {title: "Child", parentId: 1 });
	await pi.tool("todo_update", {id: 2, status: "closed" });
	await pi.tool("todo_update", {id: 1, status: "closed" });
	await assert.rejects(pi.tool("todo_add_subtodo", {title: "Late", parentId: 1 }), /parent todo #1 is closed/);

	await pi.tool("todo_update", {id: 2, status: "open" });
	assert.equal(pi.ledger().tasks[0]!.status, "open");
});

test("persists tool and /todos changes and restores them in a new runtime", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", { title: "First" });
	await pi.tool("todo_add", { title: "Second" });

	// Close #2 and add two subtodos to #1. The add dialog keeps the cursor, so delete the first.
	pi.keys.push([KEY.down, KEY.space, KEY.up, "o"], ["o"], [KEY.down, "x", KEY.escape]);
	pi.inputs.push("Sub", "Sub 2");
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.match(pi.screen().join("\n"), /a add  o subtodo  x delete/);

	const expected = pi.ledger();
	assert.deepEqual(
		expected.tasks.map((task) => [task.id, task.title, task.status, task.parentId]),
		[
			[1, "First", "open", undefined],
			[2, "Second", "closed", undefined],
			[4, "Sub 2", "open", 1],
		],
	);
	assert.match(pi.screen().join("\n"), /\[ \] #1 First\n> {3}\[ \] #4 Sub 2/);

	const restored = fakePi([...pi.branch]);
	await restored.emit("session_start", { reason: "resume" });
	assert.equal(await restored.tool("todo_list"), await pi.tool("todo_list"));

	// Rule errors show in the list and do not write snapshots.
	const count = pi.branch.length;
	pi.keys.push([KEY.space, KEY.escape]);
	await pi.commands.get("todos")!.handler("", pi.ctx);
	assert.equal(pi.branch.length, count);
});

test("restores the ledger of the selected branch", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Keep" });
	const fork = pi.branch.length;
	await pi.tool("todo_add", {title: "Abandoned" });
	await pi.tool("todo_update", {id: 1, status: "closed" });

	pi.branch.splice(fork);
	await pi.emit("session_tree", { newLeafId: `e${fork}`, oldLeafId: null });
	const listing = await pi.tool("todo_list");
	assert.match(listing, /\[ \] #1 Keep/);
	assert.doesNotMatch(listing, /Abandoned/);

	pi.branch.splice(0);
	await pi.emit("session_tree", { newLeafId: null, oldLeafId: null });
	assert.equal(await pi.tool("todo_list"), "No todos.");
});

test("renders compact todo calls and results, with the full ledger on expansion", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.emit("input", { text: "Fix parser", source: "interactive" });
	await pi.tool("todo_add", { title: "Fix parser" });
	const listTool = pi.tools.get("todo_list")!;
	const theme = { fg: (_color: string, text: string) => text };
	const text = (component: Rendered) => component.render(100).map((line) => line.trimEnd()).join("\n").trimEnd();
	const call = (name: string, args: Record<string, unknown>) => text(pi.tools.get(name)!.renderCall(args, theme));
	assert.equal(call("todo_update", { id: 1, status: "closed" }), "todo_update #1 closed");
	assert.equal(call("todo_add", { title: "Fix parser" }), 'todo_add "Fix parser"');
	assert.equal(call("todo_add_subtodo", { parentId: 1, title: "Read parser" }),
		'todo_add_subtodo under #1 "Read parser"');
	assert.equal(call("todo_delete", { id: 1 }), "todo_delete #1");
	assert.equal(call("todo_list", {}), "todo_list");

	const list = await listTool.execute("call", {}, undefined, undefined, pi.ctx);
	const collapsed = text(listTool.renderResult(list, { expanded: false }, theme, { isError: false }));
	assert.equal(collapsed, "1 todo, 1 open");
	const expanded = text(listTool.renderResult(list, { expanded: true }, theme, { isError: false }));
	assert.match(expanded, /\[ \] #1 Fix parser/);

	const updateTool = pi.tools.get("todo_update")!;
	const update = await updateTool.execute("call", { id: 1, status: "closed" }, undefined, undefined, pi.ctx);
	assert.equal(text(updateTool.renderResult(update, { expanded: false }, theme, { isError: false })),
		"Todo #1 is closed.");
	assert.match(text(updateTool.renderResult(update, { expanded: true }, theme, { isError: false })),
		/\[x\] #1 Fix parser/);
	const error = { content: [{ type: "text", text: "Todo not found" }] };
	assert.equal(text(listTool.renderResult(error, { expanded: false }, theme, { isError: true })),
		"Todo not found");
});

test("batch plans validate nested schemas, preserve hierarchy, and commit atomically", async () => {
	const pi = fakePi();
	await pi.emit("session_start");
	await pi.tool("todo_add", { title: "Existing" });
	const tasks = [{ title: "Feature", children: [{ title: "Inspect" }, { title: "Implement", children: [{ title: "Verify" }] }] }];
	const tool = pi.tools.get("todo_plan")!;
	const validate = (args: unknown) => validateToolArguments({ name: "todo_plan", description: tool.description, parameters: tool.parameters } as never, { type: "toolCall", id: "plan", name: "todo_plan", arguments: args } as never);
	assert.deepEqual(validate({ tasks }), { tasks });
	assert.throws(() => validate({ tasks: [{ title: "Parent", children: [{ title: 5 }] }] }));
	assert.throws(() => validate({ tasks: [] }));
	const snapshots = pi.branch.length;
	const result = await pi.tool("todo_plan", { tasks });
	assert.equal(pi.branch.length, snapshots + 1);
	assert.doesNotMatch(result, /Existing/);
	assert.match(result, /  \[ \] #2 Feature\n    \[ \] #3 Inspect\n    \[ \] #4 Implement\n      \[ \] #5 Verify/);
	assert.match(await pi.tool("todo_list"), /#1 Existing/);
	const saved = structuredClone(pi.ledger());
	await assert.rejects(pi.tool("todo_plan", { tasks: [{ title: "Valid" }, { title: " " }] }), /empty/);
	assert.deepEqual(pi.ledger(), saved, "no partial plan or consumed IDs");
	await assert.rejects(pi.tool("todo_plan", { parentId: 999, tasks }), /does not exist/);
	await pi.tool("todo_update", { id: 1, status: "closed" });
	await assert.rejects(pi.tool("todo_plan", { parentId: 1, tasks }), /closed/);
	await pi.tool("todo_plan", { parentId: 4, tasks: [{ title: "Document" }] });
	assert.equal(pi.ledger().tasks.at(-1)!.parentId, 4);
	const restored = fakePi(structuredClone(pi.branch));
	await restored.emit("session_start");
	assert.equal(await restored.tool("todo_list"), await pi.tool("todo_list"));
});

test("continuation reviews are hidden, retain hierarchy, and stop silently", async () => {
	const pi = fakePi();
	await pi.tool("todo_plan", { tasks: [{ title: "Parent", children: [{ title: "Child" }] }] });
	const nudge = await pi.emit("agent_before_settle", boundary());
	const message = (nudge!.entries as { content: string; display: boolean }[]).at(-1)!;
	assert.equal(message.display, false);
	assert.match(message.content, /end without another response/);
	assert.match(message.content, /First decide/);
	assert.match(message.content, /call todo_stop/);
	assert.match(message.content, /\[ \] #1 Parent\n  \[ \] #2 Child/);
	const theme = { fg: (_color: string, text: string) => text, bg: (_color: string, text: string) => text, bold: (text: string) => text };
	const renderer = pi.renderers.get("todos-continue")!;
	const render = (expanded: boolean, width: number) => renderer(message, { expanded, outputPad: 1, keyHint: () => "expand" }, theme).render(width).join("\n");
	assert.equal(render(false, 80), "");
	assert.equal(render(true, 100), "");
	assert.doesNotThrow(() => render(true, 20));
	await assert.rejects(pi.tool("todo_stop", { reason: " " }), /empty/);
	const stopResult = await pi.tool("todo_stop", { reason: "Need user approval" });
	assert.doesNotMatch(stopResult, /No todos/);
	const stop = pi.tools.get("todo_stop")!;
	assert.deepEqual(stop.renderCall({}, theme).render(80), []);
	assert.deepEqual(stop.renderResult({ content: [{ text: stopResult }] }, { expanded: true }, theme, { isError: false }).render(80), []);
	assert.match(stop.renderResult({ content: [{ type: "text", text: "Invalid reason" }] }, { expanded: false }, theme, { isError: true }).render(80).join("\n"), /Invalid reason/);
	assert.equal(pi.branch.some((entry) => entry.customType === "todos-resume"), false);
	assert.equal(await pi.emit("agent_before_settle", boundary()), undefined);
	await pi.emit("before_agent_start", { messageType: "custom" });
	assert.equal((await pi.emit("agent_before_settle", boundary()))?.continue, true, "wake re-enables reviews");
});

test("resuming card appears only on actual work, once per review, and survives reload", async () => {
	const pi = fakePi();
	await pi.tool("todo_add", { title: "Work" });
	const cards = () => pi.branch.filter((entry) => entry.customType === "todos-resume");
	await pi.emit("tool_execution_start", { toolName: "read" });
	assert.equal(cards().length, 0, "normal work is not continuation");
	await pi.emit("agent_before_settle", boundary());
	await pi.emit("tool_execution_start", { toolName: "todo_list" });
	assert.equal(cards().length, 0);
	await pi.emit("tool_execution_start", { toolName: "read" });
	await pi.emit("tool_execution_start", { toolName: "todo_update" });
	assert.equal(cards().length, 1);
	const theme = { fg: (_c: string, text: string) => text, bg: (_c: string, text: string) => text, bold: (text: string) => text };
	const reloaded = fakePi(structuredClone(pi.branch));
	await reloaded.emit("session_start");
	const card = reloaded.renderers.get("todos-resume")!({ content: "" }, { expanded: false, outputPad: 1, keyHint: () => "" }, theme);
	assert.match(card.render(80).join("\n"), /Resuming todo work/);
	await pi.emit("agent_before_settle", boundary());
	await pi.emit("before_agent_start");
	await pi.emit("tool_execution_start", { toolName: "read" });
	assert.equal(cards().length, 1, "new user requests or subagent wakes discard stale review state");
	await pi.emit("agent_before_settle", boundary());
	await pi.tool("todo_stop", { reason: "Wait for subagent" });
	await pi.emit("tool_execution_start", { toolName: "read" });
	assert.equal(cards().length, 1, "stop clears pending announcement");
});

function boundary(fields: Record<string, unknown> = {}) {
	return { outcome: "completed", continue: false, entries: [], context: { pendingMessages: [] }, ...fields };
}

test("continues at settlement while todos are open", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	assert.equal(await pi.emit("agent_before_settle", boundary()), undefined, "no todos, no nudge");

	await pi.tool("todo_add", { title: "Fix parser" });
	await pi.tool("todo_add", { title: "Update docs" });
	const nudge = await pi.emit("agent_before_settle", boundary());
	assert.equal(nudge?.continue, true);
	const entries = nudge?.entries as { customType: string; content: string }[];
	assert.equal(entries.at(-1)!.customType, "todos-continue");
	assert.match(entries.at(-1)!.content, /#1 Fix parser\n\[ \] #2 Update docs/);

	await pi.emit("tool_call", { toolName: "bash" });
	await pi.tool("todo_update", {id: 1, status: "closed" });
	const next = await pi.emit("agent_before_settle", boundary());
	assert.doesNotMatch((next?.entries as { content: string }[]).at(-1)!.content, /#1 /, "closed todos are not listed");

	await pi.tool("todo_update", {id: 2, status: "closed" });
	assert.equal(await pi.emit("agent_before_settle", boundary()), undefined, "all closed, no nudge");
});

test("the review selects the earliest unfinished step in tree order, not the newest request", async () => {
	const pi = fakePi();
	await pi.tool("todo_add", { title: "Earlier work" });
	await pi.emit("input", { text: "Do more work later", source: "interactive" });
	await pi.tool("todo_add", { title: "Later work" });
	await pi.tool("todo_plan", { parentId: 1, tasks: [{ title: "First step" }, { title: "Second step" }] });
	const review = async () => {
		const nudge = await pi.emit("agent_before_settle", boundary());
		return (nudge?.entries as { content: string }[]).at(-1)!.content;
	};
	const first = await review();
	assert.match(first, /Next in queue: #3\./);
	assert.match(first, /unless the user explicitly asks to change the order/);
	assert.match(first, /blocked, call todo_stop rather than skipping it/);
	await pi.tool("todo_update", { id: 3, status: "closed" });
	assert.match(await review(), /Next in queue: #4\./);
	await pi.tool("todo_update", { id: 4, status: "closed" });
	assert.match(await review(), /Next in queue: #1\./);
	await pi.tool("todo_update", { id: 1, status: "closed" });
	assert.match(await review(), /Next in queue: #2\./);
});

test("does not nudge after an abort, an error, an existing continuation, or a queued message", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Work" });
	assert.equal(await pi.emit("agent_before_settle", boundary({ outcome: "aborted" })), undefined);
	assert.equal(await pi.emit("agent_before_settle", boundary({ outcome: "error" })), undefined);
	assert.equal(await pi.emit("agent_before_settle", boundary({ continue: true })), undefined);
	assert.equal(await pi.emit("agent_before_settle", boundary({ context: { pendingMessages: [{}] } })), undefined);
});

test("stops explicitly and resets for the next activity", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Wait for the job" });
	assert.equal((await pi.emit("agent_before_settle", boundary()))?.continue, true);
	await pi.tool("todo_stop", { reason: "Waiting for the job" });
	await pi.emit("tool_call", { toolName: "todo_list" });
	assert.equal(await pi.emit("agent_before_settle", boundary()), undefined, "stop survives subsequent inspection");
	assert.equal(pi.ledger().tasks[0]!.status, "open");
	await pi.emit("agent_settled");

	// A wake from a finished job starts a new activity with a fresh budget.
	assert.equal((await pi.emit("agent_before_settle", boundary()))?.continue, true);
});

test("stops after repeated nudges without a todo change", async () => {
	const pi = fakePi();
	await pi.emit("session_start", { reason: "startup" });
	await pi.tool("todo_add", {title: "Endless work" });
	for (let i = 0; i < 5; i++) {
		assert.equal((await pi.emit("agent_before_settle", boundary()))?.continue, true, `nudge ${i + 1}`);
		await pi.emit("tool_call", { toolName: "bash" });
	}
	assert.equal(await pi.emit("agent_before_settle", boundary()), undefined);
	assert.match(pi.notes.at(-1)!.message, /no todo changed after 5 nudges/);

	// A todo change resets the stall count.
	await pi.emit("agent_settled");
	for (let i = 0; i < 4; i++) {
		await pi.emit("agent_before_settle", boundary());
		await pi.emit("tool_call", { toolName: "bash" });
	}
	await pi.tool("todo_add", {title: "More work" });
	for (let i = 0; i < 5; i++) {
		assert.equal((await pi.emit("agent_before_settle", boundary()))?.continue, true, `nudge after change ${i + 1}`);
		await pi.emit("tool_call", { toolName: "bash" });
	}
});
