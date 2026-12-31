import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { crearFacturaLeida, FacturaLeidaSchema, type FacturaLeida } from '../services/ingesta-facturas.js';

/**
 * Ingesta de máquina — facturas leídas por OCR (n8n local en el server +
 * Ollama). Crea la factura en PENDIENTE_VALIDACION (gate de aprobación humana)
 * con origen TELEGRAM_OCR. NO toca el flujo de pago: cero movimientos de cuenta
 * hasta que un humano valide y luego pague por el flujo existente.
 *
 * Auth: Bearer = INGEST_API_TOKEN (token de máquina, NO una sesión de usuario).
 * Solo esta ruta lo acepta → mínimo blast radius.
 *
 * Idempotencia en 3 capas (n8n puede reintentar sin miedo):
 *   1. adjuntoHash (sha256 del archivo) — la MISMA foto reenviada no duplica.
 *   2. @@unique(proveedor, puntoVenta, numero, tipoComprobante) — el MISMO
 *      comprobante re-OCR'd (otra foto, misma factura) no duplica.
 *   En ambos casos devuelve 200 { duplicate:true, id } en vez de crear.
 */

/** Compara el Bearer con INGEST_API_TOKEN en tiempo constante. */
function tokenOk(req: FastifyRequest): boolean {
  const expected = config.INGEST_API_TOKEN;
  if (!expected) return false;
  const got = req.headers['authorization']?.replace(/^Bearer\s+/i, '') ?? '';
  if (got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

export default async function ingestRoutes(fastify: FastifyInstance) {
  fastify.post(
    '/ingest/facturas',
    { schema: { body: FacturaLeidaSchema } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!config.INGEST_API_TOKEN) {
        return reply.code(503).send({ error: 'Ingesta deshabilitada (falta INGEST_API_TOKEN)' });
      }
      if (!tokenOk(req)) {
        return reply.code(401).send({ error: 'Token de ingesta inválido' });
      }
      const body = req.body as FacturaLeida;

      const r = await crearFacturaLeida(body, { origen: 'TELEGRAM_OCR', fuente: 'ingest-ocr' });
      if (r.duplicate) return reply.code(200).send(r);
      return reply.code(201).send({
        ok: true,
        id: r.id,
        estado: r.estado,
        // Link de revisión para el humano (lo usa n8n para responder en Telegram).
        reviewPath: `/admin/facturas/${r.id}`,
      });
    },
  );
}
