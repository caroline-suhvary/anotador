import { IsNotEmpty, IsNumber, IsOptional, IsString } from 'class-validator';

export class RequestUploadDto {
  @IsNotEmpty()
  @IsString()
  filename: string;

  @IsNotEmpty()
  @IsString()
  contentType: string;

  @IsNotEmpty()
  @IsNumber()
  sizeBytes: number;

  @IsOptional()
  @IsString()
  noteId?: string;
}

export class ConfirmUploadDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsNumber()
  sizeBytes: number;
}
