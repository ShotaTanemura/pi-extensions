type TokenizeResult = { segments: string[][] } | { error: string };

const FORBIDDEN_GLOBALS: readonly [string, string][] = [
  ["\n", "newlines are not allowed in plan mode commands"],
  ["\r", "newlines are not allowed in plan mode commands"],
  ["\\", "backslashes are not allowed in plan mode commands"],
  ["$", "variable expansion and command substitution are not allowed"],
  ["`", "command substitution is not allowed"],
];

function tokenize(command: string): TokenizeResult {
  for (const [character, error] of FORBIDDEN_GLOBALS) {
    if (command.includes(character)) return { error };
  }

  const segments: string[][] = [];
  let segment: string[] = [];
  let token = "";
  let tokenStarted = false;
  let quote: "'" | '"' | undefined;

  const finishToken = (): void => {
    if (!tokenStarted) return;
    segment.push(token);
    token = "";
    tokenStarted = false;
  };

  const finishSegment = (): string | undefined => {
    finishToken();
    if (segment.length === 0)
      return "empty command segments and surrounding operators are not allowed";
    segments.push(segment);
    segment = [];
    return undefined;
  };

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (character === undefined) continue;
    if (quote === "'") {
      if (character === "'") quote = undefined;
      else token += character;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = undefined;
      else token += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      tokenStarted = true;
      continue;
    }
    if (character === " " || character === "\t") {
      finishToken();
      continue;
    }
    if (character === "#")
      return { error: "shell comments are not allowed in plan mode commands" };
    if (character === ">" || character === "<")
      return {
        error:
          "redirection, heredocs, and process substitution are not allowed",
      };
    if (character === "(" || character === ")")
      return {
        error: "subshell grouping is not allowed in plan mode commands",
      };
    if (character === "&") {
      if (command[index + 1] === "&") {
        const error = finishSegment();
        if (error) return { error };
        index++;
        continue;
      }
      return { error: "background commands are not allowed in plan mode" };
    }
    if (character === "|") {
      const error = finishSegment();
      if (error) return { error };
      if (command[index + 1] === "|") index++;
      continue;
    }
    if (character === ";") {
      const error = finishSegment();
      if (error) return { error };
      continue;
    }
    token += character;
    tokenStarted = true;
  }
  if (quote !== undefined) return { error: "unterminated shell quote" };
  const finalError = finishSegment();
  if (finalError) return { error: finalError };
  return { segments };
}

function firstArg(args: readonly string[]): string | undefined {
  return args[0];
}

function rejectArgsMatching(
  args: readonly string[],
  matches: (arg: string) => string | undefined,
): string | undefined {
  for (const arg of args) {
    const error = matches(arg);
    if (error) return error;
  }
  return undefined;
}

function validateCurlyOrOutputFlags(
  args: readonly string[],
  flags: readonly string[],
  shortFlagLetters: string,
): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (flags.includes(arg) || flags.some((flag) => arg.startsWith(`${flag}=`)))
      return `option ${arg} writes output and is not allowed in plan mode`;
    if (
      arg.startsWith("-") &&
      !arg.startsWith("--") &&
      [...arg.slice(1)].some((letter) => shortFlagLetters.includes(letter))
    )
      return `option ${arg} writes output and is not allowed in plan mode`;
    return undefined;
  });
}

const FIND_BLOCKED_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
]);

function validateFind(args: readonly string[]): string | undefined {
  for (const arg of args) {
    if (
      FIND_BLOCKED_FLAGS.has(arg) ||
      arg.startsWith("-fprint") ||
      arg === "-fls"
    )
      return `find option ${arg} can modify files or run a command and is blocked in plan mode`;
  }
  return undefined;
}

const GIT_SAFE_BRANCH_FLAGS = new Set([
  "-a",
  "-r",
  "-v",
  "-vv",
  "-l",
  "--all",
  "--remotes",
  "--verbose",
  "--list",
  "--show-current",
  "--color",
  "--no-color",
  "--no-abbrev",
  "--abbrev",
  "--omit-empty",
  "-i",
  "--ignore-case",
  "--merged",
  "--no-merged",
  "--contains",
  "--no-contains",
  "--points-at",
]);

const GIT_SAFE_BRANCH_PREFIXES = [
  "--format=",
  "--sort=",
  "--contains=",
  "--no-contains=",
  "--merged=",
  "--no-merged=",
  "--points-at=",
  "--color=",
  "--column=",
];

function validateGitBranch(args: readonly string[]): string | undefined {
  for (const arg of args) {
    if (!arg.startsWith("-"))
      return "git branch with arguments can create or modify branches in plan mode";
    if (
      !GIT_SAFE_BRANCH_FLAGS.has(arg) &&
      !GIT_SAFE_BRANCH_PREFIXES.some((prefix) => arg.startsWith(prefix))
    )
      return `git branch option ${arg} is not allowed in plan mode`;
  }
  return undefined;
}

