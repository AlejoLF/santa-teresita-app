/**
 * Diagnóstico (SÓLO LECTURA): el catálogo del POS y las traducciones de RAPPI,
 * para armar el "paralelismo" producto de RAPPI → producto nuestro.
 * Sin datos personales (de los pedidos sólo se muestran los ítems).
 *
 * Uso: Actions → "Cloud Diag" → Run workflow → que = catalogo.
 */
import { Client } from 'pg';
import { pooledUrl, maskUrl } from './_url.mjs';

const url = pooledUrl();
console.log(`▸ Supabase: ${maskUrl(url)}\n`);
const client = new Client({
  connectionString: url,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
});
await client.connect();
await client.query('SET TRANSACTION READ ONLY').catch(() => {});
const q = (sql, p) => client.query(sql, p).then((r) => r.rows);
const seguro = (fn) => fn().catch((e) => console.log(`  (no se pudo leer: ${e.message})`));

try {
  console.log('═══ Catálogo del POS (categoría › tipo › producto) ═══');
  await seguro(async () => {
    const filas = await q(
      `SELECT c.nombre AS cat, t.nombre AS tipo, t.cocina_interviene AS cocina, t.es_subcategoria AS sub,
              p.nombre, p.codigo, p.activo, p.forma_venta, p.unidad_precio, p.precio_base
         FROM productos p JOIN tipos_producto t ON t.id = p.tipo_producto_id
         JOIN categorias c ON c.id = t.categoria_id
        ORDER BY c.orden, c.nombre, t.orden, t.nombre, p.nombre`,
    );
    let ult = '';
    for (const f of filas) {
      const cab = `${f.cat} › ${f.tipo}${f.sub ? ' (sub)' : ''}${f.cocina ? ' [cocina]' : ''}`;
      if (cab !== ult) {
        console.log(`\n${cab}`);
        ult = cab;
      }
      console.log(`  - ${f.nombre} [${f.codigo ?? '—'}] ${f.activo ? '' : '(INACTIVO) '}${f.forma_venta}/${f.unidad_precio} $${f.precio_base}`);
    }
  });

  console.log('\n═══ Grupos de modificadores (sabores, salsas, rellenos…) y a qué aplican ═══');
  await seguro(async () => {
    const grupos = await q(`SELECT id, nombre FROM grupos_modificador ORDER BY nombre`);
    for (const g of grupos) {
      const ops = await q(
        `SELECT nombre, codigo, delta_precio FROM opciones_modificador WHERE grupo_id = $1 ORDER BY orden, nombre`,
        [g.id],
      );
      const aplica = await q(
        `SELECT COALESCE(t.nombre, p.nombre) AS a FROM modificadores_aplicables m
           LEFT JOIN tipos_producto t ON t.id = m.tipo_producto_id
           LEFT JOIN productos p ON p.id = m.producto_id
          WHERE m.grupo_modificador_id = $1`,
        [g.id],
      );
      console.log(`\n${g.nombre} → aplica a: ${aplica.map((x) => x.a).join(', ') || '(nada)'}`);
      console.log(`  ${ops.map((o) => `${o.nombre}${o.codigo ? ` [${o.codigo}]` : ''}${Number(o.delta_precio) ? ` +$${o.delta_precio}` : ''}`).join(' · ')}`);
    }
  });

  console.log('\n═══ Traducciones de RAPPI que ya existen ═══');
  await seguro(async () => {
    for (const t of await q(
      `SELECT tc.tipo, tc.id_externo, tc.sku_externo, tc.nombre_externo, tc.categoria_externa, tc.precio_externo,
              tc.estado, tc.origen, p.nombre AS producto, o.nombre AS opcion
         FROM traducciones_canal tc
         LEFT JOIN productos p ON p.id = tc.producto_id
         LEFT JOIN opciones_modificador o ON o.id = tc.opcion_id
        WHERE tc.plataforma = 'RAPPI' ORDER BY tc.tipo, tc.nombre_externo`,
    )) {
      console.log(
        `• ${t.tipo} ${t.nombre_externo} · id ${t.id_externo} · sku ${t.sku_externo ?? '—'} · ${t.categoria_externa ?? ''} · $${t.precio_externo ?? '—'} · ${t.estado} (${t.origen})` +
          (t.producto ? ` → ${t.producto}${t.opcion ? ` + ${t.opcion}` : ''}` : ''),
      );
    }
  });

  console.log('\n═══ Ítems de los últimos pedidos reales de RAPPI (id / sku / nombre) ═══');
  await seguro(async () => {
    for (const r of await q(
      `SELECT recibido_at, body FROM recepciones_canal
        WHERE canal = 'RAPPI' AND resultado IN ('OK','DUPLICADO') ORDER BY recibido_at DESC LIMIT 5`,
    )) {
      const items = r.body?.order_detail?.items ?? [];
      console.log(`• pedido ${r.body?.order_detail?.order_id ?? '?'}`);
      for (const it of items) {
        console.log(`    - ${it.units ?? it.quantity ?? ''} × ${it.name} · id ${it.id ?? '—'} · sku ${it.sku ?? '—'} · $${it.price ?? '—'}`);
        for (const s of it.subitems ?? []) {
          console.log(`        + ${s.name} · id ${s.id ?? '—'} · sku ${s.sku ?? '—'} · $${s.price ?? '—'}`);
        }
      }
    }
  });
} finally {
  await client.end();
}
