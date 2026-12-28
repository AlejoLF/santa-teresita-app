import { prisma } from '@sta/db/client';
import { EstadoVenta, TipoTrabajoImpresion } from '@sta/db';
import { encolarTrabajo, nombreModParaTicket, type DestinoImpresion } from './impresion.js';

/**
 * DETALLE DE PRODUCCIÓN de los encargos de un día (28/12).
 *
 * A la mañana se preparan todos los encargos del día. En vez de leerlos uno por
 * uno y sumar a mano, la encargada imprime dos tickets:
 *   1. PRODUCCIÓN: todo lo que hay que hacer, sumado entre todos los encargos
 *      y sin importar para quién es. Ordenado de mayor a menor cantidad (o A-Z).
 *   2. ENCARGOS: encargo por encargo, por horario, para después armar cada
 *      pedido con lo que se hizo.
 *
 * Entran los encargos del día que no están anulados (con sus adiciones). Los ya
 * retirados quedan afuera por default: ya no hay nada que preparar para ellos.
 */

export type OrdenDetalle = 'cantidad' | 'alfabetico';
type Unidad = 'UNIDAD' | 'GRAMO' | 'PLANCHA' | 'PORCION';

export interface LineaProduccion {
  nombre: string;
  modificadores: string[];
  unidad: Unidad;
  cantidad: number;
  /** "12", "1,5 kg", "3 porc." — ya formateado para el ticket. */
  cantidadTexto: string;
  /** En cuántos encargos aparece. */
  encargos: number;
}

export interface EncargoDetalle {
  id: string;
  numeroOrdenTurno: number;
  cliente: string;
  cuando: string;
  tipoEntrega: 'RETIRO' | 'ENVIO';
  retirado: boolean;
  items: Array<{
    cantidadTexto: string;
    nombre: string;
    modificadores: string[];
    observacion?: string;
    adicion?: number;
  }>;
  observaciones?: string;
}

/** Secciones del ticket 1 en modo "cantidad": no se compara 6 u con 500 g. */
const ORDEN_UNIDAD: Unidad[] = ['UNIDAD', 'PORCION', 'PLANCHA', 'GRAMO'];
export const TITULO_UNIDAD: Record<Unidad, string> = {
  UNIDAD: 'POR UNIDAD',
  PORCION: 'PORCIONES',
  PLANCHA: 'PLANCHAS',
  GRAMO: 'POR PESO',
};

const FRANJA_LABEL: Record<string, string> = { MANANA: 'Mañana', TARDE: 'Tarde', NOCHE: 'Noche' };
/** Para ordenar por horario: la franja se ubica en una hora representativa. */
const FRANJA_HORA: Record<string, string> = { MANANA: '09:00', TARDE: '15:00', NOCHE: '20:00' };

function num(n: number): string {
  return (Math.round(n * 1000) / 1000).toString().replace('.', ',');
}

export function cantidadTexto(cantidad: number, unidad: Unidad): string {
  switch (unidad) {
    case 'GRAMO':
      return cantidad >= 1000 ? `${num(cantidad / 1000)} kg` : `${num(cantidad)} g`;
    case 'PORCION':
      return `${num(cantidad)} porc.`;
    case 'PLANCHA':
      return `${num(cantidad)} pl.`;
    default:
      return num(cantidad);
  }
}

function modsDe(json: unknown): string[] {
  const arr = Array.isArray(json) ? (json as Array<{ opcionNombre?: string; grupoNombre?: string | null }>) : [];
  return arr.map(nombreModParaTicket).filter((x): x is string => typeof x === 'string');
}

