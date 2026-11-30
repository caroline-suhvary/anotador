import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
  Request,
} from '@nestjs/common';
import { NotesService } from './notes.service';
import { CreateNoteDto, UpdateNoteDto } from './dto/note.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@UseGuards(JwtAuthGuard)
@Controller('notes')
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Get()
  async list(@Request() req: any) {
    return this.notesService.listNotesByUser(req.user.id);
  }

  @Get(':id')
  async getOne(@Request() req: any, @Param('id') id: string) {
    return this.notesService.getNoteById(req.user.id, id);
  }

  @Post()
  async create(@Request() req: any, @Body() dto: CreateNoteDto) {
    return this.notesService.createNote(req.user.id, dto);
  }

  @Put(':id')
  async update(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: UpdateNoteDto,
  ) {
    return this.notesService.updateNote(req.user.id, id, dto);
  }

  @Delete(':id')
  async remove(@Request() req: any, @Param('id') id: string) {
    return this.notesService.deleteNote(req.user.id, id);
  }
}
