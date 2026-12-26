import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentBridge } from './bridge';
import type { BridgeOptions } from './bridge';
import type { AdapterDeps, EngineAdapter, EngineContext } from './adapters/types';
import { ZapoAdapter } from './adapters/zapo';
import { createBaseNewMdAdapter } from './adapters/baseNewMd';
import { WabotAqAdapter } from './adapters/wabotAq';
import type { Capability } from './protocol';

export * from './bridge';
export * from './adapters/zapo';
export * from './adapters/baseNewMd';
export * from './adapters/wabotAq';
export * from './adapters/normalize';
export * from './adapters/types';

const SINGLETON_KEY = Symbol.for('bot-dashboard.bot-agent.singleton');

async function importFromCwd(relativePath: string): Promise<any | null> {
  const target = resolve(process.cwd(), relativePath);
  try { return await import(pathToFileURL(target).href); } catch { return null; }
}

export async function detectEngine(): Promise<'zapo-js' | 'wabot-aq' | null> {
  const connection = await importFromCwd('src/connection.js');
  if (connection && typeof connection.getActiveClient === 'function') return 'zapo-js';
  const g = globalThis as any;
  if (g.conn || g.plugins || g.db) return 'wabot-aq';
  return null;
}

export function createZapoContextLoader(): () => EngineContext {
  let cached: { connection: any; dbModule: any } | null = null;
  return () => {
    if (!cached) {
      cached = { connection: null, dbModule: null };
      const cwd = process.cwd();
      // Imported lazily and relative to the bot's cwd.
      void import(pathToFileURL(resolve(cwd, 'src/connection.js')).href).then((m) => { cached!.connection = m; }).catch(() => {});
      void import(pathToFileURL(resolve(cwd, 'src/database/index.js')).href).then((m) => { cached!.dbModule = m; }).catch(() => {});
    }
    return {
      conn: cached?.connection?.getActiveClient?.() ?? null,
      pluginManager: cached?.connection?.getActiveClient?.()?.plugins ?? null,
      db: cached?.dbModule?.default ?? cached?.dbModule?.db ?? null,
    };
  };
}

export async function createZapoContext(): Promise<EngineContext> {
  const connection = await importFromCwd('src/connection.js');
  const dbModule = await importFromCwd('src/database/index.js');
  const conn = connection?.getActiveClient?.() ?? null;
  return { conn, pluginManager: conn?.plugins ?? null, db: dbModule?.default ?? dbModule?.db ?? null };
}

export async function createAdapter(engine?: string, deps?: AdapterDeps, localJadibotLimit?: number | null): Promise<EngineAdapter> {
  if (deps) {
    const withLimit = { ...deps, ...(localJadibotLimit !== undefined ? { localJadibotLimit } : {}) };
    const requested = String(engine || 'auto').toLowerCase();
    if (requested === 'wabot-aq' || requested === 'wabot') return new WabotAqAdapter(withLimit);
    if (requested === 'basenewmd' || requested === 'basenew-md' || requested === 'basenew-md-legacy') return new ZapoAdapter(withLimit);
    if (requested === 'auto' || requested === 'zapo' || requested === 'zapo-js' || requested === 'basebaru') return new ZapoAdapter(withLimit);
    throw new Error(`Unsupported engine: ${engine}`);
  }
  const requested = String(engine || 'auto').toLowerCase();
  if (requested === 'wabot-aq' || requested === 'wabot') {
    return new WabotAqAdapter({ getContext: () => ({ conn: (globalThis as any).conn ?? null, pluginManager: (globalThis as any).plugins ?? null, db: (globalThis as any).db ?? null }) });
  }
  if (requested === 'baseNewMd'.toLowerCase() || requested === 'basenew-md' || requested === 'basenew-md-legacy') {
    return createBaseNewMdAdapter();
  }
  if (requested !== 'auto' && requested !== 'zapo' && requested !== 'zapo-js' && requested !== 'basebaru') {
    throw new Error(`Unsupported engine: ${engine}`);
  }
  const detected = await detectEngine();
  if (detected === 'zapo-js') {
    let connectionModule: any = null;
    let dbModule: any = null;
    const getContext = () => {
      if (!connectionModule) {
        connectionModule = { getActiveClient: () => null };
        void importFromCwd('src/connection.js').then((m) => { if (m) connectionModule = m; });
        void importFromCwd('src/database/index.js').then((m) => { if (m) dbModule = m; });
      }
      const conn = connectionModule.getActiveClient?.() ?? null;
      return { conn, pluginManager: conn?.plugins ?? null, db: dbModule?.default ?? dbModule?.db ?? null };
    };
    return new ZapoAdapter({
      getContext,
      ...(localJadibotLimit !== undefined ? { localJadibotLimit } : {}),
    });
  }
  if (detected === 'wabot-aq') {
    return new WabotAqAdapter({ getContext: () => ({ conn: (globalThis as any).conn ?? null, pluginManager: (globalThis as any).plugins ?? null, db: (globalThis as any).db ?? null }) });
  }
  throw new Error('Engine tidak terdeteksi: tidak ada src/connection.js (zapo-js) atau global.conn (wabot-aq).');
}

