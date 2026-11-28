import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CapacityAccountService } from '../capacity/capacity-account.service';
import { LedgerPageDto, ListLedgerQueryDto } from './dto/list-ledger.query';
import type { LedgerPage } from './ledger.presenter';

@ApiTags('ledger')
@ApiBearerAuth()
@Controller()
export class LedgerController {
  constructor(private readonly accounts: CapacityAccountService) {}

  @Get('v1/programs/:programId/ledger')
  @ApiOkResponse({ type: LedgerPageDto })
  list(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Query() query: ListLedgerQueryDto,
  ): Promise<LedgerPage> {
    return this.accounts.listLedger({
      programId,
      limit: query.limit ?? 50,
      cursor: query.cursor,
    });
  }
}
