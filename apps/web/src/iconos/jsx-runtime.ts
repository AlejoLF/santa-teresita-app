/**
 * Cambia los emojis por los iconos del paquete en TODA la app, en un solo lugar.
 *
 * `tsconfig.json` apunta acá con `jsxImportSource`, así que cada elemento de cada
 * pantalla pasa por estas funciones. Si un texto trae un emoji de la tabla de
 * `emojis.ts`, se dibuja el icono en su lugar. Se hace así, y no reemplazando a
 * mano en cada pantalla, porque muchos emojis vienen de la base (categorías,
 * modificadores) y porque el próximo que alguien escriba sale bien solo.
 *
 * No toca: lo que escriben las personas en el chat (`data-emoji`), ni los
 * elementos donde sólo puede haber texto (<option>, <title>), a los que se les
 * saca el emoji.
 */
import { createElement, Fragment as FragmentoReact, type ReactNode } from 'react';
import { jsx as jsxReact, jsxs as jsxsReact } from 'react/jsx-runtime';
import { COLOR_PUNTO, separarIconos, sinIconos, tieneIcono } from './emojis';
import { Icono } from './Icono';

export type { JSX } from 'react/jsx-runtime';
export const Fragment = FragmentoReact;

type Props = Record<string, unknown> & { children?: ReactNode };

const SOLO_TEXTO = new Set(['option', 'title']);
const NO_TOCAR = new Set(['textarea', 'style', 'script', 'text', 'tspan']);

/** Texto corrido (uno o varios pedazos seguidos) con los emojis hechos icono. */
function dibujar(textos: Array<string | number>): ReactNode {
  const partes = textos.flatMap((t, n): ReactNode[] =>
    typeof t === 'number'
      ? [t]
      : separarIconos(t).map((p, i) =>
          typeof p === 'string'
            ? p
            : createElement(Icono, { key: `${n}-${i}`, nombre: p.nombre, className: COLOR_PUNTO[p.emoji] }),
        ),
  );
  if (partes.length === 1) return partes[0];
  // Icono + texto van juntos en un <span>: si el padre es flex, sueltos serían
  // varios elementos y se perderían los espacios entre uno y otro.
  return createElement('span', null, ...partes);
}

const esTexto = (h: ReactNode): h is string | number => typeof h === 'string' || typeof h === 'number';

/** Junta los textos seguidos. Deja `null` en los lugares que sobran para que los
 *  demás hijos no cambien de posición (React los volvería a montar). */
function dibujarLista(hijos: ReactNode[]): ReactNode[] {
  const salida = [...hijos];
  for (let i = 0; i < hijos.length; i++) {
    let fin = i;
    while (fin < hijos.length && esTexto(hijos[fin])) fin++;
    const corrida = hijos.slice(i, fin) as Array<string | number>;
    if (corrida.some((t) => typeof t === 'string' && tieneIcono(t))) {
      salida[i] = dibujar(corrida);
      salida.fill(null, i + 1, fin);
    }
    i = Math.max(i, fin);
  }
  return salida;
}

/** Devuelve las mismas props, o una copia con los emojis cambiados. */
export function conIconos(tipo: unknown, props: Props): Props {
  const esElemento = typeof tipo === 'string';
  if (!esElemento && tipo !== FragmentoReact) return props;
  if (esElemento && NO_TOCAR.has(tipo)) return props;

  let salida = props;
  if (esElemento && typeof props.placeholder === 'string' && tieneIcono(props.placeholder)) {
    salida = { ...salida, placeholder: sinIconos(props.placeholder) };
  }

  const hijos = props.children;
  if (hijos == null || props['data-emoji'] !== undefined) return salida;
  if (esElemento && SOLO_TEXTO.has(tipo)) {
    const limpiar = (h: ReactNode) => (typeof h === 'string' ? sinIconos(h) : h);
    return { ...salida, children: Array.isArray(hijos) ? hijos.map(limpiar) : limpiar(hijos) };
  }
  if (typeof hijos === 'string') {
    return tieneIcono(hijos) ? { ...salida, children: dibujar([hijos]) } : salida;
  }
  if (Array.isArray(hijos) && hijos.some((h) => typeof h === 'string' && tieneIcono(h))) {
    return { ...salida, children: dibujarLista(hijos) };
  }
  return salida;
}

export const jsx: typeof jsxReact = (tipo, props, key) =>
  jsxReact(tipo, conIconos(tipo, props as Props), key);
export const jsxs: typeof jsxsReact = (tipo, props, key) =>
  jsxsReact(tipo, conIconos(tipo, props as Props), key);
