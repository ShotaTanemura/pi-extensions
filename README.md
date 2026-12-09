# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

It provides the subset of Claude Code tools that personal skills such as
`me-grill` expect:

- `Skill`
- `AskUserQuestion`
- `TodoWrite`
- `Agent`
- Plan mode with `ExitPlanMode`

The package is intentionally provider-agnostic. It does not depend on Claude
models. Role words such as `opus`, `sonnet`, and `haiku` are treated as
configurable role aliases and default to the active Pi session model.

## Plan mode

Plan mode is a read-only research and approval mode borrowed from Claude
Code's plan mode.

- Start with `/plan`, the `Ctrl+Alt+P` shortcut, or the `--plan` flag.
- Pi's own `write`, `edit`, and `powershell` tools are removed. `bash` is
  restricted to a read-only allowlist. MCP and third-party tools stay active
  only when they declare `readOnlyHint: true`; tools that reach other tools,
  such as `codemode` and `tool_search`, are blocked. Subagents are restricted
  to `read`, `grep`, `find`, `ls`, and `Skill`, and `Agent` worktree isolation
  is blocked. The shell gate also rejects `$` expansions, brace expansion,
  backslash line continuations, and unquoted globs inside an option; put a
  literal `$` in single quotes and quote option globs.
- Background agents that were queued or running before you entered plan mode
  keep the tools they started with. Plan mode warns with the count; use
  `/agents` to cancel them.
- The agent researches the repository and must write a complete plan naming
  the files that change, the order of work, the risks, and the proof.
- The agent calls `ExitPlanMode` with the plan. You can approve it, approve
  and save it as `plan.md`, edit it to request changes, or keep planning.
- Approving restores the tools that were active before plan mode.

Plan mode state is stored in the session and survives resume. The approved
plan is not added to `plan.md` unless you choose that option. `/plan status`
reports the current mode, and `/plan on` or `/plan off` set it explicitly.
In print and JSON modes there is no approval UI, so `--plan` produces a
read-only plan-only run and `ExitPlanMode` reports that approval is
unavailable.

This is a guardrail, not a sandbox. It removes Pi's file-writing tools and
filters shell commands, but it does not sandbox repository-configured git
commands or arbitrary code that an allowed command may run. Review the plan
before approving it, and keep using Pi's normal project trust and permission
settings for untrusted repositories.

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

Subagents run in the current working directory by default. Pass
`isolation: "worktree"` to run one in a temporary git worktree rooted at
`HEAD`. The worktree keeps the caller's subdirectory, so an agent started in
`packages/foo` works in `<worktree>/packages/foo`. The path and branch are
returned in the model-facing tool result and in the completion notice.

Worktrees do not include uncommitted parent changes. Changes are never
auto-applied. To integrate and clean up:

```bash
# <path> and <branch> are the values returned in the tool result
git -C <path> add -A
git -C <path> commit -m "agent changes"
git -C <repo> merge <branch>
git -C <repo> worktree remove --force <path>
git -C <repo> branch -d <branch>
rm -rf "$(dirname <path>)"
```

The extension suppresses repository hooks and neutralizes configured Git
filters during worktree creation, and it does not follow submodules.

Background agents are bounded. Defaults are two concurrent agents, sixteen
live agents per session, and a ten-minute timeout. `/agents` lists or cancels
them. Background agents only notify while the Pi session is alive; print mode
shuts them down when the process exits.

### Model roles

Role words map to roles, not to Claude model IDs:

| Word     | Role     |
| -------- | -------- |
| `opus`   | judgment |
| `sonnet` | worker   |
| `haiku`  | explorer |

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

## Nix and dotfiles integration

The recommended setup keeps skill content in its owning repository and points
Pi at it. For Home Manager:

```nix
# flake.nix inputs
me-stack.url = "github:ShotaTanemura/me-stack";
me-stack.flake = false;

# home module
let
  patchedGrilling = pkgs.runCommand "grilling-skill" { } ''
    cp -r ${inputs.mattpocock-skills}/skills/productivity/grilling $out
    chmod -R u+w $out
    cat ${./config/claude/skill-patches/grilling-askuserquestion.md} >> $out/SKILL.md
  '';
in
{
  programs.pi-coding-agent = {
    enable = true;

    settings = {
      packages = [
        "git:github.com/ShotaTanemura/pi-extensions@<tag-or-commit>"
      ];

      skills = [
        "${inputs.me-stack}/skills"
        "${patchedGrilling}"
        "${./config/claude/skills/me-grill}"
        "${./config/claude/skills/me-grill-with-docs}"
        "${inputs.mattpocock-skills}/skills/engineering/domain-modeling"
      ];
    };
  };
}
```

Pin the package to a tag or commit. If you use `pi install` instead of the
declarative `settings.packages` list, set `mutableSettings = true` so Pi can
write the package entry to `settings.json`.

The package itself is the extension. me-stack, me-grill, grilling, and
domain-modeling remain separate skill sources.

## Claude compatibility notes

Supported:

- `Skill`, `AskUserQuestion`, `TodoWrite`, `Agent`, and plan mode.
- `/plan`, `Ctrl+Alt+P`, `--plan`, and `ExitPlanMode`.
- `me-stack:` agent prefixes and `/me-grill` style command aliases.
- `isolation: "worktree"` and bounded background agents.
- Role words `opus`, `sonnet`, and `haiku` as provider-agnostic role aliases.

Not yet mapped:

- Claude Code's `/simplify` command.
- Claude Code's separate auto mode. Approving a plan restores the normal tool
  set; it does not enable per-edit auto-approval.
- `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, and `~/.claude/projects`
  assumptions in the later me-stack playbooks.
- Claude-only agent frontmatter fields such as `background` are ignored.
- Claude tool names in agent frontmatter (`Read`, `Grep`, `Glob`) are not
  mapped to Pi names yet; use Pi names (`read`, `grep`, `find`, `ls`).

## Development

```bash
bun install
prek install --allow-missing-config # one time, installs the commit hooks
bun run check
pi -e ./index.ts
```

`bun run check` runs every gate in order: `typecheck`, `lint`, `fmt:check`,
`test`, and `knip`. Each gate is also a script of its own.

- `bun fmt` formats TypeScript, JSON, YAML, TOML, and Markdown, and sorts
  imports and `package.json` keys. The output is tied to the bun version in
  `packageManager`, so bump the pin and run `bun fmt` in the same commit.
- `bun run lint` runs type-checked ESLint over `**/*.ts`.
- `bun run typecheck` runs `tsc --noEmit` with `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes` enabled.
- `bun run knip` reports unused files, dependencies, and exports.
- `bun run build` targets Node and externalizes the Pi host packages.

Hooks live in `prek.toml` and call the same scripts CI calls. `pre-commit`
formats and lints the staged files, `pre-push` runs typecheck, tests, and knip,
and `commit-msg` checks the subject with commitlint. Prek itself is not a
dependency; install it from <https://prek.j178.dev/> with `uv tool install prek`,
`mise use prek`, `brew install prek`, or the static release binary.

CI (`.github/workflows/ci.yml`) runs the same gates on every pull request and on
`main`, plus a build check and `actionlint` over the workflow file.

Integration tests and TUI checks use the real `pi` binary, which runs on Node.

## Packaging

Host packages are declared in `peerDependencies` and supplied by Pi at runtime.
They are also listed in `devDependencies` for local type checking and tests.
They are never listed in `dependencies` and are externalized by `bun build`.

Background subagent usage is shown in the completion details but is not added
to Pi 1.6.1 session totals, because that version has no public API for it.
