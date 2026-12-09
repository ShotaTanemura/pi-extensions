# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

It provides the subset of Claude Code tools that personal skills such as
`me-grill` expect:

- `Skill`
- `AskUserQuestion`
- `TodoWrite`
- `Agent`

The tools start inactive, so a plain Pi session shows only Pi's own tools and
carries none of their prompt text. All four switch on, and stay on for the rest
of the session, once a skill loads. A skill loads when you type `/skill:name`
(or one of the Claude-style aliases such as `/how`) for a skill Pi has
discovered, or when the model reads a discovered skill's `SKILL.md`. Any skill
triggers this, not only skills from a plugin. Activation is re-applied after
`/tree` and compaction. Child agent processes keep their
`--tools` and `--exclude-tools` fences, because Pi never registers a fenced
tool, so activation cannot reopen it.

The package is intentionally provider-agnostic. It does not depend on Claude
models. Role words such as `opus`, `sonnet`, and `haiku` are treated as
configurable role aliases and default to the active Pi session model.

## Agent

`Agent` runs a child `pi` process with `shell: false` and an explicit model.
Built-in agents:

- `Explore` is read-only (`read`, `grep`, `find`, `ls`).
- `general-purpose` inherits the parent's active tools.

A `<plugin>:<name>` reference resolves by plugin name. An agent carries a
`plugin` when `loadAgentsFromDir` is given one, and `acme:reviewer` then finds
the `reviewer` loaded for `acme`. User and project agents carry no plugin, so
they match any prefix, as the built-ins do. Skills resolve a prefix against the
skill's source or directory, and use it to break ties between skills of the
same name.

User agents load from `~/.pi/agent/agents/*.md`. Project agents
load from `.pi/agents/*.md` only when the project is trusted, and cannot
shadow built-in or user agents.

Plugin agents load from `agents/*.md` in each Claude-style plugin, meaning a
directory with `.claude-plugin/plugin.json`. Pi has no plugin concept, so the
plugin is found from its skills. For every skill Pi has loaded, by `pi install`,
`-e` or `--skill`, the nearest ancestor directory with that manifest is a
plugin root, and the manifest's `name` is the prefix. A plugin that ships no
skills is not found. A manifest name containing `:` is ignored. An unprefixed
name resolves to a built-in, user, or project agent before a plugin agent, and
`acme:name` resolves to the `acme` agent before any of them. Two plugins may
each define an agent with the same name, and the unprefixed name then picks the
first plugin Pi listed.

## Skill frontmatter

- `disable-model-invocation: true` hides a skill from the model. Pi already
  leaves it out of the system prompt and still runs it from `/skill:name`. The
  `Skill` tool now refuses it and leaves it out of its list of available
  skills.
- `argument-hint` is accepted and ignored. Pi's command list has no hint field
  for skills, so there is nowhere to show it.
- The `Skill` tool takes an optional `args` string, appended after the skill
  body as `/skill:name args` does in Pi. `$ARGUMENTS` is not substituted.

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

- `Skill`, `AskUserQuestion`, `TodoWrite`, `Agent`.
- `<plugin>:<name>` prefixes for agents and skills, and `/me-grill` style
  command aliases.
- `isolation: "worktree"` and bounded background agents.
- Role words `opus`, `sonnet`, and `haiku` as provider-agnostic role aliases.

Not yet mapped:

- Claude Code's `/simplify` command.
- `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, and `~/.claude/projects`
  assumptions in the later me-stack playbooks.
- Claude-only agent frontmatter fields such as `background` are ignored.
- Claude tool names in agent frontmatter (`Read`, `Grep`, `Glob`) are not
  mapped to Pi names yet; use Pi names (`read`, `grep`, `find`, `ls`).

### Supported mechanics

`MECHANICS`, exported from `index.ts`, lists each Claude Code mechanic with a
status of `full`, `partial`, or `missing`. `bun run mechanics` prints the same
list as JSON, so another repository's lint can check which mechanics a skill
may rely on.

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
