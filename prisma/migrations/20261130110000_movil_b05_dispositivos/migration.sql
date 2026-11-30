-- App móvil · B-05 (dispositivos: registro, latido, revocación y borrado remoto)
-- y columnas de sesión de B-04 que el guard de acceso necesita.
-- Migración aditiva: no borra ninguna fila ni ningún dato. Las sesiones
-- existentes quedan `WEB` (valor por defecto) y sin dispositivo.
--
-- - `devices`: una fila por instalación de la app y persona.
-- - `device_revocations`: revocación por la persona (todas las bodegas,
--   `organization_id` nulo) o por la dirección de una bodega (solo esa).
-- - `device_pending_summaries`: pendientes por lote del último latido.

-- CreateEnum
CREATE TYPE "session_client_type_enum" AS ENUM ('WEB', 'MOBILE');

-- CreateEnum
CREATE TYPE "device_platform_enum" AS ENUM ('ANDROID', 'IOS');

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "client_type" "session_client_type_enum" NOT NULL DEFAULT 'WEB',
ADD COLUMN     "device_id" UUID;

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "platform" "device_platform_enum" NOT NULL,
    "model" VARCHAR(100),
    "os_version" VARCHAR(30),
    "app_version" VARCHAR(30),
    "name" VARCHAR(80),
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMPTZ(6),
    "clock_offset_ms" INTEGER,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_revocations" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "organization_id" UUID,
    "wipe" BOOLEAN NOT NULL,
    "reason" VARCHAR(200),
    "revoked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_by_user_id" UUID NOT NULL,
    "revoked_by_membership_id" UUID,
    "lifted_at" TIMESTAMPTZ(6),
    "wipe_confirmed_at" TIMESTAMPTZ(6),

    CONSTRAINT "device_revocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_pending_summaries" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "winery_id" UUID NOT NULL,
    "lot_id" UUID,
    "pending_count" INTEGER NOT NULL,
    "oldest_pending_at" TIMESTAMPTZ(6) NOT NULL,
    "reported_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "device_pending_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "devices_user_id_installation_id_key" ON "devices"("user_id", "installation_id");

-- CreateIndex
CREATE INDEX "device_revocations_device_id_organization_id_idx" ON "device_revocations"("device_id", "organization_id");

-- CreateIndex
CREATE INDEX "device_pending_summaries_winery_id_lot_id_idx" ON "device_pending_summaries"("winery_id", "lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "device_pending_summaries_device_id_winery_id_lot_id_key" ON "device_pending_summaries"("device_id", "winery_id", "lot_id");

-- CreateIndex
CREATE INDEX "sessions_device_id_idx" ON "sessions"("device_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_revocations" ADD CONSTRAINT "device_revocations_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_pending_summaries" ADD CONSTRAINT "device_pending_summaries_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