export async function detalleEncargosDia(args: {
  fecha: string;
  orden: OrdenDetalle;
  incluirRetirados?: boolean;
}) {
  const fecha = new Date(`${args.fecha}T00:00:00.000Z`);
  const itemSelect = {
    orderBy: { orden: 'asc' as const },
    select: { nombreSnapshot: true, cantidad: true, unidad: true, modificadoresAplicados: true, observacion: true },
  };
  const ventas = await prisma.venta.findMany({
    where: {
      esEncargo: true,
      encargoPadreId: null,
      estado: { not: EstadoVenta.ANULADA },
      fechaEntregaPromesa: fecha,
      ...(!args.incluirRetirados && { retiradoAt: null }),
    },
    orderBy: [{ numeroOrdenTurno: 'asc' }],
    select: {
      id: true,
      numeroOrdenTurno: true,
      horaEntregaExacta: true,
      franjaEntrega: true,
      tipoEntregaEncargo: true,
      retiradoAt: true,
      observaciones: true,
      cliente: { select: { nombre: true, apellido: true } },
      deliveryInfo: { select: { direccionSnapshot: true } },
      items: itemSelect,
      adicionesEncargo: {
        where: { estado: { not: EstadoVenta.ANULADA } },
        orderBy: { fechaApertura: 'asc' },
        select: { items: itemSelect },
      },
    },
  });

  const horaDe = (v: (typeof ventas)[number]) =>
    v.horaEntregaExacta ?? (v.franjaEntrega ? FRANJA_HORA[v.franjaEntrega] : undefined) ?? '99:99';
  ventas.sort((a, b) => horaDe(a).localeCompare(horaDe(b)) || a.numeroOrdenTurno - b.numeroOrdenTurno);

  const mapa = new Map<string, LineaProduccion & { _vistos: Set<string> }>();
  const encargos: EncargoDetalle[] = ventas.map((v) => {
    const partes = [
      { items: v.items, adicion: undefined as number | undefined },
      ...v.adicionesEncargo.map((a, i) => ({ items: a.items, adicion: i + 1 })),
    ];
    const items: EncargoDetalle['items'] = [];
    for (const parte of partes) {
      for (const it of parte.items) {
        const unidad = it.unidad as Unidad;
        const cantidad = Number(it.cantidad);
        const mods = modsDe(it.modificadoresAplicados);
        items.push({
          cantidadTexto: cantidadTexto(cantidad, unidad),
          nombre: it.nombreSnapshot,
          modificadores: mods,
          ...(it.observacion && { observacion: it.observacion }),
          ...(parte.adicion !== undefined && { adicion: parte.adicion }),
        });
        // Misma cosa = mismo producto, misma unidad y mismos sabores/opciones
        // (sin importar el orden en que se eligieron).
        const clave = [it.nombreSnapshot.trim().toLowerCase(), unidad, ...[...mods].sort()].join('|');
        const linea = mapa.get(clave) ?? {
          nombre: it.nombreSnapshot.trim(),
          modificadores: mods,
          unidad,
          cantidad: 0,
          cantidadTexto: '',
          encargos: 0,
          _vistos: new Set<string>(),
        };
        linea.cantidad += cantidad;
        linea._vistos.add(v.id);
        mapa.set(clave, linea);
      }
    }
    const snap = (v.deliveryInfo?.direccionSnapshot as Record<string, unknown> | null) ?? {};
    const nombreSnap = typeof snap.clienteNombre === 'string' ? snap.clienteNombre.trim() : '';
    const cliente =
      nombreSnap ||
      (v.cliente ? `${v.cliente.nombre}${v.cliente.apellido ? ` ${v.cliente.apellido}` : ''}`.trim() : '') ||
      'Sin nombre';
    return {
      id: v.id,
      numeroOrdenTurno: v.numeroOrdenTurno,
      cliente,
      cuando: v.horaEntregaExacta
        ? `${v.horaEntregaExacta} hs`
        : v.franjaEntrega
          ? (FRANJA_LABEL[v.franjaEntrega] ?? v.franjaEntrega)
          : 'Sin horario',
      tipoEntrega: v.tipoEntregaEncargo === 'ENVIO' ? 'ENVIO' : 'RETIRO',
      retirado: !!v.retiradoAt,
      items,
      ...(v.observaciones && { observaciones: v.observaciones }),
    };
  });

  const productos: LineaProduccion[] = [...mapa.values()].map(({ _vistos, ...l }) => ({
    ...l,
    cantidadTexto: cantidadTexto(l.cantidad, l.unidad),
    encargos: _vistos.size,
  }));
  const porNombre = (a: LineaProduccion, b: LineaProduccion) =>
    a.nombre.localeCompare(b.nombre, 'es') ||
    a.modificadores.join(' ').localeCompare(b.modificadores.join(' '), 'es');
  productos.sort(
    args.orden === 'alfabetico'
      ? porNombre
      : (a, b) =>
          ORDEN_UNIDAD.indexOf(a.unidad) - ORDEN_UNIDAD.indexOf(b.unidad) ||
          b.cantidad - a.cantidad ||
          porNombre(a, b),
  );

  return { fecha: args.fecha, orden: args.orden, productos, encargos };
}

/**
 * Encola los DOS tickets en UN solo trabajo: el agente imprime la producción,
 * corta, e imprime los encargos. Así salen siempre en ese orden y sin otra
 * comanda en el medio (dos trabajos separados no garantizan orden: la cola los
 * entrega en lote).
 */
export async function imprimirDetalleEncargosDia(args: {
  fecha: string;
  orden: OrdenDetalle;
  incluirRetirados?: boolean;
  destino: DestinoImpresion;
}) {
  const d = await detalleEncargosDia(args);
  if (d.encargos.length === 0) return { ...d, impreso: false };
  await encolarTrabajo({
    tipo: TipoTrabajoImpresion.DETALLE_ENCARGOS,
    destino: args.destino,
    payload: {
      fecha: d.fecha,
      cantidadEncargos: d.encargos.length,
      orden: d.orden,
      productos: d.productos.map((p) => ({
        cantidadTexto: p.cantidadTexto,
        nombre: p.nombre,
        modificadores: p.modificadores,
        encargos: p.encargos,
        // Sólo en modo cantidad el ticket se parte por unidad.
        ...(d.orden === 'cantidad' && { seccion: TITULO_UNIDAD[p.unidad] }),
      })),
      encargos: d.encargos,
    },
  });
  return { ...d, impreso: true };
}
