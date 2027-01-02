import { expect, it } from 'vitest';

import { compileContexts, emptyPolicy } from './chatContext';

const option = (id: string, ...terms: string[]) => ({
  id,
  name: id,
  visibility: 'members',
  chatContext: { ...emptyPolicy(), terms },
});
it('uses only configured words and bounded phrases; repetition cannot break ties', () => {
  const classify = compileContexts([option('A garden', 'rose', 'wild rose'), option('Pets', 'cat')]);
  expect(classify('cathedral Fiir')).toMatchObject({ id: '' });
  expect(classify('A garden')).toMatchObject({ id: 'A garden' });
  expect(classify('Wild-ROSE!').winner?.hits).toEqual(['wild rose']);
  expect(classify('rose rose cat')).toMatchObject({ id: '', ambiguous: true });
  expect(classify('wild rose cat')).toMatchObject({ id: '', ambiguous: true });
});
it('uses only explicit fallback and ignores disabled rules', () => {
  const f = option('Elsewhere', 'cat');
  f.chatContext = { enabled: false, fallback: true, terms: ['cat'] };
  const classify = compileContexts([f, option('Plants', 'café')]);
  expect(classify('cat')).toMatchObject({ id: f.id, winner: null });
  expect(classify('CAFE\u0301').id).toBe('Plants');
});
