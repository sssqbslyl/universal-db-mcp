/**
 * 可信代码运行时：在 ESM 子进程中为用户脚本提供 CommonJS require
 */

import { createRequire } from 'node:module';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...fnArgs: unknown[]) => Promise<unknown>;

export const trustedRequire = createRequire(import.meta.url);

export function createTrustedUserFunction(
  code: string,
  driverParam: 'pg' | 'mysql'
): (...fnArgs: unknown[]) => Promise<unknown> {
  return new AsyncFunction(
    'conn',
    'pool',
    'stream',
    driverParam,
    'require',
    `"use strict";\n${code}`
  );
}
