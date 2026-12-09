import { describe, expect, test } from "bun:test";

import { checkReadOnlyBash } from "../src/plan-mode-bash.ts";

function allowed(command: string): boolean {
  return checkReadOnlyBash(command).allowed;
}

function reason(command: string): string {
  const verdict = checkReadOnlyBash(command);
  return verdict.allowed ? "" : verdict.reason;
}

describe("read-only bash commands", () => {
  test("allows common inspection commands", () => {
    const commands = [
      "ls -la",
      "cat package.json",
      "head -20 src/index.ts",
      "tail -20 /tmp/log",
      "wc -l < file",
      "grep -rn foo src",
      "rg TODO",
      "find src -name '*.ts'",
      "git status",
      "cd repo && git status",
      "git -C repo log --oneline -5",
      "git diff --stat",
      "git config --get user.name",
      "git config user.name",
      "git branch --contains HEAD",
      "git tag --list",
      "git remote -v",
      "git worktree list",
      "git stash show",
      "git symbolic-ref HEAD",
      "pwd",
      "jq '.name' package.json",
      "sort file",
      "uniq -c file",
      "uniq -f 2 file",
      "xxd -p file",
      "curl -s -L https://example.com",
      "curl -X GET https://example.com",
      "npm list --depth=0",
      "npm audit",
      "pnpm list",
      "yarn cache dir",
      "bun pm ls",
      "node --version",
      "python3 --version",
      "python3 -V",
      "cargo -V",
      "go version",
      "echo hello",
      "true",
      "test -f file",
      "ls | grep foo",
      "echo hi >/dev/null",
      "echo hi 2>&1",
      "cat file 2>/dev/null",
      "grep 'a;b' file",
      'echo "x > y"',
      "echo '$(not executed)'",
      "# check deps\ncat package.json",
    ];
    for (const command of commands) {
      expect(allowed(command)).toBe(true);
    }
  });

  test("blocks mutating commands", () => {
    const commands = [
      "rm -rf /",
      "mv a b",
      "cp a b",
      "mkdir out",
      "touch file",
      "chmod +x file",
      "tee out",
      "sed -i 's/a/b/' file",
      "python -c 'print(1)'",
      "python -v",
      "cargo -v",
      "node -e 'process.exit(0)'",
      "npm install",
      "npm run build",
      "npm audit fix",
      "npm config set x y",
      "pnpm add left-pad",
      "yarn add left-pad",
      "bun install",
      "git commit -am x",
      "git add .",
      "git branch new",
      "git branch -D old",
      "git tag v1",
      "git tag -a v1 -m msg",
      "git tag -d -l v1",
      "git remote add origin url",
      "git remote -v add origin url",
      "git config user.name bob",
      "git config --unset user.name",
      "git config --edit",
      "git -c alias.x='!rm' x",
      "git --exec-path=/tmp log",
      "git log --output=out.txt",
      "git diff --ext-diff",
      "git diff --textconv",
      "git cat-file --filters HEAD:file",
      "git grep -O less foo",
      "git grep --open-files-in-pager=less foo",
      "git log --paginate",
      "git symbolic-ref HEAD refs/heads/x",
      "git symbolic-ref -d HEAD",
      "tail -f /tmp/log",
      "tail -F /tmp/log",
      "file -C magic",
      "file --compile magic",
      "find . -delete",
      "find . -exec rm {} \\;",
      "find . -fprint out",
      "fd -x rm",
      "rg --pre 'rm' pattern",
      "bat --pager=less file",
      "sort -o out file",
      "sort -oout file",
      "sort --compress-program=rm file",
      "tree -o out",
      "date -s '2020-01-01'",
      "hostname newname",
      "xxd file out",
      "xxd -r - out",
      "uniq file out",
      "uniq - out",
      "curl -o out https://example.com",
      "curl -O https://example.com",
      "curl -X POST https://example.com",
      "curl -XPOST https://example.com",
      "curl -d x=y https://example.com",
      "curl --output-dir out https://example.com",
      "curl -Q 'DELE file' ftp://example.com",
      "curl --ftp-create-dirs -T file ftp://example.com",
    ];
    for (const command of commands) {
      expect(allowed(command)).toBe(false);
    }
  });

  test("blocks shell escapes and chained commands", () => {
    const commands = [
      "ls; rm -rf /",
      "ls && rm -rf /",
      "ls || rm -rf /",
      "ls | sh",
      "ls & rm -rf /",
      "cd /tmp && rm -rf /",
      "echo $(rm -rf /)",
      'echo "$(rm -rf /)"',
      "echo `rm -rf /`",
      "cat <(rm -rf /)",
      "cat >(rm -rf /)",
      "bash -c 'ls'",
      "sh -c 'ls'",
      "sudo ls",
      "xargs rm",
      "env rm -rf /",
      "PATH=. ls",
      "FOO=bar ls",
      "./ls",
      "/bin/ls",
      "cat file > out",
      "cat file >> out",
      "cat file >/dev/nullfoo",
      "cat file &> out",
      "cat file <> out",
    ];
    for (const command of commands) {
      expect(allowed(command)).toBe(false);
    }
  });

  test("reports why a command was blocked", () => {
    expect(reason("echo hi > out")).toContain("redirection");
    expect(reason("find . -delete")).toContain("-delete");
    expect(reason("git commit -am x")).toContain("git commit");
    expect(reason("echo $(rm)")).toContain("command substitution");
  });

  test("blocks line continuations that Bash joins into one word", () => {
    expect(allowed("sort -\\\no out input")).toBe(false);
    expect(allowed("# note \\\nrm -rf x")).toBe(false);
    expect(allowed('echo "a\\\nb"')).toBe(false);
    expect(reason("sort -\\\no out input")).toContain("line continuation");
  });

  test("blocks expansions that hide arguments from the gate", () => {
    const blocked = [
      "sort -${PLAN_REVIEW_UNSET:-o} victim input",
      "sort $'-o' victim input",
      'echo "$HOME"',
      "find . -type f -{delete,print}",
      "echo {a,b}",
      "echo {1..3}",
    ];
    for (const command of blocked) {
      expect(allowed(command)).toBe(false);
    }
    expect(reason("echo $HOME")).toContain("expansion");
    expect(reason("echo {a,b}")).toContain("brace expansion");
  });

  test("allows literals that look like expansions", () => {
    const commands = [
      "git log @{u}..HEAD",
      "git show HEAD@{1}",
      "grep 'x$' file",
      "echo 'a{b,c}'",
      'echo "a{b,c}"',
      "echo \\$HOME",
      "echo {}",
    ];
    for (const command of commands) {
      expect(allowed(command)).toBe(true);
    }
  });

  test("blocks write options hidden in short-option clusters", () => {
    const blocked = [
      "sort -ro victim input",
      "curl -sLo out https://example.com",
      "curl -sXPOST https://example.com",
      "fd -Hx rm",
    ];
    for (const command of blocked) {
      expect(allowed(command)).toBe(false);
    }
    expect(allowed("sort -rn file")).toBe(true);
    expect(allowed("curl -sL https://example.com")).toBe(true);
    expect(allowed("curl -XGET https://example.com")).toBe(true);
    expect(allowed("curl -XPOST https://example.com")).toBe(false);
  });

  test("blocks curl options that write files without an output flag", () => {
    expect(allowed("curl -s -w '%output{/tmp/x}x' https://example.com")).toBe(
      false,
    );
    expect(allowed("curl --ssl-sessions out https://example.com")).toBe(false);
    expect(allowed("curl -s -w '%{http_code}' https://example.com")).toBe(true);
  });

  test("blocks curl write-out format files and option globs", () => {
    const blocked = [
      "curl -w @fmt https://example.com",
      "curl --write-out @fmt https://example.com",
      "curl --write-out=@fmt https://example.com",
      "curl -sw @fmt https://example.com",
      "curl -w@fmt https://example.com",
      "find . -dele?e",
      "sort -[o] victim input",
    ];
    for (const command of blocked) {
      expect(allowed(command)).toBe(false);
    }
    const permitted = [
      "ls -la *.ts",
      "find . -name '*.ts'",
      "grep -rn foo src/*",
      "[ -f package.json ]",
    ];
    for (const command of permitted) {
      expect(allowed(command)).toBe(true);
    }
  });

  test("blocks bypasses through comments, abbreviations, and listing flags", () => {
    const blocked = [
      "echo hi # '\nrm -rf build\n# '",
      "git ls-remote --upload-pack='touch x' .",
      "git ls-remote --exec=cmd .",
      "sort --out=victim input",
      "git diff --out=patch.diff",
      "tail --fol=name file",
      "curl --req POST https://example.com",
      "curl --reque=POST https://example.com",
      "git branch --sort=refname newbranch",
      "git tag --format=x v1",
    ];
    for (const command of blocked) {
      expect(allowed(command)).toBe(false);
    }
    const permitted = [
      "echo hi # it's fine\nls",
      "echo a#b",
      "git branch --sort=refname",
      "git tag --list --sort=refname",
      "curl --request GET https://example.com",
      "git log --first-parent",
    ];
    for (const command of permitted) {
      expect(allowed(command)).toBe(true);
    }
  });

  test("blocks abbreviated git write options", () => {
    const blocked = [
      "git branch --del oldbranch",
      "git branch --mov a b",
      "git tag --dele v1",
      "git config --unset-a key",
      "git config --ed",
      "git symbolic-ref --del HEAD",
    ];
    for (const command of blocked) {
      expect(allowed(command)).toBe(false);
    }
    expect(allowed("git branch --contains HEAD")).toBe(true);
    expect(allowed("git tag --list 'v*'")).toBe(true);
    expect(allowed("git config --get user.name")).toBe(true);
  });

  test("blocks git stash write options like other git inspection", () => {
    expect(allowed("git stash show --output=out.txt")).toBe(false);
    expect(allowed("git stash list --output out.txt")).toBe(false);
    expect(allowed("git stash show -p")).toBe(true);
  });

  test("allows safe output redirection only to null or descriptors", () => {
    expect(allowed("ls 2>/dev/null")).toBe(true);
    expect(allowed("ls >/dev/null")).toBe(true);
    expect(allowed("ls 2>/dev/null >/dev/null")).toBe(true);
    expect(allowed("ls >/dev/null 2>&1")).toBe(true);
    expect(allowed("ls > out")).toBe(false);
  });
});
