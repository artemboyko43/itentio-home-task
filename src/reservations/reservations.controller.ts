import {
  Body,
  Controller,
  Get,
  Headers,
  Query,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../common/auth/current-user.decorator';
import type { AuthUser } from '../common/auth/jwt.strategy';
import { hashRequest, requireIdempotencyKey } from '../common/http/idempotency';
import { correlationIdFrom } from '../common/http/request-id';
import { formatMinor, parseMinor } from '../common/money/money';
import { CapacityAccountService } from '../capacity/capacity-account.service';
import {
  ListReservationsQueryDto,
  ReleaseReservationDto,
  ReservationPageDto,
} from './dto/list-reservations.query';
import { QuoteInvoiceDto, ReserveInvoiceDto } from './dto/reserve-invoice.dto';
import {
  QuoteResponseDto,
  ReservationResponseDto,
} from './dto/reservation.response';
import type {
  QuoteView,
  ReservationPage,
  ReservationView,
} from '../capacity/reservation-view';

type RequestWithId = { id?: unknown };

@ApiTags('reservations')
@ApiBearerAuth()
@Controller()
export class ReservationsController {
  constructor(private readonly accounts: CapacityAccountService) {}

  @Post('v1/programs/:programId/quote')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: QuoteResponseDto })
  quote(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Body() body: QuoteInvoiceDto,
  ): Promise<QuoteView> {
    return this.accounts.quote({
      programId,
      sourceCurrency: body.sourceCurrency,
      sourceAmountMinor: parseMinor(body.sourceAmountMinor),
    });
  }

  @Post('v1/programs/:programId/reservations')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ReservationResponseDto })
  async reserve(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Body() body: ReserveInvoiceDto,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReservationView> {
    const sourceAmountMinor = parseMinor(body.sourceAmountMinor);
    const result = await this.accounts.reserve({
      programId,
      externalInvoiceId: body.externalInvoiceId,
      sourceAmountMinor,
      sourceCurrency: body.sourceCurrency,
      actorSubject: user.sub,
      correlationId: correlationIdFrom(request),
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      method: 'POST',
      path: `/v1/programs/${programId}/reservations`,
      // Hash the parsed amount, so "010000" and "10000" are one request.
      requestHash: hashRequest({
        externalInvoiceId: body.externalInvoiceId,
        sourceAmountMinor: formatMinor(sourceAmountMinor),
        sourceCurrency: body.sourceCurrency,
      }),
    });
    response.status(result.status);
    return result.body;
  }

  @Get('v1/programs/:programId/reservations')
  @ApiOkResponse({ type: ReservationPageDto })
  list(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Query() query: ListReservationsQueryDto,
  ): Promise<ReservationPage> {
    return this.accounts.listReservations({
      programId,
      status: query.status,
      limit: query.limit ?? 50,
      cursor: query.cursor,
    });
  }

  @Post('v1/reservations/:reservationId/release')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOkResponse({ type: ReservationResponseDto })
  async release(
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
    @Body() _body: ReleaseReservationDto,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReservationView> {
    const result = await this.accounts.release({
      reservationId,
      actorSubject: user.sub,
      correlationId: correlationIdFrom(request),
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      method: 'POST',
      path: `/v1/reservations/${reservationId}/release`,
      requestHash: hashRequest({}),
    });
    response.status(result.status);
    return result.body;
  }

  @Get('v1/reservations/:reservationId')
  @ApiOkResponse({ type: ReservationResponseDto })
  get(
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<ReservationView> {
    return this.accounts.getReservation(reservationId);
  }
}
