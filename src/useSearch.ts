import { environment, getPreferenceValues, showToast, Toast } from "@raycast/api";
import { join } from "node:path";
import { useEffect, useMemo, useState } from "react";
import { embed, loadVectors, saveVectors, Vectors } from "./lib.ts";
import { chunks, Doc, hashOf, searchDocs } from "./search.ts";

// terminal output and prompts can hold secrets: never sent anywhere but this Mac
const LOCAL = "http://localhost:11434";

/** Word search at once, meaning search as embeddings arrive. `cache` names a file of hashed vectors. */
export function useSearch<T extends Doc>(docs: T[] | undefined, query: string, cache?: string) {
  const { server, model } = getPreferenceValues<{ server: string; model: string }>();
  const [vectors, setVectors] = useState<Vectors>(new Map());
  const [queryVector, setQueryVector] = useState<{ for: string; v: Int8Array }>();
  const [indexing, setIndexing] = useState(false);
  const semantic = server !== "off";

  useEffect(() => {
    if (!semantic || !docs) return;
    const abort = new AbortController();
    const file = cache && join(environment.supportPath, `${cache}-${model.replace(/\W/g, "_")}.json`);
    (async () => {
      setIndexing(true);
      try {
        const known: Vectors = file ? await loadVectors(file) : new Map();
        const texts = docs.flatMap((d) => chunks(d.text));
        const missing = texts.filter((t) => !known.has(hashOf(t)));
        setVectors(new Map(known));
        if (file && !missing.length) await saveVectors(file, new Map(texts.map((t) => [hashOf(t), known.get(hashOf(t))!])));
        for (let i = 0; i < missing.length; i += 16) {
          const batch = missing.slice(i, i + 16);
          const result = await embed(LOCAL, model, batch, abort.signal);
          batch.forEach((t, j) => known.set(hashOf(t), result[j]));
          if (i % 160 === 0 || i + 16 >= missing.length) {
            setVectors(new Map(known));
            // only what is still around, or live sessions grow the cache for ever
            const current = new Set(texts.map(hashOf));
            if (file) await saveVectors(file, new Map([...known].filter(([hash]) => current.has(hash))));
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) await showToast(Toast.Style.Failure, "Semantic search unavailable", String(error));
      }
      setIndexing(false);
    })();
    return () => abort.abort();
  }, [docs]);

  useEffect(() => {
    if (!semantic || !query.trim()) return;
    const abort = new AbortController();
    embed(LOCAL, model, [query], abort.signal).then(
      ([v]) => setQueryVector({ for: query, v }),
      () => {}, // indexing reports an unreachable server
    );
    return () => abort.abort();
  }, [query]);

  const vector = queryVector?.for === query ? queryVector.v : undefined;
  const results = useMemo(() => searchDocs(docs ?? [], query, vector, vectors), [docs, query, vector, vectors]);
  return { results, indexing };
}
