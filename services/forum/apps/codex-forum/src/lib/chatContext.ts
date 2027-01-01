import type { ForumDto } from './apiClient';

const words = (input: string) => input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const rules: [RegExp, string[]][] = [
  [/zeta directive/i, ['fiir', 'kuutar', 'lekis kojfo', 'remington']],
  [/^monika$/i, ['agentd', 'memstore', 'pi-subagents']],
  [/shadowsea/i, ['nixos', 'stanza', 'orchard']],
];

export function suggestContext(draft: string, forums: ForumDto[]): string {
  const phrase = ` ${words(draft).join(' ')} `;
  const weighted = forums
    .map((forum) => {
      const name = forum.name.trim().toLowerCase();
      const terms = rules.filter(([pattern]) => pattern.test(name)).flatMap(([, terms]) => terms);
      if (!['general', 'chat', 'monika'].includes(name) && name.length > 3) terms.push(name);
      return {
        id: forum.id,
        score: terms.reduce(
          (score, term) => score + (phrase.includes(` ${words(term).join(' ')} `) ? words(term).length : 0),
          0
        ),
      };
    })
    .sort((a, b) => b.score - a.score);
  const best = weighted[0];
  if (best && best.score > (weighted[1]?.score ?? 0)) return best.id;
  return forums.find((f) => /^general$/i.test(f.name))?.id ?? forums.find((f) => /^chat$/i.test(f.name))?.id ?? '';
}
