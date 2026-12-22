import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { extendedMatch, Fzf } from "fzf";

export type Folder = { path: string; files: string[] };

const SKIP = new Set(["node_modules", "vendor", "target", "venv", "__pycache__", "Library"]);
const BUNDLE = /\.(app|bundle|framework|photoslibrary|xcodeproj|xcworkspace|rtfd|logicx|fcpbundle)$/i;
const FILES_PER_FOLDER = 10;

export const expand = (p: string) => resolve(p.trim().replace(/^~(?=$|\/)/, homedir()));
export const tilde = (p: string) => (p === homedir() || p.startsWith(homedir() + sep) ? "~" + p.slice(homedir().length) : p);

export type Root = { path: string; depth: number };

/** "~/a:6, ~/b" → each folder with its own depth, or the default one. */
export const parseRoots = (text: string, depth: number): Root[] =>
  text.split(",").filter((r) => r.trim()).map((r) => {
    const [, path, own] = r.trim().match(/^(.*?)(?::(\d+))?$/)!;
    return { path: expand(path), depth: own ? Number(own) : depth };
  });

// a root nested in another may go deeper: entries are keyed by path, so overlap is harmless
export async function scan(roots: Root[], exclude: string[] = []): Promise<Folder[]> {
  const skipped = new Set(exclude);
  const found = new Map<string, Folder>();
  async function walk(path: string, level: number, depth: number) {
    // unreadable or missing folders are left out rather than failing the whole scan
    const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
    if (!entries) return;
    const files = entries.filter((e) => e.isFile() && !e.name.startsWith(".")).map((e) => e.name);
    found.set(path, { path, files: files.sort().slice(0, FILES_PER_FOLDER) });
    if (level >= depth) return;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name) && !BUNDLE.test(e.name) && !skipped.has(join(path, e.name))) {
        await walk(join(path, e.name), level + 1, depth);
      }
    }
  }
  for (const root of roots) await walk(root.path, 0, root.depth);
  return [...found.values()];
}

export const folderText = (f: Folder) => [tilde(f.path), ...f.files].join("\n");

export async function embed(url: string, model: string, input: string[], signal?: AbortSignal): Promise<Int8Array[]> {
  const res = await fetch(new URL("/api/embed", url), {
    method: "POST",
    body: JSON.stringify({ model, input, truncate: true }),
    signal,
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { embeddings } = (await res.json()) as { embeddings: number[][] };
  return embeddings.map(quantize);
}

// one byte per dimension: a quarter of the memory and cache size, with practically the same ranking
function quantize(v: number[]) {
  const max = v.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
  return Int8Array.from(v, (x) => Math.round((x / max) * 127));
}

export type Vectors = Map<string, Int8Array>;

export async function loadVectors(file: string): Promise<Vectors> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
    return new Map(
      Object.entries(raw).map(([text, b64]) => {
        const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
        return [text, new Int8Array(bytes.buffer)];
      }),
    );
  } catch {
    return new Map(); // a cache: missing or corrupt means rebuild
  }
}

export async function saveVectors(file: string, vectors: Vectors) {
  const raw = Object.fromEntries([...vectors].map(([text, v]) => [text, Buffer.from(v.buffer).toString("base64")]));
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(raw));
  await rename(tmp, file);
}

/** Embeds only folders not already cached; saves as it goes so closing the window loses little. */
export async function index(folders: Folder[], file: string, url: string, model: string, signal?: AbortSignal, onBatch?: (v: Vectors) => void) {
  const old = await loadVectors(file);
  const texts = folders.map(folderText);
  const vectors: Vectors = new Map(texts.flatMap((t) => (old.has(t) ? [[t, old.get(t)!] as const] : [])));
  const missing = texts.filter((t) => !vectors.has(t));
  onBatch?.(new Map(vectors)); // the cached ones are searchable right away
  for (let i = 0; i < missing.length; i += 32) {
    const batch = missing.slice(i, i + 32);
    const result = await embed(url, model, batch, signal);
    batch.forEach((t, j) => vectors.set(t, result[j]));
    if (i % 160 === 0) await saveVectors(file, new Map([...old, ...vectors]));
    if (i % 160 === 0) onBatch?.(new Map(vectors));
  }
  if (missing.length || vectors.size !== old.size) await saveVectors(file, vectors);
  return vectors;
}

export function similarity(a: Int8Array, b: Int8Array) {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / (Math.sqrt(aa * bb) || 1);
}

/** Folder path → the user's own name for it. An alias also covers everything below the folder. */
export type Aliases = Record<string, string>;

/** What was typed → the folder chosen for it, so the next time it comes first. */
export type Picks = Record<string, string>;

export const normalizeQuery = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");

export function remember(picks: Picks, query: string, path: string, max = 200): Picks {
  const key = normalizeQuery(query);
  if (!key) return picks;
  const { [key]: _, ...rest } = picks;
  return Object.fromEntries([...Object.entries(rest), [key, path]].slice(-max)); // oldest drop first
}

