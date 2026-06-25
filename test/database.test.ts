import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeTreeDatabase, CodeTreeDatabaseManager } from "../src/database.js";

const tempDirs: string[] = [];
const openDatabases: CodeTreeDatabase[] = [];

afterEach(async () => {
  for (const db of openDatabases.splice(0, openDatabases.length)) {
    db.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) {
      continue;
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeWorkspace(files: Record<string, string>): Promise<string> {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "code-tree-test-"));
  tempDirs.push(workspace);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(workspace, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }
  return workspace;
}

describe("CodeTreeDatabase", () => {
  it("indexes files and supports symbol/dependency queries", async () => {
    const workspace = await makeWorkspace({
      "src/main.ts": [
        "import { helper } from './util';",
        "export class App {}",
        "export function run() { return helper(); }"
      ].join("\n"),
      "src/util.py": ["import math", "def helper():", "    return 1"].join("\n")
    });

    const db = new CodeTreeDatabase(workspace);
    openDatabases.push(db);
    await db.init();

    const summary = await db.indexWorkspace(true);
    expect(summary.filesIndexed).toBe(2);
    expect(summary.symbolsIndexed).toBeGreaterThanOrEqual(3);

    const tree = db.getCodeTree();
    expect(tree.length).toBe(2);

    const symbols = db.searchSymbols({ query: "run" });
    expect(symbols.some((s) => String(s.name) === "run")).toBe(true);

    const deps = db.getDependencies({ dependency: "./util" });
    expect(deps.length).toBeGreaterThan(0);
  });

  it("multiple workspace paths remain isolated", async () => {
    const workspaceA = await makeWorkspace({
      "index.ts": "export class Alpha {}"
    });
    const workspaceB = await makeWorkspace({
      "main.java": [
        "public class Beta {",
        "  public void run() {}",
        "}"
      ].join("\n")
    });

    const dbA = new CodeTreeDatabase(workspaceA);
    openDatabases.push(dbA);
    await dbA.init();
    await dbA.indexWorkspace(true);

    const dbB = new CodeTreeDatabase(workspaceB);
    openDatabases.push(dbB);
    await dbB.init();
    await dbB.indexWorkspace(true);

    // Each database only sees its own symbols
    const alphaInA = dbA.searchSymbols({ query: "Alpha" });
    expect(alphaInA.length).toBe(1);

    const alphaInB = dbB.searchSymbols({ query: "Alpha" });
    expect(alphaInB.length).toBe(0);

    const betaInB = dbB.searchSymbols({ query: "Beta" });
    expect(betaInB.length).toBe(1);

    const betaInA = dbA.searchSymbols({ query: "Beta" });
    expect(betaInA.length).toBe(0);
  });

  it("supports status, references, pagination, and incremental updates", async () => {
    const workspace = await makeWorkspace({
      "src/a.ts": [
        "import { b } from './b';",
        "export function one() { return b(); }",
        "export function two() { return 2; }"
      ].join("\n"),
      "src/b.ts": "export function b() { return 1; }",
      "src/c.py": ["from src.b import b", "def three():", "    return b()"].join("\n")
    });

    const db = new CodeTreeDatabase(workspace);
    openDatabases.push(db);
    await db.init();

    const first = await db.indexWorkspace(true);
    expect(first.filesIndexed).toBe(3);
    expect(first.indexedAt).toBeTruthy();

    const status = db.getIndexStatus();
    expect(status.totalFiles).toBe(3);
    expect(status.totalSymbols).toBeGreaterThanOrEqual(4);
    expect(status.totalDependencies).toBeGreaterThanOrEqual(2);
    expect(status.lastIndexedAt).toBeTruthy();

    const refs = db.getReferences({ dependency: "./b", limit: 10, offset: 0 });
    expect(refs.length).toBeGreaterThanOrEqual(1);

    const pagedTree = db.getCodeTree(undefined, 1, 1);
    expect(pagedTree.length).toBe(1);

    const pagedSymbols = db.searchSymbols({ query: "", limit: 1, offset: 1 });
    expect(pagedSymbols.length).toBe(1);

    const pagedDeps = db.getDependencies({ limit: 1, offset: 0 });
    expect(pagedDeps.length).toBe(1);

    const second = await db.indexWorkspace(false);
    expect(second.filesIndexed).toBe(0);

    await fs.rm(path.join(workspace, "src", "b.ts"), { force: true });
    const third = await db.indexWorkspace(false);
    expect(third.deletedFiles).toBeGreaterThanOrEqual(1);
  });

  it("manager caches instances by options and can close all", async () => {
    const workspace = await makeWorkspace({
      "src/main.ts": "export const value = 1;",
      "dist/skip.ts": "export const generated = true;"
    });

    const manager = new CodeTreeDatabaseManager();
    const dbA = await manager.get(workspace, { ignoreGlobs: ["**/dist/**"] });
    const dbB = await manager.get(workspace, { ignoreGlobs: ["**/dist/**"] });
    const dbC = await manager.get(workspace, { ignoreGlobs: ["**/other/**"] });

    expect(dbA).toBe(dbB);
    expect(dbA).not.toBe(dbC);

    await dbA.indexWorkspace(true);
    const tree = dbA.getCodeTree();
    expect(tree.some((row) => String(row.file_path) === "dist/skip.ts")).toBe(false);

    openDatabases.push(dbA, dbC);
    await manager.closeAll();
  });
});
