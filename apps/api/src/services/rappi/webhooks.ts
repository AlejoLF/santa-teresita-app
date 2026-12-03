import { ambienteRappi, getRappiConfig, setRappiConfig } from './config.js';
import { llamarRappi } from './cliente.js';
import { tokenComercio } from './partners.js';
import { ReglaNegocioError } from '../errores.js';

/**
 * Suscripción de webhooks a nivel INTEGRACIÓN y aprovisionamiento de tiendas —
 * lo que el checklist llama "Auto-onboarding". Los webhooks por tienda del
 * portal NO cuentan para esa capacidad. docs/RAPPI-API-REFERENCE.md.
 */

const LEGACY = '/api/v2/restaurants-integrations-public-api';

export const EVENTOS_WEBHOOK = [
  'NEW_ORDER',
  'NEW_ORDER_SCHEDULED',
  'NEW_ORDER_SCHEDULED_CANCELLED',
  'ORDER_EVENT_CANCEL',
  'ORDER_OTHER_EVENT',
  'MENU_APPROVED',
  'MENU_REJECTED',
  'PING',
  'STORE_CONNECTIVITY',
  'ORDER_RT_TRACKING',
  'STORE_PROVISIONING_STATUS',
] as const;
export type EventoWebhook = (typeof EVENTOS_WEBHOOK)[number];

/** `POST /clients/{clientId}/webhooks`. Si no va `secret`, RAPPI no firma. */
export async function suscribirWebhookIntegracion(args: {
  clientId: string;
  evento: EventoWebhook;
  url: string;
  secret: string | null;
}) {
  const r = await llamarRappi({
    arbol: 'legacy',
    metodo: 'POST',
    ruta: `${LEGACY}/clients/${encodeURIComponent(args.clientId)}/webhooks`,
    body: { event: args.evento, url: args.url, ...(args.secret && { secret: args.secret }) },
    contexto: `suscribir webhook ${args.evento}`,
  });
  return { ok: r.ok, status: r.status, respuesta: r.body ?? r.texto };
}

/**
 * `PUT /webhook/{EVENT}/reset-secret`, para cada evento. RAPPI genera el
 * secret de cada webhook de tienda al crearlo, no lo vuelve a mostrar (ni en
 * el portal ni en `GET /webhook/{EVENT}`), y la única forma de volver a
 * tenerlo es regenerarlo: este endpoint lo devuelve. Como son uno POR EVENTO,
 * el resultado es la lista entera, lista para pegar en `RAPPI_WEBHOOK_SECRET`
 * separada por comas (el server verifica la firma contra cada una).
 *
 * Ojo: regenerar invalida el anterior. Entre esto y el redeploy de Railway
 * con el valor nuevo, los webhooks firmados con el viejo se rechazan.
 * Los secrets NO se registran en `llamadas_canal` (ocultarRespuesta).
 */
export async function resetearSecretsWebhooks() {
  const eventos: Array<{ evento: EventoWebhook; ok: boolean; status: number; detalle: string }> = [];
  const secrets: string[] = [];
  for (const evento of EVENTOS_WEBHOOK) {
    const r = await llamarRappi<{ secret?: string; message?: string }>({
      arbol: 'legacy',
      metodo: 'PUT',
      ruta: `${LEGACY}/webhook/${evento}/reset-secret`,
      contexto: `regenerar el secret del webhook ${evento}`,
      ocultarRespuesta: true,
    });
    const secret = typeof r.body?.secret === 'string' ? r.body.secret.trim() : '';
    if (r.ok && secret) {
      secrets.push(secret);
      eventos.push({ evento, ok: true, status: r.status, detalle: `secret nuevo (${secret.length} caracteres)` });
    } else {
      eventos.push({
        evento,
        ok: false,
        status: r.status,
        detalle: r.ok
          ? 'RAPPI respondió sin secret'
          : r.status === 404
            ? 'sin webhook de tienda para este evento en RAPPI (no hace falta)'
            : `RAPPI respondió ${r.status}${r.body?.message ? `: ${r.body.message}` : ''}`,
      });
    }
  }
  const unicos = [...new Set(secrets)];
  return {
    ok: unicos.length > 0,
    eventos,
    claves: unicos.length,
    secret: unicos.length ? unicos.join(',') : null,
    detalle: unicos.length
      ? `RAPPI generó ${unicos.length} secret/s nuevo/s para ${secrets.length} evento/s. Copiá el valor de abajo en RAPPI_WEBHOOK_SECRET (servicio api, Railway) y redeployá: hasta entonces los webhooks firmados con los viejos se rechazan.`
      : 'RAPPI no devolvió ningún secret: fijate el detalle por evento.',
  };
}

