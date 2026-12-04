#!/usr/bin/env python3
"""
ANOTADOR - Tabela com fórmulas, setas corretas, tachado e marca-texto colorido

O que muda (somente frontend):
  1. Tabela: setas ↑ e ↓ vão para a célula de cima/baixo (mesma coluna).
  2. Tabela: fórmulas básicas, estilo planilha. Digite numa célula:
       =SOMA(B2:B10)   =CONT(B2:B10)   =MÉDIA(B2:B10)   =MÍN(..)  =MÁX(..)
       =B2-C2          =B2*C2          =B2/C2           =(B2+B3)*2
     Colunas: A, B, C...  Linhas: 1 = cabeçalho, 2 = primeira linha de dados.
     Aceita números como 1.234,56 e R$ 12,50. Ao entrar na célula você vê a
     fórmula; ao sair, vê o resultado. A barra da tabela mostra a célula atual.
  3. Barra de cima: botão Tachado (riscado).
  4. Marca-texto em 5 cores (amarelo, verde, rosa, azul, laranja) + remover.
  5. Mudanças de formatação e de tabela agora marcam a anotação como
     alterada (antes algumas só iam pra nuvem depois que você digitasse algo).

Arquivos: cria src/tableTools.ts, altera src/main.ts e src/styles/editor.css.

Como usar (na raiz do projeto):
  python tabela_formulas_anotador.py
  npm run build
  git add . && git commit -m "Tabela com fórmulas, tachado e marca-texto colorido" && git push
O backend não muda.
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
MAIN = os.path.join(ROOT, "src", "main.ts")
CSS = os.path.join(ROOT, "src", "styles", "editor.css")
TOOLS = os.path.join(ROOT, "src", "tableTools.ts")
MARKER = "FORMULAS-ANOTADOR"

TABLE_TOOLS_TS = r"""// FORMULAS-ANOTADOR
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
"""

CSS_ADD = """
/* FORMULAS-ANOTADOR: marca-texto colorido e fórmulas na tabela */
.highlight-group {
  position: relative;
  display: inline-flex;
  align-items: center;
}
#tool-highlight {
  flex-direction: column;
  gap: 2px;
}
.highlight-swatch {
  display: block;
  width: 14px;
  height: 4px;
  border-radius: 2px;
}
.highlight-caret {
  padding-left: 2px;
  padding-right: 2px;
}
.highlight-palette {
  position: fixed;
  z-index: 60;
  display: flex;
  gap: 6px;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--border-color);
  background-color: var(--bg-card);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}
.highlight-palette.hidden {
  display: none;
}
.hl-color {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid var(--border-color);
  cursor: pointer;
}
.hl-color:hover {
  outline: 2px solid var(--accent-mint);
  outline-offset: 1px;
}
.hl-none {
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1;
}
.table-action-bar {
  flex-wrap: wrap;
}
.table-cell-ref {
  font-family: ui-monospace, monospace;
  padding: 2px 8px;
  border-radius: 6px;
  background-color: rgba(16, 185, 129, 0.15);
  color: var(--accent-mint);
}
.table-cell-ref:empty {
  display: none;
}
.table-formula-hint {
  flex-basis: 100%;
  font-size: 11px;
  margin-top: 4px;
  color: var(--text-secondary);
}
.editor-table td.formula-cell,
.editor-table th.formula-cell {
  color: var(--accent-mint);
  font-variant-numeric: tabular-nums;
}
"""

STRIKE_BTN = """      <!-- Tachado -->
      <button id="tool-strike" class="btn-icon" title="Tachado (riscado)">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M10 19h4v-3h-4v3zM5 4v3h5v3h4V7h5V4H5zM3 14h18v-2H3v2z"/>
        </svg>
      </button>

