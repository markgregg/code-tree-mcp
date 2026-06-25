#!/usr/bin/env node
import { parseCliArgs } from "./cli.js";
import { runServer } from "./server.js";

const config = parseCliArgs(process.argv.slice(2));

runServer(config).catch((error) => {
  process.stderr.write(`code-tree-mcp failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
