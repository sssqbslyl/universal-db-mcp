import { describe, it, expect } from 'vitest';
import { createTrustedUserFunction, trustedRequire } from '../../src/mcp/code-runtime';

describe('trusted code runtime', () => {
  it('lets user scripts call require for Node builtins', async () => {
    const fn = createTrustedUserFunction(
      'const fs = require("fs");\nreturn typeof fs.readFileSync;',
      'pg'
    );
    await expect(fn(null, null, null, null, trustedRequire)).resolves.toBe('function');
  });
});
