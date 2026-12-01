-- App móvil · B-06 (hora de ingreso en el pesaje)
-- Migración aditiva: no borra ninguna fila ni ningún dato. Sin relleno: los
-- pesajes existentes quedan con `intake_at` nulo (solo fecha).

ALTER TABLE "harvest_batches" ADD COLUMN "intake_at" TIMESTAMPTZ(6);