"""

HIGHLIGHT_GROUP = """<!-- Marca-texto com cores -->
      <div class="highlight-group">
        <button id="tool-highlight" class="btn-icon" title="Marca-texto (aplicar / remover)">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
          </svg>
          <span id="highlight-swatch" class="highlight-swatch"></span>
        </button>
        <button id="tool-highlight-menu" class="btn-icon highlight-caret" title="Cor do marca-texto">
          <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        <div id="highlight-palette" class="highlight-palette hidden">
          <button class="hl-color" data-color="rgba(250, 204, 21, 0.45)" style="background:rgba(250, 204, 21, 0.75)" title="Amarelo"></button>
          <button class="hl-color" data-color="rgba(16, 185, 129, 0.35)" style="background:rgba(16, 185, 129, 0.75)" title="Verde"></button>
          <button class="hl-color" data-color="rgba(244, 114, 182, 0.45)" style="background:rgba(244, 114, 182, 0.75)" title="Rosa"></button>
          <button class="hl-color" data-color="rgba(96, 165, 250, 0.45)" style="background:rgba(96, 165, 250, 0.75)" title="Azul"></button>
          <button class="hl-color" data-color="rgba(251, 146, 60, 0.45)" style="background:rgba(251, 146, 60, 0.75)" title="Laranja"></button>
          <button class="hl-color hl-none" data-color="none" title="Remover marca-texto">✕</button>
        </div>
      </div>"""

HIGHLIGHT_HANDLER = """// MARCA-TEXTO COM CORES (FORMULAS-ANOTADOR)
  const DEFAULT_HL = 'rgba(16, 185, 129, 0.35)';
  let hlColor = localStorage.getItem('anotador_hl_color') || DEFAULT_HL;
  const hlSwatch = document.getElementById('highlight-swatch');
  if (hlSwatch) hlSwatch.style.background = hlColor;
  const hlPalette = document.getElementById('highlight-palette');
  const keepSelection = (el: Element | null) => el?.addEventListener('mousedown', (e) => e.preventDefault());

  const saveRich = () => {
    const rb = document.getElementById('editor-body-rich');
    if (rb) {
      note.content = rb.innerHTML;
      note.updatedAt = Date.now();
      saveNotes([...notes]);
    }
  };

  const unwrapMark = (mark: Element) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  };

  const applyHighlight = (color: string | null) => {
    const rb = document.getElementById('editor-body-rich');
    const selection = window.getSelection();
    if (!rb || !selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!rb.contains(range.commonAncestorContainer)) return;
    const container = range.commonAncestorContainer;
    const parentMark = (container.nodeType === Node.ELEMENT_NODE
      ? (container as HTMLElement).closest('mark')
      : container.parentElement?.closest('mark')) as HTMLElement | null;

    if (color === null) {
      if (parentMark) unwrapMark(parentMark);
      else {
        const frag = range.cloneContents();
        if (frag.querySelector('mark')) {
          rb.querySelectorAll('mark').forEach((m) => { if (selection.containsNode(m, true)) unwrapMark(m); });
        }
      }
      showToast('Marca-texto removido');
      saveRich();
      return;
    }

    if (parentMark) {
      const current = parentMark.getAttribute('data-color') || DEFAULT_HL;
      if (current === color) {
        unwrapMark(parentMark);
        showToast('Marca-texto removido');
      } else {
        parentMark.setAttribute('data-color', color);
        parentMark.style.backgroundColor = color;
        showToast('Cor do marca-texto alterada');
      }
      saveRich();
      return;
    }

    if (range.collapsed) {
      showToast('Selecione um trecho do texto para marcar');
      return;
    }
    const mark = document.createElement('mark');
    mark.setAttribute('data-color', color);
    mark.style.backgroundColor = color;
    mark.appendChild(range.extractContents());
    mark.querySelectorAll('mark').forEach(unwrapMark);
    range.insertNode(mark);
    showToast('Destaque aplicado');
    saveRich();
  };

  const toolHighlight = document.getElementById('tool-highlight');
  keepSelection(toolHighlight);
  toolHighlight?.addEventListener('click', () => applyHighlight(hlColor));

  const toolHlMenu = document.getElementById('tool-highlight-menu');
  keepSelection(toolHlMenu);
  toolHlMenu?.addEventListener('click', () => {
    if (!hlPalette) return;
    if (hlPalette.classList.contains('hidden')) {
      const r = toolHlMenu.getBoundingClientRect();
      hlPalette.style.top = `${r.bottom + 6}px`;
      hlPalette.style.left = `${Math.max(8, Math.min(r.left - 60, window.innerWidth - 230))}px`;
      hlPalette.classList.remove('hidden');
    } else {
      hlPalette.classList.add('hidden');
    }
  });

  hlPalette?.querySelectorAll('.hl-color').forEach((btn) => {
    keepSelection(btn);
    btn.addEventListener('click', () => {
      const color = btn.getAttribute('data-color') || DEFAULT_HL;
      hlPalette.classList.add('hidden');
      if (color === 'none') { applyHighlight(null); return; }
      hlColor = color;
      try { localStorage.setItem('anotador_hl_color', color); } catch { /* ignora */ }
      if (hlSwatch) hlSwatch.style.background = color;
      applyHighlight(color);
    });
  });

  document.getElementById('editor-body-rich')?.addEventListener('mousedown', () => hlPalette?.classList.add('hidden'));
  window.addEventListener('scroll', () => hlPalette?.classList.add('hidden'), { passive: true, once: true });

  // Listas"""

TABLE_BAR_ADD = """          <button id="tbl-remove" class="table-action-btn text-red-400 hover:text-red-300">🗑️ Excluir Tabela</button>
          <span id="tbl-cell-ref" class="table-cell-ref"></span>
          <span class="table-formula-hint">Fórmulas: =SOMA(B2:B9) · =CONT(B2:B9) · =MÉDIA(B2:B9) · =B2-C2 · =B2*C2 · =B2/C2 — colunas A, B, C…; linha 1 é o cabeçalho.</span>"""

