import './pwa';
import './styles/global.css';
import './styles/sidebar.css';
import './styles/editor.css';
import './styles/pendrive.css';
import './styles/modal.css';
import { NoteItem, AttachmentItem, NoteFormat } from './types';
import { api } from './api';
import { initTableTools, serializeRich } from './tableTools'; // FORMULAS-ANOTADOR

// ==========================================
// ESTADO GLOBAL DA APLICAÇÃO
// ==========================================
const STORAGE_KEY = 'anotador_notes_v4';
const THEME_KEY = 'anotador_theme';
const MAX_VISITOR_BYTES = 10 * 1024 * 1024; // 10 MB

let notes: NoteItem[] = [];
let currentNoteId: string | null = null;
let currentTableTarget: HTMLTableElement | null = null;

// ==========================================
// SEED INICIAL DE NOTAS
// ==========================================
function getInitialNotes(): NoteItem[] {
  const now = Date.now();
  const thirtyDays = 30 * 24 * 60 * 60 * 1000;

  return [
    {
      id: 'nota-1',
      title: 'Boas-vindas ao Anotador',
      format: 'rich',
      content: `<h1>Bem-vinda ao seu novo espaço de anotações!</h1>
<p>O <strong>Anotador</strong> é um bloco de notas direto e sem distrações projetado para o dia a dia. Permite criar e alternar entre anotações em texto simples (.txt) ou texto enriquecido (com formatação, destaques em marca-texto e tabelas), além de contar com a função <strong>Pendrive</strong> integrada logo abaixo do editor para transferência rápida e temporária de arquivos de qualquer formato entre celular, tablet e computador.</p>
<p>Na parte técnica, a aplicação conta com frontend em <strong>TypeScript</strong> com CSS modularizado e backend em <strong>NestJS</strong>. A infraestrutura em nuvem utiliza serviços gerenciados da <strong>AWS</strong>: <strong>Amazon S3</strong> para guarda e transferência temporária de anexos com expiração programada de até 30 dias, e <strong>Amazon DynamoDB</strong> para armazenamento rápido NoSQL de anotações e compartilhamento temporário por links seguros com autodestruição em 24 horas.</p>
<div class="table-wrapper">
  <table class="editor-table">
    <thead>
      <tr>
        <th>Recurso</th>
        <th>Descrição</th>
        <th>Status</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Bloco de Notas</td>
        <td>Editor rápido com formatação e modo TXT</td>
        <td>Pronto</td>
      </tr>
      <tr>
        <td>Pendrive Nuvem</td>
        <td>Transferência ágil entre celular, tablet e PC</td>
        <td>Ativo (30 dias)</td>
      </tr>
    </tbody>
  </table>
</div>
<p>Role para baixo para conferir a seção <strong>Pendrive</strong> logo abaixo do texto!</p>`,
      updatedAt: now,
      attachments: [
        {
          id: 'att-1',
          name: 'guia_rapido_anotador.txt',
          size: 1420,
          type: 'text/plain',
          dataUrl: 'data:text/plain;base64,R3VpYSByw6FwaWRvIGRvIEFub3RhZG9yIQ==',
          createdAt: now,
          expiresAt: now + (5 * 24 * 60 * 60 * 1000),
        }
      ]
    },
    {
      id: 'nota-2',
      title: 'Lembretes e Tarefas da Semana',
      format: 'txt',
      content: `[ ] Estudar módulos avançados do Nest.js
[ ] Revisar políticas de segurança IAM e DynamoDB na AWS
[ ] Testar responsividade no tablet e smartphone
[ ] Praticar comandos do Git e versionamento`,
      updatedAt: now - 3600000,
      attachments: []
    }
  ];
}

// ==========================================
// PERSISTÊNCIA & STORAGE LOCAL
// ==========================================
// ANOTADOR-SALVAMENTO: salvamento confiável (cópia local + nuvem com novas tentativas)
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

// ANEXOS-NUVEM-ANOTADOR: espera a nuvem confirmar (até ~60s)
async function waitForCloudSave(timeoutMs: number = 60000): Promise<boolean> {
  if (!api.isLoggedIn()) return false;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (authExpired) return false;
    if (!saveInFlight) {
      const ok = await flushCloudSave();
      if (ok && dirtyIds.size === 0) return true;
      if (saveState === 'error') return false;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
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
    local: ['Só no navegador', 'Salvo apenas neste navegador. Para guardar na nuvem e abrir em outros aparelhos, entre na sua conta.'],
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

function calculateTotalBytes(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || '';
    return new Blob([raw]).size;
  } catch {
    return 0;
  }
}

// ==========================================
// TEMA CLARO / ESCURO
// ==========================================
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light') {
    document.body.classList.add('light-theme');
  } else {
    document.body.classList.remove('light-theme');
  }
  updateThemeButton();
}

function toggleTheme() {
  const isLight = document.body.classList.toggle('light-theme');
  localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark');
  updateThemeButton();
}

function updateThemeButton() {
  const btn = document.getElementById('theme-toggle-btn');
  if (!btn) return;
  const isLight = document.body.classList.contains('light-theme');
  btn.innerHTML = isLight ? `
    <svg class="w-5 h-5 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
    </svg>
  ` : `
    <svg class="w-5 h-5 text-indigo-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
    </svg>
  `;
}

// ==========================================
// NOTIFICAÇÃO TOAST
// ==========================================
function showToast(msg: string) {
  const existing = document.querySelector('.toast-notice');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'toast-notice';
  toast.innerHTML = `
    <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
    <span>${msg}</span>
  `;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ==========================================
// RENDERIZAÇÃO DA SIDEBAR
// ==========================================
function renderSidebar(searchQuery: string = currentSearchQuery()) {
  const listEl = document.getElementById('note-list');
  if (!listEl) return;

  const filtered = sortedNotes().filter(n => {
    const q = searchQuery.toLowerCase();
    return n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q);
  });

  listEl.innerHTML = '';
  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="p-6 text-center text-xs" style="color: var(--text-muted)">
        Nenhuma anotação encontrada.
      </div>
    `;
    return;
  }

  filtered.forEach(note => {
    const item = document.createElement('div');
    item.className = `note-item ${note.id === currentNoteId ? 'active' : ''}`;
    
    const now = Date.now();
    const dateFormatted = formatEditedAt(note.updatedAt);
    const hasAttachments = note.attachments && note.attachments.length > 0;
    
    // Calcula quantos dias faltam para o anexo mais próximo expirar
    let minDaysLeft = Infinity;
    if (hasAttachments) {
      note.attachments.forEach(att => {
        const days = Math.max(0, Math.ceil((att.expiresAt - now) / (1000 * 60 * 60 * 24)));
        if (days < minDaysLeft) minDaysLeft = days;
      });
    }

    const isExpiringSoon = hasAttachments && minDaysLeft <= 7;

    item.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="note-item-title">${escapeHtml(note.title || 'Sem título')}</span>
        ${hasAttachments ? `
          <span title="${note.attachments.length} anexo(s) no Pendrive" class="text-emerald-400 shrink-0 flex items-center">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
            </svg>
          </span>
        ` : ''}
      </div>

      ${isExpiringSoon ? `
        <div class="note-expiring-alert" title="Anexo prestes a expirar">
          <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <span>Expira em ${minDaysLeft === 0 ? '< 24h' : `${minDaysLeft} dia${minDaysLeft > 1 ? 's' : ''}`}</span>
        </div>
      ` : ''}

      <div class="note-item-footer">
        <span title="Última alteração">${dateFormatted}</span>
        <span class="${note.format === 'rich' ? 'badge-tag' : 'badge-tag-orange'}">
          ${note.format === 'rich' ? 'Formatado' : 'TXT'}
        </span>
      </div>
    `;

    item.addEventListener('click', () => {
      selectNote(note.id);
      closeMobileSidebar();
    });

    listEl.appendChild(item);
  });
}

