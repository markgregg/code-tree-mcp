import { parseArgs } from "node:util";
import path from "node:path";
import fs from "node:fs";

export interface ServerConfig {
  /** Workspace paths to pre-register (and optionally auto-index) on startup. */
  workspacePaths: string[];
  /** Automatically index all configured workspaces on startup. */
  autoIndex: boolean;
  /** When auto-indexing, force a full reindex regardless of mtime. */
  forceReindex: boolean;
  /** Additional glob patterns to ignore while indexing. */
  ignoreGlobs: string[];
  /** Watch configured workspaces and auto-index on file changes. */
  watch: boolean;
  /** Debounce window in milliseconds for file watch re-indexing. */
  watchDebounceMs: number;
}

const HELP = `\
code-tree-mcp — MCP server that builds a code-tree database

Usage:
  code-tree-mcp [options]

Options:
  --workspace, -w <path>   Workspace path to pre-register. Repeatable.
  --auto-index             Index all --workspace paths on startup.
  --force-reindex          Re-index every file even when unchanged (implies --auto-index).
  --ignore <glob>          Additional ignore glob pattern. Repeatable.
  --watch                  Watch configured workspaces and auto-index after changes.
  --watch-debounce <ms>    Debounce interval for watch re-indexing (default: 800).
  --version, -v            Print version and exit.
  --help, -h               Show this help message.

Examples:
  code-tree-mcp
  code-tree-mcp --workspace /projects/app-a --workspace /projects/app-b --auto-index
  code-tree-mcp -w /projects/monorepo --force-reindex
  code-tree-mcp -w /projects/app --ignore "**/.next/**" --watch
`;

function readPackageVersion(): string {
  const packageJsonPath = new URL("../package.json", import.meta.url);
  const raw = fs.readFileSync(packageJsonPath, "utf8");
  const parsed = JSON.parse(raw) as { version?: string };
  return parsed.version ?? "0.0.0";
}

export function parseCliArgs(argv: string[]): ServerConfig {
  const { values } = parseArgs({
    args: argv,
    options: {
      workspace: {
        type: "string",
        short: "w",
        multiple: true,
        default: []
      },
      "auto-index": {
        type: "boolean",
        default: false
      },
      "force-reindex": {
        type: "boolean",
        default: false
      },
      ignore: {
        type: "string",
        multiple: true,
        default: []
      },
      watch: {
        type: "boolean",
        default: false
      },
      "watch-debounce": {
        type: "string",
        default: "800"
      },
      version: {
        type: "boolean",
        short: "v",
        default: false
      },
      help: {
        type: "boolean",
        short: "h",
        default: false
      }
    },
    strict: true,
    allowPositionals: false
  });

  if (values.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }

  if (values.version) {
    process.stdout.write(`${readPackageVersion()}\n`);
    process.exit(0);
  }

  const rawPaths = (values.workspace as string[] | undefined) ?? [];
  const workspacePaths = rawPaths.map((p) => path.resolve(p));
  const forceReindex = Boolean(values["force-reindex"]);
  const watch = Boolean(values.watch);
  const autoIndex = forceReindex || watch || Boolean(values["auto-index"]);
  const ignoreGlobs = ((values.ignore as string[] | undefined) ?? []).filter(Boolean);
  const watchDebounceRaw = Number(values["watch-debounce"]);
  const watchDebounceMs = Number.isFinite(watchDebounceRaw) && watchDebounceRaw > 0 ? watchDebounceRaw : 800;

  return {
    workspacePaths,
    autoIndex,
    forceReindex,
    ignoreGlobs,
    watch,
    watchDebounceMs
  };
}
