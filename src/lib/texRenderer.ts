/**
 * Pure TypeScript Zero-Network Offline TeX-to-MathML Renderer.
 * Produces semantic MathML (`<math xmlns="http://www.w3.org/1998/Math/MathML">`)
 * supported natively by WebKit/WKWebView & Chromium without external fonts or CDN scripts.
 */

export interface TexRenderResult {
  ok: boolean;
  mathml: string;
  error?: string;
}

const GREEK_MAP: Record<string, string> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
};

const OPERATOR_SYMBOLS: Record<string, string> = {
  pm: "±",
  mp: "∓",
  times: "×",
  div: "÷",
  cdot: "·",
  ast: "∗",
  star: "⋆",
  circ: "∘",
  bullet: "•",
  oplus: "⊕",
  otimes: "⊗",
  ominus: "⊖",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  neq: "≠",
  ne: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  propto: "∝",
  ll: "≪",
  gg: "≫",
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  nexists: "∄",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  setminus: "∖",
  emptyset: "∅",
  varnothing: "∅",
  land: "∧",
  lor: "∨",
  lnot: "¬",
  neg: "¬",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  gets: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  implies: "⟹",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  iff: "⟺",
  mapsto: "↦",
  uparrow: "↑",
  downarrow: "↓",
  dots: "…",
  ldots: "…",
  cdots: "⋯",
  vdots: "⋮",
  ddots: "⋱",
  prime: "′",
  angle: "∠",
  triangle: "△",
  perp: "⊥",
  parallel: "∥",
  hbar: "ℏ",
  ell: "ℓ",
  Re: "ℜ",
  Im: "ℑ",
  aleph: "ℵ",
};

const BIG_OPERATORS: Record<string, string> = {
  sum: "∑",
  prod: "∏",
  coprod: "∐",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  oint: "∮",
  bigcup: "⋃",
  bigcap: "⋂",
  bigoplus: "⨁",
  bigotimes: "⨂",
};

const NAMED_FUNCTIONS = new Set([
  "lim",
  "limsup",
  "liminf",
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "lg",
  "exp",
  "max",
  "min",
  "sup",
  "inf",
  "arg",
  "det",
  "dim",
  "gcd",
  "ker",
  "deg",
  "hom",
  "Pr",
]);

const UNDER_OVER_FUNCS = new Set(["lim", "limsup", "liminf", "max", "min", "sup", "inf"]);

const BLACKBOARD_MAP: Record<string, string> = {
  R: "ℝ",
  N: "ℕ",
  Z: "ℤ",
  Q: "ℚ",
  C: "ℂ",
  P: "ℙ",
  E: "𝔼",
  F: "𝔽",
};

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

class TexSyntaxError extends Error {
  constructor(message: string) {
    super(message);
  }
}

class TexParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos] ?? "")) {
      this.pos += 1;
    }
  }

  private peek(): string {
    return this.src[this.pos] ?? "";
  }

  private consume(): string {
    const ch = this.src[this.pos] ?? "";
    this.pos += 1;
    return ch;
  }

  private readCommandName(): string {
    if (this.pos >= this.src.length) {
      throw new TexSyntaxError("结尾处存在孤立的反斜杠 '\\'");
    }
    const first = this.src[this.pos] ?? "";
    if (!/[A-Za-z]/.test(first)) {
      this.pos += 1;
      return first;
    }
    let name = "";
    while (this.pos < this.src.length && /[A-Za-z]/.test(this.src[this.pos] ?? "")) {
      name += this.src[this.pos];
      this.pos += 1;
    }
    return name;
  }

  private readRawBracedText(): string {
    this.skipWs();
    if (this.peek() !== "{") {
      throw new TexSyntaxError("期望 '{' 包裹参数");
    }
    this.consume();
    let depth = 1;
    let out = "";
    while (this.pos < this.src.length && depth > 0) {
      const ch = this.consume();
      if (ch === "\\" && this.pos < this.src.length) {
        out += ch + this.consume();
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
      out += ch;
    }
    if (depth !== 0) {
      throw new TexSyntaxError("缺少闭合花括号 '}'");
    }
    return out;
  }

  private readOptionalBracket(): string | null {
    this.skipWs();
    if (this.peek() !== "[") return null;
    this.consume();
    let depth = 1;
    let out = "";
    while (this.pos < this.src.length && depth > 0) {
      const ch = this.consume();
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) break;
      }
      out += ch;
    }
    if (depth !== 0) {
      throw new TexSyntaxError("缺少闭合方括号 ']'");
    }
    return out;
  }

  parseSequence(stopTokens: string[] = []): { mathml: string; stopMatched?: string } {
    const parts: string[] = [];

    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.pos >= this.src.length) break;

      for (const stop of stopTokens) {
        if (this.src.startsWith(stop, this.pos)) {
          return { mathml: this.wrapRow(parts), stopMatched: stop };
        }
      }

      const ch = this.peek();
      if (ch === "}") {
        if (stopTokens.includes("}")) {
          return { mathml: this.wrapRow(parts), stopMatched: "}" };
        }
        throw new TexSyntaxError("多余的闭合花括号 '}'");
      }

      const atom = this.parseAtomWithScripts();
      if (atom) parts.push(atom);
    }

    if (stopTokens.includes("}")) {
      throw new TexSyntaxError("缺少闭合花括号 '}'");
    }
    return { mathml: this.wrapRow(parts) };
  }

  private wrapRow(parts: string[]): string {
    if (parts.length === 0) return "<mrow></mrow>";
    if (parts.length === 1) return parts[0]!;
    return `<mrow>${parts.join("")}</mrow>`;
  }

  private parseAtomWithScripts(): string {
    const baseInfo = this.parseAtom();
    let sub: string | null = null;
    let sup: string | null = null;

    while (this.pos < this.src.length) {
      this.skipWs();
      const ch = this.peek();
      if (ch === "_" && sub === null) {
        this.consume();
        sub = this.parseRequiredArg();
      } else if (ch === "^" && sup === null) {
        this.consume();
        sup = this.parseRequiredArg();
      } else {
        break;
      }
    }

    if (sub === null && sup === null) {
      return baseInfo.mathml;
    }

    if (baseInfo.isUnderOver) {
      if (sub !== null && sup !== null) {
        return `<munderover>${baseInfo.mathml}${sub}${sup}</munderover>`;
      }
      if (sub !== null) {
        return `<munder>${baseInfo.mathml}${sub}</munder>`;
      }
      return `<mover>${baseInfo.mathml}${sup!}</mover>`;
    }

    if (sub !== null && sup !== null) {
      return `<msubsup>${baseInfo.mathml}${sub}${sup}</msubsup>`;
    }
    if (sub !== null) {
      return `<msub>${baseInfo.mathml}${sub}</msub>`;
    }
    return `<msup>${baseInfo.mathml}${sup!}</msup>`;
  }

  private parseRequiredArg(): string {
    this.skipWs();
    if (this.pos >= this.src.length) {
      throw new TexSyntaxError("缺少参数内容");
    }
    if (this.peek() === "{") {
      this.consume();
      const inner = this.parseSequence(["}"]);
      if (this.peek() !== "}") {
        throw new TexSyntaxError("缺少闭合花括号 '}'");
      }
      this.consume();
      return inner.mathml;
    }
    return this.parseAtom().mathml;
  }

  private parseAtom(): { mathml: string; isUnderOver?: boolean } {
    this.skipWs();
    const ch = this.peek();
    if (!ch) return { mathml: "" };

    if (ch === "{") {
      this.consume();
      const inner = this.parseSequence(["}"]);
      if (this.peek() !== "}") {
        throw new TexSyntaxError("缺少闭合花括号 '}'");
      }
      this.consume();
      return { mathml: inner.mathml };
    }

    if (ch === "\\") {
      this.consume();
      const cmd = this.readCommandName();
      return this.parseCommand(cmd);
    }

    if (/[0-9]/.test(ch)) {
      let num = "";
      while (
        this.pos < this.src.length &&
        /[0-9.]/.test(this.src[this.pos] ?? "")
      ) {
        num += this.consume();
      }
      return { mathml: `<mn>${escapeXml(num)}</mn>` };
    }

    if (/[A-Za-z]/.test(ch)) {
      this.consume();
      return { mathml: `<mi>${escapeXml(ch)}</mi>` };
    }

    if ("+-=<>*/!(),.|[]:;?".includes(ch)) {
      this.consume();
      return { mathml: `<mo>${escapeXml(ch)}</mo>` };
    }

    // Any other Unicode symbol
    this.consume();
    return { mathml: `<mtext>${escapeXml(ch)}</mtext>` };
  }

  private parseCommand(cmd: string): { mathml: string; isUnderOver?: boolean } {
    if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
      const num = this.parseRequiredArg();
      const den = this.parseRequiredArg();
      return { mathml: `<mfrac>${num}${den}</mfrac>` };
    }

    if (cmd === "binom") {
      const n = this.parseRequiredArg();
      const k = this.parseRequiredArg();
      return {
        mathml: `<mrow><mo>(</mo><mfrac linethickness="0">${n}${k}</mfrac><mo>)</mo></mrow>`,
      };
    }

    if (cmd === "sqrt") {
      const idxRaw = this.readOptionalBracket();
      const body = this.parseRequiredArg();
      if (idxRaw !== null) {
        const idx = new TexParser(idxRaw).parseSequence().mathml;
        return { mathml: `<mroot>${body}${idx}</mroot>` };
      }
      return { mathml: `<msqrt>${body}</msqrt>` };
    }

    if (cmd === "text" || cmd === "textrm" || cmd === "mbox") {
      const txt = this.readRawBracedText().replace(/\\([_{}%$&#])/g, "$1");
      return { mathml: `<mtext>${escapeXml(txt)}</mtext>` };
    }

    if (
      cmd === "mathrm" ||
      cmd === "operatorname" ||
      cmd === "mathbf" ||
      cmd === "boldsymbol" ||
      cmd === "mathit" ||
      cmd === "mathcal"
    ) {
      const txt = this.readRawBracedText();
      const variant =
        cmd === "mathbf" || cmd === "boldsymbol"
          ? ' mathvariant="bold"'
          : cmd === "mathrm" || cmd === "operatorname"
          ? ' mathvariant="normal"'
          : cmd === "mathcal"
          ? ' mathvariant="script"'
          : "";
      return { mathml: `<mi${variant}>${escapeXml(txt)}</mi>` };
    }

    if (cmd === "mathbb") {
      const txt = this.readRawBracedText().trim();
      const mapped = txt
        .split("")
        .map((c) => BLACKBOARD_MAP[c] ?? c)
        .join("");
      return { mathml: `<mi mathvariant="double-struck">${escapeXml(mapped)}</mi>` };
    }

    if (cmd === "overline" || cmd === "bar") {
      const body = this.parseRequiredArg();
      return { mathml: `<mover accent="true">${body}<mo>¯</mo></mover>` };
    }

    if (cmd === "hat") {
      const body = this.parseRequiredArg();
      return { mathml: `<mover accent="true">${body}<mo>^</mo></mover>` };
    }

    if (cmd === "vec") {
      const body = this.parseRequiredArg();
      return { mathml: `<mover accent="true">${body}<mo>→</mo></mover>` };
    }

    if (cmd === "underline") {
      const body = this.parseRequiredArg();
      return { mathml: `<munder accentunder="true">${body}<mo>_</mo></munder>` };
    }

    if (cmd === "left") {
      this.skipWs();
      const openDelim = this.readDelimiter();
      const inner = this.parseSequence(["\\right"]);
      if (!this.src.startsWith("\\right", this.pos)) {
        throw new TexSyntaxError("\\left 缺少对应的 \\right");
      }
      this.pos += "\\right".length;
      this.skipWs();
      const closeDelim = this.readDelimiter();
      const openEl = openDelim ? `<mo stretchy="true">${escapeXml(openDelim)}</mo>` : "";
      const closeEl = closeDelim ? `<mo stretchy="true">${escapeXml(closeDelim)}</mo>` : "";
      return { mathml: `<mrow>${openEl}${inner.mathml}${closeEl}</mrow>` };
    }

    if (cmd === "begin") {
      const env = this.readRawBracedText().trim();
      return this.parseEnvironment(env);
    }

    if (cmd === "," || cmd === ":" || cmd === ";" || cmd === " ") {
      return { mathml: `<mspace width="0.22em"/>` };
    }
    if (cmd === "quad") {
      return { mathml: `<mspace width="1em"/>` };
    }
    if (cmd === "qquad") {
      return { mathml: `<mspace width="2em"/>` };
    }
    if (cmd === "!" ) {
      return { mathml: `<mspace width="-0.15em"/>` };
    }
    if (
      cmd === "{" ||
      cmd === "}" ||
      cmd === "%" ||
      cmd === "$" ||
      cmd === "#" ||
      cmd === "_" ||
      cmd === "&"
    ) {
      return { mathml: `<mo>${escapeXml(cmd)}</mo>` };
    }

    if (GREEK_MAP[cmd]) {
      return { mathml: `<mi>${GREEK_MAP[cmd]}</mi>` };
    }
    if (BIG_OPERATORS[cmd]) {
      return {
        mathml: `<mo largeop="true" movablelimits="true">${BIG_OPERATORS[cmd]}</mo>`,
        isUnderOver: cmd === "sum" || cmd === "prod" || cmd === "coprod" || cmd === "bigcup" || cmd === "bigcap",
      };
    }
    if (OPERATOR_SYMBOLS[cmd]) {
      return { mathml: `<mo>${OPERATOR_SYMBOLS[cmd]}</mo>` };
    }
    if (NAMED_FUNCTIONS.has(cmd)) {
      return {
        mathml: `<mi mathvariant="normal">${escapeXml(cmd)}</mi>`,
        isUnderOver: UNDER_OVER_FUNCS.has(cmd),
      };
    }

    // Unknown command: render cleanly as upright text identifier rather than throwing
    return { mathml: `<mi mathvariant="normal">\\${escapeXml(cmd)}</mi>` };
  }

  private readDelimiter(): string {
    const ch = this.peek();
    if (!ch) throw new TexSyntaxError("\\left/\\right 缺少定界符");
    if (ch === ".") {
      this.consume();
      return "";
    }
    if (ch === "\\") {
      this.consume();
      const cmd = this.readCommandName();
      if (cmd === "{" || cmd === "}") return cmd;
      if (cmd === "langle") return "⟨";
      if (cmd === "rangle") return "⟩";
      if (cmd === "lvert" || cmd === "|") return "‖";
      return OPERATOR_SYMBOLS[cmd] ?? cmd;
    }
    return this.consume();
  }

  private splitEnvironmentRowsAndCols(innerRaw: string): string[][] {
    const rows: string[][] = [];
    let curRow: string[] = [];
    let curCell = "";
    let braceDepth = 0;
    let envDepth = 0;
    let i = 0;

    while (i < innerRaw.length) {
      const ch = innerRaw[i] ?? "";
      if (ch === "\\" && i + 1 < innerRaw.length) {
        if (innerRaw.startsWith("\\begin{", i)) {
          const closeIdx = innerRaw.indexOf("}", i + "\\begin{".length);
          if (closeIdx !== -1) {
            envDepth += 1;
            curCell += innerRaw.slice(i, closeIdx + 1);
            i = closeIdx + 1;
            continue;
          }
        }
        if (innerRaw.startsWith("\\end{", i)) {
          const closeIdx = innerRaw.indexOf("}", i + "\\end{".length);
          if (closeIdx !== -1) {
            envDepth = Math.max(0, envDepth - 1);
            curCell += innerRaw.slice(i, closeIdx + 1);
            i = closeIdx + 1;
            continue;
          }
        }
        if (innerRaw[i + 1] === "\\") {
          if (braceDepth === 0 && envDepth === 0) {
            curRow.push(curCell);
            rows.push(curRow);
            curRow = [];
            curCell = "";
            i += 2;
            continue;
          }
          curCell += "\\\\";
          i += 2;
          continue;
        }
        curCell += ch + (innerRaw[i + 1] ?? "");
        i += 2;
        continue;
      }

      if (ch === "{") {
        braceDepth += 1;
        curCell += ch;
        i += 1;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        curCell += ch;
        i += 1;
        continue;
      }
      if (ch === "&" && braceDepth === 0 && envDepth === 0) {
        curRow.push(curCell);
        curCell = "";
        i += 1;
        continue;
      }

      curCell += ch;
      i += 1;
    }

    curRow.push(curCell);
    rows.push(curRow);
    return rows;
  }

  private parseEnvironment(env: string): { mathml: string } {
    const beginMarker = `\\begin{${env}}`;
    const endMarker = `\\end{${env}}`;
    let scan = this.pos;
    let envDepth = 1;
    let endIdx = -1;

    while (scan < this.src.length) {
      if (this.src[scan] === "\\") {
        if (this.src.startsWith(beginMarker, scan)) {
          envDepth += 1;
          scan += beginMarker.length;
          continue;
        }
        if (this.src.startsWith(endMarker, scan)) {
          envDepth -= 1;
          if (envDepth === 0) {
            endIdx = scan;
            break;
          }
          scan += endMarker.length;
          continue;
        }
        scan += Math.min(2, this.src.length - scan);
        continue;
      }
      scan += 1;
    }

    if (endIdx === -1) {
      throw new TexSyntaxError(`环境 \\begin{${env}} 缺少 \\end{${env}}`);
    }
    const innerRaw = this.src.slice(this.pos, endIdx);
    this.pos = endIdx + endMarker.length;

    const grid = this.splitEnvironmentRowsAndCols(innerRaw);
    const rowsXml = grid
      .map((colsRaw) => {
        const cellsXml = colsRaw
          .map((cellStr) => {
            const parsed = new TexParser(cellStr).parseSequence();
            return `<mtd>${parsed.mathml}</mtd>`;
          })
          .join("");
        return `<mtr>${cellsXml}</mtr>`;
      })
      .join("");

    const tableXml = `<mtable>${rowsXml}</mtable>`;
    switch (env) {
      case "pmatrix":
        return { mathml: `<mrow><mo>(</mo>${tableXml}<mo>)</mo></mrow>` };
      case "bmatrix":
        return { mathml: `<mrow><mo>[</mo>${tableXml}<mo>]</mo></mrow>` };
      case "Bmatrix":
        return { mathml: `<mrow><mo>{</mo>${tableXml}<mo>}</mo></mrow>` };
      case "vmatrix":
        return { mathml: `<mrow><mo>|</mo>${tableXml}<mo>|</mo></mrow>` };
      case "Vmatrix":
        return { mathml: `<mrow><mo>‖</mo>${tableXml}<mo>‖</mo></mrow>` };
      case "cases":
        return {
          mathml: `<mrow><mo stretchy="true">{</mo><mtable columnalign="left">${rowsXml}</mtable></mrow>`,
        };
      case "aligned":
      case "align":
      case "align*":
      case "matrix":
      default:
        return { mathml: tableXml };
    }
  }
}

export function renderTexToMathML(
  latex: string,
  displayMode = true
): TexRenderResult {
  const trimmed = latex.trim();
  if (!trimmed) {
    return {
      ok: true,
      mathml: `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${
        displayMode ? "block" : "inline"
      }"></math>`,
    };
  }

  try {
    const parser = new TexParser(trimmed);
    const parsed = parser.parseSequence();
    const displayAttr = displayMode ? ' display="block"' : ' display="inline"';
    return {
      ok: true,
      mathml: `<math xmlns="http://www.w3.org/1998/Math/MathML"${displayAttr}>${parsed.mathml}</math>`,
    };
  } catch (err) {
    const message =
      err instanceof TexSyntaxError
        ? err.message
        : err instanceof Error
        ? err.message
        : "TeX 语法解析失败";
    return {
      ok: false,
      mathml: "",
      error: message,
    };
  }
}
