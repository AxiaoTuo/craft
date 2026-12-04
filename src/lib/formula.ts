import type { TableBlockData, TableCellData } from "@/types/block";

export type FormulaErrorCode =
  | "#CYCLE!"
  | "#DIV/0!"
  | "#REF!"
  | "#NAME?"
  | "#VALUE!"
  | "#ERROR!";

export type FormulaScalar = number | string | boolean;

export interface FormulaEvalResult {
  ok: boolean;
  value: FormulaScalar;
  formatted: string;
  error?: FormulaErrorCode;
}

export function createDefaultTableData(
  rowCount = 3,
  colCount = 3
): TableBlockData {
  const safeRows = Math.max(1, rowCount);
  const safeCols = Math.max(1, colCount);
  const rows: TableCellData[][] = Array.from({ length: safeRows }, (_, r) =>
    Array.from({ length: safeCols }, (_, c) => ({
      text: r === 0 ? `列 ${c + 1}` : "",
      align: "left",
    }))
  );
  return {
    rows,
    hasHeaderRow: true,
    hasHeaderColumn: false,
    alternatingRows: true,
  };
}

export function cloneTableData(table: TableBlockData): TableBlockData {
  return {
    hasHeaderRow: Boolean(table.hasHeaderRow),
    hasHeaderColumn: Boolean(table.hasHeaderColumn),
    alternatingRows: Boolean(table.alternatingRows),
    colWidths: table.colWidths ? [...table.colWidths] : undefined,
    rows: table.rows.map((row) =>
      row.map((cell) => ({
        text: cell.text ?? "",
        ...(cell.align ? { align: cell.align } : {}),
        ...(cell.fillColor ? { fillColor: cell.fillColor } : {}),
        ...(cell.textColor ? { textColor: cell.textColor } : {}),
        ...(cell.format ? { format: cell.format } : {}),
        ...(cell.formula ? { formula: cell.formula } : {}),
      }))
    ),
  };
}

export function normalizeTableData(raw: unknown): TableBlockData {
  if (!raw || typeof raw !== "object") {
    return createDefaultTableData(3, 3);
  }
  const candidate = raw as Partial<TableBlockData> & { stripedRows?: boolean };
  const rawRows = Array.isArray(candidate.rows) ? candidate.rows : [];
  if (rawRows.length === 0) {
    return createDefaultTableData(3, 3);
  }
  const colCount = Math.max(
    1,
    ...rawRows.map((r) => (Array.isArray(r) ? r.length : 0))
  );
  const rows: TableCellData[][] = rawRows.map((row) =>
    Array.from({ length: colCount }, (_, cIdx) => {
      const cell = Array.isArray(row) ? row[cIdx] : undefined;
      return {
        text: typeof cell?.text === "string" ? cell.text : "",
        ...(cell?.align ? { align: cell.align } : {}),
        ...(cell?.fillColor ? { fillColor: cell.fillColor } : {}),
        ...(cell?.textColor ? { textColor: cell.textColor } : {}),
        ...(cell?.format ? { format: cell.format } : {}),
        ...(cell?.formula ? { formula: cell.formula } : {}),
      };
    })
  );
  return {
    rows,
    hasHeaderRow: candidate.hasHeaderRow !== false,
    hasHeaderColumn: Boolean(candidate.hasHeaderColumn),
    alternatingRows:
      candidate.alternatingRows ?? candidate.stripedRows ?? true,
    colWidths: Array.isArray(candidate.colWidths)
      ? candidate.colWidths.filter((n) => typeof n === "number" && n > 0)
      : undefined,
  };
}

export function columnIndexToLabel(colIndex: number): string {
  let n = colIndex + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseCellReference(
  raw: string
): { row: number; col: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,3})$/.exec(raw.trim());
  if (!match) return null;
  const letters = (match[1] ?? "").toUpperCase();
  const rowNum = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(rowNum) || rowNum < 1) return null;
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return { row: rowNum - 1, col: col - 1 };
}

