import path from "node:path";
import { parse as parseBabel } from "@babel/parser";
import { parser as pythonParser } from "@lezer/python";
import { parse as parseJava } from "java-parser";
import type { DependencyRecord, ParsedFile, SupportedLanguage, SymbolNode } from "./types.js";

const EXT_TO_LANGUAGE: Record<string, SupportedLanguage | null> = {
  ".js": "javascript",
  ".cjs": "javascript",
  ".mjs": "javascript",
  ".jsx": "javascript",
  ".es": "javascript",
  ".es6": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".cts": "typescript",
  ".mts": "typescript",
  ".java": "java",
  ".py": "python",
  ".pyw": "python",
  ".pyi": "python"
};

type MutableParseResult = {
  symbols: SymbolNode[];
  dependencies: DependencyRecord[];
};

export function detectLanguage(filePath: string): SupportedLanguage | null {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_LANGUAGE[ext] ?? null;
}

export function parseFile(filePath: string, content: string): ParsedFile | null {
  const language = detectLanguage(filePath);
  if (!language) {
    return null;
  }

  const result: MutableParseResult = {
    symbols: [],
    dependencies: []
  };

  if (language === "javascript" || language === "typescript") {
    parseJavaScriptTypeScript(filePath, language, content, result);
  } else if (language === "java") {
    parseJavaFile(filePath, language, content, result);
  } else if (language === "python") {
    parsePythonFile(filePath, language, content, result);
  }

  return {
    filePath,
    language,
    symbols: dedupeSymbols(result.symbols),
    dependencies: dedupeDependencies(result.dependencies)
  };
}

function parseJavaScriptTypeScript(
  filePath: string,
  language: SupportedLanguage,
  content: string,
  out: MutableParseResult
): void {
  try {
    const ast = parseBabel(content, {
      sourceType: "unambiguous",
      plugins: ["typescript", "jsx", "classProperties", "decorators-legacy"]
    });

    walkJsTsAst(ast as unknown as Record<string, unknown>, (node) => {
      const nodeType = stringProp(node, "type");

      if (nodeType === "ClassDeclaration") {
        const id = objectProp(node, "id");
        const className = stringProp(id, "name");
        if (className) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "class",
            name: className,
            signature: className,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (language === "typescript" && nodeType === "TSInterfaceDeclaration") {
        const id = objectProp(node, "id");
        const name = stringProp(id, "name");
        if (name) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "interface",
            name,
            signature: name,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (language === "typescript" && nodeType === "TSTypeAliasDeclaration") {
        const id = objectProp(node, "id");
        const name = stringProp(id, "name");
        if (name) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "type",
            name,
            signature: name,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (nodeType === "FunctionDeclaration") {
        const id = objectProp(node, "id");
        const name = stringProp(id, "name");
        if (name) {
          const signature = `${name}(${extractJsTsParamNames(node).join(", ")})`;
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "function",
            name,
            signature,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (nodeType === "VariableDeclarator") {
        const id = objectProp(node, "id");
        const init = objectProp(node, "init");
        const name = stringProp(id, "name");
        const initType = stringProp(init, "type");
        if (name && init && (initType === "ArrowFunctionExpression" || initType === "FunctionExpression")) {
          const signature = `${name}(${extractJsTsParamNames(init).join(", ")})`;
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "function",
            name,
            signature,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (nodeType === "ClassMethod" || nodeType === "TSDeclareMethod") {
        const key = objectProp(node, "key");
        const name = stringProp(key, "name");
        if (name) {
          const signature = `${name}(${extractJsTsParamNames(node).join(", ")})`;
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "method",
            name,
            signature,
            startLine: startLineOf(node),
            endLine: endLineOf(node)
          });
        }
      }

      if (nodeType === "ImportDeclaration") {
        const source = objectProp(node, "source");
        const dep = stringProp(source, "value");
        if (dep) {
          out.dependencies.push({
            filePath,
            dependency: dep,
            dependencyType: "import"
          });
        }
      }

      if (nodeType === "CallExpression") {
        const callee = objectProp(node, "callee");
        const calleeName = stringProp(callee, "name");
        if (calleeName !== "require") {
          return;
        }

        const args = arrayProp(node, "arguments");
        if (!args || args.length === 0) {
          return;
        }
        const firstArg = asObject(args[0]);
        const dep = stringProp(firstArg, "value");
        if (dep) {
          out.dependencies.push({
            filePath,
            dependency: dep,
            dependencyType: "require"
          });
        }
      }
    });
  } catch {
    // Fail-open: parse errors in one file should not break indexing for the workspace.
  }
}

function parseJavaFile(
  filePath: string,
  language: SupportedLanguage,
  content: string,
  out: MutableParseResult
): void {
  try {
    const cst = parseJava(content) as unknown as Record<string, unknown>;

    walkJavaCst(cst, (node) => {
      const name = stringProp(node, "name");
      const children = objectProp(node, "children");

      if (name === "normalClassDeclaration") {
        const token = firstTokenFromPath(children, ["typeIdentifier", "Identifier"]);
        if (token?.image) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "class",
            name: token.image,
            signature: token.image,
            startLine: token.startLine ?? 1,
            endLine: token.endLine ?? token.startLine ?? 1
          });
        }
      }

      if (name === "normalInterfaceDeclaration") {
        const token = firstTokenFromPath(children, ["typeIdentifier", "Identifier"]);
        if (token?.image) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "interface",
            name: token.image,
            signature: token.image,
            startLine: token.startLine ?? 1,
            endLine: token.endLine ?? token.startLine ?? 1
          });
        }
      }

      if (name === "methodDeclaration") {
        const idToken = firstTokenFromPath(children, ["methodHeader", "methodDeclarator", "Identifier"]);
        const signature = idToken ? extractJavaMethodSignature(content, idToken.startOffset ?? 0) : null;
        if (idToken?.image) {
          pushSymbol(out.symbols, {
            filePath,
            language,
            nodeType: "method",
            name: idToken.image,
            signature: signature ?? `${idToken.image}()`,
            startLine: idToken.startLine ?? 1,
            endLine: idToken.endLine ?? idToken.startLine ?? 1
          });
        }
      }

      if (name === "importDeclaration") {
        const dep = collectDottedIdentifier(children, "packageOrTypeName");
        if (dep) {
          out.dependencies.push({
            filePath,
            dependency: dep,
            dependencyType: "import"
          });
        }
      }

      if (name === "packageDeclaration") {
        const dep = collectTokens(children, "Identifier", ".");
        if (dep) {
          out.dependencies.push({
            filePath,
            dependency: dep,
            dependencyType: "package"
          });
        }
      }
    });
  } catch {
    // Fail-open for syntax-invalid files.
  }
}