function updateStorageMeter() {
  const meterLabel = document.getElementById('storage-meter-label');
  const meterText = document.getElementById('storage-meter-text');
  const meterFill = document.getElementById('storage-meter-fill');
  const statusInfo = document.getElementById('storage-status-info');
  const statusDot = document.getElementById('storage-status-dot');
  const statusText = document.getElementById('storage-status-text');

  if (!meterText || !meterFill) return;

  const session = api.getUserSession();
  if (session && api.isLoggedIn()) {
    const quota = session.quotaBytes || (session.isOwner ? 1024 * 1024 * 1024 : 10 * 1024 * 1024);
    let totalBytes = 0;
    notes.forEach((n) => {
      (n.attachments || []).forEach((att) => {
        totalBytes += att.size || 0;
      });
    });
    const quotaMB = Math.round(quota / (1024 * 1024));
    const usedMB = (totalBytes / (1024 * 1024)).toFixed(1);
    const percent = Math.min(100, Math.round((totalBytes / quota) * 100));

    if (meterLabel) meterLabel.textContent = 'Armazenamento do Pendrive';
    meterText.textContent = `${usedMB} MB / ${quotaMB} MB`;
    meterFill.style.width = `${percent}%`;
    meterFill.style.backgroundColor = percent > 85 ? 'var(--danger-red)' : 'var(--accent-mint)';

    if (statusText) statusText.textContent = 'Sincronizado na Nuvem';
    if (statusDot) statusDot.className = 'w-2 h-2 rounded-full bg-emerald-400';
    if (statusInfo) statusInfo.setAttribute('title', 'Suas anotações e arquivos do Pendrive estão seguros e sincronizados na nuvem AWS (DynamoDB e S3).');
  } else {
    const used = calculateTotalBytes();
    const usedMB = (used / (1024 * 1024)).toFixed(1);
    const percent = Math.min(100, Math.round((used / MAX_VISITOR_BYTES) * 100));

    if (meterLabel) meterLabel.textContent = 'Pendrive Local';
    meterText.textContent = `${usedMB} MB / 10 MB`;
    meterFill.style.width = `${percent}%`;
    meterFill.style.backgroundColor = percent > 85 ? 'var(--danger-red)' : 'var(--accent-mint)';

    if (statusText) statusText.textContent = 'Salvo no navegador (sem nuvem)';
    if (statusDot) statusDot.className = 'w-2 h-2 rounded-full bg-amber-400';
    if (statusInfo) statusInfo.setAttribute('title', 'Anotações e arquivos ficam salvos apenas na memória local deste navegador (localStorage). Para sincronizar na nuvem e acessar em outros aparelhos, faça login.');
  }
}

// ==========================================
// RENDERIZAÇÃO DO EDITOR PRINCIPAL
// ==========================================
function selectNote(noteId: string) {
  currentNoteId = noteId;
  rememberCurrentNote(noteId);
  const note = notes.find(n => n.id === noteId);
  if (!note) return;

  renderSidebar();
  updateAuthHeaderBtn();
  renderEditor(note);
}

function renderEditor(note: NoteItem) {
  const container = document.getElementById('editor-view');
  if (!container) return;
  const prevArea = document.querySelector('.editor-scroll-area') as HTMLElement | null;
  const keepScroll = prevArea && container.dataset.noteId === note.id ? prevArea.scrollTop : null;

  container.innerHTML = `
    <!-- Header da Nota -->
    <header class="editor-header">
      <div class="flex items-center gap-3 flex-1 min-w-[280px]">
        <button id="mobile-toggle-btn" class="btn-icon lg:hidden" title="Abrir menu">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <input 
          id="note-title-input" 
          type="text" 
          class="note-title-input" 
          value="${escapeHtml(note.title)}" 
          placeholder="Título da anotação..." 
        />
        <button id="btn-auth-header" class="btn-auth" title="${api.isLoggedIn() ? 'Gerenciar minha conta' : 'Entrar ou cadastrar conta'}">
          <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
          </svg>
          <span id="auth-btn-label">${api.isLoggedIn() ? 'Minha Conta' : 'Entrar / Cadastrar'}</span>
        </button>
      </div>

      <div class="flex items-center gap-2">
        <button id="btn-save-note" class="btn-save" data-state="saved" title="Salvar agora (Ctrl+S)">
          <span class="save-dot"></span>
          <span id="save-status-label">Salvo</span>
        </button>

        <button id="btn-share" class="btn-secondary" title="Compartilhar link de 24h">
          <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
          </svg>
          <span class="hidden md:inline">Compartilhar (24h)</span>
        </button>

        <button id="btn-export-txt" class="btn-secondary" title="Baixar arquivo TXT">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span class="hidden md:inline">Baixar .TXT</span>
        </button>

        <button id="btn-export-pdf" class="btn-secondary" title="Imprimir / Salvar em PDF">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
          </svg>
          <span class="hidden md:inline">PDF</span>
        </button>

        <button id="btn-delete-note" class="btn-danger" title="Excluir esta anotação">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </button>
      </div>
    </header>

    <!-- Área de rolagem vertical contínua -->
    <div class="editor-scroll-area">
      <!-- Card com borda clara delimitando a área de texto -->
      <div class="editor-card">
        ${note.format === 'rich' ? renderRichToolbar() : ''}
        
        <!-- Bloco de edição -->
        ${note.format === 'rich' ? `
          <div 
            id="editor-body-rich" 
            class="editor-body-rich" 
            contenteditable="true" 
            data-placeholder="Comece a digitar sua nota enriquecida..."
          >${note.content}</div>
        ` : `
          <textarea 
            id="editor-body-txt" 
            class="editor-body-txt" 
            placeholder="Digite seu texto simples aqui..."
          >${escapeHtml(note.content)}</textarea>
        `}
      </div>

      <!-- Barra de Controle de Tabela contextual (quando usuário clica em tabela) -->
      <div id="table-tools-bar" class="hidden">
        <div class="table-action-bar">
          <span class="font-bold text-emerald-400 mr-2 flex items-center gap-1">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
            Tabela:
          </span>
          <button id="tbl-add-row" class="table-action-btn">+ Linha</button>
          <button id="tbl-del-row" class="table-action-btn">- Linha</button>
          <button id="tbl-add-col" class="table-action-btn">+ Coluna</button>
          <button id="tbl-del-col" class="table-action-btn">- Coluna</button>
          <button id="tbl-remove" class="table-action-btn text-red-400 hover:text-red-300">🗑️ Excluir Tabela</button>
          <span id="tbl-cell-ref" class="table-cell-ref"></span>
          <span class="table-formula-hint">Fórmulas: =SOMA(B2:B9) · =CONT(B2:B9) · =MÉDIA(B2:B9) · =B2-C2 · =B2*C2 · =B2/C2 — colunas A, B, C…; linha 1 é o cabeçalho.</span>
        </div>
      </div>

      <!-- Seção Pendrive: Localizada naturalmente ABAIXO do texto -->
      <div class="pendrive-section">
        <div class="pendrive-header">
          <div class="pendrive-title">
            <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2" />
            </svg>
            <span>Pendrive de Arquivos da Anotação</span>
          </div>
          <span class="text-xs" style="color: var(--text-muted)">
            Transferência rápida entre dispositivos (qualquer formato e .ZIP)
          </span>
        </div>

        <div class="pendrive-banner">
          <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span>
            <strong>Regra do Pendrive:</strong> Arquivos vinculados a esta anotação ficam disponíveis para download por até <strong>30 dias</strong>.
          </span>
        </div>

        <!-- Zona de Upload de Arquivos -->
        <div id="pendrive-dropzone" class="pendrive-dropzone cursor-pointer">
          <input type="file" id="pendrive-file-input" class="hidden" multiple />
          <svg class="w-8 h-8 text-emerald-400 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
          </svg>
          <div class="text-sm font-medium pointer-events-none" style="color: var(--text-primary)">
            Arraste seus arquivos para cá ou <span id="btn-select-files" class="text-emerald-400 underline font-semibold pointer-events-auto">clique para anexar</span>
          </div>
          <div class="text-xs pointer-events-none" style="color: var(--text-muted)">
            Envie documentos, fotos, zips, PDFs (qualquer formato)
          </div>
        </div>

        <!-- Lista de Anexos do Pendrive -->
        <div id="attachment-list" class="attachment-list">
          ${renderAttachmentList(note.attachments)}
        </div>
      </div>
    </div>
  `;

  bindEditorEvents(note);
  afterEditorRender(note, keepScroll);
}

