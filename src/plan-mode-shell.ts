type RedirectOp = ">" | ">>" | ">&" | "&>";

type LexToken =
  | { kind: "word"; value: string }
  | { kind: "redirect"; op: RedirectOp }
  | { kind: "separator"; value: ";" | "&&" | "||" | "|" | "\n" };

type LexResult = { tokens: LexToken[] } | { error: string };
type SegmentsResult = { segments: string[][] } | { error: string };

function lex(command: string): LexResult {
  const tokens: LexToken[] = [];
  let word = "";
  let wordStarted = false;
  let wordQuotedOrEscaped = false;

  const finishWord = (): void => {
    if (!wordStarted) return;
    tokens.push({ kind: "word", value: word });
    word = "";
    wordStarted = false;
    wordQuotedOrEscaped = false;
  };

  for (let index = 0; index < command.length; index++) {
    const character = command.charAt(index);
    if (character === "'") {
      wordStarted = true;
      wordQuotedOrEscaped = true;
      let closed = false;
      for (index++; index < command.length; index++) {
        const characterInQuote = command.charAt(index);
        if (characterInQuote === "'") {
          closed = true;
          break;
        }
        word += characterInQuote;
      }
      if (!closed) return { error: "unterminated shell quote" };
      continue;
    }
    if (character === '"') {
      wordStarted = true;
      wordQuotedOrEscaped = true;
      let closed = false;
      for (index++; index < command.length; index++) {
        const characterInQuote = command.charAt(index);
        if (characterInQuote === '"') {
          closed = true;
          break;
        }
        if (characterInQuote === "\\") {
          const escaped = command.charAt(index + 1);
          if (escaped === "\n") {
            index++;
            continue;
          }
          if (
            escaped === '"' ||
            escaped === "\\" ||
            escaped === "$" ||
            escaped === "`"
          ) {
            word += escaped;
            index++;
            continue;
          }
          word += characterInQuote;
          continue;
        }
        if (characterInQuote === "$")
          return {
            error:
              "variable expansion and command substitution are not allowed",
          };
        if (characterInQuote === "`")
          return { error: "command substitution is not allowed" };
        word += characterInQuote;
      }
      if (!closed) return { error: "unterminated shell quote" };
      continue;
    }
    if (character === "\\") {
      const escaped = command.charAt(index + 1);
      if (escaped === "")
        return {
          error: "trailing backslashes are not allowed in plan mode commands",
        };
      if (escaped === "\n") {
        index++;
        continue;
      }
      word += escaped;
      wordStarted = true;
      wordQuotedOrEscaped = true;
      index++;
      continue;
    }
    if (character === "$")
      return {
        error: "variable expansion and command substitution are not allowed",
      };
    if (character === "`")
      return { error: "command substitution is not allowed" };
    if (character === " " || character === "\t") {
      finishWord();
      continue;
    }
    if (character === "\r")
      return {
        error: "carriage returns are not allowed in plan mode commands",
      };
    if (character === "\n") {
      finishWord();
      tokens.push({ kind: "separator", value: "\n" });
      continue;
    }
    if (character === "#")
      return { error: "shell comments are not allowed in plan mode commands" };
    if (character === "<")
      return {
        error:
          "input redirection, heredocs, and process substitution are not allowed in plan mode",
      };
    if (character === "(" || character === ")")
      return {
        error: "subshell grouping is not allowed in plan mode commands",
      };
    if (character === "&") {
      finishWord();
      const next = command.charAt(index + 1);
      if (next === "&") {
        tokens.push({ kind: "separator", value: "&&" });
        index++;
        continue;
      }
      if (next === ">") {
        if (command.charAt(index + 2) === ">")
          return {
            error: "append redirection &>> is not allowed in plan mode",
          };
        tokens.push({ kind: "redirect", op: "&>" });
        index++;
        continue;
      }
      return { error: "background commands are not allowed in plan mode" };
    }
    if (character === "|") {
      finishWord();
      if (command.charAt(index + 1) === "|") {
        tokens.push({ kind: "separator", value: "||" });
        index++;
      } else {
        tokens.push({ kind: "separator", value: "|" });
      }
      continue;
    }
    if (character === ";") {
      finishWord();
      tokens.push({ kind: "separator", value: ";" });
      continue;
    }
    if (character === ">") {
      if (wordStarted) {
        if (!wordQuotedOrEscaped && /^\d+$/.test(word)) {
          if (word !== "1" && word !== "2")
            return {
              error: `file descriptor ${word} redirection is not allowed in plan mode`,
            };
          word = "";
          wordStarted = false;
        } else {
          finishWord();
        }
      }
      const next = command.charAt(index + 1);
      if (next === ">") {
        tokens.push({ kind: "redirect", op: ">>" });
        index++;
      } else if (next === "&") {
        tokens.push({ kind: "redirect", op: ">&" });
        index++;
      } else if (next === "|") {
        return { error: "clobber redirection is not allowed in plan mode" };
      } else {
        tokens.push({ kind: "redirect", op: ">" });
      }
      continue;
    }
    if (
      character === "{" ||
      character === "}" ||
      character === "*" ||
      character === "?" ||
      character === "["
    )
      return {
        error: "brace and glob expansion are not allowed in plan mode commands",
      };
    word += character;
    wordStarted = true;
  }
  finishWord();
  return { tokens };
}

