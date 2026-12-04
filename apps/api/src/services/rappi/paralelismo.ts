import { prisma } from '@sta/db/client';
import { recordAudit } from '../audit.js';
import { decidirTraduccion, normalizarNombre } from '../traduccion-canal.js';

/**
 * "Paralelismo" del menú de RAPPI de Santa Teresita con el catálogo del POS
 * (04/12, armado con el dueño a partir de las capturas del menú de RAPPI).
 *
 * Se aplica con un botón (Integraciones → RAPPI → Menú) y es idempotente:
 * repetirlo no duplica nada, sólo vuelve a dejar cada traducción como está acá.
 * La clave es el SKU de RAPPI (el que se ve en el portal), que coincide con el
 * `sku_externo` que guardó la importación del menú.
 *
 * Decisiones del dueño:
 *   - Pastas "X con salsa" → la porción ESPECIAL. El precio es siempre el de
 *     RAPPI: la venta entra con otro valor, pero cuenta como el mismo producto.
 *   - Las salsas que el POS no tiene (Rosa, Mixta) y las personalizaciones
 *     "Sin vegetales" / "Sin salsas" se crean SÓLO para RAPPI: un grupo de
 *     modificadores que no se aplica a ningún producto, así no aparecen en el
 *     armador de pedidos del POS.
 *   - "Picada para 2" = 2 picadas del POS (cantidadPorUnidad 2; la del local es individual).
 *   - Lo que quedó de las pruebas en DEV (bebidas y cócteles de la tienda de
 *     prueba, simulador) se borra de la pantalla de traducciones.
 */

type Opcion = { grupo: string; opcion: string };
type ProductoPos = { codigo: string } | { nombre: string };

const PORCION = { noquis: { codigo: '3020' }, ravioles: { codigo: '3012' }, fideos: { codigo: '3013' }, canelones: { codigo: '3019' }, sorrentinos: { codigo: '3016' } };
const EMPANADAS = { codigo: '2501' };
const TARTA_GRANDE = { codigo: '1500' };
const PIZZA_GRANDE = { codigo: '1000' };
const POSTRES = { nombre: 'Postres' };

const G = {
  empanadas: 'Sabor — Empanadas',
  tarta: 'Sabor — Tarta grande',
  pizza: 'Sabor — Pizza Grande',
  postres: 'Sabor — Postres',
  fideos: 'Sabor — Fideos al huevo',
  ravioles: 'Sabor — Ravioles',
  sorrentinos: 'Sabor — Sorrentinos',
  canelones: 'Sabor — Canelones',
  noquis: 'Sabor — Ñoquis de sémola',
  salsaEspecial: 'Tipo — Salsa especial',
  salsaSimple: 'Tipo — Salsa simple',
};

/** Grupos que existen sólo para traducir RAPPI (no se aplican a ningún producto). */
export const GRUPO_SALSAS_RAPPI = 'Salsas (sólo RAPPI)';
export const GRUPO_PERSONALIZA_RAPPI = 'Personalización (sólo RAPPI)';