export function adapterSupports(adapter: Pick<EngineAdapter, 'capabilities'>, capability: Capability | string): boolean {
  return (adapter.capabilities as readonly string[]).includes(capability);
}

export interface BotAgentOptions {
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

export interface BotAgentHandle {
  botName: string;
  adapter: EngineAdapter;
  bridge: AgentBridge;
  connected(): boolean;
  stop(): void;
  dispose(): void;
}

function resolveIoFactory(options: BotAgentOptions): BridgeOptions['socketFactory'] {
  if (options.socketFactory) return options.socketFactory;
  if (options.io) {
    const io = options.io;
    return (url: string, opts: Record<string, unknown>) => (typeof io === 'function' ? io(url, opts) : io);
  }
  return async (url: string, opts: Record<string, unknown>) => {
    const specifier = 'socket.io-client';
    const mod: any = await import(specifier);
    const io = mod.io || mod.default?.io || mod.default;
    if (typeof io !== 'function') throw new Error('socket.io-client tidak tersedia');
    return io(url, opts);
  };
}

export async function startBotAgent(options: BotAgentOptions = {}): Promise<BotAgentHandle> {
  const token = options.token || process.env.BD_AGENT_TOKEN || process.env.BOT_AGENT_TOKEN;
  if (!token) throw new Error('Agent token wajib diisi (options.token atau BD_AGENT_TOKEN).');
  const dashboardUrl = options.dashboardUrl || process.env.BD_DASHBOARD_URL || process.env.DASHBOARD_URL;
  if (!dashboardUrl) throw new Error('Dashboard URL wajib diisi (options.dashboardUrl atau BD_DASHBOARD_URL).');
  const botName = options.botName || process.env.BD_BOT_NAME || process.env.BOT_NAME || process.env.name || basename(process.cwd());
  const adapter = options.adapter || await createAdapter(options.engine, undefined, options.localJadibotLimit);
  const bridge = new AgentBridge({
    botName,
    dashboardUrl,
    token,
    adapter,
    version: options.version,
    heartbeatMs: options.heartbeatMs,
    metricsIntervalMs: options.metricsIntervalMs,
    rpcTimeoutMs: options.rpcTimeoutMs,
    socketFactory: resolveIoFactory(options),
    onLog: options.onLog,
  });

  const g = globalThis as any;
  const previous: BotAgentHandle | undefined = g[SINGLETON_KEY]?.handle;
  if (previous && previous.botName === botName) previous.dispose();

  const handle: BotAgentHandle = {
    botName,
    adapter,
    bridge,
    connected: () => bridge.isConnected(),
    stop: () => handle.dispose(),
    dispose: () => {
      bridge.dispose();
      if (g[SINGLETON_KEY]?.handle === handle) delete g[SINGLETON_KEY];
    },
  };
  g[SINGLETON_KEY] = { handle };

  if (options.autoConnect !== false) await bridge.connect();
  return handle;
}

export function stopBotAgent(): void {
  const g = globalThis as any;
  g[SINGLETON_KEY]?.handle?.dispose?.();
  delete g[SINGLETON_KEY];
}

let pluginStartPromise: Promise<BotAgentHandle> | null = null;

/** Drop-in plugin export: starts once (hot-reload safe) when the bot loads the plugin. */
export const plugin = {
  name: 'bot-agent',
  description: 'Connect this bot to the Bot Dashboard agent bridge',
  async all() {
    const g = globalThis as any;
    const existing: BotAgentHandle | undefined = g[SINGLETON_KEY]?.handle;
    if (existing) return true;
    if (!pluginStartPromise) {
      pluginStartPromise = startBotAgent({ engine: process.env.BD_AGENT_ENGINE }).catch((error) => {
        pluginStartPromise = null;
        throw error;
      });
    }
    await pluginStartPromise;
    return true;
  },
};

export default plugin;
