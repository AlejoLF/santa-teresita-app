-- Seña de encargos (28/12/2026): un encargo puede tener dos pagos en dos cajas
-- distintas (la seña el día que la dejan, el resto el día del retiro).
--   · pagos.sesion_caja_id: la caja en la que ENTRÓ el pago (null = la de su venta,
--     así los pagos viejos siguen contando exactamente igual).
--   · pagos.es_sena: marca la seña (no se devuelve si el encargo se anula).
--   · EstadoCobroEncargo.SENADO: el encargo dejó seña y resta cobrar.
-- Idempotente (Cloud Migrate y S1 pueden correrla más de una vez).

ALTER TYPE "EstadoCobroEncargo" ADD VALUE IF NOT EXISTS 'SENADO' BEFORE 'COBRADO';

ALTER TABLE "pagos" ADD COLUMN IF NOT EXISTS "sesion_caja_id" UUID;
ALTER TABLE "pagos" ADD COLUMN IF NOT EXISTS "es_sena" BOOLEAN NOT NULL DEFAULT false;

-- Sin foreign key a sesiones_caja a propósito: las filas viajan entre bases
-- (cajas → Supabase, catch-up de S1) y la sesión de una seña puede no estar
-- todavía del otro lado; una FK haría fallar la copia del pedido entero.

CREATE INDEX IF NOT EXISTS "pagos_sesion_caja_id_idx" ON "pagos"("sesion_caja_id");
