#!/usr/bin/env node

/**
 * MCP 数据库万能连接器 - 主服务器
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { DbAdapter, DbConfig } from '../types/adapter.js';
import { DatabaseService, SchemaCacheConfig } from '../core/database-service.js';
import { createAdapter, normalizeDbType } from '../utils/adapter-factory.js';
import { formatQueryResult, type QueryOutputFormat } from './query-format.js';
import { writeQueryResultFile } from './query-file.js';
import { toSchemaOverview } from './schema-overview.js';
import {
  TrustedCodeRunner,
  getTrustedCodeDriver,
  isTrustedCodeSupported,
  resolveTrustedCodeSource,
} from './code-runner.js';

export interface DatabaseMCPServerOptions {
  enableTrustedCode?: boolean;
}

const DB_TYPE_ENUM = [
  'mysql', 'postgres', 'redis', 'oracle', 'dm', 'sqlserver',
  'mongodb', 'sqlite', 'kingbase', 'gaussdb', 'oceanbase',
  'tidb', 'clickhouse', 'polardb', 'vastbase', 'highgo', 'goldendb',
] as const;

function jsonText(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * 数据库 MCP 服务器类
 */
export class DatabaseMCPServer {
  private server: Server;
  private adapter: DbAdapter | null = null;
  private config: DbConfig | null;
  private databaseService: DatabaseService | null = null;
  private cacheConfig: Partial<SchemaCacheConfig>;
  private enableTrustedCode: boolean;
  private codeRunner: TrustedCodeRunner | null = null;