/** Productos de RAPPI por SKU → producto del POS (+ sabor). */
const PRODUCTOS: Array<{ sku: string; rappi: string; producto: ProductoPos; sabor?: Opcion; cantidadPorUnidad?: number }> = [
  // Pastas → porción especial (el relleno/sabor/tipo de fideo viene en el topping)
  { sku: '2113788017', rappi: 'Ñoquis con salsa', producto: PORCION.noquis },
  { sku: '2113788013', rappi: 'Ravioles con salsa', producto: PORCION.ravioles },
  { sku: '2113788014', rappi: 'Fideos con salsa', producto: PORCION.fideos },
  { sku: '2113788016', rappi: 'Canelones con salsa', producto: PORCION.canelones },
  { sku: '2113788015', rappi: 'Sorrentinos con salsa', producto: PORCION.sorrentinos },
  // Empanadas
  { sku: '2113788018', rappi: 'Empanada de carne', producto: EMPANADAS, sabor: { grupo: G.empanadas, opcion: 'Carne' } },
  { sku: '2113788019', rappi: 'Empanada de pollo', producto: EMPANADAS, sabor: { grupo: G.empanadas, opcion: 'Pollo' } },
  { sku: '2113788021', rappi: 'Empanada de verdura', producto: EMPANADAS, sabor: { grupo: G.empanadas, opcion: 'Verdura' } },
  { sku: '2113788020', rappi: 'Empanada de jamón y queso', producto: EMPANADAS, sabor: { grupo: G.empanadas, opcion: 'Jamón y Queso' } },
  { sku: '2113788022', rappi: 'Empanada de roquefort', producto: EMPANADAS, sabor: { grupo: G.empanadas, opcion: 'Roquefort' } },
  // Tartas → tarta grande
  { sku: 'df563f4c-60a2-403a-9d82-f8e466da9767', rappi: 'Tarta de verdura', producto: TARTA_GRANDE, sabor: { grupo: G.tarta, opcion: 'Verdura' } },
  { sku: '22e98dd4-a460-4245-b4a4-3405aa91e87a', rappi: 'Tarta tricolor', producto: TARTA_GRANDE, sabor: { grupo: G.tarta, opcion: 'Tricolor (Verdura, Ricota y Calabaza)' } },
  { sku: '4558995d-3a93-4679-96f6-f2243e8ea17e', rappi: 'Tarta de puerro', producto: TARTA_GRANDE, sabor: { grupo: G.tarta, opcion: 'Puerro' } },
  { sku: '4cb4ae82-4659-4691-9756-7be6394177ef', rappi: 'Tarta de jamón y queso', producto: TARTA_GRANDE, sabor: { grupo: G.tarta, opcion: 'Jamón y Queso' } },
  // Pizzas → pizza grande
  { sku: '787f7293-04ea-41c4-8d17-1ee4eeebc531', rappi: 'Muzzarella', producto: PIZZA_GRANDE, sabor: { grupo: G.pizza, opcion: 'Muzzarella' } },
  { sku: 'adb9a948-9994-47c2-9b12-b87f2717b63b', rappi: 'Especial', producto: PIZZA_GRANDE, sabor: { grupo: G.pizza, opcion: 'Especial' } },
  { sku: '88c82b2d-7223-4b84-a5e9-4befce19c576', rappi: 'Fugazzetta', producto: PIZZA_GRANDE, sabor: { grupo: G.pizza, opcion: 'Fugazzetta' } },
  { sku: '154a3b17-feec-4b00-b278-eddf94772e68', rappi: 'Napolitana', producto: PIZZA_GRANDE, sabor: { grupo: G.pizza, opcion: 'Napolitana' } },
  { sku: 'f312d8e8-28f4-45fb-bff3-95ba48d53796', rappi: 'Rúcula y panceta', producto: PIZZA_GRANDE, sabor: { grupo: G.pizza, opcion: 'Rucula y Panceta' } },
  // Postres
  { sku: '6dcc1f4d-bb0a-4592-8344-4da744fbcef3', rappi: 'Tiramisu', producto: POSTRES, sabor: { grupo: G.postres, opcion: 'Tiramisu' } },
  { sku: '99ba1526-24e4-4e59-ae71-e68f7434c1e5', rappi: 'Chocotorta', producto: POSTRES, sabor: { grupo: G.postres, opcion: 'Chocotorta' } },
  { sku: '2807d489-68e6-4e96-ae01-50d4dc52f840', rappi: 'Cheescake', producto: POSTRES, sabor: { grupo: G.postres, opcion: 'Cheescake' } },
  // Picada: la de RAPPI es para dos = 2 picadas del POS (la del local es
  // individual). 1 de RAPPI → 2 nuestras; 2 de RAPPI → 4. Precio: el de RAPPI.
  { sku: '967bbbc7-5245-4569-96d4-13db5107d4e0', rappi: 'Picada para 2', producto: { codigo: '4005' }, cantidadPorUnidad: 2 },
];

