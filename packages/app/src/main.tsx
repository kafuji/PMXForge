import { createRoot } from "react-dom/client";
import { applyDisplay, attempt, findAi, startConnection } from "./editor.ts";
import { loadPlugins } from "./plugins.ts";
import { loadSkills } from "./skills.ts";
import { desktop, initialPath } from "./server.ts";
import { resetSettings } from "./settings.ts";
import { App } from "./ui/app.tsx";
import "./styles.css";

if (desktop) document.documentElement.classList.add("desktop");
applyDisplay();
createRoot(document.getElementById("root")!, {
  onUncaughtError(error) {
    console.error(error);
    const webgl = String(error).includes("WebGL");
    const text = Object.assign(document.createElement("p"), {
      textContent: webgl ? "3D表示（WebGL）を始められませんでした。グラフィックドライバーを更新してから、もう一度開いてください。" : `画面でエラーが起きました。\n${error}`,
    });
    const button = (label: string, run: () => unknown) => {
      const b = Object.assign(document.createElement("button"), { textContent: label });
      b.addEventListener("click", () => { void Promise.resolve(run()).finally(() => location.reload()); });
      return b;
    };
    const page = Object.assign(document.createElement("div"), { className: "fatal" });
    page.append(text, button("開き直す", () => {}), ...(webgl ? [] : [button("設定を初期化して開き直す", resetSettings)]));
    document.body.replaceChildren(page);
  },
}).render(<App />);
const initial = initialPath();
// 画面ができるのを待たずに、指定のモデルを読み始める
startConnection(initial);
// 最初の表示に要らないものは、手が空いてから調べる
requestIdleCallback(() => { attempt(findAi); attempt(loadPlugins); attempt(loadSkills); }, { timeout: 1000 });
