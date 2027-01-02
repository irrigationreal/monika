import type { ChatContextOption } from '@irrigationreal/codex-forum-contracts';

export type Policy = ChatContextOption['chatContext'];
export const emptyPolicy = (): Policy => ({ enabled: true, terms: [], fallback: false });
const words = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export const normalizeTerm = (text: string) => words(text).join(' ');

// Compile once per catalog. Longest phrase wins at a position; repetition
// cannot add weight or turn a shorter alias into independent evidence.
export function compileContexts(options: ChatContextOption[]) {
  const catalog = options
    .filter((f) => f.chatContext.enabled)
    .map((f) => {
      const terms = new Map<string, string[][]>();
      for (const term of new Set([f.name, ...f.chatContext.terms].map(normalizeTerm))) {
        if (!term) continue;
        const parts = term.split(' ');
        const first = parts[0]!;
        const bucket = terms.get(first) ?? [];
        bucket.push(parts);
        terms.set(first, bucket);
      }
      for (const bucket of terms.values()) bucket.sort((a, b) => b.length - a.length);
      return { f, terms };
    });
  const fallback = options.find((f) => f.chatContext.fallback)?.id ?? '';
  return (draft: string) => {
    const tokens = words(draft);
    const ranked = catalog
      .map(({ f, terms }) => {
        const hits = new Set<string>();
        let score = 0;
        for (let i = 0; i < tokens.length; i++) {
          const match = terms.get(tokens[i]!)?.find((parts) => parts.every((p, j) => tokens[i + j] === p));
          if (!match) continue;
          const key = match.join(' ');
          if (!hits.has(key)) {
            hits.add(key);
            score += match.length === 1 ? 2 : 3;
          }
          i += match.length - 1;
        }
        return { id: f.id, name: f.name, hits: [...hits], score };
      })
      .filter((r) => r.score)
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const winner = best && best.score - (ranked[1]?.score ?? 0) >= 2 ? best : null;
    return { ranked, winner, id: winner?.id ?? fallback, ambiguous: !!best && !winner };
  };
}
