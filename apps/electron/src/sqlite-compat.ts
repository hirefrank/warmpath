/**
 * Compatibility shim that wraps better-sqlite3 to match the bun:sqlite API.
 *
 * bun:sqlite exposes `db.query(sql)` returning a statement with .run/.get/.all.
 * better-sqlite3 exposes `db.prepare(sql)` with the same statement methods.
 * This wrapper bridges the naming difference so server code written for
 * bun:sqlite works unchanged under Node.js / Electron.
 */

import BetterSqlite3 from "better-sqlite3";

export interface DatabaseOptions {
  create?: boolean;
  strict?: boolean;
}

/** Prefixes that introduce a named parameter in SQL. */
const NAMED_PARAMETER_PREFIXES = /^[$@:]/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * better-sqlite3 throws a TypeError when binding booleans or undefined,
 * while bun:sqlite coerces them to 1/0 and NULL respectively.
 */
function normalizeBindValue(value: unknown): unknown {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (value === undefined) {
    return null;
  }
  return value;
}

/**
 * better-sqlite3 matches named parameters by their bare names (it strips the
 * leading $/:/@ when indexing them, so prefixed keys throw a RangeError for a
 * "Missing named parameter"). bun:sqlite accepts both prefixed and bare keys
 * in loose mode, and requires keys exactly as written in SQL (prefixed) in
 * strict mode. Stripping the prefix from each key satisfies better-sqlite3
 * in either mode.
 */
function normalizeBindParameters(args: unknown[]): unknown[] {
  return args.map((arg) => {
    if (!isPlainObject(arg)) {
      return normalizeBindValue(arg);
    }
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(arg)) {
      const bareKey = NAMED_PARAMETER_PREFIXES.test(key) ? key.slice(1) : key;
      normalized[bareKey] = normalizeBindValue(value);
    }
    return normalized;
  });
}

/** Shape of the transaction function returned by bun:sqlite and this shim. */
export interface TransactionFunction<A extends unknown[], T> {
  (...args: A): T;
  deferred: (...args: A) => T;
  immediate: (...args: A) => T;
  exclusive: (...args: A) => T;
}

export class Database {
  private db: BetterSqlite3.Database;

  constructor(path: string, options?: DatabaseOptions) {
    // bun:sqlite creates missing database files by default; with
    // `create: false` it only opens existing files, which maps to
    // better-sqlite3's `fileMustExist`.
    this.db =
      options?.create === false
        ? new BetterSqlite3(path, { fileMustExist: true })
        : new BetterSqlite3(path);
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Matches bun:sqlite's `database.query(sql)` API.
   * Returns a statement-like object with .run(), .get(), .all().
   */
  query<T = unknown, P extends unknown[] = unknown[]>(
    sql: string
  ): {
    run: (...args: P) => BetterSqlite3.RunResult;
    get: (...args: P) => T | null;
    all: (...args: P) => T[];
  } {
    const stmt = this.db.prepare(sql);
    return {
      run: (...args: P) => {
        return stmt.run(...normalizeBindParameters(args));
      },
      get: (...args: P) => {
        const row = stmt.get(...normalizeBindParameters(args)) as
          | T
          | undefined;
        return row ?? null;
      },
      all: (...args: P) => {
        return stmt.all(...normalizeBindParameters(args)) as T[];
      },
    };
  }

  /**
   * Matches bun:sqlite's `database.transaction(fn)`: returns a function that
   * runs `fn` inside a transaction, with deferred/immediate/exclusive
   * variants. better-sqlite3 provides the same shape natively.
   */
  transaction<A extends unknown[], T>(
    fn: (...args: A) => T
  ): TransactionFunction<A, T> {
    const transaction = this.db.transaction(fn);
    return transaction as unknown as TransactionFunction<A, T>;
  }
}
