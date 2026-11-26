import { Module } from '@nestjs/common';
import { CapacityAccountService } from './capacity-account.service';

@Module({
  providers: [CapacityAccountService],
  exports: [CapacityAccountService],
})
export class CapacityModule {}
