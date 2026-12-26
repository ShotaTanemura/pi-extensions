# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

```bash
bun install
bun run check
bun run dev
```

- `index.ts` registers every tool.
- `src/mechanics.ts` defines the mechanics list; `bun run mechanics` prints it as JSON.
- `package.json` lists the scripts and the Pi extension entry.

Plan approval over RPC uses extension UI dialogs. An RPC client that handles those dialogs passes `--rpc-dialogs`; without it, `ExitPlanMode` reports approval unavailable instead of waiting.
