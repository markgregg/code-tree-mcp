import fs from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import BetterSqlite3, { type Database as BetterSqliteDatabase } from "better-sqlite3";
import { parseFile } from "./parsers.js";
import type { DependencyRecord, SymbolNode } from "./types.js";

const DEFAULT_SOURCE_GLOBS = ["**/*.{js,jsx,cjs,mjs,es,es6,ts,tsx,cts,mts,java,py,pyw,pyi}"];
const DEFAULT_IGNORE_GLOBS = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/.venv/**",
  "**/venv/**",
  "**/__pycache__/**",
  "**/target/**",
  "**/out/**"
];

type IndexSummary = {
  workspacePath: string;
  filesScanned: number;
  filesIndexed: number;
  symbolsIndexed: number;
  dependenciesIndexed: number;
  deletedFiles: number;
  indexedAt: string;
};

type IndexStatus = {
  workspacePath: string;
  totalFiles: number;
  totalSymbols: number;
  totalDependencies: number;
  lastIndexedAt: string | null;
};

type SymbolQuery = {
  query: string;
  language?: string;
  nodeType?: string;
  limit?: number;
  offset?: number;
};

type DependencyQuery = {
  filePath?: string;
  dependency?: string;
  limit?: number;
  offset?: number;
};

type ReferencesQuery = {
  dependency: string;
  limit?: number;
  offset?: number;
};

export type CodeTreeDatabaseOptions = {
  sourceGlobs?: string[];
  ignoreGlobs?: string[];
};

export class CodeTreeDatabase {
  private db: BetterSqliteDatabase | null = null;
  private readonly workspacePath: string;
  private readonly databasePath: string;
  private readonly sourceGlobs: string[];
  private readonly ignoreGlobs: string[];

  constructor(workspacePath: string, options: CodeTreeDatabaseOptions = {}) {
    this.workspacePath = normalizePath(path.resolve(workspacePath));
    this.databasePath = path.join(this.workspacePath, ".code-tree", "code-tree.db");
    this.sourceGlobs = options.sourceGlobs ?? DEFAULT_SOURCE_GLOBS;
    this.ignoreGlobs = [...DEFAULT_IGNORE_GLOBS, ...(options.ignoreGlobs ?? [])];
  }

  async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.databasePath), { recursive: true });

    this.db = new BetterSqlite3(this.databasePath);
    this.exec("PRAGMA journal_mode = WAL;");
    this.exec("PRAGMA synchronous = NORMAL;");

    this.exec(`
      CREATE TABLE IF NOT EXISTS files (
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        language TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        indexed_at TEXT NOT NULL,
        PRIMARY KEY (workspace_path, file_path)
      );
    `);

    this.exec(`
      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        language TEXT NOT NULL,
        node_type TEXT NOT NULL,
        name TEXT NOT NULL,
        signature TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL
      );
    `);

    this.exec(`
      CREATE TABLE IF NOT EXISTS dependencies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        dependency TEXT NOT NULL,
        dependency_type TEXT NOT NULL
      );
    `);

    this.exec(
      "CREATE INDEX IF NOT EXISTS idx_symbols_lookup ON symbols(workspace_path, name, node_type, language);"
    );
    this.exec(
      "CREATE INDEX IF NOT EXISTS idx_dependencies_lookup ON dependencies(workspace_path, file_path, dependency);"
    );
    this.exec(
      "CREATE INDEX IF NOT EXISTS idx_dependencies_reverse ON dependencies(workspace_path, dependency, file_path);"
    );
  }

  async indexWorkspace(forceReindex = false): Promise<IndexSummary> {
    const files = await fg(this.sourceGlobs, {
      cwd: this.workspacePath,
      absolute: true,
      onlyFiles: true,
      unique: true,
      ignore: this.ignoreGlobs
    });

    const nowIso = new Date().toISOString();
    const summary: IndexSummary = {
      workspacePath: this.workspacePath,
      filesScanned: files.length,
      filesIndexed: 0,
      symbolsIndexed: 0,
      dependenciesIndexed: 0,
      deletedFiles: 0,
      indexedAt: nowIso
    };

    const knownFiles = this.loadKnownFileMtimes();
    const currentSet = new Set<string>();

    for (const absoluteFilePath of files) {
      const relativePath = normalizePath(path.relative(this.workspacePath, absoluteFilePath));
      currentSet.add(relativePath);

      const stat = await fs.stat(absoluteFilePath);
      const mtimeMs = Math.trunc(stat.mtimeMs);
      const previousMtime = knownFiles.get(relativePath);

      if (!forceReindex && previousMtime === mtimeMs) {
        continue;
      }

      const content = await fs.readFile(absoluteFilePath, "utf8");
      const parsed = parseFile(relativePath, content);
      if (!parsed) {
        continue;
      }

      this.deleteFileRows(relativePath);
      this.insertFileRow(relativePath, parsed.language, mtimeMs, nowIso);

      for (const symbol of parsed.symbols) {
        this.insertSymbol(symbol);
      }

      for (const dependency of parsed.dependencies) {
        this.insertDependency(dependency);
      }

      summary.filesIndexed += 1;
      summary.symbolsIndexed += parsed.symbols.length;
      summary.dependenciesIndexed += parsed.dependencies.length;
    }

    for (const filePath of knownFiles.keys()) {
      if (!currentSet.has(filePath)) {
        this.deleteFileRows(filePath);
        summary.deletedFiles += 1;
      }
    }

    return summary;
  }

  getCodeTree(pathPrefix?: string, limit = 500, offset = 0): Array<Record<string, unknown>> {
    const normalizedPrefix = pathPrefix ? normalizePath(pathPrefix) : "";
    return this.query(
      `
      SELECT
        f.file_path,
        f.language,
        COUNT(s.id) AS symbol_count,
        COUNT(d.id) AS dependency_count,
        f.indexed_at
      FROM files f
      LEFT JOIN symbols s
        ON s.workspace_path = f.workspace_path
       AND s.file_path = f.file_path
      LEFT JOIN dependencies d
        ON d.workspace_path = f.workspace_path
       AND d.file_path = f.file_path
      WHERE f.workspace_path = ?
        AND (? = '' OR f.file_path LIKE ?)
      GROUP BY f.file_path, f.language, f.indexed_at
      ORDER BY f.file_path ASC
      LIMIT ?
      OFFSET ?
      `,
      [this.workspacePath, normalizedPrefix, normalizedPrefix ? `${normalizedPrefix}%` : "", limit, offset]
    );
  }

  getFileSymbols(filePath: string): Array<Record<string, unknown>> {
    const normalized = normalizePath(filePath);
    return this.query(
      `
      SELECT file_path, language, node_type, name, signature, start_line, end_line
      FROM symbols
      WHERE workspace_path = ?
        AND file_path = ?
      ORDER BY start_line ASC, name ASC
      `,
      [this.workspacePath, normalized]
    );
  }

  searchSymbols(options: SymbolQuery): Array<Record<string, unknown>> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(2000, options.limit ?? 100)) : 100;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset ?? 0) : 0;
    const language = options.language ?? "";
    const nodeType = options.nodeType ?? "";
    const query = options.query.trim();
    const like = `%${query}%`;

    return this.query(
      `
      SELECT file_path, language, node_type, name, signature, start_line, end_line
      FROM symbols
      WHERE workspace_path = ?
        AND (? = '' OR language = ?)
        AND (? = '' OR node_type = ?)
        AND (name LIKE ? OR signature LIKE ?)
      ORDER BY name ASC, file_path ASC
      LIMIT ?
      OFFSET ?
      `,
      [this.workspacePath, language, language, nodeType, nodeType, like, like, limit, offset]
    );
  }

  getDependencies(options: DependencyQuery): Array<Record<string, unknown>> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(2000, options.limit ?? 300)) : 300;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset ?? 0) : 0;
    const filePath = options.filePath ? normalizePath(options.filePath) : "";
    const dependency = options.dependency ?? "";
    const dependencyLike = dependency ? `%${dependency}%` : "";

    return this.query(
      `
      SELECT file_path, dependency, dependency_type
      FROM dependencies
      WHERE workspace_path = ?
        AND (? = '' OR file_path = ?)
        AND (? = '' OR dependency LIKE ?)
      ORDER BY file_path ASC, dependency ASC
      LIMIT ?
      OFFSET ?
      `,
      [this.workspacePath, filePath, filePath, dependency, dependencyLike, limit, offset]
    );
  }

  getReferences(options: ReferencesQuery): Array<Record<string, unknown>> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(2000, options.limit ?? 300)) : 300;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset ?? 0) : 0;
    const dependency = options.dependency.trim();
    const like = `%${dependency}%`;
    return this.query(
      `
      SELECT file_path, dependency, dependency_type
      FROM dependencies
      WHERE workspace_path = ?
        AND dependency LIKE ?
      ORDER BY file_path ASC
      LIMIT ?
      OFFSET ?
      `,
      [this.workspacePath, like, limit, offset]
    );
  }

  getIndexStatus(): IndexStatus {
    const [filesRow] = this.query(
      "SELECT COUNT(*) AS total_files, MAX(indexed_at) AS last_indexed_at FROM files WHERE workspace_path = ?",
      [this.workspacePath]
    );
    const [symbolsRow] = this.query(
      "SELECT COUNT(*) AS total_symbols FROM symbols WHERE workspace_path = ?",
      [this.workspacePath]
    );
    const [depsRow] = this.query(
      "SELECT COUNT(*) AS total_dependencies FROM dependencies WHERE workspace_path = ?",
      [this.workspacePath]
    );

    return {
      workspacePath: this.workspacePath,
      totalFiles: Number(filesRow?.total_files ?? 0),
      totalSymbols: Number(symbolsRow?.total_symbols ?? 0),
      totalDependencies: Number(depsRow?.total_dependencies ?? 0),
      lastIndexedAt: typeof filesRow?.last_indexed_at === "string" ? filesRow.last_indexed_at : null
    };
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private loadKnownFileMtimes(): Map<string, number> {
    const rows = this.query(
      "SELECT file_path, mtime_ms FROM files WHERE workspace_path = ?",
      [this.workspacePath]
    );
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(String(row.file_path), Number(row.mtime_ms));
    }
    return map;
  }

  private insertFileRow(filePath: string, language: string, mtimeMs: number, indexedAt: string): void {
    this.run(
      `
      INSERT INTO files(workspace_path, file_path, language, mtime_ms, indexed_at)
      VALUES (?, ?, ?, ?, ?)
      `,
      [this.workspacePath, filePath, language, mtimeMs, indexedAt]
    );
  }

  private insertSymbol(symbol: SymbolNode): void {
    this.run(
      `
      INSERT INTO symbols(
        workspace_path,
        file_path,
        language,
        node_type,
        name,
        signature,
        start_line,
        end_line
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        this.workspacePath,
        symbol.filePath,
        symbol.language,
        symbol.nodeType,
        symbol.name,
        symbol.signature,
        symbol.startLine,
        symbol.endLine
      ]
    );
  }

  private insertDependency(dependency: DependencyRecord): void {
    this.run(
      `
      INSERT INTO dependencies(workspace_path, file_path, dependency, dependency_type)
      VALUES (?, ?, ?, ?)
      `,
      [
        this.workspacePath,
        dependency.filePath,
        dependency.dependency,
        dependency.dependencyType
      ]
    );
  }

  private deleteFileRows(filePath: string): void {
    this.run("DELETE FROM files WHERE workspace_path = ? AND file_path = ?", [this.workspacePath, filePath]);
    this.run("DELETE FROM symbols WHERE workspace_path = ? AND file_path = ?", [this.workspacePath, filePath]);
    this.run("DELETE FROM dependencies WHERE workspace_path = ? AND file_path = ?", [this.workspacePath, filePath]);
  }

  private query(sql: string, params: Array<string | number>): Array<Record<string, unknown>> {
    const db = this.getDb();
    const stmt = db.prepare(sql);
    return stmt.all(...params) as Array<Record<string, unknown>>;
  }

  private run(sql: string, params: Array<string | number>): void {
    const db = this.getDb();
    db.prepare(sql).run(...params);
  }

  private exec(sql: string): void {
    this.getDb().exec(sql);
  }

  private getDb(): BetterSqliteDatabase {
    if (!this.db) {
      throw new Error("Database is not initialized. Call init() first.");
    }
    return this.db;
  }
}

export class CodeTreeDatabaseManager {
  private readonly instances = new Map<string, Promise<CodeTreeDatabase>>();

  get(workspacePath: string, options: CodeTreeDatabaseOptions = {}): Promise<CodeTreeDatabase> {
    const normalized = normalizePath(path.resolve(workspacePath));
    const optionsKey = JSON.stringify({
      sourceGlobs: options.sourceGlobs ?? DEFAULT_SOURCE_GLOBS,
      ignoreGlobs: options.ignoreGlobs ?? []
    });
    const key = `${normalized}::${optionsKey}`;
    const existing = this.instances.get(key);
    if (existing) {
      return existing;
    }

    const created = (async () => {
      const db = new CodeTreeDatabase(normalized, options);
      await db.init();
      return db;
    })();

    this.instances.set(key, created);
    return created;
  }

  async closeAll(): Promise<void> {
    const instances = [...this.instances.values()];
    this.instances.clear();
    for (const dbPromise of instances) {
      const db = await dbPromise;
      db.close();
    }
  }
}

function normalizePath(inputPath: string): string {
  return inputPath.replace(/\\/g, "/");
}

export type { IndexStatus, IndexSummary };
