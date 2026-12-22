import { Action, ActionPanel, closeMainWindow, getPreferenceValues, Icon, List, showToast, Toast } from "@raycast/api";
import { basename, dirname } from "node:path";
import { useEffect, useState } from "react";
import { findRepos, gitStatus, Status } from "./git.ts";
import { parseRoots, tilde } from "./lib.ts";
import { openTab } from "./rex.ts";

export default function Command() {
  const [repos, setRepos] = useState<{ path: string }[]>();
  const [statuses, setStatuses] = useState<Record<string, Status>>({});

  useEffect(() => {
    (async () => {
      const roots = parseRoots(getPreferenceValues<{ roots: string }>().roots, 4).map((r) => r.path);
      const found = await findRepos(roots);
      setRepos(found);
      for (let i = 0; i < found.length; i += 8) {
        const batch = await Promise.all(
          found.slice(i, i + 8).map(async (r) => [r.path, await gitStatus(r.path).catch(() => null)] as const),
        );
        const ok = batch.flatMap(([path, s]) => (s ? [[path, s] as const] : []));
        setStatuses((all) => ({ ...all, ...Object.fromEntries(ok) }));
      }
    })();
  }, []);

  async function open(path: string) {
    try {
      await openTab(path);
      await closeMainWindow();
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
              ...(s ? [{ text: s.branch }] : []),
            ]}
            actions={
              <ActionPanel>
                <Action title="Open in Rex" icon={Icon.Terminal} onAction={() => open(path)} />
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