/** Toppings de RAPPI por SKU → opción del POS (relleno / sabor / tipo de fideo / personalización). */
const TOPPINGS: Array<{ sku: string; rappi: string; opcion: Opcion }> = [
  // Fideos con salsa → tipo de fideo
  { sku: '4472192', rappi: 'Cinta Fina', opcion: { grupo: G.fideos, opcion: 'Cinta Fina al Huevo' } },
  { sku: '4472191', rappi: 'Cinta Ancha', opcion: { grupo: G.fideos, opcion: 'Cinta Ancha al Huevo' } },
  { sku: '4472193', rappi: 'Spaguetti', opcion: { grupo: G.fideos, opcion: 'Spaguetti al Huevo' } },
  // Ravioles → relleno
  { sku: '4472179', rappi: 'Verdura', opcion: { grupo: G.ravioles, opcion: 'Verdura' } },
  { sku: '4472182', rappi: 'Ricota y Jamón', opcion: { grupo: G.ravioles, opcion: 'Ricota y Jamon' } },
  { sku: '4472181', rappi: 'Verdura y Ricota', opcion: { grupo: G.ravioles, opcion: 'Verdura y Ricota' } },
  { sku: '4472180', rappi: 'Verdura y Pollo', opcion: { grupo: G.ravioles, opcion: 'Verdura y Pollo' } },
  // Sorrentinos → relleno
  { sku: '4472204', rappi: 'Calabaza y mozzarella', opcion: { grupo: G.sorrentinos, opcion: 'Calabaza y Muzzarella' } },
  { sku: '4472205', rappi: 'Verdura, jamon y mozzarella', opcion: { grupo: G.sorrentinos, opcion: 'Verdura, Jamon y Muzzarella' } },
  { sku: '4472206', rappi: 'Capresse', opcion: { grupo: G.sorrentinos, opcion: 'Capresse (Ricota, Muzzarella, Cherry y Albahaca)' } },
  { sku: '4472202', rappi: 'Cipollino', opcion: { grupo: G.sorrentinos, opcion: 'Cipollino (Ricota, Muzzarella, Jamon y Verdeo)' } },
  { sku: 'e72b02b3-c72b-42d7-9436-c1511b618b4f', rappi: 'Ricota, mozarella y nuez', opcion: { grupo: G.sorrentinos, opcion: 'Muzzarella, Ricota y Nuez' } },
  { sku: '28eb7d57-d143-4eab-970a-d099561c6478', rappi: 'Roquefort, mozarella y nuez', opcion: { grupo: G.sorrentinos, opcion: 'Roquefort, Muzzarella, Ricota y Nuez' } },
  { sku: '4472203', rappi: 'Ricota, mozzarella y jamon', opcion: { grupo: G.sorrentinos, opcion: 'Ricotta, Muzzarella y Jamon' } },
  // Canelones → relleno
  { sku: '4472216', rappi: 'Verdura', opcion: { grupo: G.canelones, opcion: 'Verdura' } },
  { sku: '4472215', rappi: 'Verdura y Carne', opcion: { grupo: G.canelones, opcion: 'Verdura y Carne' } },
  { sku: '4472217', rappi: 'Jamón y Queso', opcion: { grupo: G.canelones, opcion: 'Jamón y Queso' } },
  // Ñoquis → sabor
  { sku: '4472226', rappi: 'Espinaca', opcion: { grupo: G.noquis, opcion: 'Espinaca' } },
  { sku: '4472227', rappi: 'Papa', opcion: { grupo: G.noquis, opcion: 'Papa' } },
  // Pizza Rúcula y panceta → "Personaliza tu Plato" (sólo RAPPI)
  { sku: '253262_Sin_vegetales', rappi: 'Sin vegetales', opcion: { grupo: GRUPO_PERSONALIZA_RAPPI, opcion: 'Sin vegetales' } },
  { sku: '253262_Sin_salsas', rappi: 'Sin salsas', opcion: { grupo: GRUPO_PERSONALIZA_RAPPI, opcion: 'Sin salsas' } },
];

/**
 * "Elige tu Salsa": los 5 platos tienen las mismas 8 salsas, cada una con su
 * SKU por plato. Van por nombre (son idénticos en los cinco).
 */
