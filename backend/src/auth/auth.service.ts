import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AwsService } from '../aws/aws.service';
import { RegisterDto, LoginDto } from './dto/auth.dto';
import * as bcrypt from 'bcryptjs';
import {
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import * as crypto from 'crypto';

export interface UserEntity {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  isOwner: boolean;
  quotaBytes: number;
  usedStorageBytes: number;
  createdAt: string;
  lastLoginAt: string;
}

@Injectable()
export class AuthService {
  private readonly usersTable =
    process.env.DYNAMODB_USERS_TABLE || 'anotador_users';
  private readonly ownerEmail = (
    process.env.OWNER_EMAIL || 'carolaraujorocha@yahoo.com.br'
  ).toLowerCase();
  private readonly maxAccounts = parseInt(
    process.env.MAX_ACCOUNTS_LIMIT || '100',
    10,
  );

  constructor(
    private readonly aws: AwsService,
    private readonly jwtService: JwtService,
  ) {}

  async countTotalUsers(): Promise<number> {
    const res = await this.aws.dynamoDocClient.send(
      new ScanCommand({
        TableName: this.usersTable,
        Select: 'COUNT',
      }),
    );
    return res.Count || 0;
  }

  async findUserByEmail(email: string): Promise<UserEntity | null> {
    const res = await this.aws.dynamoDocClient.send(
      new ScanCommand({
        TableName: this.usersTable,
        FilterExpression: 'email = :email',
        ExpressionAttributeValues: {
          ':email': email.toLowerCase().trim(),
        },
      }),
    );
    if (!res.Items || res.Items.length === 0) return null;
    return res.Items[0] as UserEntity;
  }

  async findUserById(id: string): Promise<UserEntity | null> {
    const res = await this.aws.dynamoDocClient.send(
      new GetCommand({
        TableName: this.usersTable,
        Key: { id },
      }),
    );
    if (!res.Item) return null;
    return res.Item as UserEntity;
  }

  async register(dto: RegisterDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();

    // 1. Verifica se já atingiu o limite de 100 contas
    const totalUsers = await this.countTotalUsers();
    if (totalUsers >= this.maxAccounts) {
      throw new BadRequestException(
        `Limite máximo de ${this.maxAccounts} contas atingido no Anotador. Novos cadastros estão suspensos temporariamente.`,
      );
    }

    // 2. Verifica se usuário já existe
    const existing = await this.findUserByEmail(normalizedEmail);
    if (existing) {
      throw new ConflictException('Já existe uma conta cadastrada com este e-mail');
    }

    // 3. Regra de cota: dona tem 1 GB (1.073.741.824 bytes), outros têm 10 MB (10.485.760 bytes)
    const isOwner = normalizedEmail === this.ownerEmail;
    const quotaBytes = isOwner ? 1024 * 1024 * 1024 : 10 * 1024 * 1024;

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    const now = new Date().toISOString();
    const newUser: UserEntity = {
      id: crypto.randomUUID(),
      name: dto.name.trim(),
      email: normalizedEmail,
      passwordHash,
      isOwner,
      quotaBytes,
      usedStorageBytes: 0,
      createdAt: now,
      lastLoginAt: now,
    };

    await this.aws.dynamoDocClient.send(
      new PutCommand({
        TableName: this.usersTable,
        Item: newUser,
      }),
    );

    const token = this.jwtService.sign({
      sub: newUser.id,
      email: newUser.email,
      isOwner: newUser.isOwner,
    });

    const { passwordHash: _, ...safeUser } = newUser;
    return {
      message: 'Cadastro realizado com sucesso!',
      token,
      user: safeUser,
    };
  }

  async login(dto: LoginDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const user = await this.findUserByEmail(normalizedEmail);

    if (!user) {
      throw new UnauthorizedException('E-mail ou senha incorretos');
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('E-mail ou senha incorretos');
    }

    const now = new Date().toISOString();
    await this.aws.dynamoDocClient.send(
      new UpdateCommand({
        TableName: this.usersTable,
        Key: { id: user.id },
        UpdateExpression: 'SET lastLoginAt = :now',
        ExpressionAttributeValues: { ':now': now },
      }),
    );

    const token = this.jwtService.sign({
      sub: user.id,
      email: user.email,
      isOwner: user.isOwner,
    });

    const { passwordHash: _, ...safeUser } = user;
    safeUser.lastLoginAt = now;

    return {
      message: 'Login realizado com sucesso!',
      token,
      user: safeUser,
    };
  }

  async getMe(userId: string) {
    const user = await this.findUserById(userId);
    if (!user) throw new UnauthorizedException('Usuário não encontrado');
    const { passwordHash: _, ...safeUser } = user;
    return safeUser;
  }
}
