/** ブラウザで開いているときの、選んでもらう窓。ブラウザの確認画面には、ボタンが2つしかないため。 */
let cancelLast: (() => void) | null = null;

/** 押されたボタンの番号。Esc で消したときと、次の問いが来たときは cancel の番号 */
export function chooseInPage(message: string, buttons: readonly string[], cancel: number): Promise<number> {
  cancelLast?.();
  return new Promise((done) => {
    const box = document.createElement("dialog"), text = document.createElement("p"), footer = document.createElement("footer");
    let answer = cancel;
    box.className = "choice-dialog";
    text.textContent = message;
    footer.append(...buttons.map((label, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      if (i === 0) { button.className = "primary"; button.autofocus = true; }
      button.addEventListener("click", () => { answer = i; box.close(); });
      return button;
    }));
    box.append(text, footer);
    box.addEventListener("keydown", (e) => e.stopPropagation());
    box.addEventListener("close", () => { box.remove(); if (cancelLast === close) cancelLast = null; done(answer); }, { once: true });
    const close = cancelLast = () => box.close();
    // 窓の上にファイルを落としても、ブラウザがそのファイルに移らないように、受け口の中に置く
    (document.querySelector(".app") ?? document.body).append(box);
    box.showModal();
  });
}