  constructor(
    config?: DbConfig,
    cacheConfig?: Partial<SchemaCacheConfig>,
    options?: DatabaseMCPServerOptions
  ) {
    this.config = config || null;
    this.cacheConfig = cacheConfig || {};
    this.enableTrustedCode = options?.enableTrustedCode === true;
    if (this.enableTrustedCode) {
      this.codeRunner = new TrustedCodeRunner();
    }
    this.server = new Server(
      {
        name: 'universal-db-mcp',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupHandlers();
  }

  /**
   * 设置 MCP 协议处理器
   */
  private setupHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools: Array<Record<string, unknown>> = [
        {
          name: 'execute_query',
          description: '执行 SQL。PostgreSQL 及其兼容库支持一次提交多条语句。默认稀疏 KV，format=json 返回原始结果。output=file 时写入临时文件并返回绝对路径。',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'SQL 或数据库命令' },
              params: {
                type: 'array',
                description: '参数化查询参数',
                items: { type: 'string' },
              },
              format: {
                type: 'string',
                description: 'kv（默认）或 json',
                enum: ['kv', 'json'],
              },
              output: {
                type: 'string',
                description: 'inline（默认）直接返回结果，file 写入临时文件并返回绝对路径',
                enum: ['inline', 'file'],
              },
            },
            required: ['query'],
          },
        },
        {
          name: 'get_schema',
          description: '数据库概览：库名、类型、表名和表注释。full=true 返回完整结构。',
          inputSchema: {
            type: 'object',
            properties: {
              forceRefresh: { type: 'boolean', description: '强制刷新缓存' },
              full: { type: 'boolean', description: '返回完整 schema' },
            },
          },
        },
        {
          name: 'get_table_info',
          description: '单表详情：列、类型、注释、主键、索引、外键。',
          inputSchema: {
            type: 'object',
            properties: {
              tableName: { type: 'string', description: '表名，支持 schema.table' },
              forceRefresh: { type: 'boolean', description: '强制刷新缓存' },
            },
            required: ['tableName'],
          },
        },
        {
          name: 'clear_cache',
          description: '清除 Schema 缓存。',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'get_enum_values',
          description: '列出列的去重值，默认最多 50。',
          inputSchema: {
            type: 'object',
            properties: {
              tableName: { type: 'string', description: '表名，支持 schema.table' },
              columnName: { type: 'string', description: '列名' },
              limit: { type: 'number', description: '最大返回数，默认 50，上限 100' },
              includeCount: { type: 'boolean', description: '是否返回出现次数' },
            },
            required: ['tableName', 'columnName'],
          },
        },
        {
          name: 'get_sample_data',
          description: '取样例数据，默认 3 行，最多 10 行，敏感字段脱敏。',
          inputSchema: {
            type: 'object',
            properties: {
              tableName: { type: 'string', description: '表名，支持 schema.table' },
              columns: {
                type: 'array',
                items: { type: 'string' },
                description: '列名，默认全部',
              },
              limit: { type: 'number', description: '行数，默认 3，上限 10' },
            },
            required: ['tableName'],
          },
        },
        {
          name: 'connect_database',
          description: '连接或切换数据库。默认只读。',
          inputSchema: {
            type: 'object',
            properties: {
              type: { type: 'string', description: '数据库类型', enum: [...DB_TYPE_ENUM] },
              host: { type: 'string', description: '主机' },
              port: { type: 'number', description: '端口' },
              user: { type: 'string', description: '用户名' },
              password: { type: 'string', description: '密码' },
              database: { type: 'string', description: '数据库名' },
              filePath: { type: 'string', description: 'SQLite 文件路径' },
              allowWrite: { type: 'boolean', description: '兼容旧参数，true 等同 full' },
              permissionMode: {
                type: 'string',
                description: 'safe | readwrite | full',
                enum: ['safe', 'readwrite', 'full'],
              },
              authSource: { type: 'string', description: 'MongoDB 认证库' },
              oracleClientPath: { type: 'string', description: 'Oracle Instant Client 路径' },
            },
            required: ['type'],
          },
        },
        {
          name: 'disconnect_database',
          description: '断开当前连接。',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'get_connection_status',
          description: '当前连接状态。',
          inputSchema: { type: 'object', properties: {} },
        },
      ];

      if (this.enableTrustedCode) {
        tools.push({
          name: 'execute_code',
          description:
            '在本地 Node.js 中运行可信异步 JS 函数体。可传 code 或 filePath。注入 conn、pool、stream(sql, params)、驱动模块 pg 或 mysql，以及 require。可用 require("fs") 读本地文件，用 return 返回结果。脚本可访问本机与连接配置，且不受 MCP SQL 权限检查约束。',
          inputSchema: {
            type: 'object',
            properties: {
              code: {
                type: 'string',
                description: '异步函数体。与 filePath 二选一。',
              },
              filePath: {
                type: 'string',
                description: '代码文件路径。与 code 二选一。',
              },
            },
          },
        });
      }

      return { tools };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        switch (name) {
          case 'connect_database': {
            const {
              type, host, port, user, password, database,
              filePath, allowWrite, permissionMode, authSource, oracleClientPath,
            } = args as Record<string, any>;

            const newConfig: DbConfig = {
              type: normalizeDbType(type),
              host,
              port,
              user,
              password,
              database,
              filePath,
              allowWrite: allowWrite || false,
              permissionMode: permissionMode || 'safe',
            };

            if (newConfig.type === 'mongodb' && authSource) {
              (newConfig as any).authSource = authSource;
            }

            if (newConfig.type === 'oracle' && oracleClientPath) {
              newConfig.oracleClientPath = oracleClientPath;
            }

            if (this.adapter) {
              console.error('断开旧数据库连接...');
              await this.disposeCodeRunner();
              if (this.databaseService) {
                this.databaseService.clearSchemaCache();
              }
              await this.adapter.disconnect();
              this.adapter = null;
              this.databaseService = null;
            }

            console.error(`正在连接 ${newConfig.type} 数据库...`);
            const newAdapter = createAdapter(newConfig);
            await newAdapter.connect();

            this.adapter = newAdapter;
            this.config = newConfig;
            this.databaseService = new DatabaseService(newAdapter, newConfig, this.cacheConfig);

            const connInfo = newConfig.type === 'sqlite'
              ? `SQLite: ${newConfig.filePath}`
              : `${newConfig.type}: ${newConfig.host}:${newConfig.port}/${newConfig.database || '(default)'}`;

            console.error(`数据库连接成功: ${connInfo}`);

            return {
              content: [{
                type: 'text',
                text: jsonText({
                  success: true,
                  message: `已成功连接到 ${connInfo}`,
                  connection: {
                    type: newConfig.type,
                    host: newConfig.host,
                    port: newConfig.port,
                    database: newConfig.database,
                    permissionMode: newConfig.permissionMode || 'safe',
                  },
                }),
              }],
            };
          }

          case 'disconnect_database': {
            if (!this.adapter) {
              return {
                content: [{
                  type: 'text',
                  text: jsonText({ success: true, message: '当前没有活跃的数据库连接' }),
                }],
              };
            }

            await this.disposeCodeRunner();
            if (this.databaseService) {
              this.databaseService.clearSchemaCache();
            }
            await this.adapter.disconnect();

            const oldType = this.config?.type;
            this.adapter = null;
            this.config = null;
            this.databaseService = null;

            console.error('数据库连接已断开');

            return {
              content: [{
                type: 'text',
                text: jsonText({
                  success: true,
                  message: `已断开 ${oldType || ''} 数据库连接`,
                }),
              }],
            };
          }

          case 'get_connection_status': {
            if (!this.adapter || !this.config) {
              return {
                content: [{
                  type: 'text',
                  text: jsonText({
                    connected: false,
                    message: '当前未连接任何数据库。请使用 connect_database 工具连接。',
                  }),
                }],
              };
            }

            const status: Record<string, any> = {
              connected: true,
              type: this.config.type,
              permissionMode: this.config.permissionMode || 'safe',
            };

            if (this.config.type === 'sqlite') {
              status.filePath = this.config.filePath;
            } else {
              status.host = this.config.host;
              status.port = this.config.port;
              status.database = this.config.database;
            }

            return {
              content: [{
                type: 'text',
                text: jsonText(status),
              }],
            };
          }

          case 'execute_code': {
            if (!this.enableTrustedCode || !this.codeRunner) {
              throw new Error('代码模式未启用。请使用本地 stdio 并加上 --enable-trusted-code。');
            }
            if (!this.config) {
              throw new Error('数据库未连接。请先使用 connect_database 工具连接数据库。');
            }
            if (!isTrustedCodeSupported(this.config.type)) {
              throw new Error(
                `当前数据库类型 ${this.config.type} 暂不支持代码模式。驱动: ${getTrustedCodeDriver(this.config.type) || '无'}`
              );
            }

            const { code, filePath } = (args || {}) as { code?: string; filePath?: string };
            const source = await resolveTrustedCodeSource({ code, filePath });

            console.error(filePath ? `执行可信代码文件: ${filePath}` : '执行可信代码...');
            const output = await this.codeRunner.execute(source, this.config);
            return {
              content: [{ type: 'text', text: output }],
            };
          }

          default:
            break;
        }

        if (!this.databaseService) {
          throw new Error('数据库未连接。请先使用 connect_database 工具连接数据库。');
        }

        switch (name) {
          case 'execute_query': {
            const input = (args || {}) as {
              query?: unknown;
              params?: unknown[];
              format?: QueryOutputFormat;
              output?: 'inline' | 'file';
              code?: unknown;
              filePath?: unknown;
            };
            const { query, params, format, output } = input;

            if (typeof query !== 'string' || query.trim().length === 0) {
              if (typeof input.code === 'string' || typeof input.filePath === 'string') {
                throw new Error('execute_query 需要 query（SQL 文本）。code 和 filePath 属于 execute_code。');
              }
              throw new Error('请提供 query，内容为 SQL 文本。');
            }

            console.error(`执行查询: ${query.substring(0, 100)}...`);

            const result = await this.databaseService.executeQuery(query, params);
            const outputFormat: QueryOutputFormat = format === 'json' ? 'json' : 'kv';
            const text = formatQueryResult(result, outputFormat);

            if (output === 'file') {
              const filePath = await writeQueryResultFile(text, outputFormat);
              return {
                content: [{ type: 'text', text: filePath }],
              };
            }

            return {
              content: [
                {
                  type: 'text',
                  text,
                },
              ],
            };
          }

          case 'get_schema': {
            const { forceRefresh, full } = (args as { forceRefresh?: boolean; full?: boolean }) || {};

            console.error('获取数据库结构...');

            const schema = await this.databaseService.getSchema(forceRefresh);

            if (full) {
              const cacheStats = this.databaseService.getCacheStats();
              return {
                content: [
                  {
                    type: 'text',
                    text: jsonText({
                      ...schema,
                      _cacheInfo: {
                        cached: cacheStats.isCached,
                        cachedAt: cacheStats.cachedAt?.toISOString(),
                        hitRate: this.databaseService.getCacheHitRate() + '%',
                      },
                    }),
                  },
                ],
              };
            }

            return {
              content: [
                {
                  type: 'text',
                  text: jsonText(toSchemaOverview(schema)),
                },
              ],
            };
          }

          case 'get_table_info': {
            const { tableName, forceRefresh } = args as { tableName: string; forceRefresh?: boolean };

            console.error(`获取表信息: ${tableName}`);

            const table = await this.databaseService.getTableInfo(tableName, forceRefresh);

            return {
              content: [
                {
                  type: 'text',
                  text: jsonText(table),
                },
              ],
            };
          }

          case 'clear_cache': {
            console.error('清除 Schema 缓存...');

            this.databaseService.clearSchemaCache();

            return {
              content: [
                {
                  type: 'text',
                  text: jsonText({
                    success: true,
                    message: 'Schema 缓存已清除',
                  }),
                },
              ],
            };
          }

          case 'get_enum_values': {
            const { tableName, columnName, limit, includeCount } = args as {
              tableName: string;
              columnName: string;
              limit?: number;
              includeCount?: boolean;
            };

            console.error(`获取枚举值: ${tableName}.${columnName}`);

            const result = await this.databaseService.getEnumValues(
              tableName,
              columnName,
              limit,
              includeCount
            );

            return {
              content: [
                {
                  type: 'text',
                  text: jsonText(result),
                },
              ],
            };
          }

          case 'get_sample_data': {
            const { tableName, columns, limit } = args as {
              tableName: string;
              columns?: string[];
              limit?: number;
            };

            console.error(`获取示例数据: ${tableName}`);

            const result = await this.databaseService.getSampleData(
              tableName,
              columns,
              limit
            );

            return {
              content: [
                {
                  type: 'text',
                  text: jsonText(result),
                },
              ],
            };
          }

          default:
            throw new Error(`未知工具: ${name}`);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error(`错误: ${errorMessage}`);

        return {
          content: [
            {
              type: 'text',
              text: `执行失败: ${errorMessage}`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  private async disposeCodeRunner(): Promise<void> {
    if (this.codeRunner) {
      await this.codeRunner.dispose();
    }
  }

  /**
   * 设置数据库适配器
   */
  setAdapter(adapter: DbAdapter): void {
    this.adapter = adapter;
    if (this.config) {
      this.databaseService = new DatabaseService(adapter, this.config, this.cacheConfig);
    }
  }

  /**
   * 获取 MCP Server 实例（用于 SSE/HTTP 传输）
   */
  getServer(): Server {
    return this.server;
  }

  /**
   * 连接数据库（不启动传输层）
   */
  async connectDatabase(): Promise<void> {
    if (!this.adapter) {
      throw new Error('必须先设置数据库适配器才能连接数据库');
    }

    console.error('正在连接数据库...');
    await this.adapter.connect();
    console.error('数据库连接成功');

    if (this.config?.allowWrite) {
      console.error('警告: 写入模式已启用，请谨慎操作！');
    } else {
      console.error('安全模式: 只读模式（推荐）');
    }

    console.error('Schema 缓存已启用 (默认 TTL: 5 分钟)');
  }

  /**
   * 使用指定的传输层连接 MCP 服务器
   */
  async connect(transport: Transport): Promise<void> {
    await this.server.connect(transport);
  }

  /**
   * 启动服务器（使用 stdio 传输，用于 Claude Desktop）
   */
  async start(): Promise<void> {
    if (this.adapter) {
      await this.connectDatabase();
    } else {
      console.error('MCP 服务器以无连接模式启动，等待通过 connect_database 工具连接数据库...');
    }

    if (this.enableTrustedCode) {
      console.error('警告: 已启用可信代码模式。脚本可访问本机与连接配置，且不受 MCP SQL 权限检查约束。请仅运行可信脚本，并使用最小权限数据库账号。');
    }

    const transport = new StdioServerTransport();
    await this.server.connect(transport);

    console.error('MCP 服务器已启动，等待客户端连接...');
  }

  /**
   * 停止服务器
   */
  async stop(): Promise<void> {
    await this.disposeCodeRunner();

    try {
      await this.server.close();
    } catch (err) {
      console.error('关闭 MCP Server 时出错:', err instanceof Error ? err.message : String(err));
    }

    if (this.databaseService) {
      this.databaseService.clearSchemaCache();
    }

    if (this.adapter) {
      await this.adapter.disconnect();
      console.error('数据库连接已关闭');
    }
  }
}
