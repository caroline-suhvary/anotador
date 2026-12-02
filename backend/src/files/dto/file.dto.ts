import { IsArray, ArrayMinSize, IsInt, Min, Max, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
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

// ===== MULTIPART-ANOTADOR: upload em partes =====
export class MultipartPartUrlDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;

  @IsInt()
  @Min(1)
  @Max(10000)
  partNumber: number;
}

export class MultipartPartDto {
  @IsInt()
  @Min(1)
  @Max(10000)
  partNumber: number;

  @IsNotEmpty()
  @IsString()
  etag: string;
}

export class CompleteMultipartDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts: MultipartPartDto[];

  @IsNumber()
  sizeBytes: number;
}

export class AbortMultipartDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;
}
