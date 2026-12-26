/**
 * 可信代码模式子进程
 * 按次创建原生 pg / mysql2 连接，执行 Agent 提交的异步 JS
 */

import pg from 'pg';
import mysql from 'mysql2/promise';
import QueryStream from 'pg-query-stream';

const MAX_RESULT_CHARS = 200_000;

type DriverFamily = 'pg' | 'mysql';

interface WorkerConfig {
  family: DriverFamily;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
}

interface RunMessage {
  type: 'run';
  id: string;
  code: string;
  config: WorkerConfig;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...fnArgs: unknown[]) => Promise<unknown>;

function send(message: unknown): void {
  if (typeof process.send === 'function') {
    process.send(message);
  }
}

function serializeResult(value: unknown): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else if (value === undefined) {
    text = 'undefined';
  } else {
    text = JSON.stringify(value, (_key, current) =>
      typeof current === 'bigint' ? current.toString() : current
    );
  }

  if (text.length > MAX_RESULT_CHARS) {
    throw new Error(`返回值超过 ${MAX_RESULT_CHARS} 字符限制`);
  }
  return text;
}

async function* iterateStream(stream: AsyncIterable<unknown> & { destroy?: (error?: Error) => void }): AsyncGenerator<unknown> {
  try {
    for await (const row of stream) {
      yield row;
    }
  } finally {
    if (typeof stream.destroy === 'function') {
      stream.destroy();
    }
  }
}

async function runPg(code: string, config: WorkerConfig): Promise<string> {
  const clientConfig = {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
  };

  const conn = new pg.Client(clientConfig);
  const pool = new pg.Pool({ ...clientConfig, max: 3 });
  await conn.connect();

  const stream = (sql: string, params?: unknown[]) => {
    const query = new QueryStream(sql, params);
    const readable = conn.query(query);
    return iterateStream(readable as AsyncIterable<unknown> & { destroy?: (error?: Error) => void });
  };

  try {
    const fn = new AsyncFunction('conn', 'pool', 'stream', 'pg', `"use strict";\n${code}`);
    const result = await fn(conn, pool, stream, pg);
    return serializeResult(result);
  } finally {
    try {
      await conn.query('ROLLBACK');
    } catch {
      // 连接可能已断开，忽略回滚失败
    }
    await conn.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

async function runMysql(code: string, config: WorkerConfig): Promise<string> {
  const clientConfig = {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
  };

  const conn = await mysql.createConnection(clientConfig);
  const pool = mysql.createPool({ ...clientConfig, connectionLimit: 3 });

  const stream = (sql: string, params?: unknown[]) => {
    const raw = (conn as unknown as { connection: { query: (sql: string, params?: unknown[]) => { stream: () => AsyncIterable<unknown> & { destroy?: (error?: Error) => void } } } }).connection;
    const readable = raw.query(sql, params).stream();
    return iterateStream(readable);
  };

  try {
    const fn = new AsyncFunction('conn', 'pool', 'stream', 'mysql', `"use strict";\n${code}`);
    const result = await fn(conn, pool, stream, mysql);
    return serializeResult(result);
  } finally {
    try {
      await conn.rollback();
    } catch {
      // 连接可能已断开，忽略回滚失败
    }
    await conn.end().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

async function handleRun(message: RunMessage): Promise<void> {
  try {
    const text = message.config.family === 'pg'
      ? await runPg(message.code, message.config)
      : await runMysql(message.code, message.config);
    send({ type: 'result', id: message.id, ok: true, value: text });
  } catch (error) {
    send({
      type: 'result',
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

process.on('message', (message: RunMessage) => {
  if (!message || message.type !== 'run') return;
  void handleRun(message);
});
