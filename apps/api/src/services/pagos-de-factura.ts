import type { Prisma } from '@sta/db';
import { EstadoFacturaRecibida, EstadoMovimiento } from '@sta/db';
import { prisma } from '@sta/db/client';
import { recordAudit, recordAuditBatch } from './audit.js';
import { esCajaSesion } from './efecto-caja.js';
import { ReglaNegocioError } from './errores.js';

/**
 * LOS PAGOS DE UNA FACTURA DE COMPRA: verlos, corregirlos y borrarlos.
 *
 * Una factura con pagos no se puede editar (el saldo del proveedor quedaría
 * mintiendo). Hasta el 31/12/2026 el cartel decía "desimputá los pagos primero"
 * y no había dónde: anular el movimiento devolvía la plata a la cuenta pero la
 * factura seguía figurando PAGADA.
 *
 * "Borrar" un pago es ANULAR su movimiento (queda a la vista en Movimientos,
 * tachado) y soltar TODAS las facturas que pagaba:
 *   - la plata se SUMA de nuevo a la cuenta de la que había salido;
 *   - las facturas vuelven a ser deuda.
 *
 * De qué cuelga un pago: el egreso cargado en Insumos deja `PagoFactura` con el
 * monto exacto; el cargado en "Aportes y egresos" sólo deja `MovimientoFactura`,
 * SIN monto. Para ése el monto se deduce (ver `repartoDe`).
 */

type Tx = Prisma.TransactionClient;
const r2 = (n: number) => Number(n.toFixed(2));
const TOL = 0.01;

const INCLUDE_MOV = {
  cuentaOrigen: { select: { id: true, nombre: true, tipo: true, excluidaDeCierreCaja: true } },
  sesionCaja: { select: { id: true, fecha: true, turno: true, estado: true } },
  pagos: {
    include: { cuenta: { select: { id: true, nombre: true, tipo: true, excluidaDeCierreCaja: true } }, pagosFactura: true },
  },
  facturasAsociadas: { select: { facturaId: true } },
} satisfies Prisma.MovimientoInclude;

type Mov = Prisma.MovimientoGetPayload<{ include: typeof INCLUDE_MOV }>;

/** Los movimientos vigentes que pagan estas facturas, por cualquiera de los dos vínculos. */
function movimientosDe(tx: Tx, facturaIds: string[]) {
  const en = { in: facturaIds };
  return tx.movimiento.findMany({
    where: {
      estado: { not: EstadoMovimiento.ANULADO },
      OR: [
        { facturasAsociadas: { some: { facturaId: en } } },
        { pagos: { some: { pagosFactura: { some: { facturaId: en } } } } },
      ],
    },
    include: INCLUDE_MOV,
    orderBy: { fechaComputo: 'asc' },
  });
}

const exactos = (m: Mov) => m.pagos.flatMap((p) => p.pagosFactura);

/** Las facturas que paga un movimiento, sin repetir. */
function facturasDe(m: Mov): string[] {
  return [...new Set([...exactos(m).map((pf) => pf.facturaId), ...m.facturasAsociadas.map((f) => f.facturaId)])];
}

/**
 * Cuánto de este movimiento fue a cada factura.
 *
 * Con `PagoFactura` es exacto. Sin él se reconstruye: de la factura más vieja a
 * la más nueva (así se imputó), hasta donde alcance la plata y sin pasarse de lo
 * que la factura tiene pagado una vez descontado lo que pagaron los demás.
 */
