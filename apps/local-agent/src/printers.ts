/**
 * Drivers de impresoras del local — EPSON TM-T20II (térmica) + Lexmark E460 (láser).
 *
 * La térmica habla ESC/POS sobre TCP:9100 — usamos `node-thermal-printer`.
 * La láser usa CUPS / driver del SO — emulamos con Puppeteer (HTML→PDF→imprimir),
 * pero por ahora dejamos un stub.
 */

import { ThermalPrinter, PrinterTypes, CharacterSet } from 'node-thermal-printer';

/**
 * Las 3 comanderas físicas del local Santa Teresita:
 *   - MOSTRADOR (Comandera 1) — todos los pedidos cobrados en mostrador
 *   - DELIVERY  (Comandera 2) — todos los pedidos de delivery propio (TELEFONO/WHATSAPP)
 *   - COCINA    (Comandera 3) — pedidos que requieren preparación caliente +
 *                                todos los de apps externas (RAPPI / PYA / MELI / DELIVERATE)
 */
export type DestinoImpresora = 'MOSTRADOR' | 'DELIVERY' | 'COCINA';

export interface PrinterConfig {
  destino: DestinoImpresora;
  host: string;
  port: number;
  width: number;
  activa: boolean;
}

const DEFAULTS: Record<DestinoImpresora, { host: string; port: number; width: number; activa: boolean }> = {
  MOSTRADOR: { host: '192.168.1.50', port: 9100, width: 42, activa: true },
  DELIVERY: { host: '192.168.1.51', port: 9100, width: 42, activa: true },
  COCINA: { host: '192.168.1.52', port: 9100, width: 42, activa: true },
};

// Cache de la config — el agent la pisa en cada poll usando setPrinterConfig().
// Si nunca se llamó, fallback a DEFAULTS.
const runtimeConfig: Record<DestinoImpresora, PrinterConfig> = {
  MOSTRADOR: { ...DEFAULTS.MOSTRADOR, destino: 'MOSTRADOR' },
  DELIVERY: { ...DEFAULTS.DELIVERY, destino: 'DELIVERY' },
  COCINA: { ...DEFAULTS.COCINA, destino: 'COCINA' },
};

/**
 * Actualiza la config en memoria (la llama el agent al recibir nueva config
 * desde la API). El agent re-fetcha en cada poll, así que cambios desde el
 * panel admin se reflejan en ~2-5 segundos.
 */
export function setPrinterConfig(cfg: Partial<Record<DestinoImpresora, PrinterConfig>>): void {
  for (const k of ['MOSTRADOR', 'DELIVERY', 'COCINA'] as const) {
    const incoming = cfg[k];
    if (incoming) runtimeConfig[k] = { ...incoming, destino: k };
  }
}

export function getPrinterConfig(destino: DestinoImpresora): PrinterConfig {
  return runtimeConfig[destino];
}

/**
 * Sanitiza texto del usuario/cliente antes de mandarlo a la comandera.
 * ESC/POS es binario: los bytes de control (< 0x20, 0x7F) son COMANDOS, no
 * texto. Un pedido cuyo nombre/dirección/indicaciones traiga esos bytes (un
 * cliente o un webhook de RAPPI/PYA puede inyectarlos) podría cortar el ticket,
 * resetear la impresora o abrir la gaveta. Los reemplazamos por espacio.
 * Seguridad: ESC/POS command injection.
 */
function limpiar(s: unknown): string {
  // Reemplaza bytes de control 0x00-0x1F y 0x7F (comandos ESC/POS) por espacio.
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\x00-\x1f\x7f]/g, ' ');
}

const ASCII_MAP: Record<string, string> = {
  '¿': '?', '¡': '!', '€': 'EUR', '°': 'o', º: 'o', ª: 'a',
  '–': '-', '—': '-', '«': '"', '»': '"', '…': '...',
  '‘': "'", '’': "'", '“': '"', '”': '"',
};

/**
 * Transcribe texto a ASCII puro (< 0x80). Necesario para comanderas cuya página
 * de códigos activa NO es la latina (PC850) sino una multibyte tipo CJK: ahí
 * cada byte alto (acento á/é/í/ó/ú/ñ) se interpreta como el PRIMER byte de un
 * glifo de 2 bytes → imprime un símbolo raro (ej. "徢") Y se COME el carácter
 * siguiente (por eso "Teléfono" salía "Tel徢ono", sin la 'f'). Mandando solo
 * ASCII ningún byte dispara ese modo. Fold: é→e, ñ→n, ó→o, ¿→?, «»→", …→...
 */
function ascii(s: unknown): string {
  return limpiar(s)
    .normalize('NFKD') // é → e + ´ (marca combinada) ; ñ → n + ~
    .replace(/[̀-ͯ]/g, '') // borra las marcas diacríticas combinadas
    // eslint-disable-next-line no-control-regex
    .replace(/[^\x20-\x7e]/g, (c) => ASCII_MAP[c] ?? ''); // resto no-ASCII → mapa o se descarta
}

/**
 * La impresora no contestó: NO se imprimió nada, reintentar es seguro.
 *
 * Es el caso del corte de luz mientras la comandera está apagada.
 */
export class ImpresoraOffline extends Error {
  readonly reintentable = true;
  constructor(destino: string, host: string, port: number) {
    super(`La comandera ${destino} no responde en ${host}:${port} (¿apagada o sin red?)`);
    this.name = 'ImpresoraOffline';
  }
}

/**
 * Se conectó y falló DESPUÉS de empezar a mandar los bytes: no sabemos si el
 * papel salió. NO se reintenta.
 *
 * ─── Por qué esto importa ────────────────────────────────────────────────
 *
 * La cola reintenta hasta 5 veces y el agente polea cada 3 segundos. Una
 * comandera que imprime el ticket y después corta la conexión —exactamente lo
 * que pasa cuando vuelve la luz y la impresora se resetea a mitad de un
 * trabajo— hacía que `execute()` rechazara DESPUÉS de que el papel ya había
 * salido. El agente lo reportaba como ERROR, la API lo devolvía a PENDIENTE, y
 * el mismo pedido salía de nuevo. Cinco intentos en quince segundos: el mismo
 * pedido impreso hasta 5 veces.
 *
 * Incidente real: corte de luz del 28/08/2026, pedidos duplicados y
 * triplicados en la comandera de cocina.
 *
 * Ante la duda preferimos NO imprimir de más: un ticket que falta se ve (queda
 * en ERROR en el panel y se re-imprime con un click desde la venta), uno
 * duplicado se cuela a la cocina y se cocina dos veces.
 */
export class ImpresionIncierta extends Error {
  readonly reintentable = false;
  constructor(destino: string, causa: string) {
    super(
      `La comandera ${destino} cortó la conexión durante la impresión (${causa}). ` +
        `Puede haber salido el ticket o no — no se reintenta solo para no duplicarlo. ` +
        `Fijate el papel y, si no salió, re-imprimí desde la venta.`,
    );
    this.name = 'ImpresionIncierta';
  }
}

/**
 * Manda el trabajo a la comandera distinguiendo los dos tipos de falla.
 *
 * El chequeo de conexión previo es lo que permite separarlas: si la impresora
 * no está, sabemos que no se imprimió nada y el reintento es gratis. Si estaba
 * y falló, ya le mandamos bytes y no podemos saber qué pasó con el papel.
 */
