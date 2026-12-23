/**
 * Windows用の配布物（インストーラーと zip）の設定。名前、版、置き場所は package.json から作る。
 * 項目の説明: https://www.electron.build/v26/docs/configuration
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { name, productName, appId, repository } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));
const [owner, repo] = new URL(repository.url).pathname.replace(/\.git$/, "").split("/").slice(1);

export default {
  appId, productName,
  directories: { app: "dist/desktop", output: "dist/release" },
  artifactName: `${name}-\${version}-\${arch}.\${ext}`,
  electronLanguages: ["ja", "en-US"],
  // 中身は build.mjs で1つにまとめてあるので、node_modules は入れない
  beforeBuild: () => false,
  publish: { provider: "github", owner, repo },
  win: { target: [{ target: "nsis", arch: "x64" }, { target: "zip", arch: "x64" }], icon: "packages/desktop/icon.ico" },
  nsis: { artifactName: `${name}-setup-\${version}.\${ext}`, include: "packages/desktop/installer.nsh", packElevateHelper: false },
  // コマンドとAIの連携は、アプリを Node.js の代わりにして動くので、runAsNode だけは残す
  electronFuses: {
    runAsNode: true, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
    grantFileProtocolExtraPrivileges: false, onlyLoadAppFromAsar: true,
  },
  /** コマンドとしても使えるようにする */
  afterPack: ({ appOutDir }) => writeFileSync(join(appOutDir, `${name}.cmd`),
    `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0${productName}.exe" "%~dp0resources\\app.asar\\${name}.mjs" %*\r\n`),
};
