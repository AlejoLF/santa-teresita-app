-- Detalle de producción de los encargos del día (28/12): nuevo tipo de
-- trabajo de impresión. Idempotente.
ALTER TYPE "TipoTrabajoImpresion" ADD VALUE IF NOT EXISTS 'DETALLE_ENCARGOS' BEFORE 'TEST';
