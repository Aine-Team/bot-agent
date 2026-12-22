import { describe, expect, it } from 'vitest';
import { agentRpcRequestSchema, commandCapability } from '../protocol';

describe('public agent protocol', () => {
  it('accepts supported RPC requests and applies default payloads', () => {
    expect(agentRpcRequestSchema.parse({ type: 'rpc', requestId: 'req-1', command: 'status' })).toEqual({
      type: 'rpc',
      requestId: 'req-1',
      command: 'status',
      payload: {},
    });
  });

  it('rejects commands outside the dashboard agent protocol', () => {
    expect(agentRpcRequestSchema.safeParse({ type: 'rpc', requestId: 'req-1', command: 'shell.exec' }).success).toBe(false);
  });

  it('maps commands to the capability required for authorization', () => {
    expect(commandCapability('jadibot.start')).toBe('jadibot.qr');
    expect(commandCapability('chats.messages')).toBe('chats.read');
  });
});
