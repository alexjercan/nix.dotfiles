import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const guidance = [
	"Subagents cannot see or update the parent session's todo queue. Before delegating queued work with subagent_create, use todo_list to read the todo and its relevant subtodos. Never forward a bare instruction such as 'work on todo X' or assume the child has the parent conversation.",
	"Write a standalone task brief in the child's prompt. Explain what to change or investigate and why. Include relevant files or paths, prior decisions, and work already done. State what the child owns, what it must leave alone, any constraints, how to verify the result, and what evidence to report.",
	"Include the todo ID for tracking only. If the child could not do the job with the ID removed, add the missing context before delegating. If a necessary requirement is still unclear, ask the user before assigning the work. Do not copy the whole queue or require the child to create its own todos.",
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
