import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";

export type Session = { id: string; agent: "claude" | "pi"; file: string; cwd: string; title: string; text: string; time: number };

const MAX_TEXT = 6000;
const MIN_TEXT = 25;
const MAX_LINE = 200_000; // huge tool output; a long typed line with a pasted image must still count

type Meta = { moved?: string; cwd?: string; title?: string; id?: string; prompts: string[] };

/** Reads one log line into `meta`, keeping only what the user typed and the session's title. */
export function readLine(agent: Session["agent"], line: string, meta: Meta) {
  if (line.length > MAX_LINE && line.includes('"tool_result"')) return;
  const wanted = agent === "claude" ? /"type":"(user|ai-title|custom-title|relocated)"/ : /"type":"(session|session_info|message)"/;
  if (!wanted.test(line)) return;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return; // a half-written last line
  }
  if (entry.type === "ai-title") meta.title ||= entry.aiTitle;
  if (entry.type === "custom-title") meta.title = entry.customTitle;
  if (entry.type === "session") [meta.id, meta.cwd] = [entry.id, entry.cwd];
  if (entry.type === "session_info" && entry.name) meta.title = entry.name;
  if (entry.type === "relocated") meta.moved = entry.relocatedCwd;
  const isPrompt =
    agent === "claude"
      ? entry.type === "user" && !entry.isMeta && !entry.isSidechain && !entry.isCompactSummary
      : entry.type === "message" && entry.message?.role === "user";
  if (!isPrompt) return;
  meta.cwd ||= entry.cwd;
  const content = entry.message?.content;
  const parts: string[] =
    typeof content === "string"
      ? [content]
      : (content ?? []).flatMap((c: { type: string; text?: string }) => (c.type === "text" ? [c.text ?? ""] : []));
  // text starting with "<" is injected by the tool, not typed
  meta.prompts.push(...parts.map((p) => p.trim()).filter((p) => p && !p.startsWith("<") && !p.startsWith("[Request interrupted")));
}

async function parse(agent: Session["agent"], file: string, time: number): Promise<Session | null> {
  const meta: Meta = { prompts: [] };
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    readLine(agent, line, meta);
  }
  const cwd = meta.moved ?? meta.cwd;
  if (!meta.prompts.length || !cwd) return null;
  // the first prompts say what the session is about, the latest ones where it got to
  const all = meta.prompts.join("\n");
  const text = all.length > MAX_TEXT ? all.slice(0, MAX_TEXT / 2) + "\n" + all.slice(-MAX_TEXT / 2) : all;
  const title = meta.title || meta.prompts[0].split("\n")[0].slice(0, 80);
  const id = agent === "claude" ? basename(file, ".jsonl") : (meta.id ?? basename(file, ".jsonl"));
  return { id, agent, file, cwd, title, text, time };
}

async function logs(root: string) {
  const dirs = await readdir(root).catch(() => [] as string[]);
  const files = await Promise.all(
    dirs.map(async (d) =>
      (await readdir(join(root, d)).catch(() => [] as string[])).filter((f) => f.endsWith(".jsonl")).map((f) => join(root, d, f)),
    ),
  );
  return files.flat();
}

/** Newest first. Unchanged logs come from the cache, as they run to gigabytes. */
export async function loadSessions(cacheFile: string, home = homedir()): Promise<Session[]> {
  let cache: Record<string, { time: number; session: Session | null }> = {};
  try {
    cache = JSON.parse(await readFile(cacheFile, "utf8"));
  } catch {
    // first run or corrupt: rebuild
  }
  const next: typeof cache = {};
  const sources = [
    ["claude", join(home, ".claude/projects")],
    ["pi", join(home, ".pi/agent/sessions")],
  ] as const;
  for (const [agent, root] of sources) {
    for (const file of await logs(root)) {
      const info = await stat(file).catch(() => null);
      if (!info) continue;
      const time = info.mtimeMs;
      next[file] = cache[file]?.time === time ? cache[file] : { time, session: await parse(agent, file, time).catch(() => null) };
    }
  }
  await mkdir(dirname(cacheFile), { recursive: true });
  const tmp = `${cacheFile}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
  await rename(tmp, cacheFile);
  return Object.values(next)
    // "go on", "hey": nothing to find them by, and automation makes them by the hundred
    .flatMap((e) => (e.session && e.session.text.length >= MIN_TEXT ? [e.session] : []))
    .sort((a, b) => b.time - a.time);
}

export function resumeCommand(s: Session): string[] {
  if (s.agent === "pi") return ["pi", "--session", s.file];
  if (!/^[\w-]+$/.test(s.id)) throw new Error("Unexpected session id");
  return ["claude", "--resume", s.id];
}
