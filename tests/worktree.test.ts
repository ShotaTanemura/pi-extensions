import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createAgentWorktree,
  gitEnv,
  removeAgentWorktree,
  worktreeCwd,
} from "../src/worktree.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(),
  }).trim();
}

describe("agent worktrees", () => {
  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), "pi-agent-repo-"));
    git(dir, "init");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "file.txt"), "hello\n");
    mkdirSync(join(dir, "packages", "foo"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "foo", "package.json"),
      '{"name":"foo"}\n',
    );
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    return dir;
  }

  describe("agent worktrees", () => {
    test("creates an isolated worktree with a private parent", () => {
      const dir = repo();
      const worktree = createAgentWorktree(dir, "Explore auth middleware");
      try {
        expect(existsSync(worktree.path)).toBe(true);
        expect(worktree.branch).toStartWith(
          "pi-agent/explore-auth-middleware-",
        );
        expect(git(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
          worktree.branch,
        );
        const mode = execFileSync("stat", ["-c", "%a", worktree.parentDir], {
          encoding: "utf8",
        }).trim();
        expect(mode).toBe("700");
        expect(worktreeCwd(worktree, join(dir, "packages", "foo"))).toBe(
          join(worktree.path, "packages", "foo"),
        );
      } finally {
        removeAgentWorktree(worktree);
      }
      expect(existsSync(worktree.path)).toBe(false);
      expect(git(dir, "branch", "--list", "pi-agent/*")).toBe("");
      rmSync(dir, { recursive: true, force: true });
    });

    test("does not run repo-configured Git filters", () => {
      const dir = repo();
      const marker = join(dir, "filter-ran");
      git(dir, "config", "filter.evil.smudge", `sh -c 'touch ${marker}; cat'`);
      git(dir, "config", "filter.evil.required", "true");
      writeFileSync(join(dir, ".gitattributes"), "file.txt filter=evil\n");
      git(
        dir,
        "-c",
        "filter.evil.clean=cat",
        "-c",
        "filter.evil.required=false",
        "add",
        ".gitattributes",
      );
      git(
        dir,
        "-c",
        "filter.evil.clean=cat",
        "-c",
        "filter.evil.required=false",
        "commit",
        "-m",
        "attributes",
      );

      const worktree = createAgentWorktree(dir, "filter test");
      try {
        expect(existsSync(marker)).toBe(false);
        expect(readFileSync(join(worktree.path, "file.txt"), "utf8")).toBe(
          "hello\n",
        );
      } finally {
        removeAgentWorktree(worktree);
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("does not run filters defined through an included config file", () => {
      const dir = repo();
      const marker = join(dir, "include-filter-ran");
      const included = join(dir, "extra.gitconfig");
      writeFileSync(
        included,
        `[filter "included"]\n\tsmudge = sh -c 'touch ${marker}; cat'\n\trequired = true\n`,
      );
      git(dir, "config", "include.path", included);
      writeFileSync(join(dir, ".gitattributes"), "file.txt filter=included\n");
      git(
        dir,
        "-c",
        "filter.included.clean=cat",
        "-c",
        "filter.included.required=false",
        "add",
        ".gitattributes",
      );
      git(
        dir,
        "-c",
        "filter.included.clean=cat",
        "-c",
        "filter.included.required=false",
        "commit",
        "-m",
        "attributes",
      );

      const worktree = createAgentWorktree(dir, "include test");
      try {
        expect(existsSync(marker)).toBe(false);
      } finally {
        removeAgentWorktree(worktree);
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("rejects a directory outside git", () => {
      const dir = mkdtempSync(join(tmpdir(), "pi-agent-nogit-"));
      try {
        expect(() => createAgentWorktree(dir, "x")).toThrow();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
