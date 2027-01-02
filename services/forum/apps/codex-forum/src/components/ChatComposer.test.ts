import { reactive, ref } from 'vue';

import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { emptyPolicy } from '../lib/chatContext';
import ChatComposer from './ChatComposer.vue';

const { loadState } = vi.hoisted(() => ({ loadState: vi.fn() }));
vi.mock('../composables/useForumState', () => ({ useForumState: loadState }));

const models = [
  { id: 'site', label: 'Forum default' },
  { id: 'other', label: 'Alternate' },
  { id: 'plain', label: 'No thinking' },
];

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  loadState.mockReturnValue({
    modelCatalog: ref({ items: models }),
    defaultModel: ref('site'),
    getModelInfo: (id: string) => models.find((item) => item.id === id),
    modelReasoningOptions: (id: string) =>
      id === 'site' ? ['low', 'medium', 'high', 'max'] : id === 'other' ? ['high'] : [],
  });
});

afterEach(() => vi.unstubAllGlobals());

function composer(
  session?: import('@irrigationreal/codex-forum-contracts').TemporaryChatResponse & {
    model: string;
    reasoning: string;
  },
  active = false
) {
  return mount(ChatComposer, {
    props: {
      draft: reactive({
        text: 'hello',
        manual: '',
        model: '',
        reasoning: undefined,
        file: undefined,
        upload: '',
        pending: undefined,
        review: false,
        locked: false,
      }),
      contexts: [
        { id: 'general', name: 'General', visibility: 'members', chatContext: { ...emptyPolicy(), fallback: true } },
      ],
      owner: 'member',
      fixed: session ? 'general' : '',
      ...(session ? { session } : {}),
      compact: false,
      busy: '',
      active,
    },
  });
}

function action(wrapper: ReturnType<typeof composer>, label: string) {
  const button = wrapper.findAll('button').find((button) => button.text() === label);
  if (!button) throw new Error('Missing button: ' + label);
  return button.trigger('click');
}

const modalButton = 'button.model';
const modelField = 'dialog label:first-of-type select';
const thinkingField = 'dialog label:nth-of-type(2) select';

describe('Chat model settings', () => {
  it('uses the forum catalogue default on create and ignores old implicit preferences', async () => {
    localStorage.setItem('chat-prefs:member', JSON.stringify({ model: 'other', thinking: 'high' }));
    const wrapper = composer();
    expect(wrapper.get(modalButton).text()).toBe('Forum default · Medium ▾');
    expect(wrapper.get(thinkingField).text()).not.toContain('Max');
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')).toEqual([[{ forumId: 'general', model: 'site', reasoning: 'medium' }]]);
  });

  it('changes thinking options with the model; persistence is explicit and clearable', async () => {
    const wrapper = composer();
    await wrapper.get(modelField).setValue('plain');
    expect(wrapper.get(modalButton).text()).toBe('No thinking ▾');
    expect(wrapper.get(thinkingField).attributes('disabled')).toBeDefined();
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')?.[0]).toEqual([{ forumId: 'general', model: 'plain', reasoning: undefined }]);
    expect(composer().get(modalButton).text()).toBe('Forum default · Medium ▾');
    await wrapper.get(modelField).setValue('other');
    await action(wrapper, 'Remember for new chats');
    expect(composer().get(modalButton).text()).toBe('Alternate · High ▾');
    await action(wrapper, 'Use site defaults');
    expect(composer().get(modalButton).text()).toBe('Forum default · Medium ▾');
  });

  it('shows the existing session and sends only deliberate overrides, never while steering', async () => {
    const session = { model: 'site', reasoning: 'high' };
    const wrapper = composer(session);
    expect(wrapper.get(modalButton).text()).toBe('Forum default · High ▾');
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')?.[0]).toEqual([{ forumId: 'general', model: '', reasoning: undefined }]);
    await wrapper.get(thinkingField).setValue('low');
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')?.[1]).toEqual([{ forumId: 'general', model: '', reasoning: 'low' }]);
    await wrapper.get(modelField).setValue('other');
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')?.[2]).toEqual([{ forumId: 'general', model: 'other', reasoning: 'high' }]);
    await wrapper.setProps({ active: true });
    await wrapper.trigger('submit');
    expect(wrapper.emitted('send')?.[3]).toEqual([{ forumId: 'general', model: '', reasoning: undefined }]);
  });
});
