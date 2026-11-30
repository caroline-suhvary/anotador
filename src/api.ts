// Cliente HTTP para a API NestJS do Anotador
import { NoteItem, AttachmentItem, NoteFormat } from './types';

const API_BASE = (import.meta as any).env?.VITE_API_URL || 'http://localhost:3000';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  quotaBytes: number;
  usedStorageBytes: number;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export const api = {
  getToken(): string | null {
    return localStorage.getItem('anotador_token');
  },

  setSession(token: string, user: AuthUser) {
    localStorage.setItem('anotador_token', token);
    const isOwner = user.quotaBytes >= 1024 * 1024 * 1024 || user.email === 'carolaraujorocha@yahoo.com.br';
    localStorage.setItem('anotador_user_session', JSON.stringify({
      id: user.id,
      name: user.name,
      email: user.email,
      quotaBytes: user.quotaBytes,
      usedStorageBytes: user.usedStorageBytes,
      isOwner,
    }));
  },

  clearSession() {
    localStorage.removeItem('anotador_token');
    localStorage.removeItem('anotador_user_session');
  },

  getUserSession(): { id: string; name: string; email: string; quotaBytes: number; usedStorageBytes: number; isOwner: boolean } | null {
    try {
      const raw = localStorage.getItem('anotador_user_session');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },

  isLoggedIn(): boolean {
    return !!this.getToken() && !!this.getUserSession();
  },

  async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    const headers: Record<string, string> = {
      ...((options.headers as Record<string, string>) || {}),
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (!(options.body instanceof FormData) && !(options.headers && 'Content-Type' in (options.headers as any))) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
    });

    if (!res.ok) {
      let errorMsg = `Erro na requisição (${res.status})`;
      try {
        const data = await res.json();
        if (data && data.message) {
          errorMsg = Array.isArray(data.message) ? data.message.join(', ') : data.message;
        }
      } catch {
        // fallback
      }
      throw new Error(errorMsg);
    }

    return res.json() as Promise<T>;
  },

  // Auth
  async register(name: string, email: string, password: string): Promise<AuthResponse> {
    return this.request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
  },

  async login(email: string, password: string): Promise<AuthResponse> {
    return this.request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  async getMe(): Promise<AuthUser> {
    return this.request<AuthUser>('/auth/me');
  },

  // Notes
  async listNotes(): Promise<NoteItem[]> {
    const rawNotes = await this.request<any[]>('/notes');
    return rawNotes.map((n) => ({
      id: n.id,
      title: n.title,
      content: n.content,
      format: (n.format || 'rich') as NoteFormat,
      updatedAt: n.updatedAt ? new Date(n.updatedAt).getTime() : Date.now(),
      attachments: (n.attachments || []).map((att: any) => ({
        id: att.id || att.fileKey || 'att-' + Math.random().toString(36).substring(2, 9),
        name: att.name || att.filename || 'anexo',
        size: att.size || att.sizeBytes || 0,
        type: att.type || att.contentType || 'application/octet-stream',
        dataUrl: att.dataUrl,
        fileKey: att.fileKey,
        downloadUrl: att.downloadUrl,
        createdAt: att.createdAt ? new Date(att.createdAt).getTime() : Date.now(),
        expiresAt: att.expiresAt ? new Date(att.expiresAt).getTime() : Date.now() + 30 * 24 * 60 * 60 * 1000,
      })),
    }));
  },

  async createNote(data: { title: string; content: string; format: NoteFormat; attachments?: any[] }): Promise<NoteItem> {
    const res = await this.request<any>('/notes', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return {
      id: res.id,
      title: res.title,
      content: res.content,
      format: (res.format || 'rich') as NoteFormat,
      updatedAt: res.updatedAt ? new Date(res.updatedAt).getTime() : Date.now(),
      attachments: res.attachments || [],
    };
  },

  async updateNote(id: string, data: { title?: string; content?: string; format?: NoteFormat; attachments?: any[] }): Promise<void> {
    await this.request<any>(`/notes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  async deleteNote(id: string): Promise<void> {
    await this.request<{ success: boolean }>(`/notes/${id}`, {
      method: 'DELETE',
    });
  },

  // Files & S3
  async getUploadUrl(filename: string, contentType: string, sizeBytes: number): Promise<{ uploadUrl: string; fileKey: string; filename: string; sizeBytes: number }> {
    return this.request<{ uploadUrl: string; fileKey: string; filename: string; sizeBytes: number }>('/files/upload-url', {
      method: 'POST',
      body: JSON.stringify({ filename, contentType, sizeBytes }),
    });
  },

  async uploadToS3(uploadUrl: string, file: File): Promise<void> {
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    if (!res.ok) {
      throw new Error(`Falha no upload para o bucket S3 (${res.status})`);
    }
  },

  async confirmUpload(fileKey: string, sizeBytes: number): Promise<void> {
    await this.request('/files/confirm', {
      method: 'POST',
      body: JSON.stringify({ fileKey, sizeBytes }),
    });
  },

  async getDownloadUrl(fileKey: string, filename?: string): Promise<string> {
    const query = new URLSearchParams({ key: fileKey });
    if (filename) query.set('name', filename);
    const res = await this.request<{ downloadUrl: string }>(`/files/download-url?${query.toString()}`);
    return res.downloadUrl;
  },

  async deleteFile(fileKey: string, sizeBytes?: number): Promise<void> {
    const query = new URLSearchParams({ key: fileKey });
    if (sizeBytes) query.set('size', sizeBytes.toString());
    await this.request(`/files?${query.toString()}`, {
      method: 'DELETE',
    });
  },

  // Compartilhamento temporário de 24h
  async createShareLink(noteId: string): Promise<{ token: string; expiresAt: string; expiresInHours: number; warning: string }> {
    return this.request(`/share/note/${noteId}`, {
      method: 'POST',
    });
  },

  async getSharedNote(token: string): Promise<{ title: string; content: string; format: NoteFormat; createdAt: string; attachments: any[]; sharedExpiresAt: string }> {
    return this.request(`/share/${token}`);
  },
};
