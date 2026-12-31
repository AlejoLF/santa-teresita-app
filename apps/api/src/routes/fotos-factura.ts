import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RolUsuario } from '@sta/db';
import {
  completarAMano,
  descartarFoto,
  estadoFoto,
  fotosDeFactura,
  fotosPendientes,
  getLectorConfig,
  imagenDeFoto,
  reintentarFoto,
  subirFoto,
  sumarFoto,
  type ImagenSubida,
} from '../services/fotos-factura.js';

/** Facturas de compra cargadas con una foto. Ver services/fotos-factura.ts. */
export default async function fotosFacturaRoutes(fastify: FastifyInstance) {
  const admin = { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) };
  const params = z.object({ id: z.string().uuid() });
  // La pantalla achica la foto antes de mandarla (~500 KB); el margen es por si
  // llega una sin achicar. El límite general de Fastify es 1 MB.
  const conFoto = { bodyLimit: 15 * 1024 * 1024 };
  const body = z.object({
    imagen: z.object({ base64: z.string().min(100).max(14_000_000), mime: z.string().max(40) }),
  });
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const imagen = (req: { body: unknown }) => (req.body as { imagen: ImagenSubida }).imagen;
  const quien = (req: { usuario?: { id: string } }) => req.usuario!.id;

  fastify.get('/admin/facturas-fotos/estado', admin, async () => {
    const { configurado, faltan } = getLectorConfig();
    return { configurado, faltan };
  });

  fastify.get('/admin/facturas-fotos/pendientes', admin, async () => ({ fotos: await fotosPendientes() }));

  fastify.post('/admin/facturas-fotos', { ...admin, ...conFoto, schema: { body } }, async (req, reply) => {
    const c = getLectorConfig();
    if (!c.configurado) {
      return reply.code(503).send({ error: `El lector de facturas no está configurado en este servidor (falta ${c.faltan.join(', ')}).` });
    }
    return reply.code(201).send(await subirFoto(imagen(req), quien(req)));
  });

  fastify.get('/admin/facturas-fotos/:id', { ...admin, schema: { params } }, async (req) => estadoFoto(id(req)));

  fastify.get('/admin/facturas-fotos/:id/imagen', { ...admin, schema: { params } }, async (req, reply) => {
    const f = await imagenDeFoto(id(req));
    if (!f) return reply.code(404).send({ error: 'Esa foto ya no está.' });
    return reply.header('Content-Type', f.mime).header('Cache-Control', 'private, max-age=86400').send(f.datos);
  });

  fastify.post('/admin/facturas-fotos/:id/reintentar', { ...admin, schema: { params } }, async (req) => reintentarFoto(id(req)));
  fastify.post('/admin/facturas-fotos/:id/a-mano', { ...admin, schema: { params } }, async (req) => completarAMano(id(req), quien(req)));
  fastify.delete('/admin/facturas-fotos/:id', { ...admin, schema: { params } }, async (req) => {
    await descartarFoto(id(req));
    return { ok: true };
  });

  fastify.get('/admin/facturas/:id/fotos', { ...admin, schema: { params } }, async (req) => ({ fotos: await fotosDeFactura(id(req)) }));
  fastify.post('/admin/facturas/:id/fotos', { ...admin, ...conFoto, schema: { params, body } }, async (req, reply) =>
    reply.code(201).send(await sumarFoto(id(req), imagen(req), quien(req))),
  );
}