async function ejecutar(printer: ThermalPrinter, destino: DestinoImpresora): Promise<void> {
  const cfg = runtimeConfig[destino];
  let conectada = false;
  try {
    conectada = await printer.isPrinterConnected();
  } catch {
    conectada = false;
  }
  if (!conectada) throw new ImpresoraOffline(destino, cfg.host, cfg.port);

  try {
    await printer.execute();
  } catch (e) {
    throw new ImpresionIncierta(destino, e instanceof Error ? e.message : String(e));
  }
}

export function makePrinter(destino: DestinoImpresora): ThermalPrinter {
  const cfg = runtimeConfig[destino];
  return new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: `tcp://${cfg.host}:${cfg.port}`,
    characterSet: CharacterSet.PC850_MULTILINGUAL,
    removeSpecialCharacters: false,
    options: { timeout: 5000 },
  });
}

/**
 * Ficha del producto que acompaña a cada item impreso. La arma la API
 * (`fichaProductoItem` en services/impresion.ts) leyendo el producto vivo.
 */
interface FichaItem {
  /** Marca del producto (ej. "La Pastelera"). */
  marca?: string;
  /** Presentación (ej. "3 unidades", "12 unidades", "500 g"). */
  presentacion?: string;
  /** El producto es apto celíacos (categoría "Sin TACC" del catálogo). */
  sinTacc?: boolean;
}

/**
 * Imprime la ficha del producto justo debajo del nombre del item:
 *
 *     ## 2  Empanadas
 *           La Pastelera · 3 unidades
 *           ** SIN TACC **
 *
 * SIN TACC va destacado (bold + invertido) porque es información de seguridad
 * alimentaria: en cocina evita la contaminación cruzada y en el mostrador le
 * confirma al cliente celíaco que se lleva lo correcto.
 *
 * @param txt      saneador según destino (`limpiar` normal, `ascii` en DELIVERY).
 * @param sangria  indentación, para alinearla con los modificadores del ticket.
 */
function imprimirFichaItem(
  printer: ThermalPrinter,
  item: FichaItem,
  txt: (s: string) => string,
  sangria: string,
): void {
  const detalle = [item.marca, item.presentacion].filter(Boolean).join(' · ');
  if (detalle) printer.println(txt(`${sangria}${detalle}`));
  if (item.sinTacc) {
    printer.bold(true);
    printer.invert(true);
    printer.println(txt(`${sangria}** SIN TACC **`));
    printer.invert(false);
    printer.bold(false);
  }
}

export interface ComandaPayload {
  numeroOrden: number;
  /**
   * ID global de la venta (lo que aparece en /admin/ventas en el programa).
   * Distinto del `numeroOrden` que es el correlativo del turno (sirve para
   * contar pedidos del día). Se imprime chiquito al pie para que la encargada
   * pueda buscar el pedido en el programa cuando le acercan el ticket.
   */
  numeroVenta?: number;
  hora: string;
  canal: string;
  items: Array<{
    cantidad: string;
    nombre: string;
    modificadores: string[];
    observacion?: string;
    parteDeCombo?: string;
    /** Importes por línea. Opcionales: comandas viejas encoladas no los traen. */
    precioUnitario?: string;
    subtotal?: string;
    /** Ficha del producto — ver FichaItem. */
    marca?: string;
    presentacion?: string;
    sinTacc?: boolean;
  }>;
  /** Total del pedido — se imprime GRANDE al pie de la comanda. */
  total?: string;
  pcOrigen: string;
  esCancelada?: boolean;
  esReimpresion?: boolean;
  /**
   * Datos del cliente cuando la venta es delivery. Si están presentes, la comanda
   * los imprime debajo del listado de items para que la cocinera/encargada vea a
   * dónde va el pedido al despacharlo.
   */
  delivery?: {
    clienteNombre?: string;
    clienteTelefono?: string;
    direccion?: string;
    indicaciones?: string;
    horaPrometida?: string;
    /** Quién entrega el pedido: "Damián", "DELIVERATE", "PEDIDOS YA", etc. */
    repartidor?: string;
  };
  /**
   * Estado de pago del pedido — SIEMPRE en la comanda de cocina, debajo del
   * repartidor. La cocina/encargada ve de un vistazo si el pedido ya está
   * cobrado (`PAGADO: <método>`) o va a cobrar (`A COBRAR`).
   */
  pago?: { estado: 'PAGADO' | 'A_COBRAR'; metodo?: string };
  /** Pedido de RAPPI: si viene, la comanda sale con el formato de RAPPI. */
  rappi?: ComandaRappi;
}

/** Ver `datosComandaRappi` en apps/api/src/services/impresion.ts. */
export interface ComandaRappi {
  cliente: string;
  idOrden: string;
  restaurante: string | null;
  plataforma: string | null;
  fechaOrden: string | null;
  programadoPara: string | null;
  retiraCliente: boolean;
  items: Array<{ cantidad: number; nombre: string; importe: number; detalles: string[]; comentario: string | null }>;
  cantidadProductos: number;
  subtotal: number;
  descuentos: number;
  totalSugerido: number;
}

/** "$28.000" (sin centavos si es entero, como el ticket de RAPPI). */
function plataRappi(n: number): string {
  const entero = Math.abs(n - Math.round(n)) < 0.005;
  return `$${n.toLocaleString('es-AR', {
    minimumFractionDigits: entero ? 0 : 2,
    maximumFractionDigits: entero ? 0 : 2,
  })}`;
}

/**
 * Comanda de un pedido de RAPPI con el MISMO formato que el ticket de la
 * tablet de RAPPI (foto de la encargada, 22/11), pero en UN solo papel: antes
 * salían dos (el detalle con precios y el "verificá los productos").
 *
 * Parte 1: "Rappi", cliente, ID en recuadro, restaurante / plataforma / fecha,
 * recuadro DETALLE ORDEN · PRODUCTOS:N, ítems con importe, Subtotal y
 * "Total sugerido a facturar".
 * Al pie: cliente, ID y restaurante otra vez, y nuestro nº de pedido. La
 * parte "VERIFICA LOS PRODUCTOS" de la tablet NO va (pedido del 22/11).
 *
 * Lo que agrega el sistema, al pie y chico: nº de pedido del turno y nº de
 * venta del programa. Cancelada y reimpresión, como en la comanda común.
 * Los bordes son ASCII a propósito: los caracteres de caja dependen de la
 * página de códigos de cada comandera.
 */
