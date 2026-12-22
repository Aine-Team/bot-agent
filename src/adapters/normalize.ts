import type { MessageDto, ThreadDto } from '../protocol';

export function safeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

export function normalizePhone(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const digits = String(value).split('@')[0].split(':')[0].replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

export function normalizeThread(row: any): ThreadDto {
  const jid = String(row?.jid ?? row?.threadJid ?? '');
  const last = row?.lastMessage ?? null;
  return {
    jid,
    name: String(row?.name ?? row?.thread_name ?? normalizePhone(jid) ?? jid),
    isGroup: Boolean(row?.isGroup ?? jid.endsWith('@g.us')),
    unreadCount: Number(row?.unreadCount ?? row?.unread_count ?? 0) || 0,
    lastMessage: last ? {
      text: String(last.text ?? ''), fromMe: Boolean(last.fromMe ?? last.from_me),
      timestampMs: Number(last.timestampMs ?? last.timestamp_ms ?? 0) || 0,
    } : null,
  };
}

export function normalizeMessage(row: any): MessageDto {
  const key = row?.key ?? {};
  const jid = String(row?.threadJid ?? row?.thread_jid ?? key.remoteJid ?? '');
  return {
    id: String(row?.id ?? row?.message_id ?? key.id ?? ''),
    threadJid: jid,
    senderJid: String(row?.senderJid ?? row?.sender_jid ?? row?.participant_jid ?? key.participant ?? ''),
    ...(row?.senderName ? { senderName: String(row.senderName) } : {}),
    fromMe: Boolean(row?.fromMe ?? row?.from_me ?? key.fromMe),
    timestampMs: Number(row?.timestampMs ?? row?.timestamp_ms ?? 0) || 0,
    text: String(row?.text ?? ''),
    mediaType: row?.mediaType ?? row?.media_type ?? null,
    ...(row?.mimetype ? { mimetype: String(row.mimetype) } : {}),
    ...(row?.fileName ? { fileName: String(row.fileName) } : {}),
    ...(row?.quoted ? { quoted: row.quoted } : {}),
    ...(Array.isArray(row?.reactions) ? { reactions: row.reactions } : {}),
    ...(row?.status ? { status: row.status } : {}),
  };
}

/** Field names from the bot's own `enable.js` feature map and settings schema. */
export const SETTINGS_FIELDS: Record<'bot' | 'chat', Record<string, { label: string; type: 'boolean' }>> = {
  bot: {
    self: { label: 'Mode self', type: 'boolean' },
    anon: { label: 'Mode anonim', type: 'boolean' },
    anticall: { label: 'Tolak panggilan', type: 'boolean' },
    anticallBlock: { label: 'Blokir penelepon', type: 'boolean' },
    backup: { label: 'Backup otomatis', type: 'boolean' },
    cleartmp: { label: 'Bersihkan tmp', type: 'boolean' },
    groupOnly: { label: 'Hanya grup', type: 'boolean' },
    autodownload: { label: 'Auto download', type: 'boolean' },
  },
  chat: {
    welcome: { label: 'Welcome', type: 'boolean' },
    detect: { label: 'Detect', type: 'boolean' },
    adminonly: { label: 'Admin only', type: 'boolean' },
    antiLink: { label: 'Anti link', type: 'boolean' },
    antiToxic: { label: 'Anti toxic', type: 'boolean' },
    antiSticker: { label: 'Anti sticker', type: 'boolean' },
    antiMedia: { label: 'Anti media', type: 'boolean' },
    antiVirus: { label: 'Anti virus', type: 'boolean' },
    antitagsw: { label: 'Anti tag SW', type: 'boolean' },
    antiVoice: { label: 'Anti voice', type: 'boolean' },
    viewonce: { label: 'View once', type: 'boolean' },
    simi: { label: 'Simi', type: 'boolean' },
    isBanned: { label: 'Mute', type: 'boolean' },
  },
};

export function settingsSchema(scope: 'bot' | 'chat', values: Record<string, unknown>): { schema: unknown[]; values: Record<string, unknown> } {
  const schema = Object.entries(SETTINGS_FIELDS[scope]).map(([key, field]) => ({
    key, label: field.label, scope, type: field.type, value: Boolean(values?.[key]), options: undefined,
  }));
  return { schema, values: schema.reduce((acc, field) => ({ ...acc, [field.key]: field.value }), {}) };
}