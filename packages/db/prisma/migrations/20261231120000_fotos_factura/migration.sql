-- La foto de las facturas de compra, subida desde el programa (31/12/2026).
--
-- Reemplaza al circuito de Telegram, que leía la foto y la tiraba: por eso las
-- facturas viejas no tienen imagen. Aditiva e idempotente.
CREATE TABLE IF NOT EXISTS "fotos_factura" (
  "id"             UUID         NOT NULL,
  "factura_id"     UUID,
  "estado"         VARCHAR(20)  NOT NULL DEFAULT 'LEYENDO',
  "error"          TEXT,
  "mime"           VARCHAR(40)  NOT NULL,
  "datos"          BYTEA        NOT NULL,
  "bytes"          INTEGER      NOT NULL,
  "hash"           VARCHAR(64)  NOT NULL,
  "orden"          INTEGER      NOT NULL DEFAULT 0,
  "subida_por_id"  UUID,
  "creado_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actualizado_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fotos_factura_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
  ALTER TABLE "fotos_factura"
    ADD CONSTRAINT "fotos_factura_factura_id_fkey"
    FOREIGN KEY ("factura_id") REFERENCES "facturas_recibidas"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "fotos_factura_factura_id_idx" ON "fotos_factura" ("factura_id");
CREATE INDEX IF NOT EXISTS "fotos_factura_estado_creado_at_idx" ON "fotos_factura" ("estado", "creado_at");
CREATE INDEX IF NOT EXISTS "fotos_factura_hash_idx" ON "fotos_factura" ("hash");

-- Igual que el resto de las tablas en Supabase (docs/CLOUD-DB.md): sin políticas,
-- la API pública de Supabase no la ve. El dueño de la tabla (el programa) sí.
ALTER TABLE "fotos_factura" ENABLE ROW LEVEL SECURITY;