async function imprimirComandaRappi(
  payload: ComandaPayload & { rappi: ComandaRappi },
  destino: DestinoImpresora,
): Promise<void> {
  const r = payload.rappi;
  const printer = makePrinter(destino);
  const width = getPrinterConfig(destino).width;
  // La comandera de DELIVERY tiene una página de códigos que no soporta acentos.
  const txt = destino === 'DELIVERY' ? ascii : limpiar;
  const borde = `+${'-'.repeat(width - 2)}+`;
  /** "| DETALLE ORDEN          PRODUCTOS:12 |" */
  const enCaja = (izq: string, der: string): string => {
    const dentro = width - 4;
    const i = txt(izq).slice(0, Math.max(0, dentro - der.length - 1));
    return `| ${i}${' '.repeat(Math.max(1, dentro - i.length - der.length))}${der} |`;
  };
  const centradoEnCaja = (t: string): string => {
    const dentro = width - 2;
    const c = txt(t).slice(0, dentro);
    const izq = Math.floor((dentro - c.length) / 2);
    return `|${' '.repeat(izq)}${c}${' '.repeat(dentro - c.length - izq)}|`;
  };
  /** Parte `t` en renglones de `ancho`, cortando en espacios. */
  const partir = (t: string, ancho: number): string[] => {
    const out: string[] = [];
    let resto = t.trim();
    while (resto.length > ancho) {
      let corte = resto.lastIndexOf(' ', ancho);
      if (corte < ancho / 2) corte = ancho;
      out.push(resto.slice(0, corte).trimEnd());
      resto = resto.slice(corte).trim();
    }
    if (resto) out.push(resto);
    return out;
  };
  /** Texto a la izquierda y monto pegado al margen; si no entra, el texto sigue abajo. */
  const linea = (izq: string, der: string): void => {
    const [primera = '', ...resto] = partir(txt(izq), width - der.length - 1);
    printer.println(`${primera}${' '.repeat(Math.max(1, width - primera.length - der.length))}${der}`);
    for (const r2 of partir(resto.join(' '), width - 3)) printer.println(`   ${r2}`);
  };

  printer.alignCenter();
  if (payload.esCancelada) {
    printer.bold(true);
    printer.invert(true);
    printer.setTextSize(2, 2);
    printer.println(' CANCELADA ');
    printer.setTextNormal();
    printer.invert(false);
    printer.bold(false);
    printer.newLine();
  }
  if (payload.esReimpresion) {
    printer.bold(true);
    printer.println(txt('*** REIMPRESIÓN ***'));
    printer.bold(false);
  }

  // ── Parte 1: detalle de la orden ───────────────────────────────────────
  printer.bold(true);
  printer.setTextSize(2, 2);
  printer.println('Rappi');
  printer.setTextNormal();
  printer.newLine();
  printer.setTextQuadArea();
  // setTextQuadArea apaga la negrita (es ESC ! con el bit de negrita en 0).
  printer.bold(true);
  printer.println(txt(r.cliente).slice(0, Math.floor(width / 2)));
  printer.setTextNormal();
  printer.bold(false);
  printer.newLine();

  printer.alignLeft();
  printer.println(borde);
  printer.setTextDoubleHeight();
  printer.println(centradoEnCaja(`ID ${r.idOrden}`));
  printer.setTextNormal();
  printer.println(borde);
  if (r.restaurante) printer.println(txt(`Restaurante: ${r.restaurante}`));
  if (r.plataforma) printer.println(txt(`Plataforma: ${r.plataforma}`));
  if (r.fechaOrden) printer.println(txt(`Fecha orden: ${r.fechaOrden}`));
  if (r.programadoPara) {
    printer.bold(true);
    printer.println(txt(`Programado para: ${r.programadoPara}`));
    printer.bold(false);
  }
  if (r.retiraCliente) {
    printer.bold(true);
    printer.invert(true);
    printer.println(' RETIRA EL CLIENTE ');
    printer.invert(false);
    printer.bold(false);
  }
  printer.newLine();

  printer.println(borde);
  printer.bold(true);
  printer.println(enCaja('DETALLE ORDEN', `PRODUCTOS:${r.cantidadProductos}`));
  printer.bold(false);
  printer.println(borde);
  for (const it of r.items) {
    linea(`${it.cantidad}x ${it.nombre}`, plataRappi(it.importe));
    for (const d of it.detalles) printer.println(txt(`   + ${d}`));
    if (it.comentario) {
      printer.bold(true);
      printer.println(txt(`   Nota: ${it.comentario}`));
      printer.bold(false);
    }
  }
  printer.println('-'.repeat(width));
  linea('Subtotal', plataRappi(r.subtotal));
  if (r.descuentos > 0) linea('Descuentos', `-${plataRappi(r.descuentos)}`);
  printer.bold(true);
  linea('Total sugerido a facturar', plataRappi(r.totalSugerido));
  printer.bold(false);
  printer.println('='.repeat(width));
  printer.newLine();
  printer.newLine();

  // ── Pie: cliente, ID y restaurante de nuevo, y nuestro nº de pedido ────
  // El "VERIFICA LOS PRODUCTOS" con casilleros se sacó a pedido de la
  // encargada (22/11): no lo usan.
  printer.alignCenter();
  printer.println(txt(r.cliente));
  printer.println(txt(`ID ${r.idOrden}`));
  if (r.restaurante) printer.println(txt(r.restaurante));
  // Lo nuestro: para buscarlo en el programa.
  printer.println(
    txt(
      `Pedido #${String(payload.numeroOrden).padStart(3, '0')} · ${payload.hora}` +
        (payload.numeroVenta != null ? ` · Venta #${payload.numeroVenta}` : ''),
    ),
  );
  printer.alignLeft();
  printer.newLine();
  printer.cut();

  await ejecutar(printer, destino);
}

/**
 * Renderiza una comanda (mostrador / delivery / cocina).
 * El destino se pasa como argumento porque la misma comanda puede ir a
 * múltiples impresoras según las reglas de routing (ver `determinarDestinos`
 * en apps/api/src/services/impresion.ts).
 *
 * Compatible con EPSON TM-T20II (80mm, 42 chars).
 */
