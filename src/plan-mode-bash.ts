/**
 * Read-only bash gate for plan mode.
 *
 * This is deliberately conservative. It understands enough shell syntax to
 * reject command substitution, subshells, output redirection, and chained
 * commands, then checks every remaining command against a read-only allowlist.
 * It is a guardrail, not a sandbox: keep it strict rather than clever.
 */

type BashVerdict = { allowed: true } | { allowed: false; reason: string };

const ALLOW = { allowed: true } as const;

function deny(reason: string): BashVerdict {
  return { allowed: false, reason };
}

const READ_ONLY_COMMANDS = new Set([
  "arch",
  "base64",
  "basename",
  "bat",
  "cal",
  "cat",
  "cd",
  "cmp",
  "comm",
  "cut",
  "curl",
  "date",
  "df",
  "diff",
  "dirname",
  "du",
  "echo",
  "egrep",
  "fd",
  "fgrep",
  "file",
  "find",
  "fmt",
  "fold",
  "free",
  "getconf",
  "grep",
  "groups",
  "head",
  "hexdump",
  "hostname",
  "id",
  "jq",
  "join",
  "locale",
  "ls",
  "md5sum",
  "nl",
  "nproc",
  "od",
  "paste",
  "printenv",
  "printf",
  "ps",
  "pwd",
  "readlink",
  "realpath",
  "rev",
  "rg",
  "sha1sum",
  "sha256sum",
  "sha512sum",
  "sort",
  "stat",
  "strings",
  "tac",
  "tail",
  "test",
  "tr",
  "tree",
  "true",
  "false",
  "type",
  "uniq",
  "uname",
  "uptime",
  "wc",
  "whereis",
  "which",
  "whoami",
  "xxd",
  "[",
]);

const VERSION_ARGS: Record<string, readonly string[]> = {
  node: ["-v", "--version"],
  python: ["-V", "--version"],
  python3: ["-V", "--version"],
  ruby: ["-v", "--version"],
  go: ["version"],
  cargo: ["-V", "--version"],
  rustc: ["-V", "--version"],
  java: ["-version", "--version"],
  javac: ["-version", "--version"],
};

const VERSION_ONLY_COMMANDS = new Set(Object.keys(VERSION_ARGS));

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

const GIT_SUBCOMMANDS = new Set([
  "blame",
  "cat-file",
  "check-attr",
  "check-ignore",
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
  "ls-remote",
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
  "whatchanged",
]);

const GIT_WRITE_FLAGS = new Set([
  "--output",
  "--output-directory",
  "--ext-diff",
  "--textconv",
  "--filters",
  "--open-files-in-pager",
  "--paginate",
  "--upload-pack",
  "--exec",
]);

const GIT_TAG_WRITE_FLAGS = new Set([
  "-d",
  "--delete",
  "-a",
  "--annotate",
  "-s",
  "--sign",
  "-u",
  "--local-user",
  "-f",
  "--force",
  "-m",
  "--message",
  "-F",
  "--file",
  "--cleanup",
  "-e",
  "--edit",
  "--create-reflog",
]);

const FIND_WRITE_ACTIONS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
]);

const FD_EXEC_FLAGS = new Set(["-x", "-X", "--exec", "--exec-batch"]);

const RG_EXEC_FLAGS = new Set(["--pre", "--pre-glob", "--hostname-bin"]);

const BAT_WRITE_FLAGS = new Set(["--pager", "--generate-config-file"]);

const DATE_WRITE_FLAGS = new Set(["-s", "--set"]);

const HOSTNAME_WRITE_FLAGS = new Set(["-F", "--file", "-b", "--boot"]);

const TAIL_FOLLOW_FLAGS = new Set(["-f", "-F", "--follow"]);

const FILE_WRITE_FLAGS = new Set(["-C", "--compile"]);

const SORT_WRITE_FLAGS = new Set([
  "-o",
  "--output",
  "--compress-program",
  "-T",
  "--temporary-directory",
]);

