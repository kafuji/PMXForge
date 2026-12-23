/** このプログラム自身を、別のプロセスとしてもう一度起動するときの呼び方。 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cliName } from "@pmxforge/core";

/** Windowsに付属する道具。名前だけで起動すると、今のフォルダー（開いたモデルのある場所）に置かれた同じ名前のものが先に動く。 */
export const windowsTool = (path: string): string => join(process.env.SystemRoot ?? "C:\\Windows", "System32", path);

/** デスクトップアプリの実行ファイル。Node.js だけで動いているときは null */
export const appExe = process.versions.electron ? process.execPath : null;

// アプリ版では Node.js を別に入れなくて済むよう、アプリの実行ファイルに Node.js の代わりをさせる。
// 画面のプロセスの process.argv[1] はコマンドのファイルではないので、隣にあるファイルを指す。
const script = appExe ? join(dirname(fileURLToPath(import.meta.url)), `${cliName}.mjs`) : resolve(process.argv[1]);
export const cli: { command: string; args: string[]; env: Record<string, string> } = {
  command: process.execPath, args: [script], env: appExe ? { ELECTRON_RUN_AS_NODE: "1" } : {},
};

/** AIエージェントに、この編集画面のツールを登録するコマンド */
export const mcpCommand = appExe
  ? `claude mcp add ${cliName} --env ELECTRON_RUN_AS_NODE=1 -- "${appExe}" "${script}" mcp`
  : `claude mcp add ${cliName} -- node "${script}" mcp`;