// ==========================================
// BARRA DE FERRAMENTAS - APENAS ÍCONES
// ==========================================
function renderRichToolbar(): string {
  return `
    <div class="editor-toolbar">
      <!-- Seletor de Título -->
      <select id="tool-heading" class="toolbar-select" title="Formatar tamanho de título">
        <option value="p">Texto Normal</option>
        <option value="h1">Título 1</option>
        <option value="h2">Título 2</option>
        <option value="h3">Título 3</option>
      </select>

      <!-- Seletor de Fonte -->
      <select id="tool-font" class="toolbar-select" title="Família da fonte">
        <option value="sans">Sans-serif</option>
        <option value="serif">Serifada</option>
        <option value="monospace">Código / Mono</option>
      </select>

      <div class="toolbar-separator"></div>

      <!-- Negrito -->
      <button id="tool-bold" class="btn-icon font-bold" title="Negrito (Ctrl+B)">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M15.6 10.79c.97-.67 1.65-1.77 1.65-2.79 0-2.26-1.75-4-4-4H7v14h7.04c2.09 0 3.71-1.7 3.71-3.79 0-1.52-.86-2.82-2.15-3.42zM10 6.5h3c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5h-3v-3zm3.5 9H10v-3h3.5c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5z"/>
        </svg>
      </button>

      <!-- Itálico -->
      <button id="tool-italic" class="btn-icon italic" title="Itálico (Ctrl+I)">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M10 4v3h2.21l-3.42 8H6v3h8v-3h-2.21l3.42-8H18V4z"/>
        </svg>
      </button>

      <!-- Sublinhado -->
      <button id="tool-underline" class="btn-icon underline" title="Sublinhado (Ctrl+U)">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M12 17c3.31 0 6-2.69 6-6V3h-2.5v8c0 1.93-1.57 3.5-3.5 3.5S8.5 12.93 8.5 11V3H6v8c0 3.31 2.69 6 6 6zm-7 2v2h14v-2H5z"/>
        </svg>
      </button>

      <!-- Tachado -->
      <button id="tool-strike" class="btn-icon" title="Tachado (riscado)">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M10 19h4v-3h-4v3zM5 4v3h5v3h4V7h5V4H5zM3 14h18v-2H3v2z"/>
        </svg>
      </button>

      <!-- Marca-texto com cores -->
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
      </div>

      <div class="toolbar-separator"></div>

      <!-- Lista de Tópicos (Bullets) -->
      <button id="tool-bullet-list" class="btn-icon" title="Lista de marcadores">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M4 10.5c-.83 0-1.5.67-1.5 1.5s.67 1.5 1.5 1.5 1.5-.67 1.5-1.5-.67-1.5-1.5-1.5zm0-6c-.83 0-1.5.67-1.5 1.5S3.17 7.5 4 7.5 5.5 6.83 5.5 6 4.83 4.5 4 4.5zm0 12c-.83 0-1.5.68-1.5 1.5s.68 1.5 1.5 1.5 1.5-.68 1.5-1.5-.67-1.5-1.5-1.5zM7 19h14v-2H7v2zm0-6h14v-2H7v2zm0-8v2h14V5H7z"/>
        </svg>
      </button>

      <!-- Lista Numerada -->
      <button id="tool-number-list" class="btn-icon" title="Lista numerada">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M2 17h2v.5H3v1h1v.5H2v1h3v-4H2v1zm1-9h1V4H2v1h1v3zm-1 3h1.8L2 13.1v.9h3v-1H3.2L5 10.9V10H2v1zm5-6v2h14V5H7zm0 14h14v-2H7v2zm0-6h14v-2H7v2z"/>
        </svg>
      </button>

      <!-- Tabela -->
      <button id="tool-table" class="btn-icon" title="Inserir tabela">
        <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
          <path d="M20 3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 2v3H4V5h16zm-9 5v4H4v-4h7zm2 0h7v4h-7v-4zm-2 6v4H4v-4h7zm2 0h7v4h-7v-4z"/>
        </svg>
      </button>

      <div class="toolbar-separator"></div>

      <!-- Limpar Formatação (Borracha) -->
      <button id="tool-clear" class="btn-icon" title="Limpar formatação">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
        </svg>
      </button>
    </div>
  `;
}

// ==========================================
// RENDERIZAÇÃO DA LISTA DE ANEXOS
// ==========================================
function renderAttachmentList(attachments: AttachmentItem[]): string {
  if (!attachments || attachments.length === 0) {
    return `
      <div class="empty-pendrive">
        <svg class="w-8 h-8 mx-auto text-slate-600 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
        </svg>
        <p class="text-xs text-slate-400">Nenhum arquivo no Pendrive desta anotação.</p>
        <p class="text-[11px] text-slate-500 mt-1">Arraste e solte arquivos aqui ou clique no botão acima para transferir.</p>
      </div>
    `;
  }

  const now = Date.now();

  return attachments.map(att => {
    const remainingMs = att.expiresAt - now;
    const remainingDays = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));
    const sizeKB = (att.size / 1024).toFixed(1);
    const isCritical = remainingDays <= 7;
    const isS3 = !!att.fileKey;

    let badgeClass = 'badge-days';
    let badgeText = `${remainingDays}d restantes`;

    if (remainingDays <= 0) {
      badgeClass = 'badge-expired';
      badgeText = 'Expirado';
    } else if (isCritical) {
      badgeClass = 'badge-critical';
      badgeText = `Expira em ${remainingDays}d!`;
    }

    return `
      <div class="att-card ${isCritical ? 'border-red-500/30' : ''}" data-id="${att.id}">
        <div class="att-left">
          <div class="att-icon">
            <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
          <div class="att-info">
            <div class="att-name truncate" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</div>
            <div class="att-meta">
              <span>${sizeKB} KB</span>
              <span class="badge-pendrive ${badgeClass}">${badgeText}</span>
              <span class="text-[10px] text-slate-500">${isS3 ? '☁️ S3 AWS' : '💾 Local'}</span>
            </div>
          </div>
        </div>
        <div class="att-actions">
          <button class="btn-icon btn-dl-att" data-id="${att.id}" title="Baixar arquivo">
            <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
          </button>
          <button class="btn-danger btn-del-att" data-id="${att.id}" title="Excluir anexo">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
    `;
  }).join('');
}
// ==========================================
// EVENTOS DO EDITOR E FERRAMENTAS
// ==========================================