const SALSAS: Record<string, Opcion> = {
  [normalizarNombre('Boloñesa')]: { grupo: G.salsaEspecial, opcion: 'Bolognesa' },
  [normalizarNombre('Cuatro Quesos')]: { grupo: G.salsaEspecial, opcion: 'Cuatro quesos' },
  [normalizarNombre('Crema de Hongos')]: { grupo: G.salsaEspecial, opcion: 'Crema de hongos' },
  [normalizarNombre('Fileto')]: { grupo: G.salsaSimple, opcion: 'Fileto' },
  [normalizarNombre('Salsa Blanca')]: { grupo: G.salsaSimple, opcion: 'Blanca' },
  [normalizarNombre('Crema de Leche')]: { grupo: G.salsaSimple, opcion: 'Crema' },
  [normalizarNombre('Rosa')]: { grupo: GRUPO_SALSAS_RAPPI, opcion: 'Rosa' },
  [normalizarNombre('Mixta')]: { grupo: GRUPO_SALSAS_RAPPI, opcion: 'Mixta' },
};
/** SKUs de las salsas de los 5 platos (de las capturas), para no confundirlas con otra cosa del mismo nombre. */
const SKUS_SALSAS = new Set(
  [
    ['4472218', '4472219', '4472220', '4472221', '4472222', '4472223', '4472224', '4472225'], // Canelones
    ['4472207', '4472208', '4472209', '4472210', '4472211', '4472212', '4472213', '4472214'], // Sorrentinos
    ['4472183', '4472184', '4472185', '4472186', '4472187', '4472188', '4472189', '4472190'], // Ravioles
    ['4472228', '4472229', '4472230', '4472231', '4472232', '4472233', '4472234', '4472235'], // Ñoquis
    ['4472194', '4472195', '4472196', '4472197', '4472198', '4472199', '4472200', '4472201'], // Fideos
  ].flat(),
);

/** Lo que quedó de las pruebas en DEV (id de RAPPI). Diagnóstico del 04/12. */
const RESTOS_DE_DEV = [
  // Tienda de prueba de DEV (bebidas, cócteles)
  ...'2137066262 2137066263 2137066264 2137066265 2137066266 2137066267 2137066268 2137066269 2137066270 2137066271 2137066272 2137066273 2137066274 2137066275 2137066276 2137066277 2137066278 2137066279 2137066280 2137066281 2137066283 2137066284 2137066285 2137066286 2137066287 2137066288 2137066289 2137066290 2137066291 2137066292 2137066293 2137066294 2137066295 2137066296 2137066297 2137066298 2137066299 2137066300 2137066301 2137066302 2137066303 2137066304 2137066305 2137066306 2137066307 2137066308 2137066309 2137066310 2137066311 2137066312 2137066313 2137066314 2137066315 2137066316 2137066317 2137066318 2137066319 2137066320 2137066321 2137066322 2137066323 2137066324 2137066325 2137066326 2137066327 2137066328 2137066329 2137066330 2137066331 2137066332 2137066333 2137066334 2137066335 2137066336 2137066337 2137066338 2137066339 2137066340 2137066341 2137066342 2137066343 2137066344 2137066345 2137066346 2137066497 2137066498 2137066499 2137067527'.split(' '),
  '347497419', '347497420', '347497421', '347497422', '347497423', '347497424', '347497425',
  // Pedidos del simulador de DEV
  '11770939', '11771331', '10594584', '10594600',
];

const norm = normalizarNombre;

/** El motivo corto de un error (Prisma incluido), para mostrarlo en la pantalla. */
function motivo(e: unknown): string {
  const x = e as { code?: string; message?: string; meta?: unknown };
  const msg = (x?.message ?? String(e)).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 220);
  return `${x?.code ? `[${x.code}] ` : ''}${msg}`;
}

async function asegurarGrupoSoloRappi(nombre: string, opciones: string[], usuarioId: string): Promise<string[]> {
  let grupo = await prisma.grupoModificador.findFirst({ where: { nombre }, select: { id: true } });
  const creados: string[] = [];
  if (!grupo) {
    // Sin `modificadores_aplicables`: no se ofrece en el armador de pedidos del POS.
    grupo = await prisma.grupoModificador.create({
      data: { nombre, tipoSeleccion: 'MULTIPLE', obligatorio: false, minOpciones: 0, maxOpciones: 10, requiereCantidad: false },
      select: { id: true },
    });
    await recordAudit({ tabla: 'grupos_modificador', registroId: grupo.id, accion: 'INSERT', usuarioId, pcOrigen: 'admin-web', valorNuevo: { nombre, soloRappi: true } });
    creados.push(`grupo "${nombre}"`);
  }
  const existentes = await prisma.opcionModificador.findMany({ where: { grupoId: grupo.id }, select: { nombre: true } });
  for (const [i, op] of opciones.entries()) {
    if (existentes.some((e) => norm(e.nombre) === norm(op))) continue;
    const o = await prisma.opcionModificador.create({ data: { grupoId: grupo.id, nombre: op, orden: i }, select: { id: true } });
    await recordAudit({ tabla: 'opciones_modificador', registroId: o.id, accion: 'INSERT', usuarioId, pcOrigen: 'admin-web', valorNuevo: { grupo: nombre, nombre: op, soloRappi: true } });
    creados.push(`"${op}"`);
  }
  return creados;
}

