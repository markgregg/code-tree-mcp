import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs } from "../src/cli.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function mockExit(): void {
  vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null | undefined) => {
    throw new Error(`process.exit:${String(code)}`);
  }) as typeof process.exit);
}

describe("parseCliArgs", () => {
  it("returns empty defaults when no args are given", () => {
    const config = parseCliArgs([]);
    expect(config.workspacePaths).toEqual([]);
    expect(config.autoIndex).toBe(false);
    expect(config.forceReindex).toBe(false);
  });

  it("resolves --workspace paths to absolute paths", () => {
    const config = parseCliArgs(["--workspace", "/projects/app"]);
    expect(config.workspacePaths).toEqual([path.resolve("/projects/app")]);
  });

  it("accepts multiple --workspace flags", () => {
    const config = parseCliArgs(["--workspace", "/a", "--workspace", "/b"]);
    expect(config.workspacePaths).toHaveLength(2);
  });

  it("-w is short for --workspace", () => {
    const config = parseCliArgs(["-w", "/projects/app"]);
    expect(config.workspacePaths).toHaveLength(1);
  });

  it("--auto-index sets autoIndex", () => {
    const config = parseCliArgs(["--workspace", "/a", "--auto-index"]);
    expect(config.autoIndex).toBe(true);
    expect(config.forceReindex).toBe(false);
  });

  it("--force-reindex implies autoIndex", () => {
    const config = parseCliArgs(["--workspace", "/a", "--force-reindex"]);
    expect(config.forceReindex).toBe(true);
    expect(config.autoIndex).toBe(true);
  });

  it("throws on unknown flags", () => {
    expect(() => parseCliArgs(["--unknown-flag"])).toThrow();
  });

  it("accepts ignore globs and watch settings", () => {
    const config = parseCliArgs([
      "-w",
      "/projects/app",
      "--ignore",
      "**/.next/**",
      "--ignore",
      "**/generated/**",
      "--watch",
      "--watch-debounce",
      "1200"
    ]);
    expect(config.ignoreGlobs).toEqual(["**/.next/**", "**/generated/**"]);
    expect(config.watch).toBe(true);
    expect(config.watchDebounceMs).toBe(1200);
    expect(config.autoIndex).toBe(true);
  });

  it("defaults watch debounce when invalid", () => {
    const config = parseCliArgs(["-w", "/projects/app", "--watch-debounce", "abc"]);
    expect(config.watchDebounceMs).toBe(800);
  });

  it("prints help and exits", () => {
    mockExit();
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    expect(() => parseCliArgs(["--help"])).toThrow("process.exit:0");
    expect(write).toHaveBeenCalled();
  });

  it("prints version and exits", () => {
    mockExit();
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    expect(() => parseCliArgs(["--version"])).toThrow("process.exit:0");
    expect(write).toHaveBeenCalled();
  });
});