// ==========================================
// AUTENTICAÇÃO E MODAL DE LOGIN / CADASTRO
// ==========================================
function updateAuthHeaderBtn() {
  const btnLabel = document.getElementById('auth-btn-label');
  const btn = document.getElementById('btn-auth-header');
  if (!btnLabel || !btn) return;

  btn.onclick = (e) => {
    e.preventDefault();
    openAuthModal();
  };

  const session = api.getUserSession();
  if (session && api.isLoggedIn()) {
    btnLabel.textContent = 'Minha Conta';
    btn.setAttribute('title', `Conectada como ${session.email}. Clique para gerenciar sua conta.`);
  } else {
    btnLabel.textContent = 'Entrar / Cadastrar';
    btn.setAttribute('title', 'Fazer login ou criar conta no Anotador');
  }
}

function openAuthModal() {
  const existing = document.getElementById('auth-modal');
  if (existing) existing.remove();

  const session = api.getUserSession();
  const modal = document.createElement('div');
  modal.id = 'auth-modal';
  modal.className = 'modal-overlay';

  if (session && api.isLoggedIn()) {
    const quotaMB = Math.round((session.quotaBytes || (session.isOwner ? 1024 * 1024 * 1024 : 10 * 1024 * 1024)) / (1024 * 1024));
    modal.innerHTML = `
      <div class="modal-card max-w-md">
        <div class="modal-header">
          <div class="modal-title">
            <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>Minha Conta</span>
          </div>
          <button id="btn-close-auth-modal" class="btn-icon">✕</button>
        </div>
        <div class="modal-body space-y-4">
          <div class="p-4 bg-slate-900/60 rounded-xl border border-slate-700/60 space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-xs text-slate-400">Nome</span>
              <span class="text-sm font-semibold text-white">${escapeHtml(session.name)}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-xs text-slate-400">E-mail</span>
              <span class="text-sm text-slate-200">${escapeHtml(session.email)}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-xs text-slate-400">Armazenamento do Pendrive</span>
              <span class="text-xs font-semibold text-emerald-400 font-mono">${quotaMB} MB</span>
            </div>
          </div>
          <p class="text-xs text-slate-400 leading-relaxed">
            Suas anotações estão sincronizadas e os arquivos do Pendrive ficam disponíveis para download por até <strong>30 dias</strong>.
          </p>
        </div>
        <div class="modal-footer justify-between">
          <button id="btn-logout-account" class="btn-danger flex items-center gap-1.5 text-xs">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            Sair da Conta
          </button>
          <button id="btn-close-session-modal" class="btn-secondary">Fechar</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    const closeModal = () => modal.remove();
    document.getElementById('btn-close-auth-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-close-session-modal')?.addEventListener('click', closeModal);
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };

    document.getElementById('btn-logout-account')?.addEventListener('click', () => {
      if (dirtyIds.size > 0 && !confirm('Há alterações que ainda não foram para a nuvem. Se sair agora, elas serão perdidas. Sair mesmo assim?')) return;
      clearCloudBackup();
      resetSyncState();
      api.clearSession();
      closeModal();
      notes = loadNotes();
      currentNoteId = pickInitialNoteId();
      renderSidebar();
      updateAuthHeaderBtn();
      updateStorageMeter();
      if (currentNoteId) selectNote(currentNoteId);
      showToast('Você saiu da sua conta.');
    });
    return;
  }

  // Se não estiver logado
  modal.innerHTML = `
    <div class="modal-card max-w-md">
      <div class="modal-header">
        <div class="modal-title">
          <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
          </svg>
          <span id="auth-modal-title">Entrar no Anotador</span>
        </div>
        <button id="btn-close-auth-modal" class="btn-icon">✕</button>
      </div>

      <div class="modal-body space-y-4">
        <div class="flex bg-slate-900/80 p-1 rounded-xl border border-slate-700/60">
          <button id="tab-login" class="flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
            Já tenho conta
          </button>
          <button id="tab-register" class="flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white">
            Criar conta
          </button>
        </div>

        <div id="auth-error-box" class="hidden p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs"></div>

        <form id="auth-form" class="space-y-3">
          <div id="field-name-group" class="hidden space-y-1">
            <label class="block text-xs font-medium text-slate-300">Seu Nome</label>
            <input type="text" id="auth-name" placeholder="Ex: Caroline Rocha" class="w-full px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:border-emerald-500" />
          </div>

          <div class="space-y-1">
            <label class="block text-xs font-medium text-slate-300">E-mail</label>
            <input type="email" id="auth-email" required placeholder="seuemail@exemplo.com" class="w-full px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:border-emerald-500" />
          </div>

          <div class="space-y-1">
            <label class="block text-xs font-medium text-slate-300">Senha</label>
            <input type="password" id="auth-password" required minlength="6" placeholder="Mínimo 6 caracteres" class="w-full px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:border-emerald-500" />
          </div>

          <button type="submit" id="auth-submit-btn" class="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition-all shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2">
            Entrar
          </button>
        </form>

        <p class="text-[11px] text-slate-400 text-center leading-relaxed">
          Ao entrar, suas anotações e arquivos do Pendrive são salvos na nuvem <strong>AWS (DynamoDB e S3)</strong> com links de compartilhamento válidos por 24h.
        </p>
      </div>

      <div class="modal-footer justify-end">
        <button id="btn-cancel-auth" class="btn-secondary">Cancelar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  const closeModal = () => modal.remove();
  document.getElementById('btn-close-auth-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-cancel-auth')?.addEventListener('click', closeModal);
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };

  let isRegister = false;
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const fieldNameGroup = document.getElementById('field-name-group');
  const authTitle = document.getElementById('auth-modal-title');
  const submitBtn = document.getElementById('auth-submit-btn') as HTMLButtonElement;
  const errorBox = document.getElementById('auth-error-box');

  const setTab = (register: boolean) => {
    isRegister = register;
    if (errorBox) errorBox.classList.add('hidden');
    if (isRegister) {
      tabRegister!.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
      tabLogin!.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white';
      fieldNameGroup?.classList.remove('hidden');
      if (authTitle) authTitle.textContent = 'Criar Conta no Anotador';
      if (submitBtn) submitBtn.textContent = 'Cadastrar e Conectar';
    } else {
      tabLogin!.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
      tabRegister!.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white';
      fieldNameGroup?.classList.add('hidden');
      if (authTitle) authTitle.textContent = 'Entrar no Anotador';
      if (submitBtn) submitBtn.textContent = 'Entrar';
    }
  };

  tabLogin?.addEventListener('click', () => setTab(false));
  tabRegister?.addEventListener('click', () => setTab(true));

  const authForm = document.getElementById('auth-form') as HTMLFormElement;
  authForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (errorBox) errorBox.classList.add('hidden');
    const email = (document.getElementById('auth-email') as HTMLInputElement)?.value.trim();
    const password = (document.getElementById('auth-password') as HTMLInputElement)?.value;
    const name = (document.getElementById('auth-name') as HTMLInputElement)?.value.trim() || 'Usuária';

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Conectando...';
    }

    try {
      let res;
      if (isRegister) {
        res = await api.register(name, email, password);
      } else {
        res = await api.login(email, password);
      }

      api.setSession(res.token, res.user);
      closeModal();

      // Carrega anotações do backend
      try {
        const cloudNotes = await api.listNotes();
        notes = prepareCloudNotes(cloudNotes);
      } catch {
        notes = loadNotes();
      }

      currentNoteId = pickInitialNoteId();
      renderSidebar();
      updateAuthHeaderBtn();
      updateStorageMeter();
      if (currentNoteId) selectNote(currentNoteId);
      showToast(`Bem-vinda, ${res.user.name}!`);
    } catch (err: any) {
      if (errorBox) {
        errorBox.textContent = err.message || 'Erro ao comunicar com o servidor NestJS';
        errorBox.classList.remove('hidden');
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = isRegister ? 'Cadastrar e Conectar' : 'Entrar';
      }
    }
  });
}

