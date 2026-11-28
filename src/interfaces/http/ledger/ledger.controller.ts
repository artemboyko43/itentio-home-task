import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ProgramQueries } from '../../../application/capacity/program-queries';
import type { LedgerPage } from '../../../application/views';
import { LedgerPageDto, ListLedgerQueryDto } from './dto/list-ledger.query';

@ApiTags('ledger')
@ApiBearerAuth()
@Controller()
export class LedgerController {
  constructor(private readonly queries: ProgramQueries) {}

  @Get('v1/programs/:programId/ledger')
  @ApiOkResponse({ type: LedgerPageDto })
  list(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Query() query: ListLedgerQueryDto,
  ): Promise<LedgerPage> {
    return this.queries.ledger({
      programId,
      limit: query.limit ?? 50,
      cursor: query.cursor,
    });
  }
}
