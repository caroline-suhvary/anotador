#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ANOTADOR - Salvamento confiável, botão Salvar, ordem por data e toolbar fixa
===========================================================================
Rode na RAIZ do projeto (a pasta que tem src/ e backend/):

    python salvamento_confiavel_anotador.py

O que muda (só frontend: src/main.ts e src/styles/editor.css):

  1. Nada mais se perde:
     - toda alteração é guardada NA HORA neste aparelho (cópia de segurança),
       mesmo quando você está logada
     - o envio para a nuvem tenta de novo sozinho se falhar (3s, 6s, 12s... até 30s)
     - quando o Chrome é minimizado, o app tenta enviar na mesma hora
     - se o Chrome recarregar a página, a cópia do aparelho é recuperada e
       enviada para a nuvem automaticamente
     - erro de salvamento agora aparece na tela (antes ficava escondido)
  2. Botão "Salvar" no topo de cada anotação, que também mostra o estado:
     Salvo / Salvar (há alterações) / Salvando... / Não salvo. Ctrl+S também funciona.
  3. Ao reabrir, volta para a anotação que estava aberta (e na mesma posição da rolagem).
  4. Barra lateral: data e hora da última alteração ("Hoje, 23:09", "Ontem, 14:02",
     "28/11, 10:15") e lista em ordem decrescente (a mais recente no topo).
  5. A barra de formatação do texto enriquecido fica fixa no topo enquanto você rola.

Pode rodar antes ou depois do upload_multipart_anotador.py, um não atrapalha o outro.
O script é idempotente: se rodar de novo, ele avisa que já foi aplicado.
Se algum trecho esperado não for encontrado, NADA é alterado.
"""

import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
MAIN = os.path.join(ROOT, "src", "main.ts")
EDITOR_CSS = os.path.join(ROOT, "src", "styles", "editor.css")
MARKER = "ANOTADOR-SALVAMENTO"

_CRLF = {}


def read(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        content = f.read()
    _CRLF[path] = "\r\n" in content
    return content.replace("\r\n", "\n")


def write(path, content):
    if _CRLF.get(path):
        content = content.replace("\n", "\r\n")
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(content)


# ---------------------------------------------------------------------------
# 1) Novo bloco de persistência (substitui syncTimer / syncCurrentNoteToCloud /
#    loadNotes / saveNotes)
# ---------------------------------------------------------------------------
NEW_PERSIST = r"""// ANOTADOR-SALVAMENTO: salvamento confiável (cópia local + nuvem com novas tentativas)
const CURRENT_NOTE_KEY = 'anotador_current_note';
const SCROLL_KEY = 'anotador_scroll_positions';
const CLOUD_BACKUP_PREFIX = 'anotador_cloud_backup_v1';

type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'local';

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let saveInFlight = false;
let saveState: SaveState = 'saved';
let retryAttempt = 0;
let authExpired = false;
let errorToastShown = false;
// id -> updatedAt da última versão confirmada na nuvem
const syncedVersion = new Map<string, number>();
// ids que existem no DynamoDB
const cloudIds = new Set<string>();
// ids com alterações ainda não confirmadas na nuvem
const dirtyIds = new Set<string>();

function backupKey(): string {
  const s = api.getUserSession();
  return `${CLOUD_BACKUP_PREFIX}_${s?.id || s?.email || 'anon'}`;
}

function writeCloudBackup() {
  if (!api.isLoggedIn()) return;
  try {
    localStorage.setItem(backupKey(), JSON.stringify({ notes, dirty: [...dirtyIds], savedAt: Date.now() }));
  } catch (e) {
    console.warn('Não foi possível gravar a cópia local:', e);
  }
}

function readCloudBackup(): { notes: NoteItem[]; dirty: string[] } | null {
  try {
    const raw = localStorage.getItem(backupKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.notes)) return null;
    return { notes: parsed.notes, dirty: Array.isArray(parsed.dirty) ? parsed.dirty : [] };
  } catch {
    return null;
  }
}

function clearCloudBackup() {
  try { localStorage.removeItem(backupKey()); } catch { /* ignora */ }
}