const DIFF_WRITE_FLAGS = new Set(["-o", "--output"]);

const TREE_WRITE_FLAGS = new Set(["-o", "--output"]);

const CURL_WRITE_FLAGS = new Set([
  "-X",
  "--ssl-sessions",
  "-o",
  "--output",
  "-O",
  "--remote-name",
  "--remote-name-all",
  "--output-dir",
  "-T",
  "--upload-file",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--json",
  "-F",
  "--form",
  "--form-string",
  "-K",
  "--config",
  "-c",
  "--cookie-jar",
  "-D",
  "--dump-header",
  "--trace",
  "--trace-ascii",
  "--libcurl",
  "--create-dirs",
  "--etag-save",
  "--hsts",
  "--alt-svc",
  "--stderr",
  "-Q",
  "--quote",
  "--ftp-create-dirs",
]);

function isSafeRedirect(remaining: string): number | undefined {
  const match = /^(?:\d+)?>>?\s*(\/dev\/null|&\d+)(?=$|[\s;&|()])/.exec(
    remaining,
  );
  return match ? match[0].length : undefined;
}

function expansionError(command: string, index: number): string | undefined {
  const char = command[index];
  if (char === "`" || (char === "$" && command[index + 1] === "(")) {
    return "command substitution is not allowed in plan mode";
  }
  if (char === "$") {
    return "variable and parameter expansion are not allowed in plan mode; put a literal $ in single quotes";
  }
  return undefined;
}

function startsBraceExpansion(command: string, start: number): boolean {
  let depth = 0;
  let quote: "'" | '"' | null = null;
  let separated = false;
  for (let index = start; index < command.length; index += 1) {
    const char = command[index] ?? "";
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) return false;
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return separated;
    } else if (char === "," || (char === "." && command[index + 1] === ".")) {
      separated = true;
    }
  }
  return false;
}

function splitCommand(command: string): { segments: string[]; error?: string } {
  if (/\\[\r\n]/.test(command)) {
    return {
      segments: [],
      error: "backslash line continuations are not allowed in plan mode",
    };
  }

  const segments: string[] = [];
  let segment = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let index = 0;

  while (index < command.length) {
    const char = command[index] ?? "";

    if (escaped) {
      segment += char;
      escaped = false;
      index += 1;
      continue;
    }

    if (quote === "'") {
      segment += char;
      if (char === "'") quote = null;
      index += 1;
      continue;
    }

    if (quote === '"') {
      if (char === "\\") {
        segment += char;
        escaped = true;
        index += 1;
        continue;
      }
      if (char === '"') quote = null;
      const error = expansionError(command, index);
      if (error) return { segments: [], error };
      segment += char;
      index += 1;
      continue;
    }

    if (char === "\\") {
      segment += char;
      escaped = true;
      index += 1;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      segment += char;
      index += 1;
      continue;
    }

    if (char === "#" && /(?:^|\s)$/.test(segment)) {
      const end = command.indexOf("\n", index);
      index = end === -1 ? command.length : end;
      continue;
    }

    const error = expansionError(command, index);
    if (error) return { segments: [], error };

    if (
      (char === "*" || char === "?" || char === "[") &&
      /(?:^|\s)-\S*$/.test(segment)
    ) {
      return {
        segments: [],
        error:
          "an unquoted glob in an option can expand to a different option; quote it",
      };
    }

    if (char === "{" && startsBraceExpansion(command, index)) {
      return {
        segments: [],
        error: "brace expansion is not allowed in plan mode",
      };
    }

    if (char === "<" && command[index + 1] === "(") {
      return {
        segments: [],
        error: "process substitution is not allowed in plan mode",
      };
    }

    if (char === ">") {
      if (command[index + 1] === "(") {
        return {
          segments: [],
          error: "process substitution is not allowed in plan mode",
        };
      }
      const redirectLength = isSafeRedirect(command.slice(index));
      if (redirectLength === undefined) {
        return {
          segments: [],
          error:
            "output redirection writes files; remove it or redirect to /dev/null",
        };
      }
      segment = segment.replace(/(^|[\s;&|()])(\d+)$/, "$1");
      segment += " ";
      index += redirectLength;
      continue;
    }

    if (char === "(" || char === ")") {
      return {
        segments: [],
        error: "subshells and grouping are not allowed in plan mode",
      };
    }

    if (
      char === ";" ||
      char === "\n" ||
      char === "\r" ||
      char === "&" ||
      char === "|"
    ) {
      if (
        (char === "&" && command[index + 1] === "&") ||
        (char === "|" && command[index + 1] === "|") ||
        (char === "|" && command[index + 1] === "&")
      ) {
        index += 1;
      }
      segments.push(segment);
      segment = "";
      index += 1;
      continue;
    }

    segment += char;
    index += 1;
  }

  if (quote !== null) {
    return { segments: [], error: "unterminated quote in command" };
  }
  if (escaped) segment += "\\";
  segments.push(segment);
  return { segments };
}

