import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '@sta/db/client';
import { RolUsuario, Prisma } from '@sta/db';
import { config } from '../config.js';
import {
  ambienteRappi,
  credencialesRappi,
  diagnosticoEntornoRappi,
  dominiosRappi,
  getRappiConfig,
  huellaSecretosWebhook,
  secretoWebhookRappi,
  setRappiConfig,
} from '../services/rappi/config.js';
import { probarCredenciales, RappiApagadoError, RappiError } from '../services/rappi/cliente.js';
import {
  enviarHorarios,
  estadoTiendas,
  listarTiendas,
  setTiendaHabilitada,
  setTiendaIntegrada,
} from '../services/rappi/tiendas.js';
import { armarMenuRappi, enviarMenu, estadoMenu, importarMenuRappi, setDisponibilidad } from '../services/rappi/menu.js';
import {
  decidirTraduccion,
  listarTraducciones,
  resumenTraducciones,
} from '../services/traduccion-canal.js';
import {
  CANCEL_TYPES,
  listaParaRetiro,
  rechazarOrden,
  tomarOrden,
  type CancelType,
} from '../services/rappi/ordenes.js';
import {
  aprovisionarTienda,
  configurarWebhooksTienda,
  estadoIntegracionTiendas,
  listarWebhooksTienda,
  EVENTOS_WEBHOOK,
  resetearSecretsWebhooks,
  suscribirWebhookIntegracion,
  ultimoPing,
  type EventoWebhook,
} from '../services/rappi/webhooks.js';
import { ReglaNegocioError } from '../services/errores.js';
import { encolarComandaPruebaCanal } from '../services/impresion.js';
import { aplicarParalelismoRappi } from '../services/rappi/paralelismo.js';
import { basePublica } from '../lib/url-publica.js';
import {
  completarLoginPartners,
  desconectarPartners,
  estadoPartners,
  guardarClientIdPartners,
  iniciarLoginPartners,
} from '../services/rappi/partners.js';

/** Para la página del callback: el texto va en HTML. */
const escaparHtml = (t: string) =>
  t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * El panel de RAPPI: Admin → Configuración → Integraciones.
 *
 * Todo lo SALIENTE hacia RAPPI se dispara desde acá, con sesión de ADMIN. Cada
 * botón de la pantalla es un endpoint de éstos, y cada endpoint es una
 * capacidad del checklist de certificación (docs/RAPPI-INTEGRACION.md).
 *
 * Los errores de RAPPI no son 500 nuestros: se devuelven como 502 con el
 * detalle, para que la pantalla diga "RAPPI respondió X" y no "la base de
 * datos rechazó la operación".
 */

/** Las URLs por evento que hay que cargar en RAPPI, con el host con el que llegó el request. */
function urlsWebhook(req: { headers: Record<string, unknown> }): {
  base: string;
  esLocal: boolean;
  porEvento: Record<string, string> | null;
} {
  const { base, esLocal } = basePublica(req);
  const token = config.CHANNEL_INGEST_TOKEN;
  if (!token) return { base, esLocal, porEvento: null };
  const raiz = `${base}/channel/webhook/rappi/${token}`;
  return {
    base,
    esLocal,
    porEvento: {
      NEW_ORDER: `${raiz}/new-order`,
      NEW_ORDER_SCHEDULED: `${raiz}/new-order`,
      NEW_ORDER_SCHEDULED_CANCELLED: `${raiz}/cancel`,
      ORDER_EVENT_CANCEL: `${raiz}/cancel`,
      PING: `${raiz}/ping`,
      MENU_APPROVED: `${raiz}/menu`,
      MENU_REJECTED: `${raiz}/menu`,
      STORE_CONNECTIVITY: `${raiz}/store`,
      STORE_PROVISIONING_STATUS: `${raiz}/provisioning`,
      ORDER_OTHER_EVENT: `${raiz}/other`,
      ORDER_RT_TRACKING: `${raiz}/other`,
    },
  };
}

