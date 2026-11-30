export type NoteFormat = 'rich' | 'txt';

export interface AttachmentItem {
  id: string;
  name: string;
  size: number;
  type: string;
  dataUrl?: string;
  fileKey?: string;
  downloadUrl?: string;
  createdAt: number;
  expiresAt: number;
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  format: NoteFormat;
  updatedAt: number;
  attachments: AttachmentItem[];
}

export interface ShareData {
  noteId: string;
  title: string;
  expiresAt: number;
  shareUrl: string;
}

export interface UserSession {
  id?: string;
  name: string;
  email: string;
  quotaBytes?: number;
  usedStorageBytes?: number;
  isOwner: boolean;
}
