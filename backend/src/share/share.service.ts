import {
  Injectable,
  NotFoundException,
  GoneException,
} from '@nestjs/common';
import { AwsService } from '../aws/aws.service';
import { NotesService } from '../notes/notes.service';
import { FilesService } from '../files/files.service';
import { PutCommand, GetCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import * as crypto from 'crypto';

export interface SharedLinkEntity {
  token: string;
  noteId: string;
  userId: string;
  createdAt: string;
  expiresAt: number; // Unix epoch em segundos (para o TTL do DynamoDB)
}

@Injectable()
export class ShareService {
  private readonly sharedTable =
    process.env.DYNAMODB_SHARED_TABLE || 'anotador_shared_links';

  constructor(
    private readonly aws: AwsService,
    private readonly notesService: NotesService,
    private readonly filesService: FilesService,
  ) {}

  async createShareLink(userId: string, noteId: string) {
    // Garante que a nota pertence ao usuário
    await this.notesService.getNoteById(userId, noteId);

    const token = crypto.randomBytes(16).toString('hex');
    const now = new Date();
    const expiresAt = Math.floor(now.getTime() / 1000) + 24 * 60 * 60; // 24 horas

    const item: SharedLinkEntity = {
      token,
      noteId,
      userId,
      createdAt: now.toISOString(),
      expiresAt,
    };

    await this.aws.dynamoDocClient.send(
      new PutCommand({
        TableName: this.sharedTable,
        Item: item,
      }),
    );

    return {
      token,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
      expiresInHours: 24,
      warning:
        'Qualquer pessoa com este link poderá ler a anotação e baixar os anexos. O link se autodestruirá em 24h.',
    };
  }

  async getSharedNote(token: string) {
    const res = await this.aws.dynamoDocClient.send(
      new GetCommand({
        TableName: this.sharedTable,
        Key: { token },
      }),
    );

    if (!res.Item) {
      throw new NotFoundException('Link de compartilhamento não encontrado ou já expirado');
    }

    const shareItem = res.Item as SharedLinkEntity;
    const currentEpoch = Math.floor(Date.now() / 1000);

    // Validação estrita de 24h caso o DynamoDB TTL ainda não tenha purgado
    if (currentEpoch > shareItem.expiresAt) {
      await this.aws.dynamoDocClient.send(
        new DeleteCommand({
          TableName: this.sharedTable,
          Key: { token },
        }),
      );
      throw new GoneException('Este link de compartilhamento expirou após 24 horas');
    }

    // Busca a nota correspondente
    const note = await this.notesService.getNoteById(
      shareItem.userId,
      shareItem.noteId,
    );

    // Gera URLs assinadas temporárias para anexos, se houver
    const attachmentsWithUrls = await Promise.all(
      (note.attachments || []).map(async (att) => {
        if (att.fileKey) {
          const { downloadUrl } = await this.filesService.generateDownloadUrl(
            att.fileKey,
            att.name,
          );
          return { ...att, downloadUrl };
        }
        return att;
      }),
    );

    return {
      title: note.title,
      content: note.content,
      format: note.format,
      createdAt: note.createdAt,
      attachments: attachmentsWithUrls,
      sharedExpiresAt: new Date(shareItem.expiresAt * 1000).toISOString(),
    };
  }
}
