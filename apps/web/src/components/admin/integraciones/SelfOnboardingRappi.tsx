'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';

/**
 * Self-onboarding de RAPPI (capacidad "Auto-onboarding" del checklist, 02/12).
 *
 * Aprovisionar tiendas por API exige, además de nuestro token, el de la cuenta
 * del DUEÑO del comercio en Rappi Partners. Acá:
 *   1. se guarda el Client ID del módulo Self Onboarding del Integrations
 *      Manager y se muestra la dirección de vuelta que hay que registrar allá;
 *   2. "Conectar cuenta del comercio" abre el login de Rappi Partners; al
 *      volver, el API guarda el token (nunca llega a esta pantalla);
 *   3. "Aprovisionar" manda la tienda (la elegida o una de prueba).
 * Ver apps/api/src/services/rappi/partners.ts.
 */

interface EstadoPartners {
  clientId: string | null;
  conectado: boolean;
  vencido: boolean;
  expiraAt: string | null;
  email: string | null;
  conectadoAt: string | null;
  host: string;
  callbackUri: string;
}

type Res = { ok: boolean; texto: string } | null;

const fecha = (iso: string) =>
  new Date(iso).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function SelfOnboardingRappi({
  storeId,
  storeNombre,
  habilitado,
  onCambio,
}: {
  storeId: string | null | undefined;
  storeNombre: string | null | undefined;
  /** Hay credenciales de RAPPI cargadas. */
  habilitado: boolean;
  onCambio?: () => void;
}) {
  const [est, setEst] = useState<EstadoPartners | null>(null);
  const [clientId, setClientId] = useState('');
  const [tienda, setTienda] = useState('');
  const [nombre, setNombre] = useState('');
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [res, setRes] = useState<Record<string, Res>>({});
  const [copiado, setCopiado] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const e = await api.get<EstadoPartners>('/admin/rappi/partners');
      setEst(e);
      setClientId(e.clientId ?? '');
    } catch {
      /* el panel de arriba ya muestra si el API no responde */
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Al volver de la pestaña del login de Rappi, refrescar el estado solo.
  useEffect(() => {
    const alVolver = () => {
      if (!document.hidden) void cargar();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [cargar]);

  useEffect(() => {
    setTienda((t) => t || storeId || '');
    setNombre((n) => n || storeNombre || 'Santa Teresita');
  }, [storeId, storeNombre]);

  async function hacer(clave: string, fn: () => Promise<Res>) {
    setOcupado(clave);
    try {
      setRes((p) => ({ ...p, [clave]: null }));
      const r = await fn();
      setRes((p) => ({ ...p, [clave]: r }));
    } catch (e) {
      setRes((p) => ({ ...p, [clave]: { ok: false, texto: e instanceof Error ? e.message : 'falló' } }));
    } finally {
      setOcupado(null);
      void cargar();
      onCambio?.();
    }
  }

  if (!est) return null;

  const R = ({ k }: { k: string }) => {
    const r = res[k];
    if (!r) return null;
    return <p className={cn('text-xs mt-1', r.ok ? 'text-teresita-900' : 'text-pomodoro-600')}>{r.ok ? '✓' : '✗'} {r.texto}</p>;
  };

  return (
    <div className="border-t border-cream-200 pt-4 space-y-3">
      <h3 className="font-medium text-ink-900">Self-onboarding (aprovisionar tiendas)</h3>
      <p className="text-xs text-ink-500">
        Para aprovisionar una tienda por API, RAPPI pide además que el <strong>dueño del comercio</strong> inicie sesión en Rappi
        Partners. Se configura una vez en el Integrations Manager, módulo <em>Self Onboarding</em>.
      </p>

      {/* 1 · Client ID + dirección de vuelta */}
      <div className="space-y-2">
        <p className="text-xs text-ink-700">
          <strong>a.</strong> En el Integrations Manager → <em>Self Onboarding</em>: tocá <em>Activar Self Onboarding</em>, y en{' '}
          <em>Callback URIs</em> agregá exactamente esta dirección:
        </p>
        <div className="rounded-lg border border-cream-300 bg-cream-50 p-2.5">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-2xs uppercase tracking-wider text-ink-500">Callback URI</span>
            <button
              type="button"
              className="text-2xs text-teresita-700 hover:underline shrink-0"
              onClick={() => {
                void navigator.clipboard?.writeText(est.callbackUri);
                setCopiado(true);
                setTimeout(() => setCopiado(false), 1500);
              }}
            >
              {copiado ? '✓ copiado' : 'copiar'}
            </button>
          </div>
          <p className="font-mono text-2xs text-ink-900 break-all">{est.callbackUri}</p>
        </div>
        {!est.callbackUri.startsWith('https://') && (
          <p className="text-2xs text-pomodoro-600">
            RAPPI sólo acepta direcciones https: hacé este paso desde la versión en la nube (el celular o la web), no desde la caja.
          </p>
        )}
        <p className="text-xs text-ink-700"><strong>b.</strong> Copiá el <em>Client ID</em> que te da ese módulo y pegalo acá:</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="input flex-1 min-w-[220px] font-mono text-xs"
            placeholder="Client ID de Self Onboarding"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={ocupado !== null || clientId.trim() === (est.clientId ?? '')}
            onClick={() =>
              void hacer('cid', async () => {
                await api.put('/admin/rappi/partners', { clientId: clientId.trim() || null });
                return { ok: true, texto: 'Client ID guardado.' };
              })
            }
          >
            Guardar
          </Button>
        </div>
        <R k="cid" />
      </div>

      {/* 2 · Login del comercio */}
      <div className="space-y-2">
        <p className="text-xs text-ink-700">
          <strong>c.</strong> Iniciá sesión con la cuenta del comercio
          {est.host.includes('.dev.') && ' (en pruebas: el usuario de prueba que crea el módulo Self Onboarding)'}:
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={ocupado !== null || !habilitado || !est.clientId}
            onClick={() =>
              void hacer('login', async () => {
                const { url } = await api.post<{ url: string }>('/admin/rappi/partners/iniciar', {});
                window.open(url, '_blank', 'noopener');
                return { ok: true, texto: 'Se abrió el login de Rappi en otra pestaña. Cuando termines, volvé acá.' };
              })
            }
          >
            Conectar cuenta del comercio
          </Button>
          {est.conectado ? (
            <span className="text-2xs px-2 py-0.5 rounded-full bg-teresita-100 text-teresita-900">
              conectada{est.email && ` · ${est.email}`}
              {est.expiraAt && ` · vence ${fecha(est.expiraAt)}`}
            </span>
          ) : (
            <span className={cn('text-2xs px-2 py-0.5 rounded-full', est.vencido ? 'bg-pomodoro-100 text-pomodoro-600' : 'bg-cream-200 text-ink-700')}>
              {est.vencido ? 'la sesión venció: volvé a conectar' : 'sin conectar'}
            </span>
          )}
          {(est.conectado || est.vencido) && (
            <button
              type="button"
              className="text-2xs text-ink-500 underline"
              disabled={ocupado !== null}
              onClick={() =>
                void hacer('login', async () => {
                  await api.delete('/admin/rappi/partners');
                  return { ok: true, texto: 'Cuenta del comercio desconectada.' };
                })
              }
            >
              desconectar
            </button>
          )}
        </div>
        <R k="login" />
      </div>

      {/* 3 · Aprovisionar */}
      <div className="space-y-2">
        <p className="text-xs text-ink-700">
          <strong>d.</strong> Aprovisioná la tienda
          {est.host.includes('.dev.')
            ? ' (en pruebas, una de las tiendas de prueba del módulo)'
            : ': el ID de la tienda que ya existe en Rappi (Rappi Aliados → Mis tiendas → "ID"). No se crea una tienda nueva'}
          :
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input className="input w-36 font-mono text-xs" placeholder="Store ID" value={tienda} onChange={(e) => setTienda(e.target.value.trim())} />
          <input className="input flex-1 min-w-[160px] text-xs" placeholder="Nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} />
          <Button
            variant="secondary"
            size="sm"
            disabled={ocupado !== null || !est.conectado || !tienda || !nombre.trim()}
            onClick={() =>
              void hacer('aprov', async () => {
                const r = await api.post<{ ok: boolean; status: number; detalle: string | null }>(
                  `/admin/rappi/tiendas/${encodeURIComponent(tienda)}/aprovisionar`,
                  { nombre: nombre.trim() },
                );
                return { ok: r.ok, texto: r.detalle ?? `RAPPI respondió ${r.status}` };
              })
            }
          >
            Aprovisionar
          </Button>
        </div>
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={ocupado !== null || !est.conectado}
            onClick={() =>
              void hacer('estado', async () => {
                const r = await api.get<{ ok: boolean; detalle: string }>('/admin/rappi/partners/tiendas');
                return { ok: r.ok, texto: r.detalle };
              })
            }
          >
            Ver estado en RAPPI (integrada / integración)
          </Button>
          <R k="estado" />
        </div>
        <R k="aprov" />
      </div>
    </div>
  );
}