function bindEditorEvents(note: NoteItem) {
  // Atualização do título
  const titleInput = document.getElementById('note-title-input') as HTMLInputElement;
  if (titleInput) {
    titleInput.addEventListener('input', () => {
      note.title = titleInput.value.trim() || 'Sem título';
      note.updatedAt = Date.now();
      saveNotes([...notes]);
    });
  }

  // Mobile menu toggle
  const mobileToggle = document.getElementById('mobile-toggle-btn');
  if (mobileToggle) {
    mobileToggle.addEventListener('click', openMobileSidebar);
  }

  // Atualização de conteúdo
  if (note.format === 'rich') {
    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      richBody.addEventListener('input', () => {
        note.content = serializeRich(richBody);
        note.updatedAt = Date.now();
        saveNotes([...notes]);
      });

      // Detecção de clique em tabela para exibir botões de linha/coluna
      richBody.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const table = target.closest('table') as HTMLTableElement | null;
        const bar = document.getElementById('table-tools-bar');
        if (table && bar) {
          currentTableTarget = table;
          bar.classList.remove('hidden');
        } else if (bar) {
          bar.classList.add('hidden');
          currentTableTarget = null;
        }
      });
    }

    bindRichToolbarActions(note);
    const rbTable = document.getElementById('editor-body-rich');
    if (rbTable) {
      initTableTools(rbTable, () => {
        note.content = serializeRich(rbTable);
        note.updatedAt = Date.now();
        saveNotes([...notes]);
      });
    }
  } else {
    const txtBody = document.getElementById('editor-body-txt') as HTMLTextAreaElement;
    if (txtBody) {
      txtBody.addEventListener('input', () => {
        note.content = txtBody.value;
        note.updatedAt = Date.now();
        saveNotes([...notes]);
      });
    }
  }

  // Botão de Login / Cadastro no Cabeçalho
  const authHeaderBtn = document.getElementById('btn-auth-header');
  if (authHeaderBtn) {
    authHeaderBtn.onclick = (e) => {
      e.preventDefault();
      openAuthModal();
    };
  }

  // Ações do Cabeçalho: Compartilhar, Exportar TXT, PDF, Excluir
  const btnSave = document.getElementById('btn-save-note');
  if (btnSave) btnSave.addEventListener('click', () => { void saveNow(); });

  const btnShare = document.getElementById('btn-share');
  if (btnShare) btnShare.addEventListener('click', () => openShareModal(note));

  const btnExportTxt = document.getElementById('btn-export-txt');
  if (btnExportTxt) btnExportTxt.addEventListener('click', () => exportNoteAsTxt(note));

  const btnExportPdf = document.getElementById('btn-export-pdf');
  if (btnExportPdf) btnExportPdf.addEventListener('click', () => window.print());

  const btnDelete = document.getElementById('btn-delete-note');
  if (btnDelete) btnDelete.addEventListener('click', () => confirmDeleteNote(note.id));

  // Ações da Tabela
  bindTableActionButtons(note);

  // Ações do Pendrive (Upload e Download)
  bindPendriveActions(note);
}

// ==========================================
// AÇÕES DA BARRA DE FORMATAÇÃO
// ==========================================
function bindRichToolbarActions(note: NoteItem) {
  const exec = (cmd: string, val: string = '') => {
    document.execCommand(cmd, false, val);
    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      note.content = richBody.innerHTML;
      note.updatedAt = Date.now();
      saveNotes([...notes]);
      richBody.focus();
    }
  };

  // Seletor de Título
  const headingSelect = document.getElementById('tool-heading') as HTMLSelectElement;
  if (headingSelect) {
    headingSelect.addEventListener('change', () => {
      const val = headingSelect.value;
      exec('formatBlock', val === 'p' ? '<p>' : `<${val}>`);
    });
  }

  // Seletor de Fonte
  const fontSelect = document.getElementById('tool-font') as HTMLSelectElement;
  if (fontSelect) {
    fontSelect.addEventListener('change', () => {
      exec('fontName', fontSelect.value);
    });
  }

  // Botões de Formatação Básica
  document.getElementById('tool-bold')?.addEventListener('click', () => exec('bold'));
  document.getElementById('tool-italic')?.addEventListener('click', () => exec('italic'));
  document.getElementById('tool-underline')?.addEventListener('click', () => exec('underline'));
  document.getElementById('tool-strike')?.addEventListener('click', () => exec('strikeThrough'));

  // MARCA-TEXTO COM CORES (FORMULAS-ANOTADOR)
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

  // Listas
  document.getElementById('tool-bullet-list')?.addEventListener('click', () => exec('insertUnorderedList'));
  document.getElementById('tool-number-list')?.addEventListener('click', () => exec('insertOrderedList'));

  // Inserir Tabela
  document.getElementById('tool-table')?.addEventListener('click', () => {
    const tableHtml = `
      <div class="table-wrapper">
        <table class="editor-table">
          <thead>
            <tr>
              <th>Coluna 1</th>
              <th>Coluna 2</th>
              <th>Coluna 3</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Item 1</td>
              <td>Descrição</td>
              <td>Valor</td>
            </tr>
            <tr>
              <td>Item 2</td>
              <td>Outra nota</td>
              <td>Ativo</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p><br></p>
    `;
    exec('insertHTML', tableHtml);
    showToast('Tabela inserida. Clique nela para adicionar ou remover linhas e colunas!');
  });

  // Limpar Formatação
  document.getElementById('tool-clear')?.addEventListener('click', () => {
    exec('removeFormat');
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const el = selection.anchorNode?.parentElement;
      if (el && el.tagName === 'MARK') {
        const text = document.createTextNode(el.textContent || '');
        el.parentNode?.replaceChild(text, el);
      }
    }
    showToast('Formatação limpa');
  });
}

