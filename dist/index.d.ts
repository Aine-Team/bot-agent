import { EventEmitter } from 'node:events';
import { z } from 'zod';

declare const capabilitySchema: z.ZodEnum<{
    "bot.status": "bot.status";
    "bot.metrics": "bot.metrics";
    "bot.logs": "bot.logs";
    "chats.read": "chats.read";
    "chats.send": "chats.send";
    "settings.read": "settings.read";
    "settings.write": "settings.write";
    "plugins.read": "plugins.read";
    "plugins.upload": "plugins.upload";
    "plugins.toggle": "plugins.toggle";
    "jadibot.qr": "jadibot.qr";
    "jadibot.pairing": "jadibot.pairing";
    "jadibot.list": "jadibot.list";
    "jadibot.stop": "jadibot.stop";
    "group.join": "group.join";
    "usage.report": "usage.report";
}>;
type Capability = z.infer<typeof capabilitySchema>;
declare const AGENT_COMMANDS: readonly ["status", "metrics", "logs", "chats.threads", "chats.messages", "chats.send", "chats.reaction", "chats.media", "settings.read", "settings.write", "plugins.read", "plugins.upload", "plugins.toggle", "jadibot.start", "jadibot.stop", "jadibot.list", "group.join", "usage.drain"];
type AgentCommand = (typeof AGENT_COMMANDS)[number];
interface ThreadDto {
    jid: string;
    name: string;
    isGroup: boolean;
    unreadCount: number;
    lastMessage: {
        text: string;
        fromMe: boolean;
        timestampMs: number;
    } | null;
}
interface MessageDto {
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
    quoted?: {
        participant?: string;
        text?: string;
    } | null;
    reactions?: {
        emoji: string;
        count: number;
    }[];
    status?: 'sent' | 'delivered' | 'read';
}

