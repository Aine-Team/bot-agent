import { describe, expect, it, vi } from 'vitest';
import { ZapoAdapter } from '../adapters/zapo';

const context = (group: any) => ({ conn: { group }, pluginManager: {}, db: {} });

describe('Zapo group join', () => {
  it('validates invite code and reports a successful join', async () => {
    const queryGroupInviteInfo = vi.fn(async () => ({ jid: 'group@g.us', subject: 'Grup' }));
    const joinGroupViaLink = vi.fn(async () => ({ groupJid: 'group@g.us', status: 'joined' }));
    const adapter = new ZapoAdapter({ getContext: () => context({ queryGroupInviteInfo, joinGroupViaLink }) });

    await expect(adapter.execute('group.join', { inviteCode: 'Abc123456789012345678' })).resolves.toEqual({
      status: 'joined', groupJid: 'group@g.us', groupName: 'Grup',
    });
    expect(joinGroupViaLink).toHaveBeenCalledWith('Abc123456789012345678');
  });

  it('does not join when the invite cannot be validated', async () => {
    const joinGroupViaLink = vi.fn();
    const adapter = new ZapoAdapter({ getContext: () => context({ queryGroupInviteInfo: async () => { throw new Error('invalid'); }, joinGroupViaLink }) });

    await expect(adapter.execute('group.join', { inviteCode: 'Abc123456789012345678' })).rejects.toThrow('group_invite_invalid');
    expect(joinGroupViaLink).not.toHaveBeenCalled();
  });

  it('rejects malformed invite codes', async () => {
    const adapter = new ZapoAdapter({ getContext: () => context({}) });
    await expect(adapter.execute('group.join', { inviteCode: 'bad' })).rejects.toThrow('invalid_invite_code');
  });
});
