import { Module } from '@nestjs/common';
import { CapacityModule } from '../capacity/capacity.module';
import { ProgramsController } from './programs.controller';

@Module({
  imports: [CapacityModule],
  controllers: [ProgramsController],
})
export class ProgramsModule {}
