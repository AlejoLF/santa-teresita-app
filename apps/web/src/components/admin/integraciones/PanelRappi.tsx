'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { SelfOnboardingRappi } from './SelfOnboardingRappi';
import { cn } from '@/lib/cn';

/**
 * El panel de RAPPI dentro de Configuración → Integraciones.
 *
 * Cada botón es una capacidad del checklist de certificación de RAPPI
 * (docs/RAPPI-INTEGRACION.md). El orden de las secciones es el orden en que
 * hay que hacer las cosas: credenciales → tienda → webhooks → menú → órdenes.
 * Abajo de todo, el registro de cada llamada que le hicimos a RAPPI, con lo que
 * respondió — el espejo del buzón.
 */

interface Estado {
  ambiente: 'dev' | 'prod';
  dominios: { legacy: string; nuevo: string };
  credencialesConfiguradas: boolean;
  firmaConfigurada: boolean;
  firma?: { claves: Array<{ largo: number; huella: string }> };
  ingestaConfigurada: boolean;
  /** Lo que el server encontró raro en sus variables RAPPI_*, y desde cuándo corre. */
  entorno: {
    problemas: Array<{ variable: string; problema: string; grave: boolean }>;
    version: string;
    arrancoAt: string;
    rol: string;
  };
  config: {
    storeId: string | null;
    storeNombre: string | null;
    storeIntegrationId: string | null;
    clientIntegrationId: string | null;
    tomarAutomatico: boolean;
    tiempoCocinaMin: number | null;
    menuOrigen: 'RAPPI' | 'POS';
    menu: { enviadoAt: string | null; items: number | null; estado: string | null; estadoAt: string | null };
  };
  traducciones: {
    productos: { pendientes: number; traducidos: number; ignorados: number };
    toppings: { pendientes: number; traducidos: number; ignorados: number };
    pendientes: number;
  } | null;
  webhooks: { base: string; esLocal: boolean; porEvento: Record<string, string> | null; ultimoPingAt: string | null };
  catalogo: { publicables: number; sinCodigo: number; porPesoSinCantidad: number };
  ultimaLlamada: { hechoAt: string; ok: boolean; contexto: string | null; status: number | null } | null;
  registroListo: boolean;
}

interface Tienda { integrationId: string; rappiId: string; name: string }

interface Llamada {
  id: string; hechoAt: string; metodo: string; ruta: string; contexto: string | null;
  status: number | null; ok: boolean; ms: number; requestBody: unknown; responseBody: unknown;
  responseTexto: string | null; error: string | null;
}

interface OrdenRappi {
  id: string; numero: number; estado: string; total: string; fechaApertura: string;
  idExternoCanal: string | null; enRappi: string;
  items: Array<{ nombreSnapshot: string; cantidad: string }>;
}

/** Los ONCE eventos del portal de RAPPI, en el mismo orden que los lista. Cada uno tiene su URL. */
const EVENTOS_A_CARGAR: Array<{ evento: string; para: string }> = [
  { evento: 'NEW_ORDER', para: 'Pedidos nuevos' },
  { evento: 'NEW_ORDER_SCHEDULED', para: 'Pedidos agendados (se anotan, entran cuando RAPPI los suelta)' },
  { evento: 'NEW_ORDER_SCHEDULED_CANCELLED', para: 'Pedido agendado cancelado' },
  { evento: 'ORDER_EVENT_CANCEL', para: 'Cancelaciones (REQUERIDO)' },
  { evento: 'ORDER_OTHER_EVENT', para: 'Otros eventos del pedido (se registran)' },
  { evento: 'PING', para: 'PING (RAPPI chequea que estemos vivos)' },
  { evento: 'MENU_APPROVED', para: 'Menú aprobado' },
  { evento: 'MENU_REJECTED', para: 'Menú rechazado' },
  { evento: 'STORE_CONNECTIVITY', para: 'Tienda conectada / desconectada' },
  { evento: 'STORE_PROVISIONING_STATUS', para: 'Resultado del aprovisionamiento' },
  { evento: 'ORDER_RT_TRACKING', para: 'Seguimiento del repartidor (se registra)' },
];

const CANCEL_TYPES = [
  ['ITEM_OUT_OF_STOCK', 'Sin stock de un producto'],
  ['ITEM_NOT_FOUND', 'Un producto no existe'],
  ['ITEM_WRONG_PRICE', 'Precio equivocado'],
  ['ORDER_MISSING_INFORMATION', 'Falta información'],
  ['ORDER_MISSING_ADDRESS_INFORMATION', 'Falta la dirección'],
  ['ORDER_TOTAL_INCORRECT', 'Total incorrecto'],
] as const;
const etiquetaCancel = (v: string): string => CANCEL_TYPES.find(([k]) => k === v)?.[1] ?? '';

