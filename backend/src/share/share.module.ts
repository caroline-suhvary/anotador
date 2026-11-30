import { Module } from '@nestjs/common';
import { ShareService } from './share.service';
import { ShareController } from './share.controller';
import { NotesModule } from '../notes/notes.module';
import { FilesModule } from '../files/files.module';

@Module({
  imports: [NotesModule, FilesModule],
  controllers: [ShareController],
  providers: [ShareService],
  exports: [ShareService],
})
export class ShareModule {}
