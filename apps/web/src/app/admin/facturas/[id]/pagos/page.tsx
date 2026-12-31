'use client';

import { use, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { Icono } from '@/iconos/Icono';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';

interface Pago {
  movimientoId: string;
  fecha: string;
  monto: string;
  montoAplicado: string;
  metodo: string | null;
  referencia: string | null;
  observacion: string | null;
  cuentas: Array<{ id: string; nombre: string; monto: string; esCaja: boolean }>;
  sesion: { fecha: string; turno: string; abierta: boolean } | null;
  otrasFacturas: Array<{ id: string; numero: string; monto: string }>;
  trabaMonto: string | null;
  cuentaEditable: boolean;
}
interface Datos {
  factura: { id: string; numero: string; tipoComprobante: string; proveedor: string; total: string; totalPagado: string };
  pagos: Pago[];
}
interface Efectivo {
  p: Pago;
  eliminar: boolean;
  monto: number;
  cuentaId: string | null;
}
interface Cambio {
  eliminar?: boolean;
  monto?: string;
  cuentaId?: string;
}

const plata = (n: number) => `$${n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dia = (iso: string, timeZone = 'America/Argentina/Buenos_Aires') => new Date(iso).toLocaleDateString('es-AR', { timeZone });
const TURNO: Record<string, string> = { MANANA: 'mañana', TARDE: 'tarde' };
/** Se escribe a la argentina: "1.234,50", "100.000" (cien mil) o "1234.5". */
function aNumero(s: string): number {
  const t = s.trim();
  const conMiles = t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t);
  return t ? Number(conMiles ? t.replace(/\./g, '').replace(',', '.') : t) : NaN;
}

/**
 * Los pagos de una factura, para corregirlos o borrarlos y poder editarla.
 *
 * Nada se toca hasta "Guardar cambios" y su confirmación: esto mueve plata.
 */
export default function PagosDeFacturaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cuentas, setCuentas] = useState<Array<{ id: string; nombre: string }>>([]);
  const [cambios, setCambios] = useState<Record<string, Cambio>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await api.get<Datos>(`/admin/facturas/${id}/pagos`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudieron cargar los pagos.');
    }
  }, [id]);
  useEffect(() => {
    void cargar();
    api
      .getCached<{ cuentas: Array<{ id: string; nombre: string }> }>('/catalogo/cuentas', 5 * 60_000)
      .then((r) => setCuentas(r.cuentas))
      .catch(() => undefined);
  }, [cargar]);

  /** Sólo lo que de verdad cambió. Un monto que no se entiende queda como NaN y traba el guardado. */
  const efectivos = useMemo(
    () =>
      (datos?.pagos ?? []).flatMap((p): Efectivo[] => {
        const c = cambios[p.movimientoId];
        if (!c) return [];
        if (c.eliminar) return [{ p, eliminar: true, monto: 0, cuentaId: null }];
        const monto = c.monto !== undefined ? aNumero(c.monto) : Number(p.monto);
        const cuentaId = c.cuentaId && c.cuentaId !== p.cuentas[0]?.id ? c.cuentaId : null;
        if (Math.abs(monto - Number(p.monto)) < 0.005 && !cuentaId) return [];
        return [{ p, eliminar: false, monto, cuentaId }];
      }),
    [datos, cambios],
  );
  const montoMalo = efectivos.some((e) => !e.eliminar && !(e.monto > 0));

  if (!datos) return <div className={cn('p-6', error ? 'text-pomodoro-600' : 'text-ink-500')}>{error ?? 'Cargando…'}</div>;
  const { factura, pagos } = datos;
  const nombreCuenta = (cid: string) => cuentas.find((c) => c.id === cid)?.nombre ?? 'otra cuenta';
  const cambiar = (mid: string, c: Cambio) => setCambios((a) => ({ ...a, [mid]: { ...a[mid], ...c } }));
  const quedan = pagos.length - efectivos.filter((e) => e.eliminar).length;

  async function guardar() {
    setGuardando(true);
    setError(null);
    try {
      const r = await api.post<{ editable: boolean }>(`/admin/facturas/${id}/pagos/cambios`, {
        cambios: efectivos.map((e) =>
          e.eliminar
            ? { movimientoId: e.p.movimientoId, accion: 'eliminar' }
            : { movimientoId: e.p.movimientoId, accion: 'editar', monto: e.monto.toFixed(2), ...(e.cuentaId && { cuentaId: e.cuentaId }) },
        ),
      });
      router.push(`/admin/facturas/${id}${r.editable ? '?editar=1' : ''}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudieron guardar los cambios.');
      setConfirmando(false);
      setGuardando(false);
      // Si alguien los cambió mientras tanto, mostrar lo que hay ahora.
      if (e instanceof ApiError && e.status === 409) {
        setCambios({});
        void cargar();
      }
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header>
        <Link href={`/admin/facturas/${id}`} className="text-sm text-ink-500 hover:underline">
          ← Volver a la factura
        </Link>
        <h1 className="mt-1 font-display text-xl text-ink-900">Pagos de la factura</h1>
        <p className="text-sm text-ink-500">
          {factura.proveedor} · {factura.tipoComprobante.replace('_', ' ')} <span className="font-mono">{factura.numero}</span>
        </p>
        <p className="mt-1 text-sm text-ink-700">
          Total <MoneyAmount value={factura.total} /> · Pagado <MoneyAmount value={factura.totalPagado} />
        </p>
      </header>

      <p className="text-sm text-ink-700">Para poder editar la factura hay que eliminar todos sus pagos. Después de corregirla, cargalos de nuevo.</p>

      {pagos.length === 0 ? (
        <div className="card p-6 text-sm text-ink-500">
          {Number(factura.totalPagado) > 0.01
            ? 'Esta factura figura pagada, pero no hay ningún pago cargado en el programa. Avisale a quien administra el sistema.'
            : 'Esta factura no tiene pagos: ya se puede editar.'}
        </div>
      ) : (
        <ul className="space-y-3">
          {pagos.map((p) => {
            const c = cambios[p.movimientoId] ?? {};
            return (
              <li key={p.movimientoId} className={cn('card space-y-3 p-4', c.eliminar && 'border-pomodoro-500')}>
                <div className="flex items-start justify-between gap-3">
                  <div className={cn('min-w-0', c.eliminar && 'line-through opacity-60')}>
                    <p className="font-medium text-ink-900">
                      <MoneyAmount value={p.monto} /> · {p.cuentas.map((x) => x.nombre).join(' + ') || 'sin cuenta'}
                    </p>
                    <p className="text-2xs text-ink-500">
                      {dia(p.fecha)}
                      {p.sesion && ` · caja del ${dia(p.sesion.fecha, 'UTC')} a la ${TURNO[p.sesion.turno] ?? p.sesion.turno.toLowerCase()}${p.sesion.abierta ? '' : ' (ya cerrada)'}`}
                      {p.referencia && ` · ref. ${p.referencia}`}
                    </p>
                    {p.observacion && <p className="text-2xs italic text-ink-500">{p.observacion}</p>}
                  </div>
                  {c.eliminar ? (
                    <Button size="sm" variant="secondary" onClick={() => cambiar(p.movimientoId, { eliminar: false })} className="shrink-0 gap-1.5">
                      <Icono nombre="deshacer" /> Deshacer
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => cambiar(p.movimientoId, { eliminar: true })} className="shrink-0 gap-1.5 text-pomodoro-600">
                      <Icono nombre="tacho" /> Eliminar
                    </Button>
                  )}
                </div>

                {p.otrasFacturas.length > 0 && (
                  <p className="text-sm text-ink-700">
                    A esta factura van <MoneyAmount value={p.montoAplicado} />. El mismo pago también cancela{' '}
                    {p.otrasFacturas.map((o) => `${o.numero} (${plata(Number(o.monto))})`).join(', ')}.
                  </p>
                )}

                {!c.eliminar && (
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="text-2xs text-ink-500">
                      Monto
                      <input
                        inputMode="decimal"
                        className="input mt-1 block w-40 py-1.5 text-right font-mono text-base"
                        value={c.monto ?? plata(Number(p.monto)).slice(1)}
                        disabled={!!p.trabaMonto}
                        onChange={(e) => cambiar(p.movimientoId, { monto: e.target.value })}
                      />
                    </label>
                    {p.cuentaEditable && (
                      <label className="text-2xs text-ink-500">
                        Salió de
                        <select className="input mt-1 block w-52 py-1.5 text-base" value={c.cuentaId ?? p.cuentas[0]?.id ?? ''} onChange={(e) => cambiar(p.movimientoId, { cuentaId: e.target.value })}>
                          {!cuentas.some((x) => x.id === p.cuentas[0]?.id) && <option value={p.cuentas[0]?.id ?? ''}>{p.cuentas[0]?.nombre ?? '—'}</option>}
                          {cuentas.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.nombre}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {p.trabaMonto && <p className="basis-full text-2xs text-ink-500">{p.trabaMonto}</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && <p className="text-sm text-pomodoro-600">{error}</p>}
      {montoMalo && <p className="text-sm text-pomodoro-600">Revisá el monto: tiene que ser un número mayor a 0.</p>}

      <div className="flex flex-col-reverse gap-2 text-center sm:flex-row sm:justify-end">
        <Link href={`/admin/facturas/${id}`} className="btn btn-secondary px-4 py-2 text-base">
          Volver sin cambiar nada
        </Link>
        <Button onClick={() => setConfirmando(true)} disabled={efectivos.length === 0 || montoMalo}>
          Guardar cambios
        </Button>
      </div>

      {confirmando && (
        <div className="fixed inset-0 z-50 !m-0 flex items-center justify-center bg-black/50 p-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="aviso-pagos" className="card max-h-full w-full max-w-lg space-y-3 overflow-y-auto p-5 shadow-modal">
            <h2 id="aviso-pagos" className="font-display text-lg text-ink-900">
              {efectivos.some((e) => e.eliminar) ? 'Vas a eliminar pagos de una factura' : 'Vas a cambiar pagos de una factura'}
            </h2>
            <ul className="space-y-3 text-sm text-ink-700">
              {efectivos.map((e) => (
                <li key={e.p.movimientoId}>
                  {e.eliminar ? (
                    <>
                      Se elimina el pago de <b>{plata(Number(e.p.monto))}</b> del {dia(e.p.fecha)}. La plata vuelve a sumarse:{' '}
                      {e.p.cuentas.map((x) => `${x.nombre} +${plata(Number(x.monto))}`).join(', ')}.
                      {e.p.otrasFacturas.length > 0 && <> También quedan sin este pago: {e.p.otrasFacturas.map((o) => o.numero).join(', ')}.</>}
                    </>
                  ) : (
                    <>
                      El pago de <b>{plata(Number(e.p.monto))}</b> ({e.p.cuentas[0]?.nombre}) pasa a <b>{plata(e.monto)}</b> ({e.cuentaId ? nombreCuenta(e.cuentaId) : e.p.cuentas[0]?.nombre}).
                    </>
                  )}
                  {e.p.sesion && !e.p.sesion.abierta && <> Era de una caja ya cerrada, la del {dia(e.p.sesion.fecha, 'UTC')} a la {TURNO[e.p.sesion.turno] ?? e.p.sesion.turno.toLowerCase()}.</>}
                </li>
              ))}
            </ul>
            <p className="rounded-md bg-saffron-50 p-3 text-sm text-ink-900">
              Esto cambia el saldo de las cajas actuales y {quedan === 0 ? 'la factura vuelve a figurar como deuda' : 'lo que falta pagar de la factura'}.
              {efectivos.some((e) => e.eliminar) && ' Si esa plata de verdad salió, cargá el pago de nuevo cuando termines de corregir la factura.'}
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setConfirmando(false)} disabled={guardando}>
                Cancelar
              </Button>
              <Button variant={efectivos.some((e) => e.eliminar) ? 'destructive' : 'primary'} onClick={() => void guardar()} disabled={guardando}>
                {guardando ? 'Guardando…' : 'Continuar y volver a la edición de facturas'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
