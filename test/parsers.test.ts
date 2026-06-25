import { describe, expect, it } from "vitest";
import { detectLanguage, parseFile } from "../src/parsers.js";

describe("parseFile", () => {
  it("detects additional supported extensions", () => {
    expect(detectLanguage("x/file.mts")).toBe("typescript");
    expect(detectLanguage("x/file.cts")).toBe("typescript");
    expect(detectLanguage("x/file.pyw")).toBe("python");
    expect(detectLanguage("x/file.pyi")).toBe("python");
    expect(detectLanguage("x/file.es6")).toBe("javascript");
  });

  it("parses TypeScript symbols and dependencies", () => {
    const content = [
      "import fs from 'node:fs';",
      "import { join } from 'node:path';",
      "",
      "export interface Person { name: string }",
      "export type Id = string;",
      "export class Service {}",
      "export async function runTask(a: string, b: number) {}",
      "export const fn = (x: number) => x + 1;"
    ].join("\n");

    const parsed = parseFile("src/sample.ts", content);
    expect(parsed).not.toBeNull();
    expect(parsed?.language).toBe("typescript");

    const names = parsed?.symbols.map((s) => s.name) ?? [];
    expect(names).toContain("Person");
    expect(names).toContain("Id");
    expect(names).toContain("Service");
    expect(names).toContain("runTask");
    expect(names).toContain("fn");

    const deps = parsed?.dependencies.map((d) => d.dependency) ?? [];
    expect(deps).toContain("node:fs");
    expect(deps).toContain("node:path");
  });

  it("parses Java classes, methods, and imports", () => {
    const content = [
      "package com.acme.demo;",
      "import java.util.List;",
      "",
      "public class Demo {",
      "  public String greet(String name) {",
      "    return name;",
      "  }",
      "}"
    ].join("\n");

    const parsed = parseFile("src/Demo.java", content);
    expect(parsed?.language).toBe("java");

    const nodeTypes = parsed?.symbols.map((s) => s.nodeType) ?? [];
    expect(nodeTypes).toContain("class");
    expect(nodeTypes).toContain("method");

    const deps = parsed?.dependencies.map((d) => `${d.dependencyType}:${d.dependency}`) ?? [];
    expect(deps).toContain("package:com.acme.demo");
    expect(deps).toContain("import:java.util.List");
  });

  it("parses Python classes, functions, and imports", () => {
    const content = [
      "import os",
      "from pathlib import Path",
      "",
      "class Repo:",
      "    pass",
      "",
      "def run(x, y):",
      "    return x + y"
    ].join("\n");

    const parsed = parseFile("pkg/mod.py", content);
    expect(parsed?.language).toBe("python");

    const names = parsed?.symbols.map((s) => s.name) ?? [];
    expect(names).toContain("Repo");
    expect(names).toContain("run");

    const deps = parsed?.dependencies.map((d) => d.dependency) ?? [];
    expect(deps).toContain("os");
    expect(deps).toContain("pathlib");
  });

  it("handles malformed source without throwing", () => {
    expect(() => parseFile("broken.ts", "export function bad( {")).not.toThrow();
    expect(() => parseFile("broken.java", "public class { }")).not.toThrow();
  });

  it("captures require calls and class methods in JS", () => {
    const content = [
      "const mod = require('left-pad');",
      "class Box {",
      "  area(w, h) { return w * h; }",
      "}"
    ].join("\n");

    const parsed = parseFile("pkg/sample.js", content);
    const deps = parsed?.dependencies.map((d) => `${d.dependencyType}:${d.dependency}`) ?? [];
    const symbols = parsed?.symbols.map((s) => `${s.nodeType}:${s.name}`) ?? [];

    expect(deps).toContain("require:left-pad");
    expect(symbols).toContain("class:Box");
    expect(symbols).toContain("method:area");
  });
});
