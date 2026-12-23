/** アプリの名前と版。別の名前で配るときは、リポジトリ直下の package.json だけを変える。 */
import info from "../../../package.json" with { type: "json" };

/** 画面に出す名前 */
export const appName = info.productName;
/** コマンドの名前。設定のフォルダー（~/.pmxforge）、MCPサーバー、環境変数の名前もここから作る */
export const cliName = info.name;
/** Windowsがアプリを見分けるための名前 */
export const appId = info.appId;
export const version = info.version;
/** ソースと配布の場所（GitHub） */
export const repository = info.repository.url;