export async function aplicarParalelismoRappi(usuario: { id: string; nombre?: string | null }) {
  const problemas: string[] = [];
  const creados: string[] = [];
  for (const [g, ops] of [
    [GRUPO_SALSAS_RAPPI, ['Rosa', 'Mixta']],
    [GRUPO_PERSONALIZA_RAPPI, ['Sin vegetales', 'Sin salsas']],
  ] as const) {
    try {
      creados.push(...(await asegurarGrupoSoloRappi(g, [...ops], usuario.id)));
    } catch (e) {
      problemas.push(`No se pudo crear "${g}" (${motivo(e)})`);
    }
  }

  // Opciones del catálogo por (grupo, nombre) normalizados. Hay grupos con el
  // mismo nombre (dos "Sabor — Sorrentinos"): gana el que tiene la opción.
  const todas = await prisma.opcionModificador.findMany({ select: { id: true, nombre: true, grupo: { select: { nombre: true } } } });
  const opcionId = (o: Opcion) => todas.find((x) => norm(x.grupo.nombre) === norm(o.grupo) && norm(x.nombre) === norm(o.opcion))?.id ?? null;
  const productoId = async (p: ProductoPos) =>
    (
      await prisma.producto.findFirst({
        where: 'codigo' in p ? { codigo: p.codigo, activo: true } : { nombre: p.nombre, activo: true },
        select: { id: true },
      })
    )?.id ?? null;

  const filas = await prisma.traduccionCanal.findMany({ where: { plataforma: 'RAPPI' } });
  const conSku = (tipo: 'PRODUCTO' | 'TOPPING', sku: string) => filas.filter((f) => f.tipo === tipo && f.skuExterno === sku);

  let traducidos = 0;
  let yaEstaban = 0;
  let itemsCorregidos = 0;
  const quien = { id: usuario.id, nombre: usuario.nombre, pcOrigen: 'admin-web' };

  for (const m of PRODUCTOS) {
    const pid = await productoId(m.producto);
    const oid = m.sabor ? opcionId(m.sabor) : null;
    if (!pid) { problemas.push(`${m.rappi}: no encontré el producto del POS`); continue; }
    if (m.sabor && !oid) { problemas.push(`${m.rappi}: no encontré el sabor "${m.sabor.opcion}"`); continue; }
    const rows = conSku('PRODUCTO', m.sku);
    if (!rows.length) { problemas.push(`${m.rappi}: RAPPI todavía no lo mandó (traé el menú de RAPPI y repetí)`); continue; }
    const cpu = m.cantidadPorUnidad ?? null;
    for (const row of rows) {
      const igual =
        row.estado === 'TRADUCIDO' &&
        row.productoId === pid &&
        (row.opcionId ?? null) === oid &&
        (row.cantidadPorUnidad === null ? null : Number(row.cantidadPorUnidad)) === cpu;
      if (igual) { yaEstaban++; continue; }
      try {
        const r = await decidirTraduccion(row.id, { estado: 'TRADUCIDO', productoId: pid, opcionId: oid, cantidadPorUnidad: cpu }, quien);
        traducidos++;
        itemsCorregidos += r.itemsCorregidos;
      } catch (e) {
        problemas.push(`${m.rappi}: falló al guardar (${motivo(e)})`);
      }
    }
  }

  const toppings: Array<{ rows: typeof filas; rappi: string; opcion: Opcion }> = TOPPINGS.map((t) => ({ rows: conSku('TOPPING', t.sku), rappi: t.rappi, opcion: t.opcion }));
  for (const f of filas) {
    if (f.tipo !== 'TOPPING' || !f.skuExterno || !SKUS_SALSAS.has(f.skuExterno)) continue;
    const o = SALSAS[norm(f.nombreExterno)];
    if (o) toppings.push({ rows: [f], rappi: `Salsa ${f.nombreExterno}`, opcion: o });
    else problemas.push(`Salsa "${f.nombreExterno}": no sé a qué salsa va`);
  }
  for (const t of toppings) {
    const oid = opcionId(t.opcion);
    if (!oid) { problemas.push(`${t.rappi}: no encontré "${t.opcion.opcion}" en "${t.opcion.grupo}"`); continue; }
    if (!t.rows.length) { problemas.push(`${t.rappi}: RAPPI todavía no lo mandó`); continue; }
    for (const row of t.rows) {
      if (row.estado === 'TRADUCIDO' && row.opcionId === oid) { yaEstaban++; continue; }
      try {
        await decidirTraduccion(row.id, { estado: 'TRADUCIDO', opcionId: oid }, quien);
        traducidos++;
      } catch (e) {
        problemas.push(`${t.rappi}: falló al guardar (${motivo(e)})`);
      }
    }
  }

  // Restos de las pruebas en DEV: fuera de la pantalla (nunca un TRADUCIDO).
  const borrar = filas.filter((f) => RESTOS_DE_DEV.includes(f.idExterno) && f.estado !== 'TRADUCIDO');
  let borrados = 0;
  if (borrar.length) {
    try {
      await prisma.traduccionCanal.deleteMany({ where: { id: { in: borrar.map((f) => f.id) } } });
      borrados = borrar.length;
    } catch (e) {
      problemas.push(`No se pudieron borrar los restos de DEV (${motivo(e)})`);
    }
  }
  if (borrados) {
    await recordAudit({
      tabla: 'traducciones_canal',
      registroId: borrar[0]!.id,
      accion: 'DELETE',
      usuarioId: usuario.id,
      pcOrigen: 'admin-web',
      valorAnterior: { motivo: 'Restos de las pruebas en DEV', cantidad: borrar.length, nombres: borrar.map((f) => f.nombreExterno) },
    }).catch(() => {});
  }

  const partes = [
    `${traducidos} traducción(es) aplicada(s)`,
    yaEstaban ? `${yaEstaban} ya estaban bien` : null,
    itemsCorregidos ? `${itemsCorregidos} ítem(s) de ventas anteriores corregido(s)` : null,
    creados.length ? `creado sólo para RAPPI: ${creados.join(', ')}` : null,
    borrados ? `${borrados} resto(s) de las pruebas en DEV borrado(s)` : null,
  ].filter(Boolean);
  return {
    ok: problemas.length === 0,
    traducidos,
    itemsCorregidos,
    borrados,
    creados,
    problemas,
    detalle: `${partes.join(' · ')}.${problemas.length ? ` Revisar: ${problemas.join(' · ')}` : ''}`,
  };
}

