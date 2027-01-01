import { describe, expect, it } from 'vitest';

import { suggestContext } from './chatContext';

import type { ForumDto } from './apiClient';

describe('working context', () => {
  const forums = ['General', 'Monika', 'The Zeta Directive', 'Shadowsea'].map(
    (name) => ({ id: name, name }) as ForumDto
  );
  it('ignores greetings, partial matches and tied scores', () => {
    for (const text of ['Monika, hi', 'fiirst', 'agentd and Fiir'])
      expect(suggestContext(text, forums)).toBe('General');
  });
  it('scores bounded aliases only for available forums', () => {
    expect(suggestContext('Can we revisit Kuutar?', forums)).toBe('The Zeta Directive');
    expect(suggestContext('agentd', forums.slice(2))).toBe('');
    expect(suggestContext('MEMSTORE!', forums)).toBe('Monika');
  });
});
