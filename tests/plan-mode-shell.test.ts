import { describe, expect, test } from "bun:test";

import { readOnlyShellError } from "../src/plan-mode-shell.ts";

const REJECTED = [
  "cat x > y",
  "echo $(id)",
  "echo `id`",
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
  "sed -n '1e id' f",
  "sed -n 's/foo/bar/p' file",
  "awk 'BEGIN{system(\"id\")}'",
  "awk '{print}' file",
  "curl https://example.com",
  "npm audit fix",
  "git log --output=out",
  "git branch -d feature",
  "git remote remove origin",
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
  });
});
