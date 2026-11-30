import {
  Controller,
  Post,
  Get,
  Param,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ShareService } from './share.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('share')
export class ShareController {
  constructor(private readonly shareService: ShareService) {}

  // Autenticado: dono gera link de 24h
  @UseGuards(JwtAuthGuard)
  @Post('note/:id')
  async createLink(@Request() req: any, @Param('id') noteId: string) {
    return this.shareService.createShareLink(req.user.id, noteId);
  }

  // PÚBLICO: qualquer um com o link lê e baixa antes de 24h
  @Get(':token')
  async getShared(@Param('token') token: string) {
    return this.shareService.getSharedNote(token);
  }
}
