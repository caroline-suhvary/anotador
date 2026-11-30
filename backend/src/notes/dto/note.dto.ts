import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateNoteDto {
  @IsNotEmpty({ message: 'O título é obrigatório' })
  @IsString()
  title: string;

  @IsString()
  content: string;

  @IsIn(['txt', 'rich'], { message: 'Formato inválido. Use txt ou rich' })
  format: 'txt' | 'rich';

  @IsOptional()
  attachments?: any[];
}

export class UpdateNoteDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsIn(['txt', 'rich'])
  format?: 'txt' | 'rich';

  @IsOptional()
  attachments?: any[];
}
