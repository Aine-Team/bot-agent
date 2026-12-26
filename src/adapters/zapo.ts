import { resolve, relative, basename, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile, rename, rm, realpath } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { SETTINGS_FIELDS, normalizeMessage, normalizeThread, settingsSchema } from './normalize';
import type { AgentCommand, Capability } from '../protocol';
import type { AdapterDeps, EngineAdapter } from './types';

const MAX_PLUGIN_BYTES = 512 * 1024;

function parseLocalJadibotLimit(value: unknown) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 2147483647) throw new Error('invalid_agent_limit');
  return limit;
}

export function validatePluginFilename(name: unknown): string {
  if (
    typeof name !== 'string' ||
    name.length > 180 ||
    name !== basename(name) ||
    name.includes('..') ||
    !/^[-\w ]+\.(?:js|mjs|cjs)$/i.test(name)
  ) {
    throw new Error('invalid_plugin_filename');
  }
  return name;
}

export function resolvePluginPath(root: string, filename: unknown): string {
  const safe = validatePluginFilename(filename);
  const target = resolve(root, safe);
  if (isAbsolute(safe) || !target.startsWith(resolve(root) + '/')) throw new Error('invalid_plugin_filename');
  return target;
}

async function importCwd(path: string): Promise<any> {
  return import(pathToFileURL(resolve(process.cwd(), path)).href);
}

async function sqliteOpen(path: string): Promise<any> {
  if ((globalThis as any).Bun) {
    const specifier = 'bun:sqlite';
    const mod: any = await import(specifier);
    return new mod.Database(path, { readonly: true });
  }
  const mod: any = await import('node:sqlite');
  return new mod.DatabaseSync(path, { readOnly: true });
}

function decodeProto(bytes: any, proto: any) {
  if (!bytes || !proto?.Message?.decode) return { text: '', mediaType: null };
  try {
    const message = proto.Message.decode(new Uint8Array(bytes));
    let text = message.conversation || message.extendedTextMessage?.text || message.imageMessage?.caption || message.videoMessage?.caption || message.documentMessage?.caption || '';
    const mediaKey = Object.keys(message).find((key) => /^(image|video|audio|document|sticker)Message$/.test(key));
    const media: any = mediaKey ? message[mediaKey] : null;
    const context = message.extendedTextMessage?.contextInfo || media?.contextInfo;
    const quoted = context?.quotedMessage
      ? { participant: context.participant, text: context.quotedMessage.conversation || context.quotedMessage.extendedTextMessage?.text || '[Message]' }
      : null;
    if (!text && message.reactionMessage) text = message.reactionMessage.text || '';
    return {
      text,
      mediaType: mediaKey?.replace('Message', '') || (message.reactionMessage ? 'reaction' : null),
      mimetype: media?.mimetype ?? null,
      fileName: media?.fileName ?? null,
      quoted,
    };
  } catch {
    return { text: '[Encrypted or unparseable]', mediaType: null };
  }
}

function botSettingsId(conn: any): string {
  const key = conn?._clientKey;
  return key && key !== 'primary' ? String(key) : 'bot';
}

export class ZapoAdapter implements EngineAdapter {
  readonly engine = 'zapo-js';
  readonly capabilities: readonly Capability[] = [
    'bot.status', 'bot.metrics', 'bot.logs', 'chats.read', 'chats.send',
    'settings.read', 'settings.write', 'plugins.read', 'plugins.upload',
    'plugins.toggle', 'jadibot.qr', 'jadibot.pairing', 'jadibot.list',
    'jadibot.stop', 'group.join', 'usage.report',
  ];
  private deps: AdapterDeps;
  private listeners = new Set<(event: { event: string; payload: Record<string, unknown> }) => void>();
  private logs: string[] = [];
  private counts = { received: 0, sent: 0, processed: 0 };
  private stopHooks: Array<() => void> = [];
  private usageTimer?: NodeJS.Timeout;
  private originals?: { log: typeof console.log; error: typeof console.error; warn: typeof console.warn };
  private jadibotReservations = new Set<string>();
  private jadibotAliases = new Map<string, string>();

  constructor(deps: AdapterDeps, private readonly importModule: (path: string) => Promise<any> = importCwd) {
    this.deps = deps;
  }

  private localJadibotLimit() {
    if (this.deps.localJadibotLimit !== undefined) {
      return this.deps.localJadibotLimit === null ? null : parseLocalJadibotLimit(this.deps.localJadibotLimit);
    }
    const value = process.env.BD_AGENT_LIMIT;
    if (value === undefined || value === '') return null;
    return parseLocalJadibotLimit(value);
  }

