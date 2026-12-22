import { Action, ActionPanel, closeMainWindow, environment, Icon, List, showToast, Toast } from "@raycast/api";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { useEffect, useState } from "react";
import { loadSessions, resumeCommand, Session } from "./agents.ts";
import { tilde } from "./lib.ts";
import { openTab } from "./rex.ts";
import { useSearch } from "./useSearch.ts";

export default function Command() {
  const [sessions, setSessions] = useState<Session[]>();
  const [query, setQuery] = useState("");
  const { results, indexing } = useSearch(sessions, query, "sessions-vectors");

  useEffect(() => {
    loadSessions(join(environment.supportPath, "sessions-2.json")).then(setSessions, (error) => {
      setSessions([]);
      showToast(Toast.Style.Failure, "Could not read sessions", String(error));
    });
  }, []);

  async function resume(s: Session) {
    try {
      if (!existsSync(s.cwd)) throw new Error(`${tilde(s.cwd)} no longer exists`);
      await openTab(s.cwd, resumeCommand(s));
      await closeMainWindow();
    } catch (error) {
      await showToast(Toast.Style.Failure, "Could not resume", String(error));
    }
  }

  return (
    <List
      isLoading={!sessions || indexing}
      filtering={false}
      throttle
      onSearchTextChange={setQuery}
      searchBarPlaceholder="Search Claude and pi sessions…"
    >
      {results.map((s) => (
        <List.Item
          key={s.file}
          id={s.file}
          icon={s.agent === "claude" ? Icon.Stars : Icon.Code}
          title={s.title}
          subtitle={basename(s.cwd)}
          accessories={[{ tag: s.agent }, { date: new Date(s.time) }]}
          actions={
            <ActionPanel>
              <Action title="Resume in Rex" icon={Icon.ArrowRight} onAction={() => resume(s)} />
              <Action.CopyToClipboard title="Copy Session ID" content={s.id} />
              <Action.ShowInFinder path={s.file} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