function parsePythonFile(
  filePath: string,
  language: SupportedLanguage,
  content: string,
  out: MutableParseResult
): void {
  const tree = pythonParser.parse(content);
  const cursor = tree.cursor();

  do {
    const nodeName = cursor.name;
    const snippet = content.slice(cursor.from, cursor.to);

    if (nodeName === "ClassDefinition") {
      const className = /^\s*class\s+([A-Za-z_][\w]*)/m.exec(snippet)?.[1];
      if (className) {
        pushSymbol(out.symbols, {
          filePath,
          language,
          nodeType: "class",
          name: className,
          signature: className,
          startLine: lineNumberAt(content, cursor.from),
          endLine: lineNumberAt(content, cursor.to)
        });
      }
    }

    if (nodeName === "FunctionDefinition") {
      const fn = /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)/m.exec(snippet);
      if (fn?.[1]) {
        const name = fn[1];
        const args = (fn[2] ?? "").trim();
        pushSymbol(out.symbols, {
          filePath,
          language,
          nodeType: "function",
          name,
          signature: `${name}(${args})`,
          startLine: lineNumberAt(content, cursor.from),
          endLine: lineNumberAt(content, cursor.to)
        });
      }
    }

    if (nodeName === "ImportStatement") {
      const match = /^\s*import\s+(.+)$/m.exec(snippet)?.[1];
      if (match) {
        const modules = match.split(",").map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean);
        for (const mod of modules) {
          out.dependencies.push({
            filePath,
            dependency: mod,
            dependencyType: "import"
          });
        }
      }
    }

    if (nodeName === "ImportFromStatement") {
      const mod = /^\s*from\s+([A-Za-z0-9_\.]+)\s+import\s+/m.exec(snippet)?.[1];
      if (mod) {
        out.dependencies.push({
          filePath,
          dependency: mod,
          dependencyType: "from"
        });
      }
    }
  } while (cursor.next());

  // Lezer node naming for imports can vary by grammar version, so keep a reliable line-based pass.
  const importRegex = /^\s*import\s+(.+)$/gm;
  const fromRegex = /^\s*from\s+([A-Za-z0-9_\.]+)\s+import\s+/gm;
  let importMatch: RegExpExecArray | null;
  while ((importMatch = importRegex.exec(content)) !== null) {
    const modules = importMatch[1]
      .split(",")
      .map((part) => part.trim().split(/\s+as\s+/)[0])
      .filter(Boolean);
    for (const mod of modules) {
      out.dependencies.push({ filePath, dependency: mod, dependencyType: "import" });
    }
  }

  let fromMatch: RegExpExecArray | null;
  while ((fromMatch = fromRegex.exec(content)) !== null) {
    out.dependencies.push({
      filePath,
      dependency: fromMatch[1],
      dependencyType: "from"
    });
  }
}

function walkJsTsAst(node: Record<string, unknown>, visitor: (node: Record<string, unknown>) => void): void {
  const stack: Array<Record<string, unknown>> = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    visitor(current);

    for (const value of Object.values(current)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          const obj = asObject(item);
          if (obj) {
            stack.push(obj);
          }
        }
      } else {
        const obj = asObject(value);
        if (obj) {
          stack.push(obj);
        }
      }
    }
  }
}

