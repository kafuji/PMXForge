/** 「AI」の欄から動かせるエージェントの一覧と、このPCでの探し方・起動のしかた。 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { cliName } from "@pmxforge/core";
import { cli, windowsTool } from "./self.ts";
import { env as setting, home } from "./session.ts";

/** 画面に見せる情報 */
export interface AgentInfo {
  readonly id: string;
  readonly label: string;
  /** 依頼とモデルの内容が送られる相手 */
  readonly sendsTo: string;
  readonly found: boolean;
  /** 入っていないときの案内。commands はターミナルで動かすもの */
  readonly setup?: { readonly url: string; readonly commands: readonly string[] };
}
export interface Agent extends Omit<AgentInfo, "found"> {
  /** 話し方。acp は Agent Client Protocol（標準入出力） */
  readonly kind: "claude" | "codex" | "acp";
  readonly command: string | null;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** サインインのしかた */
  readonly signIn: string;
}

interface Known extends Omit<Agent, "command" | "args"> { readonly names: readonly string[]; readonly dirs?: readonly (string | false | undefined)[]; readonly args?: readonly string[] }
const under = (base: string | undefined, ...rest: string[]) => base && join(base, ...rest);

function knownAgents(env: NodeJS.ProcessEnv): Known[] {
  const user = env.USERPROFILE ?? env.HOME, local = under(user, ".local", "bin"), npm = under(env.APPDATA, "npm");
  return [
    {
      id: "claude", label: "Claude Code", sendsTo: "Anthropic", kind: "claude", names: ["claude"], dirs: [local],
      signIn: "ターミナルで claude を動かしてサインインしてください",
      setup: { url: "https://claude.com/claude-code", commands: ["irm https://claude.ai/install.ps1 | iex", "claude"] },
    }, {
      id: "codex", label: "Codex", sendsTo: "OpenAI", kind: "codex", names: ["codex"], dirs: [npm],
      signIn: "ターミナルで codex login を動かしてサインインしてください",
      setup: { url: "https://developers.openai.com/codex/cli", commands: ["npm install -g @openai/codex", "codex login"] },
    }, {
      id: "antigravity", label: "Antigravity", sendsTo: "Google", kind: "acp", names: ["agy"], args: ["acp"], dirs: [under(env.LOCALAPPDATA, "agy", "bin"), local],
      signIn: "ターミナルで agy login を動かしてサインインしてください",
      setup: { url: "https://antigravity.google", commands: ["irm https://antigravity.google/cli/install.ps1 | iex", "agy login"] },
    },
    // ここから下は、入っているときだけ選べる
    { id: "gemini", label: "Gemini CLI", sendsTo: "Google", kind: "acp", names: ["gemini"], args: ["--acp"], dirs: [npm], signIn: "ターミナルで gemini を動かしてサインインしてください" },
    { id: "copilot", label: "GitHub Copilot", sendsTo: "GitHub", kind: "acp", names: ["copilot"], args: ["--acp"], dirs: [npm], signIn: "ターミナルで copilot login を動かしてサインインしてください" },
    { id: "cursor", label: "Cursor", sendsTo: "Cursor", kind: "acp", names: ["cursor-agent"], args: ["acp"], dirs: [local], signIn: "ターミナルで cursor-agent login を動かしてサインインしてください" },
    { id: "opencode", label: "OpenCode", sendsTo: "OpenCode で選んだ AI サービス", kind: "acp", names: ["opencode"], args: ["acp"], dirs: [npm], signIn: "ターミナルで opencode auth login を動かしてサインインしてください" },
  ];
}

function find({ id, names, dirs = [] }: Known, env: NodeJS.ProcessEnv): string | null {
  const given = setting(id.toUpperCase());
  if (given) return existsSync(given) ? given : null;
  const endings = process.platform === "win32" ? [".exe", ".cmd"] : [""];
  // アプリを開いた後に入れたものは PATH にまだないので、決まった場所も見る
  for (const dir of [...(env.PATH ?? env.Path ?? "").split(delimiter), ...dirs]) {
    if (!dir || !isAbsolute(dir)) continue;
    for (const name of names) for (const ending of endings) if (existsSync(join(dir, name + ending))) return join(dir, name + ending);
  }
  return null;
}

/** 利用者が agents.json に書いた、ACPに対応したほかのエージェント。書き方が違うものは飛ばす。 */
async function customAgents(): Promise<Agent[]> {
  let list: unknown;
  try { list = JSON.parse((await readFile(join(home(), "agents.json"), "utf8")).replace(/^\uFEFF/, "")); } catch { return []; }
  return (Array.isArray(list) ? list : []).flatMap((x): Agent[] => {
    const { name, command, args = [], env } = x ?? {};
    const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
    if (!isText(name) || !isText(command) || !isAbsolute(command) || !Array.isArray(args) || !args.every((a) => typeof a === "string")) return [];
    return [{
      id: `custom:${name}`, label: name, sendsTo: `${name} が使う AI サービス`, kind: "acp", command: existsSync(command) ? command : null, args,
      env: env && typeof env === "object" ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) : {}, signIn: `${name} の説明に従ってサインインしてください`,
    }];
  });
}

export async function listAgents(env: NodeJS.ProcessEnv = process.env): Promise<Agent[]> {
  const known = knownAgents(env).map(({ names, dirs, args = [], ...rest }): Agent => ({ ...rest, args, command: find({ names, dirs, ...rest }, env) }));
  return [...known.filter((x) => x.command !== null || x.setup), ...await customAgents()];
}
export const agentInfo = ({ id, label, sendsTo, command, setup }: Agent): AgentInfo => ({ id, label, sendsTo, found: command !== null, setup });

/** 「AI」の欄から使わせる道具。モデルを開くことと保存は、人間が画面で決める */
export const panelTools: ReadonlySet<string> = new Set([
  "get_state", "query_items", "compare_reference", "get_schema", "list_tools", "run_tool", "propose_edit", "run_script", "view_texture", "view_attachments", "wait_for_decision", "undo_last_ai_edit",
  "validate_model", "select_items", "screenshot", "test_physics", "test_poses", "inspect_mesh", "view_uv", "bake_pose", "make_morph", "list_skills", "read_skill", "draft_skill",
]);
/** 編集画面の道具を出すMCPサーバーの起動のしかた。保存など、人間が画面で決めるものは入らない（--panel）。 */
export const panelMcp = () => ({
  command: cli.command, args: [...cli.args, "mcp", "--panel"], env: { ...cli.env, [`${cliName.toUpperCase()}_HOME`]: home() },
});

/** .cmd はシェル経由でしか起動できない。そのとき引用符は渡せないので、利用者の文は引数に入れず、標準入力で渡す。 */
export function launchAgent(command: string, args: readonly string[], cwd: string, extra: Readonly<Record<string, string>> = {}): ChildProcess {
  const env = { ...process.env, ...extra }, quote = (s: string) => `"${s.replaceAll('"', "")}"`;
  const child = /\.(cmd|bat)$/i.test(command)
    ? spawn(quote(command), args.map(quote), { shell: true, cwd, env, windowsHide: true })
    : spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== "win32" });
  child.stdin!.on("error", () => {});
  return child;
}

/** 子が起動したもの（MCPサーバーなど）ごと止める。アプリが終わる途中でも呼ぶので、終わるまで待つ書き方にする。 */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") spawnSync(windowsTool("taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
  else try { process.kill(-child.pid); } catch { /* ちょうど終わったところ */ }
}
