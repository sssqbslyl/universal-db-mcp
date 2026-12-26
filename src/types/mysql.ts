import type { Pool } from 'mysql2/promise';

// 从当前 mysql2 版本的 execute 签名中提取位置参数，排除命名参数对象。
export type MySQLQueryParams = Extract<Parameters<Pool['execute']>[1], unknown[]>;
