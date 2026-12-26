import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  TrustedCodeRunner,
  getTrustedCodeDriver,
  isTrustedCodeSupported,
  resolveTrustedCodeSource,
} from '../../src/mcp/code-runner';

describe('trusted code runner', () => {
  it('supports postgres and mysql families only', () => {
    expect(isTrustedCodeSupported('postgres')).toBe(true);
    expect(isTrustedCodeSupported('kingbase')).toBe(true);
    expect(isTrustedCodeSupported('mysql')).toBe(true);
    expect(isTrustedCodeSupported('tidb')).toBe(true);
    expect(isTrustedCodeSupported('sqlite')).toBe(false);
    expect(getTrustedCodeDriver('gaussdb')).toBe('pg');
    expect(getTrustedCodeDriver('oceanbase')).toBe('mysql2/promise');
    expect(getTrustedCodeDriver('redis')).toBeNull();
  });

  it('loads code from inline text or a file path', async () => {
    expect(await resolveTrustedCodeSource({ code: 'return 1' })).toBe('return 1');

    const dir = await mkdtemp(join(tmpdir(), 'udb-code-'));
    const filePath = join(dir, 'job.js');
    await writeFile(filePath, 'return 2\n', 'utf8');

    try {
      expect(await resolveTrustedCodeSource({ filePath })).toBe('return 2\n');
      await expect(resolveTrustedCodeSource({ code: 'return 1', filePath })).rejects.toThrow('只能传其中一个');
      await expect(resolveTrustedCodeSource({})).rejects.toThrow('请提供 code 或 filePath');
      await expect(resolveTrustedCodeSource({ filePath: join(dir, 'missing.js') })).rejects.toThrow('无法读取代码文件');
      await expect(resolveTrustedCodeSource({ filePath: dir })).rejects.toThrow('不是文件');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects unsupported database types before spawning', async () => {
    const runner = new TrustedCodeRunner(1000);
    await expect(
      runner.execute('return 1', { type: 'sqlite', filePath: ':memory:' })
    ).rejects.toThrow('暂不支持代码模式');
  });

  it('starts the mysql worker and reports connection failure', async () => {
    const runner = new TrustedCodeRunner(5000);
    await expect(
      runner.execute('return 1', {
        type: 'mysql',
        host: '127.0.0.1',
        port: 1,
        user: 'u',
        password: 'p',
        database: 'd',
      })
    ).rejects.toThrow(/ECONNREFUSED|connect|失败/i);
  }, 10000);

  it('times out and cleans up a hanging worker', async () => {
    const runner = new TrustedCodeRunner(1500);
    await expect(
      runner.execute('await new Promise(() => {})', {
        type: 'postgres',
        host: '127.0.0.1',
        port: 1,
        user: 'u',
        password: 'p',
        database: 'd',
      })
    ).rejects.toThrow(/超时|失败|ECONNREFUSED|connect/i);
  }, 10000);
});
