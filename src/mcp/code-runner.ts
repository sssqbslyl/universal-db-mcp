/**
 * 本地可信代码执行器
 * 在独立 Node.js 子进程中运行脚本，并注入当前数据库连接配置
 */

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbConfig } from '../types/adapter.js';

export const CODE_TIMEOUT_MS = 60_000;
export const CODE_FILE_MAX_BYTES = 1_000_000;

export interface TrustedCodeInput {
  code?: string;
  filePath?: string;
}

const PG_TYPES = new Set<DbConfig['type']>([
  'postgres',
  'kingbase',
  'gaussdb',
  'vastbase',
  'highgo',
]);

const MYSQL_TYPES = new Set<DbConfig['type']>([
  'mysql',
  'tidb',
  'oceanbase',
  'polardb',
  'goldendb',
]);

export function isTrustedCodeSupported(type: DbConfig['type']): boolean {
  return PG_TYPES.has(type) || MYSQL_TYPES.has(type);
}

export function getTrustedCodeDriver(type: DbConfig['type']): 'pg' | 'mysql2/promise' | null {
  if (PG_TYPES.has(type)) return 'pg';
  if (MYSQL_TYPES.has(type)) return 'mysql2/promise';
  return null;
}

export async function resolveTrustedCodeSource(input: TrustedCodeInput): Promise<string> {
  const code = typeof input.code === 'string' ? input.code : '';
  const filePath = typeof input.filePath === 'string' ? input.filePath.trim() : '';
  const hasCode = code.trim().length > 0;
  const hasFile = filePath.length > 0;

  if (hasCode && hasFile) {
    throw new Error('code 与 filePath 只能传其中一个');
  }
  if (!hasCode && !hasFile) {
    throw new Error('请提供 code 或 filePath');
  }
  if (hasCode) {
    return code;
  }

  const resolved = resolve(filePath);
  let info;
  try {
    info = await stat(resolved);
  } catch {
    throw new Error(`无法读取代码文件: ${filePath}`);
  }

  if (!info.isFile()) {
    throw new Error(`代码路径不是文件: ${filePath}`);
  }
  if (info.size > CODE_FILE_MAX_BYTES) {
    throw new Error(`代码文件超过 ${CODE_FILE_MAX_BYTES} 字节限制`);
  }

  const content = await readFile(resolved, 'utf8');
  if (!content.trim()) {
    throw new Error(`代码文件为空: ${filePath}`);
  }
  return content;
}

function resolveWorkerPath(): string {
  const localJs = fileURLToPath(new URL('./code-worker.js', import.meta.url));
  if (existsSync(localJs)) return localJs;

  const distJs = fileURLToPath(new URL('../../dist/mcp/code-worker.js', import.meta.url));
  if (existsSync(distJs)) return distJs;

  throw new Error('找不到 code-worker.js，请先执行 npm run build');
}

interface WorkerResult {
  type: 'result';
  id: string;
  ok: boolean;
  value?: string;
  error?: string;
}

export class TrustedCodeRunner {
  private child: ChildProcess | null = null;
  private timeoutMs: number;

  constructor(timeoutMs: number = CODE_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  async execute(code: string, config: DbConfig): Promise<string> {
    if (!isTrustedCodeSupported(config.type)) {
      throw new Error(`当前数据库类型 ${config.type} 暂不支持代码模式，仅支持 PostgreSQL/MySQL 及其兼容库`);
    }

    await this.dispose();

    const workerPath = resolveWorkerPath();
    const child = fork(workerPath, [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [],
      env: {
        ...process.env,
        NODE_OPTIONS: '',
      },
    });
    this.child = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      console.error(`[execute_code] ${chunk.toString().trimEnd()}`);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      console.error(`[execute_code] ${chunk.toString().trimEnd()}`);
    });

    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const family = PG_TYPES.has(config.type) ? 'pg' : 'mysql';

    try {
      const result = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`代码执行超时（${this.timeoutMs}ms）`));
          void this.dispose();
        }, this.timeoutMs);

        const onMessage = (message: WorkerResult) => {
          if (!message || message.type !== 'result' || message.id !== id) return;
          cleanup();
          if (message.ok) {
            resolve(message.value ?? 'undefined');
          } else {
            reject(new Error(message.error || '代码执行失败'));
          }
        };

        const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
          cleanup();
          reject(new Error(`代码进程已退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`));
        };

        const onError = (error: Error) => {
          cleanup();
          reject(error);
        };

        const cleanup = () => {
          clearTimeout(timer);
          child.off('message', onMessage);
          child.off('exit', onExit);
          child.off('error', onError);
        };

        child.on('message', onMessage);
        child.on('exit', onExit);
        child.on('error', onError);

        child.send({
          type: 'run',
          id,
          code,
          config: {
            family,
            host: config.host,
            port: config.port,
            user: config.user,
            password: config.password,
            database: config.database,
          },
        });
      });

      return result;
    } finally {
      await this.dispose();
    }
  }

  async dispose(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child) return;

    await new Promise<void>((resolve) => {
      const finish = () => resolve();
      child.once('exit', finish);
      child.kill('SIGKILL');
      setTimeout(finish, 1000);
    });
  }
}
