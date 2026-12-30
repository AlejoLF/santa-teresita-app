/** @jsxImportSource react */
import { TRAZOS, type NombreIcono } from './trazos';

export type { NombreIcono };

/**
 * Un icono del paquete. Mide según el tamaño del texto que lo rodea y toma su
 * color, así que se agranda y se pinta con las clases de siempre (`text-lg`,
 * `text-pomodoro-600`). Sin `titulo` es decorativo y los lectores lo saltean.
 */
export function Icono({
  nombre,
  className = '',
  titulo,
}: {
  nombre: NombreIcono;
  className?: string;
  titulo?: string;
}) {
  const lleno = nombre === 'punto' || nombre === 'estrella';
  return (
    <svg
      viewBox="0 0 24 24"
      className={`icono ${className}`}
      fill={lleno ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...(titulo ? { role: 'img', 'aria-label': titulo } : { 'aria-hidden': true })}
    >
      <path d={TRAZOS[nombre]} />
    </svg>
  );
}
