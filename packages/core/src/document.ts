import { applyCommands } from "./commands.ts";
import type { Command } from "./commands.ts";
import type { PmxModel } from "./model.ts";
import { joinCommands } from "./script.ts";

export type Author = "user" | "ai";

export interface HistoryEntry {
  readonly label: string;
  readonly author: Author;
  readonly commands: readonly Command[];
  readonly before: PmxModel;
  readonly after: PmxModel;
}

/** 開いているモデル1つと、その編集履歴。人間とAIの編集は同じ履歴に並ぶ。 */
export class PmxDocument {
  private current: PmxModel;
  private saved: PmxModel | null;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private mergeKey: string | null = null;
  /** まとめ始める前のやり直し履歴。取り消したときに戻す */
  private keptRedo: HistoryEntry[] = [];
  private readonly listeners = new Set<() => void>();

  /** saved は、ファイルに入っているモデル。控えから復元したときなど、まだ保存していなければ null */
  constructor(model: PmxModel, saved: PmxModel | null = model) {
    this.current = model;
    this.saved = saved;
  }

  get model(): PmxModel { return this.current; }
  get dirty(): boolean { return this.current !== this.saved; }
  get history(): readonly HistoryEntry[] { return this.undoStack; }
  get future(): readonly HistoryEntry[] { return this.redoStack; }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private notify(): void { for (const l of this.listeners) l(); }

  /** mergeKey が直前の編集と同じなら1つの履歴にまとめる（スライダーのドラッグなど）。 */
  apply(commands: readonly Command[], options: { label: string; author?: Author; mergeKey?: string }): void {
    const before = this.current;
    const after = applyCommands(before, commands);
    const author = options.author ?? "user";
    const last = this.undoStack.at(-1);
    if (options.mergeKey !== undefined && options.mergeKey === this.mergeKey && last) {
      this.undoStack[this.undoStack.length - 1] = { ...last, commands: joinCommands(last.commands, commands, last.before, after), after };
    } else {
      this.undoStack.push({ label: options.label, author, commands, before, after });
      this.keptRedo = this.redoStack;
    }
    this.mergeKey = options.mergeKey ?? null;
    this.redoStack = [];
    this.current = after;
    this.notify();
  }

  /** ドラッグの終わりなど、次の編集を別の履歴にしたいときに呼ぶ。 */
  endMerge(): void { this.mergeKey = null; }

  /** まとめている途中の編集を、履歴に残さず取り消す。 */
  cancelMerge(): void {
    const entry = this.mergeKey === null ? undefined : this.undoStack.pop();
    this.mergeKey = null;
    if (!entry) return;
    this.current = entry.before;
    this.redoStack = this.keptRedo;
    this.notify();
  }

  undo(): HistoryEntry | null { return this.step(this.undoStack, this.redoStack, "before"); }
  redo(): HistoryEntry | null { return this.step(this.redoStack, this.undoStack, "after"); }

  private step(from: HistoryEntry[], to: HistoryEntry[], side: "before" | "after"): HistoryEntry | null {
    const entry = from.pop();
    if (!entry) return null;
    to.push(entry);
    this.current = entry[side];
    this.mergeKey = null;
    this.notify();
    return entry;
  }

  /** 保存したモデルを渡す。保存中に編集が進んでいれば、未保存のままになる。null は、途中で失敗して、どのモデルとも言えないとき。 */
  markSaved(model: PmxModel | null = this.current): void {
    this.saved = model;
    this.mergeKey = null;
    this.notify();
  }
}
