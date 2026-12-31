import type { ReactNode } from 'react';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { Icono, type NombreIcono } from '@/iconos/Icono';
import { cn } from '@/lib/cn';

/**
 * Los números de la pantalla de Inicio, agrupados: un `Recuadro` grande con sus
 * `Casillero` adentro. Cada número se toca y abre su desglose, así que son
 * botones hermanos (un botón adentro de otro no es válido).
 */

export function Recuadro({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('card flex min-w-0 flex-col gap-3 p-3 sm:p-4 lg:p-5', className)}>{children}</div>;
}

const FOCO = 'text-left transition-shadow hover:ring-1 hover:ring-teresita-700/30';

/** El número que manda en el recuadro. */
export function Total({
  monto,
  trend,
  detalle,
  onClick,
}: {
  monto: string;
  trend: { pct: number; direction: 'up' | 'down' | 'flat' } | null;
  detalle: string;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={cn('-m-1 flex min-w-0 flex-col gap-1 rounded-md p-1', FOCO)}>
      <span className="flex w-full items-center justify-between gap-2">
        <span className="text-sm text-ink-500">Total vendido</span>
        <Circulo icono="recibo" className="bg-steel-100 text-steel-700" />
      </span>
      <MoneyAmount value={monto} hero fit className="w-full text-2xl text-ink-900 tabular-nums" />
      <span className="flex flex-wrap items-baseline gap-x-3 text-xs text-ink-500">
        {trend && (
          <span
            className={cn(
              'font-mono',
              trend.direction === 'up' && 'text-basil-600',
              trend.direction === 'down' && 'text-pomodoro-600',
            )}
          >
            {trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→'} {Math.abs(trend.pct).toFixed(1)}% vs ayer
          </span>
        )}
        {detalle}
      </span>
    </button>
  );
}

const TONO = {
  neutro: { fondo: 'bg-surface-sunken border-cream-200', circulo: 'bg-steel-100 text-steel-700' },
  entra: { fondo: 'bg-basil-50 border-basil-100', circulo: 'bg-basil-100 text-basil-600' },
  sale: { fondo: 'bg-pomodoro-50 border-pomodoro-100', circulo: 'bg-pomodoro-100 text-pomodoro-600' },
};

/** Un número de segunda jerarquía. `entra` y `sale` tiñen apenas el fondo de verde o rojo. */
export function Casillero({
  titulo,
  icono,
  monto,
  detalle,
  tono = 'neutro',
  onClick,
}: {
  titulo: string;
  icono: NombreIcono;
  monto: string;
  detalle: string;
  tono?: keyof typeof TONO;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={cn('flex min-w-0 flex-col gap-1 rounded-md border p-3', tono === 'neutro' && 'lg:p-4', TONO[tono].fondo, FOCO)}>
      <span className="flex w-full items-start justify-between gap-2">
        <span className="text-xs lg:text-sm text-ink-500">{titulo}</span>
        <Circulo icono={icono} className={TONO[tono].circulo} />
      </span>
      {/* Aportes y egresos en la compu van uno arriba del otro: ahí el detalle
          pasa al costado del número para no dejar un hueco abajo. */}
      <span className={cn('flex w-full min-w-0 flex-col gap-1', tono !== 'neutro' && 'xl:mt-auto xl:flex-row xl:items-baseline xl:justify-between')}>
        <span className="min-w-0 flex-1">
          <MoneyAmount value={monto} hero fit className="text-lg text-ink-900 tabular-nums" />
        </span>
        <span className="text-2xs lg:text-xs text-ink-500">{detalle}</span>
      </span>
    </button>
  );
}

function Circulo({ icono, className }: { icono: NombreIcono; className: string }) {
  return (
    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', className)}>
      <Icono nombre={icono} />
    </span>
  );
}
