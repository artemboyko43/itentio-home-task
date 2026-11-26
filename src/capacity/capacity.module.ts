import { Module } from '@nestjs/common';
import { FxModule } from '../fx/fx.module';
import { MetricsModule } from '../metrics/metrics.module';
import { CapacityAccountService } from './capacity-account.service';
import { CLOCK, type Clock } from './clock';

const systemClock: Clock = () => new Date();

@Module({
  imports: [FxModule, MetricsModule],
  providers: [
    CapacityAccountService,
    { provide: CLOCK, useValue: systemClock },
  ],
  exports: [CapacityAccountService],
})
export class CapacityModule {}