async function repartoDe(tx: Tx, m: Mov): Promise<{ porFactura: Map<string, number>; exacto: boolean }> {
  const pf = exactos(m);
  const porFactura = new Map<string, number>();
  if (pf.length > 0) {
    for (const x of pf) porFactura.set(x.facturaId, r2((porFactura.get(x.facturaId) ?? 0) + Number(x.montoAplicado)));
    return { porFactura, exacto: true };
  }
  const ids = facturasDe(m);
  const facturas = await tx.facturaRecibida.findMany({
    where: { id: { in: ids } },
    select: { id: true, totalPagado: true },
    orderBy: [{ fechaEmision: 'asc' }, { numero: 'asc' }],
  });
  const otros = (await movimientosDe(tx, ids)).filter((o) => o.id !== m.id);
  let resta = Number(m.monto);
  for (const f of facturas) {
    let deOtros = 0;
    for (const o of otros) {
      const suyos = exactos(o);
      if (suyos.length > 0) deOtros += suyos.filter((x) => x.facturaId === f.id).reduce((a, x) => a + Number(x.montoAplicado), 0);
      else if (facturasDe(o).length === 1 && facturasDe(o)[0] === f.id) deOtros += Number(o.monto);
    }
    const aplicado = r2(Math.min(resta, Math.max(0, Number(f.totalPagado) - deOtros)));
    porFactura.set(f.id, aplicado);
    resta = r2(resta - aplicado);
  }
  return { porFactura, exacto: facturas.length === 1 };
}

/**
 * Lo que el movimiento le hizo a cada cuenta. Si vino repartido manda `pagos`:
 * `cuentaOrigenId` guarda sólo la primera cuenta.
 */
function efectoEnCuentas(m: { tipo: string; monto: unknown; cuentaOrigenId: string | null; cuentaDestinoId: string | null; pagos: Array<{ cuentaId: string; monto: unknown }> }) {
  if (m.tipo !== 'TRANSFERENCIA_INTERNA' && m.pagos.length > 0) {
    const signo = m.tipo === 'INGRESO' ? 1 : -1;
    return m.pagos.map((p) => ({ cuentaId: p.cuentaId, delta: signo * Number(p.monto) }));
  }
  const monto = Number(m.monto);
  return [
    ...(m.cuentaOrigenId ? [{ cuentaId: m.cuentaOrigenId, delta: -monto }] : []),
    ...(m.cuentaDestinoId ? [{ cuentaId: m.cuentaDestinoId, delta: monto }] : []),
  ];
}

/** Deja `totalPagado` y el estado de la factura acordes a lo que se le sacó o sumó. */
async function ajustarFactura(tx: Tx, facturaId: string, delta: number, usuarioId: string, motivo: string) {
  const f = await tx.facturaRecibida.findUnique({
    where: { id: facturaId },
    select: { total: true, totalPagado: true, estado: true, pagadaAt: true },
  });
  if (!f) return;
  // Sin ningún pago vivo no puede quedar nada pagado: limpia cualquier resto
  // que haya dejado un reparto deducido.
  const quedan = await movimientosDe(tx, [facturaId]);
  const pagado = quedan.length === 0 ? 0 : Math.max(0, r2(Number(f.totalPagado) + delta));
  const estado =
    f.estado === EstadoFacturaRecibida.ANULADA || f.estado === EstadoFacturaRecibida.PENDIENTE_VALIDACION
      ? f.estado
      : pagado <= TOL
        ? EstadoFacturaRecibida.PENDIENTE_PAGO
        : Number(f.total) - pagado <= TOL
          ? EstadoFacturaRecibida.PAGADA
          : EstadoFacturaRecibida.PAGADA_PARCIAL;
  await tx.facturaRecibida.update({
    where: { id: facturaId },
    data: {
      totalPagado: pagado.toFixed(2),
      estado,
      pagadaAt: estado === EstadoFacturaRecibida.PAGADA ? (f.pagadaAt ?? new Date()) : null,
    },
  });
  await recordAudit({
    tabla: 'facturas_recibidas',
    registroId: facturaId,
    accion: 'UPDATE',
    usuarioId,
    valorAnterior: { totalPagado: f.totalPagado.toString(), estado: f.estado },
    valorNuevo: { totalPagado: pagado.toFixed(2), estado },
    contexto: { motivo },
    tx,
  });
}

/**
 * Anula un movimiento: devuelve la plata a cada cuenta y suelta las facturas que
 * pagaba. Es LA forma de anular: la usan Movimientos y los pagos de una factura.
 */