function markSynced(note: NoteItem) {
  syncedVersion.set(note.id, note.updatedAt);
  cloudIds.add(note.id);
}

function resetSyncState() {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  syncedVersion.clear();
  cloudIds.clear();
  dirtyIds.clear();
  retryAttempt = 0;
  authExpired = false;
  errorToastShown = false;
}

// Recebe as notas da nuvem e junta com alterações deste aparelho que ainda não subiram
function prepareCloudNotes(cloudNotes: NoteItem[]): NoteItem[] {
  resetSyncState();
  cloudNotes.forEach(markSynced);
  const result: NoteItem[] = [...cloudNotes];

  const backup = readCloudBackup();
  if (backup) {
    backup.dirty.forEach((id) => {
      const local = backup.notes.find((n) => n.id === id);
      if (!local) return;
      const idx = result.findIndex((n) => n.id === id);
      if (idx >= 0) {
        const cloud = result[idx];
        if ((cloud.updatedAt || 0) > (local.updatedAt || 0) + 60000) {
          // Foi editada em outro aparelho depois: guarda a versão deste aparelho como cópia
          const copy: NoteItem = {
            ...local,
            id: 'nota-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            title: `${local.title || 'Sem título'} (cópia deste aparelho)`,
          };
          result.push(copy);
          dirtyIds.add(copy.id);
        } else {
          result[idx] = local;
          dirtyIds.add(id);
        }
      } else {
        // Nunca chegou na nuvem (ou foi criada sem conexão): sobe como nova
        result.push(local);
        dirtyIds.add(id);
      }
    });
  }

  if (result.length === 0) {
    const seeds = getInitialNotes();
    seeds.forEach((n) => syncedVersion.set(n.id, n.updatedAt)); // só sobe se for editada
    result.push(...seeds);
  }

  notes = result;
  writeCloudBackup();
  if (dirtyIds.size > 0) {
    scheduleCloudSave(800);
    setTimeout(() => showToast('Recuperei alterações que ainda não tinham ido para a nuvem. Enviando...'), 900);
  }
  return result;
}

function isAuthError(err: any): boolean {
  const msg = String(err?.message || '');
  return /401|unauthori[sz]ed|jwt|token/i.test(msg);
}

function scheduleCloudSave(delay: number = 1200) {
  if (!api.isLoggedIn() || authExpired) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { void flushCloudSave(); }, delay);
}

async function flushCloudSave(): Promise<boolean> {
  if (!api.isLoggedIn()) {
    setSaveState('local');
    return true;
  }
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  if (saveInFlight) {
    scheduleCloudSave(500);
    return false;
  }
  if (dirtyIds.size === 0) {
    if (saveState !== 'error' || !authExpired) setSaveState('saved');
    return true;
  }

  saveInFlight = true;
  setSaveState('saving');
  let ok = true;
  let lastError: any = null;

  for (const id of [...dirtyIds]) {
    const note = notes.find((n) => n.id === id);
    if (!note) { dirtyIds.delete(id); continue; }
    const savedAt = note.updatedAt;
    const payload = {
      title: note.title,
      content: note.content,
      format: note.format,
      attachments: note.attachments,
    };
    try {
      if (cloudIds.has(id)) {
        await api.updateNote(id, payload);
        syncedVersion.set(id, savedAt);
        if (note.updatedAt === savedAt) dirtyIds.delete(id);
      } else {
        const created = await api.createNote(payload);
        dirtyIds.delete(id);
        syncedVersion.delete(id);
        note.id = created.id;
        cloudIds.add(created.id);
        syncedVersion.set(created.id, savedAt);
        if (note.updatedAt !== savedAt) dirtyIds.add(created.id);
        if (currentNoteId === id) {
          currentNoteId = created.id;
          rememberCurrentNote(created.id);
        }
      }
    } catch (err: any) {
      ok = false;
      lastError = err;
      if (isAuthError(err)) { authExpired = true; break; }
    }
  }

  saveInFlight = false;
  writeCloudBackup();
  renderSidebar();

  if (!ok) {
    setSaveState('error');
    if (authExpired) {
      showToast('Sua sessão expirou. Entre de novo para enviar as alterações (elas estão guardadas neste aparelho).');
    } else {
      if (!errorToastShown) {
        showToast('Não consegui salvar na nuvem. O texto está guardado neste aparelho e vou tentar de novo.');
        errorToastShown = true;
      }
      const delay = Math.min(30000, 3000 * Math.pow(2, retryAttempt));
      retryAttempt++;
      scheduleCloudSave(delay);
    }
    console.error('Erro ao salvar na nuvem:', lastError);
    return false;
  }

  retryAttempt = 0;
  errorToastShown = false;
  if (dirtyIds.size > 0) {
    setSaveState('pending');
    scheduleCloudSave(400);
    return false;
  }
  setSaveState('saved');
  return true;
}

