import { Module } from '@nestjs/common';
import { LedgerController } from '../interfaces/http/ledger/ledger.controller';
import { ProgramsController } from '../interfaces/http/programs/programs.controller';
import { ReservationsController } from '../interfaces/http/reservations/reservations.controller';
import { HealthController } from '../interfaces/ops/health.controller';
import { MetricsController } from '../interfaces/ops/metrics.controller';
import { AuthModule } from './auth.module';
import { TreasuryModule } from './treasury.module';

// The HTTP routes. Readiness also reports the Kafka consumer, so this module
// needs the treasury module.
@Module({
  imports: [AuthModule, TreasuryModule],
  controllers: [
    ProgramsController,
    ReservationsController,
    LedgerController,
    HealthController,
    MetricsController,
  ],
})
export class HttpModule {}
