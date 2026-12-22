import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadSessions, resumeCommand } from "../src/agents.ts";
import { findRepos, parseStatus, webUrl } from "../src/git.ts";
import { pwdPath } from "../src/rex.ts";
import { chunks, hashOf, searchDocs, snippet } from "../src/search.ts";

test("search: exact words, then meaning", () => {
  const docs = ["argocd sync failed", "npm install ok", "deploy broke"].map((text, i) => ({ id: String(i), title: "shell", text }));
  assert.deepEqual(searchDocs(docs, "sync argocd", undefined, new Map()).map((d) => d.id), ["0"]);
  const vectors = new Map(docs.map((d, i) => [hashOf(chunks(d.text)[0]), Int8Array.from([0, 1, 2].map((j) => +(i === j)))]));
  assert.equal(searchDocs(docs, "zzz", Int8Array.from([0, 0, 1]), vectors)[0].id, "2");
  assert.equal(snippet("a sync\nb sync argocd\nc", "argocd sync"), "b sync argocd");
  assert.equal(chunks(("x".repeat(1000) + "\n").repeat(10)).length, 6);
});

test("sessions: only typed prompts, titles, cache and resume", async () => {
  const home = await mkdtemp(join(tmpdir(), "home-"));
  const dir = join(home, ".claude/projects/p");
  await mkdir(dir, { recursive: true });
  const user = (content: unknown, extra = {}) => JSON.stringify({ type: "user", cwd: "/w", message: { content }, ...extra });
  const lines = [
    user("fix livesync"),
    user("<system-reminder>x"),
    user("meta", { isMeta: true }),
    user([{ type: "tool_result", content: "tool output" }]),
    JSON.stringify({ type: "ai-title", aiTitle: "Livesync fix" }),
    "{half",
  ];
  await writeFile(join(dir, "abc-1.jsonl"), lines.join("\n"));
  const cache = join(home, "cache.json");
  for (let i = 0; i < 2; i++) {
    const [s] = await loadSessions(cache, home);
    assert.deepEqual([s.id, s.title, s.text, s.cwd], ["abc-1", "Livesync fix", "fix livesync", "/w"]);
    assert.deepEqual(resumeCommand(s), ["claude", "--resume", "abc-1"]);
  }
  await rm(home, { recursive: true });
});

test("git: status, remote urls, repo discovery", async () => {
  const out = "# branch.head main\n# branch.ab +2 -1\n1 .M x\n? y\n";
  assert.deepEqual(parseStatus(out), { branch: "main", ahead: 2, behind: 1, dirty: 2 });
  assert.equal(webUrl("git@github.com:a/b.git"), "https://github.com/a/b");
  assert.equal(webUrl("https://someone@github.com/a/b"), "https://github.com/a/b");
  assert.equal(webUrl("/local/path"), undefined);
  const root = await mkdtemp(join(tmpdir(), "repos-"));
  await mkdir(join(root, "a/.git"), { recursive: true });
  await mkdir(join(root, "node_modules/b/.git"), { recursive: true });
  assert.deepEqual((await findRepos([root])).map((r) => r.path), [join(root, "a")]);
  await rm(root, { recursive: true });
});

test("rex working directory urls", () => {
  assert.equal(pwdPath("file://Mac.local/Users/a%20b"), "/Users/a b");
});
