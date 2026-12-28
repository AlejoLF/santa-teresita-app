'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fechaLargaDia } from '@/lib/encargos';

/**
 * "Imprimir detalle" del día (28/12): a la mañana se preparan todos los
 * encargos. Salen DOS tickets por la comandera elegida:
 *   1. Producción — todo lo que hay que hacer, sumado, sin decir para quién.
 *   2. Encargos — encargo por encargo, por horario, para armar cada pedido.
 * Acá se ve lo mismo en pantalla antes de imprimir.
 */

type Orden = 'cantidad' | 'alfabetico';
type Destino = 'MOSTRADOR' | 'DELIVERY' | 'COCINA';

interface Detalle {
  productos: Array<{ nombre: string; modificadores: string[]; unidad: string; cantidadTexto: string; encargos: number }>;
  encargos: Array<{ id: string; numeroOrdenTurno: number; cliente: string; cuando: string; tipoEntrega: string; items: unknown[] }>;
}

const DESTINOS: Array<{ valor: Destino; label: string }> = [
  { valor: 'MOSTRADOR', label: '🧾 Mostrador' },
  { valor: 'DELIVERY', label: '🛵 Delivery' },
  { valor: 'COCINA', label: '🍳 Cocina' },
];
const TITULO_UNIDAD: Record<string, string> = {
  UNIDAD: 'Por unidad',
  PORCION: 'Porciones',
  PLANCHA: 'Planchas',
  GRAMO: 'Por peso',
};

export function DetalleDiaModal({ fecha, onClose }: { fecha: string; onClose: () => void }) {
  const [orden, setOrden] = useState<Orden>('cantidad');
  const [destino, setDestino] = useState<Destino>('MOSTRADOR');
  const [incluirRetirados, setIncluirRetirados] = useState(false);
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imprimiendo, setImprimiendo] = useState(false);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let vivo = true;
    setDetalle(null);
    setError(null);
    api
      .get<Detalle>(`/encargos/detalle-dia?fecha=${fecha}&orden=${orden}&incluirRetirados=${incluirRetirados}`)
      .then((d) => vivo && setDetalle(d))
      .catch((e) => vivo && setError(e instanceof Error ? e.message : 'No se pudo armar el detalle'));
    return () => {
      vivo = false;
    };
  }, [fecha, orden, incluirRetirados]);

  async function imprimir() {
    setImprimiendo(true);
    setError(null);
    setOk(null);
    try {
      await api.post('/encargos/detalle-dia/imprimir', { fecha, orden, incluirRetirados, destino });
      setOk(`Listo: salen los 2 tickets por ${DESTINOS.find((d) => d.valor === destino)?.label ?? destino}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo imprimir');
    } finally {
      setImprimiendo(false);
    }
  }

  const vacio = detalle && detalle.encargos.length === 0;
  let seccion = '';

  return (
    <div className="fixed inset-0 bg-ink-900/60 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="card w-full max-w-xl max-h-[88vh] flex flex-col shadow-modal border-t-4 border-wood-700"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Imprimir detalle del día"
      >
        <header className="px-5 py-3 border-b border-cream-300 bg-wood-50 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="font-display text-md text-wood-900">🖨️ Detalle para preparar</div>
            <div className="text-2xs text-ink-500 capitalize">{fechaLargaDia(fecha)}</div>
          </div>
          <button onClick={onClose} className="text-ink-400 hover:text-ink-900 text-xl leading-none" title="Cerrar">
            ✕
          </button>
        </header>

        <div className="px-5 py-3 space-y-3 border-b border-cream-300 shrink-0">
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <span className="text-ink-700 font-medium">Orden:</span>
            {(
              [
                ['cantidad', 'Mayor cantidad primero'],
                ['alfabetico', 'A – Z'],
              ] as const
            ).map(([v, l]) => (
              <button
                key={v}
                onClick={() => setOrden(v)}
                className={cn(
                  'px-2.5 py-1.5 rounded-full border text-xs font-medium',
                  orden === v ? 'bg-wood-700 text-wood-50 border-wood-700' : 'bg-white text-wood-700 border-wood-300 hover:bg-wood-100',
                )}
              >
                {l}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-700">
            <input type="checkbox" checked={incluirRetirados} onChange={(e) => setIncluirRetirados(e.target.checked)} />
            Incluir los encargos que ya se retiraron
          </label>
        </div>

        <div className="px-5 py-3 overflow-y-auto flex-1 min-h-[120px]">
          {!detalle && !error && <p className="text-sm text-ink-500">Armando el detalle…</p>}
          {vacio && <p className="text-sm text-ink-500">Ese día no tiene encargos para preparar.</p>}
          {detalle && !vacio && (
            <>
              <p className="text-2xs uppercase tracking-wider text-ink-500 mb-1">
                Ticket 1 · Producción — {detalle.encargos.length} encargo{detalle.encargos.length === 1 ? '' : 's'}
              </p>
              <ul className="divide-y divide-cream-200">
                {detalle.productos.map((p, i) => {
                  const titulo = orden === 'cantidad' ? (TITULO_UNIDAD[p.unidad] ?? p.unidad) : '';
                  const mostrarTitulo = titulo && titulo !== seccion;
                  if (mostrarTitulo) seccion = titulo;
                  return (
                    <li key={i} className="py-1.5">
                      {mostrarTitulo && (
                        <div className="text-2xs font-bold uppercase tracking-wider text-wood-700 pt-1 pb-1">{titulo}</div>
                      )}
                      <div className="flex items-baseline gap-3">
                        <span className="font-mono font-bold text-wood-900 w-20 text-right shrink-0 tabular-nums">
                          {p.cantidadTexto}
                        </span>
                        <span className="text-sm text-ink-900">
                          {p.nombre}
                          {p.modificadores.length > 0 && (
                            <span className="block text-xs text-ink-500">{p.modificadores.join(' · ')}</span>
                          )}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="text-2xs text-ink-500 mt-3">
                Ticket 2 · Encargos — los {detalle.encargos.length} pedidos por horario, con lo que lleva cada uno.
              </p>
            </>
          )}
          {error && <p className="text-sm text-pomodoro-600 mt-2">{error}</p>}
        </div>

        <footer className="px-5 py-3 border-t border-cream-300 bg-wood-50 space-y-2 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap text-xs">
            <span className="text-ink-700 font-medium">Comandera:</span>
            {DESTINOS.map((d) => (
              <button
                key={d.valor}
                onClick={() => setDestino(d.valor)}
                className={cn(
                  'px-2.5 py-1.5 rounded-full border font-medium',
                  destino === d.valor ? 'bg-wood-700 text-wood-50 border-wood-700' : 'bg-white text-wood-700 border-wood-300 hover:bg-wood-100',
                )}
              >
                {d.label}
              </button>
            ))}
          </div>
          {ok && <p className="text-sm text-basil-600">{ok}</p>}
          <button
            onClick={() => void imprimir()}
            disabled={!detalle || !!vacio || imprimiendo}
            className="w-full min-h-[44px] rounded-md bg-wood-700 text-wood-50 font-medium hover:bg-wood-900 disabled:opacity-40"
          >
            {imprimiendo ? 'Mandando a imprimir…' : '🖨️ Imprimir los 2 tickets'}
          </button>
        </footer>
      </div>
    </div>
  );
}
