import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import chokidar from "chokidar";
import type { ServerConfig } from "./cli.js";
import { CodeTreeDatabaseManager } from "./database.js";

const dbManager = new CodeTreeDatabaseManager();

// Accepts "workspacePaths" (array) or legacy "workspacePath" (string) and returns a non-empty array.
function resolveWorkspacePaths(args: Record<string, unknown>): string[] {
  const multi = args.workspacePaths;
  if (multi !== undefined) {
    if (!Array.isArray(multi) || multi.length === 0) {
      throw new Error("workspacePaths must be a non-empty array of strings");
    }
    return multi.map((p, i) => {
      if (typeof p !== "string" || p.trim() === "") {
        throw new Error(`workspacePaths[${i}] must be a non-empty string`);
      }
      return p;
    });
  }
  // Fall back to single-path form
  const single = args.workspacePath;
  if (typeof single !== "string" || single.trim() === "") {
    throw new Error("Provide workspacePaths (array) or workspacePath (string)");
  }
  return [single];
}

const WORKSPACE_PATHS_SCHEMA = {
  workspacePaths: {
    type: "array",
    items: { type: "string" },
    description: "Absolute paths to the workspaces to operate on."
  },
  workspacePath: {
    type: "string",
    description: "Single absolute workspace path (use workspacePaths to supply multiple)."
  }
};

export function createServer(): Server {
  const server = new Server(
    {
      name: "code-tree-mcp",
      version: "0.1.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "index_codebase",
          description:
            "Scan and index JavaScript/TypeScript, Java, and Python files. Accepts one or more workspace paths.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" },
                description: "Additional ignore glob patterns for this operation."
              },
              forceReindex: {
                type: "boolean",
                description: "If true, reindex every file even when mtime has not changed."
              }
            }
          }
        },
        {
          name: "get_code_tree",
          description: "Get indexed files with symbol and dependency counts across one or more workspaces.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              },
              pathPrefix: {
                type: "string",
                description: "Optional relative path prefix filter, such as src/"
              },
              limit: { type: "number" },
              offset: { type: "number" }
            }
          }
        },
        {
          name: "get_file_symbols",
          description: "Get all indexed symbols for a specific file. Searches across all provided workspaces.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              },
              filePath: {
                type: "string",
                description: "Workspace-relative file path."
              }
            },
            required: ["filePath"]
          }
        },
        {
          name: "search_symbols",
          description:
            "Search symbols by name/signature with optional language and node type filters across one or more workspaces.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              },
              query: { type: "string" },
              language: {
                type: "string",
                enum: ["javascript", "typescript", "java", "python"]
              },
              nodeType: {
                type: "string",
                enum: ["module", "class", "interface", "type", "function", "method"]
              },
              limit: { type: "number" },
              offset: { type: "number" }
            },
            required: ["query"]
          }
        },
        {
          name: "get_dependencies",
          description: "Get indexed dependencies across one or more workspaces.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              },
              filePath: { type: "string" },
              dependency: { type: "string" },
              limit: { type: "number" },
              offset: { type: "number" }
            }
          }
        },
        {
          name: "get_references",
          description: "Find files that reference a dependency/module name.",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              },
              dependency: { type: "string" },
              limit: { type: "number" },
              offset: { type: "number" }
            },
            required: ["dependency"]
          }
        },
        {
          name: "get_index_status",
          description: "Get index status summary (file/symbol/dependency counts and last indexed time).",
          inputSchema: {
            type: "object",
            properties: {
              ...WORKSPACE_PATHS_SCHEMA,
              ignoreGlobs: {
                type: "array",
                items: { type: "string" }
              }
            }
          }
        }
      ]
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const name = request.params.name;
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const ignoreGlobs = optionalStringArray(args, "ignoreGlobs");
      const dbOptions = { ignoreGlobs };

      if (name === "index_codebase") {
        const paths = resolveWorkspacePaths(args);
        const forceReindex = Boolean(args.forceReindex);
        const summaries = await Promise.all(
          paths.map(async (p) => {
            const db = await dbManager.get(p, dbOptions);
            return db.indexWorkspace(forceReindex);
          })
        );
        return textResult(summaries.length === 1 ? summaries[0] : summaries);
      }

      if (name === "get_code_tree") {
        const paths = resolveWorkspacePaths(args);
        const pathPrefix = optionalString(args, "pathPrefix");
        const limit = optionalNumber(args, "limit") ?? 500;
        const offset = optionalNumber(args, "offset") ?? 0;
        const allItems: Array<Record<string, unknown>> = [];
        for (const p of paths) {
          const db = await dbManager.get(p, dbOptions);
          const items = db.getCodeTree(pathPrefix, limit, offset);
          for (const item of items) {
            allItems.push({ workspacePath: p, ...item });
          }
        }
        return textResult({ count: allItems.length, items: allItems });
      }

      if (name === "get_file_symbols") {
        const paths = resolveWorkspacePaths(args);
        const filePath = requiredString(args, "filePath");
        const allItems: Array<Record<string, unknown>> = [];
        for (const p of paths) {
          const db = await dbManager.get(p, dbOptions);
          const items = db.getFileSymbols(filePath);
          for (const item of items) {
            allItems.push({ workspacePath: p, ...item });
          }
        }
        return textResult({ count: allItems.length, items: allItems });
      }

      if (name === "search_symbols") {
        const paths = resolveWorkspacePaths(args);
        const query = requiredString(args, "query");
        const language = optionalString(args, "language");
        const nodeType = optionalString(args, "nodeType");
        const limit = optionalNumber(args, "limit");
        const offset = optionalNumber(args, "offset");
        const allItems: Array<Record<string, unknown>> = [];
        for (const p of paths) {
          const db = await dbManager.get(p, dbOptions);
          const items = db.searchSymbols({ query, language, nodeType, limit, offset });
          for (const item of items) {
            allItems.push({ workspacePath: p, ...item });
          }
        }
        return textResult({ count: allItems.length, items: allItems });
      }

      if (name === "get_dependencies") {
        const paths = resolveWorkspacePaths(args);
        const filePath = optionalString(args, "filePath");
        const dependency = optionalString(args, "dependency");
        const limit = optionalNumber(args, "limit");
        const offset = optionalNumber(args, "offset");
        const allItems: Array<Record<string, unknown>> = [];
        for (const p of paths) {
          const db = await dbManager.get(p, dbOptions);
          const items = db.getDependencies({ filePath, dependency, limit, offset });
          for (const item of items) {
            allItems.push({ workspacePath: p, ...item });
          }
        }
        return textResult({ count: allItems.length, items: allItems });
      }

      if (name === "get_references") {
        const paths = resolveWorkspacePaths(args);
        const dependency = requiredString(args, "dependency");
        const limit = optionalNumber(args, "limit");
        const offset = optionalNumber(args, "offset");
        const allItems: Array<Record<string, unknown>> = [];
        for (const p of paths) {
          const db = await dbManager.get(p, dbOptions);
          const items = db.getReferences({ dependency, limit, offset });
          for (const item of items) {
            allItems.push({ workspacePath: p, ...item });
          }
        }
        return textResult({ count: allItems.length, items: allItems });
      }

      if (name === "get_index_status") {
        const paths = resolveWorkspacePaths(args);
        const statuses = await Promise.all(
          paths.map(async (p) => {
            const db = await dbManager.get(p, dbOptions);
            return db.getIndexStatus();
          })
        );
        return textResult(statuses.length === 1 ? statuses[0] : statuses);
      }

      throw new Error(`Unknown tool: ${name}`);
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : "Unexpected tool error"
          }
        ]
      };
    }
  });

  return server;
}