export async function imprimirComanda(
  payload: ComandaPayload,
  destino: DestinoImpresora = 'COCINA',
): Promise<void> {
  if (payload.rappi) {
    await imprimirComandaRappi(payload as ComandaPayload & { rappi: ComandaRappi }, destino);
    return;
  }
  const printer = makePrinter(destino);
  const width = getPrinterConfig(destino).width;
  /** "  2 x $1.500,00          $3.000,00" — importe pegado al margen derecho. */
  const dosColumnas = (izq: string, der: string): string => {
    const hueco = Math.max(1, width - izq.length - der.length);
    return `${izq}${' '.repeat(hueco)}${der}`;
  };

  printer.alignCenter();
  printer.setTextDoubleHeight();
  printer.setTextSize(1, 1);
  printer.println('SANTA TERESITA PASTAS');
  printer.setTextNormal();
  printer.drawLine();
  printer.newLine();

  if (payload.esCancelada) {
    // A TAMAÑO GRANDE a propósito: en normal, un ticket cancelado se confunde
    // con uno bueno de un vistazo, y en cocina eso significa despachar un
    // pedido que no existe.
    //
    // setTextSize(2,2) = 3x ancho y alto (ESC/POS codifica los multiplicadores
    // 1..8 como 0..7). A 3x, en papel de 80mm —42 columnas normales— entran
    // ~14 caracteres: "CANCELADA" son 9 y entra cómodo. El "*** CANCELADA ***"
    // de antes son 17 y se partiría en dos líneas, que se lee peor que el
    // original. Por eso el texto se acorta al agrandarlo.
    printer.bold(true);
    printer.invert(true);
    printer.setTextSize(2, 2);
    printer.println(' CANCELADA ');
    printer.setTextNormal();
    printer.invert(false);
    printer.bold(false);
    printer.drawLine();
    printer.newLine();
  }

  // Header con el número de orden grande. Antes mostraba "COMANDA" como
  // título y debajo el número; ahora dejamos solo el número en doble tamaño
  // para que la cocinera/encargada lo vea de un golpe. La etiqueta de
  // reimpresión sí queda (chica) por encima cuando aplica.
  if (payload.esReimpresion) {
    printer.bold(true);
    printer.println('*** REIMPRESIÓN ***');
    printer.bold(false);
  }
  printer.setTextSize(3, 3);
  printer.bold(true);
  printer.println(`# ${String(payload.numeroOrden).padStart(3, '0')}`);
  printer.bold(false);
  printer.setTextNormal();
  printer.newLine();

  printer.alignLeft();
  printer.println(`Hora pedido: ${payload.hora}`);
  printer.println(`Canal:       ${payload.canal}`);
  printer.drawLine();
  printer.newLine();

  for (const item of payload.items) {
    printer.setTextDoubleHeight();
    printer.bold(true);
    printer.println(`## ${item.cantidad}  ${limpiar(item.nombre)}`);
    printer.bold(false);
    printer.setTextNormal();
    imprimirFichaItem(printer, item, limpiar, '      ');
    for (const m of item.modificadores) {
      printer.println(`           > ${limpiar(m)}`);
    }
    // Importe de la línea. La cocinera usa esta comanda como referencia para el
    // envío o para un pedido que se entrega en el local, así que necesita ver
    // el unitario y el total por cantidad.
    if (item.subtotal) {
      const izq = item.precioUnitario
        ? `   ${item.cantidad} x $${formatARS(item.precioUnitario)}`
        : '   Importe';
      printer.println(dosColumnas(izq, `$${formatARS(item.subtotal)}`));
    }
    if (item.observacion) {
      // Observación GRANDE en la comanda — la cocinera tiene que verla a metros.
      printer.newLine();
      printer.bold(true);
      printer.invert(true);
      printer.setTextDoubleHeight();
      printer.setTextSize(2, 2);
      printer.println(`>> ${limpiar(item.observacion).toUpperCase()}`);
      printer.setTextNormal();
      printer.invert(false);
      printer.bold(false);
    }
    if (item.parteDeCombo) {
      printer.println(`           > (promo: ${item.parteDeCombo})`);
    }
    printer.newLine();
  }

  // Total del pedido, grande y contra el margen derecho. Va debajo de los
  // productos para que sirva de referencia de cobro al despachar.
  if (payload.total) {
    printer.drawLine();
    printer.alignRight();
    printer.bold(true);
    printer.setTextDoubleHeight();
    printer.println(`TOTAL: $${formatARS(payload.total)}`);
    printer.setTextNormal();
    printer.bold(false);
    printer.alignLeft();
    printer.newLine();
  }

  // Datos del cliente para delivery — los imprimimos GRANDES al final para que
  // se vean al despachar el pedido. La cocinera puede usarlos para coordinar.
  if (payload.delivery) {
    const d = payload.delivery;
    printer.drawLine();
    printer.bold(true);
    printer.invert(true);
    printer.println(' DELIVERY ');
    printer.invert(false);
    printer.bold(false);
    printer.newLine();
    if (d.clienteNombre) {
      printer.bold(true);
      printer.println(`Cliente:  ${limpiar(d.clienteNombre)}`);
      printer.bold(false);
    }
    if (d.clienteTelefono) {
      printer.println(`Tel:      ${limpiar(d.clienteTelefono)}`);
    }
    if (d.direccion) {
      printer.bold(true);
      printer.setTextDoubleHeight();
      printer.println(limpiar(d.direccion));
      printer.setTextNormal();
      printer.bold(false);
    }
    if (d.indicaciones) {
      printer.println(`Ref: ${limpiar(d.indicaciones)}`);
    }
    if (d.horaPrometida) {
      printer.println(`Hora prometida: ${d.horaPrometida}`);
    }
    if (d.repartidor) {
      printer.bold(true);
      printer.println(`Repartidor: ${limpiar(d.repartidor)}`);
      printer.bold(false);
    }
    printer.newLine();
  }

  // Estado de pago — SIEMPRE (para delivery queda justo debajo del repartidor;
  // para mostrador/take-away sale igual). La cocina ve si está cobrado o no.
  if (payload.pago) {
    printer.bold(true);
    printer.setTextDoubleHeight();
    if (payload.pago.estado === 'PAGADO') {
      printer.println(`PAGADO: ${limpiar(payload.pago.metodo ?? '')}`);
    } else {
      printer.println('>> A COBRAR');
    }
    printer.setTextNormal();
    printer.bold(false);
    printer.newLine();
  }

  printer.drawLine();
  printer.alignLeft();
  printer.println(`${payload.pcOrigen}  ·  ${payload.hora}`);
  if (payload.numeroVenta != null) {
    printer.alignCenter();
    printer.println(`Venta #${payload.numeroVenta} en el programa`);
    printer.alignLeft();
  }
  printer.newLine();
  printer.cut();

  await ejecutar(printer, destino);
}

export interface TicketClientePayload {
  numeroVenta: number;
  numeroOrden: number;
  cliente: string;
  vendedor: string;
  pcOrigen: string;
  /** Items con valores numéricos como string sin formatear (ej: "1234.56"). */
  items: Array<{
    cantidad: string;
    nombre: string;
    /** Sabor/tipo elegido (ej. "Carne", "Salsa Príncipe"). Sale debajo del nombre. */
    modificadores?: string[];
    observacion?: string;
    precio: string;
    subtotal: string;
    marca?: string;
    presentacion?: string;
    sinTacc?: boolean;
  }>;
  subtotal: string;
  descuento?: { pct: number; monto: string } | null;
  total: string;
  pago: { metodo: string; recibido?: string; cambio?: string };
  /** Quién va a entregar el pedido (si es delivery). "Damián", "DELIVERATE",
   *  "PEDIDOS YA", etc. Sale en la misma sección que el método de pago. */
  repartidor?: string;
  /** ISO date string. El renderer lo formatea como DD/MM/YYYY HH:MM:SS en TZ AR. */
  fecha: string;
}

// ── Helpers de formato ────────────────────────────────────────────────