function validateRedirect(op: RedirectOp, target: string): string | undefined {
  if (op === ">&") {
    if (target !== "1" && target !== "2")
      return "redirection with >& only allows fd duplication in plan mode";
    return undefined;
  }
  if (target !== "/dev/null")
    return "redirection is only allowed to /dev/null in plan mode";
  return undefined;
}

function parseTokens(tokens: readonly LexToken[]): SegmentsResult {
  const segments: string[][] = [];
  let segment: string[] = [];
  let segmentHasActivity = false;
  let trailingOperator: "&&" | "||" | "|" | undefined;

  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    if (token.kind === "word") {
      segment.push(token.value);
      segmentHasActivity = true;
      trailingOperator = undefined;
      index++;
      continue;
    }
    if (token.kind === "redirect") {
      const target = tokens[index + 1];
      if (target === undefined || target.kind !== "word")
        return { error: "redirection requires a target in plan mode" };
      const error = validateRedirect(token.op, target.value);
      if (error) return { error };
      segmentHasActivity = true;
      trailingOperator = undefined;
      index += 2;
      continue;
    }
    if (token.value === "\n") {
      if (segment.length > 0) {
        segments.push(segment);
        segment = [];
        segmentHasActivity = false;
      } else if (segmentHasActivity) {
        return { error: "empty commands are not allowed in plan mode" };
      }
      index++;
      continue;
    }
    if (segment.length === 0)
      return {
        error:
          "empty command segments and surrounding operators are not allowed",
      };
    segments.push(segment);
    segment = [];
    segmentHasActivity = false;
    trailingOperator = token.value === ";" ? undefined : token.value;
    index++;
  }
  if (trailingOperator !== undefined)
    return {
      error: "empty command segments and surrounding operators are not allowed",
    };
  if (segment.length > 0) segments.push(segment);
  else if (segmentHasActivity)
    return { error: "empty commands are not allowed in plan mode" };
  if (segments.length === 0)
    return { error: "empty commands are not allowed in plan mode" };
  return { segments };
}

function firstArg(args: readonly string[]): string | undefined {
  return args[0];
}

function validateCd(args: readonly string[]): string | undefined {
  let optionsEnded = false;
  let pathSeen = false;
  for (const arg of args) {
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && (arg === "-L" || arg === "-P")) {
      if (pathSeen)
        return "cd options must come before the directory in plan mode";
      continue;
    }
    if (!optionsEnded && arg.startsWith("-") && arg !== "-")
      return `cd option ${arg} is not allowed in plan mode`;
    if (pathSeen) return "cd accepts at most one directory in plan mode";
    pathSeen = true;
  }
  return undefined;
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
    if (arg === "-C") {
      const path = args[index + 1];
      if (path === undefined) return "git -C requires a path in plan mode";
      index += 2;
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

const DATE_VALUE_OPTIONS = new Set(["--date", "--file", "--reference"]);
const DATE_SET_OPTION = /^--s(?:e(?:t)?)?(?:=|$)/;

function validateDate(args: readonly string[]): string | undefined {
  let optionsEnded = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    // date sets the clock from a positional operand, so only +FORMAT operands are read-only.
    if (optionsEnded || !arg.startsWith("-") || arg === "-") {
      if (!arg.startsWith("+"))
        return `date operand ${arg} sets the clock and is blocked in plan mode`;
      continue;
    }
    if (arg.startsWith("--")) {
      if (DATE_SET_OPTION.test(arg))
        return `date option ${arg} sets the clock and is blocked in plan mode`;
      if (DATE_VALUE_OPTIONS.has(arg)) index++;
      continue;
    }
    for (let position = 1; position < arg.length; position++) {
      const letter = arg.charAt(position);
      if (letter === "s")
        return `date option ${arg} sets the clock and is blocked in plan mode`;
      if (letter === "I") break;
      if (letter === "d" || letter === "f" || letter === "r") {
        if (position === arg.length - 1) index++;
        break;
      }
    }
  }
  return undefined;
}

