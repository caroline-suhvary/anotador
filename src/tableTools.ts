// FORMULAS-ANOTADOR
// Ferramentas da tabela do editor: navegação com setas e fórmulas básicas.

class FormulaError extends Error {}

function colLetters(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function rowIndexOf(cell: HTMLTableCellElement): number {
  const table = cell.closest('table') as HTMLTableElement;
  return Array.from(table.rows).indexOf(cell.parentElement as HTMLTableRowElement);
}

export function cellAddress(cell: HTMLTableCellElement): string {
  return colLetters(cell.cellIndex) + (rowIndexOf(cell) + 1);
}

function getCell(table: HTMLTableElement, col: number, row: number): HTMLTableCellElement | null {
  const r = table.rows[row];
  return r ? r.cells[col] || null : null;
}

// Aceita 1.234,56 | 1234.56 | R$ 12,50 | (10) | 15%
export function parseNumber(text: string): number | null {
  let t = (text || '').replace(/\u00a0/g, ' ').trim();
  if (!t) return null;
  t = t.replace(/^R\$\s*/i, '').replace(/\s/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  let pct = false;
  if (t.endsWith('%')) { pct = true; t = t.slice(0, -1); }
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  let n = parseFloat(t);
  if (pct) n = n / 100;
  return neg ? -n : n;
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) throw new FormulaError('#ERRO');
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
}

type Token = { t: 'num' | 'ref' | 'name' | 'op'; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9]/.test(ch) || (ch === ',' || ch === '.') && /[0-9]/.test(src[i + 1] || '')) {
      let j = i;
      while (j < src.length && /[0-9.,]/.test(src[j])) j++;
      out.push({ t: 'num', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-zÀ-ÿ]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-zÀ-ÿ.]/.test(src[j])) j++;
      const letters = src.slice(i, j);
      let k = j;
      while (k < src.length && /[0-9]/.test(src[k])) k++;
      if (k > j && /^[A-Za-z]{1,3}$/.test(letters)) {
        out.push({ t: 'ref', v: src.slice(i, k).toUpperCase() });
        i = k;
      } else {
        out.push({ t: 'name', v: letters });
        i = j;
      }
      continue;
    }
    if ('+-*/():;'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue; }
    throw new FormulaError('#ERRO');
  }
  return out;
}

class Evaluator {
  private pos = 0;
  private tokens: Token[] = [];
  constructor(private table: HTMLTableElement, private visiting: Set<HTMLTableCellElement>) {}

  run(formula: string): number {
    this.tokens = tokenize(formula.replace(/^=/, ''));
    this.pos = 0;
    if (this.tokens.length === 0) throw new FormulaError('#ERRO');
    const v = this.expr();
    if (this.pos < this.tokens.length) throw new FormulaError('#ERRO');
    return v;
  }

  private peek(): Token | undefined { return this.tokens[this.pos]; }
  private isOp(v: string): boolean { const p = this.peek(); return !!p && p.t === 'op' && p.v === v; }
  private expect(v: string) { if (!this.isOp(v)) throw new FormulaError('#ERRO'); this.pos++; }

  private expr(): number {
    let v = this.term();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.tokens[this.pos++].v;
      const r = this.term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }

  private term(): number {
    let v = this.factor();
    while (this.isOp('*') || this.isOp('/')) {
      const op = this.tokens[this.pos++].v;
      const r = this.factor();
      if (op === '/') {
        if (r === 0) throw new FormulaError('#DIV/0!');
        v = v / r;
      } else v = v * r;
    }
    return v;
  }

  private factor(): number {
    const tok = this.peek();
    if (!tok) throw new FormulaError('#ERRO');
    if (tok.t === 'op' && (tok.v === '-' || tok.v === '+')) {
      this.pos++;
      const v = this.factor();
      return tok.v === '-' ? -v : v;
    }
    if (tok.t === 'op' && tok.v === '(') {
      this.pos++;
      const v = this.expr();
      this.expect(')');
      return v;
    }
    if (tok.t === 'num') {
      this.pos++;
      const n = parseNumber(tok.v);
      if (n === null) throw new FormulaError('#ERRO');
      return n;
    }
    if (tok.t === 'ref') {
      this.pos++;
      if (this.isOp(':')) throw new FormulaError('#ERRO'); // intervalo só dentro de função
      return this.refValue(tok.v) ?? 0;
    }
    if (tok.t === 'name') {
      this.pos++;
      return this.func(tok.v);
    }
    throw new FormulaError('#ERRO');
  }

  private func(rawName: string): number {
    const name = normalizeName(rawName);
    this.expect('(');
    const values: number[] = [];
    if (!this.isOp(')')) {
      for (;;) {
        const tok = this.peek();
        const next = this.tokens[this.pos + 1];
        if (tok && tok.t === 'ref' && next && next.t === 'op' && next.v === ':') {
          const end = this.tokens[this.pos + 2];
          if (!end || end.t !== 'ref') throw new FormulaError('#ERRO');
          this.pos += 3;
          values.push(...this.rangeValues(tok.v, end.v));
        } else {
          values.push(this.expr());
        }
        if (this.isOp(';') || this.isOp(',')) { this.pos++; continue; }
        break;
      }
    }
    this.expect(')');

    switch (name) {
      case 'SOMA': case 'SUM':
        return values.reduce((a, b) => a + b, 0);
      case 'CONT': case 'CONTAR': case 'CONT.NUM': case 'COUNT':
        return values.length;
      case 'MEDIA': case 'AVERAGE':
        if (values.length === 0) throw new FormulaError('#DIV/0!');
        return values.reduce((a, b) => a + b, 0) / values.length;
      case 'MIN':
        return values.length ? Math.min(...values) : 0;
      case 'MAX':
        return values.length ? Math.max(...values) : 0;
      default:
        throw new FormulaError('#NOME?');
    }
  }

