'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * ¿La API con la que habla ESTA pantalla sabe hacer X?
 *
 * La web sale de Vercel apenas se mergea, pero en las cajas la API viaja dentro
 * del .exe y se actualiza recién con el próximo release (de noche). En esa
 * ventana una caja vería un botón nuevo que su API todavía no entiende. Por eso
 * las funciones nuevas que dependen del servidor preguntan acá: `/version`
 * devuelve la lista de `capacidades` de esa API (una vieja no trae ninguna).
 */
export type Capacidad = 'sena-encargos' | 'detalle-encargos' | 'pagos-factura';

export function useCapacidad(cap: Capacidad): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let vivo = true;
    api
      .getCached<{ capacidades?: string[] }>('/version', 5 * 60_000)
      .then((v) => {
        if (vivo) setOk(Array.isArray(v.capacidades) && v.capacidades.includes(cap));
      })
      .catch(() => {
        /* sin respuesta: no mostrar la función nueva */
      });
    return () => {
      vivo = false;
    };
  }, [cap]);
  return ok;
}
