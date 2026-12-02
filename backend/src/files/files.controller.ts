import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { FilesService } from './files.service';
import {
  RequestUploadDto,
  ConfirmUploadDto,
  MultipartPartUrlDto,
  CompleteMultipartDto,
  AbortMultipartDto,
} from './dto/file.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@UseGuards(JwtAuthGuard)
@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post('upload-url')
  async getUploadUrl(@Request() req: any, @Body() dto: RequestUploadDto) {
    return this.filesService.generateUploadUrl(req.user, dto);
  }

  @Post('confirm')
  async confirmUpload(@Request() req: any, @Body() dto: ConfirmUploadDto) {
    return this.filesService.confirmUpload(req.user, dto);
  }

  // ===== MULTIPART-ANOTADOR: upload em partes =====
  @Post('multipart/start')
  async startMultipart(@Request() req: any, @Body() dto: RequestUploadDto) {
    return this.filesService.startMultipartUpload(req.user, dto);
  }

  @Post('multipart/part-url')
  async multipartPartUrl(@Request() req: any, @Body() dto: MultipartPartUrlDto) {
    return this.filesService.getMultipartPartUrl(req.user, dto);
  }

  @Post('multipart/complete')
  async completeMultipart(@Request() req: any, @Body() dto: CompleteMultipartDto) {
    return this.filesService.completeMultipartUpload(req.user, dto);
  }

  @Post('multipart/abort')
  async abortMultipart(@Request() req: any, @Body() dto: AbortMultipartDto) {
    return this.filesService.abortMultipartUpload(req.user, dto);
  }

  @Get('download-url')
  async getDownloadUrl(
    @Query('key') fileKey: string,
    @Query('name') filename?: string,
  ) {
    return this.filesService.generateDownloadUrl(fileKey, filename);
  }

  @Delete()
  async deleteFile(
    @Request() req: any,
    @Query('key') fileKey: string,
    @Query('size') size?: string,
  ) {
    const sizeBytes = size ? parseInt(size, 10) : 0;
    return this.filesService.deleteFile(req.user, fileKey, sizeBytes);
  }
}