  private parseRef(ref: string): [number, number] {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) throw new FormulaError('#ERRO');
    return [colIndex(m[1]), parseInt(m[2], 10) - 1];
  }

  private refValue(ref: string): number | null {
    const [c, r] = this.parseRef(ref);
    const cell = getCell(this.table, c, r);
    if (!cell) return null;
    return cellNumericValue(cell, this.table, this.visiting);
  }

  private rangeValues(a: string, b: string): number[] {
    const [c1, r1] = this.parseRef(a);
    const [c2, r2] = this.parseRef(b);
    const out: number[] = [];
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
        const cell = getCell(this.table, c, r);
        if (!cell) continue;
        const v = cellNumericValue(cell, this.table, this.visiting);
        if (v !== null) out.push(v);
      }
    }
    return out;
  }
}

function cellNumericValue(cell: HTMLTableCellElement, table: HTMLTableElement, visiting: Set<HTMLTableCellElement>): number | null {
  const formula = cell.getAttribute('data-formula');
  if (formula) {
    if (visiting.has(cell)) throw new FormulaError('#CICLO');
    visiting.add(cell);
    try {
      return new Evaluator(table, visiting).run(formula);
    } finally {
      visiting.delete(cell);
    }
  }
  return parseNumber(cell.textContent || '');
}

function computeCell(cell: HTMLTableCellElement): string {
  const table = cell.closest('table') as HTMLTableElement;
  try {
    const v = cellNumericValue(cell, table, new Set());
    return v === null ? '' : formatNumber(v);
  } catch (e) {
    return e instanceof FormulaError ? e.message : '#ERRO';
  }
}

// Lê o texto da célula: se começa com "=", vira fórmula
function commitCell(cell: HTMLTableCellElement) {
  const text = (cell.textContent || '').replace(/\u00a0/g, ' ').trim();
  if (text.startsWith('=') && text.length > 1) {
    cell.setAttribute('data-formula', text);
    cell.classList.add('formula-cell');
  } else if (cell.hasAttribute('data-formula') && !text.startsWith('=')) {
    // o usuário trocou a fórmula por um valor comum
    cell.removeAttribute('data-formula');
    cell.removeAttribute('data-result');
    cell.removeAttribute('title');
    cell.classList.remove('formula-cell');
  }
}

export function recalcTable(table: HTMLTableElement, skip: HTMLTableCellElement | null = null) {
  table.querySelectorAll<HTMLTableCellElement>('td[data-formula], th[data-formula]').forEach((cell) => {
    const result = computeCell(cell);
    cell.setAttribute('data-result', result);
    cell.setAttribute('title', `${cellAddress(cell)}: ${cell.getAttribute('data-formula')}`);
    if (cell !== skip && cell.textContent !== result) cell.textContent = result;
  });
}

// Conteúdo para salvar: células de fórmula sempre com o resultado visível
export function serializeRich(body: HTMLElement): string {
  const clone = body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-formula]').forEach((el) => {
    const r = el.getAttribute('data-result');
    if (r !== null) el.textContent = r;
  });
  return clone.innerHTML;
}

function placeCaretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function cellFromSelection(body: HTMLElement): HTMLTableCellElement | null {
  const node = window.getSelection()?.anchorNode;
  if (!node || !body.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const cell = el?.closest('td, th') as HTMLTableCellElement | null;
  return cell && body.contains(cell) ? cell : null;
}

let activeCell: HTMLTableCellElement | null = null;
let onChange: (() => void) | null = null;
let listening = false;

function updateCellBadge(cell: HTMLTableCellElement | null) {
  const badge = document.getElementById('tbl-cell-ref');
  if (!badge) return;
  badge.textContent = cell ? `Célula ${cellAddress(cell)}` : '';
}

function handleSelectionChange() {
  const body = document.getElementById('editor-body-rich');
  if (!body) { activeCell = null; return; }
  const cell = cellFromSelection(body);
  if (cell === activeCell) return;
  const prev = activeCell;
  activeCell = cell;

  if (prev && prev.isConnected) {
    const before = serializeRich(body);
    commitCell(prev);
    const table = prev.closest('table') as HTMLTableElement | null;
    if (table) recalcTable(table);
    if (serializeRich(body) !== before || prev.hasAttribute('data-formula')) onChange?.();
  }

  if (cell) {
    const formula = cell.getAttribute('data-formula');
    if (formula && cell.textContent !== formula) {
      cell.textContent = formula;
      placeCaretAtEnd(cell);
    }
  }
  updateCellBadge(cell);
}

export function initTableTools(body: HTMLElement, changeCallback: () => void) {
  onChange = changeCallback;
  activeCell = null;

  // Normaliza fórmulas ao abrir a anotação
  body.querySelectorAll<HTMLTableCellElement>('td, th').forEach((cell) => {
    if ((cell.textContent || '').trim().startsWith('=') || cell.hasAttribute('data-formula')) commitCell(cell);
  });
  body.querySelectorAll<HTMLTableElement>('table').forEach((t) => recalcTable(t));

  if (!listening) {
    document.addEventListener('selectionchange', handleSelectionChange);
    listening = true;
  }

  // Setas ↑ ↓ andam pela coluna
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const cell = cellFromSelection(body);
    if (!cell) return;
    const table = cell.closest('table') as HTMLTableElement;
    const row = rowIndexOf(cell) + (e.key === 'ArrowDown' ? 1 : -1);
    const target = getCell(table, cell.cellIndex, row);
    if (!target) return; // primeira/última linha: sai da tabela normalmente
    e.preventDefault();
    placeCaretAtEnd(target);
  });
}