export async function anularMovimiento(tx: Tx, movimientoId: string, motivo: string, usuarioId: string) {
  // El cambio de estado va primero y es condicional: si otro lo anuló recién, no
  // se devuelve la plata dos veces.
  const { count } = await tx.movimiento.updateMany({
    where: { id: movimientoId, estado: { not: EstadoMovimiento.ANULADO } },
    data: { estado: EstadoMovimiento.ANULADO },
  });
  if (count === 0) throw new ReglaNegocioError('Ese movimiento ya estaba anulado. Actualizá la pantalla.', 409);
  const m = await tx.movimiento.findUniqueOrThrow({ where: { id: movimientoId }, include: INCLUDE_MOV });
  const { porFactura } = await repartoDe(tx, m);

  await tx.movimiento.update({
    where: { id: m.id },
    data: { observacion: `${m.observacion ?? ''}\n[Anulado] ${motivo}`.trim() },
  });
  for (const e of efectoEnCuentas(m)) {
    await tx.cuenta.update({ where: { id: e.cuentaId }, data: { saldoActual: { increment: -e.delta } } });
  }
  await recordAudit({
    tabla: 'movimientos',
    registroId: m.id,
    accion: 'TRANSITION',
    usuarioId,
    valorAnterior: { estado: 'CONFIRMADO', monto: m.monto.toString() },
    valorNuevo: { estado: 'ANULADO', motivo },
    ...(porFactura.size > 0 && { contexto: { facturasLiberadas: Object.fromEntries(porFactura) } }),
    tx,
  });
  if (porFactura.size === 0) return;

  const pf = exactos(m);
  await tx.pagoFactura.deleteMany({ where: { id: { in: pf.map((x) => x.id) } } });
  await tx.movimientoFactura.deleteMany({ where: { movimientoId: m.id } });
  await recordAuditBatch(
    tx,
    pf.map((x) => ({ tabla: 'pagos_factura', registroId: x.id, accion: 'DELETE', usuarioId, contexto: { movimientoId: m.id, motivo } })),
  );
  for (const [facturaId, aplicado] of porFactura) await ajustarFactura(tx, facturaId, -aplicado, usuarioId, `pago anulado: ${motivo}`);
}

// ── La pantalla de pagos de una factura ───────────────────────────────────

export interface CambioPago {
  movimientoId: string;
  accion: 'eliminar' | 'editar';
  monto?: string;
  cuentaId?: string;
}

const nro = (f: { puntoVenta: string | null; numero: string }) => (f.puntoVenta ? `${f.puntoVenta}-${f.numero}` : f.numero);

/** Por qué no se le puede cambiar el monto, o null si se puede. */
function trabaMonto(m: Mov): string | null {
  if (m.pagos.length > 1) return 'Este pago está repartido en varias cuentas: para corregirlo, eliminalo y cargalo de nuevo.';
  if (facturasDe(m).length > 1) return 'Este pago cancela más de una factura: se le puede cambiar la cuenta, pero no el monto.';
  return null;
}

