import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '@sta/db/client';
import {
  RolUsuario,
  EstadoFacturaRecibida,
  EstadoMovimiento,
  EstadoPago,
} from '@sta/db';
import { queryBool } from '@sta/shared/schemas';
import { recordAudit } from '../services/audit.js';
import { calcSaldoFactura, esNotaCredito, importeConSigno } from '../services/facturas.js';
import { pagosSinFactura, saldosProveedores, CORTE_PAGOS_A_CUENTA } from '../services/saldo-proveedores.js';
import { aplicarConciliacion, vistaPreviaConciliacion } from '../services/conciliacion-proveedores.js';
import { buscarActividad, type ClaseActividad, type EstadoActividad } from '../services/actividad-proveedores.js';
import { PROVEEDOR_SIN_IDENTIFICAR } from '../services/proveedor-sin-identificar.js';
import {
  facturasPendientesDe,
  planificarImputacion,
  aplicarImputacion,
  aplicarImputacionRepartida,
  facturaQueCoincide,
} from '../services/imputacion-facturas.js';
import { cambiarPagosDeFactura, pagosDeFactura, type CambioPago } from '../services/pagos-de-factura.js';
import { metodoParaCuenta } from './admin.js';
import { normalizarNombre, buscarProveedorParecido } from '../services/proveedor-match.js';
import {
  volcarSemanaProveedores,
  leerEtiquetasDelExcel,
} from '../services/excel-proveedores.js';
import { origenExcel, ubicar } from '../services/fuente-excel.js';
import { configuracionIncompleta, driveCuenta } from '../services/drive.js';
import {
  importarCompras,
  volcarCantidadesCompras,
  actualizarPrecioEnExcel,
} from '../services/excel-compras.js';
import { detectarAumentos, textoAlerta } from '../services/alertas-precio.js';
import {
  construirExcelBusqueda,
  descripcionFiltros,
  nombreArchivoExport,
} from '../services/export-busqueda.js';
import { getOrCreateSesionActual, FueraDeHorarioError } from '../services/sesion-caja.js';
import { ReglaNegocioError } from '../services/errores.js';
import {
  periodoBusquedaSchema,
  paginacionSchema,
  resolverFiltroTemporal,
  whereRangoFecha,
  esBusquedaNumerica,
  armarPaginacion,
  type PeriodoBusqueda,
} from '../services/filtro-temporal.js';

/**
 * Endpoints para proveedores, facturas recibidas y el flujo de pago multi-cuenta
 * (Wireframe 08 / SPEC §5.6).
 */
