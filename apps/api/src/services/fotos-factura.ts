import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '@sta/db/client';
import { recordAudit } from './audit.js';
import { ReglaNegocioError } from './errores.js';
import { crearFacturaLeida, FacturaLeidaSchema, type FacturaLeida } from './ingesta-facturas.js';

/**
 * CARGAR FACTURAS CON UNA FOTO, desde el programa.
 *
 * Reemplaza al bot de Telegram (tools/n8n/workflow-facturas-ocr.json) con el
 * mismo lector (LlamaCloud) y los mismos campos: lo que se leía bien por
 * Telegram se lee igual acá. Dos diferencias:
 *  - la foto se GUARDA, y queda al lado de la factura para corregirla sin el papel;
 *  - como la foto está, una lectura incompleta no se rechaza: la factura entra
 *    con lo que haya y se completa mirando la imagen.
 *
 * El pedido contesta enseguida y la lectura sigue sola (tarda 10-40 s): si la
 * persona cierra la pantalla o bloquea el celu, la factura se carga igual.
 *
 * DÓNDE CORRE: en el API de la NUBE, como el Asistente. Las cajas le hablan
 * directo porque su API local no tiene la clave.
 *
 * CONFIG (Railway, SIN validar en config.ts a propósito, como RAPPI_*):
 *   LLAMA_CLOUD_API_KEY   la misma clave que usa n8n
 */

const env = (k: string) => String(process.env[k] ?? '').trim();
// Sólo para pruebas contra un servidor falso.
const BASE = () => env('LLAMA_CLOUD_BASE') || 'https://api.cloud.llamaindex.ai';

export function getLectorConfig() {
  const key = env('LLAMA_CLOUD_API_KEY');
  return { configurado: !!key, faltan: key ? [] : ['LLAMA_CLOUD_API_KEY'], key };
}

const ESPERA_MAX_MS = 5 * 60_000;
/** Pasado esto sin novedades, la lectura se cortó (se reinició el servidor en el medio). */
const COLGADA_MS = ESPERA_MAX_MS + 60_000;

// ── Lector ────────────────────────────────────────────────────────────────

const num = (description?: string) => ({ type: 'number', ...(description && { description }) });
const txt = (description?: string) => ({ type: 'string', ...(description && { description }) });
const obj = (properties: Record<string, unknown>, description?: string) => ({
  type: 'object',
  ...(description && { description }),
  properties,
});

/** El mismo esquema que usaba el nodo de n8n: no "mejorarlo" sin probar con facturas reales. */
const ESQUEMA = obj({
  proveedor: obj(
    {
      nombre: txt('Razon social o nombre de fantasia del emisor'),
      cuit: txt('CUIT del emisor, formato 30-12345678-9'),
    },
    'Quien EMITE la factura (el proveedor). NO es Santa Teresita Pastas, que es el receptor.',
  ),
  comprobante: obj({
    tipo: txt('Exactamente uno de: FACTURA_A, FACTURA_B, FACTURA_C, FACTURA_X, NOTA_CREDITO, NOTA_DEBITO, TICKET, REMITO, OTRO'),
    puntoVenta: txt('Punto de venta, 4 digitos (la primera mitad del numero, antes del guion)'),
    numero: txt('Numero del comprobante, 8 digitos, SIN el punto de venta'),
    fechaEmision: txt('Fecha de emision en formato YYYY-MM-DD'),
    fechaVencimiento: txt('Fecha de vencimiento del pago en formato YYYY-MM-DD, solo si figura'),
  }),
  montos: obj(
    {
      neto: num('Importe neto gravado, sin IVA'),
      iva21: num('IVA al 21%, si esta discriminado'),
      iva10_5: num('IVA al 10,5%, si esta discriminado'),
      ivaTotal: num('IVA total. Si no esta discriminado por alicuota, poner el IVA total aca'),
      total: num('Importe TOTAL a pagar, con IVA e impuestos incluidos'),
    },
    'Importes en pesos argentinos, como numeros (sin simbolo, sin separador de miles)',
  ),
  items: {
    type: 'array',
    description: 'Renglones del detalle de la factura',
    items: obj({
      descripcion: txt('Descripcion del articulo'),
      cantidad: num(),
      unidad: txt('kg, unidad, bolsa, caja, litro, docena...'),
      precioUnitario: num(),
      alicuotaIva: num('21, 10.5 o 27'),
      subtotal: num('Importe del renglon'),
    }),
  },
});

