-- App móvil · B-15 (muestreo de madurez por parcela)
-- Migración aditiva: tabla nueva, sin tocar ninguna existente.
--
-- El agrónomo mide °Bx (y, si puede, pH, acidez y peso de 100 bayas) por
-- parcela antes de vendimiar. No entra en el lote, ni en el expediente (R5),
-- ni en el pasaporte (R6). Trae desde el principio las columnas de B-01
-- (`client_record_id`), B-02 (`updated_at` con el trigger de la base) y B-14
-- (procedencia).

CREATE TABLE "maturity_samples" (
    "id" UUID NOT NULL,
    "winery_id" UUID NOT NULL,
    "terroir_id" UUID NOT NULL,
    "client_record_id" UUID,
    "client_payload_hash" CHAR(64),
    "harvest_year" INTEGER NOT NULL,
    "measured_at" TIMESTAMPTZ(6) NOT NULL,
    "brix_degrees" DECIMAL(5,2) NOT NULL,
    "ph" DECIMAL(4,2),
    "acidity_gl" DECIMAL(6,3),
    "berry_weight_g" DECIMAL(6,2),
    "notes" TEXT,
    "recorded_by_membership_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "captured_at" TIMESTAMPTZ(6),
    "captured_offline" BOOLEAN,
    "device_id" UUID,
    "clock_offset_ms" INTEGER,
    "occurred_tz" VARCHAR(40),

    CONSTRAINT "maturity_samples_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "maturity_samples_winery_id_client_record_id_key" ON "maturity_samples"("winery_id", "client_record_id");
CREATE INDEX "maturity_samples_terroir_id_measured_at_idx" ON "maturity_samples"("terroir_id", "measured_at");
CREATE INDEX "maturity_samples_winery_id_updated_at_id_idx" ON "maturity_samples"("winery_id", "updated_at", "id");

ALTER TABLE "maturity_samples" ADD CONSTRAINT "maturity_samples_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "maturity_samples" ADD CONSTRAINT "maturity_samples_terroir_id_fkey"
  FOREIGN KEY ("terroir_id") REFERENCES "terroirs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "maturity_samples" ADD CONSTRAINT "maturity_samples_device_id_fkey"
  FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `updated_at` lo pone la base (B-02), en milisegundos
CREATE TRIGGER "maturity_samples_touch_updated_at"
  BEFORE INSERT OR UPDATE ON "maturity_samples"
  FOR EACH ROW EXECUTE FUNCTION "sync_touch_updated_at"();
