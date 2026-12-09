import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const guidance = [
	"Subagents cannot see or update the parent session's todo queue. Before delegating queued work with subagent_create, use todo_list to identify the relevant todo. Put its ID, objective, relevant context, constraints, and acceptance checks in the child's prompt. Do not copy the whole queue or require the child to create its own todos.",
	"The parent owns todo updates. Use todo_update to close a todo when the worker report shows its acceptance checks are met. Follow up on partial, unclear, or blocked results instead of automatically closing the todo. If the user asked to review evidence or approve the result first, show the evidence and leave the todo open until the user approves.",
].join("\n");

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", ({ systemPromptOptions }) => {
		const { selectedTools, hiddenTools, sections } = systemPromptOptions;
		const available = (name: string) => selectedTools?.includes(name) && !hiddenTools?.includes(name);
		if (["todo_list", "todo_update", "subagent_create"].every(available)) {
			sections.todo_delegation = guidance;
		} else {
			delete sections.todo_delegation;
		}
	});
}