// ==========================================
// CONTROLES CONTEXTUAIS DE TABELA
// ==========================================
function bindTableActionButtons(note: NoteItem) {
  const saveContent = () => {
    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      note.content = serializeRich(richBody);
      note.updatedAt = Date.now();
      saveNotes([...notes]);
    }
  };

  // Adicionar Linha
  document.getElementById('tbl-add-row')?.addEventListener('click', () => {
    if (!currentTableTarget) return;
    const body = currentTableTarget.querySelector('tbody') || currentTableTarget;
    const cols = currentTableTarget.querySelector('tr')?.children.length || 2;
    const row = document.createElement('tr');
    for (let i = 0; i < cols; i++) {
      const cell = document.createElement('td');
      cell.textContent = 'Novo dado';
      row.appendChild(cell);
    }
    body.appendChild(row);
    saveContent();
    showToast('Linha adicionada à tabela');
  });

  // Remover Linha
  document.getElementById('tbl-del-row')?.addEventListener('click', () => {
    if (!currentTableTarget) return;
    const rows = currentTableTarget.querySelectorAll('tr');
    if (rows.length > 2) {
      rows[rows.length - 1].remove();
      saveContent();
      showToast('Última linha removida');
    } else {
      showToast('A tabela precisa ter ao menos uma linha');
    }
  });

  // Adicionar Coluna
  document.getElementById('tbl-add-col')?.addEventListener('click', () => {
    if (!currentTableTarget) return;
    const headRow = currentTableTarget.querySelector('thead tr');
    if (headRow) {
      const th = document.createElement('th');
      th.textContent = `Coluna ${headRow.children.length + 1}`;
      headRow.appendChild(th);
    }
    const bodyRows = currentTableTarget.querySelectorAll('tbody tr');
    bodyRows.forEach(row => {
      const td = document.createElement('td');
      td.textContent = '-';
      row.appendChild(td);
    });
    saveContent();
    showToast('Coluna adicionada à tabela');
  });

  // Remover Coluna
  document.getElementById('tbl-del-col')?.addEventListener('click', () => {
    if (!currentTableTarget) return;
    const rows = currentTableTarget.querySelectorAll('tr');
    if (rows.length > 0 && rows[0].children.length > 1) {
      rows.forEach(r => {
        if (r.lastElementChild) r.lastElementChild.remove();
      });
      saveContent();
      showToast('Coluna removida');
    } else {
      showToast('A tabela precisa ter ao menos uma coluna');
    }
  });

  // Excluir Tabela inteira
  document.getElementById('tbl-remove')?.addEventListener('click', () => {
    if (!currentTableTarget) return;
    const wrapper = currentTableTarget.closest('.table-wrapper') || currentTableTarget;
    wrapper.remove();
    document.getElementById('table-tools-bar')?.classList.add('hidden');
    currentTableTarget = null;
    saveContent();
    showToast('Tabela excluída');
  });
}

// ==========================================
// AÇÕES DO PENDRIVE (UPLOAD / DOWNLOAD)
// ==========================================
function bindPendriveActions(note: NoteItem) {
  const dropzone = document.getElementById('pendrive-dropzone');
  const fileInput = document.getElementById('pendrive-file-input') as HTMLInputElement;
  const selectBtn = document.getElementById('btn-select-files');

  if (fileInput) {
    fileInput.onchange = () => {
      if (fileInput.files && fileInput.files.length > 0) {
        handleFiles(fileInput.files, note);
        fileInput.value = '';
      }
    };
  }

  if (selectBtn && fileInput) {
    selectBtn.onclick = (e) => {
      e.stopPropagation();
      fileInput.click();
    };
  }

  if (dropzone && fileInput) {
    dropzone.onclick = (e) => {
      if (e.target !== fileInput) {
        fileInput.click();
      }
    };

    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    };
    dropzone.ondragleave = () => dropzone.classList.remove('dragover');
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files.length > 0) {
        handleFiles(e.dataTransfer.files, note);
      }
    };
  }

  // Botões de download do anexo
  document.querySelectorAll('.btn-dl-att').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const attId = (btn as HTMLElement).getAttribute('data-id');
      const att = note.attachments.find(a => a.id === attId);
      if (!att) return;

      if (att.fileKey) {
        showToast('Obtendo link de download...');
        try {
          const dlUrl = await api.getDownloadUrl(att.fileKey, att.name);
          const a = document.createElement('a');
          a.href = dlUrl;
          a.target = '_blank';
          a.download = att.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
        } catch (err: any) {
          alert('Erro ao baixar do S3: ' + (err.message || 'Falha de rede'));
        }
      } else if (att.dataUrl) {
        const a = document.createElement('a');
        a.href = att.dataUrl;
        a.download = att.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    });
  });

  // Botões de exclusão de anexo
  document.querySelectorAll('.btn-del-att').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const attId = (btn as HTMLElement).getAttribute('data-id');
      const att = note.attachments.find(a => a.id === attId);
      if (!att) return;

      if (confirm(`Excluir o arquivo "${att.name}" do pendrive?`)) {
        if (att.fileKey && api.isLoggedIn()) {
          try {
            await api.deleteFile(att.fileKey, att.size);
            showToast('Arquivo excluído');
          } catch (err) {
            console.warn('Erro ao deletar do S3:', err);
          }
        }
        note.attachments = note.attachments.filter(a => a.id !== attId);
        note.updatedAt = Date.now(); // ANEXOS-NUVEM-ANOTADOR
        saveNotes([...notes]);
        renderEditor(note);
        if (api.isLoggedIn()) {
          const ok = await waitForCloudSave();
          showToast(ok
            ? `Arquivo "${att.name}" excluído e anotação salva na nuvem.`
            : `Arquivo "${att.name}" excluído, mas a anotação ainda não foi salva na nuvem.`);
        } else {
          showToast(`Arquivo "${att.name}" excluído`);
        }
      }
    });
  });
}

async function handleFiles(fileList: FileList, note: NoteItem) {
  const session = api.getUserSession();
  const isLoggedIn = api.isLoggedIn() && session;

  if (isLoggedIn) {
    const quota = session.quotaBytes || (session.isOwner ? 1024 * 1024 * 1024 : 10 * 1024 * 1024);
    let addedBytes = 0;
    for (let i = 0; i < fileList.length; i++) addedBytes += fileList[i].size;

    let currentUsed = 0;
    notes.forEach(n => (n.attachments || []).forEach(a => currentUsed += (a.size || 0)));

    if (currentUsed + addedBytes > quota) {
      const quotaMb = Math.round(quota / (1024 * 1024));
      alert(`Limite do Pendrive atingido (${quotaMb} MB). Exclua arquivos para liberar espaço.`);
      return;
    }

    showToast(`Iniciando upload de ${fileList.length} arquivo(s) para o S3...`);
    let uploadedCount = 0;

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      try {
        // MULTIPART-ANOTADOR: envio em partes com progresso
        let lastShown = -1;
        const up = await api.uploadFile(file, (percent) => {
          if (percent === 100 || percent - lastShown >= 5) {
            lastShown = percent;
            showToast(`Enviando ${file.name}: ${percent}%`);
          }
        });

        const now = Date.now();
        const att: AttachmentItem = {
          id: up.fileKey,
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream',
          fileKey: up.fileKey,
          createdAt: now,
          expiresAt: now + (30 * 24 * 60 * 60 * 1000),
        };
        note.attachments.push(att);
        note.updatedAt = Date.now(); // ANEXOS-NUVEM-ANOTADOR
        uploadedCount++;
        showToast(`${file.name} enviado. Registrando na anotação...`);
      } catch (err: any) {
        console.error('Falha no upload do arquivo:', err);
        alert(`Erro ao enviar ${file.name}: ${err.message || 'Falha no S3'}`);
      }
    }

    saveNotes([...notes]);
    renderEditor(note);
    if (uploadedCount > 0) {
      const ok = await waitForCloudSave();
      if (ok) {
        showToast(`✓ ${uploadedCount} arquivo(s) salvo(s) na nuvem.`);
      } else {
        alert('O arquivo foi enviado, mas a anotação ainda NÃO foi salva na nuvem. ' +
          'Não feche a página: vou tentar de novo. Se o botão continuar em "Não salvo", clique nele.');
      }
    }
    return;
  }

  // MODO VISITANTE (localStorage)
  const currentTotal = calculateTotalBytes();
  let addedBytes = 0;
  for (let i = 0; i < fileList.length; i++) addedBytes += fileList[i].size;

  if (currentTotal + addedBytes > MAX_VISITOR_BYTES) {
    alert(`Limite de 10 MB excedido no modo visitante! Para armazenar até 1 GB e guardar na nuvem AWS, faça login na sua conta.`);
    return;
  }

  Array.from(fileList).forEach(file => {
    const reader = new FileReader();
    reader.onload = () => {
      const att: AttachmentItem = {
        id: 'att-' + Math.random().toString(36).substring(2, 9),
        name: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
        dataUrl: reader.result as string,
        createdAt: Date.now(),
        expiresAt: Date.now() + (30 * 24 * 60 * 60 * 1000)
      };
      note.attachments.push(att);
      saveNotes([...notes]);
      renderEditor(note);
      showToast(`Arquivo "${file.name}" anexado localmente`);
    };
    reader.readAsDataURL(file);
  });
}
// ==========================================
// EXPORTAÇÃO E COMPARTILHAMENTO
// ==========================================
function exportNoteAsTxt(note: NoteItem) {
  let text = `${note.title}\n==============================\n\n`;
  if (note.format === 'rich') {
    const temp = document.createElement('div');
    temp.innerHTML = note.content;
    text += temp.innerText || temp.textContent || '';
  } else {
    text += note.content;
  }

  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${note.title.toLowerCase().replace(/[^a-z0-9]/g, '_')}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('Download do arquivo TXT iniciado');
}