function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasToken = false;

  const push = (): void => {
    if (!hasToken) return;
    tokens.push(current);
    current = "";
    hasToken = false;
  };

  for (const char of segment) {
    if (escaped) {
      current += char;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (char === "\\") escaped = true;
      else if (char === '"') quote = null;
      else current += char;
      hasToken = true;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      push();
      continue;
    }
    current += char;
    hasToken = true;
  }

  if (escaped) current += "\\";
  push();
  return tokens;
}

function firstPositional(args: string[]): string | undefined {
  return args.find((arg) => !arg.startsWith("-"));
}

function countPositionals(args: string[], valueFlags: Set<string>): number {
  let count = 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      count += args.length - index - 1;
      break;
    }
    if (valueFlags.has(arg)) {
      index += 1;
      continue;
    }
    if (arg === "-" || !arg.startsWith("-")) count += 1;
  }
  return count;
}

function shortFlagLetters(flags: Set<string>): string {
  return [...flags]
    .filter((flag) => /^-[^-]$/.test(flag))
    .map((flag) => flag.slice(1))
    .join("");
}

function matchFlag(arg: string, flags: Set<string>): string | undefined {
  if (arg.startsWith("--")) {
    const name = arg.split("=", 1)[0] ?? arg;
    if (name.length < 3) return undefined;
    return [...flags].find((flag) => flag.startsWith(name));
  }
  if (!/^-[^-]/.test(arg)) return undefined;
  const letters = shortFlagLetters(flags);
  const letter = [...arg.slice(1)].find((c) => letters.includes(c));
  return letter === undefined ? undefined : `-${letter}`;
}

function hasAnyFlag(args: string[], flags: Set<string>): string | undefined {
  return args.find((arg) => matchFlag(arg, flags));
}

function checkVersionOnly(name: string, args: string[]): BashVerdict {
  const allowed = VERSION_ARGS[name] ?? [];
  const isVersion =
    args.length > 0 && args.every((arg) => allowed.includes(arg));
  return isVersion
    ? ALLOW
    : deny(
        `${name} only with ${allowed.join(" or ")} is read-only in plan mode`,
      );
}

function checkPackageManager(name: string, args: string[]): BashVerdict {
  const sub = args[0];
  if (sub === undefined) {
    return deny(`${name} without a read-only subcommand is not allowed`);
  }
  if (sub === "--version" || sub === "-v") {
    return args.length === 1
      ? ALLOW
      : deny(`${name} ${sub} with extra arguments is not allowed`);
  }
  if (name === "bun") {
    if (sub === "pm") {
      const action = args[1];
      if (
        action === undefined ||
        action === "ls" ||
        action === "list" ||
        action === "view" ||
        action === "bin" ||
        action === "hash"
      ) {
        return ALLOW;
      }
      return deny("only 'bun pm ls/view/bin/hash' is read-only");
    }
    return deny(
      "only bun --version and bun pm read-only subcommands are allowed",
    );
  }
  const readOnly = new Set([
    "audit",
    "explain",
    "info",
    "list",
    "ls",
    "outdated",
    "root",
    "search",
    "view",
    "why",
    "bin",
    "prefix",
    "help",
    "doctor",
  ]);
  if (readOnly.has(sub)) {
    if (
      sub === "audit" &&
      args.slice(1).some((arg) => arg === "fix" || arg === "--fix")
    ) {
      return deny(`${name} audit fix changes files; run it outside plan mode`);
    }
    return ALLOW;
  }
  if (sub === "config") {
    const action = args[1];
    if (action === "get" || action === "list" || action === "ls") {
      return ALLOW;
    }
    return deny(`${name} config only with get/list is read-only`);
  }
  if (name === "yarn" && sub === "cache") {
    return args[1] === "dir"
      ? ALLOW
      : deny("only 'yarn cache dir' is read-only");
  }
  return deny(`${name} ${sub} is not read-only in plan mode`);
}