const GIT_SAFE_REMOTE_ACTIONS = new Set(["show", "get-url"]);

function validateGitRemote(args: readonly string[]): string | undefined {
  const action = firstArg(args);
  if (action === undefined) return undefined;
  if (action === "-v" || action === "--verbose") {
    return args.length === 1
      ? undefined
      : "git remote accepts only -v when listing in plan mode";
  }
  if (GIT_SAFE_REMOTE_ACTIONS.has(action)) {
    if (args.slice(1).some((arg) => arg.startsWith("-")))
      return "git remote options beyond read-only actions are blocked in plan mode";
    return undefined;
  }
  return `git remote ${action} can modify remotes and is blocked in plan mode`;
}

const GIT_SAFE_CONFIG_FLAGS = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--list",
  "-l",
  "--show-origin",
  "--show-scope",
]);

function validateGitConfig(args: readonly string[]): string | undefined {
  const safe = args.some((arg) => GIT_SAFE_CONFIG_FLAGS.has(arg));
  if (!safe)
    return "git config can write configuration and is blocked in plan mode";
  if (
    args.some(
      (arg) =>
        arg === "--add" ||
        arg === "--replace-all" ||
        arg === "--unset" ||
        arg === "--unset-all" ||
        arg === "--rename-section" ||
        arg === "--remove-section" ||
        arg === "--edit" ||
        arg === "-e",
    )
  )
    return "git config write options are blocked in plan mode";
  return undefined;
}

function validateGitOutputFree(args: readonly string[]): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (
      arg === "--output" ||
      arg.startsWith("--output=") ||
      arg === "--ext-diff" ||
      arg.startsWith("--ext-diff=") ||
      arg === "--open-files-in-pager" ||
      arg.startsWith("--open-files-in-pager=") ||
      arg === "--textconv"
    )
      return `git option ${arg} writes files or runs an external command in plan mode`;
    return undefined;
  });
}

const GIT_SAFE_READ_SUBCOMMANDS = new Set([
  "blame",
  "cat-file",
  "check-ignore",
  "check-ref-format",
  "count-objects",
  "describe",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "name-rev",
  "rev-list",
  "rev-parse",
  "show",
  "show-ref",
  "shortlog",
  "status",
  "verify-commit",
  "verify-tag",
  "version",
  "whatchanged",
]);

function validateGit(args: readonly string[]): string | undefined {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === undefined) break;
    if (arg === "--no-pager" || arg === "--literal-pathspecs") {
      index++;
      continue;
    }
    if (arg.startsWith("-"))
      return `git global option ${arg} is blocked in plan mode`;
    break;
  }
  const subcommand = args[index];
  if (subcommand === undefined)
    return "git requires a read-only subcommand in plan mode";
  const rest = args.slice(index + 1);
  if (subcommand === "branch") return validateGitBranch(rest);
  if (subcommand === "remote") return validateGitRemote(rest);
  if (subcommand === "config") return validateGitConfig(rest);
  if (subcommand === "tag") return validateGitTag(rest);
  if (subcommand === "stash") {
    const action = firstArg(rest);
    if (action === "list" || action === "show") return undefined;
    return "git stash can modify a worktree and is blocked in plan mode";
  }
  if (subcommand === "reflog") {
    const action = firstArg(rest);
    if (action === "expire" || action === "delete" || action === "drop")
      return "git reflog writes history and is blocked in plan mode";
    return undefined;
  }
  if (GIT_SAFE_READ_SUBCOMMANDS.has(subcommand)) {
    if (
      subcommand === "diff" ||
      subcommand === "log" ||
      subcommand === "show" ||
      subcommand === "grep"
    )
      return validateGitOutputFree(rest);
    return undefined;
  }
  return `git ${subcommand} is not a read-only command in plan mode`;
}

const GIT_SAFE_TAG_FLAGS = new Set([
  "--list",
  "-l",
  "--no-color",
  "--color",
  "--sort",
  "--format",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--ignore-case",
  "-i",
]);

function validateGitTag(args: readonly string[]): string | undefined {
  for (const arg of args) {
    if (
      !GIT_SAFE_TAG_FLAGS.has(arg) &&
      !arg.startsWith("--sort=") &&
      !arg.startsWith("--format=") &&
      !arg.startsWith("--contains=") &&
      !arg.startsWith("--no-contains=") &&
      !arg.startsWith("--merged=") &&
      !arg.startsWith("--no-merged=") &&
      !arg.startsWith("--points-at=") &&
      !arg.startsWith("--color=")
    )
      return `git tag option or name ${arg} can create or modify tags in plan mode`;
  }
  return undefined;
}

