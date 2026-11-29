import './styles/global.css';
import './styles/sidebar.css';
import './styles/editor.css';
import './styles/pendrive.css';
import './styles/modal.css';
import { NoteItem, AttachmentItem, NoteFormat } from './types';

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
<p>O <strong>Anotador</strong> foi construído sob medida com <em>TypeScript</em> e <em>Tailwind CSS</em> para oferecer máxima rapidez e simplicidade no seu dia a dia.</p>
<p>Aqui você pode formatar textos enriquecidos, inserir <mark>destaques com marca-texto</mark>, criar tópicos e adicionar tabelas organizadas.</p>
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
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
  } catch (e) {
    showToast('⚠️ Limite de armazenamento local atingido!');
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
function renderSidebar(searchQuery: string = '') {
  const listEl = document.getElementById('note-list');
  if (!listEl) return;

  const filtered = notes.filter(n => {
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
    const dateFormatted = new Date(note.updatedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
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
        <span>${dateFormatted}</span>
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
  const used = calculateTotalBytes();
  const meterText = document.getElementById('storage-meter-text');
  const meterFill = document.getElementById('storage-meter-fill');
  if (!meterText || !meterFill) return;

  const usedMB = (used / (1024 * 1024)).toFixed(1);
  const percent = Math.min(100, Math.round((used / MAX_VISITOR_BYTES) * 100));

  meterText.textContent = `${usedMB} MB / 10 MB`;
  meterFill.style.width = `${percent}%`;
  if (percent > 85) {
    meterFill.style.backgroundColor = 'var(--danger-red)';
  } else {
    meterFill.style.backgroundColor = 'var(--accent-mint)';
  }
}

// ==========================================
// RENDERIZAÇÃO DO EDITOR PRINCIPAL
// ==========================================
function selectNote(noteId: string) {
  currentNoteId = noteId;
  const note = notes.find(n => n.id === noteId);
  if (!note) return;

  renderSidebar();
  updateAuthHeaderBtn();
  renderEditor(note);
}

function renderEditor(note: NoteItem) {
  const container = document.getElementById('editor-view');
  if (!container) return;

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
        <button id="btn-auth-header" class="btn-auth" title="Entrar ou cadastrar conta">
          <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
          </svg>
          <span id="auth-btn-label">Entrar / Cadastrar</span>
        </button>
      </div>

      <div class="flex items-center gap-2">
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
        <div id="pendrive-dropzone" class="pendrive-dropzone">
          <input type="file" id="pendrive-file-input" class="hidden" multiple />
          <svg class="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
          </svg>
          <div class="text-sm font-medium" style="color: var(--text-primary)">
            Arraste seus arquivos para cá ou <span class="text-emerald-400 underline">clique para anexar</span>
          </div>
          <div class="text-xs" style="color: var(--text-muted)">
            Envie documentos, fotos, zips, PDFs (limite total de 10 MB no modo visitante)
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

      <!-- Marca-texto (Highlight) com toggle On/Off -->
      <button id="tool-highlight" class="btn-icon" title="Marca-texto (Alternar destaque)">
        <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
        </svg>
      </button>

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
      <div class="p-4 text-center text-xs" style="color: var(--text-muted)">
        Nenhum arquivo anexado nesta nota ainda.
      </div>
    `;
  }

  const now = Date.now();
  return attachments.map(att => {
    const daysLeft = Math.max(0, Math.ceil((att.expiresAt - now) / (1000 * 60 * 60 * 24)));
    const sizeKB = (att.size / 1024).toFixed(1);

    return `
      <div class="attachment-item" data-att-id="${att.id}">
        <div class="attachment-info">
          <svg class="w-5 h-5 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
          </svg>
          <div class="min-w-0">
            <div class="attachment-name">${escapeHtml(att.name)}</div>
            <div class="attachment-meta">
              <span>${sizeKB} KB</span>
              <span>•</span>
              <span class="text-emerald-400 font-mono">Expira em ${daysLeft} dias</span>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button class="btn-secondary btn-download-att" data-id="${att.id}" title="Baixar arquivo">
            <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            <span>Baixar</span>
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
const USER_SESSION_KEY = 'anotador_user_session';

interface UserSession {
  email: string;
  name: string;
  isOwner: boolean;
}

function getUserSession(): UserSession | null {
  try {
    const raw = localStorage.getItem(USER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function updateAuthHeaderBtn() {
  const btnLabel = document.getElementById('auth-btn-label');
  const btn = document.getElementById('btn-auth-header');
  if (!btnLabel || !btn) return;

  const session = getUserSession();
  if (session) {
    btnLabel.textContent = session.isOwner ? `⭐ ${session.name} (1 GB)` : `👤 ${session.name}`;
    btn.setAttribute('title', `Conectada como ${session.email}. Clique para gerenciar.`);
  } else {
    btnLabel.textContent = 'Entrar / Cadastrar';
    btn.setAttribute('title', 'Fazer login ou criar conta no Anotador');
  }
}

function openAuthModal() {
  const existing = document.getElementById('auth-modal');
  if (existing) existing.remove();

  const session = getUserSession();
  const modal = document.createElement('div');
  modal.id = 'auth-modal';
  modal.className = 'modal-overlay';

  if (session) {
    modal.innerHTML = `
      <div class="modal-card max-w-md">
        <div class="modal-header">
          <div class="modal-title">
            <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>Conta Conectada</span>
          </div>
          <button id="btn-close-auth-modal" class="btn-icon">✕</button>
        </div>

        <div class="modal-body">
          <div class="p-4 rounded-xl border flex flex-col gap-2" style="background-color: var(--bg-sidebar); border-color: var(--border-color);">
            <div class="text-xs uppercase tracking-wider font-semibold" style="color: var(--text-muted)">Usuário Atual</div>
            <div class="text-sm font-bold" style="color: var(--text-primary)">${escapeHtml(session.email)}</div>
            <div class="flex items-center gap-2 mt-1">
              <span class="${session.isOwner ? 'badge-tag' : 'badge-tag-orange'}">
                ${session.isOwner ? '👑 Proprietária (Cota 1 GB)' : 'Conta Padrão (10 MB)'}
              </span>
              <span class="text-xs text-emerald-400">● Nuvem Ativa</span>
            </div>
          </div>

          <div class="text-xs space-y-1.5" style="color: var(--text-secondary)">
            <p>• Suas notas e anexos são mantidos em segurança na nuvem por <strong>30 dias</strong>.</p>
            <p>• Integração com backend NestJS e banco DynamoDB/S3 pronta para conexão.</p>
          </div>
        </div>

        <div class="modal-footer justify-between">
          <button id="btn-logout" class="btn-danger flex items-center gap-1.5">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
            <span>Sair da Conta</span>
          </button>
          <button id="btn-close-auth-btn" class="btn-secondary">Fechar</button>
        </div>
      </div>
    `;
  } else {
    modal.innerHTML = `
      <div class="modal-card max-w-md">
        <div class="modal-header">
          <div class="modal-title">
            <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
            </svg>
            <span>Acessar o Anotador</span>
          </div>
          <button id="btn-close-auth-modal" class="btn-icon">✕</button>
        </div>

        <div class="modal-body">
          <!-- Abas Entrar / Cadastrar -->
          <div class="flex rounded-xl p-1 border gap-1" style="background-color: var(--bg-sidebar); border-color: var(--border-color);">
            <button id="tab-login" class="flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              Entrar
            </button>
            <button id="tab-register" class="flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white">
              Cadastrar
            </button>
          </div>

          <form id="auth-form" class="flex flex-col gap-3">
            <div>
              <label class="block text-xs font-medium mb-1" style="color: var(--text-secondary)">E-mail</label>
              <input 
                id="auth-email" 
                type="email" 
                required 
                class="search-input w-full" 
                placeholder="seu@email.com" 
                value="" 
              />
            </div>

            <div>
              <label class="block text-xs font-medium mb-1" style="color: var(--text-secondary)">Senha</label>
              <input 
                id="auth-password" 
                type="password" 
                required 
                minlength="6"
                class="search-input w-full" 
                placeholder="••••••••" 
              />
            </div>

            <div id="auth-confirm-group" class="hidden">
              <label class="block text-xs font-medium mb-1" style="color: var(--text-secondary)">Confirmar Senha</label>
              <input 
                id="auth-password-confirm" 
                type="password" 
                class="search-input w-full" 
                placeholder="••••••••" 
              />
            </div>

            <button type="submit" id="auth-submit-btn" class="btn-primary w-full justify-center mt-1">
              Entrar na Conta
            </button>
          </form>

          <!-- Separador -->
          <div class="flex items-center gap-3 my-1">
            <div class="h-px flex-1" style="background-color: var(--border-color)"></div>
            <span class="text-xs" style="color: var(--text-muted)">ou</span>
            <div class="h-px flex-1" style="background-color: var(--border-color)"></div>
          </div>

          <button id="btn-google-auth" class="btn-secondary w-full justify-center flex items-center gap-2">
            <svg class="w-4 h-4" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
            </svg>
            <span>Continuar com Google</span>
          </button>

          <!-- Aviso de Cotas e Regras -->
          <div class="p-3 rounded-xl border text-xs space-y-1 mt-1" style="background-color: var(--bg-sidebar); border-color: var(--border-color); color: var(--text-muted)">
            <p class="font-medium text-slate-300">💡 Informações de Acesso:</p>
            <p>• Visitantes têm 10 MB salvos localmente no navegador.</p>
            <p>• Usuários com conta têm persistência de arquivos na nuvem por 30 dias.</p>
            <p>• A proprietária (<span class="text-emerald-400 font-mono">carolaraujorocha@yahoo.com.br</span>) possui <strong>1 GB de cota</strong>.</p>
          </div>
        </div>
      </div>
    `;
  }

  document.body.appendChild(modal);

  // Fechamentos
  const closeBtn = document.getElementById('btn-close-auth-modal');
  const closeSecBtn = document.getElementById('btn-close-auth-btn');
  const closeModal = () => modal.remove();
  if (closeBtn) closeBtn.onclick = closeModal;
  if (closeSecBtn) closeSecBtn.onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };

  // Logout
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.onclick = () => {
      localStorage.removeItem(USER_SESSION_KEY);
      showToast('Sessão encerrada com sucesso.');
      updateAuthHeaderBtn();
      closeModal();
    };
  }

  // Alternador de Abas Entrar / Cadastrar
  let isRegisterMode = false;
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const confirmGroup = document.getElementById('auth-confirm-group');
  const submitBtn = document.getElementById('auth-submit-btn');

  if (tabLogin && tabRegister && confirmGroup && submitBtn) {
    tabLogin.onclick = () => {
      isRegisterMode = false;
      tabLogin.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
      tabRegister.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white';
      confirmGroup.classList.add('hidden');
      submitBtn.textContent = 'Entrar na Conta';
    };

    tabRegister.onclick = () => {
      isRegisterMode = true;
      tabRegister.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
      tabLogin.className = 'flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all text-slate-400 hover:text-white';
      confirmGroup.classList.remove('hidden');
      submitBtn.textContent = 'Criar Nova Conta';
    };
  }

  // Submit do formulário
  const authForm = document.getElementById('auth-form') as HTMLFormElement | null;
  if (authForm) {
    authForm.onsubmit = (e) => {
      e.preventDefault();
      const emailInput = document.getElementById('auth-email') as HTMLInputElement;
      const passInput = document.getElementById('auth-password') as HTMLInputElement;
      const passConfirm = document.getElementById('auth-password-confirm') as HTMLInputElement;

      const email = emailInput.value.trim().toLowerCase();
      const password = passInput.value;

      if (isRegisterMode && password !== passConfirm.value) {
        showToast('⚠️ As senhas não conferem!');
        return;
      }

      const isOwner = email === 'carolaraujorocha@yahoo.com.br';
      const name = isOwner ? 'Caroline' : email.split('@')[0];

      const newSession: UserSession = {
        email,
        name,
        isOwner
      };

      localStorage.setItem(USER_SESSION_KEY, JSON.stringify(newSession));
      updateAuthHeaderBtn();
      closeModal();

      if (isOwner) {
        showToast('👑 Bem-vinda, Caroline! Cota de 1 GB ativada.');
      } else {
        showToast(`Bem-vindo(a), ${name}! Conta conectada.`);
      }
    };
  }

  // Google Login mock
  const googleBtn = document.getElementById('btn-google-auth');
  if (googleBtn) {
    googleBtn.onclick = () => {
      const email = 'carolaraujorocha@yahoo.com.br';
      const newSession: UserSession = {
        email,
        name: 'Caroline',
        isOwner: true
      };
      localStorage.setItem(USER_SESSION_KEY, JSON.stringify(newSession));
      updateAuthHeaderBtn();
      closeModal();
      showToast('👑 Conectada com Google! Cota de 1 GB ativada.');
    };
  }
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
        note.content = richBody.innerHTML;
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

  // Ações do Cabeçalho: Compartilhar, Exportar TXT, PDF, Excluir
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

  // MARCA-TEXTO TOGGLE (Ativa e Remove com facilidade)
  document.getElementById('tool-highlight')?.addEventListener('click', () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    // Verifica se a seleção já possui marcação
    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer;
    const parentMark = container.nodeType === Node.ELEMENT_NODE 
      ? (container as HTMLElement).closest('mark') 
      : container.parentElement?.closest('mark');

    if (parentMark) {
      // Já está com marca-texto: remove desfazendo a tag
      const text = document.createTextNode(parentMark.textContent || '');
      parentMark.parentNode?.replaceChild(text, parentMark);
      showToast('Marca-texto removido');
    } else {
      // Não está marcado: aplica <mark>
      try {
        const mark = document.createElement('mark');
        mark.appendChild(range.extractContents());
        range.insertNode(mark);
        showToast('Destaque aplicado');
      } catch {
        // Fallback para hiliteColor
        exec('hiliteColor', '#10b98155');
      }
    }

    const richBody = document.getElementById('editor-body-rich');
    if (richBody) {
      note.content = richBody.innerHTML;
      saveNotes([...notes]);
    }
  });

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
      note.content = richBody.innerHTML;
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

  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });

    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));

    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files) {
        handleFiles(e.dataTransfer.files, note);
      }
    });

    fileInput.addEventListener('change', () => {
      if (fileInput.files) {
        handleFiles(fileInput.files, note);
        fileInput.value = '';
      }
    });
  }

  // Botões de download de anexo
  document.querySelectorAll('.btn-download-att').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
      const att = note.attachments.find(a => a.id === id);
      if (att) {
        const link = document.createElement('a');
        link.href = att.dataUrl;
        link.download = att.name;
        link.click();
        showToast(`Baixando ${att.name}...`);
      }
    });
  });

  // Botões de exclusão de anexo
  document.querySelectorAll('.btn-del-att').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
      note.attachments = note.attachments.filter(a => a.id !== id);
      saveNotes([...notes]);
      renderEditor(note);
      showToast('Arquivo removido do Pendrive');
    });
  });
}

