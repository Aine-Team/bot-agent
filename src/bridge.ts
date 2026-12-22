import { EventEmitter } from 'node:events';
import { commandCapability, agentRpcRequestSchema } from './protocol';
import type { AgentToServerMessage, AgentCommand, AgentRpcRequest } from './protocol';
import type { EngineAdapter } from './adapters/types';

export interface AdapterContext {
  botName: string;
  config: Record<string, unknown>;
  signal: AbortSignal;
}

export interface BridgeOptions {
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

export function agentNamespaceUrl(dashboardUrl: string): string {
  const trimmed = dashboardUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/agent') ? trimmed : `${trimmed}/agent`;
}

export class AgentBridge extends EventEmitter {
  private socket: any = null;
  private connected = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private metricsTimer: NodeJS.Timeout | null = null;
  private unsubscribeAdapter: (() => void) | null = null;
  private disposed = false;
  private started = false;
  private options: BridgeOptions;

  constructor(options: BridgeOptions) {
    super();
    this.options = options;
  }

  async connect(ioFactory?: (url: string, opts: Record<string, unknown>) => any): Promise<void> {
    if (this.disposed || this.socket) return;
    const factory = ioFactory || this.options.socketFactory;
    if (!factory) throw new Error('socket.io-client factory tidak tersedia');
    if (this.options.adapter.start) await this.options.adapter.start();
    if (!this.started) {
      this.started = true;
      this.unsubscribeAdapter = this.options.adapter.subscribe(({ event, payload }) => {
        this.forwardEvent(event, payload);
      });
    }
    const socket = await factory(agentNamespaceUrl(this.options.dashboardUrl), {
      // Token must never appear in the URL or query string.
      auth: { token: this.options.token, botName: this.options.botName },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 30000,
      timeout: 15000,
      transports: ['websocket', 'polling'],
    });
    if (this.disposed) {
      try { socket?.disconnect?.(); } catch { /* ignore */ }
      return;
    }
    if (!socket || typeof socket.on !== 'function') throw new Error('socket.io-client factory tidak mengembalikan socket yang valid');
    this.socket = socket;

    socket.on('connect', () => {
      this.connected = true;
      this.emit('connect');
      // Keep the token out of every serialized payload.
      const hello: AgentToServerMessage = {
        type: 'hello',
        botName: this.options.botName,
        engine: this.options.adapter.engine,
        capabilities: [...this.options.adapter.capabilities],
        ...(this.options.version ? { version: this.options.version } : {}),
        ...(process.env.HOSTNAME ? { hostname: process.env.HOSTNAME } : {}),
      };
      this.send(hello as unknown as Record<string, unknown>);
      this.startTimers();
      void this.pushStatus();
    });
    socket.on('disconnect', () => {
      this.connected = false;
      this.stopTimers();
      this.emit('disconnect');
    });
    socket.on('connect_error', (err: Error) => this.emit('error', err));
    socket.on('server:hello_ack', (message: unknown) => this.emit('hello_ack', message));
    socket.on('server:rpc', (message: unknown) => { void this.handleRpc(message); });
  }

  private startTimers(): void {
    this.stopTimers();
    const heartbeatMs = this.options.heartbeatMs ?? 20_000;
    if (heartbeatMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        this.send({ type: 'heartbeat', botName: this.options.botName, pid: process.pid, timestamp: Date.now() } as unknown as Record<string, unknown>);
      }, heartbeatMs);
      this.heartbeatTimer.unref?.();
    }
    const metricsIntervalMs = this.options.metricsIntervalMs ?? 15_000;
    if (metricsIntervalMs > 0) {
      this.metricsTimer = setInterval(() => { void this.pushMetrics(); }, metricsIntervalMs);
      this.metricsTimer.unref?.();
    }
  }

  private stopTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.metricsTimer) clearInterval(this.metricsTimer);
    this.heartbeatTimer = null;
    this.metricsTimer = null;
  }

  private async pushStatus(): Promise<void> {
    try {
      const status = await this.options.adapter.getStatusPayload();
      this.forwardEvent('status', status);
    } catch (error) {
      this.options.onLog?.(`status failed: ${String((error as Error)?.message || error)}`);
    }
  }

  private async pushMetrics(): Promise<void> {
    if (!this.connected) return;
    try {
      const status = await this.options.adapter.getStatusPayload();
      const metrics = this.options.adapter.collectMetrics ? await this.options.adapter.collectMetrics() : null;
      if (metrics) this.forwardEvent('metrics', { ...status, ...metrics });
    } catch (error) {
      this.options.onLog?.(`metrics failed: ${String((error as Error)?.message || error)}`);
    }
  }

  private send(message: AgentToServerMessage | Record<string, unknown>): void {
    if (!this.socket || !this.connected) return;
    this.socket.emit('agent:message', message);
  }

  async handleRpc(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const candidate = raw as Partial<AgentRpcRequest> & { type?: string };
    if (candidate.type !== 'rpc' || typeof candidate.requestId !== 'string') return;
    const parsed = agentRpcRequestSchema.safeParse(raw);
    if (!parsed.success) {
      this.send({ type: 'rpc_result', requestId: candidate.requestId, ok: false, error: { code: 'invalid_rpc', message: 'Perintah RPC tidak valid.' } });
      return;
    }
    const { requestId, command, payload } = parsed.data;
    const capability = commandCapability(command as AgentCommand);
    if (!this.options.adapter.capabilities.includes(capability)) {
      this.send({ type: 'rpc_result', requestId, ok: false, error: { code: 'unsupported_capability', message: `Bot tidak mendukung perintah ${command} (${capability}).` } });
      return;
    }
    const controller = new AbortController();
    const timeoutMs = this.options.rpcTimeoutMs ?? 30_000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    timeout.unref?.();
    try {
      const data = await this.options.adapter.execute(command as AgentCommand, payload as Record<string, unknown>, {
        botName: this.options.botName,
        config: {},
        signal: controller.signal,
      });
      this.send({ type: 'rpc_result', requestId, ok: true, data });
    } catch (error: any) {
      const message = String(error?.message || error);
      const code = typeof error?.code === 'string' && error.code
        ? error.code
        : message.startsWith('unsupported_capability')
          ? 'unsupported_capability'
          : controller.signal.aborted
            ? 'rpc_timeout'
            : 'rpc_failed';
      this.send({ type: 'rpc_result', requestId, ok: false, error: { code, message } });
    } finally {
      clearTimeout(timeout);
    }
  }

  forwardEvent(event: string, payload: Record<string, unknown>): void {
    this.send({ type: 'event', event: event as any, payload } as AgentToServerMessage);
  }

  isConnected(): boolean {
    return this.connected;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTimers();
    if (this.unsubscribeAdapter) {
      try { this.unsubscribeAdapter(); } catch { /* ignore */ }
      this.unsubscribeAdapter = null;
    }
    try { this.options.adapter.dispose?.(); } catch { /* ignore */ }
    try { this.socket?.disconnect(); } catch { /* ignore */ }
    this.socket = null;
    this.connected = false;
  }
}

export * from './adapters/zapo';
export * from './adapters/baseNewMd';
export * from './adapters/wabotAq';
export * from './adapters/normalize';
