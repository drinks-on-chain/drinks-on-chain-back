-- App móvil · B-02 (descarga incremental `GET /v1/sync/pull`)
-- Migración aditiva: no borra ninguna fila ni ningún dato.
--
-- `updated_at` en las tablas que recorre la descarga, relleno con la hora de
-- alta (madurez y dictámenes: `recorded_at`; lecturas y tratamientos: su
-- `created_at`, que B-03 rellenó con la fecha del hecho), e índice
-- `(winery_id, updated_at, id)` para el recorrido por claves.
--
-- `updated_at` lo pone la BASE con un trigger (no el reloj de Node): con varias
-- instancias o un reloj desviado la marca de agua dejaría de ser fiable. Se
-- trunca a milisegundos para que el cursor (que viaja como ISO 8601 con
-- milisegundos) compare exactamente: con microsegundos, el recorrido por
-- `(updated_at, id)` repetiría o saltaría filas del mismo milisegundo.
--
-- Despliegue: en tablas grandes los índices podrían crearse con
-- `CREATE INDEX CONCURRENTLY` en una migración aparte; hoy los volúmenes son
-- pequeños (piloto).

CREATE OR REPLACE FUNCTION "sync_touch_updated_at"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Hora de inicio de la transacción del reloj de Postgres, en milisegundos
  NEW."updated_at" := date_trunc('milliseconds', now());
  RETURN NEW;
END;
$$;

-- terroirs
ALTER TABLE "terroirs" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "terroirs" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "terroirs" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "terroirs" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "terroirs_winery_id_updated_at_id_idx" ON "terroirs"("winery_id", "updated_at", "id");
CREATE TRIGGER "terroirs_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "terroirs"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- harvest_batches
ALTER TABLE "harvest_batches" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "harvest_batches" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "harvest_batches" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "harvest_batches" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "harvest_batches_winery_id_updated_at_id_idx" ON "harvest_batches"("winery_id", "updated_at", "id");
CREATE TRIGGER "harvest_batches_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "harvest_batches"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- fermentation_tanks
ALTER TABLE "fermentation_tanks" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "fermentation_tanks" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "fermentation_tanks" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "fermentation_tanks" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "fermentation_tanks_winery_id_updated_at_id_idx" ON "fermentation_tanks"("winery_id", "updated_at", "id");
CREATE TRIGGER "fermentation_tanks_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "fermentation_tanks"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- fermentation_logs
ALTER TABLE "fermentation_logs" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "fermentation_logs" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "fermentation_logs" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "fermentation_logs" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "fermentation_logs_winery_id_updated_at_id_idx" ON "fermentation_logs"("winery_id", "updated_at", "id");
CREATE TRIGGER "fermentation_logs_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "fermentation_logs"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- enological_treatments
ALTER TABLE "enological_treatments" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "enological_treatments" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "enological_treatments" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "enological_treatments" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "enological_treatments_winery_id_updated_at_id_idx" ON "enological_treatments"("winery_id", "updated_at", "id");
CREATE TRIGGER "enological_treatments_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "enological_treatments"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- maturity_analyses
ALTER TABLE "maturity_analyses" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "maturity_analyses" SET "updated_at" = date_trunc('milliseconds', "recorded_at");
ALTER TABLE "maturity_analyses" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "maturity_analyses" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "maturity_analyses_winery_id_updated_at_id_idx" ON "maturity_analyses"("winery_id", "updated_at", "id");
CREATE TRIGGER "maturity_analyses_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "maturity_analyses"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- phyto_decisions
ALTER TABLE "phyto_decisions" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "phyto_decisions" SET "updated_at" = date_trunc('milliseconds', "recorded_at");
ALTER TABLE "phyto_decisions" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "phyto_decisions" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "phyto_decisions_winery_id_updated_at_id_idx" ON "phyto_decisions"("winery_id", "updated_at", "id");
CREATE TRIGGER "phyto_decisions_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "phyto_decisions"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- lot_attachments
ALTER TABLE "lot_attachments" ADD COLUMN "updated_at" TIMESTAMPTZ(6);
UPDATE "lot_attachments" SET "updated_at" = date_trunc('milliseconds', "created_at");
ALTER TABLE "lot_attachments" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "lot_attachments" ALTER COLUMN "updated_at" SET NOT NULL;
CREATE INDEX "lot_attachments_winery_id_updated_at_id_idx" ON "lot_attachments"("winery_id", "updated_at", "id");
CREATE TRIGGER "lot_attachments_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "lot_attachments"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();

-- lots (ya tenía updated_at, puesto por Node): mismo trigger e índice ampliado
UPDATE "lots" SET "updated_at" = date_trunc('milliseconds', "updated_at");
DROP INDEX "lots_winery_id_updated_at_idx";
CREATE INDEX "lots_winery_id_updated_at_id_idx" ON "lots"("winery_id", "updated_at", "id");
CREATE TRIGGER "lots_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "lots"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();
