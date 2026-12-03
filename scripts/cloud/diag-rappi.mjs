/**
 * Diagnóstico (SÓLO LECTURA) de los pedidos de RAPPI en Supabase: qué llegó,
 * si se creó la venta, en qué estado/turno quedó, y si se encoló la comanda.
 * Sin datos personales: no imprime nombre/teléfono/dirección del cliente.
 *
 * Uso: Actions → "Cloud Diag" → Run workflow → que = rappi.
 */
import { Client } from 'pg';
import { pooledUrl, maskUrl } from './_url.mjs';

const AR = 'America/Argentina/Buenos_Aires';
const hora = (d) => (d ? new Date(d).toLocaleString('es-AR', { timeZone: AR, hour12: false }) : '—');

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
  console.log('═══ Recepciones de RAPPI (las últimas 15) ═══');
  await seguro(async () => {
    for (const r of await q(
      `SELECT recibido_at, ruta, status, resultado, detalle, id_externo_canal, venta_id
         FROM recepciones_canal WHERE canal = 'RAPPI' OR ruta ILIKE '%rappi%'
        ORDER BY recibido_at DESC LIMIT 15`,
    )) {
      const ruta = r.ruta.replace(/\/channel\/webhook\/rappi\/[^/]+/, '/…/rappi');
      console.log(`• ${hora(r.recibido_at)} · ${ruta} · ${r.status} ${r.resultado} · orden ${r.id_externo_canal ?? '—'} · venta ${r.venta_id ? 'sí' : 'no'}`);
      if (r.detalle) console.log(`    ${String(r.detalle).slice(0, 300)}`);
    }
  });

  console.log('\n═══ Ventas de RAPPI (las últimas 5) ═══');
  await seguro(async () => {
    const ventas = await q(
      `SELECT v.id, v.numero, v.numero_orden_turno, v.estado, v.total, v.tiene_cocina, v.comanda_impresa,
              v.fecha_apertura, v.fecha_finalizacion, v.id_externo_canal, v.modalidad,
              s.fecha AS ses_fecha, s.turno AS ses_turno, s.estado AS ses_estado
         FROM ventas v LEFT JOIN sesiones_caja s ON s.id = v.sesion_caja_id
        WHERE v.canal = 'RAPPI' ORDER BY v.fecha_apertura DESC LIMIT 5`,
    );
    if (!ventas.length) console.log('  (ninguna venta de RAPPI en Supabase)');
    for (const v of ventas) {
      console.log(
        `• #${v.numero} (orden turno ${v.numero_orden_turno}) · ${v.estado} · $${v.total} · ${v.modalidad} · tiene_cocina=${v.tiene_cocina} · comanda_impresa=${v.comanda_impresa}`,
      );
      console.log(`    abierta ${hora(v.fecha_apertura)} · finalizada ${hora(v.fecha_finalizacion)} · orden RAPPI ${v.id_externo_canal}`);
      console.log(
        `    sesión: ${v.ses_fecha ? `${new Date(v.ses_fecha).toISOString().slice(0, 10)} ${v.ses_turno} (${v.ses_estado})` : 'SIN SESIÓN (no entra al cierre)'}`,
      );
      await seguro(async () => {
        for (const it of await q(
          `SELECT i.cantidad, i.subtotal, i.cocina_interviene, p.nombre, p.codigo
             FROM items_venta i JOIN productos p ON p.id = i.producto_id WHERE i.venta_id = $1`,
          [v.id],
        )) {
          console.log(`    - ${it.cantidad} × ${it.nombre}${it.codigo ? ` [${it.codigo}]` : ''} · cocina=${it.cocina_interviene} · $${it.subtotal}`);
        }
      });
      await seguro(async () => {
        const trabajos = await q(
          `SELECT tipo, destino, estado, intentos, ultimo_error, encolado_at, impreso_at
             FROM trabajos_impresion WHERE venta_id = $1 ORDER BY encolado_at`,
          [v.id],
        );
        if (!trabajos.length) console.log('    impresión: NINGÚN trabajo encolado');
        for (const t of trabajos) {
          console.log(
            `    impresión: ${t.tipo} → ${t.destino} · ${t.estado} · intentos ${t.intentos} · encolado ${hora(t.encolado_at)} · impreso ${hora(t.impreso_at)}${t.ultimo_error ? ` · error: ${t.ultimo_error}` : ''}`,
          );
        }
      });
      await seguro(async () => {
        const pagos = await q(`SELECT metodo, monto, estado FROM pagos WHERE venta_id = $1`, [v.id]);
        console.log(`    pagos: ${pagos.map((p) => `${p.metodo} $${p.monto} ${p.estado}`).join(', ') || 'ninguno'}`);
      });
    }
  });

  console.log('\n═══ Ruteo de impresoras (qué canales imprime cada destino) ═══');
  await seguro(async () => {
    for (const c of await q(`SELECT clave, valor FROM configuracion_sistema WHERE categoria = 'impresoras' ORDER BY clave`)) {
      try {
        const v = JSON.parse(c.valor);
        console.log(`• ${c.clave}: activa=${v.activa} · canales=${JSON.stringify(v.canales)}`);
      } catch {
        console.log(`• ${c.clave}: ${String(c.valor).slice(0, 200)}`);
      }
    }
  });

  console.log('\n═══ Llamadas a RAPPI (las últimas 12) ═══');
  await seguro(async () => {
    for (const l of await q(
      `SELECT hecho_at, metodo, contexto, status, ok, error FROM llamadas_canal
        WHERE plataforma = 'RAPPI' ORDER BY hecho_at DESC LIMIT 12`,
    )) {
      console.log(`• ${hora(l.hecho_at)} · ${l.metodo} ${l.contexto ?? ''} · ${l.status ?? '—'} ${l.ok ? 'OK' : 'FALLÓ'}${l.error ? ` · ${String(l.error).slice(0, 160)}` : ''}`);
    }
  });

  console.log('\n═══ Trabajos de impresión de las últimas 2 horas (todos los canales) ═══');
  await seguro(async () => {
    for (const t of await q(
      `SELECT t.tipo, t.destino, t.estado, t.encolado_at, t.impreso_at, v.canal, v.numero
         FROM trabajos_impresion t LEFT JOIN ventas v ON v.id = t.venta_id
        WHERE t.encolado_at > now() - interval '120 minutes' ORDER BY t.encolado_at DESC LIMIT 15`,
    )) {
      console.log(`• ${hora(t.encolado_at)} · ${t.tipo} → ${t.destino} · ${t.estado} · venta ${t.canal ?? '—'} #${t.numero ?? '—'} · impreso ${hora(t.impreso_at)}`);
    }
  });
} finally {
  await client.end();
}
