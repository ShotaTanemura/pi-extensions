import { describe, expect, test } from "bun:test";

import { readOnlyShellError } from "../src/plan-mode-shell.ts";

const REJECTED = [
  "cat x > y",
  "echo $(id)",
  "echo `id`",
  'echo "$(id)"',
  'echo "$HOME"',
  'echo "a`id`"',
  "cat <(ls)",
  "cat x; python3 -c x",
  "cat x && rm y",
  "cat x &",
  "ls\nrm x",
  "GIT_EXTERNAL_DIFF=x git diff",
  "find . -delete",
  "find . -exec id",
  "sed -n '1e id' f",
  "awk 'BEGIN{system(\"id\")}'",
  "env rm x",
  "curl -o f url",
  "sort -o out",
  "tree -o out",
  "rg --pre cmd",
  "fd -x id",
  "git diff --output=f",
  "git branch new",
  "git remote add a b",
  "echo x | sh",
  "python3 -c x",
  "sh -c x",
  "xargs rm",
  "tee out",
  "cat x # comment",
  "cat x >> y",
  "cat x < y",
  "sed -i 's/a/b/' file",
  "awk '{print}' file",
  "curl https://example.com",
  "npm audit fix",
  "git log --output=out",
  "git branch -d feature",
  "git remote remove origin",
  "ls > out",
  "ls 2> err",
  "ls >/dev/stdout",
  "ls 2>/dev/fd/1",
  "cat < file",
  "cat <<EOF",
  "cd a b",
  "cd -x",
  "cd /tmp -P",
  "git -c core.pager=cat log",
  "git --git-dir=/tmp log",
  "git -C /tmp branch new",
  "git -C /tmp config user.x y",
  "git -C",
  "sed -ni 's/a/b/' file",
  "sed -f script.sed file",
  "sed --in-place file",
  "sed -i.bak 's/a/b/' file",
  "sed --file=s.sed file",
  "sed -n '1w out' file",
  "sed -n 's/a/b/e' file",
  "sed -n 's/a/b/w out' file",
  "sed 'r file' file",
  "sed -n 'R f' file",
  "sed -n 'W f' file",
  "sed -n 's/a/b/W f' file",
  "sed -e 'w out' file",
  "sed --expression='w out' file",
  "sed -n -e p -e 'w out' file",
  "sed -n '1z' file",
  "sed 's,a,b,w' file",
  "sed 's/a/b/gw out' file",
  "sed -n '\\ a p' file",
  "ls >&file",
  "ls 2>&-",
  "ls 3>/dev/null",
  "ls 3>&1",
  "ls 1>&3",
  "ls >|f",
  "ls &>file",
  "ls &>>/dev/null",
  "ls >",
  "cat 'x",
  'cat "x',
  "ls \\",
  ";ls",
  "ls | | ls",
  "> /dev/null",
  "ls &&",
  "ls &&\n",
  "ls |",
  "2>/dev/null\nls",
  "2>/dev/null; ls",
  "git -C/tmp status",
  "sed 's/x/y/' {-i,README.md}",
  "git log {--output=/tmp/x,}",
  "find {.,-delete}",
  "sed p *",
  "ls *.ts",
  "ls ?",
  "ls [a]",
  "date 010100002026",
  "date -u 010100002026",
  "date -- 010100002026",
  "date --s=010100002026",
  "uniq a b",
  "uniq - out.txt",
  "uniq -- - out.txt",
];

