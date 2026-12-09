import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface WorktreeInfo {
  path: string;
  branch: string;
  repoRoot: string;
  parentDir: string;
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key === "GIT_DIR" ||
      key === "GIT_WORK_TREE" ||
      key === "GIT_INDEX_FILE"
    )
      delete env[key];
    if (key === "GIT_OBJECT_DIRECTORY" || key === "GIT_COMMON_DIR")
      delete env[key];
    if (key.startsWith("GIT_CONFIG")) delete env[key];
  }
  return env;
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv(),
  }).trim();
}

function filterOverrides(repoRoot: string): string[] {
  let configured: string;
  try {
    configured = git(
      ["config", "--list", "--name-only", "--includes"],
      repoRoot,
    );
  } catch {
    return [];
  }
  const names = new Set<string>();
  for (const line of configured.split("\n")) {
    const match = /^filter\.(.+)\.(?:smudge|clean|process)$/.exec(line.trim());
    if (match?.[1]) names.add(match[1]);
  }
  const overrides: string[] = [];
  for (const name of names) {
    overrides.push("-c", `filter.${name}.smudge=cat`);
    overrides.push("-c", `filter.${name}.clean=cat`);
    overrides.push("-c", `filter.${name}.process=`);
    overrides.push("-c", `filter.${name}.required=false`);
  }
  return overrides;
}

const SAFE_GIT_OPTIONS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "advice.detachedHead=false",
];

export function createAgentWorktree(cwd: string, label: string): WorktreeInfo {
  const repoRoot = git(["rev-parse", "--show-toplevel"], cwd);
  if (!repoRoot) throw new Error("Not inside a git repository.");

  const suffix = randomBytes(4).toString("hex");
  const safeLabel =
    label
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "agent";
  const branch = `pi-agent/${safeLabel}-${suffix}`;
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-agent-"));
  const worktreePath = path.join(parentDir, "wt");

  try {
    git(
      [
        ...SAFE_GIT_OPTIONS,
        ...filterOverrides(repoRoot),
        "worktree",
        "add",
        "-b",
        branch,
        worktreePath,
        "HEAD",
      ],
      repoRoot,
    );
  } catch (error) {
    try {
      git(["worktree", "prune"], repoRoot);
    } catch {
      // Ignore prune failures.
    }
    try {
      git(["branch", "-D", branch], repoRoot);
    } catch {
      // Ignore missing branches.
    }
    fs.rmSync(parentDir, { recursive: true, force: true });
    throw error;
  }

  return { path: worktreePath, branch, repoRoot, parentDir };
}

export function worktreeCwd(info: WorktreeInfo, originalCwd: string): string {
  // git reports repoRoot with symlinks resolved, so resolve the cwd the same way.
  let cwd: string;
  try {
    cwd = fs.realpathSync(originalCwd);
  } catch {
    return info.path;
  }
  const relative = path.relative(info.repoRoot, cwd);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    return info.path;
  const candidate = path.join(info.path, relative);
  return fs.existsSync(candidate) ? candidate : info.path;
}

export function removeAgentWorktree(info: WorktreeInfo): void {
  try {
    git(
      [
        ...SAFE_GIT_OPTIONS,
        "worktree",
        "remove",
        "--force",
        "--force",
        info.path,
      ],
      info.repoRoot,
    );
  } catch {
    // Fall through to prune below.
  }
  try {
    git([...SAFE_GIT_OPTIONS, "worktree", "prune"], info.repoRoot);
  } catch {
    // Ignore prune failures.
  }
  try {
    git([...SAFE_GIT_OPTIONS, "branch", "-D", info.branch], info.repoRoot);
  } catch {
    // Ignore missing branches.
  }
  try {
    fs.rmSync(info.parentDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup failures.
  }
}