  private emit(event: string, payload: Record<string, unknown>) {
    for (const fn of this.listeners) fn({ event, payload });
  }

  subscribe(listener: (event: { event: string; payload: Record<string, unknown> }) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async start(): Promise<void> {
    if (this.usageTimer) return;
    const client = this.deps.getContext().conn;
    const onMessage = (message: any) => {
      this.counts.received++;
      this.emit('message', {
        message: normalizeMessage({
          id: message?.key?.id,
          threadJid: message?.key?.remoteJid,
          senderJid: message?.key?.participant,
          fromMe: message?.key?.fromMe,
          timestampMs: Number(message?.timestampSeconds || 0) * 1000,
          text: message?.message?.conversation || message?.message?.extendedTextMessage?.text || '',
        }),
      });
    };
    if (client?.on) {
      client.on('message', onMessage);
      this.stopHooks.push(() => { client.off?.('message', onMessage) ?? client.removeListener?.('message', onMessage); });
    }
    if (client?.on) {
      const onSend = (event: any) => { this.counts.sent++; this.emit('message_sent', { chatJid: event?.to ?? null }); };
      client.on('message_send', onSend);
      this.stopHooks.push(() => { client.off?.('message_send', onSend) ?? client.removeListener?.('message_send', onSend); });
    }
    const previous = { log: console.log, warn: console.warn, error: console.error };
    this.originals = previous;
    for (const level of ['log', 'warn', 'error'] as const) {
      const original = previous[level];
      console[level] = ((...args: unknown[]) => {
        const line = args.map((x) => x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
        this.logs.push(`[${new Date().toISOString()}] ${level.toUpperCase()} ${line}`);
        if (this.logs.length > 500) this.logs.shift();
        original.apply(console, args as any);
      }) as any;
    }
    this.stopHooks.push(() => { if (this.originals) Object.assign(console, this.originals); });
    this.usageTimer = setInterval(() => {
      if (this.counts.received || this.counts.sent || this.counts.processed) {
        this.emit('usage', { ...this.counts, timestamp: Date.now() });
      }
    }, 30_000);
    this.usageTimer.unref?.();
  }

  dispose(): void {
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = undefined;
    for (const stop of this.stopHooks.splice(0)) {
      try { stop(); } catch { /* ignore */ }
    }
    this.listeners.clear();
  }

  async collectMetrics() {
    const start = Date.now();
    const usage = process.cpuUsage();
    await new Promise((r) => setTimeout(r, 20));
    const cpu = process.cpuUsage(usage);
    const elapsedMicros = (Date.now() - start) * 1000;
    return {
      pid: process.pid,
      uptimeSeconds: Math.floor(process.uptime()),
      cpuPercent: elapsedMicros > 0 ? Math.min(100, Math.round(((cpu.user + cpu.system) / elapsedMicros) * 1000) / 10) : 0,
      memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      timestamp: start,
    };
  }

  async getStatusPayload(): Promise<Record<string, unknown>> {
    const client = this.deps.getContext().conn;
    const state = client?.getState?.();
    const jid = client?._botJid || client?.user?.jid || client?.user?.id || client?.getCredentials?.()?.meJid || null;
    return {
      connected: Boolean(state?.connected ?? jid),
      state: state?.status || (jid ? 'open' : 'disconnected'),
      jid: jid || null,
      phoneNumber: jid ? String(jid).split('@')[0].split(':')[0] : null,
      pushName: client?._botName || client?.user?.name || null,
      uptimeSeconds: Math.floor(process.uptime()),
      pid: process.pid,
    };
  }

  async execute(command: AgentCommand, payload: Record<string, unknown>): Promise<unknown> {
    const { conn, pluginManager, db } = this.deps.getContext();
    switch (command) {
      case 'status': return this.getStatusPayload();
      case 'metrics': return this.collectMetrics();
      case 'logs':
        return { lines: this.logs.slice(-Math.max(1, Math.min(500, Number(payload.lines) || 200))) };
      case 'usage.drain': {
        const result = { ...this.counts };
        this.counts = { received: 0, sent: 0, processed: 0 };
        return result;
      }
      case 'chats.threads':
      case 'chats.messages':
        return this.readMailbox(command, payload);
      case 'chats.media':
        throw new Error('unsupported_capability: chats.media (media bytes are not stored in the mailbox SQLite)');
      case 'chats.send':
      case 'chats.reaction': {
        const jid = String(payload.chatJid || payload.jid || '');
        if (!jid) throw new Error('chatJid_required');
        const send = conn?.message?.send?.bind(conn.message) || conn?.sendMessage?.bind(conn);
        if (!send) throw new Error('unsupported_capability: chats.send');
        const mediaTypes = ['image', 'video', 'audio', 'document'];
        const mediaType = typeof payload.mediaType === 'string' && mediaTypes.includes(payload.mediaType) ? payload.mediaType : null;
        const mediaUrl = typeof payload.mediaUrl === 'string' && /^https?:\/\//i.test(payload.mediaUrl) ? payload.mediaUrl : null;
        const text = String(payload.text || '');
        const content = command === 'chats.reaction'
          ? { react: { text: String(payload.emoji || ''), key: { id: String(payload.messageId || ''), remoteJid: jid } } }
          : mediaType && mediaUrl
            ? { [mediaType]: { url: mediaUrl }, ...(text ? { caption: text } : {}) }
            : { text };
        const quote = payload.quoteId ? { key: { id: String(payload.quoteId), remoteJid: jid } } : undefined;
        const options = quote ? { quote } : {};
        const result = await send(jid, content, options);
        this.counts.sent++;
        this.emit('message_sent', { chatJid: jid });
        return result ?? { ok: true };
      }
      case 'settings.read': {
        const scope = payload.scope === 'chat' ? 'chat' : 'bot';
        const collection = scope === 'bot' ? db?.settings : db?.chats;
        const id = scope === 'bot' ? botSettingsId(conn) : String(payload.chatJid || payload.jid || '');
        if (scope === 'chat' && !id) throw new Error('chatJid_required');
        const values = (collection?.get ? await collection.get(id).catch(() => null) : null) || {};
        return settingsSchema(scope, values);
      }
      case 'settings.write':
        return this.writeSettings(db, conn, payload);
      case 'plugins.read': {
        const plugins = await pluginManager?.listAllPlugins?.() ?? pluginManager?.getPlugins?.() ?? [];
        return { plugins };
      }
      case 'plugins.toggle': {
        const key = String(payload.key || payload.id || '');
        if (!pluginManager?.setPluginEnabled) throw new Error('unsupported_capability: plugins.toggle');
        return pluginManager.setPluginEnabled(key, payload.enabled === true);
      }
      case 'plugins.upload':
        return this.uploadPlugin(pluginManager, payload);
      case 'group.join':
        return this.joinGroup(conn, db, payload);
      case 'jadibot.list':
        return this.jadibots();
      case 'jadibot.stop': {
        const manager = await this.importModule('src/utils/jadibotManager.js');
        const key = String(payload.sessionKey || payload.number || '');
        const digits = String(payload.number || '').replace(/\D/g, '');
        const candidates = [key, digits ? `jadibot:${digits}` : null, this.jadibotAliases.get(key)]
          .filter((candidate): candidate is string => Boolean(candidate));
        let stopped = false;
        for (const candidate of new Set(candidates)) {
          if (await manager.stopJadibotSession(candidate)) { stopped = true; break; }
        }
        if (stopped) this.jadibotReservations.delete(key);
        return stopped;
      }
      case 'jadibot.start': {
        const manager = await this.importModule('src/utils/jadibotManager.js');
        const limit = this.localJadibotLimit();
        const key = payload.mode === 'pairing' && payload.phone
          ? String(payload.sessionKey || String(payload.phone).replace(/\D/g, ''))
          : String(payload.sessionKey || `jadibot:qr-${randomBytes(4).toString('hex')}`);
        if (this.jadibotReservations.has(key)) throw Object.assign(new Error('Sesi jadibot ini sedang disiapkan.'), { code: 'jadibot_pending' });
        if (limit !== null && manager.listJadibots().filter((row: any) => !row.primary && row.connected).length + this.jadibotReservations.size >= limit) {
          throw Object.assign(new Error(`Batas jadibot lokal tercapai (${limit}).`), { code: 'agent_limit' });
        }
        this.jadibotReservations.add(key);
        const forward = (type: string, data: Record<string, unknown> = {}) => {
          const number = String(data.number || '').replace(/\D/g, '');
          if (type === 'open' && number) {
            const actualKey = `jadibot:${number}`;
            if (actualKey !== key) this.jadibotAliases.set(actualKey, key);
          }
          if (type === 'open' || type === 'failed' || type === 'stopped' || type === 'timeout' || type === 'duplicate') {
            this.jadibotReservations.delete(key);
          }
          this.emit('jadibot', { ...data, sessionKey: key, type });
        };
        const callbacks = {
          onPairingCode: (code: string) => forward('pairing', { code }),
          onPairingError: (reason: unknown) => forward('failed', { reason: String(reason) }),
          onPairingTimeout: () => forward('timeout', { reason: 'timeout' }),
          onLogout: (_number: string, reason?: unknown) => forward('stopped', { reason: String(reason || '') }),
          onOpen: (number: string, jid: string) => forward('open', { number, jid }),
        };
        if (payload.mode === 'pairing') {
          if (!payload.phone) throw new Error('phone_required');
          let result;
          try { result = await manager.startJadibot(payload.phone, payload.ownerJid || '', pluginManager, callbacks); }
          catch (error) { this.jadibotReservations.delete(key); throw error; }
          return { sessionKey: key, number: result.number || String(payload.phone), status: result.client?.getState?.()?.connected ? 'connected' : 'pairing' };
        }
        try {
          await manager.startJadibotQr(key, payload.ownerJid || '', pluginManager, {
            ...callbacks,
            onQr: (_sessionKey: string, qr: string) => forward('qr', { qr }),
          });
        } catch (error) { this.jadibotReservations.delete(key); throw error; }
        return { sessionKey: key, status: 'pairing' };
      }
      default:
        throw new Error(`unsupported_command:${command}`);
    }
  }

  private async joinGroup(conn: any, db: any, payload: Record<string, unknown>) {
    const code = typeof payload.inviteCode === 'string' ? payload.inviteCode.trim() : '';
    if (!/^[A-Za-z0-9]{20,24}$/.test(code)) throw new Error('invalid_invite_code');
    const group = conn?.group;
    if (!group) throw new Error('unsupported_capability: group.join');

    let inviteInfo: any = null;
    if (typeof group.queryGroupInviteInfo === 'function') {
      try {
        inviteInfo = await group.queryGroupInviteInfo(code);
      } catch (error) {
        throw new Error(`group_invite_invalid: ${(error as Error)?.message || error}`);
      }
    }

    let result: any;
    let pending = false;
    if (typeof group.joinGroupViaLink === 'function') {
      result = await group.joinGroupViaLink(code);
      pending = result?.status === 'pending';
    } else if (typeof group.joinGroupViaInvite === 'function') {
      try {
        result = await group.joinGroupViaInvite(code);
      } catch (error) {
        if (/expected <group> node/i.test((error as Error)?.message || '') && inviteInfo?.jid) {
          result = inviteInfo;
          pending = true;
        } else {
          throw error;
        }
      }
    } else {
      throw new Error('unsupported_capability: group.join');
    }

    const groupJid = result?.groupJid || result?.jid || (typeof result === 'string' ? result : null);
    if (!groupJid) throw new Error('group_join_failed');
    const days = Number(payload.durationDays);
    if (Number.isInteger(days) && days >= 1 && days <= 365 && db?.chats?.ensure && db?.chats?.update) {
      try {
        await db.chats.ensure(groupJid, { jid: groupJid, isBanned: false });
        if (pending) await db.chats.update(groupJid, { pendingRentalDays: days });
        else await db.chats.update(groupJid, { expired: Date.now() + days * 86_400_000, isBanned: false, pendingRentalDays: 0 });
      } catch {
        // Joining succeeded; the bot-specific rental metadata is best-effort.
      }
    }
    return {
      status: pending ? 'pending' : 'joined',
      groupJid: String(groupJid),
      groupName: inviteInfo?.subject || null,
    };
  }

  private async writeSettings(db: any, conn: any, payload: Record<string, unknown>) {
    const scope = payload.scope === 'chat' ? 'chat' : payload.scope === 'bot' ? 'bot' : null;
    const values = payload.values;
    if (!scope || !values || typeof values !== 'object' || Array.isArray(values)) throw new Error('invalid_settings_payload');
    const allowed = SETTINGS_FIELDS[scope];
    const patch: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
      if (!allowed[key]) throw new Error(`settings_field_not_allowed:${key}`);
      if (typeof value !== 'boolean') throw new Error(`invalid_settings_value:${key}`);
      patch[key] = value;
    }
    const collection = scope === 'bot' ? db?.settings : db?.chats;
    if (!collection?.update || !collection?.ensure) throw new Error('unsupported_capability: settings.write');
    const id = scope === 'bot' ? botSettingsId(conn) : String(payload.chatJid || payload.jid || '');
    if (!id) throw new Error('chatJid_required');
    await collection.ensure(id, {});
    await collection.update(id, patch);
    return { ok: true, scope, id, values: patch };
  }

  private async uploadPlugin(manager: any, payload: Record<string, unknown>) {
    const filename = validatePluginFilename(payload.filename);
    const content = payload.content;
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_PLUGIN_BYTES) throw new Error('plugin_content_invalid_or_too_large');
    const root = manager?.pluginsDir || this.deps.pluginRoot || resolve(process.cwd(), 'src/plugins');
    const target = resolvePluginPath(root, filename);
    await mkdir(root, { recursive: true });
    const canonicalRoot = await realpath(root);
    if (!target.startsWith(canonicalRoot + '/')) throw new Error('invalid_plugin_filename');
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    const id = relative(root, target);
    const loaded = manager?.loadPlugin ? await manager.loadPlugin(target, true) : null;
    return { filename, id, loaded: Boolean(loaded) };
  }