/** Un error del lector contado para quien está cargando la factura. */
class LectorError extends Error {}

async function pedir<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE()}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${getLectorConfig().key}`, Accept: 'application/json', ...init.headers },
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new LectorError('El lector de facturas no contestó. Probá de nuevo en un ratito.');
  }
  if (!res.ok) {
    const detalle = (await res.text().catch(() => '')).slice(0, 300);
    console.error(`[fotos-factura] ${path} → ${res.status} ${detalle}`);
    if (res.status === 401 || res.status === 403) throw new LectorError('El lector rechazó la clave (LLAMA_CLOUD_API_KEY). Avisale a quien administra el sistema.');
    if (res.status === 402 || res.status === 429) throw new LectorError('Se llegó al límite de lecturas del lector de facturas. Probá más tarde.');
    throw new LectorError(`El lector de facturas falló (${res.status}). Probá de nuevo en un ratito.`);
  }
  return (await res.json()) as T;
}

async function leerFoto(datos: Buffer, mime: string): Promise<unknown> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(datos)], { type: mime }), `factura.${mime === 'image/png' ? 'png' : 'jpg'}`);
  form.append('purpose', 'parse');
  const archivo = await pedir<{ id: string }>('/api/v1/beta/files', { method: 'POST', body: form });
  const trabajo = await pedir<{ id: string }>('/api/v2/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_input: archivo.id, configuration: { data_schema: ESQUEMA } }),
  });
  const desde = Date.now();
  let espera = 1000;
  for (;;) {
    const r = await pedir<{ status: string; extract_result?: unknown; error_message?: string }>(`/api/v2/extract/${trabajo.id}`, { method: 'GET' });
    if (r.status === 'COMPLETED') return r.extract_result ?? {};
    if (r.status === 'FAILED' || r.status === 'CANCELLED') {
      console.error(`[fotos-factura] lectura ${r.status}: ${r.error_message ?? ''}`);
      throw new LectorError('El lector no pudo con esta foto. Probá con una más nítida y derecha.');
    }
    if (Date.now() - desde > ESPERA_MAX_MS) throw new LectorError('El lector tardó demasiado. Probá de nuevo.');
    await new Promise((ok) => setTimeout(ok, espera));
    espera = Math.min(espera * 1.5, 5000);
  }
}

// ── De lo leído a la factura ──────────────────────────────────────────────

type Suelto = Record<string, unknown>;
const TIPOS = ['FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'FACTURA_X', 'NOTA_CREDITO', 'NOTA_DEBITO', 'TICKET', 'REMITO', 'OTRO'];

function aNumero(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const n = Number(String(v).replace(/[^0-9.,-]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}
const aTexto = (v: unknown, max: number): string | undefined => {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '';
  return s || undefined;
};
const aFecha = (v: unknown): string | undefined => {
  const s = aTexto(v, 10);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined;
};
/** Hasta 4 decimales y sin notación científica: es lo que acepta el contrato. */
const monto = (n: number | undefined) => (n === undefined ? undefined : String(Number(n.toFixed(4))));
const hoyAR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });

/**
 * Port de "Armar factura" del workflow de n8n. Devuelve null si no se leyó nada
 * que se parezca a una factura (ni proveedor, ni total, ni renglones).
 */
export function armarFactura(crudo: unknown, hash: string): FacturaLeida | null {
  const raiz = (crudo ?? {}) as Suelto;
  const d = ((raiz.data as Suelto) ?? raiz) as { proveedor?: Suelto; comprobante?: Suelto; montos?: Suelto; items?: unknown };
  const comp = d.comprobante ?? {};
  const m = d.montos ?? {};

  const total = aNumero(m.total);
  const proveedor = aTexto(d.proveedor?.nombre, 120);
  const cuit = aTexto(d.proveedor?.cuit, 20);
  const numero = aTexto(comp.numero, 40);
  const fecha = aFecha(comp.fechaEmision);
  const tipo = aTexto(comp.tipo, 20)?.toUpperCase().replace(/ /g, '_');

  const items = (Array.isArray(d.items) ? (d.items as Suelto[]) : [])
    .map((it) => {
      const cantidad = aNumero(it?.cantidad);
      const precio = aNumero(it?.precioUnitario);
      const subtotal = aNumero(it?.subtotal) ?? (cantidad !== undefined && precio !== undefined ? cantidad * precio : 0);
      return {
        descripcion: aTexto(it?.descripcion, 240) ?? '',
        cantidad: monto(cantidad),
        unidad: aTexto(it?.unidad, 20),
        precioUnitario: monto(precio),
        alicuotaIva: monto(aNumero(it?.alicuotaIva)),
        subtotal: monto(subtotal)!,
      };
    })
    .filter((it) => it.descripcion);

  if (!proveedor && !total && items.length === 0) return null;

  const faltantes: string[] = [];
  if (!total) faltantes.push('importe total');
  if (!numero) faltantes.push('número de comprobante');
  if (!fecha) faltantes.push('fecha de emisión');
  if (!tipo || !TIPOS.includes(tipo)) faltantes.push('tipo de comprobante');
  if (items.length === 0) faltantes.push('detalle de productos');

  // Los renglones suelen venir netos y el total con IVA: alcanza con que cierren
  // contra uno de los dos. Un aviso que salta siempre no lo lee nadie.
  const neto = aNumero(m.neto);
  const suma = items.reduce((a, it) => a + Number(it.subtotal), 0);
  const cierraCon = (base: number | undefined) => !!base && Math.abs(base - suma) <= Math.abs(base) * 0.05;
  const descuadra = items.length > 0 && !!total && !cierraCon(total) && !cierraCon(neto);

  const notas: string[] = [];
  if (descuadra) notas.push('los productos no suman el total');
  if (faltantes.length) notas.push(`no se leyó: ${faltantes.join(', ')}`);
  if (!numero) notas.push('el número es provisorio, poné el real si corresponde');

  const fechaFinal = fecha ?? hoyAR();
  return FacturaLeidaSchema.parse({
    adjunto: { hash },
    proveedor: { nombre: proveedor, cuit },
    comprobante: {
      tipo: tipo && TIPOS.includes(tipo) ? tipo : 'OTRO',
      puntoVenta: aTexto(comp.puntoVenta, 20),
      // Sin número se arma uno con la fecha y el total: la misma factura
      // fotografiada dos veces da el mismo y el duplicado se frena igual.
      numero: numero ?? `S/N-${fechaFinal}-${total ? Math.round(total) : hash.slice(0, 6)}`,
      fechaEmision: fechaFinal,
      fechaVencimiento: aFecha(comp.fechaVencimiento),
    },
    montos: {
      neto: monto(neto),
      ivaTotal: monto(aNumero(m.ivaTotal)),
      iva21: monto(aNumero(m.iva21)),
      iva10_5: monto(aNumero(m.iva10_5)),
      total: monto(total) ?? '0',
    },
    items,
    ocr: { confianza: Math.max(0.2, 0.85 - faltantes.length * 0.1 - (descuadra ? 0.25 : 0)), payload: crudo },
    observaciones: notas.length ? `Revisar: ${notas.join('; ')}` : undefined,
  });
}

// ── La foto ───────────────────────────────────────────────────────────────

export interface ImagenSubida {
  base64: string;
  mime: string;
}

function decodificar(img: ImagenSubida) {
  const datos = Buffer.from(img.base64, 'base64');
  const esJpg = datos[0] === 0xff && datos[1] === 0xd8;
  const esPng = datos.subarray(1, 4).toString('latin1') === 'PNG';
  if (!esJpg && !esPng) throw new ReglaNegocioError('El archivo no es una foto que se pueda abrir. Probá con otra.');
  return { datos, mime: esPng ? 'image/png' : 'image/jpeg', hash: createHash('sha256').update(datos).digest('hex') };
}

/** Todo menos los bytes. Es lo único que puede salir en un listado. */
const SIN_DATOS = { id: true, estado: true, error: true, facturaId: true, creadoAt: true, actualizadoAt: true } as const;

async function marcar(id: string, data: { estado: string; error?: string | null; facturaId?: string | null; datos?: Buffer }) {
  await prisma.fotoFactura.update({ where: { id }, data: { error: null, ...data, actualizadoAt: new Date() } });
}

// De a pocas a la vez: subir quince fotos juntas no tiene que tumbar el lector.
const EN_PARALELO = 3;
let corriendo = 0;
const cola: Array<() => void> = [];

async function procesar(id: string): Promise<void> {
  if (corriendo >= EN_PARALELO) await new Promise<void>((ok) => cola.push(ok));
  corriendo += 1;
  try {
    // Se renueva acá: el tiempo en la cola no cuenta como lectura colgada.
    const foto = await prisma.fotoFactura.update({
      where: { id },
      data: { actualizadoAt: new Date() },
      select: { datos: true, mime: true, hash: true, subidaPorId: true },
    });
    const crudo = await leerFoto(Buffer.from(foto.datos), foto.mime);
    const leida = armarFactura(crudo, foto.hash);
    if (!leida) throw new LectorError('En esta foto no se ve una factura. Probá con una más nítida y derecha.');
    const r = await crearFacturaLeida(leida, { origen: 'PROGRAMA_FOTO', fuente: 'foto-programa', usuarioId: foto.subidaPorId });
    await vincular(id, r.id, r.duplicate);
  } catch (e) {
    if (!(e instanceof LectorError)) console.error('[fotos-factura] no pude cargar la foto', id, e);
    const error = e instanceof LectorError ? e.message : 'No pude cargar la factura de esta foto. Probá de nuevo.';
    await marcar(id, { estado: 'FALLO', error }).catch(() => undefined);
  } finally {
    corriendo -= 1;
    cola.shift()?.();
  }
}

/**
 * Ata la foto a su factura. Si la factura ya existía y no tenía foto (todas las
 * que entraron por Telegram), se queda con ésta: volver a fotografiar una
 * factura vieja es la forma de sumarle la imagen.
 */
async function vincular(id: string, facturaId: string, yaExistia: boolean) {
  const yaTiene = yaExistia && (await prisma.fotoFactura.count({ where: { facturaId, estado: 'LISTA' } })) > 0;
  // La repetida no se guarda: los bytes ya están en la otra.
  await marcar(id, yaTiene ? { estado: 'DUPLICADA', facturaId, datos: Buffer.alloc(0) } : { estado: 'LISTA', facturaId });
}

export type EstadoFoto = {
  id: string;
  estado: 'LEYENDO' | 'LISTA' | 'FALLO' | 'DUPLICADA';
  error: string | null;
  facturaId: string | null;
  creadoAt: Date;
};

async function conColgadas(f: { id: string; estado: string; error: string | null; facturaId: string | null; creadoAt: Date; actualizadoAt: Date }): Promise<EstadoFoto> {
  const { actualizadoAt, ...resto } = f;
  if (f.estado === 'LEYENDO' && Date.now() - actualizadoAt.getTime() > COLGADA_MS && cola.length === 0) {
    const error = 'La lectura se cortó a la mitad. Tocá "Reintentar".';
    await marcar(f.id, { estado: 'FALLO', error });
    return { ...resto, estado: 'FALLO', error };
  }
  return resto as EstadoFoto;
}

export async function subirFoto(img: ImagenSubida, usuarioId: string): Promise<EstadoFoto> {
  const { datos, mime, hash } = decodificar(img);

  // La misma foto otra vez: no se lee de nuevo (cada lectura se paga).
  const ya = await prisma.facturaRecibida.findFirst({ where: { adjuntoHash: hash }, select: { id: true } });
  const base = { mime, hash, subidaPorId: usuarioId, bytes: datos.length };
  if (ya) {
    const foto = await prisma.fotoFactura.create({ data: { ...base, datos, estado: 'LEYENDO' }, select: SIN_DATOS });
    await vincular(foto.id, ya.id, true);
    return estadoFoto(foto.id);
  }
  const enCurso = await prisma.fotoFactura.findFirst({ where: { hash, estado: { in: ['LEYENDO', 'FALLO'] } }, select: { id: true, estado: true } });
  if (enCurso) {
    if (enCurso.estado === 'FALLO') return reintentarFoto(enCurso.id);
    return estadoFoto(enCurso.id);
  }

  const foto = await prisma.fotoFactura.create({ data: { ...base, datos }, select: SIN_DATOS });
  void procesar(foto.id);
  return conColgadas(foto);
}

export async function estadoFoto(id: string): Promise<EstadoFoto> {
  const f = await prisma.fotoFactura.findUnique({ where: { id }, select: SIN_DATOS });
  if (!f) throw new ReglaNegocioError('Esa foto ya no está.');
  return conColgadas(f);
}

/** Las que quedaron sin terminar: para retomarlas si se cerró la pantalla. */
export async function fotosPendientes(): Promise<EstadoFoto[]> {
  const fs = await prisma.fotoFactura.findMany({
    where: { estado: { in: ['LEYENDO', 'FALLO'] }, facturaId: null },
    select: SIN_DATOS,
    orderBy: { creadoAt: 'asc' },
    take: 50,
  });
  return Promise.all(fs.map(conColgadas));
}

async function exigirFallida(id: string) {
  // El cambio de estado es la traba: dos toques seguidos no leen dos veces.
  const r = await prisma.fotoFactura.updateMany({
    where: { id, estado: 'FALLO', facturaId: null },
    data: { estado: 'LEYENDO', error: null, actualizadoAt: new Date() },
  });
  if (r.count === 0) throw new ReglaNegocioError('Esa foto ya se está leyendo o ya se cargó.');
}

export async function reintentarFoto(id: string): Promise<EstadoFoto> {
  await exigirFallida(id);
  void procesar(id);
  return estadoFoto(id);
}

/** El lector no pudo: se abre una factura vacía con la foto al lado para completarla. */
export async function completarAMano(id: string, usuarioId: string): Promise<EstadoFoto> {
  await exigirFallida(id);
  try {
    const { hash } = await prisma.fotoFactura.findUniqueOrThrow({ where: { id }, select: { hash: true } });
    const fecha = hoyAR();
    const r = await crearFacturaLeida(
      FacturaLeidaSchema.parse({
        adjunto: { hash },
        comprobante: { numero: `S/N-${fecha}-${randomUUID().slice(0, 6)}`, fechaEmision: fecha },
        montos: { total: '0' },
        ocr: { confianza: 0 },
        observaciones: 'Completar mirando la foto.',
      }),
      { origen: 'PROGRAMA_FOTO', fuente: 'foto-a-mano', usuarioId },
    );
    await vincular(id, r.id, r.duplicate);
  } catch (e) {
    await marcar(id, { estado: 'FALLO', error: 'No pude abrir la factura. Probá de nuevo.' });
    throw e;
  }
  return estadoFoto(id);
}

export async function descartarFoto(id: string): Promise<void> {
  const r = await prisma.fotoFactura.deleteMany({ where: { id, estado: 'FALLO', facturaId: null } });
  if (r.count === 0) throw new ReglaNegocioError('Esa foto no se puede descartar: se está leyendo o ya es de una factura.');
}

export async function imagenDeFoto(id: string) {
  const f = await prisma.fotoFactura.findUnique({ where: { id }, select: { datos: true, mime: true } });
  if (!f || f.datos.length === 0) return null;
  return { datos: Buffer.from(f.datos), mime: f.mime };
}

export function fotosDeFactura(facturaId: string) {
  return prisma.fotoFactura.findMany({
    where: { facturaId, estado: 'LISTA' },
    select: { id: true, creadoAt: true },
    orderBy: [{ orden: 'asc' }, { creadoAt: 'asc' }],
  });
}

/** Sumarle una foto a una factura que ya está: una segunda hoja, o una vieja de Telegram. No se lee. */
export async function sumarFoto(facturaId: string, img: ImagenSubida, usuarioId: string) {
  const { datos, mime, hash } = decodificar(img);
  const f = await prisma.facturaRecibida.findUnique({ where: { id: facturaId }, select: { id: true } });
  if (!f) throw new ReglaNegocioError('Esa factura ya no está.');
  const fotos = await prisma.fotoFactura.findMany({ where: { facturaId, estado: 'LISTA' }, select: { hash: true } });
  if (fotos.some((x) => x.hash === hash)) throw new ReglaNegocioError('Esa foto ya está en esta factura.');
  if (fotos.length >= 10) throw new ReglaNegocioError('Esta factura ya tiene 10 fotos.');
  const foto = await prisma.fotoFactura.create({
    data: { facturaId, estado: 'LISTA', mime, datos, hash, bytes: datos.length, orden: fotos.length, subidaPorId: usuarioId },
    select: { id: true },
  });
  await recordAudit({
    tabla: 'facturas_recibidas',
    registroId: facturaId,
    accion: 'UPDATE',
    usuarioId,
    valorNuevo: { fotoSumada: foto.id },
    contexto: { fuente: 'foto-programa' },
  });
  return foto;
}
