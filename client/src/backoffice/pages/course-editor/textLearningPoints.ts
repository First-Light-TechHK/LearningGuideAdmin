/**
 * 正文里的一级标题（H1）和服务器盖在它身上的学习点编号（data-lp）。
 * 只用来在编辑器旁边列出标题；标题下有没有正文、标题是不是空的，由服务器的 completeness.issues 判断。
 */
export function parseTextLearningPoints(html: string): Array<{ heading: string; code: string | null }> {
  return [...html.matchAll(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi)].map((match) => ({
    heading: match[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim(),
    code: match[1].match(/\bdata-lp\s*=\s*"([^"]*)"/i)?.[1] ?? null,
  }));
}
