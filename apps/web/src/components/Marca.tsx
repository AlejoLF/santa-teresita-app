import { Icono } from '@/iconos/Icono';
import { cn } from '@/lib/cn';

/**
 * La marca "Santa Teresita". Es el ÚNICO lugar que la dibuja: todas las pantallas
 * usan este componente, así cambiar el logo es tocar un solo archivo.
 */
export function Marca({
  variante = 'linea',
  detalle,
  className,
}: {
  /** `linea`: encabezados. `portada`: grande y centrada, para el ingreso. */
  variante?: 'linea' | 'portada';
  /** Texto chico debajo del nombre. */
  detalle?: string;
  className?: string;
}) {
  if (variante === 'portada') {
    return (
      <div className={cn('text-center', className)}>
        <div className="mx-auto mb-5 h-20 w-20 rounded-2xl bg-teresita-700 text-white text-2xl flex items-center justify-center shadow-lg">
          <Icono nombre="pasta" />
        </div>
        <h1 className="marca text-2xl text-ink-900 leading-tight">Santa Teresita</h1>
        {detalle && <p className="text-base text-ink-500 mt-1">{detalle}</p>}
      </div>
    );
  }
  return (
    <span className={cn('flex items-center gap-2', className)}>
      <span className="text-xl leading-none text-teresita-700">
        <Icono nombre="pasta" />
      </span>
      <span>
        <span className="marca block text-md leading-tight text-ink-900 whitespace-nowrap">
          Santa Teresita
        </span>
        {detalle && <span className="block text-xs text-ink-500">{detalle}</span>}
      </span>
    </span>
  );
}