/** `POST /stores/provisioning` — responde 202; el resultado llega por STORE_PROVISIONING_STATUS. */
export async function aprovisionarTienda(args: {
  storeId: string;
  nombre: string;
  storeIntegrationId?: string | null;
}) {
  // Self-onboarding: además de nuestro token va el del DUEÑO del comercio
  // (login en Rappi Partners, ver partners.ts). Sin él RAPPI contesta 401/403.
  const comercio = await tokenComercio();
  if (!comercio) {
    throw new ReglaNegocioError(
      'Para aprovisionar, primero conectá la cuenta del comercio (botón "Conectar cuenta del comercio"): RAPPI pide el login del dueño en Rappi Partners.',
    );
  }
  const r = await llamarRappi<{
    batch_id?: string;
    accepted?: Array<{ store_id: string; integration_id: string }>;
    rejected?: Array<{ store_id: string; reason: string }>;
  }>({
    arbol: 'legacy',
    metodo: 'POST',
    ruta: `${LEGACY}/stores/provisioning`,
    body: {
      stores: [
        {
          store_id: args.storeId,
          name: args.nombre,
          status: 'ACTIVE',
          ping_active: true,
          get_menu_active: true,
          cancellation_events: true,
          other_events: true,
          ...(args.storeIntegrationId && { store_integration_id: args.storeIntegrationId }),
        },
      ],
    },
    contexto: `aprovisionar tienda ${args.storeId}`,
    headersExtra: { 'Authorization-Partners': `Bearer ${comercio}` },
  });
  // Errores documentados (portal → Self-Onboarding): 401 token nuestro o del
  // comercio inválido ("Invalid merchant token signature" = se mandó el
  // access_token en vez del id_token); 403 el comercio no corresponde a la
  // integración o "Merchant not authorized in Partners"; 422 todas rechazadas
  // (not_owned: la tienda no es de ese comercio); 424 Partners caído.
  const msg = (r.body as { message?: string } | null)?.message;
  const enDev = ambienteRappi() === 'dev';
  const quienDev = enDev
    ? ' (en DEV, el usuario de prueba del módulo Self Onboarding)'
    : ' (la cuenta con la que se entra a Rappi Aliados / Partners)';
  const queTienda = enDev
    ? 'en DEV usá una de las tiendas de prueba del módulo Self Onboarding.'
    : 'usá el ID de la tienda que ya existe en Rappi (Rappi Aliados → Mis tiendas → "ID") e iniciá sesión con la cuenta dueña de esa tienda. Aprovisionar no crea tiendas: conecta una existente a la integración.';
  const detalle =
    r.status === 401
      ? `RAPPI rechazó un token${msg ? ` (${msg})` : ''}. Si el de la cuenta del comercio venció, volvé a "Conectar cuenta del comercio".`
      : r.status === 403
        ? `RAPPI dice que ese comercio no está autorizado para esta integración${msg ? ` (${msg})` : ''}. El usuario que inició sesión tiene que ser el dueño de la tienda${quienDev}.`
        : r.status === 422
          ? `RAPPI rechazó la tienda${msg ? ` (${msg})` : ''}. "not_owned" = esa tienda no es del comercio que inició sesión: ${queTienda}`
          : r.status === 424
            ? 'Rappi Partners no responde (424). Probá de nuevo en un rato.'
            : r.ok
        ? `RAPPI aceptó el pedido de aprovisionamiento (${r.body?.accepted?.length ?? 0} aceptada/s, ${r.body?.rejected?.length ?? 0} rechazada/s${
            r.body?.rejected?.length ? `: ${r.body.rejected.map((x) => `${x.store_id} ${x.reason}`).join(', ')}` : ''
          }); el resultado final llega por el webhook STORE_PROVISIONING_STATUS.`
        : null;
  return {
    ok: r.ok,
    status: r.status,
    detalle,
    batchId: r.body?.batch_id ?? null,
    aceptadas: r.body?.accepted ?? [],
    rechazadas: r.body?.rejected ?? [],
    respuesta: r.body ?? r.texto,
  };
}

