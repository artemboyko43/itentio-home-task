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
import { ProgramQueries } from '../../../application/capacity/program-queries';
import { QuoteInvoice } from '../../../application/capacity/quote-invoice';
import { ReleaseReservation } from '../../../application/capacity/release-reservation';
import {
  ReserveInvoice,
  type Reply,
} from '../../../application/capacity/reserve-invoice';
import type {
  QuoteView,
  ReservationPage,
  ReservationView,
} from '../../../application/views';
import { formatMinor, parseMinor } from '../../../domain/money/money';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/jwt.strategy';
import { hashRequest, requireIdempotencyKey } from '../idempotency';
import { correlationIdFrom } from '../request-id';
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

type RequestWithId = { id?: unknown };

@ApiTags('reservations')
@ApiBearerAuth()
@Controller()
export class ReservationsController {
  constructor(
    private readonly quotes: QuoteInvoice,
    private readonly reserves: ReserveInvoice,
    private readonly releases: ReleaseReservation,
    private readonly queries: ProgramQueries,
  ) {}

  @Post('v1/programs/:programId/quote')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: QuoteResponseDto })
  quote(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Body() body: QuoteInvoiceDto,
  ): Promise<QuoteView> {
    return this.quotes.execute({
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
    const path = `/v1/programs/${programId}/reservations`;
    const reply = await this.reserves.execute({
      programId,
      externalInvoiceId: body.externalInvoiceId,
      sourceAmountMinor,
      sourceCurrency: body.sourceCurrency,
      actorSubject: user.sub,
      correlationId: correlationIdFrom(request),
      idempotency: {
        actorSubject: user.sub,
        method: 'POST',
        path,
        key: requireIdempotencyKey(idempotencyKey),
      },
      // Hash the parsed amount, so "010000" and "10000" are one request.
      requestHash: hashRequest({
        externalInvoiceId: body.externalInvoiceId,
        sourceAmountMinor: formatMinor(sourceAmountMinor),
        sourceCurrency: body.sourceCurrency,
      }),
    });
    return send(reply, response);
  }

  @Get('v1/programs/:programId/reservations')
  @ApiOkResponse({ type: ReservationPageDto })
  list(
    @Param('programId', ParseUUIDPipe) programId: string,
    @Query() query: ListReservationsQueryDto,
  ): Promise<ReservationPage> {
    return this.queries.reservations({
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
    const reply = await this.releases.execute({
      reservationId,
      actorSubject: user.sub,
      correlationId: correlationIdFrom(request),
      idempotency: {
        actorSubject: user.sub,
        method: 'POST',
        path: `/v1/reservations/${reservationId}/release`,
        key: requireIdempotencyKey(idempotencyKey),
      },
      requestHash: hashRequest({}),
    });
    return send(reply, response);
  }

  @Get('v1/reservations/:reservationId')
  @ApiOkResponse({ type: ReservationResponseDto })
  get(
    @Param('reservationId', ParseUUIDPipe) reservationId: string,
  ): Promise<ReservationView> {
    return this.queries.reservation(reservationId);
  }
}

// A saved reply keeps its status: a replayed reserve is still 201.
function send(reply: Reply, response: Response): ReservationView {
  response.status(
    reply.outcome === 'created' ? HttpStatus.CREATED : HttpStatus.OK,
  );
  return reply.body;
}
