import { Injectable, Logger } from '@nestjs/common';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';

@Injectable()
export class AwsService {
  private readonly logger = new Logger(AwsService.name);
  public readonly dynamoDocClient: DynamoDBDocumentClient;
  public readonly s3Client: S3Client;
  public readonly region: string;
  public readonly bucketName: string;

  constructor() {
    this.region = process.env.AWS_REGION || 'us-east-2';
    this.bucketName = process.env.S3_BUCKET_NAME || 'anotador-storage-default';

    const credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
    };

    const ddbClient = new DynamoDBClient({
      region: this.region,
      credentials: credentials.accessKeyId ? credentials : undefined,
    });

    this.dynamoDocClient = DynamoDBDocumentClient.from(ddbClient, {
      marshallOptions: { removeUndefinedValues: true },
    });

    this.s3Client = new S3Client({
      region: this.region,
      credentials: credentials.accessKeyId ? credentials : undefined,
    });

    this.logger.log(`AWS Service inicializado para a região: ${this.region}`);
  }
}
