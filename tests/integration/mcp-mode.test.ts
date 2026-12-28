/**
 * MCP Mode Integration Tests
 */

import { readFile, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DatabaseMCPServer } from '../../src/mcp/mcp-server';
import type { DbAdapter, DbConfig, QueryResult, SchemaInfo } from '../../src/types/adapter';

class MockAdapter implements DbAdapter {
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  isWriteOperation(): boolean {
    return false;
  }

  async executeQuery(query: string): Promise<QueryResult> {
    if (/^\s*SELECT/i.test(query)) {
      return {
        rows: [
          { id: 1, name: '张三', note: null },
          { id: 2, name: '李四', note: '备注' },
        ],
        metadata: {
          fields: [{ name: 'id' }, { name: 'name' }, { name: 'note' }],
        },
      };
    }

    return { rows: [], affectedRows: 1 };
  }

  async getSchema(): Promise<SchemaInfo> {
    return {
      databaseType: 'postgres',
      databaseName: 'demo',
      tables: [
        {
          name: 'analytics.users',
          schema: 'analytics',
          comment: '用户表',
          columns: [
            { name: 'id', type: 'integer', nullable: false, comment: '主键' },
            { name: 'name', type: 'text', nullable: true, comment: '姓名' },
            { name: 'note', type: 'text', nullable: true },
          ],
          primaryKeys: ['id'],
          estimatedRows: 2,
        },
      ],
    };
  }
}

async function withMockServer(
  options: { enableTrustedCode?: boolean } = {},
  run: (client: Client) => Promise<void>
): Promise<void> {
  const config: DbConfig = {
    type: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    database: 'demo',
    permissionMode: 'safe',
  };

  const server = new DatabaseMCPServer(config, undefined, options);
  server.setAdapter(new MockAdapter());
  await server.connectDatabase();

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'mcp-test', version: '1.0.0' });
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

describe('MCP Mode Integration Tests', () => {
  describe('DatabaseMCPServer', () => {
    it('should create MCP server instance', () => {
      const config: DbConfig = {
        type: 'sqlite',
        filePath: ':memory:',
        allowWrite: false,
      };

      const server = new DatabaseMCPServer(config);
      expect(server).toBeDefined();
    });

    it('should start without a preconfigured adapter', async () => {
      const server = new DatabaseMCPServer();
      expect(server.getServer()).toBeDefined();
    });
  });

  describe('tools', () => {
    it('lists compact tools and hides execute_code by default', async () => {
      await withMockServer({}, async (client) => {
        const listed = await client.listTools();
        const names = listed.tools.map((tool) => tool.name);
        expect(names).toContain('execute_query');
        expect(names).toContain('get_schema');
        expect(names).not.toContain('execute_code');

        const executeQuery = listed.tools.find((tool) => tool.name === 'execute_query');
        expect(executeQuery?.description).toContain('output=file');
      });
    });

    it('lists execute_code only when trusted code is enabled', async () => {
      await withMockServer({ enableTrustedCode: true }, async (client) => {
        const listed = await client.listTools();
        const executeCode = listed.tools.find((tool) => tool.name === 'execute_code');
        expect(executeCode).toBeDefined();
        expect(executeCode?.inputSchema).toMatchObject({
          properties: {
            code: { type: 'string' },
            filePath: { type: 'string' },
          },
        });

        const missing = await client.callTool({
          name: 'execute_code',
          arguments: {},
        });
        expect(missing.isError).toBe(true);
        expect(toolText(missing)).toContain('请提供 code 或 filePath');
      });
    });

    it('returns schema overview by default and full schema on demand', async () => {
      await withMockServer({}, async (client) => {
        const overviewText = toolText(await client.callTool({
          name: 'get_schema',
          arguments: {},
        }));
        const overview = JSON.parse(overviewText);
        expect(overview.tableCount).toBe(1);
        expect(overview.tables).toEqual([{ name: 'analytics.users', comment: '用户表' }]);
        expect(overview.tables[0].columns).toBeUndefined();

        const fullText = toolText(await client.callTool({
          name: 'get_schema',
          arguments: { full: true },
        }));
        const full = JSON.parse(fullText);
        expect(full.tables[0].columns.length).toBeGreaterThan(0);
        expect(overviewText.length).toBeLessThan(fullText.length);
      });
    });

    it('returns column comments from cached table info', async () => {
      await withMockServer({}, async (client) => {
        const table = JSON.parse(toolText(await client.callTool({
          name: 'get_table_info',
          arguments: { tableName: 'analytics.users' },
        })));
        expect(table.columns[0].comment).toBe('主键');
        expect(table.columns[1].comment).toBe('姓名');
        expect(table.columns[2].comment).toBeUndefined();
      });
    });

    it('defaults execute_query to sparse KV and supports JSON', async () => {
      await withMockServer({}, async (client) => {
        const kv = toolText(await client.callTool({
          name: 'execute_query',
          arguments: { query: 'SELECT id, name, note FROM users' },
        }));
        expect(kv).toContain('# Schema: id, name, note (omitted fields = NULL)');
        expect(kv).toContain('#1 id=1 name=张三');
        expect(kv).not.toMatch(/#1 .*note=/);
        expect(kv).toContain('#2 id=2 name=李四 note=备注');

        const json = JSON.parse(toolText(await client.callTool({
          name: 'execute_query',
          arguments: {
            query: 'SELECT id, name, note FROM users',
            format: 'json',
          },
        })));
        expect(json.rows).toHaveLength(2);
        expect(json.rows[0].note).toBeNull();

        const wrongArgs = await client.callTool({
          name: 'execute_query',
          arguments: { code: 'const sql = "SELECT 1";' },
        });
        expect(wrongArgs.isError).toBe(true);
        expect(toolText(wrongArgs)).toContain('execute_query 需要 query');
        expect(toolText(wrongArgs)).not.toContain('substring');

        const filePath = toolText(await client.callTool({
          name: 'execute_query',
          arguments: {
            query: 'SELECT id, name, note FROM users',
            output: 'file',
          },
        }));
        try {
          expect(isAbsolute(filePath)).toBe(true);
          const saved = await readFile(filePath, 'utf8');
          expect(saved).toContain('# Schema: id, name, note (omitted fields = NULL)');
          expect(saved).toContain('#1 id=1 name=张三');
        } finally {
          await unlink(filePath);
        }
      });
    });
  });
});
