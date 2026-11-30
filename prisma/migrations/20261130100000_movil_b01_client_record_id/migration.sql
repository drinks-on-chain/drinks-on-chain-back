-- App móvil · B-01 (`clientRecordId` persistente y referencias por id del cliente)
-- Migración aditiva: no borra ninguna fila ni ningún dato.
--
-- 1. `winery_id` denormalizado en las tablas hijas de captura (lecturas,
--    tratamientos, madurez y dictámenes), relleno desde el padre (tanque o
--    pesaje) y obligatorio. El valor no cambia nunca: un tanque o un pesaje no
--    cambian de bodega.
-- 2. `client_record_id` (UUID v7 de la app) y `client_payload_hash` (SHA-256
--    del alta) en las tablas de captura, con índice único por bodega. Los
--    registros existentes quedan con `NULL` (Postgres admite varios `NULL` en
--    un índice único).
--
-- Despliegue: la migración se aplica antes de arrancar el código nuevo. Si no
-- se puede garantizar, separar los `SET NOT NULL` en un segundo despliegue
-- (docs de la app: 00-lineamientos §3).

-- 1. winery_id en las tablas hijas -------------------------------------------
ALTER TABLE "fermentation_logs" ADD COLUMN "winery_id" UUID;
ALTER TABLE "enological_treatments" ADD COLUMN "winery_id" UUID;
ALTER TABLE "maturity_analyses" ADD COLUMN "winery_id" UUID;
ALTER TABLE "phyto_decisions" ADD COLUMN "winery_id" UUID;

UPDATE "fermentation_logs" l SET "winery_id" = t."winery_id"
  FROM "fermentation_tanks" t WHERE t."id" = l."fermentation_tank_id";
UPDATE "enological_treatments" e SET "winery_id" = t."winery_id"
  FROM "fermentation_tanks" t WHERE t."id" = e."fermentation_tank_id";
UPDATE "maturity_analyses" m SET "winery_id" = h."winery_id"
  FROM "harvest_batches" h WHERE h."id" = m."harvest_batch_id";
UPDATE "phyto_decisions" p SET "winery_id" = h."winery_id"
  FROM "harvest_batches" h WHERE h."id" = p."harvest_batch_id";

ALTER TABLE "fermentation_logs" ALTER COLUMN "winery_id" SET NOT NULL;
ALTER TABLE "enological_treatments" ALTER COLUMN "winery_id" SET NOT NULL;
ALTER TABLE "maturity_analyses" ALTER COLUMN "winery_id" SET NOT NULL;
ALTER TABLE "phyto_decisions" ALTER COLUMN "winery_id" SET NOT NULL;

ALTER TABLE "fermentation_logs" ADD CONSTRAINT "fermentation_logs_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "enological_treatments" ADD CONSTRAINT "enological_treatments_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "maturity_analyses" ADD CONSTRAINT "maturity_analyses_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "phyto_decisions" ADD CONSTRAINT "phyto_decisions_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. client_record_id y client_payload_hash ---------------------------------
ALTER TABLE "terroirs"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "harvest_batches"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "fermentation_logs"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "enological_treatments"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "maturity_analyses"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "phyto_decisions"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);
ALTER TABLE "trace_corrections"
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);

CREATE UNIQUE INDEX "terroirs_winery_id_client_record_id_key" ON "terroirs"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "harvest_batches_winery_id_client_record_id_key" ON "harvest_batches"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "fermentation_logs_winery_id_client_record_id_key" ON "fermentation_logs"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "enological_treatments_winery_id_client_record_id_key" ON "enological_treatments"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "maturity_analyses_winery_id_client_record_id_key" ON "maturity_analyses"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "phyto_decisions_winery_id_client_record_id_key" ON "phyto_decisions"("winery_id", "client_record_id");
CREATE UNIQUE INDEX "trace_corrections_winery_id_client_record_id_key" ON "trace_corrections"("winery_id", "client_record_id");