function handleFiles(fileList: FileList, note: NoteItem) {
  const currentTotal = calculateTotalBytes();
  let addedBytes = 0;

  for (let i = 0; i < fileList.length; i++) {
    addedBytes += fileList[i].size;
  }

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
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      };
      note.attachments.push(att);
      note.updatedAt = Date.now();
      saveNotes([...notes]);
      renderEditor(note);
      showToast(`Arquivo "${file.name}" anexado ao Pendrive!`);
    };
    reader.readAsDataURL(file);
  });
}

// ==========================================
// EXPORTAÇÃO E COMPARTILHAMENTO
// ==========================================
function exportNoteAsTxt(note: NoteItem) {
  const plainText = note.format === 'rich' 
    ? note.content.replace(/<[^>]*>?/gm, '') 
    : note.content;

  const blob = new Blob([plainText], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${note.title || 'anotacao'}.txt`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Download do arquivo TXT iniciado!');
}

function openShareModal(note: NoteItem) {
  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  const shareToken = Math.random().toString(36).substring(2, 10);
  const fakeUrl = `${window.location.origin}/share/${shareToken}`;

  modalOverlay.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div class="modal-title">
          <svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
          </svg>
          <span>Compartilhar Anotador</span>
        </div>
        <button id="modal-close-btn" class="btn-icon">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="modal-body">
        <p>Qualquer pessoa com este link poderá visualizar esta nota e baixar os arquivos anexados no Pendrive sem precisar fazer login.</p>
        
        <div class="p-3 rounded-xl border flex items-center justify-between gap-2" style="background-color: var(--bg-sidebar); border-color: var(--border-color)">
          <input type="text" readonly value="${fakeUrl}" class="bg-transparent text-xs w-full outline-none font-mono text-emerald-400" />
          <button id="btn-copy-link" class="btn-primary text-xs shrink-0 py-1.5 px-3">Copiar</button>
        </div>

        <div class="p-3 rounded-xl border text-xs flex items-center gap-2" style="background-color: rgba(245, 158, 11, 0.1); border-color: rgba(245, 158, 11, 0.3); color: #f59e0b;">
          <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <span><strong>Regra de 24h:</strong> Este link é válido por exatamente 24 horas. Após esse período, ele se autodestrói. Se você excluir a nota, o link para de funcionar imediatamente.</span>
        </div>
      </div>

      <div class="modal-footer">
        <button id="modal-done-btn" class="btn-secondary">Concluído</button>
      </div>
    </div>
  `;

  document.body.appendChild(modalOverlay);

  const close = () => modalOverlay.remove();
  document.getElementById('modal-close-btn')?.addEventListener('click', close);
  document.getElementById('modal-done-btn')?.addEventListener('click', close);
  document.getElementById('btn-copy-link')?.addEventListener('click', () => {
    navigator.clipboard.writeText(fakeUrl);
    showToast('Link copiado para a área de transferência!');
  });
}

function confirmDeleteNote(id: string) {
  if (confirm('Tem certeza de que deseja excluir esta anotação e todos os seus arquivos do pendrive?')) {
    notes = notes.filter(n => n.id !== id);
    if (notes.length === 0) {
      notes = getInitialNotes();
    }
    currentNoteId = notes[0].id;
    saveNotes(notes);
    selectNote(currentNoteId);
    showToast('Anotação excluída');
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
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="modal-body">
        <p>Escolha o formato que melhor se adapta ao que você precisa escrever agora:</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <button id="create-rich-btn" class="p-4 rounded-xl border text-left cursor-pointer transition-all hover:border-emerald-400" style="background-color: var(--bg-sidebar); border-color: var(--border-color)">
            <div class="font-bold text-sm text-emerald-400 flex items-center gap-2 mb-1">
              <span>✍️ Texto Enriquecido</span>
            </div>
            <div class="text-xs" style="color: var(--text-muted)">
              Barra de ferramentas completa, negrito, marca-texto, listas e tabelas.
            </div>
          </button>

          <button id="create-txt-btn" class="p-4 rounded-xl border text-left cursor-pointer transition-all hover:border-amber-400" style="background-color: var(--bg-sidebar); border-color: var(--border-color)">
            <div class="font-bold text-sm text-amber-400 flex items-center gap-2 mb-1">
              <span>📄 Texto Simples (.TXT)</span>
            </div>
            <div class="text-xs" style="color: var(--text-muted)">
              Formato puro, ideal para anotações rápidas de programação ou texto bruto.
            </div>
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  const close = () => modal.remove();

  document.getElementById('close-new-modal')?.addEventListener('click', close);
  document.getElementById('create-rich-btn')?.addEventListener('click', () => {
    createNote('rich');
    close();
  });
  document.getElementById('create-txt-btn')?.addEventListener('click', () => {
    createNote('txt');
    close();
  });
}

function createNote(format: NoteFormat) {
  const newNote: NoteItem = {
    id: 'nota-' + Date.now().toString(36),
    title: format === 'rich' ? 'Nova Anotação Formatada' : 'Nova Anotação TXT',
    format: format,
    content: format === 'rich' ? '<p></p>' : '',
    updatedAt: Date.now(),
    attachments: []
  };
  notes.unshift(newNote);
  saveNotes(notes);
  selectNote(newNote.id);
  showToast('Nova anotação criada!');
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
function initApp() {
  initTheme();
  notes = loadNotes();
  currentNoteId = notes.length > 0 ? notes[0].id : null;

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

  // Render inicial
  renderSidebar();
  updateAuthHeaderBtn();
  updateStorageMeter();
  if (currentNoteId) {
    selectNote(currentNoteId);
  }
}

document.addEventListener('DOMContentLoaded', initApp);
