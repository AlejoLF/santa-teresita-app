'use client';

import { use, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { cn } from '@/lib/cn';

/**
 * SEÑA de un encargo (28/12): el cliente deja una parte ahora.
 *
 * La plata entra a la caja de HOY; el resto se cobra al retirar con "Cobrar",
 * en la caja de ese día. El pedido es uno solo, con sus dos pagos. El monto lo
 * carga la cajera a mano (no hay un % fijo) y la seña no se devuelve si el
 * encargo se anula.
 */

interface Encargo {
  id: string;
  numero: number;
  numeroOrdenTurno: number;
  total: string;
  estado: string;
  esEncargo?: boolean;
  estadoCobroEncargo?: string;
  deliveryInfo?: { direccionSnapshot?: { clienteNombre?: string } | null } | null;
  pagos: Array<{ id: string; metodo: string; monto: string; estado?: string; esSena?: boolean; fecha?: string }>;
}
interface Cuenta {
  id: string;
  nombre: string;
  tipo: string;
}

const METODOS = [
  { key: 'EFECTIVO', label: 'Efectivo', icon: '💵' },
  { key: 'TRANSFERENCIA', label: 'Transferencia', icon: '🏦' },
  { key: 'MERCADOPAGO_QR', label: 'MP / QR', icon: '📱' },
  { key: 'DEBITO', label: 'Débito', icon: '💳' },
  { key: 'CREDITO_1_PAGO', label: 'Crédito', icon: '💳' },
] as const;
type Metodo = (typeof METODOS)[number]['key'];

function sugerirCuenta(metodo: Metodo, cuentas: Cuenta[]): Cuenta | null {
  if (metodo === 'EFECTIVO') return cuentas.find((c) => c.tipo === 'EFECTIVO') ?? null;
  if (metodo === 'MERCADOPAGO_QR')
    return cuentas.find((c) => c.nombre.toLowerCase().includes('mercadopago')) ?? cuentas.find((c) => c.tipo === 'WALLET') ?? null;
  return cuentas.find((c) => c.tipo === 'BANCO') ?? null;
}

const fechaCorta = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

export default function SenaEncargoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [encargo, setEncargo] = useState<Encargo | null>(null);
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [monto, setMonto] = useState('');
  const [metodo, setMetodo] = useState<Metodo>('EFECTIVO');
  const [cuentaId, setCuentaId] = useState('');
  const [recibido, setRecibido] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const [v, c] = await Promise.all([
          api.get<Encargo>(`/ventas/${id}`),
          api.get<{ cuentas: Cuenta[] }>('/catalogo/cuentas'),
        ]);
        setEncargo(v);
        setCuentas(c.cuentas);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo cargar el encargo');
      }
    })();
  }, [id]);

  // La cuenta sigue al medio de pago, salvo que la cajera la haya cambiado a mano.
  useEffect(() => {
    const s = sugerirCuenta(metodo, cuentas);
    setCuentaId(s?.id ?? '');
  }, [metodo, cuentas]);

  const senasPrevias = useMemo(
    () => (encargo?.pagos ?? []).filter((p) => p.esSena && (p.estado ?? 'CONFIRMADO') === 'CONFIRMADO'),
    [encargo],
  );
  const total = Number(encargo?.total ?? 0);
  const senaPrevia = senasPrevias.reduce((a, p) => a + Number(p.monto), 0);
  const restaAntes = Math.max(0, total - senaPrevia);
  const montoNum = Number(monto.replace(',', '.'));
  const montoValido = Number.isFinite(montoNum) && montoNum > 0 && montoNum < restaAntes - 0.004;
  const restaDespues = montoValido ? restaAntes - montoNum : restaAntes;
  const vuelto = metodo === 'EFECTIVO' && recibido && montoValido ? Number(recibido) - montoNum : 0;
  const cliente = encargo?.deliveryInfo?.direccionSnapshot?.clienteNombre;

  const noAplica =
    encargo &&
    (!encargo.esEncargo || encargo.estado !== 'PROCESADA' || encargo.estadoCobroEncargo === 'COBRADO');

  async function guardar() {
    if (!encargo || !montoValido || !cuentaId) return;
    setEnviando(true);
    setError(null);
    try {
      await api.post(`/encargos/${encargo.id}/sena`, {
        pagos: [
          {
            metodo,
            cuentaId,
            monto: montoNum.toFixed(2),
            ...(vuelto > 0 && { cambioDado: vuelto.toFixed(2) }),
          },
        ],
      });
      router.push('/encargos');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la seña');
      setEnviando(false);
    }
  }

  if (!encargo) {
    return <div className="p-6 text-center text-ink-500">{error ?? 'Cargando…'}</div>;
  }

  return (
    <div className="p-3 lg:p-6 max-w-lg mx-auto space-y-4">
      <button onClick={() => router.push('/encargos')} className="text-sm text-ink-500 hover:underline">
        ← Volver a encargos
      </button>

      <div className="card p-4 space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="font-display text-xl text-ink-900">Seña · encargo #{encargo.numeroOrdenTurno}</h1>
          {cliente && <span className="text-sm text-ink-500 truncate">{cliente}</span>}
        </div>

        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-md bg-wood-50 border border-wood-200 p-2.5">
            <div className="text-2xs uppercase tracking-wider text-wood-700">Total del encargo</div>
            <MoneyAmount value={total} className="text-lg font-semibold text-ink-900" />
          </div>
          <div className="rounded-md bg-wood-50 border border-wood-200 p-2.5">
            <div className="text-2xs uppercase tracking-wider text-wood-700">{senaPrevia > 0 ? 'Resta' : 'A pagar'}</div>
            <MoneyAmount value={restaAntes} className="text-lg font-semibold text-ink-900" />
          </div>
        </div>
        {senasPrevias.length > 0 && (
          <ul className="text-xs text-ink-700 space-y-0.5">
            {senasPrevias.map((p) => (
              <li key={p.id}>
                Seña ya dejada {fechaCorta(p.fecha)} · {p.metodo.toLowerCase()} · <MoneyAmount value={p.monto} />
              </li>
            ))}
          </ul>
        )}

        {noAplica ? (
          <p className="text-sm text-pomodoro-600">
            Este encargo ya no admite seña ({encargo.estado === 'ANULADA' ? 'está anulado' : 'ya está cobrado'}).
          </p>
        ) : (
          <>
            <label className="block space-y-1">
              <span className="text-sm font-medium text-ink-900">¿Cuánto deja de seña?</span>
              <input
                className="input text-2xl font-semibold"
                inputMode="decimal"
                autoFocus
                placeholder="0"
                value={monto}
                onChange={(e) => setMonto(e.target.value.replace(/[^\d.,]/g, ''))}
              />
              {monto && !montoValido && (
                <span className="text-xs text-pomodoro-600">
                  {montoNum >= restaAntes - 0.004
                    ? 'Con ese monto queda pago entero: volvé y usá "Cobrar".'
                    : 'Ingresá un monto mayor a cero.'}
                </span>
              )}
            </label>

            <div className="space-y-1">
              <span className="text-sm font-medium text-ink-900">Medio de pago</span>
              <div className="grid grid-cols-3 gap-1.5">
                {METODOS.map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setMetodo(m.key)}
                    className={cn(
                      'min-h-[44px] rounded-md border-2 text-sm font-medium px-2',
                      metodo === m.key ? 'bg-wood-700 border-wood-700 text-wood-50' : 'bg-white border-cream-300 text-ink-700 hover:border-wood-300',
                    )}
                  >
                    {m.icon} {m.label}
                  </button>
                ))}
              </div>
              <select className="input text-sm" value={cuentaId} onChange={(e) => setCuentaId(e.target.value)}>
                <option value="">Elegí la cuenta…</option>
                {cuentas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                  </option>
                ))}
              </select>
            </div>

            {metodo === 'EFECTIVO' && (
              <label className="block space-y-1">
                <span className="text-xs text-ink-700">Recibido en billetes (opcional, para el vuelto)</span>
                <input className="input" inputMode="decimal" value={recibido} onChange={(e) => setRecibido(e.target.value.replace(/[^\d.]/g, ''))} />
                {vuelto > 0 && (
                  <span className="text-sm text-ink-900">
                    Vuelto: <MoneyAmount value={vuelto} className="font-semibold" />
                  </span>
                )}
              </label>
            )}

            {montoValido && (
              <p className="rounded-md bg-wood-50 border border-wood-200 p-2.5 text-sm text-ink-900">
                Deja <MoneyAmount value={montoNum} className="font-semibold" /> hoy · resta{' '}
                <MoneyAmount value={restaDespues} className="font-semibold" /> al retirar.
              </p>
            )}

            {error && <p className="text-sm text-pomodoro-600">{error}</p>}

            <button
              type="button"
              disabled={!montoValido || !cuentaId || enviando}
              onClick={() => void guardar()}
              className="w-full min-h-[48px] rounded-md bg-wood-700 text-wood-50 font-medium hover:bg-wood-900 disabled:opacity-40"
            >
              {enviando ? 'Guardando…' : '🪙 Guardar seña'}
            </button>
            <p className="text-2xs text-ink-500 text-center">
              La seña entra a la caja de hoy y no se devuelve si el encargo se anula.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
