# AGENTS.md

Global agent instructions. Repository `AGENTS.md` files define project tools,
workflow, and conventions.

- Be brief and direct. Remove preambles, repetition, and filler.
- Use short sentences and ASD-STE100 Simplified Technical English.
- Use ASCII punctuation. Do not use emojis or decorative non-ASCII symbols in
 agent-authored prose.
- Preserve user authorship. Never add AI attribution or co-author trailers.
- Use session todos for progress within the current conversation. Tatr is the
  repository issue tracker for requested durable, tracked work. Do not create
  a Tatr issue just to assign priority to a session todo.
- Stop helper processes by recorded PID. Never use broad process matching.
- Delete with `rm` on literal absolute paths only: no shell variables, globs,
  `~`, `..` or command substitution in a target. Recursive deletes stay under
  `/tmp/claude-1000/` or inside the project. A hook denies anything else.
- Never kill a tmux server. Target only owned panes, windows, or sessions.
- For commands give me `fish` based commands.
