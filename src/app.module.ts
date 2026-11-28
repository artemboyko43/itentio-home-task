import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { CoreModule } from './bootstrap/core.module';
import { HttpModule } from './bootstrap/http.module';
import { TreasuryModule } from './bootstrap/treasury.module';
import { resolveRequestId } from './interfaces/http/request-id';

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
    CoreModule,
    TreasuryModule,
    HttpModule,
  ],
})
export class AppModule {}
