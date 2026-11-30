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

    // No AWS Lambda, a função assume a IAM Role automaticamente via credenciais temporárias.
    // Para testes locais fora do Lambda, utiliza as chaves definidas no .env se existirem.
    const isLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
    let credentials: any = undefined;

    if (!isLambda && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
      credentials = {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        ...(process.env.AWS_SESSION_TOKEN ? { sessionToken: process.env.AWS_SESSION_TOKEN } : {}),
      };
    }

    const ddbClient = new DynamoDBClient({
      region: this.region,
      ...(credentials ? { credentials } : {}),
    });

    this.dynamoDocClient = DynamoDBDocumentClient.from(ddbClient, {
      marshallOptions: { removeUndefinedValues: true },
    });

    this.s3Client = new S3Client({
      region: this.region,
      ...(credentials ? { credentials } : {}),
    });

    this.logger.log(`AWS Service inicializado para a região: ${this.region} (modo: ${isLambda ? 'Lambda Role' : 'Local Keys'})`);
  }
}