/** "1234.56" → "1.234,56" (formato argentino). Acepta number o string. */
function formatARS(v: string | number): string {
  const n = typeof v === 'number' ? v : Number(v);
  if (!isFinite(n)) return String(v);
  return n.toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** ISO o Date → "DD/MM/YYYY HH:MM:SS" en TZ Argentina. */
function formatFechaAR(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (isNaN(d.getTime())) return String(input);
  return d
    .toLocaleString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
    .replace(',', '');
}

/**
 * Línea tabular de 4 columnas para tickets de 42 chars de ancho.
 * Layout: Cant(5) ' ' Desc(15) ' ' Unitario(9) ' ' Monto(10) = 42.
 * Si la descripción excede los 15 chars la truncamos con '…'.
 */
function rowTabular(
  cant: string,
  desc: string,
  unitario: string,
  monto: string,
  width = 42,
): string[] {
  const CANT_W = 5;
  const UNIT_W = 9;
  const MONTO_W = 10;
  const DESC_W = width - CANT_W - UNIT_W - MONTO_W - 3;
  const cantStr = cant.length > CANT_W ? cant.slice(0, CANT_W) : cant.padEnd(CANT_W);
  const unitStr = unitario.padStart(UNIT_W).slice(-UNIT_W);
  const montoStr = monto.padStart(MONTO_W).slice(-MONTO_W);
  // Si nombre es largo, partimos a 2 líneas: la primera con cant/unit/monto,
  // la segunda solo el resto del nombre indentado.
  if (desc.length <= DESC_W) {
    return [`${cantStr} ${desc.padEnd(DESC_W)} ${unitStr} ${montoStr}`];
  }
  const head = desc.slice(0, DESC_W);
  const tail = desc.slice(DESC_W).slice(0, DESC_W); // máximo 2 líneas
  return [
    `${cantStr} ${head} ${unitStr} ${montoStr}`,
    `${' '.repeat(CANT_W)} ${tail.padEnd(DESC_W)}${' '.repeat(UNIT_W + MONTO_W + 2)}`,
  ];
}

export async function imprimirTicketCliente(payload: TicketClientePayload): Promise<void> {
  const printer = makePrinter('MOSTRADOR');

  // ── Header ──
  printer.alignCenter();
  printer.bold(true);
  printer.println('Santa Teresita Pastas');
  printer.bold(false);
  printer.println('Av. 44 e. 12 y Plaza Paso');
  printer.drawLine();

  // ── Datos venta ──
  printer.alignLeft();
  printer.println(`Venta: ${payload.numeroVenta}`);
  printer.println(`Cliente: ${limpiar(payload.cliente)}`);
  printer.println(`Vendedor: ${limpiar(payload.vendedor)}`);
  printer.drawLine();

  // ── Tabla de items ──
  printer.println(rowTabular('Cant.', 'Descripción', 'Unitario', 'Monto')[0]!);
  printer.newLine();
  for (const it of payload.items) {
    const lineas = rowTabular(
      it.cantidad,
      limpiar(it.nombre),
      formatARS(it.precio),
      formatARS(it.subtotal),
    );
    for (const linea of lineas) printer.println(linea);
    imprimirFichaItem(printer, it, limpiar, '      ');
    // Sabor/tipo elegido — debajo del item, indentado ("  > Carne").
    for (const m of it.modificadores ?? []) {
      printer.println(`      > ${limpiar(m)}`);
    }
    if (it.observacion) {
      printer.println(`      * ${limpiar(it.observacion)}`);
    }
  }
  printer.drawLine();

  // ── Totales ──
  printer.alignRight();
  printer.println(`Subtotal: $${formatARS(payload.subtotal)}`);
  if (payload.descuento) {
    printer.println(
      `-> Descuento ${payload.descuento.pct}% (-${payload.descuento.pct},00 %)`,
    );
  }
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(`TOTAL: $${formatARS(payload.total)}`);
  printer.setTextNormal();
  printer.bold(false);
  printer.newLine();

  // ── Método de pago + repartidor (delivery) ──
  // Repartidor sale en la misma sección que la forma de pago para que la
  // encargada los vea juntos al despachar el pedido.
  printer.alignLeft();
  printer.println(`Forma de pago: ${payload.pago.metodo}`);
  if (payload.pago.recibido) {
    printer.println(`Recibí: $${formatARS(payload.pago.recibido)}`);
  }
  if (payload.pago.cambio && Number(payload.pago.cambio) > 0) {
    printer.println(`Cambio: $${formatARS(payload.pago.cambio)}`);
  }
  if (payload.repartidor) {
    printer.bold(true);
    printer.println(`Repartidor: ${limpiar(payload.repartidor)}`);
    printer.bold(false);
  }
  printer.newLine();

  // ── Pie ──
  printer.alignCenter();
  printer.drawLine();
  printer.println('Ticket no fiscal');
  printer.println(`Fecha y hora: ${formatFechaAR(payload.fecha)}`);
  printer.println(`Venta #${payload.numeroVenta} en el programa`);
  printer.drawLine();
  printer.cut();

  await ejecutar(printer, 'MOSTRADOR');
}

// ─── Ticket de delivery ───────────────────────────────────────────────
//
// Se imprime en la comandera DELIVERY al pasar la venta a PROCESADA cuando
// modalidad es DELIVERY_PROPIO (ventas TELEFONO/WHATSAPP/WEB). Lleva todos
// los datos que el motoquero necesita para entregar y cobrar:
//   - Header del comercio + número de delivery
//   - Cliente: nombre, teléfono, dirección, indicaciones
//   - Items en columnas (Cant | Descripción | Precio | Total)
//   - Total + costo de envío si aplica
//   - Hora prometida de entrega
//   - Forma de pago (importante: si es A_COBRAR el motoquero sabe cuánto cobrar)
//   - Fecha y hora de impresión + usuario emisor

export interface TicketDeliveryPayload {
  numeroVenta: number;
  numeroOrden: number;
  canal: string;
  idExterno?: string;

  empleadoNombre?: string;
  empresaExterna?: string;

  cliente: {
    nombre: string;
    telefono?: string;
    direccion: string;
    indicaciones?: string;
  };
  /** ISO o null. Si está, sale como "Entrega: HH:MM hs.". */
  horaPrometida?: string | null;
  items: Array<{
    cantidad: string;
    nombre: string;
    /** Sabor/tipo elegido (ej. "Carne", "Salsa Príncipe"). Sale debajo del nombre. */
    modificadores?: string[];
    observacion?: string;
    precioUnitario: string;
    subtotal: string;
    marca?: string;
    presentacion?: string;
    sinTacc?: boolean;
  }>;
  /** Costo de envío. Si > 0, sale como una línea ENVIO al final de los items. */
  envio?: string | null;
  total: string;
  pago: {
    metodo: string;
    /** PAGADO = ya pagó (online/anticipado). A_COBRAR = el motoquero cobra al entregar. */
    estado: 'PAGADO' | 'A_COBRAR';
    montoACobrar?: string;
  };
  cajero: string;
  pcOrigen: string;
  /** ISO date string. */
  fecha: string;
}

export async function imprimirTicketDelivery(payload: TicketDeliveryPayload): Promise<void> {
  const printer = makePrinter('DELIVERY');
  // La comandera de DELIVERY es de OTRO modelo: su página de códigos por defecto
  // es multibyte (tipo CJK), así que los acentos (é/í/ó/ñ) salían como símbolos
  // raros y se COMÍAN la letra siguiente ("Teléfono" → "Tel徢ono"). Mandamos TODO
  // el texto como ASCII puro vía `ascii()` — ningún byte alto dispara ese modo.
  // `PL` = println que siempre foldea a ASCII. `width` = ancho configurado de
  // ESTA comandera (por si es más angosta que 42) para que las columnas no se
  // desborden (antes rowTabular usaba 42 fijo y el precio se partía en 2 líneas).
  const width = getPrinterConfig('DELIVERY').width;
  const PL = (s: string) => printer.println(ascii(s));

  // ── Header ──
  printer.alignCenter();
  printer.bold(true);
  PL('Santa Teresita Pastas');
  printer.bold(false);
  PL('Av. 44 e. 12 y Plaza Paso');
  PL('La Plata, Bs. As.');
  printer.newLine();

  printer.bold(true);
  PL('DELIVERY');
  // Número de COMANDA grande (correlativo del turno) — el mismo "# 102" que sale
  // en la comanda de cocina y en la columna "Comanda" de /admin/ventas.
  printer.setTextSize(3, 3);
  PL(`# ${String(payload.numeroOrden).padStart(3, '0')}`);
  printer.setTextNormal();
  printer.bold(false);
  PL(`Venta ${payload.numeroVenta} en el programa`);
  printer.drawLine();

  // ── Datos cliente ──
  printer.alignLeft();
  printer.bold(true);
  PL(`Cliente: ${payload.cliente.nombre}`);
  printer.bold(false);
  if (payload.cliente.telefono) {
    PL(`Telefono: ${payload.cliente.telefono}`);
  }
  PL(`Direccion: ${payload.cliente.direccion}`);
  if (payload.cliente.indicaciones) {
    PL(`Indicaciones: ${payload.cliente.indicaciones}`);
  }
  if (payload.empleadoNombre) {
    PL(`Repartidor: ${payload.empleadoNombre}`);
  } else if (payload.empresaExterna) {
    PL(`Repartidor: ${payload.empresaExterna}`);
  }
  printer.drawLine();

  // ── Tabla de items (mismo helper que ticket cliente, con el ancho real) ──
  PL(rowTabular('Cant.', 'Descripcion', 'Precio', 'Total', width)[0]!);
  printer.newLine();
  for (const it of payload.items) {
    const lineas = rowTabular(
      it.cantidad,
      ascii(it.nombre),
      formatARS(it.precioUnitario),
      formatARS(it.subtotal),
      width,
    );
    for (const linea of lineas) PL(linea);
    // ascii(): esta comandera tiene code page multibyte (ver imprimirTicketDelivery).
    imprimirFichaItem(printer, it, ascii, '      ');
    // Sabor/tipo elegido — debajo del item, indentado ("  > Carne").
    for (const m of it.modificadores ?? []) {
      PL(`      > ${m}`);
    }
    if (it.observacion) {
      PL(`      * ${it.observacion}`);
    }
  }
  if (payload.envio && Number(payload.envio) > 0) {
    const envioLineas = rowTabular(
      '1',
      'ENVIO',
      formatARS(payload.envio),
      formatARS(payload.envio),
      width,
    );
    for (const linea of envioLineas) PL(linea);
  }
  printer.drawLine();

  // ── Total ──
  printer.alignRight();
  printer.bold(true);
  printer.setTextDoubleHeight();
  PL(`TOTAL: $${formatARS(payload.total)}`);
  printer.setTextNormal();
  printer.bold(false);
  printer.newLine();

  // ── Pago ──
  printer.alignLeft();
  printer.bold(true);
  if (payload.pago.estado === 'A_COBRAR') {
    PL(`A COBRAR: ${payload.pago.metodo}`);
    if (payload.pago.montoACobrar) {
      PL(`Monto a cobrar: $${formatARS(payload.pago.montoACobrar)}`);
    }
  } else {
    PL(`PAGADO: ${payload.pago.metodo}`);
  }
  printer.bold(false);
  printer.newLine();

  // ── Hora de entrega ──
  if (payload.horaPrometida) {
    const d = new Date(payload.horaPrometida);
    if (!isNaN(d.getTime())) {
      const hhmm = d.toLocaleTimeString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      printer.alignCenter();
      printer.bold(true);
      PL(`Entrega: ${hhmm} hs.`);
      printer.bold(false);
    }
  }

  // ── Pie ──
  printer.drawLine();
  printer.alignLeft();
  PL(`Impresion: ${formatFechaAR(payload.fecha)}`);
  PL(`Usuario: ${payload.cajero}`);
  printer.alignCenter();
  PL(`Venta #${payload.numeroVenta} en el programa`);
  printer.cut();

  await ejecutar(printer, 'DELIVERY');
}

// ─── Comanda de ENCARGO (pedido para un día futuro) ───────────────────
//
// Se imprime SIEMPRE en la comandera de MOSTRADOR (decisión del dueño): es el
// registro físico del encargo para la encargada. Lleva dos rótulos grandes con
// fondo oscuro y letras blancas: "ENCARGO" arriba y "A PAGAR"/"COBRADO" abajo.

export interface ComandaEncargoPayload {
  numeroOrden: number;
  numeroVenta?: number;
  hora: string;
  estado: 'A_PAGAR' | 'COBRADO' | 'PAGO_PARCIAL';
  tipoEntrega: 'RETIRO' | 'ENVIO';
  /** Día de entrega, formato "YYYY-MM-DD". */
  fechaEntrega: string | null;
  /** Hora exacta "HH:MM" (si no hay franja). */
  horaEntrega?: string;
  /** Franja MANANA/TARDE/NOCHE (si no hay hora exacta). */
  franja?: 'MANANA' | 'TARDE' | 'NOCHE';
  cliente: { nombre: string; telefono?: string; direccion?: string; indicaciones?: string };
  items: Array<{
    cantidad: string;
    nombre: string;
    modificadores: string[];
    observacion?: string;
    marca?: string;
    presentacion?: string;
    sinTacc?: boolean;
    /** ¿Este item pertenece a una parte ya cobrada? (PAGO PARCIAL). */
    pagado?: boolean;
    /** Nº de adición ("modificación adicional") a la que pertenece, si aplica. */
    adicion?: number;
  }>;
  total: string;
  /** Suma de las partes ya cobradas (PAGO PARCIAL). */
  totalPagado?: string;
  /** Lo que falta cobrar (PAGO PARCIAL). */
  totalPendiente?: string;
  /** Seña dejada (encargo SEÑADO). Si viene, la comanda dice SEÑA / RESTA. */
  sena?: string;
  /** Observaciones a nivel encargo (campo de la carga). */
  observaciones?: string;
  pcOrigen: string;
  /** Re-impresión de un encargo con día de entrega ya pasado: sale rotulado
   *  "COPIA · PEDIDO YA ENTREGADO" (no modifica nada, solo referencia). */
  copia?: boolean;
}

const FRANJA_LABEL: Record<string, string> = {
  MANANA: 'Mañana',
  TARDE: 'Tarde',
  NOCHE: 'Noche',
};

/** "YYYY-MM-DD" → "DD/MM/YYYY" (sin parsear a Date — evita corrimientos de TZ). */
function formatFechaDia(iso: string | null): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

export async function imprimirComandaEncargo(
  payload: ComandaEncargoPayload,
  destino: DestinoImpresora = 'MOSTRADOR',
): Promise<void> {
  const printer = makePrinter(destino);
  // La comandera de DELIVERY tiene activa una code page multibyte: cada byte
  // alto (acentos, ñ, ·) se interpreta como lead byte y se COME el carácter
  // siguiente. Si la comanda del encargo sale por esa impresora mandamos ASCII
  // puro; en Mostrador/Cocina van los acentos normales.
  const txt = destino === 'DELIVERY' ? ascii : limpiar;

  // ── Header ──
  printer.alignCenter();
  printer.setTextDoubleHeight();
  printer.setTextSize(1, 1);
  printer.println('SANTA TERESITA PASTAS');
  printer.setTextNormal();
  printer.drawLine();
  printer.newLine();

  // ── Rótulo grande ENCARGO (fondo oscuro, letras blancas) ──
  printer.bold(true);
  printer.invert(true);
  printer.setTextSize(2, 2);
  printer.println('  ENCARGO  ');
  printer.setTextNormal();
  printer.invert(false);
  printer.bold(false);
  printer.newLine();

  // ── COPIA (re-impresión de un encargo ya entregado / día pasado) ──
  if (payload.copia) {
    printer.bold(true);
    printer.invert(true);
    printer.println(' COPIA - PEDIDO YA ENTREGADO ');
    printer.invert(false);
    printer.bold(false);
    printer.newLine();
  }

  // ── Número de comanda grande ──
  printer.setTextSize(3, 3);
  printer.bold(true);
  printer.println(`# ${String(payload.numeroOrden).padStart(3, '0')}`);
  printer.bold(false);
  printer.setTextNormal();
  printer.newLine();

  // ── Día y hora de entrega (grande, lo más importante del encargo) ──
  printer.alignLeft();
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(`Entrega: ${formatFechaDia(payload.fechaEntrega)}`);
  const cuando = payload.horaEntrega
    ? `${payload.horaEntrega} hs.`
    : payload.franja
      ? FRANJA_LABEL[payload.franja] ?? payload.franja
      : '';
  if (cuando) printer.println(txt(`Horario: ${cuando}`)); // "Mañana" lleva ñ
  printer.setTextNormal();
  printer.bold(false);
  printer.println(
    txt(`Modo:    ${payload.tipoEntrega === 'ENVIO' ? 'ENVÍO a domicilio' : 'RETIRA en local'}`),
  );
  printer.println(`Pedido:  ${payload.hora}`);
  printer.drawLine();
  printer.newLine();

  // ── Items ──
  // En PAGO PARCIAL los agrupamos: primero lo ya PAGADO, después lo A PAGAR,
  // cada bloque con su encabezado — la encargada ve de un vistazo qué cobrar.
  const esParcial = payload.estado === 'PAGO_PARCIAL';
  const imprimirItem = (item: (typeof payload.items)[number]) => {
    printer.setTextDoubleHeight();
    printer.bold(true);
    const tagAdicion = item.adicion ? ` [ADIC.${item.adicion}]` : '';
    printer.println(`## ${item.cantidad}  ${txt(item.nombre)}${tagAdicion}`);
    printer.bold(false);
    printer.setTextNormal();
    imprimirFichaItem(printer, item, txt, '      ');
    for (const m of item.modificadores) {
      printer.println(`           > ${txt(m)}`);
    }
    if (item.observacion) {
      printer.newLine();
      printer.bold(true);
      printer.invert(true);
      printer.setTextDoubleHeight();
      printer.setTextSize(2, 2);
      printer.println(`>> ${txt(item.observacion).toUpperCase()}`);
      printer.setTextNormal();
      printer.invert(false);
      printer.bold(false);
    }
    printer.newLine();
  };
  if (esParcial) {
    const pagados = payload.items.filter((i) => i.pagado);
    const pendientes = payload.items.filter((i) => !i.pagado);
    if (pagados.length > 0) {
      printer.bold(true);
      printer.println('--- YA PAGADO ---');
      printer.bold(false);
      for (const item of pagados) imprimirItem(item);
      if (payload.totalPagado) printer.println(`     Pagado: $${formatARS(payload.totalPagado)}`);
      printer.newLine();
    }
    if (pendientes.length > 0) {
      printer.bold(true);
      printer.println('--- A PAGAR ---');
      printer.bold(false);
      for (const item of pendientes) imprimirItem(item);
      if (payload.totalPendiente) {
        printer.bold(true);
        printer.println(`     Falta pagar: $${formatARS(payload.totalPendiente)}`);
        printer.bold(false);
      }
      printer.newLine();
    }
  } else {
    for (const item of payload.items) imprimirItem(item);
  }

  // ── Observaciones del encargo (campo de la carga — grande, no puede pasarse) ──
  if (payload.observaciones) {
    printer.bold(true);
    printer.invert(true);
    printer.setTextDoubleHeight();
    printer.println(` OBS: ${txt(payload.observaciones).toUpperCase()} `);
    printer.setTextNormal();
    printer.invert(false);
    printer.bold(false);
    printer.newLine();
  }

  // ── Datos del cliente ──
  printer.drawLine();
  printer.bold(true);
  printer.println(`Cliente: ${txt(payload.cliente.nombre)}`);
  printer.bold(false);
  if (payload.cliente.telefono) {
    printer.println(`Tel:     ${txt(payload.cliente.telefono)}`);
  }
  if (payload.tipoEntrega === 'ENVIO' && payload.cliente.direccion) {
    printer.bold(true);
    printer.setTextDoubleHeight();
    printer.println(txt(payload.cliente.direccion));
    printer.setTextNormal();
    printer.bold(false);
  }
  if (payload.cliente.indicaciones) {
    printer.println(`Ref: ${txt(payload.cliente.indicaciones)}`);
  }
  printer.newLine();

  // ── Total ──
  printer.alignRight();
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(`TOTAL: $${formatARS(payload.total)}`);
  printer.setTextNormal();
  printer.bold(false);
  printer.newLine();

  // ── Rótulo de estado de cobro (fondo oscuro, letras blancas) ──
  printer.alignCenter();
  printer.bold(true);
  printer.invert(true);
  printer.setTextSize(2, 2);
  const senado = payload.estado === 'A_PAGAR' && Number(payload.sena ?? 0) > 0;
  printer.println(
    payload.estado === 'COBRADO'
      ? '  COBRADO  '
      : payload.estado === 'PAGO_PARCIAL'
        ? ' PAGO PARCIAL '
        : senado
          ? '  SENADO  '
          : '  A PAGAR  ',
  );
  printer.setTextNormal();
  printer.invert(false);
  printer.bold(false);
  printer.newLine();
  // Seña: lo que ya dejaron y lo que resta cobrar al retirar.
  if (payload.estado !== 'COBRADO' && Number(payload.sena ?? 0) > 0) {
    printer.setTextDoubleHeight();
    printer.println(`Sena: $${formatARS(payload.sena!)}`);
    printer.bold(true);
    if (payload.totalPendiente) printer.println(`RESTA: $${formatARS(payload.totalPendiente)}`);
    printer.bold(false);
    printer.setTextNormal();
    printer.newLine();
  }

  // ── Pie ──
  printer.drawLine();
  printer.alignLeft();
  printer.println(txt(`${payload.pcOrigen}  ·  ${payload.hora}`));
  if (payload.numeroVenta != null) {
    printer.alignCenter();
    printer.println(`Encargo #${payload.numeroVenta} en el programa`);
    printer.alignLeft();
  }
  printer.newLine();
  printer.cut();

  await ejecutar(printer, destino);
}

/**
 * Test de impresora — útil para troubleshooting.
 */
export async function testPrinter(destino: PrinterConfig['destino']): Promise<boolean> {
  const printer = makePrinter(destino);
  // `ejecutar` ya chequea la conexión antes de mandar nada; el chequeo suelto
  // que había acá quedaba de más.
  printer.alignCenter();
  printer.println('=== TEST OK ===');
  printer.println(new Date().toLocaleString('es-AR'));
  printer.println(`Destino: ${destino}`);
  printer.cut();
  await ejecutar(printer, destino);
  return true;
}

// ─── Ticket de REMITO de mayorista ────────────────────────────────────
//
// Mismo formato que el ticket de una venta de mostrador: es el papel que se le
// entrega a la empresa junto con la mercadería, y quien lo recibe espera algo
// que se lea igual que cualquier otro ticket del local.
//
// Dos diferencias con el ticket de venta:
//   - En el lugar del cliente va la EMPRESA mayorista (+ CUIT si lo tiene).
//   - No hay forma de pago: el remito no se cobra en el momento, va a la
//     cuenta corriente y se salda con un cobro aparte.
//
// El "resumen de cuenta" del período es otra cosa: A4, se arma en el navegador
// y es lo que va al contador a fin de mes.
export interface TicketRemitoPayload {
  numeroRemito: number;
  /** Nombre de la empresa mayorista. */
  cliente: string;
  cuit?: string;
  direccion?: string;
  estado?: string;
  observaciones?: string;
  items: Array<{
    cantidad: string;
    nombre: string;
    precio: string;
    subtotal: string;
    /** Sabores elegidos, uno por línea debajo del producto. */
    modificadores?: Array<{ opcionNombre?: string; grupoNombre?: string }> | null;
  }>;
  total: string;
  /** ISO — se formatea a DD/MM/YYYY HH:MM en TZ Argentina. */
  fecha: string;
}

export async function imprimirTicketRemito(
  payload: TicketRemitoPayload,
  destino: DestinoImpresora,
): Promise<void> {
  const printer = makePrinter(destino);

  // ── Header ──
  printer.alignCenter();
  printer.bold(true);
  printer.println('Santa Teresita Pastas');
  printer.bold(false);
  printer.println('Av. 44 e. 12 y Plaza Paso');
  printer.newLine();
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(`REMITO #${payload.numeroRemito}`);
  printer.setTextNormal();
  printer.bold(false);
  printer.drawLine();

  // ── Datos del remito ──
  printer.alignLeft();
  printer.bold(true);
  printer.println(`Cliente: ${limpiar(payload.cliente)}`);
  printer.bold(false);
  if (payload.cuit) printer.println(`CUIT: ${limpiar(payload.cuit)}`);
  if (payload.direccion) printer.println(`Dir.: ${limpiar(payload.direccion)}`);
  printer.println(`Fecha: ${formatFechaAR(payload.fecha)}`);
  // Un remito ANULADO no debería entregarse: si alguien lo re-imprime por
  // error, que se vea en el papel y no sólo en pantalla.
  if (payload.estado && payload.estado !== 'PENDIENTE') {
    printer.bold(true);
    printer.println(`*** ${limpiar(payload.estado)} ***`);
    printer.bold(false);
  }
  printer.drawLine();

  // ── Tabla de items ──
  printer.println(rowTabular('Cant.', 'Descripción', 'Unitario', 'Monto')[0]!);
  printer.newLine();
  for (const it of payload.items) {
    const lineas = rowTabular(
      it.cantidad,
      limpiar(it.nombre),
      formatARS(it.precio),
      formatARS(it.subtotal),
    );
    for (const linea of lineas) printer.println(linea);
    // Sabores debajo del producto, indentados. El precio ya está sumado en el
    // unitario: acá van para que quien recibe sepa QUÉ le entregaron.
    for (const m of it.modificadores ?? []) {
      const nombre = m.opcionNombre?.trim();
      if (!nombre) continue;
      printer.println(`   > ${limpiar(nombre)}`);
    }
  }
  printer.drawLine();

  // ── Total ──
  printer.alignRight();
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(`TOTAL: $${formatARS(payload.total)}`);
  printer.setTextNormal();
  printer.bold(false);
  printer.newLine();

  if (payload.observaciones) {
    printer.alignLeft();
    printer.println(`Obs: ${limpiar(payload.observaciones)}`);
    printer.newLine();
  }

  // ── Pie ──
  printer.alignCenter();
  printer.drawLine();
  printer.println('Documento no fiscal');
  printer.println('Cuenta corriente — no cobrado');
  printer.newLine();
  printer.newLine();
  printer.println('..............................');
  printer.println('Firma y aclaración');
  printer.drawLine();
  printer.cut();

  await ejecutar(printer, destino);
}

// ════════════════════════════════════════════════════════════════════════
//   DETALLE DE PRODUCCIÓN DE ENCARGOS (28/12)
// ════════════════════════════════════════════════════════════════════════
//
// Dos tickets que se piden juntos desde la pestaña Encargos:
//   - PRODUCCION: todo lo que hay que hacer en el día, sumado entre todos los
//     encargos, sin decir para quién es.
//   - ENCARGOS: encargo por encargo, por horario, para armar cada pedido.
// Las cantidades vienen ya formateadas por la API ("12", "1,5 kg").

export interface DetalleEncargosPayload {
  fecha: string;
  cantidadEncargos: number;
  orden?: 'cantidad' | 'alfabetico';
  productos: Array<{
    cantidadTexto: string;
    nombre: string;
    modificadores: string[];
    encargos: number;
    seccion?: string;
  }>;
  encargos: Array<{
    numeroOrdenTurno: number;
    cliente: string;
    cuando: string;
    tipoEntrega: 'RETIRO' | 'ENVIO';
    retirado?: boolean;
    items: Array<{
      cantidadTexto: string;
      nombre: string;
      modificadores: string[];
      observacion?: string;
      adicion?: number;
    }>;
    observaciones?: string;
  }>;
}

/** Imprime los DOS tickets en una sola tanda: producción, corte, encargos, corte. */
export async function imprimirDetalleEncargos(
  payload: DetalleEncargosPayload,
  destino: DestinoImpresora,
): Promise<void> {
  const printer = makePrinter(destino);
  const txt = destino === 'DELIVERY' ? ascii : limpiar;

  for (const parte of ['PRODUCCION', 'ENCARGOS'] as const) {
    const esProduccion = parte === 'PRODUCCION';
    // ── Encabezado ──
    printer.alignCenter();
    printer.bold(true);
    printer.setTextSize(1, 1);
    printer.println(txt(esProduccion ? 'PRODUCCION' : 'ENCARGOS'));
    printer.setTextNormal();
    printer.println(txt(esProduccion ? 'Lo que hay que hacer (todos los encargos)' : 'Para armar cada pedido'));
    printer.bold(false);
    printer.setTextDoubleHeight();
    printer.println(`Entrega: ${formatFechaDia(payload.fecha)}`);
    printer.setTextNormal();
    printer.println(
      `${payload.cantidadEncargos} encargo${payload.cantidadEncargos === 1 ? '' : 's'}` +
        (esProduccion ? ` - ${payload.productos.length} productos` : '') +
        (esProduccion && payload.orden === 'alfabetico' ? ' - A-Z' : ''),
    );
    printer.drawLine();
    printer.alignLeft();

    if (esProduccion) {
      let seccion: string | undefined;
      for (const p of payload.productos) {
        if (p.seccion && p.seccion !== seccion) {
          seccion = p.seccion;
          printer.bold(true);
          printer.println(`--- ${txt(seccion)} ---`);
          printer.bold(false);
        }
        printer.setTextDoubleHeight();
        printer.bold(true);
        printer.println(`${txt(p.cantidadTexto).padStart(7)}  ${txt(p.nombre)}`);
        printer.bold(false);
        printer.setTextNormal();
        for (const m of p.modificadores) printer.println(`           > ${txt(m)}`);
      }
    } else {
      for (const e of payload.encargos) {
        printer.setTextDoubleHeight();
        printer.bold(true);
        printer.println(
          `#${String(e.numeroOrdenTurno).padStart(3, '0')}  ${txt(e.cuando)}  ${e.tipoEntrega === 'ENVIO' ? 'ENVIO' : 'RETIRA'}`,
        );
        printer.bold(false);
        printer.setTextNormal();
        printer.println(txt(e.cliente) + (e.retirado ? '  (ya retirado)' : ''));
        for (const it of e.items) {
          printer.bold(true);
          printer.println(
            `${txt(it.cantidadTexto).padStart(7)}  ${txt(it.nombre)}${it.adicion ? ` [ADIC.${it.adicion}]` : ''}`,
          );
          printer.bold(false);
          for (const m of it.modificadores) printer.println(`           > ${txt(m)}`);
          if (it.observacion) printer.println(`         >> ${txt(it.observacion).toUpperCase()}`);
        }
        if (e.observaciones) printer.println(`Obs: ${txt(e.observaciones)}`);
        printer.drawLine();
      }
    }

    printer.newLine();
    printer.alignCenter();
    printer.println(esProduccion ? '1 de 2 - sigue el de ENCARGOS' : '2 de 2');
    printer.cut();
  }
  await ejecutar(printer, destino);
}
