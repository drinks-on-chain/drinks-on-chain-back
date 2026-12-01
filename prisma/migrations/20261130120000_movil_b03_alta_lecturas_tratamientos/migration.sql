-- App móvil · B-03 (lecturas y tratamientos con fecha anterior a la salida del tanque)
-- Migración aditiva: no borra ninguna fila ni ningún dato.
--
-- `created_at`: instante en que el registro llegó al servidor. Desde B-03 una
-- lectura o un tratamiento puede llegar después de que el tanque se trasladó
-- o limpió (tomado sin señal), así que la fecha del hecho y la de alta pueden
-- diferir. Las filas existentes toman la fecha del hecho.

ALTER TABLE "fermentation_logs" ADD COLUMN "created_at" TIMESTAMPTZ(6);
UPDATE "fermentation_logs" SET "created_at" = "recorded_at";
ALTER TABLE "fermentation_logs" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "fermentation_logs" ALTER COLUMN "created_at" SET NOT NULL;

ALTER TABLE "enological_treatments" ADD COLUMN "created_at" TIMESTAMPTZ(6);
UPDATE "enological_treatments" SET "created_at" = "applied_at";
ALTER TABLE "enological_treatments" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "enological_treatments" ALTER COLUMN "created_at" SET NOT NULL;
