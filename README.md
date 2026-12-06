# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

It provides the subset of Claude Code tools that personal skills such as
`me-grill` expect:

- `Skill`
- `AskUserQuestion`
- `TodoWrite`
- `Agent` (Phase 2)

The package is intentionally provider-agnostic. It does not depend on Claude
models. Role words such as `opus`, `sonnet`, and `haiku` are treated as
configurable role aliases and default to the active Pi session model.

## Development

```bash
bun install
bun run check
pi -e ./index.ts
```

`bun test` runs the unit tests. `bun run typecheck` runs `tsc --noEmit`.
Integration tests and TUI checks use the real `pi` binary, which runs on Node.

## Packaging

Host packages are declared in `peerDependencies` and supplied by Pi at runtime.
They are also listed in `devDependencies` for local type checking and tests.
They are never listed in `dependencies` and are externalized by `bun build`.