async function openShareModal(note: NoteItem) {
  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div class="modal-title">
          <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
          </svg>
          <span>Compartilhar Anotação</span>
        </div>
        <button id="modal-close-btn" class="btn-icon">✕</button>
      </div>
      <div class="modal-body space-y-4" id="share-modal-body">
        <div class="flex items-center justify-center p-6 text-slate-400">
          <span class="text-sm">Gerando link seguro de 24 horas...</span>
        </div>
      </div>
      <div class="modal-footer">
        <button id="modal-done-btn" class="btn-secondary">Fechar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modalOverlay);
  const close = () => modalOverlay.remove();
  document.getElementById('modal-close-btn')?.addEventListener('click', close);
  document.getElementById('modal-done-btn')?.addEventListener('click', close);
  modalOverlay.onclick = (e) => { if (e.target === modalOverlay) close(); };

  const bodyEl = document.getElementById('share-modal-body');
  if (!bodyEl) return;

  if (!api.isLoggedIn()) {
    bodyEl.innerHTML = `
      <div class="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs leading-relaxed space-y-3">
        <p>⚠️ <strong>Atenção:</strong> Você está no modo visitante. Para gerar links na nuvem da AWS válidos por 24h e permitir que outras pessoas baixem os arquivos, faça login na sua conta.</p>
        <button id="btn-open-login-from-share" class="btn-primary w-full text-xs py-2">Fazer Login Agora</button>
      </div>
    `;
    document.getElementById('btn-open-login-from-share')?.addEventListener('click', () => {
      close();
      openAuthModal();
    });
    return;
  }

  try {
    const shareData = await api.createShareLink(note.id);
    const fullUrl = `${window.location.origin}/?share=${shareData.token}`;

    bodyEl.innerHTML = `
      <p class="text-xs text-slate-300 leading-relaxed">
        Qualquer pessoa com este link poderá visualizar esta anotação e baixar os arquivos anexados no Pendrive sem precisar fazer login.
      </p>

      <div class="space-y-1">
        <label class="block text-xs font-medium text-slate-400">Link de Acesso (Válido por 24 horas)</label>
        <div class="flex gap-2">
          <input type="text" id="share-url-input" readonly value="${fullUrl}" class="flex-1 px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-700 text-xs font-mono text-emerald-400 focus:outline-none" />
          <button id="modal-copy-btn" class="btn-primary flex items-center gap-1.5 text-xs px-3">
            <span>Copiar</span>
          </button>
        </div>
      </div>

      <div class="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl space-y-1">
        <div class="flex items-center gap-1.5 text-amber-400 text-xs font-semibold">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span>Autodestruição em 24h</span>
        </div>
        <p class="text-[11px] text-slate-400 leading-relaxed">
          Este link expira automaticamente em <strong>24 horas</strong>. Se você excluir esta anotação, o link é revogado na hora.
        </p>
      </div>
    `;

    const copyBtn = document.getElementById('modal-copy-btn');
    const inputEl = document.getElementById('share-url-input') as HTMLInputElement;
    copyBtn?.addEventListener('click', () => {
      if (inputEl) {
        inputEl.select();
        navigator.clipboard.writeText(inputEl.value).then(() => {
          showToast('Link de 24h copiado para a área de transferência!');
          copyBtn.innerHTML = '<span>Copiado! ✓</span>';
          setTimeout(() => {
            copyBtn.innerHTML = '<span>Copiar</span>';
          }, 2000);
        });
      }
    });
  } catch (err: any) {
    bodyEl.innerHTML = `
      <div class="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
        Erro ao gerar link: ${err.message || 'Falha de comunicação com o backend NestJS'}
      </div>
    `;
  }
}