const ALLOWED = [
  "ls -la",
  "cat -n file",
  "grep -rn foo .",
  "rg foo",
  "find . -name '*.ts'",
  "git status",
  "git log --oneline -5",
  "git diff",
  "git branch",
  "git branch -a",
  "git branch --show-current",
  "npm list",
  "pwd",
  "ls | grep foo",
  "git status && git log --oneline -3",
  "git branch -a | grep main",
  "sed -n 's/foo/bar/p' file",
  "sed -n '1,220p' file",
  "sed -n '/foo/p' file",
  "sed -n '$p' file",
  "sed -n '1~2p' file",
  "sed -n '/a/,/b/p' file",
  "sed -n '1,$p' file",
  "sed -n '2q' file",
  "sed -n '1d' file",
  "sed -n '$=' file",
  "sed -n '/foo/l' file",
  "sed -n '1,3p;5p' file",
  "sed 's/a/b/g;p' file",
  "sed -n '/a/p;/b/p' file",
  "sed 's/e/w/' file",
  "sed 's,a,b,' file",
  "sed 'y;a;b;' file",
  "sed -n '\\#foo#p' file",
  "sed 'y/abc/xyz/' file",
  "sed -n -e 's/a/b/p' file",
  "sed --expression=1p file",
  "ls -la /tmp 2>/dev/null; find /tmp -maxdepth 2 -type f 2>/dev/null | head -20; echo done",
  "cd /tmp && git log --oneline -10 && git status -sb",
  "cd",
  "cd -",
  "cd -- -x",
  "cd -L -P /tmp",
  "git -C /home/shota/shota/workspace/pi-extensions log --oneline -8",
  "git -C /tmp diff --stat",
  "git -C a -C b status",
  'grep -rn "me-grill\\|grilling-skill" /tmp | head -20',
  `ls -la \\
  /tmp`,
  `ls -la
find /tmp -maxdepth 1 -type f
git status`,
  "ls\n",
  "\nls",
  "ls |\nwc",
  "ls &&\nwc",
  "ls ||\nwc",
  "ls >/dev/null",
  "ls 1>/dev/null",
  "ls 2>/dev/null",
  "ls 2>&1",
  "ls >&2",
  "ls 1>&2",
  "ls &>/dev/null",
  "ls >>/dev/null",
  "ls 2>>/dev/null",
  "ls > /dev/null",
  "ls 2> /dev/null",
  "2>/dev/null ls",
  "git status >/dev/null",
  "ls;",
  "ls >/dev/null;",
  "grep 'a$' file",
  "cat 'a # b'",
  "grep 'a>b' file",
  'grep "a;b" file',
  "grep 'a && b' file",
  "grep 'x|y' file",
  "grep 'a(b' file",
  "grep 'a*' file",
  "ls \\*",
  'echo "it\'s"',
  "echo 'say \"hi\"'",
  'echo "a\\"b"',
  "grep foo\\|bar file",
  "ls a\\;b",
  'echo "\\$HOME"',
  'echo "a\\`b"',
  'grep "a\\\nb" file',
  "date",
  "date +%Y-%m-%d",
  "date -u +%s",
  "date -d 'next week' +%F",
  "date --date=yesterday +%Y",
  "date -Iseconds",
  "date -r file +%s",
  "date -ud now +%s",
  "uniq file",
  "uniq -c file",
  "uniq -f 2 file",
  "uniq --skip-fields 2 file",
  "uniq --skip-chars=2 file",
];

describe("plan mode shell allowlist", () => {
  test.each(REJECTED)("rejects %s", (command) => {
    expect(readOnlyShellError(command)).toBeString();
  });

  test.each(ALLOWED)("allows %s", (command) => {
    expect(readOnlyShellError(command)).toBeUndefined();
  });

  test("explains why a command is rejected", () => {
    expect(readOnlyShellError("cat x > y")).toContain("redirection");
    expect(readOnlyShellError("GIT_EXTERNAL_DIFF=x git diff")).toContain(
      "environment assignment",
    );
    expect(readOnlyShellError("git branch new")).toContain("git branch");
    expect(readOnlyShellError("ls >&file")).toContain("redirection");
    expect(readOnlyShellError("sed -e 'w out' file")).toContain(
      "sed command w",
    );
    expect(readOnlyShellError("cd a b")).toContain("at most one directory");
    expect(readOnlyShellError("sed 's/x/y/' {-i,README.md}")).toContain(
      "brace and glob",
    );
    expect(readOnlyShellError("sed p *")).toContain("brace and glob");
    expect(readOnlyShellError("ls >&/dev/null")).toContain("fd duplication");
    expect(readOnlyShellError("ls &>>/dev/null")).toContain("&>>");
    expect(readOnlyShellError("sed -n 's/a/b/e' file")).toContain("flag e");
    expect(readOnlyShellError("sed 's,a,b,w' file")).toContain("flag w");
    expect(readOnlyShellError("sed 's/a/b/gw out' file")).toContain("flag w");
    expect(readOnlyShellError("sed 's/a/b/W f' file")).toContain("flag W");
    expect(readOnlyShellError("sed 'r file' file")).toContain("sed command r");
    expect(readOnlyShellError("sed -n 'W f' file")).toContain("sed command W");
    expect(readOnlyShellError("sed --in-place file")).toContain("--in-place");
    expect(readOnlyShellError("sed -f script.sed file")).toContain(
      "sed option -f",
    );
    expect(readOnlyShellError("git -C /tmp branch new")).toContain(
      "git branch",
    );
    expect(readOnlyShellError("git -C")).toContain("-C requires");
    expect(readOnlyShellError("ls 3>&1")).toContain("file descriptor 3");
    expect(readOnlyShellError("ls 3>/dev/null")).toContain("file descriptor 3");
    expect(readOnlyShellError("ls 1>&3")).toContain("fd duplication");
    expect(readOnlyShellError("date 010100002026")).toContain("sets the clock");
    expect(readOnlyShellError("uniq - out.txt")).toContain(
      "second file argument writes output",
    );
  });
});
