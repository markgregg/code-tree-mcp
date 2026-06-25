export type SupportedLanguage = "javascript" | "typescript" | "java" | "python";

export type NodeType =
  | "module"
  | "class"
  | "interface"
  | "type"
  | "function"
  | "method";

export interface SymbolNode {
  filePath: string;
  language: SupportedLanguage;
  nodeType: NodeType;
  name: string;
  signature: string;
  startLine: number;
  endLine: number;
}

export interface DependencyRecord {
  filePath: string;
  dependency: string;
  dependencyType: "import" | "require" | "from" | "package";
}

export interface ParsedFile {
  filePath: string;
  language: SupportedLanguage;
  symbols: SymbolNode[];
  dependencies: DependencyRecord[];
}
