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
