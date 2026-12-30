import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RolUsuario } from '@sta/db';
import {
  AsistenteError,
  bajarAdjunto,
  crearHilo,
  getAsistenteConfig,
  leerHilo,
  listarHilos,
  sumarAlHilo,
  type Canal,
} from '../services/asistente.js';

/**
 * La pestaña ASISTENTE del admin: pedidos y dudas de la encargada sin salir del
 * programa. Ver services/asistente.ts (y workflows/pedidos-encargada.md).
 *
 * Sólo ADMIN: es el mismo canal que el bot de Telegram, que sólo usan la
 * encargada y Alejo. Corre en el API de la nube (Railway); en un API sin las
 * claves responde 503 con lo que falta, y la pantalla lo muestra.
 */

const canal = z.enum(['pedido', 'duda']);
const b64 = z.string().max(14_000_000).regex(/^[A-Za-z0-9+/=]+$/, 'base64 inválido');
const campos = {
  texto: z.string().max(4000).optional(),
  audio: z.object({ base64: b64, mime: z.string().max(100) }).optional(),
  imagen: z.object({ base64: b64, mime: z.string().max(100) }).optional(),
};
const noVacio = (e: { texto?: string; audio?: unknown; imagen?: unknown }) => !!(e.texto?.trim() || e.audio || e.imagen);
const entrada = z.object(campos).refine(noVacio, 'El mensaje está vacío.');
const entradaNueva = z.object({ ...campos, canal }).refine(noVacio, 'El mensaje está vacío.');

export default async function asistenteRoutes(fastify: FastifyInstance) {
  const admin = { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) };

  fastify.setErrorHandler((err, _req, reply) => {
    if (err instanceof AsistenteError) return reply.code(err.status).send({ error: err.message });
    throw err;
  });

  const exigirConfig = () => {
    const cfg = getAsistenteConfig();
    if (!cfg.configurado) {
      throw new AsistenteError(503, `El asistente no está configurado en este servidor (falta ${cfg.faltan.join(', ')}).`);
    }
  };
  const quien = (req: { usuario?: { id: string; nombre: string } }) => ({
    id: req.usuario!.id,
    nombre: req.usuario!.nombre,
  });

  // Qué está andando (la pantalla lo usa para avisar "los audios no están habilitados", etc.).
  fastify.get('/asistente/estado', admin, async () => {
    const c = getAsistenteConfig();
    return {
      configurado: c.configurado,
      faltan: c.faltan,
      audio: c.audio,
      respuestaInmediata: { pedido: c.disparo.pedido.ok, duda: c.disparo.duda.ok },
      motivos: { pedido: c.disparo.pedido.motivo, duda: c.disparo.duda.motivo },
    };
  });

  fastify.get(
    '/asistente/hilos',
    { ...admin, schema: { querystring: z.object({ canal }) } },
    async (req) => {
      exigirConfig();
      return { hilos: await listarHilos((req.query as { canal: Canal }).canal) };
    },
  );

  fastify.get(
    '/asistente/hilos/:numero',
    { ...admin, schema: { params: z.object({ numero: z.coerce.number().int().positive() }) } },
    async (req) => {
      exigirConfig();
      return leerHilo((req.params as { numero: number }).numero);
    },
  );

  // Un audio de un par de minutos en base64 pesa ~2 MB; el límite general de
  // Fastify (1 MB) lo cortaría.
  const conAdjuntos = { bodyLimit: 15 * 1024 * 1024 };

  fastify.post(
    '/asistente/hilos',
    { ...admin, ...conAdjuntos, schema: { body: entradaNueva } },
    async (req, reply) => {
      exigirConfig();
      const { canal: c, ...e } = req.body as z.infer<typeof entradaNueva>;
      const r = await crearHilo(c, quien(req), e);
      return reply.code(201).send(r);
    },
  );

  fastify.post(
    '/asistente/hilos/:numero/mensajes',
    {
      ...admin,
      ...conAdjuntos,
      schema: { params: z.object({ numero: z.coerce.number().int().positive() }), body: entrada },
    },
    async (req, reply) => {
      exigirConfig();
      const r = await sumarAlHilo((req.params as { numero: number }).numero, quien(req), req.body as z.infer<typeof entrada>);
      return reply.code(201).send(r);
    },
  );

  // Las capturas viven en el repo privado: la pantalla no tiene el token.
  fastify.get(
    '/asistente/adjunto',
    { ...admin, schema: { querystring: z.object({ ruta: z.string().max(300) }) } },
    async (req, reply) => {
      exigirConfig();
      const { bin, tipo } = await bajarAdjunto((req.query as { ruta: string }).ruta);
      return reply.header('Content-Type', tipo).header('Cache-Control', 'private, max-age=86400').send(bin);
    },
  );
}
