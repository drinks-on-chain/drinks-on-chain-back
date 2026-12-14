-- App móvil · B-14 (procedencia de la captura)
-- Migración aditiva: columnas que admiten NULL y sin relleno; las filas
-- existentes (y las altas del ERP) quedan con NULL.
--
-- `device_id` apunta a `devices` con RESTRICT (como el resto de claves de la
-- trazabilidad: nunca se borra ni se desengancha un registro). No entra en el
-- expediente canónico (R5).

ALTER TABLE "terroirs"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "terroirs" ADD CONSTRAINT "terroirs_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "harvest_batches"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "harvest_batches" ADD CONSTRAINT "harvest_batches_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "maturity_analyses"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "maturity_analyses" ADD CONSTRAINT "maturity_analyses_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "phyto_decisions"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "phyto_decisions" ADD CONSTRAINT "phyto_decisions_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fermentation_logs"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "fermentation_logs" ADD CONSTRAINT "fermentation_logs_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "enological_treatments"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "enological_treatments" ADD CONSTRAINT "enological_treatments_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "trace_corrections"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "trace_corrections" ADD CONSTRAINT "trace_corrections_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "lot_attachments"
  ADD COLUMN "captured_at" TIMESTAMPTZ(6),
  ADD COLUMN "captured_offline" BOOLEAN,
  ADD COLUMN "device_id" UUID,
  ADD COLUMN "clock_offset_ms" INTEGER,
  ADD COLUMN "occurred_tz" VARCHAR(40);

ALTER TABLE "lot_attachments" ADD CONSTRAINT "lot_attachments_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
