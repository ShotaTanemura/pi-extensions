# pi-claude-compat

A Claude Code tool compatibility layer for Pi.

It provides the subset of Claude Code tools that personal skills such as
`me-grill` expect:

- `Skill`
- `AskUserQuestion`
- `TodoWrite`
- `Agent`
- `SendMessage`
- `WebSearch`

The tools start inactive, so a plain Pi session shows only Pi's own tools and
carries none of their prompt text. All six switch on, and stay on for the rest
of the session, once a skill loads. A skill loads when you type `/skill:name`
(or one of the Claude-style aliases such as `/how`) for a skill Pi has
discovered, or when the model reads a discovered skill's `SKILL.md`. Any skill
triggers this, not only skills from a plugin. Activation is re-applied after
`/tree` and compaction. Child agent processes keep their
`--tools` and `--exclude-tools` fences, because Pi never registers a fenced
tool, so activation cannot reopen it.

The package is intentionally provider-agnostic. It does not depend on Claude
models. The roles `judge`, `worker`, and `scout`, and the aliases `opus`,
`sonnet`, and `haiku`, map to configurable model lists and default to the active
Pi session model.

## Plan mode

Plan mode is a read-only exploration mode. It is always available from session
start and adds no prompt text or tools until it is active. Toggle it with
`/plan`, `Ctrl+Alt+P` in the TUI, or start a session with `--plan` when the
current branch has no saved plan-mode entry. Entering plan mode sets a footer
status and posts a notice. Leaving plan mode restores the removed tools and
clears the status.

While plan mode is active, only read-only tools are visible and callable.
Built-in `read`, `grep`, `find`, `ls`, and `bash` are allowed. Built-in `edit`
and `write` are removed from the active set and blocked. `AskUserQuestion`,
`Skill`, `TodoWrite`, `WebSearch`, and `Agent` stay available when they are
already active, and `SendMessage` is blocked. `powershell` stays in the active
set but every call is blocked because the validator has no PowerShell grammar.
Unknown tools and MCP tools are blocked unless their metadata declares
`annotations.readOnlyHint === true` and does not declare
`annotations.openWorldHint === true`. `readOnlyHint` is author-declared and
unverified, so only enable extensions whose tool annotations you trust.
`ExitPlanMode` is active only in plan mode.