async function loadSharedNoteView(token: string) {
  const appContainer = document.getElementById('app') || document.body;
  appContainer.innerHTML = `
    <div class="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-4">
      <div class="max-w-2xl w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl space-y-6">
        <div class="flex items-center justify-between pb-4 border-b border-slate-800">
          <div class="flex items-center gap-2">
            <span class="w-2.5 h-2.5 rounded-full bg-emerald-400"></span>
            <span class="font-bold text-lg text-emerald-400">Anotador</span>
            <span class="text-xs px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Compartilhamento Seguro</span>
          </div>
          <button id="btn-back-home" class="btn-secondary text-xs">Ir para o Anotador Principal</button>
        </div>

        <div id="shared-content-area" class="space-y-4">
          <p class="text-xs text-slate-400">Carregando anotação compartilhada...</p>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-back-home')?.addEventListener('click', () => {
    window.location.href = window.location.origin;
  });

  const area = document.getElementById('shared-content-area');
  if (!area) return;

  try {
    const sharedNote = await api.getSharedNote(token);
    const expDate = new Date(sharedNote.sharedExpiresAt).toLocaleString('pt-BR');

    area.innerHTML = `
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <h1 class="text-2xl font-bold text-white">${escapeHtml(sharedNote.title)}</h1>
          <span class="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-1 rounded-lg">
            Expira em: ${expDate}
          </span>
        </div>
        <p class="text-xs text-slate-400">Formato: ${sharedNote.format === 'rich' ? 'Texto Formatado' : 'Texto Simples (TXT)'}</p>
      </div>

      <div class="p-5 bg-slate-950 rounded-xl border border-slate-800/80 leading-relaxed min-h-[150px] text-slate-200">
        ${sharedNote.format === 'rich' ? sharedNote.content : `<pre class="whitespace-pre-wrap font-mono text-sm">${escapeHtml(sharedNote.content)}</pre>`}
      </div>

      <div class="space-y-3 pt-4 border-t border-slate-800">
        <h3 class="text-sm font-semibold text-emerald-400 flex items-center gap-2">
          <span>📦 Arquivos do Pendrive (${(sharedNote.attachments || []).length})</span>
        </h3>
        ${(sharedNote.attachments || []).length === 0 ? `
          <p class="text-xs text-slate-500">Nenhum anexo foi incluído nesta anotação.</p>
        ` : `
          <div class="space-y-2">
            ${(sharedNote.attachments || []).map((att: any) => `
              <div class="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800">
                <div class="flex items-center gap-2 text-xs">
                  <span class="text-emerald-400 font-mono">📎</span>
                  <span class="font-medium text-slate-200">${escapeHtml(att.name)}</span>
                  <span class="text-slate-500">(${(att.size / 1024).toFixed(1)} KB)</span>
                </div>
                ${att.downloadUrl ? `
                  <a href="${att.downloadUrl}" target="_blank" download="${escapeHtml(att.name)}" class="btn-primary text-xs px-3 py-1 flex items-center gap-1">
                    Baixar Arquivo
                  </a>
                ` : `
                  <span class="text-xs text-slate-500">Arquivo indisponível</span>
                `}
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  } catch (err: any) {
    area.innerHTML = `
      <div class="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm space-y-2">
        <p class="font-semibold">⚠️ Link não encontrado ou já expirado</p>
        <p class="text-xs text-slate-300">Este link de compartilhamento pode ter ultrapassado o limite de 24 horas ou foi revogado porque a anotação original foi excluída.</p>
      </div>
    `;
  }
}
// ==========================================
// CRIAÇÃO DE NOVA NOTA (MODAL FORMATO)
// ==========================================
function openNewNoteModal() {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div class="modal-title">Nova Anotação</div>
        <button id="close-new-modal" class="btn-icon">
          <svg class="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="modal-body">
        <p class="text-xs text-slate-400 mb-4">Escolha o formato inicial da anotação:</p>
        <div class="grid grid-cols-2 gap-3">
          <button id="choose-rich" class="flex flex-col items-center gap-2 p-4 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700/60 hover:border-emerald-500/50 transition-all text-center group">
            <span class="p-2.5 rounded-lg bg-emerald-500/10 text-emerald-400 group-hover:scale-110 transition-transform">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
            </span>
            <span class="font-semibold text-sm text-slate-200">Texto Formatado</span>
            <span class="text-[11px] text-slate-400">Negrito, itálico, cores, tabelas e tópicos</span>
          </button>

          <button id="choose-txt" class="flex flex-col items-center gap-2 p-4 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700/60 hover:border-emerald-500/50 transition-all text-center group">
            <span class="p-2.5 rounded-lg bg-slate-700/50 text-slate-300 group-hover:scale-110 transition-transform">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </span>
            <span class="font-semibold text-sm text-slate-200">Texto Simples (TXT)</span>
            <span class="text-[11px] text-slate-400">Sem formatação, rápido e leve</span>
          </button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => modal.remove();

  document.getElementById('close-new-modal')?.addEventListener('click', close);
  modal.onclick = (e) => { if (e.target === modal) close(); };

  document.getElementById('choose-rich')?.addEventListener('click', async () => {
    close();
    await createNote('rich');
  });

  document.getElementById('choose-txt')?.addEventListener('click', async () => {
    close();
    await createNote('txt');
  });
}

async function createNote(format: NoteFormat) {
  const title = format === 'rich' ? 'Nova Anotação Formatada' : 'Nova Anotação TXT';
  const content = format === 'rich' ? '<p></p>' : '';

  if (api.isLoggedIn()) {
    try {
      showToast('Criando anotação...');
      const created = await api.createNote({
        title,
        content,
        format,
        attachments: []
      });
      notes.unshift(created);
      markSynced(created);
      currentNoteId = created.id;
      renderSidebar();
      selectNote(created.id);
      showToast('Anotação salva');
      return;
    } catch (err: any) {
      console.error('Falha ao criar anotação na AWS:', err);
      showToast('Falha ao conectar. Salvando localmente.');
    }
  }

  const newNote: NoteItem = {
    id: 'nota-' + Date.now().toString(36),
    title,
    format,
    content,
    updatedAt: Date.now(),
    attachments: []
  };
  notes.unshift(newNote);
  saveNotes(notes);
  selectNote(newNote.id);
  showToast('Nova anotação criada!');
}

async function confirmDeleteNote(id: string) {
  if (!confirm('Tem certeza de que deseja excluir esta anotação e todos os seus arquivos do pendrive?')) {
    return;
  }

  if (api.isLoggedIn() && cloudIds.has(id)) {
    try {
      await api.deleteNote(id);
      showToast('Anotação excluída');
    } catch (err: any) {
      console.error('Erro ao deletar da AWS:', err);
      showToast('Erro ao excluir: ' + (err.message || 'Falha de rede'));
    }
  }

  notes = notes.filter(n => n.id !== id);
  dirtyIds.delete(id);
  syncedVersion.delete(id);
  cloudIds.delete(id);
  if (notes.length === 0) {
    notes = getInitialNotes();
  }
  currentNoteId = sortedNotes()[0].id;
  saveNotes(notes);
  selectNote(currentNoteId);
  showToast('Anotação excluída');
}
// ==========================================
// MOBILE DRAWER
// ==========================================
function openMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (sidebar && backdrop) {
    sidebar.classList.remove('-translate-x-full');
    backdrop.classList.remove('hidden');
  }
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (sidebar && backdrop) {
    sidebar.classList.add('-translate-x-full');
    backdrop.classList.add('hidden');
  }
}

// ==========================================
// UTILITÁRIOS
// ==========================================
function escapeHtml(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ==========================================
// INICIALIZAÇÃO DA APLICAÇÃO
// ==========================================
async function initApp() {
  initTheme();

  // Verifica se é link de compartilhamento público de 24h
  const urlParams = new URLSearchParams(window.location.search);
  const shareToken = urlParams.get('share');
  if (shareToken) {
    await loadSharedNoteView(shareToken);
    return;
  }

  // Se o usuário estiver autenticado, tenta carregar as notas da AWS
  if (api.isLoggedIn()) {
    try {
      showToast('Sincronizando anotações...');
      const cloudNotes = await api.listNotes();
      notes = prepareCloudNotes(cloudNotes);
    } catch (err) {
      console.warn('Erro ao buscar notas da nuvem:', err);
      showToast('Usando anotações locais offline');
      notes = loadNotes();
    }
  } else {
    notes = loadNotes();
  }

  currentNoteId = pickInitialNoteId();

  // Busca na sidebar
  const searchInput = document.getElementById('search-notes-input') as HTMLInputElement;
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      renderSidebar(searchInput.value);
    });
  }

  // Botão Nova Anotação
  document.getElementById('btn-new-note')?.addEventListener('click', openNewNoteModal);

  // Botão Alternar Tema
  document.getElementById('theme-toggle-btn')?.addEventListener('click', toggleTheme);

  // Fechar sidebar mobile ao clicar no backdrop
  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);

  // Delegação global para garantir que o botão Entrar / Cadastrar sempre abra o modal
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const authBtn = target.closest('#btn-auth-header') || target.closest('.btn-auth');
    if (authBtn) {
      e.preventDefault();
      openAuthModal();
    }
  });

  installSaveGuards();

  // Render inicial
  renderSidebar();
  updateAuthHeaderBtn();
  updateStorageMeter();

  if (currentNoteId) {
    selectNote(currentNoteId);
  }
}

// Inicia aplicação
initApp();
