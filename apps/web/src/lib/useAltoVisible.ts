import { useEffect, useState } from 'react';

/**
 * Celular: sigue el alto que queda VISIBLE cuando se abre el teclado.
 *
 * En iOS el teclado no achica la página: la tapa, y Safari corre todo para
 * arriba para mostrar el campo (se van los menús). Acá se copia el alto visible
 * a `--alto-visible` (lo usa `.pantalla-app`) y se deshace ese corrimiento, así
 * el campo de escribir queda justo arriba del teclado y lo de arriba, quieto.
 *
 * Devuelve si el teclado está abierto (para esconder el menú de abajo).
 */
export function useAltoVisible(): boolean {
  const [teclado, setTeclado] = useState(false);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const raiz = document.documentElement;
    // Si la pantalla anterior (el ingreso) quedó corrida, arrancar desde arriba.
    if (window.innerWidth < 1024) window.scrollTo(0, 0);
    const medir = () => {
      const campo = document.activeElement;
      const escribiendo =
        campo instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(campo.tagName);
      // scale: con zoom de pellizco el alto visible también baja y no es el teclado.
      const abierto =
        window.innerWidth < 1024 && escribiendo && vv.scale < 1.05 &&
        raiz.clientHeight - vv.height > 120;
      if (abierto) {
        raiz.style.setProperty('--alto-visible', `${Math.round(vv.height)}px`);
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      } else {
        raiz.style.removeProperty('--alto-visible');
      }
      setTeclado(abierto);
    };
    vv.addEventListener('resize', medir);
    vv.addEventListener('scroll', medir);
    return () => {
      vv.removeEventListener('resize', medir);
      vv.removeEventListener('scroll', medir);
      raiz.style.removeProperty('--alto-visible');
    };
  }, []);

  return teclado;
}
