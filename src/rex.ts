import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const BIN = join(homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
const run = promisify(execFile);

export const rex = async (...args: string[]) => (await run(BIN, args, { maxBuffer: 32 * 1024 * 1024, timeout: 15_000 })).stdout;
const json = async <T>(...args: string[]) => JSON.parse(await rex(...args)) as T;

export type Pane = { id: string; title: string; text: string; cwd: string; session: string; label: string };

/** "file://host/path" → "/path" */
export const pwdPath = (url: string) => (url.startsWith("file://") ? decodeURIComponent(new URL(url).pathname) : url);

/** `foldersOnly` skips titles and screen text, which opening a tab has no use for. */
export async function listPanes(foldersOnly = false): Promise<Pane[]> {
  const { sessions } = await json<{ sessions: { session_id: string; label: string }[] }>("ls", "--json");
  const panes = await Promise.all(
    sessions.map(async ({ session_id, label }) => {
      const { blocks } = await json<{ blocks: { block_id: string; label: string }[] }>("block", "ls", "-s", session_id, "--json");
      return Promise.all(
        blocks.map(async (b) => {
          // browser and other non-terminal blocks have no title, folder or text
          const call = (method: string) =>
            json<Record<string, string>>("block", "call", method, "-s", session_id, "-b", b.block_id).catch((): Record<string, string> => ({}));
          const [title, pwd, text] = await Promise.all([
            foldersOnly ? ({} as Record<string, string>) : call("title"),
            call("pwd"),
            foldersOnly ? "" : rex("capture", "-s", session_id, "-b", b.block_id, "--trim").catch(() => ""),
          ]);
          return {
            id: b.block_id,
            title: title.title || b.label,
            cwd: pwdPath(pwd.pwd ?? ""),
            text: text.split("\n").slice(-600).join("\n"),
            session: session_id,
            label,
          };
        }),
      );
    }),
  );
  return panes.flat();
}

/** Switches the Rex app to the pane's session, focuses it and brings Rex forward. */
export async function showPane(blockId: string, session: string) {
  const { clients } = await json<{ clients: { client_id: string; info?: { kind: string } }[] }>("client", "ls", "--json");
  const app = clients.find((c) => c.info?.kind === "app");
  if (app) {
    await rex("-C", app.client_id, "do", "session.select", `session_id=${session}`);
    await rex("-C", app.client_id, "block", "focus", "-s", session, blockId);
  }
  await run("/usr/bin/open", ["-a", "Rex"]);
}

/**
 * Raycast runs outside Rex, so a new tab needs a session picked for it: one already working
 * in that folder, else one named after a folder on the path, else the first.
 */
export function pickSession(cwd: string, panes: { cwd: string; session: string; label: string }[], sessions: { session_id: string; label: string }[]) {
  const inside = paneIn(cwd, panes);
  const named = sessions.find((s) => cwd.split("/").includes(s.label));
  return inside?.session ?? named?.session_id ?? sessions[0]?.session_id;
}

/** A pane already in `cwd`, else one somewhere inside it. */
export const paneIn = <T extends { cwd: string }>(cwd: string, panes: T[]) =>
  panes.find((p) => p.cwd === cwd) ?? panes.find((p) => p.cwd.startsWith(cwd + "/"));

/** Jumps to the pane already working in `cwd`, or opens a tab there. */
export async function openFolder(cwd: string) {
  const pane = paneIn(cwd, await listPanes(true));
  if (pane) await showPane(pane.id, pane.session);
  else await openTab(cwd);
}

/** Opens a new Rex tab in `cwd`, optionally running a command through the user's zsh. */
export async function openTab(cwd: string, command: string[] = []) {
  const { sessions } = await json<{ sessions: { session_id: string; label: string }[] }>("ls", "--json");
  const session = pickSession(cwd, await listPanes(true), sessions);
  const args = ["window", "new", "-s", session, "-c", cwd, "--json"];
  if (command.length) args.push("--shell", "zsh", "--interactive", "--keep-open", "--", ...command);
  const { block_ids } = await json<{ block_ids: string[] }>(...args);
  await showPane(block_ids[0], session);
}
