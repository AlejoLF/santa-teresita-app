import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { FitText } from '@/components/ui/FitText';
import { Icono, type NombreIcono } from '@/iconos/Icono';
import { cn } from '@/lib/cn';

interface KpiCardProps {
  label: string;
  value: string | number;
  format?: 'money' | 'count';
  hint?: string | React.ReactNode;
  trend?: { pct: number; direction: 'up' | 'down' | 'flat' } | null;
  icono?: NombreIcono;
  accent?: 'default' | 'success' | 'warning' | 'danger';
  /** Si se pasa, la tarjeta es clickeable (abre el detalle de ese recuadro). */
  onClick?: () => void;
}

const ACENTO_ICONO: Record<'default' | 'success' | 'warning' | 'danger', NombreIcono> = {
  default: 'panel',
  success: 'arriba',
  warning: 'aviso',
  danger: 'abajo',
};

export function KpiCard({
  label,
  value,
  format = 'money',
  hint,
  trend,
  icono,
  accent = 'default',
  onClick,
}: KpiCardProps) {
  // El estado lo lleva el icono, no el borde: así las tarjetas quedan parejas.
  const tono = {
    default: 'bg-steel-100 text-steel-700',
    success: 'bg-basil-100 text-basil-600',
    warning: 'bg-saffron-100 text-saffron-600',
    danger: 'bg-pomodoro-100 text-pomodoro-600',
  }[accent];

  return (
    <div
      className={cn(
        'card h-full p-4 lg:p-5 flex flex-col gap-1.5 min-w-0',
        onClick && 'cursor-pointer hover:shadow-md hover:ring-1 hover:ring-teresita-700/20 transition-all',
      )}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => (e.key === 'Enter' || e.key === ' ') && onClick() : undefined}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm xl:text-xs text-ink-500">{label}</div>
        {(icono || accent !== 'default') && (
          <span className={cn('-mt-1 -mr-1 h-8 w-8 shrink-0 rounded-full flex items-center justify-center', tono)}>
            <Icono nombre={icono ?? ACENTO_ICONO[accent]} />
          </span>
        )}
      </div>
      {/* Auto-encoge en vez de recortar: antes el número se clippeaba (escondía
          dígitos) en las grillas angostas (xl:grid-cols-5). Ahora siempre entra. */}
      {format === 'money' ? (
        <MoneyAmount value={value} hero fit className="text-xl text-ink-900 tabular-nums" />
      ) : (
        <FitText className="hero-number text-xl text-ink-900 tabular-nums">{value}</FitText>
      )}
      {trend && (
        <div
          className={cn(
            'text-xs font-mono',
            trend.direction === 'up' && 'text-basil-600',
            trend.direction === 'down' && 'text-pomodoro-600',
            trend.direction === 'flat' && 'text-ink-500',
          )}
        >
          {trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→'}{' '}
          {Math.abs(trend.pct).toFixed(1)}% vs ayer
        </div>
      )}
      {hint && <div className="text-xs text-ink-500 mt-auto pt-1">{hint}</div>}
    </div>
  );
}