/**
 * Versión del paralelismo. Subirla cuando cambie el mapeo de arriba: la API de
 * la nube lo aplica sola al arrancar (una vez por versión), sin que nadie
 * tenga que tocar el botón. v2 (04/12): Picada para 2 = 2 picadas.
 */
const VERSION_PARALELISMO = 2;
const CLAVE_VERSION = 'rappi_paralelismo_version';
/** Usuario de sistema "Canales" (ver venta-canal.ts). */
const USUARIO_SISTEMA = '00000000-0000-0000-0000-000000000009';

export function aplicarParalelismoAlArrancar(): void {
  setTimeout(() => {
    void (async () => {
      try {
        const row = await prisma.configuracionSistema.findUnique({ where: { clave: CLAVE_VERSION } });
        if (Number(row?.valor ?? 0) >= VERSION_PARALELISMO) return;
        const r = await aplicarParalelismoRappi({ id: USUARIO_SISTEMA, nombre: 'Sistema (paralelismo RAPPI)' });
        console.log(`[rappi] paralelismo v${VERSION_PARALELISMO}: ${r.detalle}`);
        if (r.ok) {
          await prisma.configuracionSistema.upsert({
            where: { clave: CLAVE_VERSION },
            create: { clave: CLAVE_VERSION, valor: String(VERSION_PARALELISMO), tipo: 'number', categoria: 'integraciones', descripcion: 'RAPPI: versión del paralelismo del menú aplicada', editable: false },
            update: { valor: String(VERSION_PARALELISMO) },
          });
        }
      } catch (e) {
        console.error('[rappi] no se pudo aplicar el paralelismo al arrancar:', e);
      }
    })();
  }, 20_000);
}
