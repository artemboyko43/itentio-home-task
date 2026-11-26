-- CreateEnum
CREATE TYPE "ProgramStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'RELEASED');

-- CreateEnum
CREATE TYPE "ReservationOrigin" AS ENUM ('API', 'TREASURY');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('RESERVE', 'RELEASE', 'ADJUST', 'LIMIT_SET');

-- CreateEnum
CREATE TYPE "InboxStatus" AS ENUM ('APPLIED', 'IGNORED_STALE', 'FAILED');

-- CreateTable
CREATE TABLE "programs" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "credit_limit_minor" BIGINT NOT NULL,
    "reserved_minor" BIGINT NOT NULL DEFAULT 0,
    "status" "ProgramStatus" NOT NULL DEFAULT 'ACTIVE',
    "limit_sequence" BIGINT NOT NULL DEFAULT 0,
    "snapshot_sequence" BIGINT NOT NULL DEFAULT 0,
    "snapshot_as_of" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "programs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservations" (
    "id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "external_invoice_id" TEXT NOT NULL,
    "status" "ReservationStatus" NOT NULL,
    "origin" "ReservationOrigin" NOT NULL,
    "source_amount_minor" BIGINT NOT NULL,
    "source_currency" VARCHAR(3) NOT NULL,
    "program_amount_minor" BIGINT NOT NULL,
    "fx_numerator" BIGINT NOT NULL,
    "fx_denominator" BIGINT NOT NULL,
    "fx_as_of" TIMESTAMPTZ(6) NOT NULL,
    "reserved_at" TIMESTAMPTZ(6) NOT NULL,
    "released_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity_ledger_entries" (
    "id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "reservation_id" UUID,
    "type" "LedgerEntryType" NOT NULL,
    "reserved_delta_minor" BIGINT NOT NULL,
    "reserved_after_minor" BIGINT NOT NULL,
    "limit_after_minor" BIGINT NOT NULL,
    "actor_subject" TEXT NOT NULL,
    "correlation_id" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capacity_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" UUID NOT NULL,
    "actor_subject" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbox_messages" (
    "event_id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "sequence" BIGINT,
    "program_id" UUID,
    "status" "InboxStatus" NOT NULL,
    "error" TEXT,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "inbox_messages_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "fx_rates" (
    "base_currency" VARCHAR(3) NOT NULL,
    "quote_currency" VARCHAR(3) NOT NULL,
    "numerator" BIGINT NOT NULL,
    "denominator" BIGINT NOT NULL,
    "as_of" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("base_currency","quote_currency")
);

-- CreateIndex
CREATE INDEX "reservations_program_id_status_idx" ON "reservations"("program_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "reservations_program_id_external_invoice_id_key" ON "reservations"("program_id", "external_invoice_id");

-- CreateIndex
CREATE INDEX "capacity_ledger_entries_program_id_created_at_idx" ON "capacity_ledger_entries"("program_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_actor_subject_method_path_key_key" ON "idempotency_records"("actor_subject", "method", "path", "key");

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "programs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_ledger_entries" ADD CONSTRAINT "capacity_ledger_entries_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "programs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_ledger_entries" ADD CONSTRAINT "capacity_ledger_entries_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE programs
  ADD CONSTRAINT programs_credit_limit_nonnegative CHECK (credit_limit_minor >= 0),
  ADD CONSTRAINT programs_reserved_nonnegative CHECK (reserved_minor >= 0),
  ADD CONSTRAINT programs_currency_iso CHECK (currency ~ '^[A-Z]{3}$');

ALTER TABLE reservations
  ADD CONSTRAINT reservations_amounts_positive CHECK (
    source_amount_minor > 0
    AND program_amount_minor > 0
    AND fx_numerator > 0
    AND fx_denominator > 0
  );

CREATE FUNCTION prevent_ledger_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'capacity_ledger_entries is append-only';
END;
$$;

CREATE TRIGGER capacity_ledger_append_only
  BEFORE UPDATE OR DELETE ON capacity_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();
