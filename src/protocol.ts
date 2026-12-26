import { z } from 'zod';

export const CAPABILITIES = [
  'bot.status',
  'bot.metrics',
  'bot.logs',
  'chats.read',
  'chats.send',
  'settings.read',
  'settings.write',
  'plugins.read',
  'plugins.upload',
  'plugins.toggle',
  'jadibot.qr',
  'jadibot.pairing',
  'jadibot.list',
  'jadibot.stop',
  'group.join',
  'usage.report',
] as const;

export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;

export const AGENT_COMMANDS = [
  'status',
  'metrics',
  'logs',
  'chats.threads',
  'chats.messages',
  'chats.send',
  'chats.reaction',
  'chats.media',
  'settings.read',
  'settings.write',
  'plugins.read',
  'plugins.upload',
  'plugins.toggle',
  'jadibot.start',
  'jadibot.stop',
  'jadibot.list',
  'group.join',
  'usage.drain',
] as const;
export type AgentCommand = (typeof AGENT_COMMANDS)[number];

export const agentHelloSchema = z.object({
  type: z.literal('hello'),
  botName: z.string().min(1).max(120),
  hostname: z.string().max(191).optional(),
  engine: z.string().max(32),
  version: z.string().max(32).optional(),
  capabilities: z.array(capabilitySchema),
});

export const agentRpcRequestSchema = z.object({
  type: z.literal('rpc'),
  requestId: z.string().min(1).max(64),
  command: z.enum(AGENT_COMMANDS),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export const agentRpcResponseSchema = z.object({
  type: z.literal('rpc_result'),
  requestId: z.string().min(1).max(64),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

export const agentEventSchema = z.object({
  type: z.literal('event'),
  event: z.enum(['message', 'message_sent', 'message_processed', 'jadibot', 'metrics', 'status']),
  payload: z.record(z.string(), z.unknown()),
});

export const agentMessageSchema = z.discriminatedUnion('type', [
  agentHelloSchema,
  agentRpcResponseSchema,
  agentEventSchema,
]);

export type AgentHello = z.infer<typeof agentHelloSchema>;
export type AgentRpcRequest = z.infer<typeof agentRpcRequestSchema>;
export type AgentRpcResponse = z.infer<typeof agentRpcResponseSchema>;
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type AgentToServerMessage = z.infer<typeof agentMessageSchema>;

export function commandCapability(command: AgentCommand): Capability {
  switch (command) {
    case 'status':
      return 'bot.status';
    case 'metrics':
      return 'bot.metrics';
    case 'logs':
      return 'bot.logs';
    case 'chats.threads':
    case 'chats.messages':
    case 'chats.media':
      return 'chats.read';
    case 'chats.send':
    case 'chats.reaction':
      return 'chats.send';
    case 'settings.read':
      return 'settings.read';
    case 'settings.write':
      return 'settings.write';
    case 'plugins.read':
      return 'plugins.read';
    case 'plugins.upload':
      return 'plugins.upload';
    case 'plugins.toggle':
      return 'plugins.toggle';
    case 'jadibot.start':
      return 'jadibot.qr';
    case 'jadibot.stop':
    case 'jadibot.list':
      return 'jadibot.list';
    case 'group.join':
      return 'group.join';
    case 'usage.drain':
      return 'usage.report';
  }
}

export interface ThreadDto {
  jid: string;
  name: string;
  isGroup: boolean;
  unreadCount: number;
  lastMessage: { text: string; fromMe: boolean; timestampMs: number } | null;
}

export interface MessageDto {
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
  thumbnailDataUrl?: string | null;
  quoted?: { participant?: string; text?: string } | null;
  reactions?: { emoji: string; count: number }[];
  status?: 'sent' | 'delivered' | 'read';
}

export interface BotStatusPayload {
  connected: boolean;
  state: string;
  jid: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  uptimeSeconds: number;
  pid: number;
}

export interface BotMetricsPayload {
  pid: number;
  uptimeSeconds: number;
  cpuPercent: number;
  memoryMb: number;
  restarts?: number;
}

export interface SettingsFieldDto {
  key: string;
  label: string;
  scope: 'bot' | 'chat';
  type: 'boolean' | 'enum' | 'number' | 'string';
  value: unknown;
  options?: string[];
  help?: string;
}

export const telegramAuthSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((v) => String(v)),
  first_name: z.string().max(120).optional(),
  last_name: z.string().max(120).optional(),
  username: z.string().max(64).optional(),
  photo_url: z.string().max(1024).optional(),
  auth_date: z.union([z.string(), z.number()]).transform((v) => Number(v)),
  hash: z.string().length(64),
});

export type TelegramAuthPayload = z.infer<typeof telegramAuthSchema>;
