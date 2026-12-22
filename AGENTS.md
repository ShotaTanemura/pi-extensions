# Agent notes

## Before you commit

The repository has commit hooks. Run the gates yourself first, because CI runs
the same commands:

```bash
bun run check
prek run --all-files
```

Install `prek` separately (`uv tool install prek`), then run
`prek install --allow-missing-config` once per clone. It is not a dependency, so
`bunx prek` would download the npm package, whose binary does not start on NixOS.

Never bypass a hook with `--no-verify`. If a gate fails, fix the finding.

## What each gate expects

- **`bun fmt` owns layout.** Do not hand-format imports, quotes, or line breaks.
  Run `bun fmt`. Formatting is tied to the bun version in `packageManager`.
- **ESLint runs type-checked.** `require-await` is off because Pi event handlers
  and tool `execute` methods are async by contract. Everything else in the
  config is an error, so a new suppression needs a reason on the line.
- **`exactOptionalPropertyTypes` is on.** When a producer always sets a key with
  a possibly undefined value, declare it `field?: T | undefined` rather than
  spreading the key in conditionally.
- **`noUncheckedIndexedAccess` is on.** Add the guard the type asks for. Do not
  reach for `!`.
- **`knip` fails on unused files, exports, and dependencies.** Delete dead code
  instead of exporting it for later. A symbol used only inside its own module
  does not get `export`.

## Where things live

- `src/` holds the extension modules, `tests/` holds `bun:test` suites, and
  `index.ts` registers every tool.
- `prek.toml` is the source of the hook commands, and `.github/workflows/ci.yml`
  runs the same scripts.
