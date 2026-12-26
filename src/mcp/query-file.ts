/**
 * 将查询结果暂时写入临时文件
 */

import { randomBytes } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { QueryOutputFormat } from './query-format.js';

export const QUERY_FILE_MAX_AGE_MS = 60 * 60 * 1000;

export function getQueryResultDir(): string {
  return resolve(tmpdir(), 'universal-db-mcp-query');
}

export async function writeQueryResultFile(
  content: string,
  format: QueryOutputFormat
): Promise<string> {
  const dir = getQueryResultDir();
  await mkdir(dir, { recursive: true });
  await cleanupExpiredQueryFiles(dir);

  const ext = format === 'json' ? 'json' : 'kv';
  const filePath = resolve(
    dir,
    `query-${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`
  );
  await writeFile(filePath, content, 'utf8');
  return filePath;
}

async function cleanupExpiredQueryFiles(dir: string): Promise<void> {
  const now = Date.now();
  let names: string[] = [];

  try {
    names = await readdir(dir);
  } catch {
    return;
  }

  await Promise.all(names.map(async (name) => {
    const filePath = join(dir, name);
    try {
      const info = await stat(filePath);
      if (info.isFile() && now - info.mtimeMs > QUERY_FILE_MAX_AGE_MS) {
        await unlink(filePath);
      }
    } catch {
      // 清理失败不影响本次写入
    }
  }));
}