  private async readMailbox(command: 'chats.threads' | 'chats.messages', payload: Record<string, unknown>) {
    const configured = process.env.SESSION_PATH || 'sessions/default/state.sqlite';
    const path = resolve(process.cwd(), configured);
    let database: any;
    try {
      database = await sqliteOpen(path);
    } catch {
      throw new Error('unsupported_capability: chats.read (mailbox SQLite unavailable)');
    }
    try {
      const session = String(process.env.SESSION_ID || 'default');
      if (command === 'chats.threads') {
        const limit = Math.max(1, Math.min(100, Number(payload.limit) || 50));
        const offset = Math.max(0, Number(payload.offset) || 0);
        const rows = database.prepare(
          `SELECT t.jid, t.name, t.unread_count,
             (SELECT m.timestamp_ms FROM mailbox_messages m WHERE m.session_id = t.session_id AND m.thread_jid = t.jid ORDER BY m.timestamp_ms DESC LIMIT 1) timestamp_ms,
             (SELECT m.message_bytes FROM mailbox_messages m WHERE m.session_id = t.session_id AND m.thread_jid = t.jid ORDER BY m.timestamp_ms DESC LIMIT 1) message_bytes,
             (SELECT m.from_me FROM mailbox_messages m WHERE m.session_id = t.session_id AND m.thread_jid = t.jid ORDER BY m.timestamp_ms DESC LIMIT 1) from_me
           FROM mailbox_threads t WHERE t.session_id = ? ORDER BY timestamp_ms DESC LIMIT ? OFFSET ?`,
        ).all(session, limit, offset);
        const proto = await this.proto();
        return rows.map((row: any) => {
          const decoded = decodeProto(row.message_bytes, proto);
          return normalizeThread({ ...row, lastMessage: { text: decoded.text, fromMe: Boolean(row.from_me), timestampMs: row.timestamp_ms } });
        });
      }
      const jid = String(payload.chatJid || payload.jid || '');
      if (!jid) throw new Error('chatJid_required');
      const limit = Math.max(1, Math.min(100, Number(payload.limit) || 40));
      const before = Number(payload.before) || Number.MAX_SAFE_INTEGER;
      const rows = database.prepare(
        'SELECT message_id, thread_jid, sender_jid, participant_jid, from_me, timestamp_ms, message_bytes FROM mailbox_messages WHERE session_id = ? AND thread_jid = ? AND timestamp_ms < ? ORDER BY timestamp_ms DESC LIMIT ?',
      ).all(session, jid, before, limit).reverse();
      const proto = await this.proto();
      return rows.map((row: any) => normalizeMessage({
        id: row.message_id,
        threadJid: row.thread_jid,
        senderJid: row.participant_jid || row.sender_jid,
        fromMe: Boolean(row.from_me),
        timestampMs: row.timestamp_ms,
        ...decodeProto(row.message_bytes, proto),
      }));
    } finally {
      database.close?.();
    }
  }

  private async proto() {
    try {
      const specifier = 'zapo-js';
      const mod: any = await import(specifier);
      return mod.proto || mod.default?.proto;
    } catch {
      return null;
    }
  }

  private async jadibots() {
    try {
      const manager = await this.importModule('src/utils/jadibotManager.js');
      return manager.listJadibots().map(({ client, ...row }: any) => ({
        ...row,
        sessionKey: this.jadibotAliases.get(String(row.sessionKey)) || row.sessionKey,
        connected: Boolean(row.connected),
      }));
    } catch (error) {
      throw new Error(`unsupported_capability: jadibot.list (${(error as Error).message})`);
    }
  }
}

export function createZapoAdapter(deps: AdapterDeps): ZapoAdapter {
  return new ZapoAdapter(deps);
}
