import { reactive } from 'vue';

import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';

import { emptyPolicy } from '../lib/chatContext';
import ChatContextFields from './ChatContextFields.vue';

it('previews unsaved phrases and reports overlapping vocabulary', async () => {
  const policy = reactive(emptyPolicy());
  const ui = mount(ChatContextFields, {
    props: {
      modelValue: policy,
      forums: [
        {
          id: 'other',
          name: 'Trees',
          status: 'active',
          visibility: 'public',
          chatContext: { ...emptyPolicy(), terms: ['pear'] },
        },
      ] as unknown as import('../lib/apiClient').AdminForumDto[],
      name: 'Fruit',
      archived: false,
    },
  });
  await ui.get('textarea').setValue('Pear, fruit cake\npear');
  expect(policy.terms).toEqual(['pear', 'fruit cake']);
  expect(ui.text()).toContain('Shared terms with Trees');
  await ui.get('input[type=text]').setValue('pear');
  expect(ui.get('output').text()).toContain('Ambiguous');
  await ui.get('input[type=text]').setValue('Fruit-cake');
  expect(ui.get('output').text()).toContain('Suggested → Fruit');
});