function gitWriteFlag(args: string[]): string | undefined {
  return args.find((arg) => matchFlag(arg, GIT_WRITE_FLAGS));
}

function checkGit(args: string[]): BashVerdict {
  let index = 0;
  while (index < args.length) {
    const token = args[index] ?? "";
    if (token === "-C" || token === "--git-dir" || token === "--work-tree") {
      if (args[index + 1] === undefined) {
        return deny(`git ${token} needs a value`);
      }
      index += 2;
      continue;
    }
    if (
      token === "--no-pager" ||
      token === "-P" ||
      token === "--bare" ||
      token === "--literal-pathspecs" ||
      token === "--no-optional-locks" ||
      token === "--version" ||
      token.startsWith("--git-dir=") ||
      token.startsWith("--work-tree=")
    ) {
      index += 1;
      continue;
    }
    if (
      token === "-c" ||
      token.startsWith("--config-env") ||
      token === "--exec-path" ||
      token.startsWith("--exec-path=")
    ) {
      return deny(
        "git -c, --config-env, and --exec-path can execute commands, so plan mode blocks them",
      );
    }
    if (token.startsWith("-")) {
      return deny(`git global option ${token} is not allowed in plan mode`);
    }
    break;
  }

  const sub = args[index];
  if (sub === undefined) return ALLOW;
  const subArgs = args.slice(index + 1);

  if (sub === "worktree") {
    return subArgs[0] === "list" || subArgs.length === 0
      ? ALLOW
      : deny("only 'git worktree list' is read-only");
  }
  if (sub === "stash") {
    if (subArgs[0] !== "list" && subArgs[0] !== "show") {
      return deny("only 'git stash list' and 'git stash show' are read-only");
    }
    const stashWriteFlag = gitWriteFlag(subArgs);
    return stashWriteFlag
      ? deny(`git ${stashWriteFlag} is not read-only`)
      : ALLOW;
  }
  if (sub === "remote") {
    const action = subArgs.find((arg) => !arg.startsWith("-"));
    if (action === undefined) return ALLOW;
    if (action === "show" || action === "get-url") return ALLOW;
    return deny(
      "only 'git remote', 'git remote -v', 'git remote show', and 'git remote get-url' are read-only",
    );
  }
  if (sub === "config") {
    const writeFlag = subArgs.find((arg) =>
      [
        "--add",
        "--unset",
        "--unset-all",
        "--replace-all",
        "--rename-section",
        "--remove-section",
        "-e",
        "--edit",
      ].some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
    );
    if (writeFlag) {
      return deny(`git config ${writeFlag} changes repository config`);
    }
    const readFlag = subArgs.some((arg) =>
      [
        "--get",
        "--get-all",
        "--get-regexp",
        "--get-urlmatch",
        "--list",
        "-l",
      ].some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
    );
    const positionalCount = subArgs.filter(
      (arg) => !arg.startsWith("-"),
    ).length;
    return readFlag || positionalCount <= 1
      ? ALLOW
      : deny(
          "git config with a value writes config; use --get or --list in plan mode",
        );
  }
  if (sub === "branch") {
    const unsafeFlag = subArgs.find((arg) =>
      [
        "-d",
        "-D",
        "-m",
        "-M",
        "-c",
        "-C",
        "-u",
        "--delete",
        "--move",
        "--copy",
        "--set-upstream-to",
        "--unset-upstream",
        "--edit-description",
        "--track",
        "--no-track",
        "--create-reflog",
        "--force",
      ].some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
    );
    if (unsafeFlag) {
      return deny(`git branch ${unsafeFlag} changes branches`);
    }
    const listFlag = subArgs.some((arg) =>
      [
        "--list",
        "-l",
        "--contains",
        "--merged",
        "--no-merged",
        "--points-at",
        "--show-current",
      ].some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
    );
    const hasPositional = firstPositional(subArgs) !== undefined;
    return !hasPositional || listFlag
      ? ALLOW
      : deny("git branch with a name creates a branch");
  }
  if (sub === "tag") {
    const unsafeFlag = subArgs.find((arg) =>
      [...GIT_TAG_WRITE_FLAGS].some(
        (flag) => arg === flag || arg.startsWith(`${flag}=`),
      ),
    );
    if (unsafeFlag) {
      return deny(`git tag ${unsafeFlag} changes tags`);
    }
    const listFlag = subArgs.some((arg) =>
      [
        "--list",
        "-l",
        "-n",
        "--contains",
        "--merged",
        "--no-merged",
        "--points-at",
      ].some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
    );
    return subArgs.length === 0 || listFlag
      ? ALLOW
      : deny("only 'git tag --list' is read-only");
  }
  if (sub === "symbolic-ref") {
    const unsafeFlag = subArgs.find(
      (arg) => arg === "-d" || arg === "--delete",
    );
    if (unsafeFlag) {
      return deny(`git symbolic-ref ${unsafeFlag} deletes a symbolic ref`);
    }
    return countPositionals(subArgs, new Set()) <= 1
      ? ALLOW
      : deny("git symbolic-ref with a value writes a ref");
  }
  if (sub === "grep") {
    const pager = subArgs.find((arg) => arg.startsWith("-O"));
    if (pager) {
      return deny(`git grep ${pager} opens files in a pager command`);
    }
  }
  if (!GIT_SUBCOMMANDS.has(sub)) {
    return deny(`git ${sub} is not a read-only git subcommand`);
  }
  const writeFlag = gitWriteFlag(subArgs);
  if (writeFlag) {
    return deny(`git ${writeFlag} is not read-only`);
  }
  return ALLOW;
}

