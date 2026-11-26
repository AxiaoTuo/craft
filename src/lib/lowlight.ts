import { common, createLowlight } from "lowlight";

export const craftLowlight = createLowlight(common);

export interface CodeLanguageOption {
  id: string;
  label: string;
}

export const CODE_LANGUAGE_OPTIONS: CodeLanguageOption[] = [
  { id: "typescript", label: "TypeScript" },
  { id: "javascript", label: "JavaScript" },
  { id: "rust", label: "Rust" },
  { id: "python", label: "Python" },
  { id: "json", label: "JSON" },
  { id: "bash", label: "Bash / Shell" },
  { id: "html", label: "HTML / JSX" },
  { id: "css", label: "CSS" },
  { id: "sql", label: "SQL" },
  { id: "go", label: "Go" },
  { id: "yaml", label: "YAML" },
  { id: "markdown", label: "Markdown" },
  { id: "plaintext", label: "Plain Text" },
];

export function normalizeCodeLanguage(raw: string | null | undefined): string {
  if (!raw) return "typescript";
  const lower = raw.trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    rs: "rust",
    py: "python",
    sh: "bash",
    zsh: "bash",
    shell: "bash",
    yml: "yaml",
    md: "markdown",
    txt: "plaintext",
    text: "plaintext",
  };
  const resolved = aliasMap[lower] ?? lower;
  const exists = CODE_LANGUAGE_OPTIONS.some((opt) => opt.id === resolved);
  return exists ? resolved : "plaintext";
}
