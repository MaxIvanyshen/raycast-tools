import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const BIN = join(homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
const run = promisify(execFile);

export const rex = async (...args: string[]) => (await run(BIN, args, { maxBuffer: 32 * 1024 * 1024, timeout: 15_000 })).stdout;
const json = async <T>(...args: string[]) => JSON.parse(await rex(...args)) as T;

export type Pane = { id: string; title: string; text: string; cwd: string; label: string };

/** "file://host/path" → "/path" */
export const pwdPath = (url: string) => (url.startsWith("file://") ? decodeURIComponent(new URL(url).pathname) : url);

export async function listPanes(): Promise<Pane[]> {
  const { sessions } = await json<{ sessions: { session_id: string; label: string }[] }>("ls", "--json");
  const panes = await Promise.all(
    sessions.map(async ({ session_id, label }) => {
      const { blocks } = await json<{ blocks: { block_id: string; label: string }[] }>("block", "ls", "-s", session_id, "--json");
      return Promise.all(
        blocks.map(async (b) => {
          // browser and other non-terminal blocks have no title, folder or text
          const call = (method: string) =>
            json<Record<string, string>>("block", "call", method, "-b", b.block_id).catch((): Record<string, string> => ({}));
          const [title, pwd, text] = await Promise.all([
            call("title"),
            call("pwd"),
            rex("capture", "-b", b.block_id, "--trim").catch(() => ""),
          ]);
          return {
            id: b.block_id,
            title: title.title || b.label,
            cwd: pwdPath(pwd.pwd ?? ""),
            text: text.split("\n").slice(-600).join("\n"),
            label,
          };
        }),
      );
    }),
  );
  return panes.flat();
}

/** Switches the Rex app to the pane's session, focuses it and brings Rex forward. */
export async function showPane(blockId: string) {
  const { clients } = await json<{ clients: { client_id: string; info?: { kind: string } }[] }>("client", "ls", "--json");
  const app = clients.find((c) => c.info?.kind === "app");
  if (app) {
    const { session_id } = await json<{ session_id: string }>("block", "inspect", blockId, "--json");
    const { sessions } = await json<{ sessions: { session_id: string }[] }>("ls", "--json");
    // goto_session takes a position; assumes the app lists sessions in the server's order
    const index = sessions.findIndex((s) => s.session_id === session_id) + 1;
    if (index) await rex("-C", app.client_id, "do", "goto_session", `index=${index}`);
    await rex("-C", app.client_id, "block", "focus", blockId);
  }
  await run("/usr/bin/open", ["-a", "Rex"]);
}

/** Opens a new Rex tab in `cwd`, optionally running a command through the user's zsh. */
export async function openTab(cwd: string, command: string[] = []) {
  const args = ["window", "new", "-c", cwd, "--json"];
  if (command.length) args.push("--shell", "zsh", "--interactive", "--keep-open", "--", ...command);
  const { block_ids } = await json<{ block_ids: string[] }>(...args);
  await showPane(block_ids[0]);
}
