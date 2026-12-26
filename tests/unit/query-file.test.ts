import { readFile, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { describe, it, expect } from 'vitest';
import { writeQueryResultFile } from '../../src/mcp/query-file';

describe('query result file', () => {
  it('writes content and returns an absolute path', async () => {
    const content = '# Schema: id (omitted fields = NULL)\n#1 id=1';
    const filePath = await writeQueryResultFile(content, 'kv');

    try {
      expect(isAbsolute(filePath)).toBe(true);
      expect(filePath.endsWith('.kv')).toBe(true);
      expect(await readFile(filePath, 'utf8')).toBe(content);
    } finally {
      await unlink(filePath);
    }
  });

  it('uses json extension for json output', async () => {
    const filePath = await writeQueryResultFile('{"rows":[]}', 'json');
    try {
      expect(filePath.endsWith('.json')).toBe(true);
    } finally {
      await unlink(filePath);
    }
  });
});