export async function runServer(
  config: ServerConfig = {
    workspacePaths: [],
    autoIndex: false,
    forceReindex: false,
    ignoreGlobs: [],
    watch: false,
    watchDebounceMs: 800
  }
): Promise<void> {
  const server = createServer();

  if (config.autoIndex && config.workspacePaths.length > 0) {
    process.stderr.write(
      `code-tree-mcp: auto-indexing ${config.workspacePaths.length} workspace(s)…\n`
    );
    await Promise.all(
      config.workspacePaths.map(async (p) => {
        try {
          const db = await dbManager.get(p, { ignoreGlobs: config.ignoreGlobs });
          const summary = await db.indexWorkspace(config.forceReindex);
          process.stderr.write(
            `  indexed ${p}: ${summary.filesIndexed} files, ${summary.symbolsIndexed} symbols\n`
          );
        } catch (err) {
          process.stderr.write(
            `  failed to index ${p}: ${err instanceof Error ? err.message : String(err)}\n`
          );
        }
      })
    );
  }

  if (config.watch && config.workspacePaths.length > 0) {
    const watcher = chokidar.watch(config.workspacePaths, {
      ignored: ["**/.git/**", "**/node_modules/**", "**/.code-tree/**", ...config.ignoreGlobs],
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 250,
        pollInterval: 100
      }
    });

    const pending = new Set<string>();
    let timer: NodeJS.Timeout | null = null;

    const scheduleIndex = (workspacePath: string): void => {
      pending.add(workspacePath);
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(async () => {
        const targets = [...pending];
        pending.clear();
        timer = null;
        for (const target of targets) {
          try {
            const db = await dbManager.get(target, { ignoreGlobs: config.ignoreGlobs });
            const summary = await db.indexWorkspace(false);
            process.stderr.write(
              `code-tree-mcp: watched re-index ${target} (${summary.filesIndexed} changed files)\n`
            );
          } catch (err) {
            process.stderr.write(
              `code-tree-mcp: watch index failed for ${target}: ${err instanceof Error ? err.message : String(err)}\n`
            );
          }
        }
      }, config.watchDebounceMs);
    };

    watcher.on("add", (filePath) => scheduleIndex(findContainingWorkspace(filePath, config.workspacePaths)));
    watcher.on("change", (filePath) => scheduleIndex(findContainingWorkspace(filePath, config.workspacePaths)));
    watcher.on("unlink", (filePath) => scheduleIndex(findContainingWorkspace(filePath, config.workspacePaths)));
    process.stderr.write(
      `code-tree-mcp: watch enabled for ${config.workspacePaths.length} workspace(s)\n`
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function requiredString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing or invalid required argument: ${key}`);
  }
  return value;
}

function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Invalid argument type for ${key}: expected string`);
  }
  return value;
}

function optionalNumber(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid argument type for ${key}: expected number`);
  }
  return value;
}

function optionalStringArray(input: Record<string, unknown>, key: string): string[] | undefined {
  const value = input[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Invalid argument type for ${key}: expected array of strings`);
  }
  return value as string[];
}

function findContainingWorkspace(filePath: string, workspacePaths: string[]): string {
  const normalized = filePath.replace(/\\/g, "/");
  const found = workspacePaths.find((ws) => normalized.startsWith(ws.replace(/\\/g, "/")));
  return found ?? workspacePaths[0];
}

function textResult(payload: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}
