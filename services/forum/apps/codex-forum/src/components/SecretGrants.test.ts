import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../lib/apiClient';
import SecretGrants from './SecretGrants.vue';

vi.mock('../lib/apiClient', () => ({
  api: { secretGrants: vi.fn(), setSecretGrant: vi.fn(), revokeSecretGrant: vi.fn() },
}));

const at = '2026-11-01T00:00:00Z';
const secret = {
  id: 'mail-id',
  name: 'Mail',
  ownerIdentityId: 'admin-id',
  enabled: true,
  tags: [],
  expiresAt: null,
  createdAt: at,
  updatedAt: at,
};
const privateState = { available: true as const, items: [], secrets: [secret], history: [] };
const grant = { id: secret.id, alias: 'mail', description: 'Mailbox audit' };

beforeEach(() => vi.resetAllMocks());

describe('general runtime access controls', () => {
  it('grants and edits metadata independently of the credential value, and revokes after explicit confirmation', async () => {
    const list = vi.mocked(api.secretGrants);
    list.mockResolvedValue(privateState);
    vi.mocked(api.setSecretGrant).mockResolvedValue({ ok: true });
    vi.mocked(api.revokeSecretGrant).mockResolvedValue({ ok: true });
    const wrapper = mount(SecretGrants, { props: { revision: 0 } });
    await flushPromises();
    expect(wrapper.text()).toContain('Private');
    expect(wrapper.text()).toContain('obtain the plaintext value');
    await wrapper.get('.secret-list button').trigger('click');
    expect(wrapper.find('input[type="password"]').exists()).toBe(false);
    const [alias, description] = wrapper.findAll('form input');
    await alias!.setValue(grant.alias);
    await description!.setValue(grant.description);
    const grantedState = {
      ...privateState,
      items: [grant],
      history: [{ at, id: secret.id, operation: 'checkout' }],
    };
    list.mockResolvedValueOnce(grantedState);
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(api.setSecretGrant).toHaveBeenCalledWith(secret.id, { alias: 'mail', description: 'Mailbox audit' });
    expect(wrapper.text()).toContain('Recent checkouts (1)');
    expect(wrapper.text()).toContain('Mailbox audit');

    await wrapper.get('.secret-list button').trigger('click');
    const nextDescription = wrapper.findAll('form input')[1]!;
    expect((nextDescription.element as HTMLInputElement).value).toBe('Mailbox audit');
    await nextDescription.setValue('Changed usage');
    list.mockResolvedValueOnce({ ...grantedState, items: [{ ...grant, description: 'Changed usage' }] });
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(api.setSecretGrant).toHaveBeenLastCalledWith(secret.id, { alias: 'mail', description: 'Changed usage' });

    await wrapper.get('.secret-list button.vb-btn-danger').trigger('click');
    expect(api.revokeSecretGrant).not.toHaveBeenCalled();
    await wrapper.get('[role="dialog"] button.vb-btn-danger').trigger('click');
    await flushPromises();
    expect(api.revokeSecretGrant).toHaveBeenCalledWith(secret.id);
    expect(wrapper.text()).toContain('Private');
    wrapper.unmount();
  });

  it('shows legacy and unavailable states without presenting a failed read as private', async () => {
    const list = vi.mocked(api.secretGrants);
    list.mockResolvedValueOnce({ available: false }).mockRejectedValueOnce(new Error('broker details'));
    const wrapper = mount(SecretGrants, { props: { revision: 0 } });
    await flushPromises();
    expect(wrapper.text()).toContain('requires credentiald');
    expect(wrapper.find('form').exists()).toBe(false);
    await wrapper.get('header button').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load');
    expect(wrapper.text()).not.toContain('broker details');
    expect(wrapper.find('.secret-list').exists()).toBe(false);
    wrapper.unmount();
  });
});