function setSaveState(state: SaveState) {
  saveState = state;
  updateSaveIndicator();
}

function updateSaveIndicator() {
  const btn = document.getElementById('btn-save-note');
  const label = document.getElementById('save-status-label');
  if (!btn || !label) return;

  let state: SaveState = saveState;
  if (!api.isLoggedIn()) state = 'local';
  else if (state === 'saved' && dirtyIds.size > 0) state = 'pending';

  const texts: Record<SaveState, [string, string]> = {
    saved: ['Salvo', 'Tudo salvo na nuvem. Clique para salvar de novo (Ctrl+S).'],
    pending: ['Salvar', 'Há alterações ainda não enviadas. Clique para salvar agora (Ctrl+S).'],
    saving: ['Salvando...', 'Enviando para a nuvem...'],
    error: ['Não salvo', authExpired
      ? 'Sua sessão expirou. Entre de novo: as alterações estão guardadas neste aparelho.'
      : 'Falha ao enviar. O texto está guardado neste aparelho. Clique para tentar agora.'],
    local: ['Salvo', 'Salvo neste navegador. Para guardar na nuvem e abrir em outros aparelhos, entre na sua conta.'],
  };
  btn.setAttribute('data-state', state);
  label.textContent = texts[state][0];
  btn.setAttribute('title', texts[state][1]);
}

async function saveNow() {
  if (!api.isLoggedIn()) {
    saveNotes([...notes]);
    showToast('Anotação salva neste navegador.');
    return;
  }
  if (authExpired) {
    openAuthModal();
    return;
  }
  // garante que o que está na tela entrou no estado
  notes.forEach((n) => {
    if (syncedVersion.get(n.id) !== n.updatedAt) dirtyIds.add(n.id);
  });
  writeCloudBackup();
  if (dirtyIds.size === 0) {
    setSaveState('saved');
    showToast('Tudo salvo na nuvem.');
    return;
  }
  retryAttempt = 0;
  const ok = await flushCloudSave();
  if (ok) showToast('Anotação salva na nuvem.');
}

function rememberCurrentNote(id: string | null) {
  try {
    if (id) localStorage.setItem(CURRENT_NOTE_KEY, id);
  } catch { /* ignora */ }
}

function sortedNotes(): NoteItem[] {
  return [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function pickInitialNoteId(): string | null {
  try {
    const saved = localStorage.getItem(CURRENT_NOTE_KEY);
    if (saved && notes.some((n) => n.id === saved)) return saved;
  } catch { /* ignora */ }
  const sorted = sortedNotes();
  return sorted.length > 0 ? sorted[0].id : null;
}

function currentSearchQuery(): string {
  const input = document.getElementById('search-notes-input') as HTMLInputElement | null;
  return input ? input.value : '';
}

function formatEditedAt(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startToday) return `Hoje, ${time}`;
  if (ts >= startToday - 24 * 60 * 60 * 1000) return `Ontem, ${time}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  const date = d.toLocaleDateString('pt-BR', sameYear
    ? { day: '2-digit', month: '2-digit' }
    : { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${date}, ${time}`;
}

function readScrollPositions(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(SCROLL_KEY) || '{}') || {}; } catch { return {}; }
}