function checkFind(args: string[]): BashVerdict {
  const writeAction = args.find((arg) => FIND_WRITE_ACTIONS.has(arg));
  return writeAction
    ? deny(`find ${writeAction} can modify files or run commands`)
    : ALLOW;
}

// A leading -X is exempt here because checkCurl validates it with its method.
function curlWriteFlag(arg: string): string | undefined {
  return arg.startsWith("-X") ? undefined : matchFlag(arg, CURL_WRITE_FLAGS);
}

function checkCurl(args: string[]): BashVerdict {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (
      arg.includes("%output{") ||
      /^(?:--write-out=|-[^-]*w)@/.test(arg) ||
      (/^(?:--write-out|-[^-]*w)$/.test(args[index - 1] ?? "") &&
        arg.startsWith("@"))
    ) {
      return deny(
        "curl --write-out can write files (%output{} or an @format file)",
      );
    }
    const writeFlag = curlWriteFlag(arg);
    if (writeFlag) {
      return deny(`curl ${writeFlag} can write files or send data`);
    }
    const longName = arg.startsWith("--") ? (arg.split("=", 1)[0] ?? arg) : "";
    const isRequest = longName.length >= 5 && "--request".startsWith(longName);
    if (arg === "-X" || (isRequest && !arg.includes("="))) {
      const method = (args[index + 1] ?? "").toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        return deny(`curl ${arg} ${method || "(missing)"} is not read-only`);
      }
      index += 1;
      continue;
    }
    if (arg.startsWith("-X") && arg !== "-X") {
      const method = arg.slice(2).toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        return deny(`curl ${arg} is not read-only`);
      }
    }
    if (isRequest) {
      const method = arg.slice(arg.indexOf("=") + 1).toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        return deny(`curl ${arg} is not read-only`);
      }
    }
  }
  return ALLOW;
}

