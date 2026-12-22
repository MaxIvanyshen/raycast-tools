import { createHash } from "node:crypto";
import { similarity, type Vectors } from "./lib.ts";

/** Something searchable by its content: a terminal pane or an agent session. */
export type Doc = { id: string; title: string; text: string };

const CHUNK = 1500;

/** Splits on line ends, newest last, so each embedding covers one stretch of output. */
export function chunks(text: string, max = 6): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current && current.length + line.length > CHUNK) {
      out.push(current);
      current = "";
    }
    current += line.slice(0, CHUNK) + "\n";
  }
  if (current.trim()) out.push(current);
  return out.slice(-max);
}

/** Vectors are cached under a hash, so a saved cache holds no copy of the text. */
export const hashOf = (text: string) => createHash("sha1").update(text).digest("hex");

export function snippet(text: string, query: string): string {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  let best = "";
  let hits = 0;
  for (const line of text.split("\n")) {
    const lower = line.toLowerCase();
    const n = words.filter((w) => lower.includes(w)).length;
    if (n && n >= hits) [best, hits] = [line.trim(), n]; // later lines win ties: newer
  }
  return best.slice(0, 120);
}

/**
 * Fuses exact words with meaning (reciprocal ranks). `docs` come newest first, which
 * breaks ties among word matches.
 */
export function searchDocs<T extends Doc>(
  docs: T[],
  query: string,
  queryVector: Int8Array | undefined,
  vectors: Vectors,
  limit = 30,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return docs.slice(0, limit);
  const scores = new Map<T, number>();
  const add = (list: T[], weight: number) =>
    list.forEach((d, i) => scores.set(d, (scores.get(d) ?? 0) + weight / (10 + i)));

  const inTitle = (d: T) => words.filter((w) => d.title.toLowerCase().includes(w)).length;
  const literal = docs
    .filter((d) => {
      const all = `${d.title}\n${d.text}`.toLowerCase();
      return words.every((w) => all.includes(w));
    })
    .sort((a, b) => inTitle(b) - inTitle(a));
  add(literal.slice(0, limit), 2);

  if (queryVector) {
    const semantic = docs
      .flatMap((d) => {
        const scored = chunks(d.text).flatMap((c) => {
          const v = vectors.get(hashOf(c));
          return v?.length === queryVector.length ? [similarity(queryVector, v)] : [];
        });
        return scored.length ? [{ d, s: Math.max(...scored) }] : [];
      })
      .sort((a, b) => b.s - a.s);
    add(semantic.slice(0, limit).map((x) => x.d), 1);
  }
  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([d]) => d);
}