function validateNpm(args: readonly string[]): string | undefined {
  const subcommand = firstArg(args);
  if (subcommand === undefined)
    return "npm requires a read-only subcommand in plan mode";
  if (
    subcommand === "--version" ||
    subcommand === "-v" ||
    subcommand === "--help" ||
    subcommand === "-h"
  )
    return undefined;
  if (["list", "ls", "view", "info", "outdated"].includes(subcommand))
    return undefined;
  return `npm ${subcommand} is not a read-only command in plan mode`;
}

function validateRg(args: readonly string[]): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (
      arg === "--pre" ||
      arg.startsWith("--pre=") ||
      arg === "--pre-glob" ||
      arg.startsWith("--pre-glob=")
    )
      return "rg --pre runs an external command and is blocked in plan mode";
    if (
      arg === "-z" ||
      arg === "--search-zip" ||
      arg.startsWith("--search-zip=")
    )
      return "rg compressed search runs decompressors and is blocked in plan mode";
    return undefined;
  });
}

function validateFd(args: readonly string[]): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (
      arg === "-x" ||
      arg === "-X" ||
      arg === "--exec" ||
      arg.startsWith("--exec=") ||
      arg === "--exec-batch" ||
      arg.startsWith("--exec-batch=") ||
      (/^-[^-]/.test(arg) && /[xX]/.test(arg.slice(1)))
    )
      return `fd option ${arg} runs a command and is blocked in plan mode`;
    return undefined;
  });
}

function validateTree(args: readonly string[]): string | undefined {
  return validateCurlyOrOutputFlags(args, ["--output"], "o");
}

function validateSort(args: readonly string[]): string | undefined {
  const output = validateCurlyOrOutputFlags(args, ["--output"], "o");
  if (output) return output;
  return rejectArgsMatching(args, (arg) => {
    if (arg === "--compress-program" || arg.startsWith("--compress-program="))
      return "sort --compress-program runs an external command in plan mode";
    return undefined;
  });
}

function validateTail(args: readonly string[]): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (
      arg === "-f" ||
      arg === "-F" ||
      arg === "--follow" ||
      arg.startsWith("--follow=") ||
      (/^-[^-]/.test(arg) && /[fF]/.test(arg.slice(1)))
    )
      return `tail option ${arg} follows output indefinitely in plan mode`;
    return undefined;
  });
}

function validateDate(args: readonly string[]): string | undefined {
  return rejectArgsMatching(args, (arg) => {
    if (
      arg === "-s" ||
      arg.startsWith("--set") ||
      (/^-[^-]/.test(arg) && arg.slice(1).includes("s"))
    )
      return `date option ${arg} sets the clock and is blocked in plan mode`;
    return undefined;
  });
}

function validateUniq(args: readonly string[]): string | undefined {
  const positionals = args.filter((arg) => !arg.startsWith("-"));
  if (positionals.length > 1)
    return "uniq accepts at most one input file because its second file argument writes output in plan mode";
  return undefined;
}

type Validator = (args: readonly string[]) => string | undefined;

const VALIDATORS: Record<string, Validator> = {
  ls: () => undefined,
  pwd: () => undefined,
  cat: () => undefined,
  head: () => undefined,
  tail: validateTail,
  grep: () => undefined,
  rg: validateRg,
  find: validateFind,
  fd: validateFd,
  git: validateGit,
  npm: validateNpm,
  tree: validateTree,
  sort: validateSort,
  diff: () => undefined,
  wc: () => undefined,
  uniq: validateUniq,
  file: () => undefined,
  stat: () => undefined,
  du: () => undefined,
  df: () => undefined,
  which: () => undefined,
  whereis: () => undefined,
  type: () => undefined,
  printenv: () => undefined,
  uname: () => undefined,
  whoami: () => undefined,
  id: () => undefined,
  date: validateDate,
  cal: () => undefined,
  uptime: () => undefined,
  ps: () => undefined,
  free: () => undefined,
  jq: () => undefined,
  echo: () => undefined,
  printf: () => undefined,
};

function validateSegment(segment: readonly string[]): string | undefined {
  const command = segment[0];
  if (command === undefined || command.length === 0)
    return "empty commands are not allowed in plan mode";
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command))
    return "environment assignment prefixes are not allowed in plan mode";
  const validator = VALIDATORS[command];
  if (!validator)
    return `command ${command} is not on the read-only allowlist in plan mode`;
  return validator(segment.slice(1));
}

export function readOnlyShellError(command: string): string | undefined {
  if (command.trim().length === 0)
    return "empty commands are not allowed in plan mode";
  const tokenized = tokenize(command);
  if ("error" in tokenized) return tokenized.error;
  for (const segment of tokenized.segments) {
    const error = validateSegment(segment);
    if (error) return error;
  }
  return undefined;
}
