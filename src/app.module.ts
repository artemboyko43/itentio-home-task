import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { resolveRequestId } from './common/http/request-id';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        genReqId: (req, res) =>
          resolveRequestId(req.headers, res.setHeader.bind(res)),
        customProps: (req) => ({ requestId: req.id }),
      },
    }),
    PrismaModule,
    HealthModule,
  ],
})
export class AppModule {}
