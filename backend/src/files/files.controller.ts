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
import { RequestUploadDto, ConfirmUploadDto } from './dto/file.dto';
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
