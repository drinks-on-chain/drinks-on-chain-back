-- App móvil · B-07 (adjuntos ligados a un registro y subida idempotente)
-- Migración aditiva: no borra ninguna fila ni ningún dato.
--
-- 1. `lot_attachments`: bodega denormalizada (relleno desde el lote y
--    obligatoria), destino del adjunto (`target_type`/`target_id`, para los
--    adjuntos de registros, que no llevan lote) y `client_record_id` (B-01).
--    Los adjuntos existentes son todos del lote: siguen igual.
-- 2. `uploaded_files`: registro de lo subido con `POST /v1/uploads` desde
--    ahora (deduplicación por huella y limpieza de lo que la app nunca
--    enlazó). Sin relleno: los archivos anteriores no están y la limpieza
--    nunca los toca.
--
-- Despliegue: la migración se aplica antes de arrancar el código nuevo (si no
-- se puede garantizar, separar el `SET NOT NULL` en un segundo despliegue).

-- 1. lot_attachments ---------------------------------------------------------
ALTER TABLE "lot_attachments"
  ADD COLUMN "winery_id" UUID,
  ADD COLUMN "target_type" VARCHAR(30),
  ADD COLUMN "target_id" UUID,
  ADD COLUMN "client_record_id" UUID,
  ADD COLUMN "client_payload_hash" CHAR(64);

UPDATE "lot_attachments" a SET "winery_id" = l."winery_id"
  FROM "lots" l WHERE l."id" = a."lot_id";

ALTER TABLE "lot_attachments" ALTER COLUMN "winery_id" SET NOT NULL;
ALTER TABLE "lot_attachments" ALTER COLUMN "lot_id" DROP NOT NULL;

ALTER TABLE "lot_attachments" ADD CONSTRAINT "lot_attachments_winery_id_fkey"
  FOREIGN KEY ("winery_id") REFERENCES "wineries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Destino completo o ninguno; y todo adjunto es del lote o de un registro
ALTER TABLE "lot_attachments" ADD CONSTRAINT "lot_attachments_target_pair_check"
  CHECK (("target_type" IS NULL) = ("target_id" IS NULL));
ALTER TABLE "lot_attachments" ADD CONSTRAINT "lot_attachments_owner_check"
  CHECK (("lot_id" IS NOT NULL) OR ("target_type" IS NOT NULL));

CREATE INDEX "lot_attachments_target_type_target_id_idx" ON "lot_attachments"("target_type", "target_id");
CREATE UNIQUE INDEX "lot_attachments_winery_id_client_record_id_key" ON "lot_attachments"("winery_id", "client_record_id");

-- 2. uploaded_files ----------------------------------------------------------
CREATE TABLE "uploaded_files" (
    "key" VARCHAR(500) NOT NULL,
    "organization_id" UUID NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pending_link" BOOLEAN NOT NULL DEFAULT false,
    "linked_at" TIMESTAMPTZ(6),

    CONSTRAINT "uploaded_files_pkey" PRIMARY KEY ("key")
);

CREATE UNIQUE INDEX "uploaded_files_organization_id_sha256_key" ON "uploaded_files"("organization_id", "sha256");
CREATE INDEX "uploaded_files_pending_link_created_at_idx" ON "uploaded_files"("pending_link", "created_at");