export function formatTableCellValue(
  rawValue: FormulaScalar,
  format: TableCellData["format"] = "text"
): string {
  if (typeof rawValue === "string") {
    if (rawValue.startsWith("#")) return rawValue;
    if (format === "text") return rawValue;
    const parsed = parseStrictNumeric(rawValue);
    if (parsed === null) return rawValue;
    return formatNumberByStyle(parsed, format);
  }
  if (typeof rawValue === "boolean") {
    return rawValue ? "TRUE" : "FALSE";
  }
  if (!Number.isFinite(rawValue)) {
    return "#VALUE!";
  }
  return formatNumberByStyle(rawValue, format);
}

function formatNumberByStyle(
  num: number,
  format: TableCellData["format"] = "number"
): string {
  const clean = Math.abs(num) < 1e-12 ? 0 : num;
  switch (format) {
    case "percent": {
      const pct = clean * 100;
      const rounded = Number(pct.toFixed(2));
      return `${rounded}%`;
    }
    case "currency": {
      return `$${clean.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    }
    case "decimals":
      return clean.toFixed(2);
    case "number":
    case "text":
    default: {
      if (Number.isInteger(clean)) return String(clean);
      return String(Number(clean.toFixed(6)));
    }
  }
}

function parseStrictNumeric(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Handle percent or currency strings stored in display cells (e.g. -$50.00, +$ 50.00, $-50.00)
  const isPercent = trimmed.endsWith("%");
  const stripped = trimmed
    .replace(/^([+-])?\s*[$¥€£]\s*/, "$1")
    .replace(/%$/, "")
    .replace(/,/g, "")
    .trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(stripped)) {
    return null;
  }
  const parsed = Number(stripped);
  if (!Number.isFinite(parsed)) return null;
  return isPercent ? parsed / 100 : parsed;
}

class FormulaEvalError extends Error {
  readonly code: FormulaErrorCode;
  constructor(code: FormulaErrorCode) {
    super(code);
    this.code = code;
  }
}

type Token =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: string }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" }
  | { kind: "colon" };

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i += 1;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon" });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let str = "";
      while (j < expr.length && expr[j] !== quote) {
        str += expr[j];
        j += 1;
      }
      if (j >= expr.length) {
        throw new FormulaEvalError("#ERROR!");
      }
      tokens.push({ kind: "string", value: str });
      i = j + 1;
      continue;
    }
    const twoChar = expr.slice(i, i + 2);
    if (
      twoChar === "<=" ||
      twoChar === ">=" ||
      twoChar === "<>" ||
      twoChar === "!="
    ) {
      tokens.push({ kind: "op", value: twoChar });
      i += 2;
      continue;
    }
    if ("+-*/^=<>".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const numMatch = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(
        expr.slice(i)
      );
      if (!numMatch) {
        throw new FormulaEvalError("#ERROR!");
      }
      const numVal = Number(numMatch[0]);
      if (!Number.isFinite(numVal)) {
        throw new FormulaEvalError("#VALUE!");
      }
      tokens.push({ kind: "number", value: numVal });
      i += numMatch[0].length;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const idMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(expr.slice(i));
      if (!idMatch) {
        throw new FormulaEvalError("#NAME?");
      }
      tokens.push({ kind: "ident", value: idMatch[0] });
      i += idMatch[0].length;
      continue;
    }
    throw new FormulaEvalError("#ERROR!");
  }
  return tokens;
}

interface CellCoord {
  row: number;
  col: number;
}

type EvalArg =
  | { kind: "scalar"; value: FormulaScalar }
  | { kind: "range"; cells: CellCoord[] };

function resolveDirectionalCoords(
  keyword: string,
  curRow: number,
  curCol: number,
  rows: TableCellData[][],
  hasHeaderRow: boolean,
  hasHeaderColumn: boolean
): CellCoord[] | null {
  const upper = keyword.toUpperCase();
  const coords: CellCoord[] = [];
  if (upper === "ABOVE") {
    const minRow = hasHeaderRow && curRow > 0 ? 1 : 0;
    for (let r = minRow; r < curRow; r += 1) {
      coords.push({ row: r, col: curCol });
    }
    return coords;
  }
  if (upper === "BELOW") {
    for (let r = curRow + 1; r < rows.length; r += 1) {
      coords.push({ row: r, col: curCol });
    }
    return coords;
  }
  if (upper === "LEFT") {
    const minCol = hasHeaderColumn && curCol > 0 ? 1 : 0;
    for (let c = minCol; c < curCol; c += 1) {
      coords.push({ row: curRow, col: c });
    }
    return coords;
  }
  if (upper === "RIGHT") {
    const rowLen = rows[curRow]?.length ?? 0;
    for (let c = curCol + 1; c < rowLen; c += 1) {
      coords.push({ row: curRow, col: c });
    }
    return coords;
  }
  return null;
}

function toNumber(val: FormulaScalar): number {
  if (typeof val === "number") return val;
  if (typeof val === "boolean") return val ? 1 : 0;
  const trimmed = val.trim();
  if (trimmed === "") return 0;
  if (trimmed.startsWith("#")) {
    throw new FormulaEvalError(trimmed as FormulaErrorCode);
  }
  const n = parseStrictNumeric(trimmed);
  if (n === null) {
    throw new FormulaEvalError("#VALUE!");
  }
  return n;
}

function toBoolean(val: FormulaScalar): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const lower = val.trim().toLowerCase();
  if (lower === "true") return true;
  if (lower === "false" || lower === "") return false;
  const n = parseStrictNumeric(val);
  if (n !== null) return n !== 0;
  return true;
}

function evaluateSingleCellScalar(
  rows: TableCellData[][],
  row: number,
  col: number,
  hasHeaderRow: boolean,
  hasHeaderColumn: boolean,
  visited: Set<string>,
  cache: Map<string, FormulaScalar>
): FormulaScalar {
  if (row < 0 || row >= rows.length || col < 0 || col >= (rows[row]?.length ?? 0)) {
    throw new FormulaEvalError("#REF!");
  }
  const key = `${row}:${col}`;
  if (cache.has(key)) {
    return cache.get(key) ?? "";
  }
  if (visited.has(key)) {
    throw new FormulaEvalError("#CYCLE!");
  }

  const cell = rows[row]?.[col];
  if (!cell) return "";

  const formulaText =
    cell.formula && cell.formula.trim().startsWith("=")
      ? cell.formula.trim()
      : cell.text.trim().startsWith("=")
      ? cell.text.trim()
      : null;

  if (!formulaText) {
    const raw = cell.text ?? "";
    const num = parseStrictNumeric(raw);
    const scalar: FormulaScalar = num !== null ? num : raw;
    cache.set(key, scalar);
    return scalar;
  }

  visited.add(key);
  try {
    const val = evaluateFormulaExpression(
      formulaText.slice(1),
      rows,
      row,
      col,
      hasHeaderRow,
      hasHeaderColumn,
      visited,
      cache
    );
    cache.set(key, val);
    return val;
  } finally {
    visited.delete(key);
  }
}

function collectNumbersFromArgs(
  args: EvalArg[],
  rows: TableCellData[][],
  hasHeaderRow: boolean,
  hasHeaderColumn: boolean,
  visited: Set<string>,
  cache: Map<string, FormulaScalar>
): number[] {
  const nums: number[] = [];
  for (const arg of args) {
    if (arg.kind === "scalar") {
      if (typeof arg.value === "string" && arg.value.trim() === "") continue;
      nums.push(toNumber(arg.value));
    } else {
      for (const coord of arg.cells) {
        const val = evaluateSingleCellScalar(
          rows,
          coord.row,
          coord.col,
          hasHeaderRow,
          hasHeaderColumn,
          visited,
          cache
        );
        if (typeof val === "number") {
          nums.push(val);
        } else if (typeof val === "boolean") {
          nums.push(val ? 1 : 0);
        } else if (typeof val === "string") {
          if (val.startsWith("#")) {
            throw new FormulaEvalError(val as FormulaErrorCode);
          }
          const parsed = parseStrictNumeric(val);
          if (parsed !== null) {
            nums.push(parsed);
          }
        }
      }
    }
  }
  return nums;
}

function collectNonEmptyCountFromArgs(
  args: EvalArg[],
  rows: TableCellData[][],
  hasHeaderRow: boolean,
  hasHeaderColumn: boolean,
  visited: Set<string>,
  cache: Map<string, FormulaScalar>
): number {
  let count = 0;
  for (const arg of args) {
    if (arg.kind === "scalar") {
      if (String(arg.value).trim().length > 0) count += 1;
    } else {
      for (const coord of arg.cells) {
        const val = evaluateSingleCellScalar(
          rows,
          coord.row,
          coord.col,
          hasHeaderRow,
          hasHeaderColumn,
          visited,
          cache
        );
        if (typeof val === "string") {
          if (val.startsWith("#")) {
            throw new FormulaEvalError(val as FormulaErrorCode);
          }
          if (val.trim().length > 0) count += 1;
        } else {
          count += 1;
        }
      }
    }
  }
  return count;
}

function evaluateFormulaExpression(
  rawExpr: string,
  rows: TableCellData[][],
  curRow: number,
  curCol: number,
  hasHeaderRow: boolean,
  hasHeaderColumn: boolean,
  visited: Set<string>,
  cache: Map<string, FormulaScalar>
): FormulaScalar {
  const tokens = tokenizeFormula(rawExpr);
  if (tokens.length === 0) return "";
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const resolveArgToScalar = (arg: EvalArg): FormulaScalar => {
    if (arg.kind === "scalar") return arg.value;
    if (arg.cells.length === 1) {
      const only = arg.cells[0]!;
      return evaluateSingleCellScalar(
        rows,
        only.row,
        only.col,
        hasHeaderRow,
        hasHeaderColumn,
        visited,
        cache
      );
    }
    throw new FormulaEvalError("#VALUE!");
  };

  const parseComparison = (): EvalArg => {
    let left = parseAdditive();
    while (true) {
      const t = peek();
      if (
        t &&
        t.kind === "op" &&
        (t.value === "=" ||
          t.value === "<>" ||
          t.value === "!=" ||
          t.value === "<" ||
          t.value === "<=" ||
          t.value === ">" ||
          t.value === ">=")
      ) {
        consume();
        const right = parseAdditive();
        const lv = resolveArgToScalar(left);
        const rv = resolveArgToScalar(right);
        let boolRes = false;
        if (typeof lv === "string" && lv.startsWith("#")) {
          throw new FormulaEvalError(lv as FormulaErrorCode);
        }
        if (typeof rv === "string" && rv.startsWith("#")) {
          throw new FormulaEvalError(rv as FormulaErrorCode);
        }
        if (typeof lv === "number" || typeof rv === "number") {
          const ln = toNumber(lv);
          const rn = toNumber(rv);
          if (t.value === "=") boolRes = ln === rn;
          else if (t.value === "<>" || t.value === "!=") boolRes = ln !== rn;
          else if (t.value === "<") boolRes = ln < rn;
          else if (t.value === "<=") boolRes = ln <= rn;
          else if (t.value === ">") boolRes = ln > rn;
          else if (t.value === ">=") boolRes = ln >= rn;
        } else {
          const ls = String(lv).toLowerCase();
          const rs = String(rv).toLowerCase();
          if (t.value === "=") boolRes = ls === rs;
          else if (t.value === "<>" || t.value === "!=") boolRes = ls !== rs;
          else if (t.value === "<") boolRes = ls < rs;
          else if (t.value === "<=") boolRes = ls <= rs;
          else if (t.value === ">") boolRes = ls > rs;
          else if (t.value === ">=") boolRes = ls >= rs;
        }
        left = { kind: "scalar", value: boolRes };
      } else {
        break;
      }
    }
    return left;
  };

  const parseAdditive = (): EvalArg => {
    let left = parseMultiplicative();
    while (true) {
      const t = peek();
      if (t && t.kind === "op" && (t.value === "+" || t.value === "-")) {
        consume();
        const right = parseMultiplicative();
        const l = toNumber(resolveArgToScalar(left));
        const r = toNumber(resolveArgToScalar(right));
        left = { kind: "scalar", value: t.value === "+" ? l + r : l - r };
      } else {
        break;
      }
    }
    return left;
  };

  const parseMultiplicative = (): EvalArg => {
    let left = parsePower();
    while (true) {
      const t = peek();
      if (t && t.kind === "op" && (t.value === "*" || t.value === "/")) {
        consume();
        const right = parsePower();
        const l = toNumber(resolveArgToScalar(left));
        const r = toNumber(resolveArgToScalar(right));
        if (t.value === "/") {
          if (r === 0) throw new FormulaEvalError("#DIV/0!");
          left = { kind: "scalar", value: l / r };
        } else {
          left = { kind: "scalar", value: l * r };
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): EvalArg => {
    const base = parseUnary();
    const t = peek();
    if (t && t.kind === "op" && t.value === "^") {
      consume();
      const exp = parsePower();
      const l = toNumber(resolveArgToScalar(base));
      const r = toNumber(resolveArgToScalar(exp));
      return { kind: "scalar", value: Math.pow(l, r) };
    }
    return base;
  };

  const parseUnary = (): EvalArg => {
    const t = peek();
    if (t && t.kind === "op" && (t.value === "+" || t.value === "-")) {
      consume();
      const operand = parseUnary();
      const num = toNumber(resolveArgToScalar(operand));
      return { kind: "scalar", value: t.value === "-" ? -num : num };
    }
    return parsePrimary();
  };

  const invokeFunction = (fnName: string, args: EvalArg[]): FormulaScalar => {
    const upper = fnName.toUpperCase();
    if (upper === "IF") {
      if (args.length < 2 || args.length > 3) {
        throw new FormulaEvalError("#VALUE!");
      }
      const cond = toBoolean(resolveArgToScalar(args[0]!));
      if (cond) {
        return resolveArgToScalar(args[1]!);
      }
      return args[2] ? resolveArgToScalar(args[2]) : false;
    }

    if (upper === "COUNTA") {
      return collectNonEmptyCountFromArgs(
        args,
        rows,
        hasHeaderRow,
        hasHeaderColumn,
        visited,
        cache
      );
    }

    if (upper === "COUNT") {
      return collectNumbersFromArgs(
        args,
        rows,
        hasHeaderRow,
        hasHeaderColumn,
        visited,
        cache
      ).length;
    }

    if (upper === "ABS") {
      if (args.length !== 1) throw new FormulaEvalError("#VALUE!");
      return Math.abs(toNumber(resolveArgToScalar(args[0]!)));
    }

    if (upper === "INT") {
      if (args.length !== 1) throw new FormulaEvalError("#VALUE!");
      return Math.floor(toNumber(resolveArgToScalar(args[0]!)));
    }

    if (upper === "SIGN") {
      if (args.length !== 1) throw new FormulaEvalError("#VALUE!");
      return Math.sign(toNumber(resolveArgToScalar(args[0]!)));
    }

    if (upper === "ROUND") {
      if (args.length < 1 || args.length > 2) {
        throw new FormulaEvalError("#VALUE!");
      }
      const val = toNumber(resolveArgToScalar(args[0]!));
      const digits = args[1]
        ? Math.trunc(toNumber(resolveArgToScalar(args[1])))
        : 0;
      const factor = Math.pow(10, digits);
      if (!Number.isFinite(factor) || factor === 0) {
        throw new FormulaEvalError("#VALUE!");
      }
      return Math.round(val * factor) / factor;
    }

    const nums = collectNumbersFromArgs(
      args,
      rows,
      hasHeaderRow,
      hasHeaderColumn,
      visited,
      cache
    );

    if (upper === "SUM") {
      return nums.reduce((acc, n) => acc + n, 0);
    }
    if (upper === "AVERAGE" || upper === "AVG") {
      if (nums.length === 0) throw new FormulaEvalError("#DIV/0!");
      return nums.reduce((acc, n) => acc + n, 0) / nums.length;
    }
    if (upper === "MIN") {
      if (nums.length === 0) return 0;
      return Math.min(...nums);
    }
    if (upper === "MAX") {
      if (nums.length === 0) return 0;
      return Math.max(...nums);
    }
    if (upper === "MEDIAN") {
      if (nums.length === 0) throw new FormulaEvalError("#VALUE!");
      const sorted = [...nums].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      if (sorted.length % 2 === 1) return sorted[mid]!;
      return (sorted[mid - 1]! + sorted[mid]!) / 2;
    }
    if (upper === "PRODUCT") {
      if (nums.length === 0) return 0;
      return nums.reduce((acc, n) => acc * n, 1);
    }

    throw new FormulaEvalError("#NAME?");
  };

  const parsePrimary = (): EvalArg => {
    const t = peek();
    if (!t) throw new FormulaEvalError("#ERROR!");

    if (t.kind === "number") {
      consume();
      return { kind: "scalar", value: t.value };
    }
    if (t.kind === "string") {
      consume();
      return { kind: "scalar", value: t.value };
    }
    if (t.kind === "lparen") {
      consume();
      const inner = parseComparison();
      const close = consume();
      if (!close || close.kind !== "rparen") {
        throw new FormulaEvalError("#ERROR!");
      }
      return inner;
    }
    if (t.kind === "ident") {
      consume();
      const next = peek();
      // Function call: IDENT(...)
      if (next && next.kind === "lparen") {
        consume();
        const args: EvalArg[] = [];
        const maybeClose = peek();
        if (maybeClose && maybeClose.kind === "rparen") {
          consume();
        } else {
          while (true) {
            args.push(parseComparison());
            const sep = peek();
            if (sep && sep.kind === "comma") {
              consume();
              continue;
            }
            if (sep && sep.kind === "rparen") {
              consume();
              break;
            }
            throw new FormulaEvalError("#ERROR!");
          }
        }
        return { kind: "scalar", value: invokeFunction(t.value, args) };
      }

      // Range: A1:B4
      if (next && next.kind === "colon") {
        consume();
        const endTok = consume();
        if (!endTok || endTok.kind !== "ident") {
          throw new FormulaEvalError("#REF!");
        }
        const startRef = parseCellReference(t.value);
        const endRef = parseCellReference(endTok.value);
        if (!startRef || !endRef) {
          throw new FormulaEvalError("#REF!");
        }
        const rMin = Math.min(startRef.row, endRef.row);
        const rMax = Math.max(startRef.row, endRef.row);
        const cMin = Math.min(startRef.col, endRef.col);
        const cMax = Math.max(startRef.col, endRef.col);
        const cells: CellCoord[] = [];
        for (let r = rMin; r <= rMax; r += 1) {
          for (let c = cMin; c <= cMax; c += 1) {
            if (r >= rows.length || c >= (rows[r]?.length ?? 0)) {
              throw new FormulaEvalError("#REF!");
            }
            cells.push({ row: r, col: c });
          }
        }
        return { kind: "range", cells };
      }

      // Directional keywords: ABOVE, BELOW, LEFT, RIGHT
      const dirCoords = resolveDirectionalCoords(
        t.value,
        curRow,
        curCol,
        rows,
        hasHeaderRow,
        hasHeaderColumn
      );
      if (dirCoords !== null) {
        return { kind: "range", cells: dirCoords };
      }

      // Constants
      const upper = t.value.toUpperCase();
      if (upper === "PI") return { kind: "scalar", value: Math.PI };
      if (upper === "E") return { kind: "scalar", value: Math.E };
      if (upper === "TRUE") return { kind: "scalar", value: true };
      if (upper === "FALSE") return { kind: "scalar", value: false };

      // Single cell reference: A1
      const cellRef = parseCellReference(t.value);
      if (cellRef) {
        return {
          kind: "scalar",
          value: evaluateSingleCellScalar(
            rows,
            cellRef.row,
            cellRef.col,
            hasHeaderRow,
            hasHeaderColumn,
            visited,
            cache
          ),
        };
      }

      throw new FormulaEvalError("#NAME?");
    }

    throw new FormulaEvalError("#ERROR!");
  };

  const resultArg = parseComparison();
  if (pos < tokens.length) {
    throw new FormulaEvalError("#ERROR!");
  }
  return resolveArgToScalar(resultArg);
}

export function evaluateCellFormula(
  rows: TableCellData[][],
  row: number,
  col: number,
  hasHeaderRow = true,
  hasHeaderColumn = false
): FormulaEvalResult {
  const cell = rows[row]?.[col];
  if (!cell) {
    return { ok: false, value: "#REF!", formatted: "#REF!", error: "#REF!" };
  }
  const formulaSource =
    cell.formula && cell.formula.trim().startsWith("=")
      ? cell.formula.trim()
      : cell.text.trim().startsWith("=")
      ? cell.text.trim()
      : null;
  if (!formulaSource) {
    const formatted = formatTableCellValue(cell.text ?? "", cell.format);
    return { ok: true, value: cell.text ?? "", formatted };
  }

  const visited = new Set<string>([`${row}:${col}`]);
  const cache = new Map<string, FormulaScalar>();
  try {
    const val = evaluateFormulaExpression(
      formulaSource.slice(1),
      rows,
      row,
      col,
      hasHeaderRow,
      hasHeaderColumn,
      visited,
      cache
    );
    const fmt =
      cell.format && cell.format !== "text" ? cell.format : "number";
    return {
      ok: true,
      value: val,
      formatted: formatTableCellValue(val, fmt),
    };
  } catch (err) {
    const code: FormulaErrorCode =
      err instanceof FormulaEvalError ? err.code : "#ERROR!";
    return {
      ok: false,
      value: code,
      formatted: code,
      error: code,
    };
  }
}

export function evaluateTableFormulas(
  tableData: TableBlockData
): TableBlockData {
  const next = cloneTableData(tableData);
  const visited = new Set<string>();
  const cache = new Map<string, FormulaScalar>();

  for (let r = 0; r < next.rows.length; r += 1) {
    const row = next.rows[r]!;
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c]!;
      const rawFormula =
        cell.formula && cell.formula.trim().startsWith("=")
          ? cell.formula.trim()
          : cell.text.trim().startsWith("=")
          ? cell.text.trim()
          : null;
      if (!rawFormula) continue;
      cell.formula = rawFormula;
      visited.clear();
      try {
        const val = evaluateSingleCellScalar(
          next.rows,
          r,
          c,
          next.hasHeaderRow,
          next.hasHeaderColumn,
          visited,
          cache
        );
        const fmt =
          cell.format && cell.format !== "text" ? cell.format : "number";
        cell.text = formatTableCellValue(val, fmt);
      } catch (err) {
        cell.text = err instanceof FormulaEvalError ? err.code : "#ERROR!";
      }
    }
  }
  return next;
}

function remapSingleCellRow(
  colPart: string,
  rowDollar: string,
  rowStr: string,
  oldToNewRow: Map<number, number>
): string {
  const oldRowIdx = Number.parseInt(rowStr, 10) - 1;
  const mapped = oldToNewRow.get(oldRowIdx);
  const nextRowNum = mapped !== undefined ? mapped + 1 : oldRowIdx + 1;
  return `${colPart}${rowDollar}${nextRowNum}`;
}

export function remapFormulaRowReferences(
  formula: string,
  oldToNewRow: Map<number, number>
): string {
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i] ?? "";
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < formula.length && formula[j] !== quote) {
        j += 1;
      }
      if (j < formula.length) j += 1;
      out += formula.slice(i, j);
      i = j;
      continue;
    }

    const prevCh = i > 0 ? formula[i - 1] ?? "" : "";
    const isBoundaryBefore = !/[A-Za-z0-9_$]/.test(prevCh);
    if (isBoundaryBefore) {
      const rest = formula.slice(i);
      const rangeMatch =
        /^(\$?[A-Za-z]{1,3})(\$?)([1-9]\d{0,3}):(\$?[A-Za-z]{1,3})(\$?)([1-9]\d{0,3})(?![A-Za-z0-9_(])/.exec(
          rest
        );
      if (rangeMatch) {
        const [, c1, d1, r1Str, c2, d2, r2Str] = rangeMatch;
        const r1 = Number.parseInt(r1Str ?? "1", 10) - 1;
        const r2 = Number.parseInt(r2Str ?? "1", 10) - 1;
        if (r1 === r2) {
          out += `${remapSingleCellRow(c1 ?? "", d1 ?? "", r1Str ?? "1", oldToNewRow)}:${remapSingleCellRow(c2 ?? "", d2 ?? "", r2Str ?? "1", oldToNewRow)}`;
        } else {
          const lo = Math.min(r1, r2);
          const hi = Math.max(r1, r2);
          let minMapped = Number.POSITIVE_INFINITY;
          let maxMapped = Number.NEGATIVE_INFINITY;
          for (let r = lo; r <= hi; r += 1) {
            const m = oldToNewRow.get(r) ?? r;
            if (m < minMapped) minMapped = m;
            if (m > maxMapped) maxMapped = m;
          }
          const firstRow = r1 <= r2 ? minMapped + 1 : maxMapped + 1;
          const secondRow = r1 <= r2 ? maxMapped + 1 : minMapped + 1;
          out += `${c1 ?? ""}${d1 ?? ""}${firstRow}:${c2 ?? ""}${d2 ?? ""}${secondRow}`;
        }
        i += rangeMatch[0].length;
        continue;
      }

      const cellMatch =
        /^(\$?[A-Za-z]{1,3})(\$?)([1-9]\d{0,3})(?![A-Za-z0-9_(])/.exec(rest);
      if (cellMatch) {
        const [, colPart, rowDollar, rowStr] = cellMatch;
        out += remapSingleCellRow(
          colPart ?? "",
          rowDollar ?? "",
          rowStr ?? "1",
          oldToNewRow
        );
        i += cellMatch[0].length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }
  return out;
}

export function sortTableByColumn(
  tableData: TableBlockData,
  colIdx: number,
  asc = true
): TableBlockData {
  const next = cloneTableData(tableData);
  const startRow = next.hasHeaderRow ? 1 : 0;
  const head = next.rows.slice(0, startRow).map((row, rIdx) => ({
    row,
    oldRowIdx: rIdx,
  }));
  const body = next.rows.slice(startRow).map((row, offset) => ({
    row,
    oldRowIdx: startRow + offset,
  }));

  body.sort((entryA, entryB) => {
    const aTxt = (entryA.row[colIdx]?.text ?? "").trim();
    const bTxt = (entryB.row[colIdx]?.text ?? "").trim();
    if (!aTxt && !bTxt) return 0;
    if (!aTxt) return 1;
    if (!bTxt) return -1;
    const aNum = parseStrictNumeric(aTxt);
    const bNum = parseStrictNumeric(bTxt);
    if (aNum !== null && bNum !== null) {
      return asc ? aNum - bNum : bNum - aNum;
    }
    return asc
      ? aTxt.localeCompare(bTxt, "zh-Hans-CN")
      : bTxt.localeCompare(aTxt, "zh-Hans-CN");
  });

  const orderedEntries = [...head, ...body];
  const oldToNewRow = new Map<number, number>();
  orderedEntries.forEach((entry, newIdx) => {
    oldToNewRow.set(entry.oldRowIdx, newIdx);
  });

  next.rows = orderedEntries.map((entry) =>
    entry.row.map((cell) => {
      const updated = { ...cell };
      if (updated.formula && updated.formula.trim().startsWith("=")) {
        updated.formula = remapFormulaRowReferences(
          updated.formula,
          oldToNewRow
        );
      } else if (updated.text.trim().startsWith("=")) {
        updated.text = remapFormulaRowReferences(updated.text, oldToNewRow);
      }
      return updated;
    })
  );

  return evaluateTableFormulas(next);
}

export function serializeTableToMarkdownText(tableData: TableBlockData): string {
  const rows = tableData.rows ?? [];
  if (rows.length === 0) return "";
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  const lines: string[] = [];
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    const cells: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const text = (row[c]?.text ?? "")
        .replace(/\\/g, "\\\\")
        .replace(/\|/g, "\\|")
        .replace(/\n/g, " ");
      cells.push(text);
    }
    lines.push(`| ${cells.join(" | ")} |`);
    if (r === 0 && tableData.hasHeaderRow) {
      const seps: string[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const align = row[c]?.align ?? "left";
        seps.push(
          align === "center" ? ":---:" : align === "right" ? "---:" : "---"
        );
      }
      lines.push(`| ${seps.join(" | ")} |`);
    }
  }
  return lines.join("\n");
}
