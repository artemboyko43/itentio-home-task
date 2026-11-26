import { Module } from '@nestjs/common';
import { CapacityModule } from '../capacity/capacity.module';
import { LedgerController } from './ledger.controller';

@Module({
  imports: [CapacityModule],
  controllers: [LedgerController],
})
export class LedgerModule {}
