/** 利用者（人間とAI）にそのまま見せるエラー。 */
export class UserError extends Error {
  override name = "UserError";
  readonly status: number;
  readonly code: string;
  readonly extra: Readonly<Record<string, unknown>>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** ファイル操作の失敗を、理由の分かる日本語にする。 */
export function toUserError(e: unknown, path?: string): UserError {
  if (e instanceof UserError) return e;
  const code = (e as NodeJS.ErrnoException | null)?.code;
  const at = path ? `: ${path}` : "";
  switch (code) {
    case "ENOENT": return new UserError(404, "not-found", `見つかりません${at}`);
    case "EACCES":
    case "EPERM":
    case "EROFS": return new UserError(403, "denied", `アクセスできません（権限がないか、他のアプリが使用中です）${at}`);
    case "EBUSY": return new UserError(423, "busy", `他のアプリが使用中です${at}`);
    case "EISDIR":
    case "ENOTDIR": return new UserError(400, "bad-path", `ファイルとフォルダーの指定が合っていません${at}`);
    case "ENOSPC": return new UserError(507, "no-space", "ディスクの空きがありません");
    default: return new UserError(500, "internal", e instanceof Error ? e.message : String(e));
  }
}