const UNIQ_VALUE_OPTIONS = new Set([
  "--skip-fields",
  "--skip-chars",
  "--check-chars",
]);

function validateUniq(args: readonly string[]): string | undefined {
  let operands = 0;
  let optionsEnded = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    // A lone "-" is the stdin operand, not an option, and a second operand writes output.
    if (optionsEnded || !arg.startsWith("-") || arg === "-") {
      operands++;
      continue;
    }
    if (arg.startsWith("--")) {
      if (!arg.includes("=") && UNIQ_VALUE_OPTIONS.has(arg)) index++;
      continue;
    }
    for (let position = 1; position < arg.length; position++) {
      const letter = arg.charAt(position);
      if (letter !== "f" && letter !== "s" && letter !== "w") continue;
      if (position === arg.length - 1) index++;
      break;
    }
  }
  if (operands > 1)
    return "uniq accepts at most one input file because its second file argument writes output in plan mode";
  return undefined;
}

const SED_REJECTED_DELIMITERS = new Set(["", "\n", "\\", " ", "\t"]);
const SED_SAFE_FLAGS = new Set(["g", "p", "i", "I", "m", "M"]);

function validateSedScript(script: string): string | undefined {
  let index = 0;
  const length = script.length;
  const isDigit = (character: string): boolean =>
    character >= "0" && character <= "9";

  const skipDigits = (): number => {
    const start = index;
    while (index < length && isDigit(script.charAt(index))) index++;
    return index - start;
  };

  const skipSpace = (): void => {
    while (index < length) {
      const character = script.charAt(index);
      if (character === " " || character === "\t") index++;
      else break;
    }
  };

  const skipSeparators = (): void => {
    while (index < length) {
      const character = script.charAt(index);
      if (
        character === " " ||
        character === "\t" ||
        character === "\n" ||
        character === ";"
      )
        index++;
      else break;
    }
  };

  const isAddressStart = (character: string): boolean =>
    character === "$" ||
    character === "/" ||
    character === "\\" ||
    isDigit(character);

  const scanDelimited = (
    delimiter: string,
    error: string,
  ): string | undefined => {
    while (index < length) {
      const character = script.charAt(index);
      if (character === "\n") return error;
      if (character === "\\") {
        if (index + 1 >= length) return error;
        index += 2;
        continue;
      }
      if (character === delimiter) {
        index++;
        return undefined;
      }
      index++;
    }
    return error;
  };

  const scanExpression = (delimiter: string): string | undefined =>
    scanDelimited(delimiter, "unterminated sed expression in plan mode");

  const scanDelimitedPair = (kind: string): string | undefined => {
    const delimiter = script.charAt(index);
    if (SED_REJECTED_DELIMITERS.has(delimiter))
      return `unrecognized sed ${kind} in plan mode`;
    index++;
    const firstError = scanExpression(delimiter);
    if (firstError) return firstError;
    return scanExpression(delimiter);
  };

  const parseAddress = (): string | undefined => {
    const character = script.charAt(index);
    if (character === "$") {
      index++;
      return undefined;
    }
    if (isDigit(character)) {
      skipDigits();
      if (script.charAt(index) === "~") {
        index++;
        if (skipDigits() === 0) return "unrecognized sed address in plan mode";
      }
      return undefined;
    }
    let delimiter: string;
    if (character === "/") {
      delimiter = "/";
      index++;
    } else if (character === "\\") {
      delimiter = script.charAt(index + 1);
      if (SED_REJECTED_DELIMITERS.has(delimiter))
        return "unrecognized sed address in plan mode";
      index += 2;
    } else {
      return "unrecognized sed address in plan mode";
    }
    return scanDelimited(delimiter, "unterminated sed address in plan mode");
  };

  skipSeparators();
  while (index < length) {
    if (isAddressStart(script.charAt(index))) {
      const addressError = parseAddress();
      if (addressError) return addressError;
      skipSpace();
      if (script.charAt(index) === ",") {
        index++;
        skipSpace();
        if (!isAddressStart(script.charAt(index)))
          return "sed range requires a second address in plan mode";
        const rangeError = parseAddress();
        if (rangeError) return rangeError;
        skipSpace();
      }
    } else {
      skipSpace();
    }

    const command = script.charAt(index);
    if (command === "") return "unrecognized sed script form in plan mode";
    if (command === "p" || command === "d" || command === "=") {
      index++;
    } else if (command === "q" || command === "l") {
      index++;
      skipSpace();
      skipDigits();
    } else if (command === "s") {
      index++;
      const pairError = scanDelimitedPair("substitution");
      if (pairError) return pairError;
      while (index < length) {
        const flag = script.charAt(index);
        if (flag === " " || flag === "\t" || flag === ";" || flag === "\n")
          break;
        if (flag === "e" || flag === "w" || flag === "W")
          return `sed substitution flag ${flag} runs commands or writes files and is blocked in plan mode`;
        if (!SED_SAFE_FLAGS.has(flag) && !isDigit(flag))
          return `sed substitution flag ${flag} is not allowed in plan mode`;
        index++;
      }
    } else if (command === "y") {
      index++;
      const pairError = scanDelimitedPair("transliteration");
      if (pairError) return pairError;
    } else if (
      command === "w" ||
      command === "W" ||
      command === "r" ||
      command === "R" ||
      command === "e"
    ) {
      return `sed command ${command} runs commands or accesses files and is blocked in plan mode`;
    } else {
      return `sed script form ${command} is not allowed in plan mode`;
    }
    skipSpace();
    const separator = script.charAt(index);
    if (separator === "") return undefined;
    if (separator !== ";" && separator !== "\n")
      return "unrecognized sed script form in plan mode";
    skipSeparators();
  }
  return undefined;
}

