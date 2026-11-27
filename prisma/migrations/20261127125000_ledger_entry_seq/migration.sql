ALTER TABLE "capacity_ledger_entries" ADD COLUMN "seq" BIGSERIAL NOT NULL;

CREATE INDEX "capacity_ledger_entries_program_id_seq_idx" ON "capacity_ledger_entries"("program_id", "seq" DESC);

DROP INDEX "capacity_ledger_entries_program_id_created_at_idx";