function walkJavaCst(node: unknown, visitor: (node: Record<string, unknown>) => void): void {
  if (!node || typeof node !== "object") {
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      walkJavaCst(item, visitor);
    }
    return;
  }

  const obj = node as Record<string, unknown>;
  visitor(obj);

  for (const value of Object.values(obj)) {
    if (!value || typeof value !== "object") {
      continue;
    }
    walkJavaCst(value, visitor);
  }
}

function extractJsTsParamNames(node: Record<string, unknown>): string[] {
  const params = arrayProp(node, "params") ?? [];
  const names: string[] = [];

  for (const param of params) {
    const p = asObject(param);
    if (!p) {
      continue;
    }
    const type = stringProp(p, "type");
    if (type === "Identifier") {
      const name = stringProp(p, "name");
      if (name) {
        names.push(name);
      }
      continue;
    }

    if (type === "AssignmentPattern") {
      const left = objectProp(p, "left");
      const name = stringProp(left, "name");
      if (name) {
        names.push(name);
      }
      continue;
    }

    if (type === "RestElement") {
      const argument = objectProp(p, "argument");
      const name = stringProp(argument, "name");
      if (name) {
        names.push(`...${name}`);
      }
    }
  }

  return names;
}

function collectDottedIdentifier(children: Record<string, unknown> | null, key: string): string {
  if (!children) {
    return "";
  }

  const childNodes = asArrayOfObjects(children[key]);
  if (childNodes.length === 0) {
    return "";
  }

  const tokens = asArrayOfObjects(objectProp(childNodes[0], "children")?.Identifier);
  return tokens.map((token) => stringProp(token, "image")).filter(Boolean).join(".");
}

function collectTokens(children: Record<string, unknown> | null, tokenKey: string, separator: string): string {
  if (!children) {
    return "";
  }
  const tokens = asArrayOfObjects(children[tokenKey]);
  return tokens.map((token) => stringProp(token, "image")).filter(Boolean).join(separator);
}

function firstTokenFromPath(
  children: Record<string, unknown> | null,
  pathParts: string[]
): JavaToken | null {
  let cursor: unknown = children;
  for (const part of pathParts) {
    if (!cursor || typeof cursor !== "object") {
      return null;
    }
    const record = cursor as Record<string, unknown>;
    const value = record[part];
    if (!Array.isArray(value) || value.length === 0) {
      return null;
    }
    cursor = value[0];
    const maybeChildren = objectProp(asObject(cursor), "children");
    if (maybeChildren) {
      cursor = maybeChildren;
    }
  }

  const token = asObject(cursor);
  if (!token) {
    return null;
  }

  return {
    image: stringProp(token, "image") ?? "",
    startLine: numberProp(token, "startLine") ?? undefined,
    endLine: numberProp(token, "endLine") ?? undefined,
    startOffset: numberProp(token, "startOffset") ?? undefined
  };
}

function extractJavaMethodSignature(content: string, methodNameOffset: number): string | null {
  const suffix = content.slice(methodNameOffset);
  const match = /^([A-Za-z_][\w]*)\s*\(([^)]*)\)/.exec(suffix);
  if (!match?.[1]) {
    return null;
  }
  return `${match[1]}(${(match[2] ?? "").trim()})`;
}

function pushSymbol(out: SymbolNode[], symbol: SymbolNode): void {
  if (!symbol.name) {
    return;
  }
  out.push(symbol);
}

function startLineOf(node: Record<string, unknown>): number {
  const loc = objectProp(node, "loc");
  const start = asObject(loc?.start);
  return numberProp(start, "line") ?? 1;
}

function endLineOf(node: Record<string, unknown>): number {
  const loc = objectProp(node, "loc");
  const end = asObject(loc?.end);
  return numberProp(end, "line") ?? startLineOf(node);
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function dedupeDependencies(items: DependencyRecord[]): DependencyRecord[] {
  const seen = new Set<string>();
  const result: DependencyRecord[] = [];
  for (const item of items) {
    const key = `${item.filePath}::${item.dependencyType}::${item.dependency}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function dedupeSymbols(items: SymbolNode[]): SymbolNode[] {
  const seen = new Set<string>();
  const result: SymbolNode[] = [];
  for (const item of items) {
    const key = `${item.filePath}::${item.nodeType}::${item.name}::${item.startLine}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asArrayOfObjects(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => asObject(item)).filter((item): item is Record<string, unknown> => item !== null);
}

function stringProp(node: Record<string, unknown> | null, key: string): string | null {
  if (!node) {
    return null;
  }
  const value = node[key];
  return typeof value === "string" ? value : null;
}

function numberProp(node: Record<string, unknown> | null, key: string): number | null {
  if (!node) {
    return null;
  }
  const value = node[key];
  return typeof value === "number" ? value : null;
}

function objectProp(node: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  if (!node) {
    return null;
  }
  return asObject(node[key]);
}

function arrayProp(node: Record<string, unknown> | null, key: string): unknown[] | null {
  if (!node) {
    return null;
  }
  const value = node[key];
  return Array.isArray(value) ? value : null;
}

type JavaToken = {
  image: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
};