function validateSed(args: readonly string[]): string | undefined {
  const expressions: string[] = [];
  const positionals: string[] = [];
  let optionsEnded = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && arg.startsWith("--")) {
      if (arg === "--in-place" || arg.startsWith("--in-place="))
        return "sed --in-place modifies files and is blocked in plan mode";
      if (arg === "--file" || arg.startsWith("--file="))
        return "sed --file reads a script file and is blocked in plan mode";
      if (arg === "--expression") {
        const expression = args[index + 1];
        if (expression === undefined)
          return "sed --expression requires a script in plan mode";
        expressions.push(expression);
        index++;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        expressions.push(arg.slice("--expression=".length));
        continue;
      }
      if (
        arg === "--quiet" ||
        arg === "--silent" ||
        arg === "--regexp-extended" ||
        arg === "--separate" ||
        arg === "--posix" ||
        arg === "--unbuffered" ||
        arg === "--null-data"
      )
        continue;
      return `sed option ${arg} is not allowed in plan mode`;
    }
    if (!optionsEnded && arg.startsWith("-") && arg !== "-") {
      const letters = arg.slice(1);
      for (let letterIndex = 0; letterIndex < letters.length; letterIndex++) {
        const letter = letters.charAt(letterIndex);
        if (letter === "i" || letter === "f")
          return `sed option ${arg} can modify files or run a script file and is blocked in plan mode`;
        if (letter === "e") {
          const attached = letters.slice(letterIndex + 1);
          if (attached.length > 0) {
            expressions.push(attached);
          } else {
            const expression = args[index + 1];
            if (expression === undefined)
              return "sed -e requires a script in plan mode";
            expressions.push(expression);
            index++;
          }
          break;
        }
        if (
          letter === "n" ||
          letter === "E" ||
          letter === "r" ||
          letter === "s" ||
          letter === "u" ||
          letter === "z"
        )
          continue;
        return `sed option -${letter} is not allowed in plan mode`;
      }
      continue;
    }
    positionals.push(arg);
  }

  if (expressions.length > 0) {
    for (const script of expressions) {
      const error = validateSedScript(script);
      if (error) return error;
    }
    return undefined;
  }
  const script = positionals[0];
  if (script === undefined) return "sed requires a script in plan mode";
  return validateSedScript(script);
}

type Validator = (args: readonly string[]) => string | undefined;

const VALIDATORS: Record<string, Validator> = {
  ls: () => undefined,
  pwd: () => undefined,
  cd: validateCd,
  cat: () => undefined,
  head: () => undefined,
  tail: validateTail,
  grep: () => undefined,
  sed: validateSed,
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
  const lexed = lex(command);
  if ("error" in lexed) return lexed.error;
  const parsed = parseTokens(lexed.tokens);
  if ("error" in parsed) return parsed.error;
  for (const segment of parsed.segments) {
    const error = validateSegment(segment);
    if (error) return error;
  }
  return undefined;
}
