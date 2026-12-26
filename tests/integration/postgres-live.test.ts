import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DatabaseMCPServer } from '../../src/mcp/mcp-server';
import type { DbConfig } from '../../src/types/adapter';
import { createAdapter } from '../../src/utils/adapter-factory';
import { TrustedCodeRunner } from '../../src/mcp/code-runner';

const liveEnabled = process.env.PG_LIVE === '1';

function liveConfig(): DbConfig {
  return {
    type: 'postgres',
    host: process.env.PG_HOST,
    port: process.env.PG_PORT ? Number(process.env.PG_PORT) : 5432,
    user: process.env.PG_USER,
    password: process.env.PG_PASSWORD,
    database: process.env.PG_DATABASE,
    permissionMode: 'safe',
  };
}

async function withLiveServer(
  run: (client: Client) => Promise<void>
): Promise<void> {
  const config = liveConfig();
  const server = new DatabaseMCPServer(config, undefined, { enableTrustedCode: true });
  const adapter = createAdapter(config);
  server.setAdapter(adapter);
  await server.connectDatabase();

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'pg-live', version: '1.0.0' });
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);

  try {
    await run(client);
  } finally {
    await client.close();
    await server.stop();
  }
}

function toolText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content[0]?.text || '';
}

describe.skipIf(!liveEnabled)('PostgreSQL live read-only checks', () => {
  it('returns overview, column comments and sparse KV', async () => {
    await withLiveServer(async (client) => {
      const overview = JSON.parse(toolText(await client.callTool({
        name: 'get_schema',
        arguments: {},
      })));
      expect(overview.tableCount).toBeGreaterThan(0);
      expect(overview.tables[0].columns).toBeUndefined();

      const tableName = overview.tables[0].name as string;
      const table = JSON.parse(toolText(await client.callTool({
        name: 'get_table_info',
        arguments: { tableName },
      })));
      expect(Array.isArray(table.columns)).toBe(true);
      expect(table.columns[0]).toHaveProperty('name');
      expect(table.columns[0]).toHaveProperty('type');

      const full = JSON.parse(toolText(await client.callTool({
        name: 'get_schema',
        arguments: { full: true },
      })));
      const commentedColumns = full.tables.flatMap((item: { columns: Array<{ comment?: string }> }) =>
        item.columns.filter((column) => column.comment)
      );
      expect(commentedColumns.length).toBeGreaterThan(0);

      const overviewText = JSON.stringify(overview);
      expect(overviewText.length).toBeLessThan(JSON.stringify(full).length);

      const kv = toolText(await client.callTool({
        name: 'execute_query',
        arguments: { query: 'SELECT 1 AS id, NULL AS note' },
      }));
      expect(kv).toContain('# Schema: id, note (omitted fields = NULL)');
      expect(kv).toContain('#1 id=1');
      expect(kv).not.toContain('note=');
    });
  }, 30000);

  it('runs trusted code with query, stream and parallel pool reads', async () => {
    const runner = new TrustedCodeRunner(20000);
    const output = await runner.execute(`
      const one = await conn.query('SELECT 1 AS id');
      const streamed = [];
      for await (const row of stream('SELECT generate_series(1, 3) AS n')) {
        streamed.push(row.n);
        if (streamed.length === 2) break;
      }
      const [a, b] = await Promise.all([
        pool.query('SELECT 2 AS id'),
        pool.query('SELECT 3 AS id'),
      ]);
      return {
        id: one.rows[0].id,
        streamed,
        parallel: [a.rows[0].id, b.rows[0].id],
      };
    `, liveConfig());

    expect(JSON.parse(output)).toEqual({
      id: 1,
      streamed: [1, 2],
      parallel: [2, 3],
    });
  }, 30000);

  it('runs trusted code from a file path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'udb-live-code-'));
    const filePath = join(dir, 'query.js');
    await writeFile(filePath, "const r = await conn.query('SELECT 7 AS id');\nreturn r.rows[0].id;\n", 'utf8');

    try {
      await withLiveServer(async (client) => {
        const result = await client.callTool({
          name: 'execute_code',
          arguments: { filePath },
        });
        expect(result.isError).toBeFalsy();
        expect(toolText(result)).toBe('7');
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);
});
