import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './common/auth/auth.module';
import { resolveRequestId } from './common/http/request-id';
import { HealthModule } from './health/health.module';
import { LedgerModule } from './ledger/ledger.module';
import { MetricsModule } from './metrics/metrics.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProgramsModule } from './programs/programs.module';
import { ReservationsModule } from './reservations/reservations.module';
import { TreasuryModule } from './treasury/treasury.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        redact: ['req.headers.authorization'],
        genReqId: (req, res) =>
          resolveRequestId(req.headers, res.setHeader.bind(res)),
        customProps: (req) => ({ requestId: req.id }),
      },
    }),
    PrismaModule,
    AuthModule,
    HealthModule,
    MetricsModule,
    LedgerModule,
    ProgramsModule,
    ReservationsModule,
    TreasuryModule,
  ],
})
export class AppModule {}
