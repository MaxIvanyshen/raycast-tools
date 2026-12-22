import { Action, ActionPanel, closeMainWindow, getPreferenceValues, Icon, List, showToast, Toast } from "@raycast/api";
import { basename, dirname } from "node:path";
import { useEffect, useState } from "react";
import { findRepos, gitStatus, Status } from "./git.ts";
import { expand, parseRoots, tilde } from "./lib.ts";
import { openFolder, openTab } from "./rex.ts";

export default function Command() {
  const [repos, setRepos] = useState<{ path: string }[]>();
  const [statuses, setStatuses] = useState<Record<string, Status>>({});

  useEffect(() => {
    (async () => {
      const prefs = getPreferenceValues<{ roots: string; depth: string; exclude?: string }>();
      const exclude = (prefs.exclude ?? "").split(",").filter((p) => p.trim()).map(expand);
      const found = await findRepos(parseRoots(prefs.roots, Number(prefs.depth) || 4), exclude);
      setRepos(found);
      for (let i = 0; i < found.length; i += 8) {
        const batch = await Promise.all(
          found.slice(i, i + 8).map(async (r) => [r.path, await gitStatus(r.path).catch(() => null)] as const),
        );
        const ok = batch.flatMap(([path, s]) => (s ? [[path, s] as const] : []));
        setStatuses((all) => ({ ...all, ...Object.fromEntries(ok) }));
      }
    })().catch((error) => {
      setRepos((found) => found ?? []);
      showToast(Toast.Style.Failure, "Could not list repositories", String(error));
    });
  }, []);

  async function open(path: string, how: (path: string) => Promise<void> = openFolder) {
    try {
      await closeMainWindow(); // first, so Enter feels immediate
      await how(path);
    } catch (error) {
      await showToast(Toast.Style.Failure, "Could not open in Rex", String(error));
    }
  }

  return (
    <List isLoading={!repos} searchBarPlaceholder="Jump to a repository…">
      {repos?.map(({ path }) => {
        const s = statuses[path];
        return (
          <List.Item
            key={path}
            id={path}
            icon={Icon.Folder}
            title={basename(path)}
            subtitle={tilde(dirname(path))}
            keywords={[...tilde(path).split("/"), s?.branch ?? ""]}
            accessories={[
              ...(s?.dirty ? [{ tag: `${s.dirty} changed` }] : []),
              ...(s?.ahead ? [{ tag: `↑${s.ahead}` }] : []),
              ...(s?.behind ? [{ tag: `↓${s.behind}` }] : []),
              ...(s ? [{ text: s.skipped ? "status off: repo filters" : s.branch }] : []),
            ]}
            actions={
              <ActionPanel>
                <Action title="Open in Rex" icon={Icon.Terminal} onAction={() => open(path)} />
                <Action title="Open in New Tab" icon={Icon.Plus} onAction={() => open(path, openTab)} />
                {s?.url && <Action.OpenInBrowser url={s.url} />}
                <Action.ShowInFinder path={path} />
                <Action.CopyToClipboard title="Copy Path" content={path} />
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