/**
 * `GET /stores/integration-status` (self-onboarding): las tiendas del comercio
 * que inició sesión y si están integradas, y a qué integración. Sirve para
 * diagnosticar "aprovisioné y no aparece": dice el `integration_id` real.
 */
export async function estadoIntegracionTiendas() {
  const comercio = await tokenComercio();
  if (!comercio) {
    throw new ReglaNegocioError('Primero conectá la cuenta del comercio (botón "Conectar cuenta del comercio").');
  }
  type T = { store_id: string | number; name?: string; integrated?: boolean; integration_id?: string | number; children?: T[] };
  const r = await llamarRappi<{ stores?: T[] }>({
    arbol: 'legacy',
    metodo: 'GET',
    ruta: `${LEGACY}/stores/integration-status`,
    contexto: 'estado de integración de las tiendas',
    headersExtra: { 'Authorization-Partners': `Bearer ${comercio}` },
  });
  const planas: Array<{ storeId: string; nombre: string | null; integrada: boolean; integrationId: string | null }> = [];
  const recorrer = (xs: T[] | undefined) => {
    for (const t of xs ?? []) {
      planas.push({
        storeId: String(t.store_id),
        nombre: t.name ?? null,
        integrada: !!t.integrated,
        integrationId: t.integration_id != null ? String(t.integration_id) : null,
      });
      recorrer(t.children);
    }
  };
  recorrer(r.body?.stores);
  const detalle = !r.ok
    ? `RAPPI respondió ${r.status}${(r.body as { message?: string } | null)?.message ? `: ${(r.body as { message?: string }).message}` : ''}`
    : planas.length === 0
      ? 'RAPPI no devolvió tiendas para la cuenta del comercio conectada.'
      : planas
          .map((t) => `${t.storeId}${t.nombre ? ` (${t.nombre})` : ''}: ${t.integrada ? `integrada · integration_id ${t.integrationId ?? '?'}` : 'NO integrada'}`)
          .join(' — ');
  return { ok: r.ok, status: r.status, detalle, tiendas: planas };
}

// ─── PING ────────────────────────────────────────────────────────────────
// RAPPI manda PING para detectar caídas. No se guarda cada uno en el buzón
// (lo llenaría de ruido y desplazaría los pedidos): se recuerda el último, que
// es lo que la pantalla necesita mostrar: "RAPPI nos vio hace 2 minutos".
// Se guarda en `rappi_config` (la base) y no sólo en memoria: el API de la
// nube se reinicia con cada deploy y el dato se perdía. La respuesta al PING
// no espera la escritura — RAPPI mide el tiempo de respuesta.
let ultimoPingEnMemoria: string | null = null;
export function registrarPing(): void {
  const ahora = new Date().toISOString();
  ultimoPingEnMemoria = ahora;
  void setRappiConfig({ ultimoPingAt: ahora }).catch((e) => {
    console.error('[rappi] no se pudo guardar el último PING:', e);
  });
}
export async function ultimoPing(): Promise<string | null> {
  const guardado = (await getRappiConfig()).ultimoPingAt;
  if (!guardado) return ultimoPingEnMemoria;
  if (!ultimoPingEnMemoria) return guardado;
  return guardado > ultimoPingEnMemoria ? guardado : ultimoPingEnMemoria;
}
