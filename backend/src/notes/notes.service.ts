import { Injectable, NotFoundException } from '@nestjs/common';
import { AwsService } from '../aws/aws.service';
import { CreateNoteDto, UpdateNoteDto } from './dto/note.dto';
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import * as crypto from 'crypto';

export interface NoteEntity {
  id: string;
  userId: string;
  title: string;
  content: string;
  format: 'txt' | 'rich';
  attachments: any[];
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class NotesService {
  private readonly notesTable =
    process.env.DYNAMODB_NOTES_TABLE || 'anotador_notes';

  constructor(private readonly aws: AwsService) {}

  async listNotesByUser(userId: string): Promise<NoteEntity[]> {
    const res = await this.aws.dynamoDocClient.send(
      new QueryCommand({
        TableName: this.notesTable,
        KeyConditionExpression: 'userId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
        ScanIndexForward: false, // mais recentes primeiro
      }),
    );
    return (res.Items || []) as NoteEntity[];
  }

  async getNoteById(userId: string, noteId: string): Promise<NoteEntity> {
    const res = await this.aws.dynamoDocClient.send(
      new GetCommand({
        TableName: this.notesTable,
        Key: { userId, id: noteId },
      }),
    );
    if (!res.Item) {
      throw new NotFoundException('Anotação não encontrada');
    }
    return res.Item as NoteEntity;
  }

  async createNote(userId: string, dto: CreateNoteDto): Promise<NoteEntity> {
    const now = new Date().toISOString();
    const newNote: NoteEntity = {
      id: crypto.randomUUID(),
      userId,
      title: dto.title.trim() || 'Sem título',
      content: dto.content || '',
      format: dto.format || 'rich',
      attachments: dto.attachments || [],
      createdAt: now,
      updatedAt: now,
    };

    await this.aws.dynamoDocClient.send(
      new PutCommand({
        TableName: this.notesTable,
        Item: newNote,
      }),
    );

    return newNote;
  }

  async updateNote(
    userId: string,
    noteId: string,
    dto: UpdateNoteDto,
  ): Promise<NoteEntity> {
    const existing = await this.getNoteById(userId, noteId);
    const now = new Date().toISOString();

    const updated: NoteEntity = {
      ...existing,
      title: dto.title !== undefined ? dto.title.trim() : existing.title,
      content: dto.content !== undefined ? dto.content : existing.content,
      format: dto.format !== undefined ? dto.format : existing.format,
      attachments:
        dto.attachments !== undefined ? dto.attachments : existing.attachments,
      updatedAt: now,
    };

    await this.aws.dynamoDocClient.send(
      new PutCommand({
        TableName: this.notesTable,
        Item: updated,
      }),
    );

    return updated;
  }

  async deleteNote(userId: string, noteId: string): Promise<{ success: boolean }> {
    await this.getNoteById(userId, noteId); // valida existência
    await this.aws.dynamoDocClient.send(
      new DeleteCommand({
        TableName: this.notesTable,
        Key: { userId, id: noteId },
      }),
    );
    return { success: true };
  }
}
