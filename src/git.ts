import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Root } from "./lib.ts";

export type Status = { branch: string; dirty: number; ahead: number; behind: number; url?: string; skipped?: boolean };

const run = promisify(execFile);
const SKIP = new Set(["node_modules", "vendor", "target", "venv"]);

export async function findRepos(roots: Root[], exclude: string[] = []): Promise<{ path: string; time: number }[]> {
  const excluded = new Set(exclude);
  const found = new Map<string, number>();
  async function walk(path: string, level: number, depth: number) {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === ".git")) {
      // the index changes on add, commit and checkout: a good "last worked on"
      const info = await stat(join(path, ".git/index")).catch(() => stat(join(path, ".git"))).catch(() => null);
      found.set(path, info?.mtimeMs ?? 0);
    }
    if (level >= depth) return;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name) && !excluded.has(join(path, e.name))) await walk(join(path, e.name), level + 1, depth);
    }
  }
  for (const root of roots) await walk(root.path, 0, root.depth);
  return [...found].map(([path, time]) => ({ path, time })).sort((a, b) => b.time - a.time);
}

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatus(out: string): Status {
  const status: Status = { branch: "", dirty: 0, ahead: 0, behind: 0 };
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) status.branch = line.slice(14);
    else if (line.startsWith("# branch.ab ")) {
      const [, ahead, behind] = line.match(/\+(\d+) -(\d+)/) ?? [];
      [status.ahead, status.behind] = [Number(ahead) || 0, Number(behind) || 0];
    } else if (line && !line.startsWith("#")) status.dirty++;
  }
  return status;
}

export const webUrl = (remote: string) => {
  const m = remote
    .trim()
    .match(/^(?:https?:\/\/(?:[^@/]*@)?|(?:ssh:\/\/)?git@)(github\.com|gitlab\.com)[:/](.+?)(?:\.git)?\/?$/);
  return m ? `https://${m[1]}/${m[2]}` : undefined;
};

export async function gitStatus(path: string): Promise<Status> {
  // no fsmonitor: a repo's config must not get to run programs just by being listed
  const git = async (...args: string[]) =>
    (await run("/usr/bin/git", ["-c", "core.fsmonitor=false", "--no-optional-locks", "-C", path, ...args], { timeout: 10_000 })).stdout;
  // clean/process filters from the repo's own config would run during status, so such repos get none
  const filters = await git("config", "--show-scope", "--includes", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$").catch(() => "");
  const status = /^(local|worktree)\t/m.test(filters)
    ? { branch: "", dirty: 0, ahead: 0, behind: 0, skipped: true }
    : parseStatus(await git("status", "--porcelain=v2", "--branch", "--ignore-submodules=all"));
  status.url = webUrl(await git("remote", "get-url", "origin").catch(() => ""));
  return status;
}
