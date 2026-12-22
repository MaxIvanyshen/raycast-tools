import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { folderText, loadVectors, parseRoots, rank, remember, saveVectors, scan, transfer } from "../src/lib.ts";

async function tree(...paths: string[]) {
  const root = await mkdtemp(join(tmpdir(), "mover-"));
  for (const p of paths) {
    if (p.endsWith("/")) await mkdir(join(root, p), { recursive: true });
    else await writeFile(join(root, p), p);
  }
  return root;
}

test("scan respects depth and skips junk", async () => {
  const root = await tree("a/b/c/", "node_modules/x/", ".git/", "My.app/", "f.txt");
  const found = await scan([{ path: root, depth: 2 }]);
  assert.deepEqual(found.map((f) => f.path).sort(), [root, join(root, "a"), join(root, "a/b")]);
  assert.deepEqual(found.find((f) => f.path === root)?.files, ["f.txt"]);
  await rm(root, { recursive: true });
});

test("scan leaves out excluded folders and their contents", async () => {
  const root = await tree("keep/", "old/sub/");
  const found = await scan([{ path: root, depth: 3 }], [join(root, "old")]);
  assert.deepEqual(found.map((f) => f.path).sort(), [root, join(root, "keep")]);
  await rm(root, { recursive: true });
});

test("rank: fuzzy, semantic and bookmarks", async () => {
  const folders = ["/x/invoices", "/x/photos", "/x/taxes"].map((path) => ({ path, files: [] }));
  assert.equal(rank(folders, "phts", undefined, new Map(), [])[0].path, "/x/photos");
  const vectors = new Map(folders.map((f, i) => [folderText(f), Int8Array.from([0, 1, 2].map((j) => +(i === j)))]));
  assert.equal(rank(folders, "zzz", Int8Array.from([0, 0, 1]), vectors, [])[0].path, "/x/taxes");
  assert.equal(rank(folders, "x", undefined, new Map(), ["/x/taxes"])[0].path, "/x/taxes");
});

test("vector cache round-trips", async () => {
  const root = await tree();
  const file = join(root, "v.json");
  await saveVectors(file, new Map([["t", Int8Array.from([127, -5])]]));
  assert.deepEqual([...(await loadVectors(file)).get("t")!], [127, -5]);
  await rm(root, { recursive: true });
});

test("transfer moves and copies", async () => {
  const root = await tree("d/", "e/", "a", "b");
  await transfer([join(root, "a")], join(root, "d"), "move");
  await transfer([join(root, "b")], join(root, "e"), "copy");
  assert.deepEqual((await readdir(root)).sort(), ["b", "d", "e"]);
  assert.equal(await readFile(join(root, "d/a"), "utf8"), "a");
  assert.equal(await readFile(join(root, "e/b"), "utf8"), "b");
  await rm(root, { recursive: true });
});

test("transfer never overwrites and checks the whole batch first", async () => {
  const root = await tree("d/", "a", "b", "d/b");
  await assert.rejects(transfer([join(root, "a"), join(root, "b")], join(root, "d"), "move"), /already exists/);
  assert.deepEqual((await readdir(root)).sort(), ["a", "b", "d"]);
  assert.equal(await readFile(join(root, "d/b"), "utf8"), "d/b");
  await assert.rejects(transfer([join(root, "d")], join(root, "d"), "move"), /inside itself/);
  await rm(root, { recursive: true });
});

test("transfer: names the filesystem treats as equal do not overwrite", async () => {
  const root = await tree("d/", "x/", "y/", "x/σ", "y/ς");
  await assert.rejects(transfer([join(root, "x/σ"), join(root, "y/ς")], join(root, "d"), "move"));
  assert.equal(await readFile(join(root, "y/ς"), "utf8"), "y/ς");
  assert.equal(await readFile(join(root, "d/σ"), "utf8"), "x/σ");
  await rm(root, { recursive: true });
});

test("transfer: a symlink cannot hide copying a folder into itself", async () => {
  const root = await tree("a/sub/");
  await symlink(join(root, "a/sub"), join(root, "link"));
  await assert.rejects(transfer([join(root, "a")], join(root, "link"), "copy"), /inside itself/);
  await rm(root, { recursive: true });
});

test("transfer keeps extended attributes on copy", async () => {
  const root = await tree("d/", "a");
  execFileSync("/usr/bin/xattr", ["-w", "user.tag", "red", join(root, "a")]);
  await transfer([join(root, "a")], join(root, "d"), "copy");
  assert.equal(String(execFileSync("/usr/bin/xattr", ["-p", "user.tag", join(root, "d/a")])).trim(), "red");
  await rm(root, { recursive: true });
});

test("per-root depth, with a deeper root nested in a shallow one", async () => {
  assert.deepEqual(parseRoots("/a:6, /b ,", 4), [{ path: "/a", depth: 6 }, { path: "/b", depth: 4 }]);
  const root = await tree("vault/a/b/c/", "other/x/y/");
  const found = await scan([{ path: root, depth: 1 }, { path: join(root, "vault"), depth: 3 }]);
  assert.deepEqual(found.map((f) => f.path.slice(root.length)).sort(), ["", "/other", "/vault", "/vault/a", "/vault/a/b", "/vault/a/b/c"]);
  await rm(root, { recursive: true });
});

test("rank: words match separately and aliases cover the subtree", () => {
  const folders = ["/v/notes-test/attachments", "/v/live", "/v/live/journal/attachments"].map((path) => ({ path, files: [] }));
  const aliases = { "/v/live": "notes" };
  const paths = (q: string) => rank(folders, q, undefined, new Map(), [], 50, aliases).map((f) => f.path);
  assert.deepEqual(paths("attachments live"), ["/v/live/journal/attachments"]);
  assert.equal(paths("notes attachments")[0], "/v/live/journal/attachments");
  assert.equal(paths("notes")[0], "/v/live");
});

test("rank: learned picks, own name over parent's, no filler with an alias", () => {
  const folders = ["/v/att/sql", "/v/999_att", "/v/ai"].map((path) => ({ path, files: [] }));
  const aliases = { "/v": "notes" };
  const vectors = new Map(folders.map((f) => [folderText(f), Int8Array.from([1])]));
  const paths = (q: string, picks = {}) => rank(folders, q, Int8Array.from([1]), vectors, [], 50, aliases, picks).map((f) => f.path);
  assert.deepEqual(paths("notes att"), ["/v/999_att", "/v/att/sql"]);
  const picks = remember({}, "  Notes  ATT ", "/v/ai");
  assert.equal(paths("notes att", picks)[0], "/v/ai");
  assert.equal(paths("notes a", picks)[0], "/v/ai");
  assert.deepEqual(Object.keys(remember(remember(picks, "b", "/x", 2), "c", "/y", 2)), ["b", "c"]);
});