export async function pagosDeFactura(facturaId: string) {
  const f = await prisma.facturaRecibida.findUnique({
    where: { id: facturaId },
    select: { id: true, numero: true, puntoVenta: true, tipoComprobante: true, total: true, totalPagado: true, proveedor: { select: { nombre: true } } },
  });
  if (!f) throw new ReglaNegocioError('Esa factura ya no está.', 404);
  const movs = await movimientosDe(prisma, [facturaId]);
  const otrasIds = [...new Set(movs.flatMap(facturasDe))].filter((x) => x !== facturaId);
  const otras = new Map(
    (await prisma.facturaRecibida.findMany({ where: { id: { in: otrasIds } }, select: { id: true, numero: true, puntoVenta: true } })).map((o) => [o.id, o]),
  );

  const pagos = [];
  for (const m of movs) {
    const { porFactura, exacto } = await repartoDe(prisma, m);
    const lineas = m.pagos.length > 0 ? m.pagos : null;
    const cuentas = lineas ? lineas.map((p) => ({ ...p.cuenta, monto: Number(p.monto) })) : m.cuentaOrigen ? [{ ...m.cuentaOrigen, monto: Number(m.monto) }] : [];
    pagos.push({
      movimientoId: m.id,
      fecha: m.fechaComputo,
      monto: m.monto.toString(),
      montoAplicado: (porFactura.get(facturaId) ?? 0).toFixed(2),
      aplicadoExacto: exacto,
      metodo: lineas?.[0]?.metodo ?? null,
      referencia: lineas?.[0]?.numeroReferencia ?? null,
      observacion: m.observacion,
      cuentas: cuentas.map((c) => ({ id: c.id, nombre: c.nombre, monto: c.monto.toFixed(2), esCaja: esCajaSesion(c) })),
      sesion: m.sesionCaja && { fecha: m.sesionCaja.fecha, turno: m.sesionCaja.turno, abierta: m.sesionCaja.estado === 'ABIERTA' },
      otrasFacturas: facturasDe(m)
        .filter((x) => x !== facturaId)
        .map((x) => ({ id: x, numero: otras.has(x) ? nro(otras.get(x)!) : '?', monto: (porFactura.get(x) ?? 0).toFixed(2) })),
      trabaMonto: trabaMonto(m),
      cuentaEditable: m.pagos.length <= 1,
    });
  }
  return {
    factura: { id: f.id, numero: nro(f), tipoComprobante: f.tipoComprobante, proveedor: f.proveedor.nombre, total: f.total.toString(), totalPagado: f.totalPagado.toString() },
    pagos,
  };
}

async function editarPago(tx: Tx, facturaId: string, c: CambioPago, usuarioId: string, metodoPara: (tipo: string, actual: string) => string) {
  const m = await tx.movimiento.findUniqueOrThrow({ where: { id: c.movimientoId }, include: INCLUDE_MOV });
  const montoViejo = Number(m.monto);
  const montoNuevo = c.monto !== undefined ? r2(Number(c.monto)) : montoViejo;
  const cambiaMonto = Math.abs(montoNuevo - montoViejo) > 0.004;
  const cuentaVieja = m.pagos[0]?.cuentaId ?? m.cuentaOrigenId;
  const cambiaCuenta = c.cuentaId !== undefined && c.cuentaId !== cuentaVieja;
  if (!cambiaMonto && !cambiaCuenta) return;
  if (m.pagos.length > 1) throw new ReglaNegocioError(trabaMonto(m)!);

  let deltaFactura = 0;
  if (cambiaMonto) {
    const traba = trabaMonto(m);
    if (traba) throw new ReglaNegocioError(traba);
    if (montoNuevo <= 0) throw new ReglaNegocioError('El monto tiene que ser mayor a $0. Si el pago no va, eliminalo.');
    const { porFactura } = await repartoDe(tx, m);
    const aplicado = porFactura.get(facturaId) ?? 0;
    const f = await tx.facturaRecibida.findUniqueOrThrow({ where: { id: facturaId }, select: { total: true, totalPagado: true } });
    const cabe = r2(Number(f.total) - Number(f.totalPagado) + aplicado);
    // Si ya se había pagado de más, el excedente es crédito a favor y se respeta.
    if (montoNuevo > cabe + TOL && montoViejo <= aplicado + TOL) {
      throw new ReglaNegocioError(`A esta factura le caben $${cabe.toFixed(2)} y pusiste $${montoNuevo.toFixed(2)}.`);
    }
    const aplicadoNuevo = Math.min(montoNuevo, cabe);
    deltaFactura = aplicadoNuevo - aplicado;
    const pf = exactos(m);
    if (pf.length > 0) {
      // Pueden ser varios renglones contra la misma factura: queda uno con todo.
      await tx.pagoFactura.update({ where: { id: pf[0]!.id }, data: { montoAplicado: aplicadoNuevo.toFixed(2) } });
      await tx.pagoFactura.deleteMany({ where: { id: { in: pf.slice(1).map((x) => x.id) } } });
      await recordAuditBatch(
        tx,
        pf.map((x, i) => ({ tabla: 'pagos_factura', registroId: x.id, accion: i === 0 ? 'UPDATE' : 'DELETE', usuarioId, contexto: { movimientoId: m.id } })),
      );
    }
  }

  const cuenta = cambiaCuenta ? await tx.cuenta.findUnique({ where: { id: c.cuentaId! }, select: { id: true, tipo: true, activa: true } }) : null;
  if (cambiaCuenta && !cuenta?.activa) throw new ReglaNegocioError('La cuenta elegida no existe o está dada de baja.');

  for (const e of efectoEnCuentas(m)) await tx.cuenta.update({ where: { id: e.cuentaId }, data: { saldoActual: { increment: -e.delta } } });
  const cuentaFinal = cuenta?.id ?? cuentaVieja;
  if (cuentaFinal) await tx.cuenta.update({ where: { id: cuentaFinal }, data: { saldoActual: { decrement: montoNuevo } } });

  await tx.movimiento.update({ where: { id: m.id }, data: { monto: montoNuevo.toFixed(2), cuentaOrigenId: cuentaFinal } });
  const pago = m.pagos[0];
  if (pago) {
    // El cierre de caja lee la cuenta de `pagos`, no la del movimiento.
    const metodo = cuenta ? metodoPara(cuenta.tipo, pago.metodo) : pago.metodo;
    await tx.pago.update({ where: { id: pago.id }, data: { monto: montoNuevo.toFixed(2), ...(cuenta && { cuentaId: cuenta.id, metodo: metodo as never }) } });
    await recordAudit({ tabla: 'pagos', registroId: pago.id, accion: 'UPDATE', usuarioId, contexto: { movimientoId: m.id, motivo: 'pago de factura corregido' }, tx });
  }
  await recordAudit({
    tabla: 'movimientos',
    registroId: m.id,
    accion: 'UPDATE',
    usuarioId,
    valorAnterior: { monto: montoViejo.toFixed(2), cuentaOrigenId: cuentaVieja },
    valorNuevo: { monto: montoNuevo.toFixed(2), cuentaOrigenId: cuentaFinal },
    contexto: { motivo: 'pago de factura corregido', facturaId },
    tx,
  });
  if (cambiaMonto) await ajustarFactura(tx, facturaId, deltaFactura, usuarioId, 'monto del pago corregido');
}

