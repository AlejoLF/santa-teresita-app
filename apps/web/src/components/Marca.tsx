import { CAJA, LOGO, PIEZAS_NEGRAS } from '@/marca/trazos';
import { cn } from '@/lib/cn';

/**
 * El logo de Santa Teresita. Es el ÚNICO lugar que lo dibuja; cada pantalla elige
 * la versión según el espacio que tiene:
 *
 *  - `completo`   el logo oficial entero. Sólo donde entra a 180 px de ancho o más
 *                 (ingreso, "Acerca de", remitos): más chico no se lee lo de adentro.
 *  - `horizontal` palo + nombre en una línea. Encabezados.
 *  - `nombre`     la tipografía sola. Donde el palo ya está cerca o no entra.
 *  - `icono`      el palo solo, en diagonal. Lugares cuadrados.
 *
 * Toma el color de la letra (`text-…`), así que anda en claro y en oscuro. El
 * tamaño se da con `className` (`h-…` o `w-…`).
 */
export type VersionMarca = keyof typeof CAJA;

export function Marca({
  version = 'horizontal',
  className,
}: {
  version?: VersionMarca;
  className?: string;
}) {
  return (
    <svg
      viewBox={CAJA[version]}
      role="img"
      aria-label="Santa Teresita"
      fill="currentColor"
      fillRule="evenodd"
      className={cn('shrink-0 text-ink-900', className)}
    >
      {version === 'completo' && (
        <>
          {PIEZAS_NEGRAS.map((p) => (
            <path key={p} d={LOGO[p]} />
          ))}
          <path d={LOGO.cinta} className="text-celeste-500" fill="currentColor" />
        </>
      )}
      {version === 'horizontal' && (
        // El aire hasta la «S» (62) es un poco mayor que el que hay entre las dos
        // palabras (52): el palo se lee como símbolo y el nombre como un bloque.
        <path d={LOGO.paloCorto} transform="translate(-15.1 559.7) scale(.8)" />
      )}
      {(version === 'horizontal' || version === 'nombre') && <path d={LOGO.nombre} />}
      {version === 'icono' && (
        <path d={LOGO.paloIcono} transform="translate(50 50) rotate(-45) scale(.4)" />
      )}
    </svg>
  );
}

/** El logo completo como texto SVG, para las hojas que se imprimen. */
export function logoParaImprimir(ancho: number): string {
  const negras = PIEZAS_NEGRAS.map((p) => LOGO[p]).join('');
  return (
    `<svg viewBox="${CAJA.completo}" width="${ancho}" role="img" aria-label="Santa Teresita" fill-rule="evenodd">` +
    `<path fill="#1f1f1d" d="${negras}"/><path fill="#7ba0c9" d="${LOGO.cinta}"/></svg>`
  );
}
