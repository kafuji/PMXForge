const entities: Record<string, string> = { lt: "<", gt: ">", quot: "\"", "#39": "'", amp: "&" };

/** リリースの説明（GitHub からはHTMLで届く）を、文字だけにする */
export const plainNotes = (html: string): string => html
  .replace(/<li[^>]*>/g, "・").replace(/<[^>]+>/g, "")
  .replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) => entities[name])
  .replace(/\s*\n\s*/g, "\n").trim();
