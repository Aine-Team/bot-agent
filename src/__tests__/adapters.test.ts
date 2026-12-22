import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdapter, adapterSupports } from '../index';
import { ZapoAdapter, resolvePluginPath, validatePluginFilename } from '../adapters/zapo';
import { WabotAqAdapter } from '../adapters/wabotAq';
import { normalizeMessage, normalizePhone, normalizeThread, safeJson } from '../adapters/normalize';
import type { EngineContext } from '../adapters/types';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'bd-agent-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function fakeContext(overrides: Partial<EngineContext> = {}): EngineContext {
  return { conn: null, pluginManager: null, db: null, ...overrides };
}

describe('normalize', () => {
  it('normalizes a thread row', () => {
    expect(normalizeThread({ jid: '1203@g.us', unread_count: '3', lastMessage: { text: 'hi', from_me: 1, timestamp_ms: 10 } })).toEqual({
      jid: '1203@g.us', name: '1203@g.us', isGroup: true, unreadCount: 3,
      lastMessage: { text: 'hi', fromMe: true, timestampMs: 10 },
    });
  });
  it('normalizes a message row', () => {
    expect(normalizeMessage({ message_id: 'ABC', thread_jid: '1@s.whatsapp.net', participant_jid: '2@s.whatsapp.net', from_me: 0, timestamp_ms: 5, text: 'yo', mediaType: 'image', mimetype: 'image/jpeg' })).toMatchObject({
      id: 'ABC', threadJid: '1@s.whatsapp.net', senderJid: '2@s.whatsapp.net', fromMe: false, timestampMs: 5, text: 'yo', mediaType: 'image', mimetype: 'image/jpeg',
    });
  });
  it('normalizes phone numbers and rejects junk', () => {
    expect(normalizePhone('+62 812-3456-7890@s.whatsapp.net')).toBe('6281234567890');
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
  it('parses JSON safely', () => {
    expect(safeJson('{"a":1}')).toEqual({ a: 1 });
    expect(safeJson('{oops')).toBeNull();
    expect(safeJson({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('plugin filename validation', () => {
  it.each(['../../evil.js', '/etc/passwd.js', 'nested/plugin.js', 'shell.sh', 'x.ts', '.hidden.js', 'a\0b.js'])('rejects %s', (name) => {
    expect(() => validatePluginFilename(name)).toThrow('invalid_plugin_filename');
  });
  it.each(['menu.js', 'group-tools.mjs', 'legacy_plugin.cjs'])('accepts %s', (name) => {
    expect(validatePluginFilename(name)).toBe(name);
  });
  it('keeps resolved paths inside the plugin root', () => {
    expect(resolvePluginPath('/bot/src/plugins', 'ok.js')).toBe('/bot/src/plugins/ok.js');
    expect(() => resolvePluginPath('/bot/src/plugins', '../escape.js')).toThrow();
  });
});

describe('ZapoAdapter', () => {
  it('declares full capabilities only on the zapo adapter', () => {
    const adapter = new ZapoAdapter({ getContext: () => fakeContext() });
    expect(adapterSupports(adapter, 'jadibot.qr')).toBe(true);
    expect(adapterSupports(adapter, 'plugins.upload')).toBe(true);
  });

  it('reports status from the active client', async () => {
    const adapter = new ZapoAdapter({ getContext: () => fakeContext({ conn: { _botJid: '6281:2@s.whatsapp.net', _botName: 'Aine', getState: () => ({ connected: true, status: 'open' }) } }) });
    await expect(adapter.getStatusPayload()).resolves.toMatchObject({ connected: true, state: 'open', phoneNumber: '6281', pushName: 'Aine' });
  });

  it('writes only whitelisted settings fields', async () => {
    const updated: any[] = [];
    const db = { settings: { ensure: async () => ({}), update: async (id: string, patch: any) => { updated.push([id, patch]); } } };
    const adapter = new ZapoAdapter({ getContext: () => fakeContext({ db }) });
    await expect(adapter.execute('settings.write', { scope: 'bot', values: { self: true } })).resolves.toMatchObject({ ok: true, id: 'bot', values: { self: true } });
    expect(updated).toEqual([['bot', { self: true }]]);
    await expect(adapter.execute('settings.write', { scope: 'bot', values: { arbitraryTable: true } as any })).rejects.toThrow('settings_field_not_allowed');
    await expect(adapter.execute('settings.write', { scope: 'bot', values: { self: 'yes' } as any })).rejects.toThrow('invalid_settings_value');
  });

  it('uploads a plugin atomically under the plugin root and reloads it', async () => {
    const root = join(dir, 'plugins');
    const loaded: string[] = [];
    const adapter = new ZapoAdapter({ getContext: () => fakeContext({ pluginManager: { pluginsDir: root, loadPlugin: async (path: string) => { loaded.push(path); return { name: 'x' }; } } }) });
    const result = await adapter.execute('plugins.upload', { filename: 'new-plugin.js', content: 'export default {}' });
    expect(result).toMatchObject({ filename: 'new-plugin.js', id: 'new-plugin.js', loaded: true });
    expect(await readFile(join(root, 'new-plugin.js'), 'utf8')).toBe('export default {}');
    expect((await stat(join(root, 'new-plugin.js'))).mode & 0o777).toBe(0o600);
    expect(loaded).toEqual([join(root, 'new-plugin.js')]);
  });

  it('rejects traversal and oversized plugin uploads', async () => {
    const adapter = new ZapoAdapter({ getContext: () => fakeContext({ pluginManager: { pluginsDir: join(dir, 'plugins') } }) });
    await expect(adapter.execute('plugins.upload', { filename: '../evil.js', content: 'x' })).rejects.toThrow('invalid_plugin_filename');
    await expect(adapter.execute('plugins.upload', { filename: 'big.js', content: 'x'.repeat(512 * 1024 + 1) })).rejects.toThrow('plugin_content_invalid_or_too_large');
  });

  it('sends chat messages through conn.message.send', async () => {
    const sent: any[] = [];
    const conn = { message: { send: async (...args: any[]) => { sent.push(args); return { id: 'MSG1' }; } } };
    const adapter = new ZapoAdapter({ getContext: () => fakeContext({ conn }) });
    await expect(adapter.execute('chats.send', { jid: '1@s.whatsapp.net', text: 'hello' })).resolves.toEqual({ id: 'MSG1' });
    await expect(adapter.execute('chats.send', { chatJid: '1@s.whatsapp.net', text: 'hello' })).resolves.toEqual({ id: 'MSG1' });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(['1@s.whatsapp.net', { text: 'hello' }, {}]);
  });

  it('returns unsupported_capability for media instead of pretending', async () => {
    const adapter = new ZapoAdapter({ getContext: () => fakeContext() });
    await expect(adapter.execute('chats.media', {})).rejects.toThrow(/unsupported_capability/);
  });

  it('reads mailbox threads from a temporary SQLite file', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = join(dir, 'state.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE mailbox_threads (session_id TEXT, jid TEXT, name TEXT, unread_count INTEGER, archived INTEGER, pinned INTEGER, PRIMARY KEY (session_id, jid));
      CREATE TABLE mailbox_messages (session_id TEXT, message_id TEXT, thread_jid TEXT, sender_jid TEXT, participant_jid TEXT, from_me INTEGER, timestamp_ms INTEGER, message_bytes BLOB, PRIMARY KEY (session_id, message_id));`);
    db.prepare('INSERT INTO mailbox_threads VALUES (?,?,?,?,?,?)').run('default', '1@g.us', 'Group One', 2, 0, 0);
    db.prepare('INSERT INTO mailbox_messages VALUES (?,?,?,?,?,?,?,?)').run('default', 'M1', '1@g.us', '2@s.whatsapp.net', null, 0, 100, new Uint8Array());
    db.close();
    const previous = process.env.SESSION_PATH;
    process.env.SESSION_PATH = file;
    try {
      const adapter = new ZapoAdapter({ getContext: () => fakeContext() });
      const threads: any = await adapter.execute('chats.threads', { limit: 10 });
      expect(threads).toEqual([expect.objectContaining({ jid: '1@g.us', name: 'Group One', isGroup: true, unreadCount: 2 })]);
      const messages: any = await adapter.execute('chats.messages', { chatJid: '1@g.us' });
      expect(messages).toEqual([expect.objectContaining({ id: 'M1', threadJid: '1@g.us', senderJid: '2@s.whatsapp.net' })]);
    } finally {
      if (previous === undefined) delete process.env.SESSION_PATH; else process.env.SESSION_PATH = previous;
    }
  });
});

describe('WabotAqAdapter', () => {
  it('does not declare capabilities it cannot serve', () => {
    const adapter = new WabotAqAdapter({ getContext: () => fakeContext() });
    expect(adapterSupports(adapter, 'chats.read')).toBe(true);
    expect(adapterSupports(adapter, 'jadibot.qr')).toBe(false);
    expect(adapterSupports(adapter, 'plugins.upload')).toBe(false);
    expect(adapterSupports(adapter, 'bot.logs')).toBe(false);
  });

  it('returns unsupported_capability rather than pretending for jadibot', async () => {
    const adapter = new WabotAqAdapter({ getContext: () => fakeContext() });
    await expect(adapter.execute('jadibot.list', {})).rejects.toThrow('unsupported_capability');
  });

  it('writes whitelisted settings to global db.data', async () => {
    let written = 0;
    const db = { data: { settings: {}, chats: {} }, write: async () => { written++; } };
    const adapter = new WabotAqAdapter({ getContext: () => fakeContext({ db }) });
    await adapter.execute('settings.write', { scope: 'bot', values: { anticall: false } });
    expect(db.data.settings).toEqual({ bot: { anticall: false } });
    expect(written).toBe(1);
    await expect(adapter.execute('settings.write', { scope: 'bot', values: { someTable: true } as any })).rejects.toThrow('settings_field_not_allowed');
  });

  it('writes settings to a JSON config file when db.data is absent', async () => {
    const previous = process.cwd();
    const configPath = join(dir, 'config.json');
    await writeFile(configPath, JSON.stringify({ bot: {} }));
    process.chdir(dir);
    try {
      const adapter = new WabotAqAdapter({ getContext: () => fakeContext() });
      await adapter.execute('settings.write', { scope: 'bot', values: { self: true } });
      expect(JSON.parse(await readFile(configPath, 'utf8')).bot).toEqual({ self: true });
    } finally {
      process.chdir(previous);
    }
  });
});

describe('createAdapter', () => {
  it('selects declared engines and rejects unknown ones', async () => {
    const deps = { getContext: () => fakeContext() };
    await expect(createAdapter('wabot-aq', deps)).resolves.toBeInstanceOf(WabotAqAdapter);
    await expect(createAdapter('zapo-js', deps)).resolves.toBeInstanceOf(ZapoAdapter);
    await expect(createAdapter('nonsense', deps)).rejects.toThrow(/Unsupported engine/);
  });
});
