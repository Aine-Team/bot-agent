import { readdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { SETTINGS_FIELDS, normalizeMessage, normalizeThread, settingsSchema } from './normalize';
import type { AgentCommand, Capability } from '../protocol';
import type { AdapterDeps, EngineAdapter } from './types';

function readJsonSettings(): any {
  const path = resolve(process.cwd(), process.env.WABOT_SETTINGS_PATH || 'config.json');
  try { return requireJson(path); } catch { return {}; }
}
function requireJson(path: string): any {
  // JSON is read synchronously from the configured bot-local settings file.
  return JSON.parse(readFileSync(path, 'utf8'));
}

export class WabotAqAdapter implements EngineAdapter {
  readonly engine = 'wabot-aq';
  readonly capabilities: readonly Capability[] = [
    'bot.status', 'bot.metrics', 'chats.read', 'chats.send', 'settings.read',
    'settings.write', 'plugins.read', 'plugins.toggle', 'usage.report',
  ];
  private deps: AdapterDeps;
  private listeners = new Set<(event: { event: string; payload: Record<string, unknown> }) => void>();
  private usage = { received: 0, sent: 0, processed: 0 };
  private attached?: (message: any) => void;

  constructor(deps: AdapterDeps) { this.deps = deps; }
  subscribe(listener: (event: { event: string; payload: Record<string, unknown> }) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(event: string, payload: Record<string, unknown>) { for (const fn of this.listeners) fn({ event, payload }); }

  async start(): Promise<void> {
    const conn = this.deps.getContext().conn;
    this.attached = (message: any) => {
      this.usage.received++;
      this.emit('message', { message: normalizeMessage({ id: message?.key?.id, threadJid: message?.key?.remoteJid, senderJid: message?.key?.participant, fromMe: message?.key?.fromMe, timestampMs: Number(message?.messageTimestamp || 0) * 1000, text: message?.message?.conversation || message?.message?.extendedTextMessage?.text || '' }) });
    };
    conn?.ev?.on?.('messages.upsert', this.attached);
  }
  dispose(): void { const conn = this.deps.getContext().conn; if (this.attached) conn?.ev?.off?.('messages.upsert', this.attached); this.attached = undefined; this.listeners.clear(); }
  async getStatusPayload(): Promise<Record<string, unknown>> {
    const conn = this.deps.getContext().conn; const jid = conn?.user?.id || conn?.user?.jid || null;
    return { connected: Boolean(conn?.ws?.isOpen || jid), state: conn?.connectionState || conn?.ws?.readyState || (jid ? 'open' : 'disconnected'), jid, phoneNumber: jid ? String(jid).split('@')[0].split(':')[0] : null, pushName: conn?.user?.name || conn?.user?.notify || null, uptimeSeconds: Math.floor(process.uptime()), pid: process.pid };
  }
  async collectMetrics() { const mem = process.memoryUsage(); return { pid: process.pid, uptimeSeconds: Math.floor(process.uptime()), cpuPercent: 0, memoryMb: Math.round(mem.rss / 1048576) }; }

  async execute(command: AgentCommand, payload: Record<string, unknown>): Promise<unknown> {
    const { conn, db, pluginManager } = this.deps.getContext();
    const plugins = pluginManager || (globalThis as any).plugins;
    switch (command) {
      case 'status': return this.getStatusPayload();
      case 'metrics': return this.collectMetrics();
      case 'logs': throw new Error('unsupported_capability: bot.logs');
      case 'usage.drain': { const result = { ...this.usage }; this.usage = { received: 0, sent: 0, processed: 0 }; return result; }
      case 'chats.threads': {
        const store = (globalThis as any).store;
        const rows = store?.chats?.all ? store.chats.all() : Object.values(store?.chats || {});
        return (rows as any[]).map((row) => normalizeThread({ jid: row.id || row.jid, name: row.name || row.subject, unreadCount: row.unreadCount, lastMessage: row.lastMessage }));
      }
      case 'chats.messages': {
        const jid = String(payload.chatJid || payload.jid || ''); if (!jid) throw new Error('chatJid_required');
        const store = (globalThis as any).store; const entry = store?.messages?.[jid]; const messages = Array.isArray(entry) ? entry : entry?.array;
        if (!Array.isArray(messages)) throw new Error('unsupported_capability: chats.read');
        return messages.slice(-Math.min(100, Number(payload.limit) || 40)).map((message: any) => normalizeMessage({ id: message.key?.id, threadJid: jid, senderJid: message.key?.participant || message.key?.remoteJid, fromMe: message.key?.fromMe, timestampMs: Number(message.messageTimestamp || 0) * 1000, text: message.message?.conversation || message.message?.extendedTextMessage?.text || '' }));
      }
      case 'chats.media': throw new Error('unsupported_capability: chats.media');
      case 'chats.send':
      case 'chats.reaction': {
        if (!conn?.sendMessage) throw new Error('unsupported_capability: chats.send');
        const jid = String(payload.chatJid || payload.jid || ''); if (!jid) throw new Error('chatJid_required');
        const content = command === 'chats.reaction' ? { react: { text: String(payload.emoji || ''), key: { id: String(payload.messageId || ''), remoteJid: jid } } } : { text: String(payload.text || '') };
        const result = await conn.sendMessage(jid, content); this.usage.sent++; return result ?? { ok: true };
      }
      case 'settings.read':
      case 'settings.write': {
        const scope = payload.scope === 'chat' ? 'chat' : 'bot'; const id = String(payload.chatJid || payload.jid || '');
        if (scope === 'chat' && !id) throw new Error('chatJid_required');
        if (command === 'settings.read') {
          let values: any;
          if (db?.data) values = scope === 'chat' ? db.data.chats?.[id] || {} : db.data.settings?.bot || {};
          else { const json = readJsonSettings(); values = scope === 'chat' ? json.chats?.[id] || {} : json.bot || json; }
          return settingsSchema(scope, values);
        }
        const patch = payload.values;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('invalid_settings_payload');
        const fields: Record<string, boolean> = {};
        for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
          if (!SETTINGS_FIELDS[scope][key]) throw new Error(`settings_field_not_allowed:${key}`);
          if (typeof value !== 'boolean') throw new Error(`invalid_settings_value:${key}`);
          fields[key] = value;
        }
        if (db?.data) {
          const target = scope === 'chat' ? (db.data.chats[id] ??= {}) : (db.data.settings.bot ??= {});
          Object.assign(target, fields); await db.write?.();
        } else {
          const path = resolve(process.cwd(), process.env.WABOT_SETTINGS_PATH || 'config.json');
          const json = readJsonSettings(); const target = scope === 'chat' ? (json.chats ??= {})[id] ??= {} : (json.bot ??= {});
          Object.assign(target, fields); const { writeFile, rename, rm } = await import('node:fs/promises');
          const temp = `${path}.${process.pid}.tmp`;
          try { await writeFile(temp, JSON.stringify(json, null, 2), { flag: 'wx', mode: 0o600 }); await rename(temp, path); } catch (error) { await rm(temp, { force: true }); throw error; }
        }
        return { ok: true };
      }
      case 'plugins.read': {
        const root = resolve(process.cwd(), 'plugins'); const files: string[] = [];
        const walk = async (dir: string) => { for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) { const file = join(dir, entry.name); if (entry.isDirectory()) await walk(file); else if (/\.[cm]?js$/i.test(entry.name)) files.push(file); } };
        await walk(root); return { plugins: files.map((file) => ({ id: file.slice(root.length + 1), name: basename(file), enabled: true })) };
      }
      case 'plugins.toggle': {
        const key = String(payload.key || ''); const plugin = plugins instanceof Map ? plugins.get(key) : plugins?.[key];
        if (!plugin) throw new Error('unknown_plugin'); plugin.disabled = payload.enabled !== true; return { id: key, enabled: !plugin.disabled };
      }
      case 'plugins.upload': throw new Error('unsupported_capability: plugins.upload');
      case 'jadibot.start': case 'jadibot.stop': case 'jadibot.list': throw new Error('unsupported_capability: jadibot');
      default: throw new Error(`unsupported_command:${command}`);
    }
  }
}

export function createWabotAqAdapter(deps: AdapterDeps): WabotAqAdapter { return new WabotAqAdapter(deps); }