/** Exact query beats a prefix of one; among prefixes the latest pick wins. */
function learned(picks: Picks, query: string) {
  const boost = new Map<string, number>();
  if (query.length < 2) return boost;
  for (const [key, path] of Object.entries(picks)) {
    if (key !== query && key.startsWith(query)) boost.set(path, 1.5);
  }
  if (picks[query]) boost.set(picks[query], 2);
  return boost;
}

/**
 * Reciprocal rank fusion of fuzzy and semantic order, so their score scales never need tuning.
 * `preferred` (bookmarks, then recents) gets a small boost.
 */
export function rank(
  folders: Folder[],
  query: string,
  queryVector: Int8Array | undefined,
  vectors: Vectors,
  preferred: string[],
  limit = 50,
  aliases: Aliases = {},
  picks: Picks = {},
): Folder[] {
  const scores = new Map<Folder, number>();
  const named = Object.entries(aliases);
  const inherited = (f: Folder) => named.filter(([p]) => f.path === p || f.path.startsWith(p + sep)).map(([, a]) => a);
  const add = (list: Folder[], weight: number) =>
    list.forEach((f, i) => scores.set(f, (scores.get(f) ?? 0) + weight / (10 + i)));

  const typed = normalizeQuery(query);
  let matched = new Set<Folder>();
  if (query) {
    // extendedMatch: each word matches on its own, in any order
    const fzf = new Fzf(folders, {
      selector: (f: Folder) => [...inherited(f), tilde(f.path)].join(" "),
      match: extendedMatch,
      limit,
      forward: false,
    });
    const found = fzf.find(query).map((r) => r.item);
    matched = new Set(found);
    add(found, 2);
  }
  if (queryVector) {
    const semantic = folders
      .flatMap((f) => {
        const v = vectors.get(folderText(f));
        return v?.length === queryVector.length ? [{ f, s: similarity(queryVector, v) }] : [];
      })
      .sort((a, b) => b.s - a.s);
    add(semantic.slice(0, limit).map((x) => x.f), 1);
  }

  // words left over after the alias names, which should match something
  const used = named.map(([, a]) => a.toLowerCase()).filter((a) => ` ${typed} `.includes(` ${a} `));
  const words = used.reduce((rest, a) => ` ${rest} `.replace(` ${a} `, " ").trim(), typed).split(" ").filter(Boolean);
  const within = (f: Folder) => inherited(f).some((a) => used.includes(a.toLowerCase()));
  // "alias word": once something in there matches the words, meaning-only neighbours are filler
  const strict = used.length > 0 && words.length > 0 && [...matched].some(within);

  const learnt = learned(picks, typed);
  for (const f of folders) if (learnt.has(f.path) && !scores.has(f)) scores.set(f, 0);

  const boost = new Set(preferred);
  for (const [f, s] of scores) {
    if (strict && !matched.has(f) && !learnt.has(f.path)) {
      scores.delete(f);
      continue;
    }
    const name = basename(f.path).toLowerCase();
    const inName = words.length ? words.filter((w) => name.includes(w)).length / words.length : 0;
    const exact = typed && aliases[f.path]?.toLowerCase() === typed;
    scores.set(
      f,
      s +
        inName * 0.2 + // the folder's own name counts more than its parents'
        (boost.has(f.path) ? 0.05 : 0) +
        (within(f) ? 0.3 : 0) + // typing an alias means "in there"
        (exact ? 1 : 0) +
        (learnt.get(f.path) ?? 0),
    );
  }
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([f]) => f);
}

const exists = (p: string) => lstat(p).then(() => true, () => false);
const run = promisify(execFile);

/**
 * Moves or copies into `dir` and never overwrites. Uses the system mv and cp, because Node's
 * fs.cp drops Finder tags and other extended attributes.
 */
export async function transfer(sources: string[], dir: string, mode: "move" | "copy") {
  const jobs = sources.map((from) => ({ from: resolve(from), to: join(dir, basename(from)) }));
  const realDir = await realpath(dir);
  for (const { from, to } of jobs) {
    const info = await lstat(from);
    if (await exists(to)) throw new Error(`${basename(to)} already exists in ${tilde(dir)}`);
    // real paths, so a symlink or different letter case cannot hide a folder going into itself
    if (info.isDirectory()) {
      const real = (await realpath(from)).toLowerCase() + sep;
      if ((realDir.toLowerCase() + sep).startsWith(real)) throw new Error(`Cannot put ${basename(from)} inside itself`);
    }
  }
  let done = 0;
  try {
    for (const { from, to } of jobs) {
      // checked again per item: the filesystem decides which names are equal (σ/ς, é forms)
      if (await exists(to)) throw new Error(`${basename(to)} already exists in ${tilde(dir)}`);
      if (mode === "copy") {
        await run("/bin/cp", ["-Rpn", from, to]);
      } else {
        await run("/bin/mv", ["-n", from, to]);
        if (await exists(from)) throw new Error(`${basename(from)} was not moved`);
      }
      done++;
    }
  } catch (error) {
    if (jobs.length === 1) throw error;
    throw new Error(`Finished ${done} of ${jobs.length}. ${(error as Error).message}`);
  }
}