function afterEditorRender(note: NoteItem, keepScroll: number | null) {
  const container = document.getElementById('editor-view');
  if (container) container.dataset.noteId = note.id;
  const area = document.querySelector('.editor-scroll-area') as HTMLElement | null;
  if (area) {
    const target = keepScroll !== null ? keepScroll : (readScrollPositions()[note.id] || 0);
    requestAnimationFrame(() => { area.scrollTop = target; });
    let t: ReturnType<typeof setTimeout> | null = null;
    area.addEventListener('scroll', () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        const all = readScrollPositions();
        all[note.id] = area.scrollTop;
        try { localStorage.setItem(SCROLL_KEY, JSON.stringify(all)); } catch { /* ignora */ }
      }, 300);
    }, { passive: true });
  }
  updateSaveIndicator();
}

let saveGuardsInstalled = false;
function installSaveGuards() {
  if (saveGuardsInstalled) return;
  saveGuardsInstalled = true;

  // Ao minimizar o Chrome / trocar de aba: grava a cópia e tenta enviar na hora
  document.addEventListener('visibilitychange', () => {
    if (!api.isLoggedIn()) return;
    if (document.visibilityState === 'hidden') {
      writeCloudBackup();
      if (dirtyIds.size > 0 && !authExpired) void flushCloudSave();
    } else if (dirtyIds.size > 0 && !authExpired) {
      void flushCloudSave();
    }
  });
  window.addEventListener('pagehide', () => writeCloudBackup());
  window.addEventListener('online', () => {
    if (dirtyIds.size > 0 && !authExpired) { retryAttempt = 0; void flushCloudSave(); }
  });
  window.addEventListener('beforeunload', (e) => {
    writeCloudBackup();
    if (api.isLoggedIn() && dirtyIds.size > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // Ctrl+S / Cmd+S
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveNow();
    }
  });
  // Rede de segurança: a cada 20s envia o que estiver pendente
  setInterval(() => {
    if (api.isLoggedIn() && dirtyIds.size > 0 && !saveInFlight && !authExpired) void flushCloudSave();
  }, 20000);
}

function loadNotes(): NoteItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Erro ao ler localStorage', e);
  }
  const initial = getInitialNotes();
  saveNotes(initial);
  return initial;
}

function saveNotes(updatedNotes: NoteItem[]) {
  notes = updatedNotes;
  if (!api.isLoggedIn()) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
      setSaveState('local');
    } catch (e) {
      showToast('⚠️ Limite de armazenamento local atingido!');
      setSaveState('error');
    }
  } else {
    notes.forEach((n) => {
      if (syncedVersion.get(n.id) !== n.updatedAt) dirtyIds.add(n.id);
    });
    writeCloudBackup(); // cópia instantânea neste aparelho
    if (dirtyIds.size > 0) {
      if (saveState !== 'saving') setSaveState(authExpired ? 'error' : 'pending');
      scheduleCloudSave();
    }
  }
  renderSidebar();
  updateAuthHeaderBtn();
  updateStorageMeter();
}

