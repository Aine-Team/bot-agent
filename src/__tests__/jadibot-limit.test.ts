import { afterEach, expect, it } from 'vitest';
import { ZapoAdapter } from '../adapters/zapo';

afterEach(() => { delete process.env.BD_AGENT_LIMIT; });

it('uses an explicit adapter limit from config instead of the environment', async () => {
  process.env.BD_AGENT_LIMIT = '5';
  let starts = 0;
  const manager = { listJadibots: () => [{ number: '628123456789', connected: true }], startJadibotQr: async () => { starts++; return {}; }, startJadibot: async () => { starts++; return {}; } };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }), localJadibotLimit: 1 }, async () => manager);
  await expect(adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-config-limit' })).rejects.toMatchObject({ code: 'agent_limit' });
  expect(starts).toBe(0);
});

it('rejects new jadibot sessions when the optional local limit is full', async () => {
  process.env.BD_AGENT_LIMIT = '1';
  let starts = 0;
  const manager = { listJadibots: () => [{ number: '628123456789', connected: true }], startJadibotQr: async () => { starts++; return {}; }, startJadibot: async () => { starts++; return {}; } };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }) }, async () => manager);
  await expect(adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-test' })).rejects.toMatchObject({ code: 'agent_limit' });
  expect(starts).toBe(0);
});

it('reserves and releases the last local slot across parallel starts', async () => {
  process.env.BD_AGENT_LIMIT = '1';
  let finish!: (value: unknown) => void;
  const manager = { listJadibots: () => [], startJadibotQr: () => new Promise(resolve => { finish = resolve; }), startJadibot: async () => ({ client: {} }) };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }) }, async () => manager);
  const first = adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-one' });
  await Promise.resolve();
  await expect(adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-two' })).rejects.toMatchObject({ code: 'agent_limit' });
  finish({});
  await expect(first).resolves.toMatchObject({ sessionKey: 'jadibot:qr-one' });
});

it('keeps the dashboard session key when BaseBaru rekeys an opened QR session', async () => {
  const stopped: string[] = [];
  const manager = {
    listJadibots: () => [{ number: '628123456789', sessionKey: 'jadibot:628123456789', connected: true }],
    startJadibotQr: async (_key: string, _owner: string, _plugins: unknown, deps: any) => { deps.onOpen('628123456789', '628123456789@s.whatsapp.net'); return {}; },
    stopJadibotSession: async (key: string) => { stopped.push(key); return key === 'jadibot:628123456789'; },
  };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }) }, async () => manager);
  const events: any[] = [];
  adapter.subscribe((event) => events.push(event));
  await adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-abcd' });
  expect(events.filter((e) => e.payload.type === 'open').map((e) => e.payload.sessionKey)).toEqual(['jadibot:qr-abcd']);
  await expect(adapter.execute('jadibot.stop', { sessionKey: 'jadibot:qr-abcd', number: '628123456789' })).resolves.toBe(true);
  expect(stopped).toContain('jadibot:628123456789');
  await expect(adapter.execute('jadibot.list', {})).resolves.toEqual([
    { number: '628123456789', sessionKey: 'jadibot:qr-abcd', connected: true },
  ]);
});

it('releases the local reservation when a pending session is stopped', async () => {
  process.env.BD_AGENT_LIMIT = '1';
  const manager = {
    listJadibots: () => [],
    startJadibotQr: () => new Promise(() => {}),
    stopJadibotSession: async () => true,
  };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }) }, async () => manager);
  void adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-held' });
  await Promise.resolve();
  await expect(adapter.execute('jadibot.stop', { sessionKey: 'jadibot:qr-held' })).resolves.toBe(true);
  manager.startJadibotQr = async () => ({});
  await expect(adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-next' })).resolves.toMatchObject({ sessionKey: 'jadibot:qr-next' });
});

it('returns the exact session key used by the in-process manager', async () => {
  const seen: string[] = [];
  const manager = { listJadibots: () => [], startJadibotQr: async (key: string) => { seen.push(key); return {}; }, startJadibot: async () => ({ client: {} }) };
  const adapter = new ZapoAdapter({ getContext: () => ({ conn: null, pluginManager: {}, db: null }) }, async () => manager);
  await expect(adapter.execute('jadibot.start', { mode: 'qr', sessionKey: 'jadibot:qr-same' })).resolves.toMatchObject({ sessionKey: 'jadibot:qr-same' });
  expect(seen).toEqual(['jadibot:qr-same']);
});
