/**
 * Claro, oscuro o automático (lo que tenga puesto el teléfono o la compu).
 * Se guarda en cada dispositivo: que alguien lo use oscuro en su celular no
 * cambia las cajas. Si nadie eligió nada, va claro.
 */
export type Tema = 'claro' | 'oscuro' | 'auto';

const CLAVE = 'sta:tema';
const EVENTO = 'sta:tema';
const BARRA = { claro: '#ffffff', oscuro: '#191f23' };

/** Corre antes de dibujar la página, para que no arranque blanca y parpadee. */
export const SCRIPT_TEMA = `(function(){try{var t=localStorage.getItem('${CLAVE}');
var o=t==='oscuro'||(t==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.dataset.tema=o?'oscuro':'claro'}catch(e){}})()`;

export function leerTema(): Tema {
  try {
    const t = localStorage.getItem(CLAVE);
    return t === 'oscuro' || t === 'auto' ? t : 'claro';
  } catch {
    return 'claro';
  }
}

export function aplicarTema(tema: Tema = leerTema()) {
  const oscuro =
    tema === 'oscuro' || (tema === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.tema = oscuro ? 'oscuro' : 'claro';
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', oscuro ? BARRA.oscuro : BARRA.claro);
}

export function guardarTema(tema: Tema) {
  try {
    localStorage.setItem(CLAVE, tema);
  } catch {
    /* navegador sin almacenamiento: vale hasta que se cierre */
  }
  aplicarTema(tema);
  window.dispatchEvent(new CustomEvent(EVENTO, { detail: tema }));
}

/** Avisa cuando se cambia desde otro botón o cuando lo cambia el teléfono. */
export function escucharTema(alCambiar: (t: Tema) => void): () => void {
  const propio = (e: Event) => alCambiar((e as CustomEvent<Tema>).detail);
  const sistema = matchMedia('(prefers-color-scheme: dark)');
  const delSistema = () => aplicarTema();
  window.addEventListener(EVENTO, propio);
  sistema.addEventListener('change', delSistema);
  return () => {
    window.removeEventListener(EVENTO, propio);
    sistema.removeEventListener('change', delSistema);
  };
}