"""

# ---------------------------------------------------------------------------
# Substituições pontuais (old, new, quantas vezes, rótulo)
# ---------------------------------------------------------------------------
REPLACEMENTS = [
    (
        "function renderSidebar(searchQuery: string = '') {",
        "function renderSidebar(searchQuery: string = currentSearchQuery()) {",
        1, "renderSidebar (mantém a busca)",
    ),
    (
        "  const filtered = notes.filter(n => {",
        "  const filtered = sortedNotes().filter(n => {",
        1, "renderSidebar (ordem por data)",
    ),
    (
        "    const dateFormatted = new Date(note.updatedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });",
        "    const dateFormatted = formatEditedAt(note.updatedAt);",
        1, "renderSidebar (data e hora)",
    ),
    (
        "        <span>${dateFormatted}</span>",
        "        <span title=\"Última alteração\">${dateFormatted}</span>",
        1, "renderSidebar (dica da data)",
    ),
    (
        "function selectNote(noteId: string) {\n  currentNoteId = noteId;\n",
        "function selectNote(noteId: string) {\n  currentNoteId = noteId;\n  rememberCurrentNote(noteId);\n",
        1, "selectNote (lembrar anotação aberta)",
    ),
    (
        "function renderEditor(note: NoteItem) {\n  const container = document.getElementById('editor-view');\n  if (!container) return;\n",
        "function renderEditor(note: NoteItem) {\n  const container = document.getElementById('editor-view');\n  if (!container) return;\n"
        "  const prevArea = document.querySelector('.editor-scroll-area') as HTMLElement | null;\n"
        "  const keepScroll = prevArea && container.dataset.noteId === note.id ? prevArea.scrollTop : null;\n",
        1, "renderEditor (guardar rolagem)",
    ),
    (
        "  bindEditorEvents(note);\n}\n",
        "  bindEditorEvents(note);\n  afterEditorRender(note, keepScroll);\n}\n",
        1, "renderEditor (restaurar rolagem)",
    ),
    (
        "        <button id=\"btn-share\" class=\"btn-secondary\" title=\"Compartilhar link de 24h\">",
        "        <button id=\"btn-save-note\" class=\"btn-save\" data-state=\"saved\" title=\"Salvar agora (Ctrl+S)\">\n"
        "          <span class=\"save-dot\"></span>\n"
        "          <span id=\"save-status-label\">Salvo</span>\n"
        "        </button>\n\n"
        "        <button id=\"btn-share\" class=\"btn-secondary\" title=\"Compartilhar link de 24h\">",
        1, "cabeçalho (botão Salvar)",
    ),
    (
        "  const btnShare = document.getElementById('btn-share');",
        "  const btnSave = document.getElementById('btn-save-note');\n"
        "  if (btnSave) btnSave.addEventListener('click', () => { void saveNow(); });\n\n"
        "  const btnShare = document.getElementById('btn-share');",
        1, "bindEditorEvents (clique no Salvar)",
    ),
    (
        "notes = cloudNotes.length > 0 ? cloudNotes : getInitialNotes();",
        "notes = prepareCloudNotes(cloudNotes);",
        2, "carregar notas da nuvem (recuperação)",
    ),
    (
        "currentNoteId = notes.length > 0 ? notes[0].id : null;",
        "currentNoteId = pickInitialNoteId();",
        3, "abrir a última anotação usada",
    ),
    (
        "      notes.unshift(created);\n      currentNoteId = created.id;",
        "      notes.unshift(created);\n      markSynced(created);\n      currentNoteId = created.id;",
        1, "createNote (marcar como salva)",
    ),
    (
        "  if (api.isLoggedIn()) {\n    try {\n      await api.deleteNote(id);",
        "  if (api.isLoggedIn() && cloudIds.has(id)) {\n    try {\n      await api.deleteNote(id);",
        1, "confirmDeleteNote (nota só local)",
    ),
    (
        "  notes = notes.filter(n => n.id !== id);",
        "  notes = notes.filter(n => n.id !== id);\n  dirtyIds.delete(id);\n  syncedVersion.delete(id);\n  cloudIds.delete(id);",
        1, "confirmDeleteNote (limpar pendências)",
    ),
    (
        "  currentNoteId = notes[0].id;\n  saveNotes(notes);",
        "  currentNoteId = sortedNotes()[0].id;\n  saveNotes(notes);",
        1, "confirmDeleteNote (abrir a mais recente)",
    ),
    (
        "      api.clearSession();\n      closeModal();",
        "      if (dirtyIds.size > 0 && !confirm('Há alterações que ainda não foram para a nuvem. Se sair agora, elas serão perdidas. Sair mesmo assim?')) return;\n"
        "      clearCloudBackup();\n"
        "      resetSyncState();\n"
        "      api.clearSession();\n      closeModal();",
        1, "logout (avisar pendências)",
    ),
    (
        "  // Render inicial\n  renderSidebar();",
        "  installSaveGuards();\n\n  // Render inicial\n  renderSidebar();",
        1, "initApp (proteções de salvamento)",
    ),
]

CSS_ADD = r"""