function hora(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

/** "hace 3 min" / "hace 2 h" / "hace 5 días", para que se lea sin hacer cuentas. */
function hace(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return 'recién';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.round(h / 24)} días`;
}

function Copiable({ valor, etiqueta }: { valor: string; etiqueta: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <div className="rounded-lg border border-cream-300 bg-cream-50 p-2.5">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-2xs uppercase tracking-wider text-ink-500">{etiqueta}</span>
        <button type="button" className="text-2xs text-teresita-700 hover:underline shrink-0"
          onClick={() => { void navigator.clipboard?.writeText(valor); setCopiado(true); setTimeout(() => setCopiado(false), 1500); }}>
          {copiado ? '✓ copiado' : 'copiar'}
        </button>
      </div>
      <p className="font-mono text-2xs text-ink-900 break-all">{valor}</p>
    </div>
  );
}

function Chip({ ok, texto }: { ok: boolean | null; texto: string }) {
  return (
    <span className={cn('text-2xs px-2 py-0.5 rounded-full whitespace-nowrap',
      ok === null ? 'bg-cream-200 text-ink-700' : ok ? 'bg-teresita-100 text-teresita-900' : 'bg-pomodoro-100 text-pomodoro-600')}>
      {texto}
    </span>
  );
}

/** Lo que RAPPI respondió, en criollo, para mostrarlo debajo del botón que se tocó. */
function Resultado({ r }: { r: { ok?: boolean; status?: number; explicacion?: string | null; error?: string; detalle?: string; mensaje?: string | null } | null }) {
  if (!r) return null;
  const ok = r.ok ?? !r.error;
  return (
    <p className={cn('text-xs mt-1', ok ? 'text-teresita-900' : 'text-pomodoro-600')}>
      {ok ? '✓' : '✗'} {r.detalle ?? r.mensaje ?? r.explicacion ?? r.error ?? (r.status ? `RAPPI respondió ${r.status}` : 'listo')}
    </p>
  );
}

export function PanelRappi({ tick = 0, onActualizar }: { tick?: number; onActualizar?: () => void } = {}) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [cargando, setCargando] = useState(false);
  const [tiendas, setTiendas] = useState<Tienda[] | null>(null);
  const [llamadas, setLlamadas] = useState<Llamada[]>([]);
  const [ordenes, setOrdenes] = useState<OrdenRappi[]>([]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [res, setRes] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [menuPreview, setMenuPreview] = useState<{ resumen: { productos: number; toppings: number; categorias: number; excluidos: Array<{ nombre: string; motivo: string }>; combosOmitidos: number; lista: string } } | null>(null);
  const [clientId, setClientId] = useState('');
  const [tiempoCocina, setTiempoCocina] = useState('');
  const [rechazo, setRechazo] = useState<{ id: string; tipo: string; motivo: string } | null>(null);
  const [secretsNuevos, setSecretsNuevos] = useState<{ secret: string | null; claves: number; eventos: Array<{ evento: string; ok: boolean; detalle: string }> } | null>(null);
  const confirmarRechazo = (ventaId: string) => {
    const rj = rechazo;
    if (!rj || !rj.motivo.trim()) return;
    setRechazo(null);
    void accion(`o-${ventaId}`, () => api.post(`/admin/rappi/ordenes/${rj.id}/rechazar`, { cancelType: rj.tipo, reason: rj.motivo.trim() }));
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    const [e, l, o] = await Promise.allSettled([
      api.get<Estado>('/admin/rappi/estado'),
      api.get<{ llamadas: Llamada[] }>('/admin/rappi/llamadas?limite=30'),
      api.get<{ ordenes: OrdenRappi[] }>('/admin/rappi/ordenes?limite=15'),
    ]);
    if (e.status === 'fulfilled') {
      setEstado(e.value);
      setClientId(e.value.config.clientIntegrationId ?? '');
      setTiempoCocina(e.value.config.tiempoCocinaMin?.toString() ?? '');
    }
    if (l.status === 'fulfilled') setLlamadas(l.value.llamadas);
    if (o.status === 'fulfilled') setOrdenes(o.value.ordenes);
    const f = [e, l, o].find((x) => x.status === 'rejected');
    setError(f && f.status === 'rejected' ? (f.reason instanceof Error ? f.reason.message : 'No se pudo cargar') : null);
    setCargando(false);
  }, []);

  // Se recarga al montar y cada vez que la pantalla de afuera pide refrescar (`tick`).
  useEffect(() => { void cargar(); }, [cargar, tick]);

  // Los pedidos entran solos por el webhook: cada 10 s se vuelven a pedir (sólo
  // ellos, no toda la pantalla) para que aparezcan sin tocar "Actualizar". No
  // se pisa una acción en curso ni se pollea con la pestaña en segundo plano.
  const ocupadoRef = useRef<string | null>(null);
  ocupadoRef.current = ocupado;
  useEffect(() => {
    const id = setInterval(() => {
      if (ocupadoRef.current !== null || document.hidden) return;
      api.get<{ ordenes: OrdenRappi[] }>('/admin/rappi/ordenes?limite=15')
        .then((o) => setOrdenes(o.ordenes))
        .catch(() => { /* la próxima vuelta lo intenta de nuevo */ });
    }, 10_000);
    return () => clearInterval(id);
  }, []);

  /** Corre una acción contra RAPPI, guarda lo que respondió bajo `clave`, y refresca. */
  async function accion(clave: string, fn: () => Promise<unknown>) {
    setOcupado(clave);
    try {
      const r = await fn();
      setRes((prev) => ({ ...prev, [clave]: r }));
    } catch (e) {
      setRes((prev) => ({ ...prev, [clave]: { ok: false, error: e instanceof Error ? e.message : 'falló' } }));
    } finally {
      setOcupado(null);
      void cargar();
    }
  }
  const r = (clave: string) => (res[clave] as never) ?? null;
  const cfg = estado?.config;
  const storeId = cfg?.storeId;

  if (!estado) return <section className="card p-5"><p className="text-sm text-ink-500">Cargando RAPPI…</p></section>;

  return (
    <section className="card p-5 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg text-teresita-700">RAPPI — integración</h2>
          <p className="text-sm text-ink-500">
            Lo que RAPPI nos pide para certificar: cada botón es un ítem de su lista. Ambiente{' '}
            <strong>{estado.ambiente === 'dev' ? 'de prueba (DEV)' : 'PRODUCCIÓN'}</strong>.
          </p>
          <p className="text-xs text-ink-500 mt-1">
            El server que responde es la versión <span className="font-mono">{estado.entorno.version}</span> y arrancó el{' '}
            {fechaHora(estado.entorno.arrancoAt)} ({hace(estado.entorno.arrancoAt)}). Si cambiaste variables después de esa hora, ese cambio todavía no está corriendo.
          </p>
        </div>
        <Button variant="secondary" disabled={cargando} onClick={() => { void cargar(); onActualizar?.(); }}>{cargando ? 'Actualizando…' : 'Actualizar'}</Button>
      </div>
      {error && <p className="text-sm text-pomodoro-600">{error}</p>}

      {/* ── 1. Credenciales ── */}
      <div className="flex flex-wrap gap-1.5 items-center">
        <Chip ok={estado.credencialesConfiguradas} texto={estado.credencialesConfiguradas ? 'credenciales cargadas' : 'faltan RAPPI_CLIENT_ID / SECRET'} />
        <Chip ok={estado.ingestaConfigurada} texto={estado.ingestaConfigurada ? 'ingesta prendida' : 'falta CHANNEL_INGEST_TOKEN'} />
        <Chip ok={estado.firmaConfigurada} texto={estado.firmaConfigurada ? 'firma de webhooks exigida' : 'sin RAPPI_WEBHOOK_SECRET: se acepta todo'} />
        <Chip ok={storeId ? true : null} texto={storeId ? `tienda ${cfg?.storeNombre ?? storeId}` : 'sin tienda elegida'} />
        <Chip ok={estado.webhooks.ultimoPingAt ? true : null} texto={estado.webhooks.ultimoPingAt ? `último PING ${hora(estado.webhooks.ultimoPingAt)}` : 'RAPPI todavía no hizo PING'} />
      </div>
      {estado.firmaConfigurada && (estado.firma?.claves.length ?? 0) > 0 && (
        <p className="text-2xs text-ink-500">
          Secret de webhooks cargado en el server: {estado.firma!.claves.length} clave/s ·{' '}
          {estado.firma!.claves.map((c) => `${c.huella} (${c.largo} caracteres)`).join(' · ')}.
          Para saber si es el mismo que tiene RAPPI: en el portal, módulo Webhooks, mirá cómo empieza y termina el secret de esta integración y comparalo con esto. Si no coincide, copiá el del portal a RAPPI_WEBHOOK_SECRET en Railway y redeployá; si el portal ya no lo muestra, regeneralo ahí y copiá el nuevo.
        </p>
      )}
      {estado.entorno.problemas.length > 0 && (
        <div className={cn('rounded-lg border p-3 text-sm text-ink-700', estado.entorno.problemas.some((p) => p.grave) ? 'border-pomodoro-600/30 bg-pomodoro-100' : 'border-saffron-600/30 bg-saffron-100')}>
          {!estado.credencialesConfiguradas && (
            <p className="mb-2"><strong>Todo lo que va hacia RAPPI está apagado.</strong> Los pedidos que RAPPI mande igual entran.</p>
          )}
          <p className="mb-1">En las variables del server ({estado.entorno.rol === 'cloud' ? 'Railway → el servicio de la API → Variables' : 'el .env del server'}):</p>
          <ul className="list-disc pl-5 space-y-0.5">
            {estado.entorno.problemas.map((p, i) => (
              <li key={i} className={p.grave ? '' : 'text-ink-500'}>
                <code className="font-mono">{p.variable}</code> {p.problema}
              </li>
            ))}
          </ul>
          {!estado.credencialesConfiguradas && (
            <p className="mt-2 text-xs text-ink-500">
              Si en Railway las ves cargadas: fijate que estén en el servicio de la API (no en otro servicio ni sólo como variables compartidas del proyecto), con el nombre exacto, y que el último deploy en <em>Deployments</em> esté en verde — si falló, sigue corriendo el anterior. La hora de arranque de arriba dice qué deploy es el que está respondiendo.
            </p>
          )}
        </div>
      )}
      {estado.credencialesConfiguradas && (
        <div>
          <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('cred', () => api.post('/admin/rappi/credenciales/probar', {}))}>
            {ocupado === 'cred' ? 'Probando…' : 'Probar credenciales'}
          </Button>
          <Resultado r={r('cred')} />
        </div>
      )}

      {/* ── 2. Tienda ── */}
      <div className="border-t border-cream-200 pt-4 space-y-2">
        <h3 className="font-medium text-ink-900">1 · Tienda</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" disabled={ocupado !== null || !estado.credencialesConfiguradas}
            onClick={() => void accion('tiendas', async () => { const x = await api.post<{ tiendas: Tienda[] }>('/admin/rappi/tiendas/listar', {}); setTiendas(x.tiendas); return { ok: true, detalle: `${x.tiendas.length} tienda(s)` }; })}>
            {ocupado === 'tiendas' ? 'Consultando…' : 'Listar tiendas'}
          </Button>
          {storeId && (
            <>
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('integrada', () => api.put(`/admin/rappi/tiendas/${storeId}/integrada`, { integrada: true }))}>Activar integración</Button>
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('integrada', () => api.put(`/admin/rappi/tiendas/${storeId}/integrada`, { integrada: false }))}>Desactivar</Button>
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('abierta', () => api.put(`/admin/rappi/tiendas/${storeId}/habilitada`, { habilitada: true }))}>Abrir tienda</Button>
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('abierta', () => api.put(`/admin/rappi/tiendas/${storeId}/habilitada`, { habilitada: false }))}>Cerrar tienda</Button>
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('horarios', () => api.post(`/admin/rappi/tiendas/${storeId}/horarios`, {}))}>Enviar horarios (los de los turnos)</Button>
            </>
          )}
        </div>
        <Resultado r={r('tiendas')} /><Resultado r={r('integrada')} /><Resultado r={r('abierta')} /><Resultado r={r('horarios')} />
        {tiendas && (tiendas.length > 1 || !tiendas.some((t) => t.rappiId === storeId)) && tiendas.length > 0 && (
          <select className="input w-auto" value={storeId ?? ''} onChange={(e) => {
            const t = tiendas.find((x) => x.rappiId === e.target.value);
            if (t) void accion('elegir', () => api.put('/admin/rappi/config', { storeId: t.rappiId, storeNombre: t.name, storeIntegrationId: t.integrationId }));
          }}>
            <option value="">Elegí la tienda…</option>
            {tiendas.map((t) => <option key={t.rappiId} value={t.rappiId}>{t.name} ({t.rappiId})</option>)}
          </select>
        )}
      </div>

      <SelfOnboardingRappi
        storeId={storeId}
        storeNombre={cfg?.storeNombre}
        habilitado={estado.credencialesConfiguradas}
        onCambio={() => void cargar()}
      />

      {/* ── 3. Webhooks ── */}
      <div className="border-t border-cream-200 pt-4 space-y-2">
        <h3 className="font-medium text-ink-900">2 · Webhooks — las direcciones que RAPPI tiene que tener</h3>
        {estado.webhooks.esLocal && (
          <p className="text-2xs text-saffron-600">Estás en la app instalada: estas direcciones son de esta computadora. Abrí esto desde el navegador para las buenas.</p>
        )}
        <p className="text-xs text-ink-500">
          Una por evento. Se cargan a mano en el portal de RAPPI (módulo Webhooks), o con el botón si tenés el clientId de la integración.
          Llevan la clave adentro: no las pegues en un chat.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {estado.webhooks.porEvento && EVENTOS_A_CARGAR.map(({ evento, para }) => (
            <div key={evento} className="space-y-1">
              <Copiable etiqueta={`${evento} — ${para}`} valor={estado.webhooks.porEvento![evento]!} />
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" disabled={ocupado !== null || estado.webhooks.esLocal}
                  onClick={() => void accion(`sus-${evento}`, () => api.post('/admin/rappi/webhooks/suscribir', { evento }))}>
                  Suscribir por API
                </Button>
                <Resultado r={r(`sus-${evento}`)} />
              </div>
            </div>
          ))}
        </div>
        <div className="rounded-lg border border-teresita-300 bg-teresita-50/40 p-3 space-y-2">
          <p className="text-sm font-medium text-ink-900">Configurar todo por API (recomendado en producción)</p>
          <p className="text-2xs text-ink-600">
            Deja todos los eventos de la tienda elegida apuntando a estas direcciones, en la integración de NUESTRAS credenciales (en producción el módulo
            Webhooks del Integrations Manager puede mostrar otra). Al final genera los secrets y te los muestra una sola vez para{' '}
            <span className="font-mono">RAPPI_WEBHOOK_SECRET</span> (Railway). Hacelo con la tienda cerrada: hasta que Railway tenga el secret nuevo, RAPPI no puede entregar pedidos.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="secondary" size="sm" disabled={ocupado !== null || !estado.credencialesConfiguradas}
              onClick={() => void accion('enrappi', async () => {
                const x = await api.get<{ ok: boolean; detalle: string; eventos: Array<{ evento: string; tiendas: Array<{ storeId: string; url: string; estado: string }> }> }>('/admin/rappi/webhooks/en-rappi');
                const lineas = x.eventos.map((e) => `${e.evento}: ${e.tiendas.map((t) => `${t.storeId} ${t.estado}${t.url.includes('/channel/webhook/rappi/') ? '' : ' (URL ajena)'}`).join(', ') || 'sin tiendas'}`);
                return { ok: x.ok, detalle: [x.detalle, ...lineas].join(' · ') };
              })}>
              Ver webhooks en RAPPI
            </Button>
            <Button size="sm" disabled={ocupado !== null || !storeId || !estado.credencialesConfiguradas || estado.webhooks.esLocal}
              onClick={() => {
                if (!confirm(`¿Configurar los webhooks de la tienda ${storeId} en RAPPI y generar secrets nuevos? Después hay que pegar el secret en Railway.`)) return;
                setSecretsNuevos(null);
                void accion('configwh', async () => {
                  const x = await api.post<{ ok: boolean; detalle: string; secret: string | null; claves: number; eventos: Array<{ evento: string; ok: boolean; detalle: string }> }>('/admin/rappi/webhooks/configurar-tienda', {});
                  setSecretsNuevos(x);
                  return x;
                });
              }}>
              {ocupado === 'configwh' ? 'Configurando…' : 'Configurar webhooks de la tienda'}
            </Button>
          </div>
          <Resultado r={r('enrappi')} />
          <Resultado r={r('configwh')} />
        </div>
        <div className="rounded-lg border border-cream-300 p-3 space-y-2">
          <p className="text-sm font-medium text-ink-900">El secret con el que RAPPI firma</p>
          <p className="text-2xs text-ink-600">
            Cada webhook de tienda tiene SU secret, lo genera RAPPI al crearlo y no lo vuelve a mostrar. Si los tests dan 401 por firma, este botón le pide a RAPPI un secret nuevo por evento y te los muestra una sola vez,
            listos para pegar en <span className="font-mono">RAPPI_WEBHOOK_SECRET</span> (servicio api, Railway). Después: redeploy, "Actualizar" acá, y volver a testear en el portal.
            Ojo: regenerar invalida los secrets viejos al instante.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="secondary" size="sm" disabled={ocupado !== null || !estado.credencialesConfiguradas}
              onClick={() => { setSecretsNuevos(null); void accion('resetsec', async () => { const x = await api.post<{ ok: boolean; detalle: string; secret: string | null; claves: number; eventos: Array<{ evento: string; ok: boolean; detalle: string }> }>('/admin/rappi/webhooks/reset-secrets', {}); setSecretsNuevos(x); return x; }); }}>
              {ocupado === 'resetsec' ? 'Pidiendo a RAPPI…' : 'Regenerar los secrets en RAPPI'}
            </Button>
            <Resultado r={r('resetsec')} />
          </div>
          {secretsNuevos?.secret && (
            <Copiable etiqueta={`RAPPI_WEBHOOK_SECRET — ${secretsNuevos.claves} clave/s, separadas por coma (se muestra una sola vez)`} valor={secretsNuevos.secret} />
          )}
          {secretsNuevos && (
            <ul className="text-2xs text-ink-600 grid gap-0.5 sm:grid-cols-2">
              {secretsNuevos.eventos.map((e) => <li key={e.evento}>{e.ok ? '✓' : '✗'} {e.evento}: {e.detalle}</li>)}
            </ul>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-xs text-ink-700">clientId de la integración (lo da RAPPI):</label>
          <input className="input w-64 font-mono text-xs" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="por ejemplo 3f2a…" />
          <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('clientid', () => api.put('/admin/rappi/config', { clientIntegrationId: clientId.trim() || null }))}>Guardar</Button>
        </div>
      </div>

      {/* ── 4. Menú ── */}
      <div className="border-t border-cream-200 pt-4 space-y-2">
        <h3 className="font-medium text-ink-900">3 · Menú</h3>
        <div className="flex flex-wrap gap-4 text-sm text-ink-700">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="menuOrigen" checked={(cfg?.menuOrigen ?? 'RAPPI') === 'RAPPI'} disabled={ocupado !== null}
              onChange={() => void accion('origen', () => api.put('/admin/rappi/config', { menuOrigen: 'RAPPI' }))} />
            El menú se maneja en la web de RAPPI (los pedidos se traducen)
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="menuOrigen" checked={cfg?.menuOrigen === 'POS'} disabled={ocupado !== null}
              onChange={() => { if (confirm('¿Publicar el catálogo del POS en RAPPI? Reemplaza el menú que la encargada tiene allá.')) void accion('origen', () => api.put('/admin/rappi/config', { menuOrigen: 'POS' })); }} />
            El POS publica su catálogo en RAPPI
          </label>
        </div>
        <Resultado r={r('origen')} />
        {(cfg?.menuOrigen ?? 'RAPPI') === 'RAPPI' ? (
          <div className="space-y-2">
            <p className="text-xs text-ink-500">
              Cada producto y extra de RAPPI se traduce a uno nuestro para contar lo que se vende; el precio es siempre el de RAPPI.
              Lo que llega sin traducir entra igual como "RAPPI — sin traducir" y queda pendiente.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {estado.traducciones && (
                <Chip ok={estado.traducciones.pendientes === 0 ? true : false}
                  texto={estado.traducciones.pendientes === 0
                    ? `todo traducido (${estado.traducciones.productos.traducidos} productos, ${estado.traducciones.toppings.traducidos} extras)`
                    : `${estado.traducciones.pendientes} sin traducir`} />
              )}
              <a href="/admin/configuracion/integraciones/rappi-menu" className="btn btn-secondary btn-sm">Traducir el menú de RAPPI →</a>
              <Button variant="secondary" size="sm" disabled={ocupado !== null || !storeId} onClick={() => void accion('menuest', () => api.get('/admin/rappi/menu/estado'))}>Consultar estado del menú en RAPPI</Button>
            </div>
            <Resultado r={r('menuest')} />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={ocupado !== null}
                onClick={() => {
                  if (!confirm('¿Aplicar el paralelismo del menú de RAPPI de Santa Teresita? Traduce productos, rellenos, sabores y salsas, crea las salsas que existen sólo en RAPPI y borra los restos de las pruebas en DEV.')) return;
                  void accion('paralelismo', () => api.post('/admin/rappi/traducciones/paralelismo', {}));
                }}>
                {ocupado === 'paralelismo' ? 'Aplicando…' : 'Aplicar paralelismo de Santa Teresita'}
              </Button>
              <span className="text-2xs text-ink-500">Se puede repetir: no duplica nada.</span>
            </div>
            <Resultado r={r('paralelismo')} />
            <p className="text-2xs text-ink-500">
              Para la certificación: "Consultar estado del menú" cuenta con una consulta; "Disponibilidad de productos" cuenta al prender o apagar
              algo desde la pantalla de traducción (botones "apagar en RAPPI" / "prender en RAPPI").
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-ink-500">
              Se arma desde el catálogo con los precios de la lista RAPPI. {estado.catalogo.publicables} productos con código
              {estado.catalogo.sinCodigo > 0 && <span className="text-saffron-600"> · {estado.catalogo.sinCodigo} sin código (no se publican)</span>}
              {estado.catalogo.porPesoSinCantidad > 0 && <span className="text-saffron-600"> · {estado.catalogo.porPesoSinCantidad} por peso sin cantidad por defecto (no se publican)</span>}.
              {cfg?.menu.enviadoAt && <> Último envío {hora(cfg.menu.enviadoAt)} ({cfg.menu.items} productos) → <strong>{cfg.menu.estado ?? 'sin respuesta'}</strong>{cfg.menu.estadoAt && ` el ${hora(cfg.menu.estadoAt)}`}.</>}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={ocupado !== null} onClick={() => void accion('preview', async () => { const m = await api.get<typeof menuPreview>('/admin/rappi/menu/vista-previa'); setMenuPreview(m); return { ok: true, detalle: `${m!.resumen.productos} productos, ${m!.resumen.toppings} sabores/extras, ${m!.resumen.categorias} categorías` }; })}>Vista previa</Button>
              <Button size="sm" disabled={ocupado !== null || !storeId} onClick={() => { if (confirm('¿Enviar el menú a RAPPI? Reemplaza el que tenga.')) void accion('menu', () => api.post('/admin/rappi/menu/enviar', {})); }}>Enviar menú a RAPPI</Button>
              <Button variant="secondary" size="sm" disabled={ocupado !== null || !storeId} onClick={() => void accion('menuest', () => api.get('/admin/rappi/menu/estado'))}>Consultar aprobación</Button>
            </div>
            <Resultado r={r('preview')} /><Resultado r={r('menu')} /><Resultado r={r('menuest')} />
            {menuPreview && menuPreview.resumen.excluidos.length > 0 && (
              <details className="text-xs text-ink-700">
                <summary className="cursor-pointer text-saffron-600">{menuPreview.resumen.excluidos.length} productos quedan afuera — ver por qué</summary>
                <ul className="mt-1 list-disc pl-5">{menuPreview.resumen.excluidos.map((x) => <li key={x.nombre}>{x.nombre}: {x.motivo}</li>)}</ul>
              </details>
            )}
          </div>
        )}
      </div>

      {/* ── 5. Órdenes ── */}
      <div className="border-t border-cream-200 pt-4 space-y-2">
        <h3 className="font-medium text-ink-900">4 · Pedidos</h3>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="secondary" size="sm" disabled={ocupado !== null}
            onClick={() => void accion('probarcomanda', () => api.post('/admin/rappi/probar-comanda', {}))}>
            {ocupado === 'probarcomanda' ? 'Enviando…' : 'Imprimir comanda de prueba'}
          </Button>
          <span className="text-2xs text-ink-500">Como un pedido real (formato RAPPI, mismas comanderas), marcada PRUEBA. No crea venta.</span>
        </div>
        <Resultado r={r('probarcomanda')} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-ink-700 cursor-pointer">
            <input type="checkbox" className="w-4 h-4" checked={cfg?.tomarAutomatico ?? false} disabled={ocupado !== null}
              onChange={(e) => void accion('auto', () => api.put('/admin/rappi/config', { tomarAutomatico: e.target.checked }))} />
            Tomar los pedidos automáticamente al llegar
          </label>
          <label className="flex items-center gap-2 text-xs text-ink-700">
            tiempo de cocina (min)
            <input className="input w-20" type="number" min={1} max={180} value={tiempoCocina} onChange={(e) => setTiempoCocina(e.target.value)}
              onBlur={() => void accion('cocina', () => api.put('/admin/rappi/config', { tiempoCocinaMin: tiempoCocina ? Number(tiempoCocina) : null }))} />
          </label>
        </div>
        <p className="text-2xs text-ink-500">
          RAPPI cancela sola lo que no se toma en 6 minutos. Con esto apagado, hay que tomar cada pedido acá abajo.
        </p>
        {ordenes.length === 0 ? <p className="text-sm text-ink-500 italic">Todavía no entró ningún pedido de RAPPI.</p> : (
          <div className="divide-y divide-cream-200">
            {ordenes.map((o) => (
              <div key={o.id} className="py-2 flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-ink-900">#{o.numero} · <span className="font-mono text-xs">{o.idExternoCanal}</span> · {hora(o.fechaApertura)}</div>
                  <div className="text-2xs text-ink-500 truncate">{o.items.map((i) => `${i.cantidad}× ${i.nombreSnapshot}`).join(', ')}</div>
                </div>
                <MoneyAmount value={o.total} className="text-sm" />
                <Chip ok={o.estado === 'ANULADA' ? false : o.enRappi === 'SIN_RESPUESTA' ? null : true}
                  texto={o.estado === 'ANULADA' ? 'anulada' : o.enRappi === 'TOMADA' ? 'tomada' : o.enRappi === 'RECHAZADA' ? 'rechazada' : o.enRappi === 'LISTA' ? 'lista para retiro' : 'sin responder a RAPPI'} />
                {o.idExternoCanal && (() => {
                  // Sólo lo que RAPPI acepta en cada estado (managing-user-orders):
                  // SENT → tomar o rechazar; TAKEN → listo; después, nada. Los
                  // botones quedan a la vista pero apagados, así se ve qué ya pasó.
                  const viva = o.estado !== 'ANULADA';
                  const puedeTomar = viva && o.enRappi === 'SIN_RESPUESTA';
                  const puedeListo = viva && o.enRappi === 'TOMADA';
                  const puedeRechazar = viva && o.enRappi === 'SIN_RESPUESTA';
                  return (
                    <div className="flex gap-1 items-center">
                      <Button size="sm" disabled={ocupado !== null || !puedeTomar} title={puedeTomar ? undefined : 'Ya se respondió a RAPPI'}
                        onClick={() => void accion(`o-${o.id}`, () => api.post(`/admin/rappi/ordenes/${o.idExternoCanal}/tomar`, {}))}>
                        {o.enRappi === 'TOMADA' || o.enRappi === 'LISTA' ? 'Tomada' : 'Tomar'}
                      </Button>
                      <Button variant="secondary" size="sm" disabled={ocupado !== null || !puedeListo} title={puedeListo ? undefined : o.enRappi === 'LISTA' ? 'Ya avisada como lista' : 'Primero hay que tomarla'}
                        onClick={() => void accion(`o-${o.id}`, () => api.post(`/admin/rappi/ordenes/${o.idExternoCanal}/lista`, {}))}>
                        {o.enRappi === 'LISTA' ? 'Lista' : 'Listo'}
                      </Button>
                      <Button variant={rechazo?.id === o.idExternoCanal ? 'destructive' : 'secondary'} size="sm" disabled={ocupado !== null || !puedeRechazar}
                        title={puedeRechazar ? undefined : o.enRappi === 'RECHAZADA' ? 'Ya rechazada' : 'Una orden tomada no se rechaza: se cancela desde RAPPI'}
                        onClick={() => setRechazo(rechazo?.id === o.idExternoCanal ? null : { id: o.idExternoCanal!, tipo: 'ORDER_MISSING_INFORMATION', motivo: etiquetaCancel('ORDER_MISSING_INFORMATION') })}>
                        {o.enRappi === 'RECHAZADA' ? 'Rechazada' : 'Rechazar'}
                      </Button>
                    </div>
                  );
                })()}
                {rechazo && rechazo.id === o.idExternoCanal && (
                  <div className="w-full rounded-lg border border-red-200 bg-red-50/40 p-3 space-y-2 text-sm">
                    <p className="font-medium text-ink-900">Rechazar el pedido #{o.numero} en RAPPI</p>
                    <p className="text-2xs text-ink-600">Elegí por qué y tocá <b>Confirmar rechazo</b>. RAPPI le avisa al cliente y cancela el pedido; acá queda anulado.</p>
                    <select className="input w-full" value={rechazo.tipo}
                      onChange={(e) => setRechazo({ ...rechazo, tipo: e.target.value, motivo: rechazo.motivo.trim() === etiquetaCancel(rechazo.tipo) ? etiquetaCancel(e.target.value) : rechazo.motivo })}>
                      {CANCEL_TYPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </select>
                    <input className="input w-full" autoFocus placeholder="Motivo (lo ve RAPPI)" maxLength={300} value={rechazo.motivo}
                      onChange={(e) => setRechazo({ ...rechazo, motivo: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter' && rechazo.motivo.trim()) confirmarRechazo(o.id); }} />
                    <div className="flex gap-2">
                      <Button size="sm" disabled={!rechazo.motivo.trim() || ocupado !== null} onClick={() => confirmarRechazo(o.id)}>Confirmar rechazo</Button>
                      <Button variant="secondary" size="sm" onClick={() => setRechazo(null)}>No rechazar</Button>
                    </div>
                    <p className="text-2xs text-ink-500">Los motivos "por producto" exigen decir cuál: si RAPPI lo rechaza, usá "Falta información".</p>
                  </div>
                )}
                <div className="w-full"><Resultado r={r(`o-${o.id}`)} /></div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── 6. Registro ── */}
      <div className="border-t border-cream-200 pt-4 space-y-2">
        <h3 className="font-medium text-ink-900">Lo que le dijimos a RAPPI</h3>
        {!estado.registroListo && (
          <p className="text-2xs text-saffron-600">Falta correr Cloud Migrate: la tabla del registro todavía no existe. Las llamadas se hacen igual, pero no quedan anotadas.</p>
        )}
        {llamadas.length === 0 ? <p className="text-sm text-ink-500 italic">Todavía no se hizo ninguna llamada.</p> : (
          <div className="divide-y divide-cream-200">
            {llamadas.map((l) => {
              const esta = abierta === l.id;
              return (
                <div key={l.id} className="py-1.5">
                  <button type="button" className="w-full text-left flex items-start gap-2 hover:bg-cream-50 rounded px-1 py-0.5" onClick={() => setAbierta(esta ? null : l.id)}>
                    <Chip ok={l.ok} texto={l.ok ? 'ok' : 'falló'} />
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs text-ink-700">{hora(l.hechoAt)} · {l.contexto ?? l.ruta}</span>
                      {l.error && <span className="block text-2xs text-pomodoro-600">{l.error}</span>}
                    </span>
                    <span className="text-2xs font-mono text-ink-400 shrink-0">{l.status ?? '—'} · {l.ms} ms</span>
                  </button>
                  {esta && (
                    <div className="mt-1 px-1 space-y-1">
                      <p className="text-2xs font-mono text-ink-500">{l.metodo} {l.ruta}</p>
                      {l.requestBody != null && <pre className="text-2xs font-mono bg-cream-100 text-ink-700 p-2 rounded overflow-x-auto max-h-48">{JSON.stringify(l.requestBody, null, 2)}</pre>}
                      <pre className="text-2xs font-mono bg-ink-900 text-cream-100 p-2 rounded overflow-x-auto max-h-48">{l.responseBody != null ? JSON.stringify(l.responseBody, null, 2) : (l.responseTexto ?? '(sin cuerpo)')}</pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
