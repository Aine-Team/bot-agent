import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { AdapterDeps, EngineAdapter, EngineContext } from './types';
import { ZapoAdapter } from './zapo';
import { WabotAqAdapter } from './wabotAq';

async function zapoContext(): Promise<(() => EngineContext) | null> {
  try {
    const connection = await import(pathToFileURL(resolve(process.cwd(), 'src/connection.js')).href);
    const dbModule = await import(pathToFileURL(resolve(process.cwd(), 'src/database/index.js')).href).catch(() => null);
    if (typeof connection.getActiveClient !== 'function') return null;
    return () => {
      const conn = connection.getActiveClient();
      return { conn, pluginManager: conn?.plugins ?? null, db: dbModule?.default ?? dbModule?.db ?? null };
    };
  } catch {
    return null;
  }
}

export async function createBaseNewMdAdapter(deps?: AdapterDeps): Promise<EngineAdapter> {
  const context = await zapoContext();
  if (context) return new ZapoAdapter(deps || { getContext: context });
  const globals = globalThis as any;
  if (globals.conn || globals.db || globals.plugins) {
    return new WabotAqAdapter(deps || { getContext: () => ({ conn: globals.conn, db: globals.db, pluginManager: globals.plugins }) });
  }
  throw new Error('No supported BaseNew-MD or Baileys runtime detected');
}

export function createClassicBaseNewMdAdapter(deps: AdapterDeps): EngineAdapter {
  return new WabotAqAdapter(deps);
}