SIMPLE_EDITS = [
    (
        "import tableTools",
        "import { api } from './api';\n",
        "import { api } from './api';\nimport { initTableTools, serializeRich } from './tableTools'; // FORMULAS-ANOTADOR\n",
    ),
    (
        "exec: marcar alterada",
        """    document.execCommand(cmd, false, val);
    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      note.content = richBody.innerHTML;
      saveNotes([...notes]);""",
        """    document.execCommand(cmd, false, val);
    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      note.content = richBody.innerHTML;
      note.updatedAt = Date.now();
      saveNotes([...notes]);""",
    ),
    (
        "tabela: marcar alterada",
        """      note.content = richBody.innerHTML;
      saveNotes([...notes]);
    }
  };

  // Adicionar Linha""",
        """      note.content = serializeRich(richBody);
      note.updatedAt = Date.now();
      saveNotes([...notes]);
    }
  };

  // Adicionar Linha""",
    ),
    (
        "conteúdo rich: salvar resultado das fórmulas",
        """      richBody.addEventListener('input', () => {
        note.content = richBody.innerHTML;""",
        """      richBody.addEventListener('input', () => {
        note.content = serializeRich(richBody);""",
    ),
    (
        "iniciar ferramentas da tabela",
        "    bindRichToolbarActions(note);\n",
        """    bindRichToolbarActions(note);
    const rbTable = document.getElementById('editor-body-rich');
    if (rbTable) {
      initTableTools(rbTable, () => {
        note.content = serializeRich(rbTable);
        note.updatedAt = Date.now();
        saveNotes([...notes]);
      });
    }
""",
    ),
    (
        "listener do tachado",
        "  document.getElementById('tool-underline')?.addEventListener('click', () => exec('underline'));\n",
        "  document.getElementById('tool-underline')?.addEventListener('click', () => exec('underline'));\n"
        "  document.getElementById('tool-strike')?.addEventListener('click', () => exec('strikeThrough'));\n",
    ),
    (
        "barra da tabela: célula atual e dica",
        """          <button id="tbl-remove" class="table-action-btn text-red-400 hover:text-red-300">🗑️ Excluir Tabela</button>""",
        TABLE_BAR_ADD,
    ),
]


def main():
    print("=" * 64)
    print("📊 ANOTADOR - tabela com fórmulas, tachado e marca-texto colorido")
    print("=" * 64)
    for p in (MAIN, CSS):
        if not os.path.exists(p):
            print(f"❌ Não achei {os.path.relpath(p, ROOT)}. Rode este script na raiz do projeto.")
            sys.exit(1)

    with open(MAIN, "r", encoding="utf-8", newline="") as f:
        raw = f.read()
    crlf = "\r\n" in raw
    c = raw.replace("\r\n", "\n")

    if MARKER in c:
        print("ℹ️  src/main.ts já tem esta atualização. Nada a fazer.")
        return

    falhas = []
    for label, old, new in SIMPLE_EDITS:
        n = c.count(old)
        if n != 1:
            falhas.append(f"{label} (trecho encontrado {n} vez(es))")
            continue
        c = c.replace(old, new)

    # Botão tachado + grupo do marca-texto (bloco HTML do botão antigo)
    pat_btn = re.compile(r"<!-- Marca-texto \(Highlight\) com toggle On/Off -->.*?</button>", re.S)
    if len(pat_btn.findall(c)) != 1:
        falhas.append("botão marca-texto na barra")
    else:
        c = pat_btn.sub(lambda m: HIGHLIGHT_GROUP, c, count=1)
        c = c.replace("      <!-- Marca-texto com cores -->", STRIKE_BTN + "      <!-- Marca-texto com cores -->", 1)

    # Lógica do marca-texto
    pat_handler = re.compile(r"// MARCA-TEXTO TOGGLE.*?\n  // Listas", re.S)
    if len(pat_handler.findall(c)) != 1:
        falhas.append("lógica do marca-texto")
    else:
        c = pat_handler.sub(lambda m: HIGHLIGHT_HANDLER, c, count=1)

    if falhas:
        print("❌ Não alterei nada. Estes trechos não bateram com o seu main.ts:")
        for f_ in falhas:
            print("   -", f_)
        print("   Me mande essa mensagem que eu ajusto o script.")
        sys.exit(1)

    if crlf:
        c = c.replace("\n", "\r\n")
    with open(MAIN, "w", encoding="utf-8", newline="") as f:
        f.write(c)
    print("✅ src/main.ts atualizado.")

    with open(TOOLS, "w", encoding="utf-8", newline="") as f:
        f.write(TABLE_TOOLS_TS.lstrip("\n").replace("\n", "\r\n") if crlf else TABLE_TOOLS_TS.lstrip("\n"))
    print("✅ src/tableTools.ts criado (fórmulas e setas da tabela).")

    with open(CSS, "r", encoding="utf-8", newline="") as f:
        css = f.read()
    if MARKER not in css:
        add = CSS_ADD.replace("\n", "\r\n") if "\r\n" in css else CSS_ADD
        with open(CSS, "a", encoding="utf-8", newline="") as f:
            f.write(add)
        print("✅ src/styles/editor.css atualizado.")

    print("\nPróximos passos:")
    print("  npm run build")
    print('  git add . && git commit -m "Tabela com fórmulas, tachado e marca-texto colorido" && git push')
    print("  A Vercel publica sozinha. O backend não muda.")


if __name__ == "__main__":
    main()
