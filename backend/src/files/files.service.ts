import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { AwsService } from '../aws/aws.service';
import {
  RequestUploadDto,
  ConfirmUploadDto,
  MultipartPartUrlDto,
  CompleteMultipartDto,
  AbortMultipartDto,
} from './dto/file.dto';
import {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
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

  // ===== MULTIPART-ANOTADOR: upload em partes =====
  // Cada parte tem 10 MB (o S3 exige no mínimo 5 MB, exceto a última).
  // 1 GB = ~103 partes, bem abaixo do limite de 10.000 partes do S3.
  private readonly multipartPartSize = 10 * 1024 * 1024;

  private assertOwnKey(user: any, fileKey: string) {
    if (!fileKey || !fileKey.startsWith(`uploads/${user.id}/`)) {
      throw new BadRequestException('Acesso negado a este arquivo');
    }
  }

  async startMultipartUpload(user: any, dto: RequestUploadDto) {
    const currentUsed = user.usedStorageBytes || 0;
    const quota = user.quotaBytes || 10 * 1024 * 1024;

    if (currentUsed + dto.sizeBytes > quota) {
      const quotaMb = Math.round(quota / (1024 * 1024));
      throw new BadRequestException(
        `Limite de armazenamento do Pendrive atingido (${quotaMb} MB). Libere espaço excluindo arquivos antigos para fazer novo upload.`,
      );
    }

    const safeName = dto.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `uploads/${user.id}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`;

    const res = await this.aws.s3Client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.aws.bucketName,
        Key: fileKey,
        ContentType: dto.contentType || 'application/octet-stream',
      }),
    );

    if (!res.UploadId) {
      throw new BadRequestException('Não foi possível iniciar o envio em partes');
    }

    const totalParts = Math.max(1, Math.ceil(dto.sizeBytes / this.multipartPartSize));
    if (totalParts > 10000) {
      throw new BadRequestException('Arquivo grande demais para envio em partes');
    }

    return {
      uploadId: res.UploadId,
      fileKey,
      partSize: this.multipartPartSize,
      totalParts,
      filename: dto.filename,
      sizeBytes: dto.sizeBytes,
    };
  }

  // A URL de cada parte é gerada na hora em que a parte vai subir,
  // então ela nunca vence durante um upload longo.
  async getMultipartPartUrl(user: any, dto: MultipartPartUrlDto) {
    this.assertOwnKey(user, dto.fileKey);

    const url = await getSignedUrl(
      this.aws.s3Client,
      new UploadPartCommand({
        Bucket: this.aws.bucketName,
        Key: dto.fileKey,
        UploadId: dto.uploadId,
        PartNumber: dto.partNumber,
      }),
      { expiresIn: 3600 },
    );

    return { url, partNumber: dto.partNumber, expiresInSeconds: 3600 };
  }

  async completeMultipartUpload(user: any, dto: CompleteMultipartDto) {
    this.assertOwnKey(user, dto.fileKey);

    const parts = dto.parts
      .map((p) => ({ PartNumber: Number(p.partNumber), ETag: String(p.etag) }))
      .sort((a, b) => a.PartNumber - b.PartNumber);

    await this.aws.s3Client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.aws.bucketName,
        Key: dto.fileKey,
        UploadId: dto.uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );

    // Confere o tamanho REAL no S3 (não confia só no que o navegador informou)
    const head = await this.aws.s3Client.send(
      new HeadObjectCommand({ Bucket: this.aws.bucketName, Key: dto.fileKey }),
    );
    const realSize = head.ContentLength ?? dto.sizeBytes;

    const currentUsed = user.usedStorageBytes || 0;
    const quota = user.quotaBytes || 10 * 1024 * 1024;
    if (currentUsed + realSize > quota) {
      await this.aws.s3Client.send(
        new DeleteObjectCommand({ Bucket: this.aws.bucketName, Key: dto.fileKey }),
      );
      throw new BadRequestException('O arquivo enviado ultrapassa sua cota do Pendrive');
    }

    await this.confirmUpload(user, { fileKey: dto.fileKey, sizeBytes: realSize });

    return { success: true, fileKey: dto.fileKey, sizeBytes: realSize };
  }

  async abortMultipartUpload(user: any, dto: AbortMultipartDto) {
    this.assertOwnKey(user, dto.fileKey);
    try {
      await this.aws.s3Client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.aws.bucketName,
          Key: dto.fileKey,
          UploadId: dto.uploadId,
        }),
      );
    } catch {
      // Se já foi cancelado ou concluído, não há nada a fazer.
      // As partes órfãs também são limpas pela regra de 1 dia do bucket.
    }
    return { success: true };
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
