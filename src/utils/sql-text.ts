/**
 * SQL 文本处理：拆分语句、剥离字面量，供权限检查使用
 */

const IDENT_CHAR = /[A-Za-z0-9_]/;

function readDollarTag(sql: string, start: number): string | null {
  if (sql[start] !== '$') return null;

  let index = start + 1;
  while (index < sql.length && IDENT_CHAR.test(sql[index])) {
    index++;
  }

  if (sql[index] !== '$') return null;
  return sql.slice(start, index + 1);
}

function skipQuoted(sql: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === quote) {
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index++;
  }
  return sql.length;
}

/**
 * 按分号拆分 SQL，忽略字符串、标识符、注释和 dollar quote 中的分号
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let index = 0;

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (char === '-' && next === '-') {
      current += char + next;
      index += 2;
      while (index < sql.length && sql[index] !== '\n') {
        current += sql[index++];
      }
      continue;
    }

    if (char === '/' && next === '*') {
      current += '/*';
      index += 2;
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) {
        current += sql[index++];
      }
      if (index < sql.length) {
        current += '*/';
        index += 2;
      }
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      const end = skipQuoted(sql, index, char);
      current += sql.slice(index, end);
      index = end;
      continue;
    }

    const dollarTag = readDollarTag(sql, index);
    if (dollarTag) {
      const endTagIndex = sql.indexOf(dollarTag, index + dollarTag.length);
      if (endTagIndex === -1) {
        current += sql.slice(index);
        break;
      }
      const end = endTagIndex + dollarTag.length;
      current += sql.slice(index, end);
      index = end;
      continue;
    }

    if (char === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      index++;
      continue;
    }

    current += char;
    index++;
  }

  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

/**
 * 将注释和字符串替换为空格，便于按关键字扫描
 */
export function stripSqlLiterals(sql: string): string {
  let output = '';
  let index = 0;

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (char === '-' && next === '-') {
      output += '  ';
      index += 2;
      while (index < sql.length && sql[index] !== '\n') {
        output += ' ';
        index++;
      }
      continue;
    }

    if (char === '/' && next === '*') {
      output += '  ';
      index += 2;
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) {
        output += sql[index] === '\n' ? '\n' : ' ';
        index++;
      }
      if (index < sql.length) {
        output += '  ';
        index += 2;
      }
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      const end = skipQuoted(sql, index, char);
      output += ' ';
      for (let i = index + 1; i < end - 1; i++) {
        output += sql[i] === '\n' ? '\n' : ' ';
      }
      if (end > index + 1) output += ' ';
      index = end;
      continue;
    }

    const dollarTag = readDollarTag(sql, index);
    if (dollarTag) {
      const endTagIndex = sql.indexOf(dollarTag, index + dollarTag.length);
      const end = endTagIndex === -1 ? sql.length : endTagIndex + dollarTag.length;
      for (let i = index; i < end; i++) {
        output += sql[i] === '\n' ? '\n' : ' ';
      }
      index = end;
      continue;
    }

    output += char;
    index++;
  }

  return output;
}

/**
 * 权限检查用的语句列表。JSON / 无分号文本保持原样。
 */
export function getSqlStatementsForCheck(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [query];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return [query];
  if (!trimmed.includes(';')) return [query];

  const statements = splitSqlStatements(query);
  return statements.length > 0 ? statements : [query];
}
