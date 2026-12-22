import {
  Action,
  ActionPanel,
  environment,
  Form,
  getPreferenceValues,
  getSelectedFinderItems,
  Icon,
  Keyboard,
  LaunchProps,
  List,
  LocalStorage,
  popToRoot,
  showHUD,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { existsSync } from "node:fs";
import { mkdir, rmdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { useEffect, useMemo, useRef, useState } from "react";
import { Aliases, embed, expand, Folder, index, parseRoots, rank, scan, tilde, transfer, Vectors } from "./lib.ts";

type Prefs = { roots: string; exclude?: string; depth: string; server: "local" | "homelab" | "off"; homelabUrl?: string; model: string };

async function readList(key: string): Promise<string[]> {
  return JSON.parse((await LocalStorage.getItem<string>(key)) ?? "[]");
}

function AliasForm({ path, alias, onSave }: { path: string; alias: string; onSave: (alias: string) => void }) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle={`Alias for ${tilde(path)}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Alias"
            onSubmit={(values: { alias: string }) => {
              onSave(values.alias.trim());
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField id="alias" title="Alias" defaultValue={alias} info="Leave empty to remove. Also matches folders inside." />
    </Form>
  );
}

export default function Command({ launchContext }: LaunchProps<{ launchContext?: { paths?: string[] } }>) {
  const prefs = getPreferenceValues<Prefs>();
  const url = prefs.server === "local" ? "http://localhost:11434" : prefs.server === "homelab" ? prefs.homelabUrl : "";
  const vectorFile = join(environment.supportPath, `vectors8-${prefs.model.replace(/\W/g, "_")}.json`);

  const roots = parseRoots(prefs.roots, Number(prefs.depth) || 4);

  const [sources, setSources] = useState<string[]>();
  const [folders, setFolders] = useState<Folder[]>();
  const [vectors, setVectors] = useState<Vectors>(new Map());
  const [bookmarks, setBookmarks] = useState<string[]>([]);
  const [recents, setRecents] = useState<string[]>([]);
  const [aliases, setAliases] = useState<Aliases>({});
  const [query, setQuery] = useState("");
  const [queryVector, setQueryVector] = useState<{ for: string; v: Int8Array }>();
  const [indexing, setIndexing] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false); // state updates too late to stop a double Enter

  useEffect(() => {
    const fromContext = launchContext?.paths;
    (fromContext?.length
      ? Promise.resolve(fromContext)
      : getSelectedFinderItems().then((items) => items.map((i) => i.path))
    ).then(
      (paths) => setSources(paths.map((p) => resolve(p))),
      (error) => {
        setSources([]);
        showToast(Toast.Style.Failure, "Could not read the Finder selection", String(error));
      },
    );
  }, [launchContext]);

  useEffect(() => {
    readList("bookmarks").then(setBookmarks);
    readList("recents").then(setRecents);
    LocalStorage.getItem<string>("aliases").then((raw) => setAliases(JSON.parse(raw ?? "{}")));

    const abort = new AbortController();
    // merged, so a partial index never hides vectors already loaded from the cache
    const setPartial = (batch: Vectors) => setVectors((all) => new Map([...all, ...batch]));
    (async () => {
      const found = await scan(roots, (prefs.exclude ?? "").split(",").filter((p) => p.trim()).map(expand));
      setFolders(found);
      if (!url) return;
      setIndexing(true);
      try {
        setVectors(await index(found, vectorFile, url, prefs.model, abort.signal, setPartial));
      } catch (error) {
        if (!abort.signal.aborted) {
          await showToast(Toast.Style.Failure, "Semantic search unavailable", String(error));
        }
      }
      setIndexing(false);
    })();
    return () => abort.abort();
  }, []);

  // Before anything is typed, the selected names stand in as the query to suggest destinations.
  const semanticQuery = query || (sources ?? []).slice(0, 5).map((p) => basename(p)).join("\n");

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

  const results = useMemo(() => {
    const invalid = (p: string) =>
      (sources ?? []).some((s) => p === dirname(s) || (p + "/").startsWith(s + "/"));
    const candidates = (folders ?? []).filter((f) => !invalid(f.path));
    const vector = queryVector?.for === semanticQuery ? queryVector.v : undefined;
    const pinned = (paths: string[]) =>
      paths.filter((p) => !invalid(p) && existsSync(p)).map((path) => ({ path, files: [] }));

    if (query) {
      const known = new Set(candidates.map((f) => f.path));
      const extra = pinned([...new Set([...bookmarks, ...Object.keys(aliases)])]).filter((f) => !known.has(f.path));
      const places = [...bookmarks, ...recents, ...roots.map((r) => r.path)];
      return [
        { title: "Results", items: rank([...candidates, ...extra], query, vector, vectors, [...bookmarks, ...recents], 50, aliases) },
        { title: "New Folder In", items: pinned([...new Set(places)]) },
      ];
    }
    const taken = new Set([...bookmarks, ...recents]);
    return [
      { title: "Bookmarks", items: pinned(bookmarks) },
      { title: "Recent", items: pinned(recents.filter((p) => !bookmarks.includes(p))) },
      { title: "Suggested", items: rank(candidates.filter((f) => !taken.has(f.path)), "", vector, vectors, [], 10) },
    ];
  }, [folders, vectors, query, queryVector, sources, bookmarks, recents, aliases, semanticQuery]);

  async function run(dir: string, mode: "move" | "copy", create = "") {
    if (!sources?.length || running.current) return;
    running.current = true;
    setBusy(true);
    const target = create ? join(dir, create) : dir;
    try {
      if (create) await mkdir(target); // fails if it exists
      await transfer(sources, target, mode);
    } catch (error) {
      if (create) await rmdir(target).catch(() => {}); // only succeeds if still empty
      running.current = false;
      setBusy(false);
      await showToast(Toast.Style.Failure, `Could not ${mode}`, String(error));
      return;
    }
    await LocalStorage.setItem("recents", JSON.stringify([target, ...recents.filter((r) => r !== target)].slice(0, 10)));
    const what = sources.length === 1 ? basename(sources[0]) : `${sources.length} items`;
    await showHUD(`${mode === "move" ? "Moved" : "Copied"} ${what} to ${tilde(target)}`);
    await popToRoot();
  }

  async function toggleBookmark(path: string) {
    const next = bookmarks.includes(path) ? bookmarks.filter((b) => b !== path) : [...bookmarks, path];
    setBookmarks(next);
    await LocalStorage.setItem("bookmarks", JSON.stringify(next));
  }

  async function saveAlias(path: string, alias: string) {
    const next = { ...aliases, [path]: alias };
    if (!alias) delete next[path];
    setAliases(next);
    await LocalStorage.setItem("aliases", JSON.stringify(next));
  }

  const newName = query.trim();
  const canCreate = newName && !newName.includes("/") && newName !== "." && newName !== "..";

  return (
    <List
      isLoading={!folders || !sources || indexing || busy}
      navigationTitle={sources?.length ? `Move ${sources.map((p) => basename(p)).join(", ")}` : "Move Files"}
      filtering={false}
      throttle
      onSearchTextChange={setQuery}
      searchBarPlaceholder={
        sources?.length === 0
          ? "Nothing selected in Finder"
          : `Move ${sources?.length === 1 ? basename(sources[0]) : `${sources?.length ?? "…"} items`} to…`
      }
    >
      {results.map((section) => (
        <List.Section key={section.title} title={section.title}>
          {(section.title === "New Folder In" && !canCreate ? [] : section.items).map((f) => (
            <List.Item
              key={section.title + f.path}
              id={(section.title === "New Folder In" ? `new ${query} ` : "") + f.path}
              accessories={aliases[f.path] ? [{ tag: aliases[f.path] }] : []}
              icon={bookmarks.includes(f.path) ? Icon.Star : Icon.Folder}
              title={basename(f.path)}
              subtitle={tilde(dirname(f.path))}
              actions={
                <ActionPanel>
                  {section.title === "New Folder In" && (
                    <Action title={`Move into New Folder “${newName}”`} icon={Icon.NewFolder} onAction={() => run(f.path, "move", newName)} />
                  )}
                  <Action title="Move Here" icon={Icon.ArrowRight} onAction={() => run(f.path, "move")} />
                  <Action title="Copy Here" icon={Icon.CopyClipboard} onAction={() => run(f.path, "copy")} />
                  <Action
                    title={bookmarks.includes(f.path) ? "Remove Bookmark" : "Bookmark"}
                    icon={Icon.Star}
                    shortcut={{ modifiers: ["cmd"], key: "d" }}
                    onAction={() => toggleBookmark(f.path)}
                  />
                  <Action.Push
                    title={aliases[f.path] ? "Edit Alias" : "Add Alias"}
                    icon={Icon.Tag}
                    shortcut={Keyboard.Shortcut.Common.Edit}
                    target={<AliasForm path={f.path} alias={aliases[f.path] ?? ""} onSave={(a) => saveAlias(f.path, a)} />}
                  />
                  {canCreate && (
                    <Action
                      title={`Move into New Folder “${newName}” Here`}
                      icon={Icon.NewFolder}
                      shortcut={Keyboard.Shortcut.Common.New}
                      onAction={() => run(f.path, "move", newName)}
                    />
                  )}
                  <Action.ShowInFinder path={f.path} shortcut={Keyboard.Shortcut.Common.Open} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ))}
    </List>
  );
}
