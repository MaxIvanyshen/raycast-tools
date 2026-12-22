import { environment, getPreferenceValues, showToast, Toast } from "@raycast/api";
import { join } from "node:path";
import { useEffect, useState } from "react";
import { embed, expand, Folder, index, parseRoots, scan, Vectors } from "./lib.ts";

type Prefs = { roots: string; exclude?: string; depth: string; server: "local" | "homelab" | "off"; homelabUrl?: string; model: string };

/** Scans the folders, keeps their embeddings current and embeds the query. */
export function useIndex(semanticQuery: string) {
  const prefs = getPreferenceValues<Prefs>();
  const url = prefs.server === "local" ? "http://localhost:11434" : prefs.server === "homelab" ? prefs.homelabUrl : "";
  const vectorFile = join(environment.supportPath, `vectors8-${prefs.model.replace(/\W/g, "_")}.json`);
  const roots = parseRoots(prefs.roots, Number(prefs.depth) || 4);

  const [folders, setFolders] = useState<Folder[]>();
  const [vectors, setVectors] = useState<Vectors>(new Map());
  const [queryVector, setQueryVector] = useState<{ for: string; v: Int8Array }>();
  const [indexing, setIndexing] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    // merged, so a partial index never hides vectors already loaded from the cache
    const setPartial = (batch: Vectors) => setVectors((all) => new Map([...all, ...batch]));
    (async () => {
      const exclude = (prefs.exclude ?? "").split(",").filter((p) => p.trim()).map(expand);
      const found = await scan(roots, exclude);
      setFolders(found);
      if (!url) return;
      setIndexing(true);
      try {
        setVectors(await index(found, vectorFile, url, prefs.model, abort.signal, setPartial));
      } catch (error) {
        if (!abort.signal.aborted) await showToast(Toast.Style.Failure, "Semantic search unavailable", String(error));
      }
      setIndexing(false);
    })();
    return () => abort.abort();
  }, []);

  useEffect(() => {
    if (!url || !semanticQuery) return;
    const abort = new AbortController();
    embed(url, prefs.model, [semanticQuery], abort.signal).then(
      ([v]) => setQueryVector({ for: semanticQuery, v }),
      (error) => {
        if (!abort.signal.aborted) showToast(Toast.Style.Failure, "Semantic search unavailable", String(error));
      },
    );
    return () => abort.abort();
  }, [semanticQuery]);

  const vector = queryVector?.for === semanticQuery ? queryVector.v : undefined;
  return { folders, vectors, vector, indexing, roots };
}
