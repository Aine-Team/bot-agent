import { describe, expect, it, vi } from 'vitest';
import { AgentBridge, agentNamespaceUrl } from '../bridge';
import { startBotAgent, stopBotAgent } from '../index';
import type { Capability } from '../protocol';
import type { EngineAdapter } from '../adapters/types';

class FakeSocket {
  handlers = new Map<string, Array<(...args: any[]) => void>>();
  messages: any[] = [];
  connected = false;
  on(event: string, handler: (...args: any[]) => void) {
    const list = this.handlers.get(event) || [];
    list.push(handler);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string, message: any) {
    if (event === 'agent:message') this.messages.push(message);
    return this;
  }
  trigger(event: string, message?: any) {
    for (const handler of this.handlers.get(event) || []) handler(message);
  }
  disconnect() {
    this.connected = false;
  }
}

function fakeAdapter(
  capabilities: Capability[] = ['bot.status'],
  execute: EngineAdapter['execute'] = async () => ({ ok: true }),
): EngineAdapter {
  return {
    engine: 'fake-engine',
    capabilities,
    execute,
    getStatusPayload: async () => ({ connected: true, state: 'open', jid: '6281@s.whatsapp.net', phoneNumber: '6281', pushName: 'Bot', uptimeSeconds: 1, pid: 1 }),
    subscribe: () => () => {},
    start: vi.fn(async () => {}),
    dispose: vi.fn(),
  };
}

const token = 'super-secret-token';

describe('AgentBridge', () => {
  it('never puts the agent token in the URL or query string', async () => {
    const socket = new FakeSocket();
    let passedUrl = '';
    let passedOptions: Record<string, any> = {};
    const bridge = new AgentBridge({
      botName: 'bot-one',
      dashboardUrl: 'https://dash.example/',
      token,
      adapter: fakeAdapter(),
      heartbeatMs: 0,
      metricsIntervalMs: 0,
      socketFactory: (url, options) => { passedUrl = url; passedOptions = options; return socket; },
    });
    await bridge.connect();
    expect(passedUrl).toBe('https://dash.example/agent');
    expect(passedUrl).not.toContain(token);
    expect(passedOptions.query).toBeUndefined();
    expect(passedOptions.extraHeaders).toBeUndefined();
    expect(passedOptions.transportOptions).toBeUndefined();
    expect(passedOptions.auth).toEqual({ token, botName: 'bot-one' });
    bridge.dispose();
  });

  it('accepts an asynchronous socket factory used by the default client loader', async () => {
    const socket = new FakeSocket();
    const bridge = new AgentBridge({
      botName: 'bot-one', dashboardUrl: 'http://dash', token, adapter: fakeAdapter(),
      heartbeatMs: 0, metricsIntervalMs: 0,
      socketFactory: async () => socket,
    });
    await expect(bridge.connect()).resolves.toBeUndefined();
    socket.trigger('connect');
    expect(socket.messages.find((message) => message.type === 'hello')).toBeDefined();
    bridge.dispose();
  });

  it('sends hello then answers server:rpc and forwards results', async () => {
    const socket = new FakeSocket();
    const execute = vi.fn(async () => ({ connected: true }));
    const bridge = new AgentBridge({
      botName: 'bot-one', dashboardUrl: 'http://dash', token, adapter: fakeAdapter(['bot.status'], execute),
      heartbeatMs: 0, metricsIntervalMs: 0, socketFactory: () => socket,
    });
    await bridge.connect();
    socket.trigger('connect');

    const hello = socket.messages.find((m) => m.type === 'hello');
    expect(hello).toMatchObject({ type: 'hello', botName: 'bot-one', engine: 'fake-engine', capabilities: ['bot.status'] });
    expect(JSON.stringify(hello)).not.toContain(token);

    await bridge.handleRpc({ type: 'rpc', requestId: 'rpc-1', command: 'status', payload: {} });
    expect(execute).toHaveBeenCalledWith('status', {}, expect.objectContaining({ botName: 'bot-one' }));
    expect(socket.messages.find((m) => m.type === 'rpc_result')).toMatchObject({ requestId: 'rpc-1', ok: true, data: { connected: true } });
    bridge.dispose();
  });

  it('rejects commands the adapter does not declare', async () => {
    const socket = new FakeSocket();
    const execute = vi.fn();
    const bridge = new AgentBridge({
      botName: 'bot-one', dashboardUrl: 'http://dash', token, adapter: fakeAdapter(['bot.status'], execute),
      heartbeatMs: 0, metricsIntervalMs: 0, socketFactory: () => socket,
    });
    await bridge.connect();
    socket.trigger('connect');
    await bridge.handleRpc({ type: 'rpc', requestId: 'rpc-2', command: 'chats.send', payload: { chatJid: 'x', text: 'hi' } });
    expect(execute).not.toHaveBeenCalled();
    expect(socket.messages.find((m) => m.type === 'rpc_result' && m.requestId === 'rpc-2')).toMatchObject({ requestId: 'rpc-2', ok: false, error: { code: 'unsupported_capability' } });
    bridge.dispose();
  });

  it('maps adapter capability errors to a clear error code', async () => {
    const socket = new FakeSocket();
    const bridge = new AgentBridge({
      botName: 'bot-one', dashboardUrl: 'http://dash', token,
      adapter: fakeAdapter(['bot.logs'], async () => { throw new Error('unsupported_capability: bot.logs'); }),
      heartbeatMs: 0, metricsIntervalMs: 0, socketFactory: () => socket,
    });
    await bridge.connect();
    socket.trigger('connect');
    await bridge.handleRpc({ type: 'rpc', requestId: 'rpc-3', command: 'logs', payload: {} });
    expect(socket.messages.find((m) => m.type === 'rpc_result' && m.requestId === 'rpc-3')).toMatchObject({ requestId: 'rpc-3', ok: false, error: { code: 'unsupported_capability' } });
    bridge.dispose();
  });

  it('builds the /agent namespace without duplicating it', () => {
    expect(agentNamespaceUrl('https://dash.example')).toBe('https://dash.example/agent');
    expect(agentNamespaceUrl('https://dash.example/agent/')).toBe('https://dash.example/agent');
  });
});

describe('startBotAgent singleton', () => {
  it('disposes the previous handle on reload and clears the global key', async () => {
    stopBotAgent();
    const first = fakeAdapter();
    const second = fakeAdapter();
    const handleA = await startBotAgent({ token, dashboardUrl: 'http://dash', botName: 'reload-bot', adapter: first, autoConnect: false });
    const handleB = await startBotAgent({ token, dashboardUrl: 'http://dash', botName: 'reload-bot', adapter: second, autoConnect: false });
    expect(handleA).not.toBe(handleB);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    stopBotAgent();
    expect(second.dispose).toHaveBeenCalledTimes(1);
  });

  it('requires a token', async () => {
    await expect(startBotAgent({ dashboardUrl: 'http://dash', adapter: fakeAdapter(), autoConnect: false })).rejects.toThrow(/token/i);
  });
});