/* ANOTADOR-SALVAMENTO: barra de formatação fixa + botão Salvar */
.editor-scroll-area {
  padding-top: 0 !important;
}
.editor-scroll-area > :first-child {
  margin-top: 1rem;
}
@media (min-width: 640px) {
  .editor-scroll-area > :first-child { margin-top: 1.5rem; }
}
@media (min-width: 1024px) {
  .editor-scroll-area > :first-child { margin-top: 2rem; }
}
.editor-toolbar {
  position: sticky;
  top: 0;
  z-index: 20;
  box-shadow: 0 8px 14px -12px rgba(0, 0, 0, 0.7);
}

.btn-save {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.5rem 0.75rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-color);
  background-color: var(--bg-card);
  color: var(--text-secondary);
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s ease;
}
.btn-save:hover {
  background-color: var(--bg-card-hover);
  color: var(--text-primary);
}
.btn-save .save-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 9999px;
  background-color: var(--accent-mint);
  flex-shrink: 0;
}
.btn-save[data-state="pending"] {
  border-color: var(--accent-mint);
  color: var(--text-primary);
}
.btn-save[data-state="pending"] .save-dot,
.btn-save[data-state="saving"] .save-dot {
  background-color: #f59e0b;
}
.btn-save[data-state="saving"] .save-dot {
  animation: anotador-save-pulse 0.9s ease-in-out infinite;
}
.btn-save[data-state="error"] {
  border-color: var(--danger-red);
  color: var(--danger-red);
}
.btn-save[data-state="error"] .save-dot {
  background-color: var(--danger-red);
}
@keyframes anotador-save-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
"""


def main():
    print("=" * 64)
    print("ANOTADOR - salvamento confiável, botão Salvar e toolbar fixa")
    print("=" * 64)

    for p in (MAIN, EDITOR_CSS):
        if not os.path.exists(p):
            print(f"❌ Não encontrei {os.path.relpath(p, ROOT)}. Rode o script na raiz do projeto.")
            sys.exit(1)

    main_ts = read(MAIN)
    css = read(EDITOR_CSS)

    if MARKER in main_ts:
        print("ℹ️  main.ts já tem o salvamento confiável. Nada a fazer.")
    else:
        start = main_ts.find("let syncTimer: any = null;")
        end = main_ts.find("function calculateTotalBytes(): number {")
        if start < 0 or end < 0 or end < start or "function saveNotes(" not in main_ts[start:end]:
            print("❌ Não encontrei o bloco de salvamento (syncTimer ... saveNotes) em src/main.ts.")
            print("   O arquivo pode ter sido editado à mão. Nada foi alterado.")
            sys.exit(1)
        new = main_ts[:start] + NEW_PERSIST + main_ts[end:]

        problems = []
        for old, rep, count, label in REPLACEMENTS:
            found = new.count(old)
            if found != count:
                problems.append(f"   - {label}: esperado {count}x, encontrado {found}x\n     trecho: {old.strip().splitlines()[0][:100]}")
                continue
            new = new.replace(old, rep)
        if problems:
            print("❌ Alguns trechos esperados de src/main.ts não foram encontrados:")
            print("\n".join(problems))
            print("   O arquivo pode ter sido editado à mão. Nada foi alterado.")
            sys.exit(1)

        write(MAIN, new)
        print("  ✅ src/main.ts atualizado")

    if MARKER in css:
        print("ℹ️  editor.css já tem a toolbar fixa. Nada a fazer.")
    else:
        write(EDITOR_CSS, css.rstrip("\n") + "\n" + CSS_ADD)
        print("  ✅ src/styles/editor.css atualizado")

    print("""
Próximos passos:
  1. Teste local:   npm run dev   (abra http://localhost:5173)
     - escreva, recarregue a página: deve voltar na mesma anotação, com tudo lá
     - o botão no topo mostra Salvar -> Salvando... -> Salvo
  2. Confira o build:   npm run build
  3. Publique:
       git add .
       git commit -m "Salvamento confiável, botão Salvar, ordem por data e toolbar fixa"
       git push
     A Vercel atualiza sozinha. Não precisa publicar o backend de novo.
""")


if __name__ == "__main__":
    main()
