/** キーの名前。"ctrl+shift+z" "numpad1" のように書く。 */
const numpad: Record<string, string> = { Decimal: ".", Add: "+", Subtract: "-", Divide: "/", Multiply: "*" };
/** 押されたキーを、操作の一覧と同じ書き方に直す。 */
export function keyName(e: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  const pad = /^Numpad(.+)$/.exec(e.code)?.[1];
  let key = e.key.toLowerCase();
  if (pad && pad !== "Enter") key = `numpad${numpad[pad] ?? pad}`;
  // 日本語入力がオンのときなど、文字が届かなければキーの位置から決める
  else if (key === "process" || key === "unidentified" || e.altKey || e.ctrlKey || e.metaKey) key = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1].toLowerCase() ?? key;
  // 記号はShiftを含めて1つの文字として届く
  const symbol = key.length === 1 && !/[a-z0-9 ]/.test(key);
  return `${e.ctrlKey || e.metaKey ? "ctrl+" : ""}${e.altKey ? "alt+" : ""}${e.shiftKey && !symbol && !pad ? "shift+" : ""}${key}`;
}

/** 割り当てに使えるか。Escは取りやめる操作に使い、Shiftなどは単独では使えない */
export const isAssignable = (key: string) => !/^(?:escape|control|shift|alt|altgraph|meta|os|process|unidentified|dead|numlock|capslock|scrolllock|hankaku|zenkaku|kanjimode|convert|nonconvert|alphanumeric|hiragana|katakana|hiraganakatakana|romaji)$/.test(key.split(/\+(?=.)/).at(-1)!);
/** 文字の入力や、入力欄での編集に使うキーか */
export const isTypingKey = (key: string) => !/^(?:ctrl\+|alt\+|f\d)/.test(key) || /^ctrl\+(?:shift\+)?[acvxyz]$/.test(key);

const names: Record<string, string> = {
  " ": "Space", pageup: "PageUp", pagedown: "PageDown", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→",
};
export const showKey = (key: string) => key.split(/\+(?=.)/).map((k) => (k.startsWith("numpad") ? `テンキー${k.slice(6)}` : names[k] ?? (k.length > 1 && !/^f\d/.test(k) ? k[0].toUpperCase() + k.slice(1) : k.toUpperCase()))).join("+");