interface EngineContext {
    conn: any;
    pluginManager: any;
    db: any;
    ProcessManager?: any;
}
interface AdapterDeps {
    getContext: () => EngineContext;
    log?: (message: string) => void;
    logPath?: string;
    pluginRoot?: string;
    localJadibotLimit?: number | null;
}
interface EngineAdapter {
    readonly engine: string;
    readonly capabilities: readonly Capability[];
    execute(command: AgentCommand, payload: Record<string, unknown>, ctx?: Record<string, unknown>): Promise<unknown>;
    getStatusPayload(): Promise<Record<string, unknown>>;
    subscribe(listener: (event: {
        event: string;
        payload: Record<string, unknown>;
    }) => void): () => void;
    collectMetrics?(): Promise<{
        pid: number;
        uptimeSeconds: number;
        cpuPercent: number;
        memoryMb: number;
        restarts?: number;
    }>;
    start?(): Promise<void> | void;
    dispose?(): void;
}
interface SettingsDefinition {
    key: string;
    label: string;
    collection: string;
    field: string;
    type: 'boolean' | 'number' | 'string';
    default: unknown;
}
declare const SETTINGS_DEFINITIONS: SettingsDefinition[];
interface StoredChat {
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
interface StoredMessage {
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
    quoted?: {
        participant?: string;
        text?: string;
    } | null;
}

declare function validatePluginFilename(name: unknown): string;
declare function resolvePluginPath(root: string, filename: unknown): string;
declare class ZapoAdapter implements EngineAdapter {
    private readonly importModule;
    readonly engine = "zapo-js";
    readonly capabilities: readonly Capability[];
    private deps;
    private listeners;
    private logs;
    private counts;
    private stopHooks;
    private usageTimer?;
    private originals?;
    private jadibotReservations;
    private jadibotAliases;
    constructor(deps: AdapterDeps, importModule?: (path: string) => Promise<any>);
    private localJadibotLimit;
    private emit;
    subscribe(listener: (event: {
        event: string;
        payload: Record<string, unknown>;
    }) => void): () => void;
    start(): Promise<void>;
    dispose(): void;
    collectMetrics(): Promise<{
        pid: number;
        uptimeSeconds: number;
        cpuPercent: number;
        memoryMb: number;
        timestamp: number;
    }>;
    getStatusPayload(): Promise<Record<string, unknown>>;
    execute(command: AgentCommand, payload: Record<string, unknown>): Promise<unknown>;
    private joinGroup;
    private writeSettings;
    private uploadPlugin;
    private readMailbox;
    private proto;
    private jadibots;
}
declare function createZapoAdapter(deps: AdapterDeps): ZapoAdapter;

declare function createBaseNewMdAdapter(deps?: AdapterDeps): Promise<EngineAdapter>;
declare function createClassicBaseNewMdAdapter(deps: AdapterDeps): EngineAdapter;

declare class WabotAqAdapter implements EngineAdapter {
    readonly engine = "wabot-aq";
    readonly capabilities: readonly Capability[];
    private deps;
    private listeners;
    private usage;
    private attached?;
    constructor(deps: AdapterDeps);
    subscribe(listener: (event: {
        event: string;
        payload: Record<string, unknown>;
    }) => void): () => void;
    private emit;
    start(): Promise<void>;
    dispose(): void;
    getStatusPayload(): Promise<Record<string, unknown>>;
    collectMetrics(): Promise<{
        pid: number;
        uptimeSeconds: number;
        cpuPercent: number;
        memoryMb: number;
    }>;
    execute(command: AgentCommand, payload: Record<string, unknown>): Promise<unknown>;
}
declare function createWabotAqAdapter(deps: AdapterDeps): WabotAqAdapter;

declare function safeJson(value: unknown): unknown;
declare function normalizePhone(value: unknown): string | null;
declare function normalizeThread(row: any): ThreadDto;
declare function normalizeMessage(row: any): MessageDto;
/** Field names from the bot's own `enable.js` feature map and settings schema. */
declare const SETTINGS_FIELDS: Record<'bot' | 'chat', Record<string, {
    label: string;
    type: 'boolean';
}>>;
declare function settingsSchema(scope: 'bot' | 'chat', values: Record<string, unknown>): {
    schema: unknown[];
    values: Record<string, unknown>;
};

interface AdapterContext {
    botName: string;
    config: Record<string, unknown>;
    signal: AbortSignal;
}
interface BridgeOptions {
    botName: string;
    dashboardUrl: string;
    token: string;
    adapter: EngineAdapter;
    version?: string;
    heartbeatMs?: number;
    metricsIntervalMs?: number;
    rpcTimeoutMs?: number;
    onLog?: (message: string) => void;
    socketFactory?: (url: string, opts: Record<string, unknown>) => any | Promise<any>;
}
declare function agentNamespaceUrl(dashboardUrl: string): string;
declare class AgentBridge extends EventEmitter {
    private socket;
    private connected;
    private heartbeatTimer;
    private metricsTimer;
    private unsubscribeAdapter;
    private disposed;
    private started;
    private options;
    constructor(options: BridgeOptions);
    connect(ioFactory?: (url: string, opts: Record<string, unknown>) => any): Promise<void>;
    private startTimers;
    private stopTimers;
    private pushStatus;
    private pushMetrics;
    private send;
    handleRpc(raw: unknown): Promise<void>;
    forwardEvent(event: string, payload: Record<string, unknown>): void;
    isConnected(): boolean;
    dispose(): void;
}

declare function detectEngine(): Promise<'zapo-js' | 'wabot-aq' | null>;
declare function createZapoContextLoader(): () => EngineContext;
declare function createZapoContext(): Promise<EngineContext>;
declare function createAdapter(engine?: string, deps?: AdapterDeps, localJadibotLimit?: number | null): Promise<EngineAdapter>;
declare function adapterSupports(adapter: Pick<EngineAdapter, 'capabilities'>, capability: Capability | string): boolean;
interface BotAgentOptions {
    botName?: string;
    dashboardUrl?: string;
    token?: string;
    engine?: string;
    localJadibotLimit?: number | null;
    adapter?: EngineAdapter;
    version?: string;
    heartbeatMs?: number;
    metricsIntervalMs?: number;
    rpcTimeoutMs?: number;
    io?: any;
    socketFactory?: BridgeOptions['socketFactory'];
    autoConnect?: boolean;
    onLog?: (message: string) => void;
}
interface BotAgentHandle {
    botName: string;
    adapter: EngineAdapter;
    bridge: AgentBridge;
    connected(): boolean;
    stop(): void;
    dispose(): void;
}
declare function startBotAgent(options?: BotAgentOptions): Promise<BotAgentHandle>;
declare function stopBotAgent(): void;
/** Drop-in plugin export: starts once (hot-reload safe) when the bot loads the plugin. */
declare const plugin: {
    name: string;
    description: string;
    all(): Promise<boolean>;
};

export { type AdapterContext, type AdapterDeps, AgentBridge, type BotAgentHandle, type BotAgentOptions, type BridgeOptions, type EngineAdapter, type EngineContext, type MessageDto, SETTINGS_DEFINITIONS, SETTINGS_FIELDS, type SettingsDefinition, type StoredChat, type StoredMessage, type ThreadDto, WabotAqAdapter, ZapoAdapter, adapterSupports, agentNamespaceUrl, createAdapter, createBaseNewMdAdapter, createClassicBaseNewMdAdapter, createWabotAqAdapter, createZapoAdapter, createZapoContext, createZapoContextLoader, plugin as default, detectEngine, normalizeMessage, normalizePhone, normalizeThread, plugin, resolvePluginPath, safeJson, settingsSchema, startBotAgent, stopBotAgent, validatePluginFilename };