export default async function rappiRoutes(fastify: FastifyInstance) {
  const admin = { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) };

  // Los errores contra RAPPI se traducen acá, una sola vez.
  fastify.setErrorHandler((err, req, reply) => {
    if (err instanceof RappiApagadoError) {
      return reply.code(503).send({ error: err.message, codigo: 'RAPPI_APAGADO' });
    }
    if (err instanceof RappiError) {
      return reply.code(502).send({ error: err.message, status: err.status, cuerpo: err.cuerpo ?? null });
    }
    // Lo demás sigue por el manejador global (códigos STA-*).
    throw err;
  });

  async function storeIdElegido(): Promise<string> {
    const cfg = await getRappiConfig();
    if (!cfg.storeId) throw new ReglaNegocioError('Primero elegí la tienda de RAPPI (botón "Listar tiendas").');
    return cfg.storeId;
  }

  // ── Estado general ─────────────────────────────────────────────────────
  fastify.get('/admin/rappi/estado', admin, async (req) => {
    const cfg = await getRappiConfig();
    const urls = urlsWebhook(req);
    const [totalProductos, sinCodigo, porPesoSinCantidad, ultimasLlamadas] = await Promise.all([
      prisma.producto.count({ where: { activo: true } }),
      prisma.producto.count({ where: { activo: true, OR: [{ codigo: null }, { codigo: '' }] } }),
      prisma.producto.count({
        where: {
          activo: true,
          unidadPrecio: { in: ['POR_KILO', 'POR_GRAMO'] },
          OR: [{ cantidadDefault: null }, { cantidadDefault: { lte: 0 } }],
        },
      }),
      conRegistro(() =>
        prisma.llamadaCanal.findMany({
          where: { plataforma: 'RAPPI' },
          orderBy: { hechoAt: 'desc' },
          take: 1,
          select: { hechoAt: true, ok: true, contexto: true, status: true },
        }),
      ),
    ]);
    return {
      ambiente: ambienteRappi(),
      dominios: dominiosRappi(),
      credencialesConfiguradas: Boolean(credencialesRappi()),
      firmaConfigurada: Boolean(secretoWebhookRappi()),
      firma: { claves: huellaSecretosWebhook() },
      ingestaConfigurada: Boolean(config.CHANNEL_INGEST_TOKEN),
      entorno: diagnosticoEntornoRappi(),
      traducciones: await resumenTraducciones('RAPPI').catch(() => null),
      config: cfg,
      webhooks: { ...urls, ultimoPingAt: await ultimoPing() },
      catalogo: { publicables: totalProductos - sinCodigo, sinCodigo, porPesoSinCantidad },
      ultimaLlamada: ultimasLlamadas[0]?.[0] ?? null,
      registroListo: ultimasLlamadas[1],
    };
  });

  fastify.put(
    '/admin/rappi/config',
    {
      ...admin,
      schema: {
        body: z.object({
          storeId: z.string().min(1).max(60).nullable().optional(),
          storeNombre: z.string().max(160).nullable().optional(),
          storeIntegrationId: z.string().max(60).nullable().optional(),
          clientIntegrationId: z.string().max(120).nullable().optional(),
          tomarAutomatico: z.boolean().optional(),
          tiempoCocinaMin: z.number().int().min(1).max(180).nullable().optional(),
          menuOrigen: z.enum(['RAPPI', 'POS']).optional(),
        }),
      },
    },
    async (req) => setRappiConfig(req.body as never, req.usuario?.nombre),
  );

  fastify.get(
    '/admin/rappi/llamadas',
    {
      ...admin,
      schema: {
        querystring: z.object({
          limite: z.coerce.number().int().min(1).max(100).default(30),
          soloErrores: z.coerce.boolean().optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query as { limite: number; soloErrores?: boolean };
      const [llamadas, registroListo] = await conRegistro(() =>
        prisma.llamadaCanal.findMany({
          where: { plataforma: 'RAPPI', ...(q.soloErrores ? { ok: false } : {}) },
          orderBy: { hechoAt: 'desc' },
          take: q.limite,
        }),
      );
      return { llamadas, registroListo };
    },
  );

  // ── Traducción del menú (el menú vive en RAPPI; ver services/traduccion-canal.ts) ──
  fastify.get(
    '/admin/rappi/traducciones',
    {
      ...admin,
      schema: {
        querystring: z.object({
          tipo: z.enum(['PRODUCTO', 'TOPPING']).optional(),
          estado: z.enum(['PENDIENTE', 'TRADUCIDO', 'IGNORAR']).optional(),
          q: z.string().trim().max(80).optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query as { tipo?: 'PRODUCTO' | 'TOPPING'; estado?: 'PENDIENTE' | 'TRADUCIDO' | 'IGNORAR'; q?: string };
      const [traducciones, resumen] = await Promise.all([
        listarTraducciones('RAPPI', q),
        resumenTraducciones('RAPPI'),
      ]);
      return { traducciones, resumen };
    },
  );

  fastify.put(
    '/admin/rappi/traducciones/:id',
    {
      ...admin,
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          productoId: z.string().uuid().nullable().optional(),
          opcionId: z.string().uuid().nullable().optional(),
          estado: z.enum(['PENDIENTE', 'TRADUCIDO', 'IGNORAR']).optional(),
          cantidadPorUnidad: z.number().positive().nullable().optional(),
        }),
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const r = await decidirTraduccion(id, req.body as never, {
        id: req.usuario!.id,
        nombre: req.usuario?.nombre,
        pcOrigen: 'admin-web',
      });
      return {
        ok: true,
        estado: r.traduccion.estado,
        itemsCorregidos: r.itemsCorregidos,
        detalle:
          r.itemsCorregidos > 0
            ? `Traducido. Se corrigieron ${r.itemsCorregidos} ítem(s) de ventas anteriores que habían entrado sin traducir.`
            : r.traduccion.estado === 'IGNORAR'
              ? 'Se ignora: no entra en las ventas.'
              : r.traduccion.estado === 'TRADUCIDO'
                ? 'Traducido.'
                : 'Queda pendiente.',
      };
    },
  );

  /** Trae el menú que RAPPI tiene hoy, para traducirlo antes del primer pedido. */
  fastify.post('/admin/rappi/traducciones/importar-menu', admin, async () => importarMenuRappi());

  // Paralelismo del menú de RAPPI de Santa Teresita (04/12): traduce todo de
  // una, crea las salsas/personalizaciones sólo-RAPPI y borra los restos de DEV.
  fastify.post('/admin/rappi/traducciones/paralelismo', admin, async (req) =>
    aplicarParalelismoRappi({ id: req.usuario!.id, nombre: req.usuario?.nombre }),
  );

  fastify.post('/admin/rappi/credenciales/probar', admin, async () => probarCredenciales());

  // ── Tiendas ────────────────────────────────────────────────────────────
  fastify.post('/admin/rappi/tiendas/listar', admin, async () => {
    const tiendas = await listarTiendas();
    const cfg = await getRappiConfig();
    // Si hay una sola y la elegida no está en la lista (no hay, o es de otro
    // ambiente: al pasar de DEV a PROD quedaba la tienda de prueba), se elige
    // sola: es el caso del local.
    const elegidaVigente = !!cfg.storeId && tiendas.some((t) => t.rappiId === cfg.storeId);
    if (!elegidaVigente && tiendas.length === 1) {
      const t = tiendas[0]!;
      await setRappiConfig({ storeId: t.rappiId, storeNombre: t.name, storeIntegrationId: t.integrationId });
    }
    return { tiendas };
  });

  fastify.get('/admin/rappi/tiendas/estado', admin, async () => {
    const storeId = await storeIdElegido();
    const abiertas = await estadoTiendas([storeId]);
    return { storeId, abierta: abiertas[storeId] ?? abiertas[String(Number(storeId))] ?? null };
  });

  fastify.put(
    '/admin/rappi/tiendas/:storeId/integrada',
    { ...admin, schema: { params: z.object({ storeId: z.string() }), body: z.object({ integrada: z.boolean() }) } },
    async (req) => {
      const { storeId } = req.params as { storeId: string };
      const { integrada } = req.body as { integrada: boolean };
      return setTiendaIntegrada(storeId, integrada);
    },
  );

  fastify.put(
    '/admin/rappi/tiendas/:storeId/habilitada',
    { ...admin, schema: { params: z.object({ storeId: z.string() }), body: z.object({ habilitada: z.boolean() }) } },
    async (req) => {
      const { storeId } = req.params as { storeId: string };
      const { habilitada } = req.body as { habilitada: boolean };
      return setTiendaHabilitada(storeId, habilitada);
    },
  );

  fastify.post(
    '/admin/rappi/tiendas/:storeId/horarios',
    { ...admin, schema: { params: z.object({ storeId: z.string() }) } },
    async (req) => enviarHorarios((req.params as { storeId: string }).storeId),
  );

  fastify.post(
    '/admin/rappi/tiendas/:storeId/aprovisionar',
    {
      ...admin,
      schema: { params: z.object({ storeId: z.string() }), body: z.object({ nombre: z.string().min(1).max(160) }) },
    },
    async (req) => {
      const { storeId } = req.params as { storeId: string };
      const { nombre } = req.body as { nombre: string };
      const cfg = await getRappiConfig();
      // El store_integration_id guardado es el de la tienda elegida: para
      // otra (p. ej. una tienda de prueba del self-onboarding) va sin él.
      return aprovisionarTienda({
        storeId,
        nombre,
        storeIntegrationId: storeId === cfg.storeId ? cfg.storeIntegrationId : null,
      });
    },
  );

  // ── Self-onboarding: login del comercio en Rappi Partners (02/12) ──────
  // Ver services/rappi/partners.ts. El callback es PÚBLICO (lo abre el
  // navegador del dueño al volver de Rappi); lo protege el `state` de un solo
  // uso que generó el panel.
  const callbackPartners = (req: { headers: Record<string, unknown> }) =>
    `${basePublica(req).base}/rappi/partners/callback`;

  fastify.get('/admin/rappi/partners', admin, async (req) => ({
    ...(await estadoPartners()),
    callbackUri: callbackPartners(req),
  }));

  fastify.put(
    '/admin/rappi/partners',
    { ...admin, schema: { body: z.object({ clientId: z.string().max(200).nullable() }) } },
    async (req) => ({
      ...(await guardarClientIdPartners((req.body as { clientId: string | null }).clientId, req.usuario?.nombre)),
      callbackUri: callbackPartners(req),
    }),
  );

  fastify.post('/admin/rappi/partners/iniciar', admin, async (req) =>
    iniciarLoginPartners(callbackPartners(req), req.usuario?.nombre),
  );

  fastify.get('/admin/rappi/partners/tiendas', admin, async () => estadoIntegracionTiendas());

  fastify.delete('/admin/rappi/partners', admin, async (req) => ({
    ...(await desconectarPartners(req.usuario?.nombre)),
    callbackUri: callbackPartners(req),
  }));

  fastify.get(
    '/rappi/partners/callback',
    {
      schema: {
        querystring: z.object({
          code: z.string().max(4000).optional(),
          state: z.string().max(200).optional(),
          error: z.string().max(200).optional(),
          error_description: z.string().max(1000).optional(),
        }),
      },
    },
    async (req, reply) => {
      const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
      const pagina = (titulo: string, texto: string, ok: boolean) =>
        reply
          .type('text/html; charset=utf-8')
          .send(
            `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title></head>` +
              `<body style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 16px;color:#1f2a24">` +
              `<h1 style="font-size:22px;color:${ok ? '#1b4332' : '#b42318'}">${titulo}</h1><p style="font-size:16px;line-height:1.5">${texto}</p></body></html>`,
          );
      try {
        const r = await completarLoginPartners({ code: q.code, state: q.state, error: q.error, errorDescription: q.error_description });
        return pagina(
          '✓ Cuenta del comercio conectada',
          `Rappi confirmó el login${r.email ? ` de ${escaparHtml(r.email)}` : ''}. Ya podés cerrar esta pestaña y volver al panel de RAPPI para tocar "Aprovisionar".`,
          true,
        );
      } catch (e) {
        return pagina('No se pudo conectar la cuenta', escaparHtml(e instanceof Error ? e.message : String(e)), false);
      }
    },
  );

  // ── Menú ───────────────────────────────────────────────────────────────
  fastify.get('/admin/rappi/menu/vista-previa', admin, async () => {
    const storeId = (await getRappiConfig()).storeId ?? 'SIN-TIENDA';
    return armarMenuRappi(storeId);
  });

  fastify.post('/admin/rappi/menu/enviar', admin, async () => enviarMenu(await storeIdElegido()));

  fastify.get('/admin/rappi/menu/estado', admin, async () => estadoMenu(await storeIdElegido()));

  fastify.put(
    '/admin/rappi/menu/disponibilidad',
    {
      ...admin,
      schema: {
        body: z.object({
          prender: z.array(z.string().min(1).max(120)).max(100).default([]),
          apagar: z.array(z.string().min(1).max(120)).max(100).default([]),
        }),
      },
    },
    async (req) => setDisponibilidad(req.body as { prender: string[]; apagar: string[] }),
  );

  // ── Órdenes ────────────────────────────────────────────────────────────
  async function ventaDe(idExterno: string) {
    return prisma.venta.findFirst({
      where: { canal: 'RAPPI', idExternoCanal: idExterno },
      select: { id: true, numero: true, estado: true },
    });
  }

  fastify.get(
    '/admin/rappi/ordenes',
    { ...admin, schema: { querystring: z.object({ limite: z.coerce.number().int().min(1).max(100).default(20) }) } },
    async (req) => {
      const { limite } = req.query as { limite: number };
      const ventas = await prisma.venta.findMany({
        where: { canal: 'RAPPI' },
        orderBy: { fechaApertura: 'desc' },
        take: limite,
        select: {
          id: true, numero: true, estado: true, total: true, fechaApertura: true, idExternoCanal: true,
          items: { select: { nombreSnapshot: true, cantidad: true } },
        },
      });
      // Qué se le dijo a RAPPI de cada una, según el registro de llamadas.
      const [llamadas] = await conRegistro(() =>
        prisma.llamadaCanal.findMany({
          where: { plataforma: 'RAPPI', ok: true, ventaId: { in: ventas.map((v) => v.id) } },
          select: { ventaId: true, contexto: true, hechoAt: true },
          orderBy: { hechoAt: 'asc' },
        }),
      );
      const estadoRappi = new Map<string, string>();
      for (const l of llamadas) {
        if (!l.ventaId) continue;
        if (l.contexto?.startsWith('tomar')) estadoRappi.set(l.ventaId, 'TOMADA');
        else if (l.contexto?.startsWith('rechazar')) estadoRappi.set(l.ventaId, 'RECHAZADA');
        else if (l.contexto?.includes('lista para retiro')) estadoRappi.set(l.ventaId, 'LISTA');
      }
      return {
        ordenes: ventas.map((v) => ({
          ...v,
          total: v.total.toFixed(2),
          enRappi: estadoRappi.get(v.id) ?? 'SIN_RESPUESTA',
        })),
      };
    },
  );

  fastify.post(
    '/admin/rappi/ordenes/:idExterno/tomar',
    {
      ...admin,
      schema: {
        params: z.object({ idExterno: z.string().min(1).max(120) }),
        body: z.object({ tiempoCocinaMin: z.number().int().min(1).max(180).nullable().optional() }).default({}),
      },
    },
    async (req) => {
      const { idExterno } = req.params as { idExterno: string };
      const body = (req.body ?? {}) as { tiempoCocinaMin?: number | null };
      const cfg = await getRappiConfig();
      const venta = await ventaDe(idExterno);
      return tomarOrden(idExterno, {
        tiempoCocinaMin: body.tiempoCocinaMin ?? cfg.tiempoCocinaMin,
        ventaId: venta?.id,
        usuarioId: req.usuario!.id,
      });
    },
  );

  fastify.post(
    '/admin/rappi/ordenes/:idExterno/rechazar',
    {
      ...admin,
      schema: {
        params: z.object({ idExterno: z.string().min(1).max(120) }),
        body: z.object({
          cancelType: z.enum(CANCEL_TYPES),
          reason: z.string().min(1).max(300),
          itemsSkus: z.array(z.string()).optional(),
        }),
      },
    },
    async (req) => {
      const { idExterno } = req.params as { idExterno: string };
      const body = req.body as { cancelType: CancelType; reason: string; itemsSkus?: string[] };
      const venta = await ventaDe(idExterno);
      return rechazarOrden(idExterno, { ...body, ventaId: venta?.id, usuarioId: req.usuario!.id });
    },
  );

  fastify.post(
    '/admin/rappi/ordenes/:idExterno/lista',
    { ...admin, schema: { params: z.object({ idExterno: z.string().min(1).max(120) }) } },
    async (req) => {
      const { idExterno } = req.params as { idExterno: string };
      const venta = await ventaDe(idExterno);
      const cfg = await getRappiConfig();
      return listaParaRetiro(idExterno, { ventaId: venta?.id, usuarioId: req.usuario!.id, storeId: cfg.storeId ?? null });
    },
  );

  // ── Secrets de los webhooks de tienda ───────────────────────────────────
  // El resultado trae los secrets nuevos: va al navegador del admin y a ningún
  // otro lado (no se guarda, no se registra).
  // Comanda de prueba (03/12): el último pedido real, marcado PRUEBA, a las
  // mismas comanderas. No crea venta.
  fastify.post('/admin/rappi/probar-comanda', admin, async () => {
    try {
      const r = await encolarComandaPruebaCanal('RAPPI');
      return {
        ok: true,
        detalle: `Comanda de prueba (modelo: venta #${r.ventaBase}) enviada a: ${r.destinos.join(', ')}. Tiene que salir en unos segundos, marcada PRUEBA.`,
      };
    } catch (e) {
      throw new ReglaNegocioError(e instanceof Error ? e.message : String(e));
    }
  });

  fastify.post('/admin/rappi/webhooks/reset-secrets', admin, async () => resetearSecretsWebhooks());

  // Webhooks de TIENDA por API (03/12): los que lleva la integración de nuestras
  // credenciales, que no es la que muestra el Integrations Manager en PROD.
  fastify.get('/admin/rappi/webhooks/en-rappi', admin, async () => listarWebhooksTienda());

  fastify.post('/admin/rappi/webhooks/configurar-tienda', admin, async (req) => {
    const storeId = await storeIdElegido();
    const urls = urlsWebhook(req);
    if (!urls.porEvento) throw new ReglaNegocioError('Falta CHANNEL_INGEST_TOKEN en el server: no hay URL a la que suscribir.');
    if (urls.esLocal) throw new ReglaNegocioError('Esta URL es la de esta computadora; hacelo desde la versión en la nube.');
    return configurarWebhooksTienda({ storeId, urls: urls.porEvento as never });
  });

  // ── Webhooks a nivel integración (auto-onboarding) ─────────────────────
  fastify.post(
    '/admin/rappi/webhooks/suscribir',
    { ...admin, schema: { body: z.object({ evento: z.enum(EVENTOS_WEBHOOK) }) } },
    async (req) => {
      const { evento } = req.body as { evento: EventoWebhook };
      const cfg = await getRappiConfig();
      // El clientId de la integración es el `azp` de nuestro token = RAPPI_CLIENT_ID.
      const clientIdIntegracion = cfg.clientIntegrationId || config.RAPPI_CLIENT_ID?.trim() || null;
      if (!clientIdIntegracion) {
        throw new ReglaNegocioError('Falta el clientId de la integración (lo da RAPPI). Cargalo en la configuración.');
      }
      const urls = urlsWebhook(req);
      if (!urls.porEvento) throw new ReglaNegocioError('Falta CHANNEL_INGEST_TOKEN en el server: no hay URL a la que suscribir.');
      if (urls.esLocal) {
        throw new ReglaNegocioError('Esta URL es la de esta computadora; suscribí desde la versión en la nube.');
      }
      return suscribirWebhookIntegracion({
        clientId: clientIdIntegracion,
        evento,
        url: urls.porEvento[evento]!,
        secret: secretoWebhookRappi(),
      });
    },
  );
}

/** La tabla del registro puede no existir todavía (Cloud Migrate sin correr). */
async function conRegistro<T>(fn: () => Promise<T>): Promise<[T, boolean]> {
  try {
    return [await fn(), true];
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2021') {
      return [[] as unknown as T, false];
    }
    throw e;
  }
}
