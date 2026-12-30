'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';

export type PeriodoTipo = 'sesion_actual' | 'sesion_anterior' | 'dia' | 'semana' | 'custom';

const OPCIONES: Array<{ v: PeriodoTipo; label: string }> = [
  { v: 'sesion_actual', label: 'Sesión actual' },
  { v: 'sesion_anterior', label: 'Sesión anterior' },
  { v: 'dia', label: 'Hoy' },
  { v: 'semana', label: 'Semana' },
  { v: 'custom', label: 'Personalizado' },
];

/** "2026-12-30T09:00" → "30/12 09:00" */
const corto = (v: string) => `${v.slice(8, 10)}/${v.slice(5, 7)} ${v.slice(11, 16)}`;

/**
 * "Ver: Sesión actual ▾" — un solo botón que dice qué se está mirando y, al
 * tocarlo, despliega los otros períodos con el elegido pintado. Reemplaza la
 * fila de cinco botones, que en el celular ocupaba media pantalla.
 *
 * "Personalizado" pide desde/hasta ahí mismo y recién cambia al tocar Aplicar.
 */
export function SelectorPeriodo({
  periodo,
  desde,
  hasta,
  onElegir,
}: {
  periodo: PeriodoTipo;
  desde: string;
  hasta: string;
  onElegir: (p: PeriodoTipo, desde?: string, hasta?: string) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [eligiendoFechas, setEligiendoFechas] = useState(false);
  const [d, setD] = useState(desde);
  const [h, setH] = useState(hasta);
  const caja = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!abierto) return;
    const afuera = (e: PointerEvent) => {
      if (!caja.current?.contains(e.target as Node)) setAbierto(false);
    };
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setAbierto(false);
    document.addEventListener('pointerdown', afuera);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', afuera);
      document.removeEventListener('keydown', escape);
    };
  }, [abierto]);

  const actual =
    periodo === 'custom' && desde && hasta
      ? `${corto(desde)} a ${corto(hasta)}`
      : OPCIONES.find((o) => o.v === periodo)!.label;
  const rangoValido = !!d && !!h && d < h;

  return (
    <div ref={caja} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setEligiendoFechas(periodo === 'custom');
          setAbierto((x) => !x);
        }}
        aria-haspopup="menu"
        aria-expanded={abierto}
        className="flex items-center gap-1.5 rounded-full bg-steel-700 hover:bg-steel-900 text-white pl-4 pr-3 py-2 text-sm shadow-sm transition-colors"
      >
        <span className="text-steel-200">Ver:</span>
        <span className="font-medium">{actual}</span>
        <svg
          viewBox="0 0 12 12"
          aria-hidden
          className={cn('w-3 h-3 transition-transform', abierto && 'rotate-180')}
        >
          <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {abierto && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-lg border border-steel-200 bg-white p-1.5 shadow-lg z-30"
        >
          {OPCIONES.map((o) => {
            const marcada = eligiendoFechas ? o.v === 'custom' : o.v === periodo;
            return (
              <button
                key={o.v}
                type="button"
                role="menuitemradio"
                aria-checked={o.v === periodo}
                onClick={() => {
                  if (o.v === 'custom') {
                    setEligiendoFechas(true);
                    return;
                  }
                  setEligiendoFechas(false);
                  setAbierto(false);
                  onElegir(o.v);
                }}
                className={cn(
                  'w-full flex items-center justify-between rounded-md px-3 py-2.5 text-left text-sm transition-colors',
                  marcada ? 'bg-steel-700 text-white font-medium' : 'text-ink-700 hover:bg-steel-50',
                )}
              >
                {o.label}
                {o.v === periodo && <span aria-hidden>✓</span>}
              </button>
            );
          })}
          {eligiendoFechas && (
            <div className="space-y-2 px-1.5 pt-2 pb-1">
              {(
                [
                  ['Desde', d, setD],
                  ['Hasta', h, setH],
                ] as const
              ).map(([label, valor, cambiar]) => (
                <label key={label} className="block text-xs text-ink-500">
                  {label}
                  <input
                    type="datetime-local"
                    value={valor}
                    onChange={(e) => cambiar(e.target.value)}
                    className="input mt-0.5 min-w-0 appearance-none py-1.5"
                  />
                </label>
              ))}
              {d && h && !rangoValido && (
                <div className="text-xs text-pomodoro-600">“Desde” tiene que ser anterior a “Hasta”.</div>
              )}
              <button
                type="button"
                disabled={!rangoValido}
                onClick={() => {
                  setAbierto(false);
                  onElegir('custom', d, h);
                }}
                className="w-full rounded-md bg-teresita-700 py-2 text-sm font-medium text-cream-50 disabled:opacity-40"
              >
                Aplicar
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
