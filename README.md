# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

It provides the subset of Claude Code tools that personal skills such as
`me-grill` expect:

- `Skill`
- `AskUserQuestion`
- `TodoWrite`
- `Agent`

The package is intentionally provider-agnostic. It does not depend on Claude
models. Role words such as `opus`, `sonnet`, and `haiku` are treated as
configurable role aliases and default to the active Pi session model.

## Agent

`Agent` runs a child `pi` process with `shell: false` and an explicit model.
Built-in agents:

- `Explore` is read-only (`read`, `grep`, `find`, `ls`).
- `general-purpose` inherits the parent's active tools.
- `me-agent` reads the me-mode skill before working.
- `comment-sicko` is a read-only review agent.

`me-stack:` prefixes are accepted, so `me-stack:me-agent` resolves to
`me-agent`. User agents load from `~/.pi/agent/agents/*.md`. Project agents
load from `.pi/agents/*.md` only when the project is trusted, and cannot
shadow built-in or user agents.

Subagents run in the current working directory. Worktree isolation is not
available yet.

Background agents are bounded. Defaults are two concurrent agents, sixteen
live agents per session, and a ten-minute timeout. `/agents` lists or cancels
them. Background agents only notify while the Pi session is alive; print mode
shuts them down when the process exits.

### Model roles

Role words map to roles, not to Claude model IDs:

| Word | Role |
|---|---|
| `opus` | judgment |
| `sonnet` | worker |
| `haiku` | explorer |

Every role defaults to the active Pi model. Optional user-scope overrides live
in `~/.pi/agent/claude-compat.json`:

```json
{
  "models": {
    "judgment": "opencode/deepseek-v4-pro",
    "worker": "opencode/deepseek-v4.1-flash",
    "explorer": "opencode/deepseek-v4.1-flash"
  },
  "background": {
    "maxConcurrent": 2,
    "maxTotal": 16,
    "timeoutMs": 600000
  }
}
```

The child is always launched with an explicit `provider/model`. An unavailable
override falls back to the active model and reports the substitution.

## Development

```bash
bun install
bun run check
pi -e ./index.ts
```

`bun test` runs the unit tests. `bun run typecheck` runs `tsc --noEmit`.
`bun run build` targets Node and externalizes the Pi host packages.
Integration tests and TUI checks use the real `pi` binary, which runs on Node.

## Packaging

Host packages are declared in `peerDependencies` and supplied by Pi at runtime.
They are also listed in `devDependencies` for local type checking and tests.
They are never listed in `dependencies` and are externalized by `bun build`.

Background subagent usage is shown in the completion details but is not added
to Pi 1.6.1 session totals, because that version has no public API for it.