export default async function proveedoresRoutes(fastify: FastifyInstance) {
  // ──────────────────────────────────────────────────────────────────────
  //   PROVEEDORES
  // ──────────────────────────────────────────────────────────────────────

  // GET /admin/proveedores — lista con saldo adeudado calculado
  fastify.get(
    '/admin/proveedores',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        querystring: z.object({
          q: z.string().optional(),
          incluirInactivos: queryBool(false),
        }),
      },
    },
    async (req) => {
      const q = req.query as { q?: string; incluirInactivos: boolean };
      const proveedores = await prisma.proveedor.findMany({
        where: {
          // Multi-campo: nombre, razón social, CUIT, contacto, rubro, localidad,
          // teléfono y email — así se encuentra al proveedor por cualquier dato.
          ...(q.q && {
            OR: [
              { nombre: { contains: q.q, mode: 'insensitive' as const } },
              { razonSocial: { contains: q.q, mode: 'insensitive' as const } },
              { cuit: { contains: q.q, mode: 'insensitive' as const } },
              { personaContacto: { contains: q.q, mode: 'insensitive' as const } },
              { categoriaPrincipal: { contains: q.q, mode: 'insensitive' as const } },
              { localidad: { contains: q.q, mode: 'insensitive' as const } },
              { telefono: { contains: q.q, mode: 'insensitive' as const } },
              { email: { contains: q.q, mode: 'insensitive' as const } },
            ],
          }),
          ...(q.incluirInactivos ? {} : { activo: true }),
        },
        orderBy: { nombre: 'asc' },
      });

      // El MISMO cálculo que la ficha (services/saldo-proveedores.ts). Antes la
      // lista sumaba sólo facturas y la ficha además restaba pagos a cuenta:
      // el mismo proveedor daba dos saldos distintos.
      const saldos = await saldosProveedores(proveedores.map((p) => p.id));

      return {
        proveedores: proveedores.map((p) => ({
          ...p,
          // Puede quedar negativo (a favor) si las notas de crédito o los pagos
          // a cuenta vigentes superan a las facturas.
          saldoAdeudado: (saldos.get(p.id)?.saldo ?? 0).toFixed(2),
          facturasPendientes: saldos.get(p.id)?.facturasPendientes ?? 0,
          proximoVencimiento: saldos.get(p.id)?.proximoVencimiento ?? null,
        })),
      };
    },
  );

  // ── Conciliación de cuentas de proveedores (14/11) ─────────────────────
  // Cierra facturas con saldo 0 que nadie tildó e imputa pagos sin factura
  // que coinciden exacto con una factura. Ver services/conciliacion-proveedores.ts.
  fastify.get(
    '/admin/proveedores/conciliacion',
    { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) },
    async () => vistaPreviaConciliacion(),
  );

  fastify.post(
    '/admin/proveedores/conciliacion/aplicar',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          cerrar: z.array(z.string().uuid()).max(5000).default([]),
          imputar: z.array(z.string().uuid()).max(5000).default([]),
        }),
      },
    },
    async (req) => {
      const body = req.body as { cerrar: string[]; imputar: string[] };
      return aplicarConciliacion({ ...body, usuarioId: req.usuario!.id });
    },
  );

  // GET /admin/proveedores/actividad — buscador de facturas + pagos (14/11).
  // Mismos filtros que Aportes y egresos. `proveedorId` lo acota a la ficha.
  fastify.get(
    '/admin/proveedores/actividad',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        querystring: z.object({
          proveedorId: z.string().uuid().optional(),
          q: z.string().trim().min(1).max(80).optional(),
          clase: z.enum(['FACTURA', 'NOTA_CREDITO', 'PAGO']).optional(),
          estado: z.enum(['PENDIENTE', 'PAGADA', 'ANULADA']).optional(),
          periodo: periodoBusquedaSchema.optional(),
          desde: z.string().datetime().optional(),
          hasta: z.string().datetime().optional(),
          ...paginacionSchema,
          formato: z.enum(['json', 'xlsx']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const q = req.query as {
        proveedorId?: string;
        q?: string;
        clase?: ClaseActividad;
        estado?: EstadoActividad;
        periodo?: PeriodoBusqueda;
        desde?: string;
        hasta?: string;
        page: number;
        pageSize: number;
        formato?: 'json' | 'xlsx';
      };
      const periodo: PeriodoBusqueda = q.periodo ?? (q.desde || q.hasta ? 'custom' : 'todo');
      const ft = await resolverFiltroTemporal({ periodo, desde: q.desde, hasta: q.hasta });
      const texto = q.q?.trim();
      const TOPE = 5000;
      const r = await buscarActividad({
        proveedorId: q.proveedorId,
        texto,
        clase: q.clase,
        estado: q.estado,
        ft,
        page: q.page,
        pageSize: q.pageSize,
        ...(q.formato === 'xlsx' && { tope: TOPE }),
      });

      if (q.formato === 'xlsx') {
        const CLASE: Record<string, string> = { FACTURA: 'Factura', NOTA_CREDITO: 'Nota de crédito', PAGO: 'Pago' };
        const buf = await construirExcelBusqueda({
          titulo: 'Proveedores',
          filtros: descripcionFiltros({
            periodo,
            desde: ft.desde,
            hasta: ft.hasta,
            texto,
            extra: [q.clase && `Tipo: ${CLASE[q.clase]}`, q.estado && `Estado: ${q.estado}`]
              .filter(Boolean)
              .join(' · ') || undefined,
          }),
          columnas: [
            { header: 'Fecha', key: 'fecha', tipo: 'fecha' },
            { header: 'Tipo', key: 'clase', width: 16 },
            { header: 'Proveedor', key: 'proveedor', width: 28 },
            { header: 'Comprobante / pago', key: 'descripcion', width: 34 },
            { header: 'Detalle', key: 'detalle', width: 40 },
            { header: 'Estado', key: 'estado', width: 16 },
            { header: 'Facturado', key: 'facturado', tipo: 'dinero' },
            { header: 'Pagado', key: 'pagado', tipo: 'dinero' },
            { header: 'Saldo factura', key: 'saldo', tipo: 'dinero' },
          ],
          filas: r.filas.map((f) => ({
            fecha: new Date(f.fecha),
            clase: CLASE[f.clase],
            proveedor: f.proveedorNombre,
            descripcion: f.descripcion,
            detalle: f.detalle ?? '',
            estado: f.historico ? 'SALDADO (histórico)' : f.estado,
            facturado: f.clase !== 'PAGO' && f.estado !== 'ANULADA' ? Number(f.monto) : null,
            pagado: f.clase === 'PAGO' && f.estado === 'CONFIRMADO' ? Number(f.monto) : null,
            saldo: f.saldo != null ? Number(f.saldo) : null,
          })),
          totales: [
            { etiqueta: 'TOTAL FACTURADO', columna: 'facturado' },
            { etiqueta: 'TOTAL PAGADO', columna: 'pagado' },
            { etiqueta: 'Cantidad', valor: r.filas.length },
          ],
          hayMas: r.total > r.filas.length ? { exportadas: r.filas.length, totales: r.total } : undefined,
        });
        return reply
          .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          .header(
            'Content-Disposition',
            `attachment; filename="${nombreArchivoExport('proveedores', { periodo, desde: ft.desde, hasta: ft.hasta, texto })}"`,
          )
          .send(buf);
      }

      return {
        filas: r.filas,
        sumas: r.sumas,
        ...armarPaginacion(r.total, q.page, q.pageSize),
      };
    },
  );

  // GET /admin/proveedores/:id — detalle con facturas
  fastify.get(
    '/admin/proveedores/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req, reply) => {
      const params = req.params as { id: string };
      const proveedor = await prisma.proveedor.findUnique({
        where: { id: params.id },
        include: {
          facturas: {
            orderBy: { fechaEmision: 'desc' },
            include: {
              pagosFactura: { include: { pago: { include: { cuenta: true } } } },
            },
          },
        },
      });
      if (!proveedor) return reply.code(404).send({ error: 'Proveedor no encontrado' });

      const facturas = proveedor.facturas.map((f) => ({
        ...f,
        saldo: (calcSaldoFactura(f)).toFixed(2),
      }));

      const saldoFacturas = facturas
        .filter((f) => ['PENDIENTE_PAGO', 'PAGADA_PARCIAL'].includes(f.estado))
        .reduce((acc, f) => acc + Number(f.saldo), 0);

      // Pagos sin factura: los VIGENTES (desde el corte) son crédito a favor y
      // restan; los HISTÓRICOS (de cuando no se cargaban facturas) se muestran
      // pero ya están saldados y no cuentan. Ver services/saldo-proveedores.ts.
      const sinFactura = await pagosSinFactura([params.id]);
      const aFila = (p: (typeof sinFactura)[number]) => ({
        id: p.movimientoId,
        movimientoId: p.movimientoId,
        fecha: p.fecha.toISOString(),
        metodo: p.metodo,
        monto: p.monto.toFixed(2),
        cuentaNombre: p.cuentaNombre,
        numeroReferencia: p.numeroReferencia,
        observacion: p.observacion,
      });
      const pagosACuenta = sinFactura.filter((p) => !p.historico).map(aFila);
      const pagosHistoricos = sinFactura.filter((p) => p.historico).map(aFila);
      const totalPagosACuenta = sinFactura.filter((p) => !p.historico).reduce((acc, p) => acc + p.monto, 0);
      const totalHistoricos = sinFactura.filter((p) => p.historico).reduce((acc, p) => acc + p.monto, 0);
      // Sin piso en 0: si las notas de crédito o los pagos a cuenta superan a
      // las facturas, el proveedor nos debe a nosotros y eso se tiene que ver.
      const saldoAdeudado = saldoFacturas - totalPagosACuenta;

      return {
        proveedor: { ...proveedor, facturas: undefined },
        facturas,
        pagosACuenta,
        pagosHistoricos,
        totalHistoricos: totalHistoricos.toFixed(2),
        corteHistoricos: CORTE_PAGOS_A_CUENTA.toISOString(),
        saldoFacturas: saldoFacturas.toFixed(2),
        totalPagosACuenta: totalPagosACuenta.toFixed(2),
        saldoAdeudado: saldoAdeudado.toFixed(2),
      };
    },
  );

  // POST /admin/proveedores — crear proveedor con info fiscal + dirección
  const proveedorBodyBase = {
    nombre: z.string().min(1).max(120),
    razonSocial: z.string().max(160).nullable().optional(),
    cuit: z.string().max(20).nullable().optional(),
    condicionIva: z
      .enum(['RESPONSABLE_INSCRIPTO', 'MONOTRIBUTO', 'EXENTO', 'CONSUMIDOR_FINAL'])
      .nullable()
      .optional(),
    direccion: z.string().max(200).nullable().optional(),
    localidad: z.string().max(80).nullable().optional(),
    telefono: z.string().max(40).nullable().optional(),
    email: z.string().email().nullable().optional().or(z.literal('')),
    personaContacto: z.string().max(120).nullable().optional(),
    categoriaPrincipal: z.string().max(80).nullable().optional(),
    plazoPagoDias: z.number().int().min(0).default(0),
    observaciones: z.string().max(500).nullable().optional(),
    activo: z.boolean().optional(),
  };

  /**
   * El nombre del proveedor es ÚNICO en la base (`proveedores_nombre_key`).
   *
   * Sin este chequeo, ponerle a un proveedor el nombre de otro que ya existe
   * reventaba con un P2002 de Prisma, que el clasificador convierte en "La
   * base de datos rechazó la operación" — un cartel que no dice qué pasó ni
   * qué hacer. Incidente real: el OCR creó un proveedor con el nombre impreso
   * en la factura, la encargada fue a Proveedores → Editar para corregirlo al
   * nombre real, y como ese proveedor YA existía sólo vio el error genérico.
   *
   * Y el mensaje no es lo único que estaba mal: renombrar era la operación
   * equivocada. Si el proveedor bueno ya existe, cambiarle el nombre al
   * duplicado no junta nada — dejaría las facturas repartidas entre los dos.
   * Lo que corresponde es mover las facturas al que ya está, que además
   * enseña el alias para las próximas. Por eso el error explica ESE camino.
   */
  async function exigirNombreLibre(nombre: string, exceptoId?: string): Promise<void> {
    const choca = await prisma.proveedor.findUnique({
      where: { nombre },
      select: { id: true, nombre: true, activo: true },
    });
    if (!choca || choca.id === exceptoId) return;
    throw new ReglaNegocioError(
      `Ya existe un proveedor llamado "${choca.nombre}"` +
        (choca.activo ? '' : ' (está desactivado)') +
        '. No se puede repetir el nombre. Si lo que querés es que las facturas de éste ' +
        `queden en "${choca.nombre}", no lo renombres: abrí cada factura y usá "no es este" ` +
        'para pasarla, dejando tildado "recordar" — así las próximas entran solas al correcto. ' +
        'Después desactivá el proveedor que sobra.',
      409,
    );
  }

  fastify.post(
    '/admin/proveedores',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { body: z.object(proveedorBodyBase) },
    },
    async (req, reply) => {
      const body = req.body as Record<string, unknown>;
      await exigirNombreLibre(body.nombre as string);
      // Email vacío → null (zod acepta '' como alternativa al email válido).
      const email = body.email === '' ? null : (body.email ?? null);
      const created = await prisma.proveedor.create({
        data: {
          nombre: body.nombre as string,
          razonSocial: (body.razonSocial as string | null | undefined) ?? null,
          cuit: (body.cuit as string | null | undefined) ?? null,
          condicionIva: (body.condicionIva as never) ?? null,
          direccion: (body.direccion as string | null | undefined) ?? null,
          localidad: (body.localidad as string | null | undefined) ?? null,
          telefono: (body.telefono as string | null | undefined) ?? null,
          email: email as string | null,
          personaContacto: (body.personaContacto as string | null | undefined) ?? null,
          categoriaPrincipal: (body.categoriaPrincipal as string | null | undefined) ?? null,
          plazoPagoDias: (body.plazoPagoDias as number | undefined) ?? 0,
          observaciones: (body.observaciones as string | null | undefined) ?? null,
        },
      });
      await recordAudit({
        tabla: 'proveedores',
        registroId: created.id,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: { nombre: created.nombre, cuit: created.cuit },
      });
      return reply.code(201).send(created);
    },
  );

  // PATCH /admin/proveedores/:id — editar proveedor existente. Todos los
  // campos son opcionales; mandar `null` para limpiar un valor.
  fastify.patch(
    '/admin/proveedores/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          ...proveedorBodyBase,
          nombre: z.string().min(1).max(120).optional(),
          plazoPagoDias: z.number().int().min(0).optional(),
        }),
      },
    },
    async (req, reply) => {
      const params = req.params as { id: string };
      const body = req.body as Record<string, unknown>;
      const before = await prisma.proveedor.findUnique({ where: { id: params.id } });
      if (!before) return reply.code(404).send({ error: 'Proveedor no encontrado' });

      if (typeof body.nombre === 'string' && body.nombre !== before.nombre) {
        await exigirNombreLibre(body.nombre, params.id);
      }

      // Email vacío explícito → null (limpieza).
      const data: Record<string, unknown> = {};
      for (const k of Object.keys(body)) {
        if (body[k] === undefined) continue;
        data[k] = body[k] === '' ? null : body[k];
      }

      const updated = await prisma.proveedor.update({
        where: { id: params.id },
        data,
      });
      await recordAudit({
        tabla: 'proveedores',
        registroId: updated.id,
        accion: 'UPDATE',
        usuarioId: req.usuario!.id,
        valorAnterior: { nombre: before.nombre, cuit: before.cuit, activo: before.activo },
        valorNuevo: { nombre: updated.nombre, cuit: updated.cuit, activo: updated.activo },
      });
      return updated;
    },
  );

  // DELETE /admin/proveedores/:id — soft delete (activo=false). No borramos
  // físico para no romper facturas/movimientos históricos que lo referencian.
  fastify.delete(
    '/admin/proveedores/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req, reply) => {
      const params = req.params as { id: string };
      const before = await prisma.proveedor.findUnique({ where: { id: params.id } });
      if (!before) return reply.code(404).send({ error: 'Proveedor no encontrado' });
      await prisma.proveedor.update({ where: { id: params.id }, data: { activo: false } });
      await recordAudit({
        tabla: 'proveedores',
        registroId: params.id,
        accion: 'DELETE',
        usuarioId: req.usuario!.id,
        valorAnterior: { nombre: before.nombre },
      });
      return { ok: true };
    },
  );

  // ──────────────────────────────────────────────────────────────────────
  //   FACTURAS RECIBIDAS
  // ──────────────────────────────────────────────────────────────────────

  // POST /admin/facturas — crear factura manualmente con desglose de items.
  fastify.post(
    '/admin/facturas',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          proveedorId: z.string().uuid(),
          tipoComprobante: z.enum([
            'FACTURA_A',
            'FACTURA_B',
            'FACTURA_C',
            'FACTURA_X',
            'NOTA_CREDITO',
            'NOTA_DEBITO',
            'TICKET',
            'REMITO',
            'OTRO',
          ]),
          puntoVenta: z.string().max(20).optional(),
          numero: z.string().min(1).max(40),
          fechaEmision: z.string(),
          fechaComputo: z.string().optional(),
          fechaVencimiento: z.string().optional(),
          neto: z.string().regex(/^\d+(\.\d{1,2})?$/),
          iva: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0'),
          total: z.string().regex(/^\d+(\.\d{1,2})?$/),
          observaciones: z.string().max(500).optional(),
          items: z
            .array(
              z.object({
                insumoId: z.string().uuid().nullable().optional(),
                descripcion: z.string().min(1).max(240),
                cantidad: z.string().regex(/^\d+(\.\d{1,3})?$/),
                unidad: z.string().min(1).max(20),
                precioUnitario: z.string().regex(/^\d+(\.\d{1,4})?$/),
                alicuotaIva: z.string().regex(/^\d+(\.\d{1,4})?$/).default('21'),
                subtotal: z.string().regex(/^\d+(\.\d{1,2})?$/),
              }),
            )
            .default([]),
          percepciones: z
            .array(
              z.object({
                concepto: z.string().min(1).max(120),
                monto: z.string().regex(/^-?\d+(\.\d{1,2})?$/),
              }),
            )
            .max(20)
            .default([]),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        proveedorId: string;
        tipoComprobante: string;
        puntoVenta?: string;
        numero: string;
        fechaEmision: string;
        fechaComputo?: string;
        fechaVencimiento?: string;
        neto: string;
        iva: string;
        total: string;
        observaciones?: string;
        items: Array<{
          insumoId?: string | null;
          descripcion: string;
          cantidad: string;
          unidad: string;
          precioUnitario: string;
          alicuotaIva: string;
          subtotal: string;
        }>;
        percepciones: Array<{ concepto: string; monto: string }>;
      };

      const fechaEm = new Date(body.fechaEmision);
      // `otrosImpuestos` queda con la SUMA de las percepciones: es el campo que
      // ya leían el Excel de facturas y la ingesta por OCR, y así siguen viendo
      // el mismo número sin saber de la tabla nueva.
      const totalPercepciones = body.percepciones.reduce((a, p) => a + Number(p.monto), 0);

      const createdTx = await prisma.$transaction(async (tx) => {
        const factura = await tx.facturaRecibida.create({
          data: {
            proveedorId: body.proveedorId,
            tipoComprobante: body.tipoComprobante as never,
            puntoVenta: body.puntoVenta ?? null,
            numero: body.numero,
            fechaEmision: fechaEm,
            fechaComputo: new Date(body.fechaComputo ?? body.fechaEmision),
            fechaVencimiento: body.fechaVencimiento ? new Date(body.fechaVencimiento) : null,
            netoGravado: body.neto,
            iva21: body.iva,
            otrosImpuestos: totalPercepciones.toFixed(2),
            total: body.total,
            estado: EstadoFacturaRecibida.PENDIENTE_PAGO,
            origen: 'PROGRAMA_MANUAL',
            observaciones: body.observaciones ?? null,
            usuarioCargaId: req.usuario!.id,
            validadaAt: new Date(),
            usuarioValidacionId: req.usuario!.id,
            items: {
              create: body.items.map((it, idx) => ({
                insumoId: it.insumoId ?? null,
                descripcion: it.descripcion,
                cantidad: it.cantidad,
                unidad: it.unidad,
                precioUnitario: it.precioUnitario,
                alicuotaIva: it.alicuotaIva,
                subtotal: it.subtotal,
                orden: idx,
              })),
            },
            percepciones: {
              create: body.percepciones.map((pc, idx) => ({
                concepto: pc.concepto.trim(),
                monto: pc.monto,
                orden: idx,
              })),
            },
          },
        });

        // El precio de cada insumo YA NO se pisa en silencio. Acá había un
        // upsert que actualizaba `precioUltimo` sin avisarle a nadie: si el
        // OCR leía mal, o venía otra presentación, el costo quedaba mal y no
        // se descubría hasta que la rentabilidad no cerraba, meses después.
        //
        // Ahora `detectarAumentos` fija el precio sólo cuando NO había uno
        // anterior (primera compra, no hay nada que avisar) y en cualquier
        // otro caso deja un aviso PENDIENTE para que lo apruebe una persona.
        const avisos = await detectarAumentos({ facturaId: factura.id, tx });

        return { factura, avisos };
      });
      const { factura: created, avisos } = createdTx;

      await recordAudit({
        tabla: 'facturas_recibidas',
        registroId: created.id,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: {
          numero: created.numero,
          total: created.total.toString(),
          itemsCount: body.items.length,
        },
      });
      return reply.code(201).send({
        ...created,
        // Lo que la pantalla tiene que mostrarle a la encargada apenas guarda.
        avisosPrecio: avisos.map((a) => ({ ...a, mensaje: textoAlerta(a) })),
      });
    },
  );

  // GET /admin/facturas/:id — detalle de factura con items
  fastify.get(
    '/admin/facturas/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req, reply) => {
      const params = req.params as { id: string };
      const factura = await prisma.facturaRecibida.findUnique({
        where: { id: params.id },
        include: {
          proveedor: { select: { id: true, nombre: true } },
          items: { include: { insumo: true }, orderBy: { orden: 'asc' } },
          percepciones: { orderBy: { orden: 'asc' } },
          pagosFactura: {
            include: { pago: { include: { cuenta: { select: { nombre: true } } } } },
          },
        },
      });
      if (!factura) return reply.code(404).send({ error: 'Factura no encontrada' });
      return {
        ...factura,
        saldo: (calcSaldoFactura(factura)).toFixed(2),
        // La factura entró sin que el OCR pudiera leer de quién es: está en el
        // casillero de espera hasta que alguien le asigne el proveedor real.
        // Va como flag y no comparando el nombre en el front, para que el día
        // que cambie el texto no haya que tocar dos lados.
        proveedorSinIdentificar: factura.proveedor.nombre === PROVEEDOR_SIN_IDENTIFICAR,
      };
    },
  );

  // Los pagos de una factura, para corregirlos o borrarlos y así poder editarla.
  fastify.get(
    '/admin/facturas/:id/pagos',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req) => pagosDeFactura((req.params as { id: string }).id),
  );

  fastify.post(
    '/admin/facturas/:id/pagos/cambios',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          cambios: z
            .array(
              z.object({
                movimientoId: z.string().uuid(),
                accion: z.enum(['eliminar', 'editar']),
                monto: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
                cuentaId: z.string().uuid().optional(),
              }),
            )
            .min(1)
            .max(50),
        }),
      },
    },
    async (req) =>
      cambiarPagosDeFactura(
        (req.params as { id: string }).id,
        (req.body as { cambios: CambioPago[] }).cambios,
        req.usuario!.id,
        metodoParaCuenta,
      ),
  );

  // PATCH /admin/facturas/:id/proveedor — reasignar el proveedor de una
  // factura y, opcionalmente, RECORDAR el vínculo.
  //
  // El nombre impreso en el comprobante casi nunca es el que el local usa
  // ("GRAFIPACK SAN MARTIN S.R.L." contra "Grafipack"). Cuando el OCR no
  // acierta, la encargada elige el proveedor de verdad acá; si además guarda
  // el alias, la próxima factura con ese mismo nombre impreso entra derecho al
  // proveedor correcto, sin intervención.
  fastify.patch(
    '/admin/facturas/:id/proveedor',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          proveedorId: z.string().uuid(),
          /// Guardar el nombre que traía la factura como alias del proveedor
          /// elegido. Default true: es el punto de la pantalla.
          guardarAlias: z.boolean().default(true),
          /// Qué nombre guardar. Si no viene, se usa el del proveedor que la
          /// factura tenía asignado — que es el que leyó el OCR.
          aliasNombre: z.string().min(1).max(160).optional(),
        }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = req.body as {
        proveedorId: string;
        guardarAlias: boolean;
        aliasNombre?: string;
      };

      const factura = await prisma.facturaRecibida.findUnique({
        where: { id },
        select: {
          id: true,
          estado: true,
          proveedorId: true,
          razonSocialEmisor: true,
          proveedor: { select: { nombre: true } },
        },
      });
      if (!factura) return reply.code(404).send({ error: 'Factura no encontrada' });

      const destino = await prisma.proveedor.findUnique({
        where: { id: body.proveedorId },
        select: { id: true, nombre: true },
      });
      if (!destino) return reply.code(404).send({ error: 'Proveedor no encontrado' });
      if (destino.id === factura.proveedorId) {
        return reply.code(400).send({ error: 'La factura ya es de ese proveedor' });
      }

      // El nombre a recordar: el que vino en la factura. Casi siempre es el
      // del proveedor que el OCR creó de más y que estamos abandonando.
      //
      // EXCEPCIÓN: si la factura venía del casillero de espera, NO se recuerda
      // nada. Ahí el OCR no leyó ningún nombre — el proveedor que tenía es un
      // casillero del sistema, no algo impreso en el papel. Guardarlo como
      // alias enseñaría "Sin identificar = este proveedor", y a partir de ahí
      // TODAS las facturas ilegibles se irían solas a ese proveedor, calladas
      // y equivocadas. Es el peor error posible acá: plata imputada a quien no
      // corresponde, sin que nadie se entere.
      const veniaSinIdentificar = factura.proveedor?.nombre === PROVEEDOR_SIN_IDENTIFICAR;
      const nombreAlias = veniaSinIdentificar
        ? // La razón social sí sirve si el OCR llegó a leerla: es texto real
          // del comprobante. El nombre del casillero, nunca.
          (body.aliasNombre ?? factura.razonSocialEmisor ?? null)
        : (body.aliasNombre ?? factura.proveedor?.nombre ?? factura.razonSocialEmisor ?? null);
      const normalizado =
        nombreAlias && nombreAlias !== PROVEEDOR_SIN_IDENTIFICAR ? normalizarNombre(nombreAlias) : '';

      let aliasGuardado: string | null = null;
      let aliasConflicto: string | null = null;

      await prisma.$transaction(async (tx) => {
        await tx.facturaRecibida.update({
          where: { id },
          data: { proveedorId: destino.id },
        });
        await recordAudit({
          tabla: 'facturas_recibidas',
          registroId: id,
          accion: 'UPDATE',
          usuarioId: req.usuario!.id,
          valorAnterior: { proveedorId: factura.proveedorId, proveedor: factura.proveedor?.nombre },
          valorNuevo: { proveedorId: destino.id, proveedor: destino.nombre },
          contexto: { motivo: 'reasignacion manual de proveedor' },
          tx,
        });

        if (!body.guardarAlias || !normalizado) return;

        // Un mismo nombre no puede apuntar a dos proveedores. Si ya existe
        // apuntando a OTRO, no se pisa en silencio: se avisa. Pisarlo
        // redirigiría facturas futuras sin que nadie se entere.
        const existente = await tx.proveedorAlias.findUnique({
          where: { nombreNormalizado: normalizado },
          select: { id: true, proveedorId: true },
        });
        if (existente && existente.proveedorId !== destino.id) {
          aliasConflicto = nombreAlias;
          return;
        }
        if (existente) {
          aliasGuardado = nombreAlias;
          return;
        }

        const alias = await tx.proveedorAlias.create({
          data: {
            proveedorId: destino.id,
            nombreOriginal: (nombreAlias ?? '').slice(0, 160),
            nombreNormalizado: normalizado,
            origen: 'ocr',
          },
          select: { id: true },
        });
        // Sin audit no se replica a la nube (ver replicator.ts). El alias
        // tiene que viajar, o el mirror resolvería distinto que S1.
        await recordAudit({
          tabla: 'proveedor_alias',
          registroId: alias.id,
          accion: 'INSERT',
          usuarioId: req.usuario!.id,
          valorNuevo: { proveedorId: destino.id, nombre: nombreAlias },
          tx,
        });
        aliasGuardado = nombreAlias;
      });

      return reply.send({
        ok: true,
        proveedor: destino,
        aliasGuardado,
        aliasConflicto,
      });
    },
  );

  // GET /admin/facturas — listado (inbox). Filtra por estado (ej. la bandeja
  // de "sin validar" del flujo OCR). Liviano: para la lista, no el detalle.
  fastify.get(
    '/admin/facturas',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        querystring: z.object({
          estado: z
            .enum(['PENDIENTE_VALIDACION', 'PENDIENTE_PAGO', 'PAGADA_PARCIAL', 'PAGADA', 'ANULADA'])
            .optional(),
          // Búsqueda libre: nº, punto de venta, proveedor, tipo y total exacto.
          q: z.string().trim().min(1).max(80).optional(),
          // Filtro temporal sobre fechaEmision. Default 'todo' = toda la base.
          periodo: periodoBusquedaSchema.optional(),
          desde: z.string().datetime().optional(),
          hasta: z.string().datetime().optional(),
          ...paginacionSchema,
          // LEGACY: algunos llamadores viejos mandan `limit` sin paginar.
          limit: z.coerce.number().int().min(1).max(200).optional(),
          // Mismo resultado en Excel, sin paginar. Ver la nota en /admin/movimientos.
          formato: z.enum(['json', 'xlsx']).optional(),
        }),
      },
    },
    async (req, reply) => {
      const q = req.query as {
        estado?: string;
        q?: string;
        periodo?: PeriodoBusqueda;
        desde?: string;
        hasta?: string;
        page: number;
        pageSize: number;
        limit?: number;
        formato?: 'json' | 'xlsx';
      };

      const ft = await resolverFiltroTemporal({
        periodo: q.periodo,
        desde: q.desde,
        hasta: q.hasta,
      });

      const texto = q.q?.trim();
      const where = {
        ...(q.estado ? { estado: q.estado as never } : {}),
        // Las facturas NO tienen sesión de caja: si piden una sesión, caemos al
        // rango [apertura, cierre] de esa sesión sería confuso — mejor ignorar
        // el criterio de sesión y filtrar solo por fecha cuando hay rango.
        ...whereRangoFecha('fechaEmision', ft),
        ...(texto && {
          OR: [
            { numero: { contains: texto, mode: 'insensitive' as const } },
            { puntoVenta: { contains: texto, mode: 'insensitive' as const } },
            { proveedor: { nombre: { contains: texto, mode: 'insensitive' as const } } },
            ...(esBusquedaNumerica(texto) ? [{ total: texto }] : []),
          ],
        }),
      };

      if (q.formato === 'xlsx') {
        const TOPE = 5000;
        const [filas, totalFilas] = await Promise.all([
          prisma.facturaRecibida.findMany({
            where,
            select: {
              numero: true,
              puntoVenta: true,
              tipoComprobante: true,
              fechaEmision: true,
              creadoAt: true,
              estado: true,
              origen: true,
              ocrConfianza: true,
              netoGravado: true,
              netoNoGravado: true,
              iva21: true,
              iva10_5: true,
              iva27: true,
              otrosImpuestos: true,
              total: true,
              totalPagado: true,
              observaciones: true,
              proveedor: { select: { nombre: true, cuit: true } },
              _count: { select: { items: true } },
            },
            orderBy: { creadoAt: 'desc' },
            take: TOPE,
          }),
          prisma.facturaRecibida.count({ where }),
        ]);
        const buf = await construirExcelBusqueda({
          titulo: 'Facturas recibidas',
          filtros: descripcionFiltros({
            periodo: q.periodo,
            desde: ft.desde,
            hasta: ft.hasta,
            texto,
            extra: q.estado ? `Estado: ${q.estado}` : undefined,
          }),
          columnas: [
            { header: 'Proveedor', key: 'proveedor', width: 32 },
            { header: 'CUIT', key: 'cuit', width: 16 },
            { header: 'Tipo', key: 'tipo', width: 10 },
            { header: 'Punto de venta', key: 'pv', width: 14 },
            { header: 'Número', key: 'numero', width: 18 },
            { header: 'Fecha emisión', key: 'fechaEmision', tipo: 'fecha' },
            { header: 'Cargada el', key: 'creado', tipo: 'fecha' },
            { header: 'Estado', key: 'estado', width: 22 },
            { header: 'Origen', key: 'origen', width: 16 },
            { header: 'Confianza OCR', key: 'confianza', tipo: 'numero', width: 14 },
            { header: 'Ítems', key: 'items', tipo: 'numero', width: 8 },
            { header: 'Observaciones', key: 'observaciones', width: 34 },
            { header: 'Neto gravado', key: 'netoGravado', tipo: 'dinero' },
            { header: 'Neto no gravado', key: 'netoNoGravado', tipo: 'dinero' },
            { header: 'IVA', key: 'iva', tipo: 'dinero' },
            { header: 'Otros impuestos', key: 'otros', tipo: 'dinero' },
            { header: 'Total', key: 'total', tipo: 'dinero' },
            { header: 'Pagado', key: 'pagado', tipo: 'dinero' },
            { header: 'Saldo', key: 'saldo', tipo: 'dinero' },
          ],
          filas: filas.map((f) => ({
            proveedor: f.proveedor?.nombre ?? '',
            cuit: f.proveedor?.cuit ?? '',
            tipo: f.tipoComprobante,
            pv: f.puntoVenta ?? '',
            numero: f.numero,
            fechaEmision: f.fechaEmision,
            creado: f.creadoAt,
            estado: f.estado,
            origen: f.origen,
            confianza: f.ocrConfianza != null ? Number(f.ocrConfianza) : null,
            items: f._count.items,
            observaciones: f.observaciones ?? '',
            netoGravado: Number(f.netoGravado),
            netoNoGravado: Number(f.netoNoGravado),
            // Las tres alícuotas se suman en una sola columna: separarlas es
            // ruido para lo que la encargada mira, y el detalle sigue en la
            // ficha de la factura.
            iva: Number(f.iva21) + Number(f.iva10_5) + Number(f.iva27),
            otros: Number(f.otrosImpuestos),
            // Las notas de crédito van en negativo: el TOTAL FACTURADO y el
            // SALDO A PAGAR de abajo las descuentan.
            total: importeConSigno(f),
            pagado: Number(f.totalPagado),
            saldo: calcSaldoFactura(f),
          })),
          totales: [
            { etiqueta: 'TOTAL FACTURADO', columna: 'total' },
            { etiqueta: 'SALDO A PAGAR', columna: 'saldo' },
            { etiqueta: 'Total IVA', columna: 'iva' },
            { etiqueta: 'Cantidad de facturas', valor: filas.length },
          ],
          hayMas:
            totalFilas > filas.length
              ? { exportadas: filas.length, totales: totalFilas }
              : undefined,
        });
        return reply
          .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          .header(
            'Content-Disposition',
            `attachment; filename="${nombreArchivoExport('facturas', {
              periodo: q.periodo,
              desde: ft.desde,
              hasta: ft.hasta,
              texto,
              extra: q.estado ? `estado ${q.estado}` : undefined,
            })}"`,
          )
          .send(buf);
      }

      // `limit` legacy manda: si vino, no paginamos (compat con la bandeja OCR).
      const pageSize = q.limit ?? q.pageSize;
      const skip = q.limit ? 0 : (q.page - 1) * q.pageSize;

      const [facturas, total] = await Promise.all([
        prisma.facturaRecibida.findMany({
          where,
          select: {
            id: true,
            numero: true,
            puntoVenta: true,
            tipoComprobante: true,
            total: true,
            estado: true,
            origen: true,
            ocrConfianza: true,
            fechaEmision: true,
            creadoAt: true,
            proveedor: { select: { id: true, nombre: true } },
            _count: { select: { items: true } },
            // La primera foto, para el botón de verla sin entrar. Sólo el id: los
            // bytes se piden aparte.
            fotos: { where: { estado: 'LISTA' }, select: { id: true }, orderBy: [{ orden: 'asc' }, { creadoAt: 'asc' }], take: 1 },
          },
          // sin validar primero por más viejas (cola FIFO); el resto por carga.
          orderBy:
            q.estado === 'PENDIENTE_VALIDACION' ? { creadoAt: 'asc' } : { creadoAt: 'desc' },
          skip,
          take: pageSize,
        }),
        prisma.facturaRecibida.count({ where }),
      ]);

      return {
        facturas: facturas.map((f) => ({
          ...f,
          total: f.total.toString(),
          ocrConfianza: f.ocrConfianza?.toString() ?? null,
          itemsCount: f._count.items,
          fotoId: f.fotos[0]?.id ?? null,
          fotos: undefined,
          _count: undefined,
        })),
        ...armarPaginacion(total, q.limit ? 1 : q.page, pageSize),
      };
    },
  );

  // PATCH /admin/facturas/:id — corregir los datos de una factura.
  //
  // Nació para el paso de validación del OCR (el humano arregla lo que la
  // máquina leyó mal) y por eso sólo aceptaba PENDIENTE_VALIDACION. Pero los
  // errores aparecen igual DESPUÉS de aceptar: un total mal tipeado, un
  // concepto que va a otro insumo, o —el más común— la factura cargada al
  // proveedor equivocado. Sin edición, la única salida era anularla y volver
  // a cargarla entera.
  //
  // El límite real no es el estado, es la PLATA: mientras no haya un peso
  // imputado, cambiar el total es corregir un dato. Con pagos aplicados, ese
  // mismo cambio deja el saldo del proveedor mintiendo (pagado > total, o una
  // deuda que no existe). Por eso el guard ahora es `totalPagado`.
  //
  // Reemplaza items si vienen. NO toca pagos.
  fastify.patch(
    '/admin/facturas/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          proveedorId: z.string().uuid().optional(),
          tipoComprobante: z
            .enum(['FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'FACTURA_X', 'NOTA_CREDITO', 'NOTA_DEBITO', 'TICKET', 'REMITO', 'OTRO'])
            .optional(),
          puntoVenta: z.string().max(20).nullable().optional(),
          numero: z.string().min(1).max(40).optional(),
          fechaEmision: z.string().optional(),
          fechaVencimiento: z.string().nullable().optional(),
          neto: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
          iva: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
          total: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
          observaciones: z.string().max(2000).nullable().optional(),
          items: z
            .array(
              z.object({
                insumoId: z.string().uuid().nullable().optional(),
                descripcion: z.string().min(1).max(240),
                cantidad: z.string().regex(/^\d+(\.\d{1,3})?$/),
                unidad: z.string().min(1).max(20),
                precioUnitario: z.string().regex(/^\d+(\.\d{1,4})?$/),
                alicuotaIva: z.string().regex(/^\d+(\.\d{1,4})?$/).default('21'),
                subtotal: z.string().regex(/^\d+(\.\d{1,2})?$/),
              }),
            )
            .optional(),
          // Conceptos posteriores al IVA (percepciones, sellados, fletes). Si
          // vienen, reemplazan a los que había — igual criterio que `items`.
          percepciones: z
            .array(
              z.object({
                concepto: z.string().min(1).max(120),
                monto: z.string().regex(/^-?\d+(\.\d{1,2})?$/),
              }),
            )
            .max(20)
            .optional(),
        }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = req.body as Record<string, unknown> & {
        items?: Array<{
          insumoId?: string | null; descripcion: string; cantidad: string;
          unidad: string; precioUnitario: string; alicuotaIva: string; subtotal: string;
        }>;
        percepciones?: Array<{ concepto: string; monto: string }>;
      };
      const actual = await prisma.facturaRecibida.findUnique({
        where: { id },
        select: { id: true, estado: true, numero: true, total: true, totalPagado: true },
      });
      if (!actual) return reply.code(404).send({ error: 'Factura no encontrada' });
      if (actual.estado === EstadoFacturaRecibida.ANULADA) {
        return reply.code(409).send({ error: 'La factura está anulada', estado: actual.estado });
      }
      if (Number(actual.totalPagado) > 0.01) {
        return reply.code(409).send({
          error:
            'Esta factura ya tiene pagos imputados: editarla dejaría el saldo del proveedor mal. ' +
            'Desimputá los pagos primero.',
          estado: actual.estado,
          totalPagado: actual.totalPagado.toString(),
        });
      }

      const data: Record<string, unknown> = {};
      if (body.proveedorId) data.proveedorId = body.proveedorId;
      if (body.tipoComprobante) data.tipoComprobante = body.tipoComprobante;
      if (body.puntoVenta !== undefined) data.puntoVenta = body.puntoVenta;
      if (body.numero) data.numero = body.numero;
      if (body.fechaEmision) {
        data.fechaEmision = new Date(body.fechaEmision as string);
        data.fechaComputo = new Date(body.fechaEmision as string);
      }
      if (body.fechaVencimiento !== undefined)
        data.fechaVencimiento = body.fechaVencimiento ? new Date(body.fechaVencimiento as string) : null;
      if (body.neto !== undefined) data.netoGravado = body.neto;
      if (body.iva !== undefined) data.iva21 = body.iva;
      if (body.total !== undefined) data.total = body.total;
      if (body.observaciones !== undefined) data.observaciones = body.observaciones;

      const updated = await prisma.$transaction(async (tx) => {
        if (body.percepciones) {
          await tx.facturaPercepcion.deleteMany({ where: { facturaId: id } });
          data.percepciones = {
            create: body.percepciones.map((pc, idx) => ({
              concepto: pc.concepto.trim(),
              monto: pc.monto,
              orden: idx,
            })),
          };
          // El rollup acompaña: si no, `otrosImpuestos` quedaría con la suma
          // vieja y el Excel mostraría un número que ya no existe.
          data.otrosImpuestos = body.percepciones
            .reduce((a, pc) => a + Number(pc.monto), 0)
            .toFixed(2);
        }
        if (body.items) {
          await tx.facturaItemRecibida.deleteMany({ where: { facturaId: id } });
          data.items = {
            create: body.items.map((it, idx) => ({
              insumoId: it.insumoId ?? null,
              descripcion: it.descripcion,
              cantidad: it.cantidad,
              unidad: it.unidad,
              precioUnitario: it.precioUnitario,
              alicuotaIva: it.alicuotaIva,
              subtotal: it.subtotal,
              orden: idx,
            })),
          };
        }
        const f = await tx.facturaRecibida.update({
          where: { id },
          data,
          select: { id: true, numero: true, total: true },
        });
        await recordAudit({
          tabla: 'facturas_recibidas',
          registroId: id,
          accion: 'UPDATE',
          usuarioId: req.usuario!.id,
          valorAnterior: { numero: actual.numero, total: actual.total.toString() },
          valorNuevo: { numero: f.numero, total: f.total.toString(), itemsReemplazados: !!body.items },
          contexto: { fuente: 'validacion-ocr-edit' },
          tx,
        });
        return f;
      });
      return reply.send({ ok: true, id: updated.id });
    },
  );

  // POST /admin/facturas/:id/validar — el humano ACEPTA la factura leída por
  // OCR. PENDIENTE_VALIDACION → PENDIENTE_PAGO. Marca validadaAt + quién.
  // Si algún insumo vino más caro que la última vez, deja un AVISO pendiente
  // (no actualiza el precio solo). NO genera ningún pago ni movimiento de
  // cuenta — eso es el flujo de pago aparte.
  fastify.post(
    '/admin/facturas/:id/validar',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const factura = await prisma.facturaRecibida.findUnique({
        where: { id },
        select: {
          id: true, estado: true, proveedorId: true, fechaEmision: true, numero: true,
          items: { select: { insumoId: true, precioUnitario: true } },
        },
      });
      if (!factura) return reply.code(404).send({ error: 'Factura no encontrada' });
      if (factura.estado !== EstadoFacturaRecibida.PENDIENTE_VALIDACION) {
        return reply.code(409).send({ error: 'La factura no está pendiente de validación', estado: factura.estado });
      }

      let avisos: Awaited<ReturnType<typeof detectarAumentos>> = [];
      await prisma.$transaction(async (tx) => {
        await tx.facturaRecibida.update({
          where: { id },
          data: {
            estado: EstadoFacturaRecibida.PENDIENTE_PAGO,
            validadaAt: new Date(),
            usuarioValidacionId: req.usuario!.id,
          },
        });
        // El precio ya no se pisa en silencio: si el insumo tenía uno
        // anterior, esto deja un aviso PENDIENTE en vez de actualizarlo.
        // Es el mismo criterio que en el alta manual — ver alertas-precio.ts.
        avisos = await detectarAumentos({ facturaId: id, tx });
        await recordAudit({
          tabla: 'facturas_recibidas',
          registroId: id,
          accion: 'UPDATE',
          usuarioId: req.usuario!.id,
          valorNuevo: { estado: 'PENDIENTE_PAGO', numero: factura.numero },
          contexto: { fuente: 'validacion-ocr-aceptar' },
          tx,
        });
      });
      return reply.send({
        ok: true,
        id,
        estado: 'PENDIENTE_PAGO',
        avisosPrecio: avisos.map((a) => ({ ...a, mensaje: textoAlerta(a) })),
      });
    },
  );

  // POST /admin/facturas/:id/anular — rechazar (OCR basura / duplicado / error).
  // Solo si no tiene pagos aplicados. → ANULADA.
  fastify.post(
    '/admin/facturas/:id/anular',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ motivo: z.string().max(500).optional() }).optional(),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const motivo = (req.body as { motivo?: string } | undefined)?.motivo;
      const factura = await prisma.facturaRecibida.findUnique({
        where: { id },
        select: { id: true, estado: true, totalPagado: true, numero: true, observaciones: true },
      });
      if (!factura) return reply.code(404).send({ error: 'Factura no encontrada' });
      if (factura.estado === EstadoFacturaRecibida.ANULADA) {
        return reply.send({ ok: true, id, estado: 'ANULADA' });
      }
      if (Number(factura.totalPagado) > 0.01) {
        return reply.code(409).send({ error: 'No se puede anular una factura con pagos aplicados' });
      }
      await prisma.$transaction(async (tx) => {
        await tx.facturaRecibida.update({
          where: { id },
          data: {
            estado: EstadoFacturaRecibida.ANULADA,
            observaciones: motivo
              ? `${factura.observaciones ? factura.observaciones + ' | ' : ''}ANULADA: ${motivo}`
              : factura.observaciones,
          },
        });
        await recordAudit({
          tabla: 'facturas_recibidas',
          registroId: id,
          accion: 'UPDATE',
          usuarioId: req.usuario!.id,
          valorAnterior: { estado: factura.estado },
          valorNuevo: { estado: 'ANULADA', motivo: motivo ?? null },
          contexto: { fuente: 'validacion-ocr-rechazar' },
          tx,
        });
      });
      return reply.send({ ok: true, id, estado: 'ANULADA' });
    },
  );

  // DELETE /admin/facturas/:id — borrar una factura que NO tendría que existir.
  //
  // Distinto de anular, y a propósito. `anular` es para una factura real que
  // se rechaza: el papel existe, la decisión de no pagarlo es información y
  // queda en el listado como ANULADA. Esto es para la fila que nunca debió
  // entrar —la misma factura cargada dos veces, una foto de otra cosa, una
  // prueba— donde dejarla anulada es ensuciar la búsqueda para siempre con
  // algo que no pasó.
  //
  // Sólo si no tiene un peso imputado: la guarda es la misma que para editar,
  // porque borrar una factura con pagos dejaría esos pagos apuntando al vacío
  // y el saldo del proveedor mal. La base además lo impide sola (`PagoFactura`
  // no cascadea), pero el 409 explica el motivo en vez de tirar un error de FK.
  //
  // No se pierde el rastro: el audit log guarda la factura entera antes de
  // borrarla, así que sigue siendo posible responder "¿qué había acá?".
  fastify.delete(
    '/admin/facturas/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        // El motivo va por query y no en el body: `api.delete` del cliente no
        // manda cuerpo a propósito (Fastify rechaza un body vacío con
        // Content-Type json — ver la nota de FST_ERR_CTP_EMPTY_JSON_BODY).
        querystring: z.object({ motivo: z.string().max(500).optional() }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { motivo } = req.query as { motivo?: string };

      const factura = await prisma.facturaRecibida.findUnique({
        where: { id },
        include: {
          items: true,
          proveedor: { select: { nombre: true } },
          _count: { select: { pagosFactura: true, movimientosFactura: true } },
        },
      });
      if (!factura) return reply.code(404).send({ error: 'Factura no encontrada' });

      const imputada =
        Number(factura.totalPagado) > 0.01 ||
        factura._count.pagosFactura > 0 ||
        factura._count.movimientosFactura > 0;
      if (imputada) {
        return reply.code(409).send({
          error:
            'Esta factura tiene pagos imputados: borrarla dejaría esos pagos sin factura y el ' +
            'saldo del proveedor mal. Desimputá los pagos primero, o anulala si el comprobante ' +
            'existe pero no se va a pagar.',
          totalPagado: factura.totalPagado.toString(),
          pagos: factura._count.pagosFactura,
          movimientos: factura._count.movimientosFactura,
        });
      }

      await prisma.$transaction(async (tx) => {
        // El snapshot va ANTES del delete: después no hay de dónde sacarlo.
        await recordAudit({
          tabla: 'facturas_recibidas',
          registroId: id,
          accion: 'DELETE',
          usuarioId: req.usuario!.id,
          valorAnterior: {
            proveedor: factura.proveedor?.nombre ?? null,
            proveedorId: factura.proveedorId,
            tipoComprobante: factura.tipoComprobante,
            puntoVenta: factura.puntoVenta,
            numero: factura.numero,
            fechaEmision: factura.fechaEmision.toISOString(),
            total: factura.total.toString(),
            estado: factura.estado,
            origen: factura.origen,
            observaciones: factura.observaciones,
            items: factura.items.map((it) => ({
              descripcion: it.descripcion,
              cantidad: it.cantidad.toString(),
              unidad: it.unidad,
              precioUnitario: it.precioUnitario.toString(),
              subtotal: it.subtotal.toString(),
            })),
          },
          valorNuevo: null,
          contexto: { motivo: motivo ?? null, fuente: 'borrado manual desde facturas' },
          tx,
        });
        // Los items cascadean (`onDelete: Cascade`).
        await tx.facturaRecibida.delete({ where: { id } });
      });

      return reply.send({ ok: true, id, borrada: true });
    },
  );

  // ──────────────────────────────────────────────────────────────────────
  //   INSUMOS (catálogo persistente)
  // ──────────────────────────────────────────────────────────────────────

  // GET /admin/insumos-catalogo — lista de insumos con proveedor principal,
  // precio último y todos los proveedores que lo venden (para autocomplete +
  // pestaña "Insumos" del panel admin).
  fastify.get(
    '/admin/insumos-catalogo',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        querystring: z.object({
          q: z.string().optional(),
          proveedorId: z.string().uuid().optional(),
          categoria: z.string().optional(),
          // Sin esto, desactivar un insumo desde la ficha del proveedor lo
          // hacía desaparecer de la lista y no había forma de reactivarlo.
          incluirInactivos: queryBool(),
          limit: z.coerce.number().int().min(1).max(500).default(200),
        }),
      },
    },
    async (req) => {
      const q = req.query as {
        q?: string;
        proveedorId?: string;
        categoria?: string;
        incluirInactivos?: boolean;
        limit: number;
      };
      const insumos = await prisma.insumo.findMany({
        where: {
          ...(q.incluirInactivos ? {} : { activo: true }),
          // Multi-campo: nombre, presentación, observaciones y el nombre del
          // proveedor que lo vende (así "buscar por proveedor" trae sus insumos).
          ...(q.q && {
            OR: [
              { nombre: { contains: q.q, mode: 'insensitive' as const } },
              { presentacion: { contains: q.q, mode: 'insensitive' as const } },
              { observaciones: { contains: q.q, mode: 'insensitive' as const } },
              {
                proveedoresVinculo: {
                  some: {
                    proveedor: { nombre: { contains: q.q, mode: 'insensitive' as const } },
                  },
                },
              },
            ],
          }),
          ...(q.categoria && { categoria: q.categoria as never }),
          ...(q.proveedorId && {
            proveedoresVinculo: { some: { proveedorId: q.proveedorId } },
          }),
        },
        include: {
          proveedorPrincipal: { select: { id: true, nombre: true } },
          proveedoresVinculo: {
            include: {
              proveedor: { select: { id: true, nombre: true, activo: true } },
            },
          },
        },
        orderBy: { nombre: 'asc' },
        take: q.limit,
      });

      const ahora = Date.now();
      return {
        insumos: insumos.map((i) => {
          // Lista de proveedores que lo venden, con precio
          const proveedores = i.proveedoresVinculo
            .filter((v) => v.proveedor.activo)
            .map((v) => ({
              id: v.proveedor.id,
              nombre: v.proveedor.nombre,
              esPrincipal: v.esPrincipal,
              precioUltimo: v.precioUltimo?.toString() ?? null,
              fechaUltimoPrecio: v.fechaUltimoPrecio,
            }))
            .sort((a, b) => {
              // Principal primero, después por precio asc
              if (a.esPrincipal !== b.esPrincipal) return a.esPrincipal ? -1 : 1;
              const pa = a.precioUltimo ? Number(a.precioUltimo) : Infinity;
              const pb = b.precioUltimo ? Number(b.precioUltimo) : Infinity;
              return pa - pb;
            });

          // Precio "vigente" = el del proveedor principal si existe, sino el más bajo
          const vinculoPrincipal =
            proveedores.find((p) => p.esPrincipal) ??
            proveedores.find((p) => p.precioUltimo !== null) ??
            null;
          const precioVigente = vinculoPrincipal?.precioUltimo ?? null;
          const fechaVigente = vinculoPrincipal?.fechaUltimoPrecio ?? null;

          // Días desde último precio (para mostrar "actualizado hace X días")
          let diasDesdePrecio: number | null = null;
          let frescura: 'reciente' | 'medio' | 'viejo' | null = null;
          if (fechaVigente) {
            diasDesdePrecio = Math.floor(
              (ahora - new Date(fechaVigente).getTime()) / (1000 * 60 * 60 * 24),
            );
            if (diasDesdePrecio <= 14) frescura = 'reciente';
            else if (diasDesdePrecio <= 60) frescura = 'medio';
            else frescura = 'viejo';
          }

          return {
            id: i.id,
            nombre: i.nombre,
            activo: i.activo,
            categoria: i.categoria,
            unidadCompra: i.unidadCompra,
            presentacion: i.presentacion,
            // El nombre con el que figura en la hoja `Compras`: es lo que ata
            // el insumo a su fila del Excel. Si está vacío, las cantidades
            // compradas no se le van a poder escribir.
            nombreExcelCompras: i.nombreExcelCompras,
            stockActual: i.stockActual.toString(),
            stockMinimo: i.stockMinimo?.toString() ?? null,
            proveedorPrincipal: i.proveedorPrincipal,
            proveedores,
            precioVigente,
            fechaVigente,
            diasDesdePrecio,
            frescura,
          };
        }),
      };
    },
  );

  // POST /admin/insumos-catalogo — crear insumo nuevo.
  fastify.post(
    '/admin/insumos-catalogo',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          nombre: z.string().min(1).max(160),
          categoria: z.enum([
            'VERDULERIA',
            'LACTEOS',
            'CARNES',
            'POLLO',
            'HUEVOS',
            'HARINAS',
            'CONDIMENTOS',
            'ENVASES',
            'LIMPIEZA',
            'BEBIDAS',
            'SIN_TACC',
            'POSTRES',
            'OTROS',
          ]),
          unidadCompra: z.enum([
            'KG',
            'GRAMOS',
            'UNIDAD',
            'LITRO',
            'CAJA',
            'BOLSA',
            'PAQUETE',
            'DOCENA',
            'OTRO',
          ]),
          presentacion: z.string().max(160).optional(),
          proveedorPrincipalId: z.string().uuid().optional(),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        nombre: string;
        categoria: string;
        unidadCompra: string;
        presentacion?: string;
        proveedorPrincipalId?: string;
      };

      // Evitar duplicados case-insensitive
      const existing = await prisma.insumo.findFirst({
        where: { nombre: { equals: body.nombre, mode: 'insensitive' } },
      });
      if (existing) {
        return reply.code(409).send({
          error: `Ya existe un insumo con ese nombre: "${existing.nombre}"`,
          insumo: existing,
        });
      }

      const created = await prisma.insumo.create({
        data: {
          nombre: body.nombre,
          categoria: body.categoria as never,
          unidadCompra: body.unidadCompra as never,
          presentacion: body.presentacion ?? null,
          proveedorPrincipalId: body.proveedorPrincipalId ?? null,
        },
      });
      await recordAudit({
        tabla: 'insumos',
        registroId: created.id,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: { nombre: created.nombre, categoria: created.categoria },
      });
      return reply.code(201).send(created);
    },
  );

  // ──────────────────────────────────────────────────────────────────────
  //   REPORTE DE COMPRAS POR PROVEEDOR (evolución de precios + cantidades)
  // ──────────────────────────────────────────────────────────────────────

  // GET /admin/proveedores/:id/compras
  fastify.get(
    '/admin/proveedores/:id/compras',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({
          periodo: z.enum(['semana', 'mes', 'trimestre', 'anio', 'todo']).default('mes'),
        }),
      },
    },
    async (req, reply) => {
      const params = req.params as { id: string };
      const q = req.query as { periodo: 'semana' | 'mes' | 'trimestre' | 'anio' | 'todo' };

      const proveedor = await prisma.proveedor.findUnique({ where: { id: params.id } });
      if (!proveedor) return reply.code(404).send({ error: 'Proveedor no encontrado' });

      const ahora = new Date();
      const desde = new Date(ahora);
      switch (q.periodo) {
        case 'semana':
          desde.setDate(desde.getDate() - 7);
          break;
        case 'mes':
          desde.setMonth(desde.getMonth() - 1);
          break;
        case 'trimestre':
          desde.setMonth(desde.getMonth() - 3);
          break;
        case 'anio':
          desde.setFullYear(desde.getFullYear() - 1);
          break;
        case 'todo':
          desde.setFullYear(2000);
          break;
      }

      // Items de facturas del proveedor en el período
      const items = await prisma.facturaItemRecibida.findMany({
        where: {
          factura: {
            proveedorId: params.id,
            fechaEmision: { gte: desde },
          },
        },
        include: {
          factura: { select: { fechaEmision: true, numero: true } },
          insumo: { select: { id: true, nombre: true, categoria: true, unidadCompra: true } },
        },
        orderBy: { factura: { fechaEmision: 'asc' } },
      });

      // Agrupar por insumo (o por descripcion cuando no hay insumoId)
      const byKey = new Map<
        string,
        {
          insumoId: string | null;
          nombre: string;
          categoria: string | null;
          unidad: string;
          totalCantidad: number;
          totalGastado: number;
          ocurrencias: number;
          precioMin: number;
          precioMax: number;
          precioPrimera: { fecha: Date; precio: number } | null;
          precioUltima: { fecha: Date; precio: number } | null;
          historico: Array<{ fecha: Date; precio: number; cantidad: number; numero: string }>;
        }
      >();

      for (const it of items) {
        const key = it.insumoId ?? `desc:${it.descripcion.toLowerCase().trim()}`;
        const cur = byKey.get(key) ?? {
          insumoId: it.insumoId,
          nombre: it.insumo?.nombre ?? it.descripcion,
          categoria: it.insumo?.categoria ?? null,
          unidad: it.unidad,
          totalCantidad: 0,
          totalGastado: 0,
          ocurrencias: 0,
          precioMin: Number.POSITIVE_INFINITY,
          precioMax: 0,
          precioPrimera: null,
          precioUltima: null,
          historico: [],
        };
        const precio = Number(it.precioUnitario);
        const cant = Number(it.cantidad);
        cur.totalCantidad += cant;
        cur.totalGastado += Number(it.subtotal);
        cur.ocurrencias += 1;
        cur.precioMin = Math.min(cur.precioMin, precio);
        cur.precioMax = Math.max(cur.precioMax, precio);
        const fechaEmision = it.factura.fechaEmision;
        if (!cur.precioPrimera || fechaEmision < cur.precioPrimera.fecha) {
          cur.precioPrimera = { fecha: fechaEmision, precio };
        }
        if (!cur.precioUltima || fechaEmision > cur.precioUltima.fecha) {
          cur.precioUltima = { fecha: fechaEmision, precio };
        }
        cur.historico.push({
          fecha: fechaEmision,
          precio,
          cantidad: cant,
          numero: it.factura.numero,
        });
        byKey.set(key, cur);
      }

      const compras = Array.from(byKey.values()).map((c) => {
        const aumentoPct =
          c.precioPrimera && c.precioPrimera.precio > 0
            ? ((c.precioUltima!.precio - c.precioPrimera.precio) / c.precioPrimera.precio) * 100
            : 0;
        return {
          insumoId: c.insumoId,
          nombre: c.nombre,
          categoria: c.categoria,
          unidad: c.unidad,
          totalCantidad: c.totalCantidad.toFixed(3),
          totalGastado: c.totalGastado.toFixed(2),
          ocurrencias: c.ocurrencias,
          precioMin: c.precioMin === Number.POSITIVE_INFINITY ? 0 : c.precioMin,
          precioMax: c.precioMax,
          precioActual: c.precioUltima?.precio ?? 0,
          aumentoPct: Number(aumentoPct.toFixed(2)),
          historico: c.historico
            .sort((a, b) => a.fecha.getTime() - b.fecha.getTime())
            .map((h) => ({
              fecha: h.fecha,
              precio: h.precio.toFixed(4),
              cantidad: h.cantidad.toFixed(3),
              numero: h.numero,
            })),
        };
      });

      // Ordenar: primero los que más aumentaron, después por gasto total
      compras.sort((a, b) => {
        if (Math.abs(a.aumentoPct - b.aumentoPct) > 1) return b.aumentoPct - a.aumentoPct;
        return Number(b.totalGastado) - Number(a.totalGastado);
      });

      const totalGastadoPeriodo = compras.reduce((acc, c) => acc + Number(c.totalGastado), 0);

      return {
        proveedor: { id: proveedor.id, nombre: proveedor.nombre },
        periodo: q.periodo,
        desde,
        hasta: ahora,
        compras,
        totalGastadoPeriodo: totalGastadoPeriodo.toFixed(2),
        cantidadInsumos: compras.length,
        cantidadFacturas: new Set(items.map((i) => i.factura.numero)).size,
      };
    },
  );

  // ──────────────────────────────────────────────────────────────────────
  //   PAGO MULTI-CUENTA (SPEC §5.6 / Wireframe 08)
  // ──────────────────────────────────────────────────────────────────────

  // POST /admin/pagos-multicuenta
  // Crea un Movimiento (egreso), N Pagos (uno por cuenta), y N×M PagoFactura.
  fastify.post(
    '/admin/pagos-multicuenta',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          proveedorId: z.string().uuid(),
          // Facturas a cancelar (parcial o total) con monto a aplicar a cada una.
          facturas: z
            .array(
              z.object({
                facturaId: z.string().uuid(),
                montoAplicar: z.string().regex(/^\d+(\.\d{1,2})?$/),
              }),
            )
            .min(1),
          // Cuentas con monto y método (uno o varios)
          pagos: z
            .array(
              z.object({
                cuentaId: z.string().uuid(),
                metodo: z.enum([
                  'EFECTIVO',
                  'TRANSFERENCIA',
                  'DEPOSITO',
                  'CHEQUE',
                  'MERCADOPAGO_QR',
                  'OTRO',
                ]),
                monto: z.string().regex(/^\d+(\.\d{1,2})?$/),
                numeroReferencia: z.string().max(80).optional(),
              }),
            )
            .min(1),
          // Distribución opcional. Si no se manda, se hace FIFO automático.
          distribucion: z
            .array(
              z.object({
                pagoIdx: z.number().int().min(0),
                facturaId: z.string().uuid(),
                montoAplicado: z.string().regex(/^\d+(\.\d{1,2})?$/),
              }),
            )
            .optional(),
          observaciones: z.string().max(500).optional(),
          fechaPago: z.string().datetime().optional(),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        proveedorId: string;
        facturas: Array<{ facturaId: string; montoAplicar: string }>;
        pagos: Array<{
          cuentaId: string;
          metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'DEPOSITO' | 'CHEQUE' | 'MERCADOPAGO_QR' | 'OTRO';
          monto: string;
          numeroReferencia?: string;
        }>;
        distribucion?: Array<{ pagoIdx: number; facturaId: string; montoAplicado: string }>;
        observaciones?: string;
        fechaPago?: string;
      };

      const fecha = body.fechaPago ? new Date(body.fechaPago) : new Date();

      // Validar sumas
      const totalAplicar = body.facturas.reduce((acc, f) => acc + Number(f.montoAplicar), 0);
      const totalPagos = body.pagos.reduce((acc, p) => acc + Number(p.monto), 0);
      if (Math.abs(totalAplicar - totalPagos) > 0.01) {
        return reply.code(400).send({
          error: `La suma de pagos (${totalPagos.toFixed(2)}) no coincide con la suma de montos a aplicar a facturas (${totalAplicar.toFixed(2)})`,
        });
      }

      // Cargar facturas para validar saldos
      const facturasDb = await prisma.facturaRecibida.findMany({
        where: { id: { in: body.facturas.map((f) => f.facturaId) } },
      });
      if (facturasDb.length !== body.facturas.length) {
        return reply.code(400).send({ error: 'Alguna factura no existe' });
      }
      for (const f of body.facturas) {
        const dbF = facturasDb.find((d) => d.id === f.facturaId);
        if (!dbF) continue;
        if (esNotaCredito(dbF.tipoComprobante)) {
          return reply.code(400).send({
            error: `El comprobante ${dbF.numero} es una nota de crédito: no se paga, ya descuenta sola del saldo del proveedor.`,
          });
        }
        const saldoActual = calcSaldoFactura(dbF);
        if (Number(f.montoAplicar) > saldoActual + 0.01) {
          return reply.code(400).send({
            error: `Factura ${dbF.numero}: monto a aplicar (${f.montoAplicar}) supera el saldo (${saldoActual.toFixed(2)})`,
          });
        }
        if (dbF.proveedorId !== body.proveedorId) {
          return reply.code(400).send({
            error: `Factura ${dbF.numero} pertenece a otro proveedor`,
          });
        }
      }

      // Construir distribución (manual o FIFO automático)
      type Distrib = { pagoIdx: number; facturaId: string; montoAplicado: number };
      let distribucion: Distrib[];
      if (body.distribucion) {
        distribucion = body.distribucion.map((d) => ({
          pagoIdx: d.pagoIdx,
          facturaId: d.facturaId,
          montoAplicado: Number(d.montoAplicado),
        }));
        // Validar consistencia con facturas y pagos
        for (const f of body.facturas) {
          const sum = distribucion
            .filter((d) => d.facturaId === f.facturaId)
            .reduce((acc, d) => acc + d.montoAplicado, 0);
          if (Math.abs(sum - Number(f.montoAplicar)) > 0.01) {
            return reply.code(400).send({
              error: `La distribución para la factura ${f.facturaId} no suma ${f.montoAplicar}`,
            });
          }
        }
        for (let i = 0; i < body.pagos.length; i++) {
          const p = body.pagos[i];
          if (!p) continue;
          const sum = distribucion
            .filter((d) => d.pagoIdx === i)
            .reduce((acc, d) => acc + d.montoAplicado, 0);
          if (Math.abs(sum - Number(p.monto)) > 0.01) {
            return reply.code(400).send({
              error: `La distribución del pago #${i + 1} no suma ${p.monto}`,
            });
          }
        }
      } else {
        // FIFO: cubrir cada factura en orden con los pagos en orden
        distribucion = [];
        const pagosRest = body.pagos.map((p) => Number(p.monto));
        let pagoIdx = 0;
        for (const f of body.facturas) {
          let restFactura = Number(f.montoAplicar);
          while (restFactura > 0.01 && pagoIdx < pagosRest.length) {
            const restPago = pagosRest[pagoIdx];
            if (restPago === undefined) {
              pagoIdx++;
              continue;
            }
            if (restPago <= 0) {
              pagoIdx++;
              continue;
            }
            const monto = Math.min(restFactura, restPago);
            distribucion.push({
              pagoIdx,
              facturaId: f.facturaId,
              montoAplicado: Number(monto.toFixed(2)),
            });
            restFactura -= monto;
            pagosRest[pagoIdx] = Number((restPago - monto).toFixed(2));
            if (pagosRest[pagoIdx]! <= 0.01) pagoIdx++;
          }
        }
      }

      // Categoría "Insumos (compras a proveedores)"
      const categoria = await prisma.categoriaMovimiento.findUnique({
        where: { nombre: 'Insumos (compras a proveedores)' },
      });
      if (!categoria) {
        return reply.code(500).send({ error: 'Categoría "Insumos" no existe en el sistema' });
      }

      // Resolver/crear sesión actual para que el movimiento cuente en el
      // cierre del turno. Sin esto, el pago a proveedor queda con
      // sesion_caja_id=NULL y la encargada no lo ve al cerrar caja
      // (aunque sí en /admin/movimientos por fecha). Mismo patrón que
      // el fix de alpha.19 para POST /admin/movimientos.
      let sesion;
      try {
        sesion = await getOrCreateSesionActual(req.usuario!.id);
      } catch (e) {
        if (e instanceof FueraDeHorarioError) {
          return reply.code(423).send({
            error: 'Fuera del horario de atención configurado',
            codigo: 'FUERA_DE_HORARIO',
            resolucion: e.resolucion,
          });
        }
        throw e;
      }

      // Transacción: crear movimiento, pagos, pagosFactura, actualizar facturas y saldos
      const result = await prisma.$transaction(async (tx) => {
        // 1+2. UN EGRESO por cada cuenta/pago, cada uno con su cuentaOrigenId Y
        //   sesionCajaId. Antes era UN movimiento con cuentaOrigenId=null cuando
        //   el pago era multicuenta → la reconciliación de caja (que filtra por
        //   movimiento+cuenta) NO veía el efectivo y el cierre cerraba mal.
        //   Ahora cada flujo de plata es su propio movimiento: el efectivo desde
        //   "Caja física" cuenta, y la transferencia/banco no toca la caja.
        const lineasMov: Array<{
          mov: { id: string };
          pago: { id: string };
          idx: number;
        }> = [];
        for (const [idx, p] of body.pagos.entries()) {
          const mov = await tx.movimiento.create({
            data: {
              tipo: 'EGRESO',
              monto: p.monto,
              categoriaId: categoria.id,
              entidadId: body.proveedorId,
              cuentaOrigenId: p.cuentaId,
              fechaComputo: fecha,
              observacion: body.observaciones ?? null,
              estado: EstadoMovimiento.CONFIRMADO,
              usuarioId: req.usuario!.id,
              sesionCajaId: sesion.id,
            },
          });
          const pago = await tx.pago.create({
            data: {
              movimientoId: mov.id,
              metodo: p.metodo,
              cuentaId: p.cuentaId,
              monto: p.monto,
              numeroReferencia: p.numeroReferencia ?? null,
              estado: EstadoPago.CONFIRMADO,
              fecha,
            },
          });
          await tx.cuenta.update({
            where: { id: p.cuentaId },
            data: { saldoActual: { decrement: Number(p.monto) } },
          });
          lineasMov.push({ mov, pago, idx });
        }

        // 3. PagoFactura (N×M): cada pago liga a su(s) factura(s) según la distribución.
        for (const d of distribucion) {
          const lm = lineasMov.find((x) => x.idx === d.pagoIdx);
          if (!lm) continue;
          await tx.pagoFactura.create({
            data: {
              pagoId: lm.pago.id,
              facturaId: d.facturaId,
              movimientoId: lm.mov.id,
              montoAplicado: d.montoAplicado.toFixed(2),
            },
          });
        }

        // 4. Actualizar totalPagado y estado de cada factura
        for (const f of body.facturas) {
          const dbF = facturasDb.find((d) => d.id === f.facturaId);
          if (!dbF) continue;
          const totalPagadoNuevo = Number(dbF.totalPagado) + Number(f.montoAplicar);
          const saldoNuevo = Number(dbF.total) - totalPagadoNuevo;
          const nuevoEstado: EstadoFacturaRecibida =
            saldoNuevo <= 0.01
              ? EstadoFacturaRecibida.PAGADA
              : EstadoFacturaRecibida.PAGADA_PARCIAL;
          await tx.facturaRecibida.update({
            where: { id: f.facturaId },
            data: {
              totalPagado: totalPagadoNuevo.toFixed(2),
              estado: nuevoEstado,
              pagadaAt: nuevoEstado === EstadoFacturaRecibida.PAGADA ? new Date() : null,
            },
          });
        }

        // 5. MovimientoFactura: un vínculo por cada par (movimiento, factura) pagado.
        const pares = new Set<string>();
        for (const d of distribucion) {
          const lm = lineasMov.find((x) => x.idx === d.pagoIdx);
          if (!lm) continue;
          const key = `${lm.mov.id}|${d.facturaId}`;
          if (pares.has(key)) continue;
          pares.add(key);
          await tx.movimientoFactura.create({
            data: { movimientoId: lm.mov.id, facturaId: d.facturaId },
          });
        }

        // 6. Actualizar última actividad del proveedor
        await tx.proveedor.update({
          where: { id: body.proveedorId },
          data: { ultimoMovimientoAt: fecha },
        });

        return { movs: lineasMov.map((x) => x.mov), pagos: lineasMov.map((x) => x.pago) };
      });

      for (const mov of result.movs) {
        await recordAudit({
          tabla: 'movimientos',
          registroId: mov.id,
          accion: 'INSERT',
          usuarioId: req.usuario!.id,
          valorNuevo: {
            tipo: 'EGRESO',
            proveedorId: body.proveedorId,
            facturasCount: body.facturas.length,
            pagosCount: body.pagos.length,
          },
        });
      }

      return reply.code(201).send({
        movimientoId: result.movs[0]?.id, // compat con clientes que esperaban 1
        movimientoIds: result.movs.map((m) => m.id),
        pagosIds: result.pagos.map((p) => p.id),
        total: totalPagos.toFixed(2),
      });
    },
  );

  // POST /admin/pagos-a-cuenta — pago "a cuenta corriente" sin asociar a una
  // factura específica. Útil cuando el dueño paga, ej, $1.2M de un saldo total
  // adeudado de $2.5M sin que ese monto coincida con ninguna factura.
  fastify.post(
    '/admin/pagos-a-cuenta',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          proveedorId: z.string().uuid(),
          pagos: z
            .array(
              z.object({
                cuentaId: z.string().uuid(),
                metodo: z.enum([
                  'EFECTIVO',
                  'TRANSFERENCIA',
                  'DEPOSITO',
                  'CHEQUE',
                  'MERCADOPAGO_QR',
                  'OTRO',
                ]),
                monto: z.string().regex(/^\d+(\.\d{1,2})?$/),
                numeroReferencia: z.string().max(80).optional(),
              }),
            )
            .min(1),
          // Contra qué facturas va este pago. Opcional a propósito: sin
          // selección esto sigue siendo un pago "a cuenta" y no toca ninguna
          // factura (con varias abiertas, el sistema no sabe cuál se pagó).
          // Con selección, cada factura recibe lo que se le haya fijado, y las
          // que no tengan monto propio se llenan de la más vieja a la más
          // nueva — así las viejas quedan PAGADA y como mucho la última queda
          // PAGADA_PARCIAL.
          facturas: z
            .array(
              z.object({
                facturaId: z.string().uuid(),
                monto: z
                  .string()
                  .regex(/^\d+(\.\d{1,2})?$/)
                  .optional(),
              }),
            )
            .optional(),
          observaciones: z.string().max(500).optional(),
          fechaPago: z.string().datetime().optional(),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        proveedorId: string;
        facturas?: Array<{ facturaId: string; monto?: string }>;
        pagos: Array<{
          cuentaId: string;
          metodo:
            | 'EFECTIVO'
            | 'TRANSFERENCIA'
            | 'DEPOSITO'
            | 'CHEQUE'
            | 'MERCADOPAGO_QR'
            | 'OTRO';
          monto: string;
          numeroReferencia?: string;
        }>;
        observaciones?: string;
        fechaPago?: string;
      };

      const fecha = body.fechaPago ? new Date(body.fechaPago) : new Date();
      const totalPagos = body.pagos.reduce((acc, p) => acc + Number(p.monto), 0);
      if (totalPagos <= 0) {
        return reply.code(400).send({ error: 'El total a pagar debe ser mayor a 0' });
      }

      const proveedor = await prisma.proveedor.findUnique({
        where: { id: body.proveedorId },
      });
      if (!proveedor) return reply.code(404).send({ error: 'Proveedor no encontrado' });

      const categoria = await prisma.categoriaMovimiento.findUnique({
        where: { nombre: 'Insumos (compras a proveedores)' },
      });
      if (!categoria) {
        return reply.code(500).send({ error: 'Categoría "Insumos" no existe en el sistema' });
      }

      const observacionFinal =
        body.observaciones ??
        `Pago a cuenta corriente · ${proveedor.nombre} (sin factura específica)`;

      // Resolver/crear sesión actual — mismo patrón que pagos-multicuenta.
      // Sin esto el pago queda fuera del cierre de caja.
      let sesion;
      try {
        sesion = await getOrCreateSesionActual(req.usuario!.id);
      } catch (e) {
        if (e instanceof FueraDeHorarioError) {
          return reply.code(423).send({
            error: 'Fuera del horario de atención configurado',
            codigo: 'FUERA_DE_HORARIO',
            resolucion: e.resolucion,
          });
        }
        throw e;
      }

      const result = await prisma.$transaction(async (tx) => {
        // Un EGRESO por cada cuenta/pago (cuentaOrigenId + sesionCajaId) para que
        // el efectivo desde Caja física cuente en el cierre. Antes: un movimiento
        // con cuentaOrigenId=null en multicuenta → la caja no lo veía.
        const lineasMov: Array<{ mov: { id: string }; pago: { id: string } }> = [];
        for (const p of body.pagos) {
          const mov = await tx.movimiento.create({
            data: {
              tipo: 'EGRESO',
              monto: p.monto,
              categoriaId: categoria.id,
              entidadId: body.proveedorId,
              cuentaOrigenId: p.cuentaId,
              fechaComputo: fecha,
              observacion: observacionFinal,
              estado: EstadoMovimiento.CONFIRMADO,
              usuarioId: req.usuario!.id,
              sesionCajaId: sesion.id,
            },
          });
          const pago = await tx.pago.create({
            data: {
              movimientoId: mov.id,
              metodo: p.metodo,
              cuentaId: p.cuentaId,
              monto: p.monto,
              numeroReferencia: p.numeroReferencia ?? null,
              estado: EstadoPago.CONFIRMADO,
              fecha,
            },
          });
          await tx.cuenta.update({
            where: { id: p.cuentaId },
            data: { saldoActual: { decrement: Number(p.monto) } },
          });
          lineasMov.push({ mov, pago });
        }

        // Las facturas elegidas se saldan acá. Dentro de la transacción y
        // leyendo pendientes con `tx`: entre el plan y la escritura no puede
        // colarse otro pago contra las mismas facturas.
        //
        // Sin selección no se toca ninguna: sigue siendo un pago a cuenta, que
        // baja el total adeudado del proveedor sin adivinar cuál factura se
        // pagó. Ése era el agujero — la encargada cargaba el egreso acá y las
        // facturas quedaban impagas para siempre.
        let imputacion: ReturnType<typeof planificarImputacion> | null = null;
        let autoImputada: { facturaId: string; numero: string | null } | null = null;
        let elegidas = body.facturas;
        if (!elegidas?.length) {
          // Sin tildar nada, pero el monto es EXACTAMENTE el saldo de una
          // factura abierta: es esa. Se tilda sola para que no quede "pagada
          // pero pendiente" (caso Alimentos Roca, 783.259). Si no coincide
          // con ninguna, sigue siendo un pago a cuenta como antes.
          const pendientes = await facturasPendientesDe(tx, body.proveedorId);
          const f = facturaQueCoincide(pendientes, totalPagos);
          if (f) {
            elegidas = [{ facturaId: f.id }];
            autoImputada = { facturaId: f.id, numero: f.puntoVenta ? `${f.puntoVenta}-${f.numero}` : f.numero };
            // La observación por defecto decía "sin factura específica": ya no es así.
            if (!body.observaciones) {
              await tx.movimiento.updateMany({
                where: { id: { in: lineasMov.map((x) => x.mov.id) } },
                data: { observacion: `Pago factura ${autoImputada.numero} · ${proveedor.nombre}` },
              });
            }
          }
        }
        if (elegidas?.length) {
          const pendientes = await facturasPendientesDe(tx, body.proveedorId);
          imputacion = planificarImputacion(pendientes, totalPagos, elegidas);
          await aplicarImputacionRepartida(tx, {
            asignaciones: imputacion.asignaciones,
            facturas: pendientes,
            lineas: lineasMov.map((x, k) => ({
              movimientoId: x.mov.id,
              pagoId: x.pago.id,
              monto: Number(body.pagos[k]!.monto),
            })),
            fecha,
          });
        }

        await tx.proveedor.update({
          where: { id: body.proveedorId },
          data: { ultimoMovimientoAt: fecha },
        });

        return {
          movs: lineasMov.map((x) => x.mov),
          pagos: lineasMov.map((x) => x.pago),
          imputacion,
          autoImputada,
        };
      });

      for (const mov of result.movs) {
        await recordAudit({
          tabla: 'movimientos',
          registroId: mov.id,
          accion: 'INSERT',
          usuarioId: req.usuario!.id,
          valorNuevo: {
            tipo: 'EGRESO',
            subtipo: 'pago_a_cuenta',
            proveedorId: body.proveedorId,
            ...(result.autoImputada && { facturaAutoImputada: result.autoImputada }),
          },
        });
      }

      return reply.code(201).send({
        movimientoId: result.movs[0]?.id,
        movimientoIds: result.movs.map((m) => m.id),
        pagosIds: result.pagos.map((p) => p.id),
        total: totalPagos.toFixed(2),
        observacion: observacionFinal,
        // Para que la pantalla pueda decir "se saldaron 2 facturas, sobraron
        // $500 a cuenta" en vez de dejar a la encargada adivinando si el pago
        // llegó a donde ella quería.
        imputacion: result.imputacion
          ? {
              facturas: result.imputacion.asignaciones.map((a) => ({
                facturaId: a.facturaId,
                montoAplicado: a.montoAplicado.toFixed(2),
              })),
              excedente: result.imputacion.excedente.toFixed(2),
              autoImputada: result.autoImputada,
            }
          : null,
      });
    },
  );

  // GET /admin/proveedores/:id/facturas-pendientes — las facturas que todavía
  // deben plata, de la más vieja a la más nueva.
  //
  // Alimenta el selector de "Aportes y egresos": al cargar un egreso a un
  // proveedor, la encargada elige contra qué facturas va ese pago y cuánto a
  // cada una. Sin esto sólo se podía pagar "en general" y las facturas
  // quedaban impagas para siempre.
  fastify.get(
    '/admin/proveedores/:id/facturas-pendientes',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const [facturas, notasCredito] = await Promise.all([
        facturasPendientesDe(prisma, id),
        prisma.facturaRecibida.findMany({
          where: { proveedorId: id, tipoComprobante: 'NOTA_CREDITO', estado: { in: ['PENDIENTE_PAGO', 'PAGADA_PARCIAL'] } },
          select: { total: true, totalPagado: true, tipoComprobante: true },
        }),
      ]);
      const aFavor = notasCredito.reduce((acc, n) => acc - calcSaldoFactura(n), 0);
      return {
        facturas: facturas
          .map((f) => ({
            id: f.id,
            numero: f.puntoVenta ? `${f.puntoVenta}-${f.numero}` : f.numero,
            tipoComprobante: f.tipoComprobante,
            fechaEmision: f.fechaEmision,
            fechaVencimiento: f.fechaVencimiento,
            total: f.total.toFixed(2),
            totalPagado: f.totalPagado.toFixed(2),
            saldo: calcSaldoFactura(f).toFixed(2),
            estado: f.estado,
          }))
          // Una factura con saldo 0 sigue en PAGADA_PARCIAL hasta que alguien
          // la cierre; no tiene sentido ofrecerla para imputar.
          .filter((f) => Number(f.saldo) > 0.01),
        // El mismo saldo que la lista y la ficha (services/saldo-proveedores.ts).
        totalAdeudado: ((await saldosProveedores([id])).get(id)?.saldo ?? 0).toFixed(2),
        /** Lo que suman las notas de crédito del proveedor (en positivo). */
        notasCreditoAFavor: aFavor.toFixed(2),
      };
    },
  );

  // POST /admin/egreso-a-proveedor — flujo simplificado para la cajera/encargada:
  // un egreso simple (1 cuenta, 1 método) que automáticamente alloca FIFO contra
  // las facturas pendientes del proveedor para que su saldoAdeudado se actualice.
  // Si el monto excede el total adeudado en facturas, el excedente queda como
  // "saldo a favor" (egreso registrado sin asociar factura, observable en histórico).
  fastify.post(
    '/admin/egreso-a-proveedor',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          proveedorId: z.string().uuid(),
          monto: z.string().regex(/^\d+(\.\d{1,2})?$/),
          cuentaId: z.string().uuid(),
          metodo: z.enum([
            'EFECTIVO',
            'TRANSFERENCIA',
            'DEPOSITO',
            'CHEQUE',
            'MERCADOPAGO_QR',
            'OTRO',
          ]),
          numeroReferencia: z.string().max(80).optional(),
          observaciones: z.string().max(500).optional(),
          fechaPago: z.string().datetime().optional(),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        proveedorId: string;
        monto: string;
        cuentaId: string;
        metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'DEPOSITO' | 'CHEQUE' | 'MERCADOPAGO_QR' | 'OTRO';
        numeroReferencia?: string;
        observaciones?: string;
        fechaPago?: string;
      };

      const fecha = body.fechaPago ? new Date(body.fechaPago) : new Date();
      const montoTotal = Number(body.monto);
      if (montoTotal <= 0) return reply.code(400).send({ error: 'El monto debe ser mayor a 0' });

      const proveedor = await prisma.proveedor.findUnique({ where: { id: body.proveedorId } });
      if (!proveedor) return reply.code(404).send({ error: 'Proveedor no encontrado' });

      const cuenta = await prisma.cuenta.findUnique({ where: { id: body.cuentaId } });
      if (!cuenta) return reply.code(404).send({ error: 'Cuenta no encontrada' });

      const categoria = await prisma.categoriaMovimiento.findUnique({
        where: { nombre: 'Insumos (compras a proveedores)' },
      });
      if (!categoria) {
        return reply.code(500).send({ error: 'Categoría "Insumos" no existe en el sistema' });
      }

      // Facturas pendientes del proveedor, de la más vieja a la más nueva, y el
      // reparto FIFO del monto contra ellas. Mismo servicio que usa el egreso
      // cargado desde "Aportes y egresos": dos caminos que imputaran por su
      // cuenta terminarían imputando distinto.
      const facturasPendientes = await facturasPendientesDe(prisma, body.proveedorId);
      const { asignaciones, excedente } = planificarImputacion(facturasPendientes, montoTotal);

      const observacionFinal =
        body.observaciones ??
        (asignaciones.length === 0
          ? `Pago a cuenta · ${proveedor.nombre} (sin facturas pendientes)`
          : `Pago a ${proveedor.nombre}` +
            (excedente > 0.01 ? ` · excedente $${excedente.toFixed(2)} a saldo a favor` : ''));

      // Resolver/crear sesión actual — mismo patrón que pagos-multicuenta.
      // Sin esto el egreso queda fuera del cierre de caja.
      let sesion;
      try {
        sesion = await getOrCreateSesionActual(req.usuario!.id);
      } catch (e) {
        if (e instanceof FueraDeHorarioError) {
          return reply.code(423).send({
            error: 'Fuera del horario de atención configurado',
            codigo: 'FUERA_DE_HORARIO',
            resolucion: e.resolucion,
          });
        }
        throw e;
      }

      const result = await prisma.$transaction(async (tx) => {
        // 1. Movimiento (egreso)
        const movimiento = await tx.movimiento.create({
          data: {
            tipo: 'EGRESO',
            monto: montoTotal.toFixed(2),
            categoriaId: categoria.id,
            entidadId: body.proveedorId,
            cuentaOrigenId: body.cuentaId,
            fechaComputo: fecha,
            observacion: observacionFinal,
            estado: EstadoMovimiento.CONFIRMADO,
            usuarioId: req.usuario!.id,
            sesionCajaId: sesion.id,
          },
        });

        // 2. Pago (uno solo)
        const pago = await tx.pago.create({
          data: {
            movimientoId: movimiento.id,
            metodo: body.metodo,
            cuentaId: body.cuentaId,
            monto: montoTotal.toFixed(2),
            numeroReferencia: body.numeroReferencia ?? null,
            estado: EstadoPago.CONFIRMADO,
            fecha,
          },
        });

        // 3. Decrementar saldo de la cuenta
        await tx.cuenta.update({
          where: { id: body.cuentaId },
          data: { saldoActual: { decrement: montoTotal } },
        });

        // 4. PagoFactura + actualizar facturas (sólo si hubo asignaciones)
        await aplicarImputacion(tx, {
          asignaciones,
          facturas: facturasPendientes,
          movimientoId: movimiento.id,
          pagoId: pago.id,
          fecha,
        });

        // 5. Última actividad del proveedor
        await tx.proveedor.update({
          where: { id: body.proveedorId },
          data: { ultimoMovimientoAt: fecha },
        });

        return { movimiento, pago };
      });

      await recordAudit({
        tabla: 'movimientos',
        registroId: result.movimiento.id,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: {
          tipo: 'EGRESO',
          subtipo: 'egreso-a-proveedor-fifo',
          monto: montoTotal.toFixed(2),
          proveedorId: body.proveedorId,
          facturasAlocadas: asignaciones.length,
          excedente: excedente.toFixed(2),
        },
      });

      return reply.code(201).send({
        movimientoId: result.movimiento.id,
        pagoId: result.pago.id,
        total: montoTotal.toFixed(2),
        facturasAlocadas: asignaciones.map((a) => ({
          facturaId: a.facturaId,
          montoAplicado: a.montoAplicado.toFixed(2),
        })),
        excedente: excedente.toFixed(2),
        observacion: observacionFinal,
      });
    },
  );

  // ══════════════════════════════════════════════════════════════════════
  //   EXCEL "Proveedores 2026.xlsx" — hoja Deudas
  // ══════════════════════════════════════════════════════════════════════

  // Diagnóstico de dónde salen los Excels.
  //
  // Existe por un motivo concreto: los archivos hay que COMPARTIRLOS con la
  // cuenta de servicio, y esa cuenta es un mail largo que nadie tiene a mano.
  // Sin este endpoint, "Drive dice que no encuentra el archivo" se debuggea a
  // ciegas; con él se ve el mail para pegar en "Compartir" y qué archivos
  // están efectivamente al alcance.
  fastify.get(
    '/admin/excel/origen',
    { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) },
    async () => {
      const origen = origenExcel();
      const problema = configuracionIncompleta();
      const nombres = ['Proveedores 2026.xlsx', 'CASHFLOW 2026.xlsx', 'Lista de Precios.xlsx'];
      const archivos: Array<{ nombre: string; encontrado: boolean; detalle: string | null }> = [];
      for (const nombre of nombres) {
        try {
          const ref = await ubicar(nombre);
          archivos.push({
            nombre,
            encontrado: ref !== null,
            detalle:
              ref === null
                ? null
                : ref.origen === 'drive'
                  ? ref.archivo.esHojaGoogle
                    ? 'hoja nativa de Google (sólo lectura)'
                    : 'xlsx en Drive'
                  : ref.ruta,
          });
        } catch (e) {
          archivos.push({
            nombre,
            encontrado: false,
            detalle: e instanceof Error ? e.message : 'error',
          });
        }
      }
      return {
        origen,
        problema,
        cuentaDeServicio: driveCuenta(),
        carpetaId: process.env.GOOGLE_DRIVE_FOLDER_ID ?? null,
        archivos,
      };
    },
  );

  // Las filas del Excel + las semanas que tiene el archivo. Es lo que la
  // pantalla de mapeo necesita para ofrecer las etiquetas reales en vez de
  // hacer que alguien las tipee (y las tipee mal).
  fastify.get(
    '/admin/excel-proveedores/estructura',
    { preHandler: fastify.requireAuth([RolUsuario.ADMIN]) },
    async (_req, reply) => {
      try {
        const est = await leerEtiquetasDelExcel();
        const mapeos = await prisma.mapeoExcelProveedor.findMany({
          include: { proveedor: { select: { id: true, nombre: true } } },
        });
        // Sugerencia de mapeo para las filas que todavía no tienen ninguno.
        // Sugerencia, no decisión: la confirma un humano. Mezclar la cuenta
        // corriente de dos proveedores se descubre tarde y se limpia a mano.
        const proveedores = await prisma.proveedor.findMany({
          where: { activo: true },
          select: { id: true, nombre: true, razonSocial: true },
        });
        const conMapeo = new Set(mapeos.map((m) => m.etiquetaExcel));
        const sugerencias = est.etiquetas
          .filter((e) => !conMapeo.has(e))
          .map((e) => ({ etiqueta: e, sugerido: buscarProveedorParecido(e, proveedores) }))
          .filter((s) => s.sugerido);

        return {
          ...est,
          mapeos: mapeos.map((m) => ({
            id: m.id,
            etiquetaExcel: m.etiquetaExcel,
            proveedorId: m.proveedorId,
            proveedorNombre: m.proveedor.nombre,
            tiposComprobante: m.tiposComprobante,
            activo: m.activo,
          })),
          sugerencias,
        };
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'Error leyendo el Excel' });
      }
    },
  );

  // Crear/actualizar el mapeo de una fila.
  fastify.post(
    '/admin/excel-proveedores/mapeo',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z.object({
          etiquetaExcel: z.string().min(1).max(120),
          proveedorId: z.string().uuid(),
          // Vacío = todos los comprobantes de ese proveedor van a esta fila.
          // Con valores, se parte el proveedor entre filas ("en Blanco" /
          // "en Negro").
          tiposComprobante: z.array(z.string().max(30)).max(12).default([]),
          activo: z.boolean().default(true),
        }),
      },
    },
    async (req) => {
      const b = req.body as {
        etiquetaExcel: string;
        proveedorId: string;
        tiposComprobante: string[];
        activo: boolean;
      };
      const m = await prisma.mapeoExcelProveedor.upsert({
        where: {
          etiquetaExcel_proveedorId: {
            etiquetaExcel: b.etiquetaExcel,
            proveedorId: b.proveedorId,
          },
        },
        create: b,
        update: { tiposComprobante: b.tiposComprobante, activo: b.activo },
      });
      await recordAudit({
        tabla: 'mapeo_excel_proveedores',
        registroId: m.id,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: b as unknown as Record<string, unknown>,
      });
      return m;
    },
  );

  fastify.delete(
    '/admin/excel-proveedores/mapeo/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { params: z.object({ id: z.string().uuid() }) },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const existe = await prisma.mapeoExcelProveedor.findUnique({ where: { id } });
      if (!existe) return reply.code(404).send({ error: 'Mapeo no encontrado' });
      await prisma.mapeoExcelProveedor.delete({ where: { id } });
      await recordAudit({
        tabla: 'mapeo_excel_proveedores',
        registroId: id,
        accion: 'DELETE',
        usuarioId: req.usuario!.id,
        valorAnterior: { etiquetaExcel: existe.etiquetaExcel },
      });
      return { ok: true };
    },
  );

  // Volcar la semana al Excel.
  //
  // `simular=true` (el default) NO escribe: devuelve exactamente lo que haría.
  // Es a propósito — el archivo es el cuaderno de trabajo de la encargada, y
  // se mira antes de tocarlo.
  fastify.post(
    '/admin/excel-proveedores/volcar',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z
          .object({
            fecha: z.string().datetime().optional(),
            simular: z.boolean().default(true),
            // Pisar lo que ella ya escribió. Requiere pedirlo explícitamente.
            pisarDiferencias: z.boolean().default(false),
          })
          .optional(),
      },
    },
    async (req, reply) => {
      const b = (req.body ?? {}) as {
        fecha?: string;
        simular?: boolean;
        pisarDiferencias?: boolean;
      };
      try {
        const r = await volcarSemanaProveedores({
          fecha: b.fecha ? new Date(b.fecha) : undefined,
          simular: b.simular !== false,
          pisarDiferencias: b.pisarDiferencias === true,
        });
        if (!r.simulado && r.escritas > 0) {
          await recordAudit({
            tabla: 'mapeo_excel_proveedores',
            registroId: '00000000-0000-0000-0000-000000000000',
            accion: 'UPDATE',
            usuarioId: req.usuario!.id,
            valorNuevo: {
              accion: 'volcado al Excel de proveedores',
              semana: r.semana,
              celdas: r.escritas,
              diferencias: r.diferencias,
            },
          });
        }
        return r;
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'No se pudo volcar' });
      }
    },
  );

  // ══════════════════════════════════════════════════════════════════════
  //   Hoja `Compras` — catálogo de compra y cantidades por semana
  // ══════════════════════════════════════════════════════════════════════

  // Traer proveedores y productos de la hoja al sistema. Idempotente: se
  // identifica cada insumo por (proveedor, nombre en el Excel), así que
  // correrlo de nuevo actualiza en vez de duplicar.
  fastify.post(
    '/admin/excel-compras/importar',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: { body: z.object({ simular: z.boolean().default(true) }).optional() },
    },
    async (req, reply) => {
      const simular = (req.body as { simular?: boolean } | undefined)?.simular !== false;
      try {
        const r = await importarCompras({ simular });
        if (!simular) {
          await recordAudit({
            tabla: 'insumos',
            registroId: '00000000-0000-0000-0000-000000000000',
            accion: 'INSERT',
            usuarioId: req.usuario!.id,
            valorNuevo: {
              accion: 'import de la hoja Compras',
              creados: r.insumosCreados,
              actualizados: r.insumosActualizados,
              proveedoresNuevos: r.proveedoresNuevos.length,
            },
          });
        }
        return r;
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'No se pudo importar' });
      }
    },
  );

  // Volcar a la hoja las cantidades compradas de la semana.
  fastify.post(
    '/admin/excel-compras/volcar',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        body: z
          .object({
            fecha: z.string().datetime().optional(),
            simular: z.boolean().default(true),
            pisarDiferencias: z.boolean().default(false),
          })
          .optional(),
      },
    },
    async (req, reply) => {
      const b = (req.body ?? {}) as {
        fecha?: string;
        simular?: boolean;
        pisarDiferencias?: boolean;
      };
      try {
        return await volcarCantidadesCompras({
          fecha: b.fecha ? new Date(b.fecha) : undefined,
          simular: b.simular !== false,
          pisarDiferencias: b.pisarDiferencias === true,
        });
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : 'No se pudo volcar' });
      }
    },
  );

  // ══════════════════════════════════════════════════════════════════════
  //   Avisos de aumento de precio
  // ══════════════════════════════════════════════════════════════════════

  fastify.get(
    '/admin/alertas-precio',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        querystring: z.object({
          estado: z.enum(['PENDIENTE', 'APROBADA', 'RECHAZADA']).optional(),
        }),
      },
    },
    async (req) => {
      const { estado } = req.query as { estado?: 'PENDIENTE' | 'APROBADA' | 'RECHAZADA' };
      const alertas = await prisma.alertaPrecioInsumo.findMany({
        where: { estado: estado ?? 'PENDIENTE' },
        orderBy: [{ detectadaAt: 'desc' }],
        take: 200,
        include: {
          insumo: { select: { id: true, nombre: true, presentacion: true } },
          proveedor: { select: { id: true, nombre: true } },
        },
      });
      return {
        alertas: alertas.map((a) => {
          const datos = {
            insumoNombre: a.insumo.nombre,
            variacionPct: Number(a.variacionPct),
            precioAnterior: Number(a.precioAnterior),
            precioNuevo: Number(a.precioNuevo),
          };
          return {
            id: a.id,
            ...datos,
            presentacion: a.insumo.presentacion,
            // Los ids, para que la pantalla pueda linkear a la ficha del
            // proveedor sin tener que adivinarla por el nombre.
            insumoId: a.insumoId,
            proveedorId: a.proveedorId,
            proveedor: a.proveedor.nombre,
            estado: a.estado,
            detectadaAt: a.detectadaAt,
            aplicadaEnExcel: a.aplicadaEnExcel,
            // El texto ya armado: que la pantalla no lo re-invente distinto.
            mensaje: textoAlerta(datos),
          };
        }),
      };
    },
  );

  // Aprobar o rechazar. Aprobar es lo ÚNICO que mueve el precio del sistema.
  fastify.post(
    '/admin/alertas-precio/:id/resolver',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          aprobar: z.boolean(),
          // Actualizar también la columna Precio de la hoja `Compras`. Default
          // true: si el Excel queda con el precio viejo, la encargada sigue
          // pidiendo con ese numero y el aviso no sirvió de nada.
          actualizarExcel: z.boolean().default(true),
          observaciones: z.string().max(500).optional(),
        }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const b = req.body as { aprobar: boolean; actualizarExcel: boolean; observaciones?: string };
      const alerta = await prisma.alertaPrecioInsumo.findUnique({
        where: { id },
        include: {
          insumo: { select: { id: true, nombre: true, nombreExcelCompras: true } },
          proveedor: { select: { id: true, nombre: true } },
        },
      });
      if (!alerta) return reply.code(404).send({ error: 'Aviso no encontrado' });
      if (alerta.estado !== 'PENDIENTE') {
        return reply.code(400).send({ error: 'Ese aviso ya estaba resuelto' });
      }

      let refExcel: string | null = null;
      if (b.aprobar) {
        await prisma.insumoProveedor.upsert({
          where: {
            insumoId_proveedorId: { insumoId: alerta.insumoId, proveedorId: alerta.proveedorId },
          },
          create: {
            insumoId: alerta.insumoId,
            proveedorId: alerta.proveedorId,
            precioUltimo: alerta.precioNuevo.toFixed(2),
            fechaUltimoPrecio: new Date(),
          },
          update: { precioUltimo: alerta.precioNuevo.toFixed(2), fechaUltimoPrecio: new Date() },
        });

        // El Excel va DESPUÉS y en su propio try: si el archivo no está a mano
        // (la carpeta de Drive no montada, el archivo abierto), el precio del
        // sistema ya quedó bien y no se pierde la decisión de la encargada.
        if (b.actualizarExcel && alerta.insumo.nombreExcelCompras) {
          try {
            const r = await actualizarPrecioEnExcel({
              proveedorNombre: alerta.proveedor.nombre,
              nombreExcel: alerta.insumo.nombreExcelCompras,
              precioNuevo: Number(alerta.precioNuevo),
            });
            refExcel = r?.ref ?? null;
          } catch {
            refExcel = null;
          }
        }
      }

      const actualizada = await prisma.alertaPrecioInsumo.update({
        where: { id },
        data: {
          estado: b.aprobar ? 'APROBADA' : 'RECHAZADA',
          resueltaAt: new Date(),
          usuarioId: req.usuario!.id,
          aplicadaEnExcel: Boolean(refExcel),
          observaciones: b.observaciones ?? null,
        },
      });
      await recordAudit({
        tabla: 'alertas_precio_insumo',
        registroId: id,
        accion: 'UPDATE',
        usuarioId: req.usuario!.id,
        valorAnterior: { estado: 'PENDIENTE', precio: alerta.precioAnterior.toFixed(2) },
        valorNuevo: {
          estado: actualizada.estado,
          precio: alerta.precioNuevo.toFixed(2),
          insumo: alerta.insumo.nombre,
          celdaExcel: refExcel,
        },
      });
      return {
        ...actualizada,
        celdaExcel: refExcel,
        avisoExcel: b.aprobar && b.actualizarExcel && !refExcel
          ? 'El precio se actualizó en el sistema, pero no se pudo escribir en el Excel. Revisá que el archivo esté accesible.'
          : null,
      };
    },
  );

  // PATCH /admin/insumos-catalogo/:id — editar un insumo desde la pestaña
  // "Insumos" de la ficha del proveedor.
  //
  // El PRECIO no es del insumo sino del vínculo insumo-proveedor: el mismo
  // producto puede costar distinto según a quién se le compre. Por eso se pasa
  // `proveedorId` junto con `precio` — sin eso no se sabría qué precio se está
  // editando.
  fastify.patch(
    '/admin/insumos-catalogo/:id',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          nombre: z.string().min(1).max(160).optional(),
          categoria: z.enum(['VERDULERIA','LACTEOS','CARNES','POLLO','HUEVOS','HARINAS','CONDIMENTOS','ENVASES','LIMPIEZA','BEBIDAS','SIN_TACC','POSTRES','OTROS']).optional(),
          unidadCompra: z.enum(['KG','GRAMOS','UNIDAD','LITRO','CAJA','BOLSA','PAQUETE','DOCENA','OTRO']).optional(),
          presentacion: z.string().max(160).nullable().optional(),
          observaciones: z.string().max(1000).nullable().optional(),
          activo: z.boolean().optional(),
          stockMinimo: z.string().regex(/^\d+(\.\d{1,3})?$/).nullable().optional(),
          // Precio para un proveedor puntual.
          proveedorId: z.string().uuid().optional(),
          precio: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
        }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const b = req.body as Record<string, unknown> & {
        proveedorId?: string;
        precio?: string;
      };
      const previo = await prisma.insumo.findUnique({
        where: { id },
        select: { id: true, nombre: true, presentacion: true, unidadCompra: true, categoria: true },
      });
      if (!previo) return reply.code(404).send({ error: 'Insumo no encontrado' });

      if (b.precio !== undefined && !b.proveedorId) {
        return reply.code(400).send({
          error: 'Para cambiar el precio hace falta decir de qué proveedor es.',
        });
      }

      const datos: Record<string, unknown> = {};
      for (const campo of [
        'nombre',
        'categoria',
        'unidadCompra',
        'presentacion',
        'observaciones',
        'activo',
        'stockMinimo',
      ]) {
        if (b[campo] !== undefined) datos[campo] = b[campo];
      }

      const actualizado = await prisma.$transaction(async (tx) => {
        const ins = Object.keys(datos).length
          ? await tx.insumo.update({ where: { id }, data: datos })
          : await tx.insumo.findUniqueOrThrow({ where: { id } });

        if (b.precio !== undefined && b.proveedorId) {
          await tx.insumoProveedor.upsert({
            where: { insumoId_proveedorId: { insumoId: id, proveedorId: b.proveedorId } },
            create: {
              insumoId: id,
              proveedorId: b.proveedorId,
              precioUltimo: b.precio,
              fechaUltimoPrecio: new Date(),
            },
            update: { precioUltimo: b.precio, fechaUltimoPrecio: new Date() },
          });
          // Un precio corregido a mano cierra el aviso pendiente de ese insumo:
          // si no, la encargada arregla el precio y el aviso le queda ahí
          // reclamando algo que ya resolvió.
          await tx.alertaPrecioInsumo.updateMany({
            where: { insumoId: id, proveedorId: b.proveedorId, estado: 'PENDIENTE' },
            data: {
              estado: 'APROBADA',
              resueltaAt: new Date(),
              usuarioId: req.usuario!.id,
              observaciones: 'Resuelto al editar el precio a mano desde la ficha del proveedor',
            },
          });
        }
        return ins;
      });

      await recordAudit({
        tabla: 'insumos',
        registroId: id,
        accion: 'UPDATE',
        usuarioId: req.usuario!.id,
        valorAnterior: { nombre: previo.nombre, presentacion: previo.presentacion },
        valorNuevo: { ...datos, ...(b.precio ? { precio: b.precio } : {}) },
      });
      return actualizado;
    },
  );

  // Vincular un insumo YA EXISTENTE a este proveedor (con su precio).
  // Sirve cuando el mismo producto se le empieza a comprar a otro.
  fastify.post(
    '/admin/proveedores/:id/insumos',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          insumoId: z.string().uuid(),
          precio: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
          esPrincipal: z.boolean().default(false),
        }),
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const b = req.body as { insumoId: string; precio?: string; esPrincipal: boolean };
      const insumo = await prisma.insumo.findUnique({ where: { id: b.insumoId } });
      if (!insumo) return reply.code(404).send({ error: 'Insumo no encontrado' });

      const v = await prisma.insumoProveedor.upsert({
        where: { insumoId_proveedorId: { insumoId: b.insumoId, proveedorId: id } },
        create: {
          insumoId: b.insumoId,
          proveedorId: id,
          precioUltimo: b.precio ?? null,
          fechaUltimoPrecio: b.precio ? new Date() : null,
          esPrincipal: b.esPrincipal,
        },
        update: {
          ...(b.precio ? { precioUltimo: b.precio, fechaUltimoPrecio: new Date() } : {}),
          esPrincipal: b.esPrincipal,
        },
      });
      await recordAudit({
        tabla: 'insumo_proveedores',
        registroId: `${b.insumoId}:${id}`,
        accion: 'INSERT',
        usuarioId: req.usuario!.id,
        valorNuevo: { insumo: insumo.nombre, precio: b.precio ?? null },
      });
      return v;
    },
  );

  // Desvincular un insumo de este proveedor. No borra el insumo: puede seguir
  // comprandose a otro.
  fastify.delete(
    '/admin/proveedores/:id/insumos/:insumoId',
    {
      preHandler: fastify.requireAuth([RolUsuario.ADMIN]),
      schema: {
        params: z.object({ id: z.string().uuid(), insumoId: z.string().uuid() }),
      },
    },
    async (req, reply) => {
      const { id, insumoId } = req.params as { id: string; insumoId: string };
      const existe = await prisma.insumoProveedor.findUnique({
        where: { insumoId_proveedorId: { insumoId, proveedorId: id } },
      });
      if (!existe) return reply.code(404).send({ error: 'Ese insumo no está vinculado a este proveedor' });
      await prisma.insumoProveedor.delete({
        where: { insumoId_proveedorId: { insumoId, proveedorId: id } },
      });
      await recordAudit({
        tabla: 'insumo_proveedores',
        registroId: `${insumoId}:${id}`,
        accion: 'DELETE',
        usuarioId: req.usuario!.id,
      });
      return { ok: true };
    },
  );
}