/** Todos los cambios de la pantalla, juntos: o entran todos o no entra ninguno. */
export async function cambiarPagosDeFactura(
  facturaId: string,
  cambios: CambioPago[],
  usuarioId: string,
  metodoPara: (tipo: string, actual: string) => string,
) {
  const f = await prisma.facturaRecibida.findUnique({ where: { id: facturaId }, select: { numero: true, puntoVenta: true } });
  if (!f) throw new ReglaNegocioError('Esa factura ya no está.', 404);
  if (new Set(cambios.map((c) => c.movimientoId)).size !== cambios.length) throw new ReglaNegocioError('Hay dos cambios sobre el mismo pago.');

  await prisma.$transaction(
    async (tx) => {
      const vigentes = new Set((await movimientosDe(tx, [facturaId])).map((m) => m.id));
      if (cambios.some((c) => !vigentes.has(c.movimientoId))) {
        throw new ReglaNegocioError('Los pagos de esta factura cambiaron mientras tanto. Actualizá la pantalla.', 409);
      }
      // Primero lo que se borra: libera lugar en la factura para lo que se corrige.
      for (const c of cambios) if (c.accion === 'eliminar') await anularMovimiento(tx, c.movimientoId, `pago de la factura ${nro(f)} eliminado para corregirla`, usuarioId);
      for (const c of cambios) if (c.accion === 'editar') await editarPago(tx, facturaId, c, usuarioId, metodoPara);
    },
    { timeout: 20_000, maxWait: 10_000 },
  );
  const q = await prisma.facturaRecibida.findUniqueOrThrow({ where: { id: facturaId }, select: { totalPagado: true } });
  return { ok: true, totalPagado: q.totalPagado.toString(), editable: Number(q.totalPagado) <= TOL };
}
