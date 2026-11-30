import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { AwsService } from '../aws/aws.service';
import { RequestUploadDto, ConfirmUploadDto } from './dto/file.dto';
import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import * as crypto from 'crypto';

@Injectable()
export class FilesService {
  private readonly usersTable =
    process.env.DYNAMODB_USERS_TABLE || 'anotador_users';

  constructor(private readonly aws: AwsService) {}

  async generateUploadUrl(user: any, dto: RequestUploadDto) {
    const currentUsed = user.usedStorageBytes || 0;
    const quota = user.quotaBytes || 10 * 1024 * 1024;

    if (currentUsed + dto.sizeBytes > quota) {
      const quotaMb = Math.round(quota / (1024 * 1024));
      throw new BadRequestException(
        `Limite de armazenamento do Pendrive atingido (${quotaMb} MB). Libere espaço excluindo arquivos antigos para fazer novo upload.`,
      );
    }

    const fileExt = dto.filename.includes('.')
      ? dto.filename.substring(dto.filename.lastIndexOf('.'))
      : '';
    const safeName = dto.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `uploads/${user.id}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`;

    // Gera Presigned URL para upload direto via PUT
    const command = new PutObjectCommand({
      Bucket: this.aws.bucketName,
      Key: fileKey,
      ContentType: dto.contentType || 'application/octet-stream',
    });

    const uploadUrl = await getSignedUrl(this.aws.s3Client, command, {
      expiresIn: 900, // 15 minutos
    });

    return {
      uploadUrl,
      fileKey,
      filename: dto.filename,
      sizeBytes: dto.sizeBytes,
      expiresInSeconds: 900,
    };
  }

  async confirmUpload(user: any, dto: ConfirmUploadDto) {
    await this.aws.dynamoDocClient.send(
      new UpdateCommand({
        TableName: this.usersTable,
        Key: { id: user.id },
        UpdateExpression:
          'SET usedStorageBytes = if_not_exists(usedStorageBytes, :zero) + :size',
        ExpressionAttributeValues: {
          ':size': dto.sizeBytes,
          ':zero': 0,
        },
      }),
    );

    return {
      success: true,
      fileKey: dto.fileKey,
    };
  }

  async generateDownloadUrl(fileKey: string, filename?: string) {
    const command = new GetObjectCommand({
      Bucket: this.aws.bucketName,
      Key: fileKey,
      ResponseContentDisposition: filename
        ? `attachment; filename="${encodeURIComponent(filename)}"`
        : undefined,
    });

    const downloadUrl = await getSignedUrl(this.aws.s3Client, command, {
      expiresIn: 3600, // 1 hora
    });

    return { downloadUrl };
  }

  async deleteFile(user: any, fileKey: string, sizeBytes?: number) {
    if (!fileKey.startsWith(`uploads/${user.id}/`)) {
      throw new BadRequestException('Acesso negado a este arquivo');
    }

    await this.aws.s3Client.send(
      new DeleteObjectCommand({
        Bucket: this.aws.bucketName,
        Key: fileKey,
      }),
    );

    if (sizeBytes && sizeBytes > 0) {
      await this.aws.dynamoDocClient.send(
        new UpdateCommand({
          TableName: this.usersTable,
          Key: { id: user.id },
          UpdateExpression:
            'SET usedStorageBytes = if_not_exists(usedStorageBytes, :size) - :size',
          ExpressionAttributeValues: {
            ':size': sizeBytes,
          },
        }),
      );
    }

    return { success: true };
  }
}