`bash` stays active but its command is checked with a quote-aware lexer
against a strict read-only allowlist. Compound commands are allowed only when
every segment passes; `;`, `&&`, `||`, `|`, and bare newlines split segments,
and backslash-newline joins lines. Single quotes are literal. Double quotes
allow escaped `"`, `\`, `$`, and backtick, keep other backslashes literal, and
join lines on backslash-newline; unescaped `$` and backticks inside them are
rejected. Unquoted backslashes escape the next character. Unquoted `$`,
backticks, comments, backgrounding, parentheses, brace expansion, globs,
environment assignment prefixes, input redirection, heredocs, and process
substitution are rejected, as are unterminated quotes. Unquoted `{`, `}`,
`*`, `?`, and `[` are rejected because expansion can turn an argument into an
option such as `-i`. Redirects are allowed only to `/dev/null` (`>`, `>>`,
`1>`, `2>`, `&>`) or as fd duplication (`2>&1`, `1>&2`, `>&1`, `>&2`), and are
stripped before the command validator runs. A redirect must precede a command
in the same segment; a redirect-only segment is rejected. Commands whose
arguments can write files or run programs are rejected even when the command
itself is read-only. `cd` accepts at most one directory,
repeatable `-L` or `-P` before it, and `--`. `git` accepts repeatable `-C`
with the path as its argument before its read-only subcommand. Paths given to
`cd` or `git -C` can point at any local repository, and git honors the target
repository's configuration. `sed` accepts a read-only script subset: line addresses and
ranges, `p`, `d`, `q`, `=`, `l`, `s` without `e`, `w`, or `W` flags, and `y`,
while in-place and file options and the `e`, `w`, `W`, `r`, and `R` commands
are blocked. The list is a guardrail, not a sandbox; the `tool_call` handler
enforces it for every direct, nested, and codemode call.

The model receives plan-mode instructions through the `plan-mode` system prompt
section. When the plan is ready, the model calls `ExitPlanMode` with the plan
text. In the TUI, a scrollable review view offers Execute, Keep planning, and
Refine with feedback. Execute restores tools, records the plan in the session,
and starts an implementation turn. Refine returns the editor feedback to the
model as the tool result and stays in plan mode. In RPC, print, and JSON modes,
approval is unavailable: the tool result says that approval needs an
interactive TUI and tells the model not to call `ExitPlanMode` again.

Plan state and the last plan live only in custom session entries of type
`plan-mode` on the current branch. The last entry wins, and an absent entry
means plan mode is off. There are no project files. Session start and tree
navigation restore plan mode in both directions, and compaction, MCP server
changes, input, and agent starts reapply the tool fence. The state stores only
the tools the fence removed, so leaving plan mode restores those tools and
removes `ExitPlanMode`.

In plan mode, `Agent` may still spawn any agent definition, but the child gets
only `read, grep, find, ls`, `--no-mcp`, and a short read-only instruction
appended to its system prompt. `isolation: "worktree"` is refused because
creating a worktree writes to the repository. Entering plan mode is refused
while any subagent is running or queued; wait for them to finish or cancel them
with `/agents` first.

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
skills is not found. An unprefixed
name resolves to a built-in, user, or project agent before a plugin agent, and
`acme:name` resolves to the `acme` agent before any of them. Two plugins may
each define an agent with the same name, and the unprefixed name then picks the
first plugin Pi listed.

## WebSearch

`WebSearch` searches the web through a local SearXNG instance. It takes a
required `query` and an optional `limit` from 1 to 10 (default 5), and returns a
numbered list of titles, URLs, and snippets. Requests time out after 10 seconds.

Set the instance base URL with `searxng.url` in
`~/.pi/agent/claude-compat.json`; it defaults to `http://127.0.0.1:8888`, and
trailing slashes are ignored. The value must be an http(s) URL without a query
or fragment. If `searxng.url` is invalid, the tool returns the configuration
problem instead of falling back to the default. Credentials in the URL are
omitted from error messages, and responses over 1 MiB are rejected. The tool
requests `<base>/search` with
`format=json` and `q=<query>`, so SearXNG must enable its JSON output format
(`search.formats: [json]` in SearXNG's `settings.yml`). When the server is unreachable,
returns a non-2xx status, times out, or returns invalid JSON, the tool returns
an error naming the configured URL and suggests checking `searxng.url` and the
JSON format setting.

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

### Agent ids and SendMessage

Every spawned agent gets an id such as `agent-3`. The `Agent` result, the
completion notice, and `/agents` show it, and `/agents` keeps finished agents
in its list.

`SendMessage({ to, message })` continues an earlier agent. `to` is an agent id,
or an agent name when exactly one agent has it. A finished agent resumes in the
background, like a background `Agent`, and its completion notice arrives the same
way. Each child persists its pi session under a temporary directory, keyed by
the agent id, and a resume starts a new child on that session with the message
as its prompt. The resumed agent keeps its definition, tool set, and the exact
`provider/model` of its first run, so a role does not rotate again. Trust and
thinking level come from the current session. It counts against the same
concurrency limits.

Limits.

- A message to a running agent returns an error. The child runs in print mode
  with stdin closed after the first prompt, so there is no channel to queue the
  message on. Wait for the completion notice and send again. Delivering to a
  running child would need the runner to move to pi's RPC mode.
- Ids and sessions last for the Pi session that spawned the agent. A reload,
  `/new`, or exit drops them and removes the session files.
- A resumed agent runs in the directory of its first run. If that was a
  worktree, the resume reuses it and a cancelled resume leaves it in place.
- An agent with nothing to resume is forgotten, and `SendMessage` to its id
  returns an error. That covers a first run that produced no turn (cancelled
  before it started, or failed early) and a session file that has since
  disappeared from the temporary directory.
- Children never get `SendMessage` or `Agent`, as in Claude Code, so agents
  cannot message each other.

### Model roles

The `model` parameter of `Agent` takes a role or a `provider/model` ID:

| Role     | Alias    | Use                               |
| -------- | -------- | --------------------------------- |
| `judge`  | `opus`   | Prose, judgment, the hardest code |
| `worker` | `sonnet` | Ordinary code, runners, explorers |
| `scout`  | `haiku`  | Read-only fact finding            |

The aliases exist for Claude-style skills. They map to roles, not to Claude
model IDs.

Every role defaults to the active Pi model. To spread a role across vendors,
map it to an ordered list of `provider/model` IDs in
`~/.pi/agent/claude-compat.json`. A single string is a list of one.

```json
{
  "models": {
    "judge": ["anthropic/claude-opus-4-5", "openai/gpt-5", "ollama/qwen3:32b"],
    "worker": ["openai/gpt-5-mini", "ollama/qwen3:32b"],
    "scout": "ollama/qwen3:32b"
  },
  "background": {
    "maxConcurrent": 2,
    "maxTotal": 16,
    "timeoutMs": 600000
  },
  "searxng": {
    "url": "http://127.0.0.1:8888"
  }
}
```

`searxng.url` is optional and defaults to `http://127.0.0.1:8888`.

Spawns that use the same role take the list entries in order and wrap around.
A panel of three `judge` members above runs on Anthropic, OpenAI, and the
local model. Rotation is per Pi session, one counter per role, and `opus`
shares the counter of `judge`. The counter restarts at the first entry when a
session starts. A panel needs no batch marker, because consecutive spawns of
one role are consecutive list entries. Spawns of other roles, or from other
work in the same session, also advance the counter, so interleaving shifts
which member gets which model but never leaves the list.

A model with no API key or login, or one the registry does not know, is skipped
and the next entry is used. The result notes the skip. If every entry is
unavailable, the child runs on the active model and the result says so.

The tool result, the background completion notice, and `/agents` show the
`provider/model` that each child was launched with, so a panel's spread is
visible. Pi checks the config at session start and warns about invalid JSON,
unknown role keys, entries that are not `provider/model`, entries missing from
the model registry, entries with no credentials, and invalid `searxng` entries.

The old keys `judgment` and `explorer` still work as `judge` and `scout`, and
the warning asks you to rename them. If both an old key and its new key are set,
the new key wins.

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

- `Skill`, `AskUserQuestion`, `TodoWrite`, `Agent`, `SendMessage`, and
  `WebSearch` (backed by a local SearXNG instance).
- `<plugin>:<name>` prefixes for agents and skills, and `/me-grill` style
  command aliases.
- `isolation: "worktree"` and bounded background agents.
- Roles `judge`, `worker`, and `scout` with model lists and rotation, and the aliases `opus`, `sonnet`, and `haiku`.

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
