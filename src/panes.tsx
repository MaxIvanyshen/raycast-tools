import { Action, ActionPanel, closeMainWindow, Icon, List, showToast, Toast } from "@raycast/api";
import { useEffect, useState } from "react";
import { tilde } from "./lib.ts";
import { listPanes, Pane, showPane } from "./rex.ts";
import { snippet } from "./search.ts";
import { useSearch } from "./useSearch.ts";

export default function Command() {
  const [panes, setPanes] = useState<Pane[]>();
  const [query, setQuery] = useState("");
  const { results, indexing } = useSearch(panes, query);

  useEffect(() => {
    listPanes().then(setPanes, (error) => {
      setPanes([]);
      showToast(Toast.Style.Failure, "Could not read Rex", String(error));
    });
  }, []);

  async function jump(pane: Pane) {
    try {
      await showPane(pane.id, pane.session);
      await closeMainWindow();
    } catch (error) {
      await showToast(Toast.Style.Failure, "Could not jump to the pane", String(error));
    }
  }

  const preview = (p: Pane) =>
    [snippet(p.text, query), "", ...p.text.split("\n").slice(-30)].join("\n").replaceAll("```", "'''");

  return (
    <List
      isLoading={!panes || indexing}
      filtering={false}
      throttle
      isShowingDetail
      onSearchTextChange={setQuery}
      searchBarPlaceholder="Search what your Rex panes printed…"
    >
      {results.map((p) => (
        <List.Item
          key={p.id}
          id={p.id}
          icon={Icon.Terminal}
          title={p.title}
          subtitle={p.label}
          detail={<List.Item.Detail markdown={"```\n" + preview(p) + "\n```"} />}
          actions={
            <ActionPanel>
              <Action title="Jump to Pane" icon={Icon.ArrowRight} onAction={() => jump(p)} />
              <Action.CopyToClipboard title="Copy Folder Path" content={tilde(p.cwd)} />
              <Action.CopyToClipboard title="Copy Pane Text" content={p.text} concealed />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
