import type { AgentCommand, Capability, ThreadDto, MessageDto } from '../protocol';

export interface EngineContext {
  conn: any;
  pluginManager: any;
  db: any;
  ProcessManager?: any;
}

export interface AdapterDeps {
  getContext: () => EngineContext;
  log?: (message: string) => void;
  logPath?: string;
  pluginRoot?: string;
  localJadibotLimit?: number | null;
}

export interface EngineAdapter {
  readonly engine: string;
  readonly capabilities: readonly Capability[];
  execute(command: AgentCommand, payload: Record<string, unknown>, ctx?: Record<string, unknown>): Promise<unknown>;
  getStatusPayload(): Promise<Record<string, unknown>>;
  subscribe(listener: (event: { event: string; payload: Record<string, unknown> }) => void): () => void;
  collectMetrics?(): Promise<{ pid: number; uptimeSeconds: number; cpuPercent: number; memoryMb: number; restarts?: number }>;
  start?(): Promise<void> | void;
  dispose?(): void;
}

export interface SettingsDefinition {
  key: string;
  label: string;
  collection: string;
  field: string;
  type: 'boolean' | 'number' | 'string';
  default: unknown;
}

export const SETTINGS_DEFINITIONS: SettingsDefinition[] = [
  { key: 'self', label: 'Mode self', collection: 'settings', field: 'self', type: 'boolean', default: false },
  { key: 'anon', label: 'Mode anonim', collection: 'settings', field: 'anon', type: 'boolean', default: false },
  { key: 'anticall', label: 'Tolak panggilan', collection: 'settings', field: 'anticall', type: 'boolean', default: true },
  { key: 'anticallBlock', label: 'Blokir penelepon', collection: 'settings', field: 'anticallBlock', type: 'boolean', default: false },
  { key: 'backup', label: 'Backup otomatis', collection: 'settings', field: 'backup', type: 'boolean', default: false },
  { key: 'cleartmp', label: 'Bersihkan tmp', collection: 'settings', field: 'cleartmp', type: 'boolean', default: true },
  { key: 'groupOnly', label: 'Hanya grup', collection: 'settings', field: 'groupOnly', type: 'boolean', default: true },
  { key: 'autodownload', label: 'Auto download', collection: 'settings', field: 'autodownload', type: 'boolean', default: false },
];

export interface StoredChat {
  jid: string;
  name: string;
  isGroup: boolean;
  unreadCount: number;
  lastMessageText: string;
  lastFromMe: boolean;
  lastTimestampMs: number;
  archived: boolean;
  pinned: boolean;
}

export interface StoredMessage {
  id: string;
  threadJid: string;
  senderJid: string;
  senderName?: string;
  fromMe: boolean;
  timestampMs: number;
  text: string;
  mediaType: string | null;
  mimetype?: string | null;
  fileName?: string | null;
  quoted?: { participant?: string; text?: string } | null;
}

export type { ThreadDto, MessageDto };
