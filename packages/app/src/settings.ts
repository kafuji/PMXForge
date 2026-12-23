/** 画面の設定の読み書き。起動時に1度だけ読み、変わった項目だけを送る。 */
import { api, serverAvailable } from "./server.ts";

const values: Record<string, unknown> = serverAvailable ? await api("settings").then((r) => r.json()).catch(() => ({})) : {};

const kindOf = (v: unknown) => (Array.isArray(v) ? "array" : typeof v);
/** 保存した値。fallback と種類の違う、壊れた値は使わない。中身まで確かめるものは valid を渡す。 */
export function stored<T,>(key: string, fallback: T, valid: (value: T) => boolean = () => true): T {
  const value = values[key];
  if (value === undefined || (fallback !== null && kindOf(value) !== kindOf(fallback))) return fallback;
  return valid(value as T) ? value as T : fallback;
}

/** stored の valid に渡す、よく使う確かめ方 */
export const oneOf = <T,>(...list: readonly T[]) => (value: T): boolean => list.includes(value);
export const allText = (value: readonly unknown[]): boolean => value.every((v) => typeof v === "string");

let waiting: Record<string, unknown> | null = null, sending = false;
export function store(key: string, value: unknown): void {
  values[key] = value;
  if (!serverAvailable) return;
  waiting = { ...waiting, [key]: value };
  void send();
}
async function send(): Promise<void> {
  if (sending) return;
  sending = true;
  while (waiting) {
    const body = JSON.stringify(waiting);
    waiting = null;
    // 書けなくても作業は続けられる。次に変えたときにまた送る
    await api("settings", { method: "POST", body, keepalive: body.length < 60_000 }).catch(() => {});
  }
  sending = false;
}
export const resetSettings = (): Promise<unknown> => api("settings", { method: "DELETE" });