function checkCommand(name: string, args: string[]): BashVerdict {
  if (VERSION_ONLY_COMMANDS.has(name)) return checkVersionOnly(name, args);
  if (PACKAGE_MANAGERS.has(name)) return checkPackageManager(name, args);
  if (name === "git") return checkGit(args);
  if (name === "find") return checkFind(args);

  const flagChecks: [string, Set<string>][] = [
    ["sort", SORT_WRITE_FLAGS],
    ["diff", DIFF_WRITE_FLAGS],
    ["tree", TREE_WRITE_FLAGS],
    ["fd", FD_EXEC_FLAGS],
    ["rg", RG_EXEC_FLAGS],
    ["bat", BAT_WRITE_FLAGS],
    ["date", DATE_WRITE_FLAGS],
    ["hostname", HOSTNAME_WRITE_FLAGS],
    ["tail", TAIL_FOLLOW_FLAGS],
    ["file", FILE_WRITE_FLAGS],
  ];
  for (const [command, flags] of flagChecks) {
    if (name !== command) continue;
    const flag = hasAnyFlag(args, flags);
    if (flag) return deny(`${name} ${flag} is not read-only in plan mode`);
  }

  if (name === "curl") return checkCurl(args);

  if (name === "hostname") {
    return firstPositional(args) === undefined
      ? ALLOW
      : deny("hostname with a name sets the hostname");
  }

  if (name === "xxd") {
    const positional = countPositionals(
      args,
      new Set(["-c", "-g", "-l", "-s", "-o", "-n"]),
    );
    return positional <= 1
      ? ALLOW
      : deny("xxd with an output file writes a file");
  }

  if (name === "uniq") {
    // uniq accepts an output file as its second positional argument.
    const positional = countPositionals(
      args,
      new Set([
        "-f",
        "--skip-fields",
        "-s",
        "--skip-chars",
        "-w",
        "--check-chars",
      ]),
    );
    return positional <= 1
      ? ALLOW
      : deny("uniq with an output file writes a file");
  }

  return ALLOW;
}

function checkSegment(segment: string): BashVerdict {
  const tokens = tokenize(segment);
  if (tokens.length === 0) return ALLOW;
  if (tokens[0]?.startsWith("#")) return ALLOW;

  const assignment = tokens.findIndex((token) =>
    /^[A-Za-z_][A-Za-z0-9_]*=/.test(token),
  );
  if (assignment === 0) {
    return deny(
      "environment assignments are not allowed in plan mode; they can change how commands resolve",
    );
  }

  const command = tokens[0] ?? "";
  if (command.length === 0) return deny("empty command name");
  if (command.includes("/")) {
    return deny(
      `use '${command.split("/").at(-1) ?? command}' from PATH instead of a path in plan mode`,
    );
  }
  if (
    !READ_ONLY_COMMANDS.has(command) &&
    !PACKAGE_MANAGERS.has(command) &&
    command !== "git" &&
    !VERSION_ONLY_COMMANDS.has(command)
  ) {
    return deny(`'${command}' is not a read-only command in plan mode`);
  }

  return checkCommand(command, tokens.slice(1));
}

export function checkReadOnlyBash(command: string): BashVerdict {
  const trimmed = command.trim();
  if (trimmed.length === 0) return ALLOW;
  if (trimmed.length > 100_000) return deny("command is too long");
  if (trimmed.includes("\0")) return deny("NUL bytes are not allowed");

  const split = splitCommand(trimmed);
  if (split.error) return deny(split.error);
  for (const segment of split.segments) {
    const verdict = checkSegment(segment);
    if (!verdict.allowed) return verdict;
  }
  return ALLOW;
}
