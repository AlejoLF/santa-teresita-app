/**
 * Cliente de la pestaña ASISTENTE (pedidos y dudas de la encargada).
 *
 * Va contra el API de la NUBE (Railway), no contra el API local de la caja:
 * las claves (GitHub del repo de pedidos, OpenAI, los API triggers) sólo viven
 * allá. `NEXT_PUBLIC_ASISTENTE_API_URL` es esa URL; si no está, se usa el mismo
 * API que el resto de la app (sirve en la web del celu, que ya va a Railway).
 *
 * Aparte de `lib/api.ts` a propósito: un 401 de ESTE servidor no tiene que
 * cerrar la sesión del POS (allá puede no valer el token por un problema de
 * configuración y la caja tiene que seguir vendiendo), y los mensajes no se
 * encolan en el outbox (sin internet no hay a quién mandárselos).
 */

import { useEffect as _useEffect, useState as _useState } from 'react';
import { getAuthToken } from './api';

const RAW =
  process.env.NEXT_PUBLIC_API_MISMO_SITIO === '1'
    ? ''
    : (process.env.NEXT_PUBLIC_ASISTENTE_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? '');
const BASE = RAW ? `${RAW.replace(/\/$/, '')}/api/v1` : '/api/v1';

export type Canal = 'pedido' | 'duda';

export interface ResumenHilo {
  numero: number;
  canal: Canal;
  titulo: string;
  abierto: boolean;
  actualizado: string;
  pendiente: boolean;
  color: 'verde' | 'amarillo' | 'rojo' | null;
}

export interface Mensaje {
  id: string;
  de: 'ella' | 'asistente';
  autor: string;
  fecha: string;
  tipo: 'texto' | 'audio' | 'captura';
  texto: string;
  adjunto: string | null;
}

export interface Hilo extends Omit<ResumenHilo, 'actualizado'> {
  esperandole: boolean;
  mensajes: Mensaje[];
}

export interface EstadoAsistente {
  configurado: boolean;
  faltan: string[];
  audio: boolean;
  respuestaInmediata: Record<Canal, boolean>;
}

export interface Entrada {
  texto?: string;
  audio?: { base64: string; mime: string };
  imagen?: { base64: string; mime: string };
}

export class AsistenteError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function pedir<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AsistenteError(0, 'No hay conexión con el servidor del asistente (¿hay internet?).');
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 401) throw new AsistenteError(401, 'El servidor del asistente no reconoce tu sesión. Cerrá sesión y volvé a entrar.');
    throw new AsistenteError(res.status, j.error ?? `Error ${res.status}`);
  }
  return (await res.json()) as T;
}

export const asistente = {
  estado: () => pedir<EstadoAsistente>('GET', '/asistente/estado'),
  hilos: (canal: Canal) => pedir<{ hilos: ResumenHilo[] }>('GET', `/asistente/hilos?canal=${canal}`).then((r) => r.hilos),
  hilo: (n: number) => pedir<Hilo>('GET', `/asistente/hilos/${n}`),
  crear: (canal: Canal, e: Entrada) => pedir<{ numero: number }>('POST', '/asistente/hilos', { canal, ...e }),
  sumar: (n: number, e: Entrada) => pedir<{ numero: number }>('POST', `/asistente/hilos/${n}/mensajes`, e),
  /** La captura como object URL (la imagen está en un repo privado, va con token). */
  async adjunto(ruta: string): Promise<string> {
    const token = getAuthToken();
    const res = await fetch(`${BASE}/asistente/adjunto?ruta=${encodeURIComponent(ruta)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    });
    if (!res.ok) throw new AsistenteError(res.status, 'No se pudo cargar la captura.');
    return URL.createObjectURL(await res.blob());
  },
};

// ── "Visto": qué respuestas ya leyó ─────────────────────────────────────
//
// Se guarda por hilo la fecha de la última vez que lo abrió. Un hilo tiene
// novedad si GitHub lo tocó después y NO está esperando al asistente (o sea,
// el asistente ya pasó por ahí). Es aproximado a propósito: no vale la pena
// bajar los comentarios de cada hilo para el contador del menú.

const VISTO_KEY = 'sta_asistente_visto';

function leerVistos(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(VISTO_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export function marcarVisto(numero: number) {
  try {
    const v = leerVistos();
    v[numero] = new Date().toISOString();
    window.localStorage.setItem(VISTO_KEY, JSON.stringify(v));
  } catch {
    /* modo privado */
  }
}

export function tieneNovedad(h: ResumenHilo): boolean {
  if (h.pendiente) return false;
  const visto = leerVistos()[h.numero];
  // Un hilo que nunca abrió desde el programa (p. ej. lo mandó por Telegram)
  // no cuenta como novedad: ya le llegó la respuesta al celu.
  if (!visto) return false;
  return Date.parse(h.actualizado) > Date.parse(visto) + 5_000;
}

// ── Adjuntos: audio e imagen a base64 ───────────────────────────────────

export function blobABase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

/** Achica la foto a 1600 px de lado y la pasa a JPEG: una foto del celu pesa 4-8 MB. */
export async function prepararImagen(file: File): Promise<{ base64: string; mime: string; vista: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('No pude abrir la imagen.'));
      i.src = url;
    });
    const escala = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * escala);
    c.height = Math.round(img.height * escala);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.85);
    return { base64: dataUrl.replace(/^data:[^,]*,/, ''), mime: 'image/jpeg', vista: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ── Contador del menú + aviso del sistema ───────────────────────────────


/**
 * Cuántas conversaciones tienen respuesta sin leer. Mira cada 3 minutos; si el
 * asistente no está configurado (o no hay servidor), no insiste. Cuando el
 * número sube, muestra un aviso del sistema (en la caja es la notificación de
 * Windows): así se entera aunque esté en otra pantalla.
 */
export function useNovedadesAsistente(activo: boolean): number {
  const [n, setN] = _useState(0);
  _useEffect(() => {
    if (!activo) return;
    let vivo = true;
    let anterior = -1;
    let timer: ReturnType<typeof setInterval> | null = null;
    const mirar = async () => {
      try {
        const [p, d] = await Promise.all([asistente.hilos('pedido'), asistente.hilos('duda')]);
        const nuevos = [...p, ...d].filter(tieneNovedad);
        if (!vivo) return;
        setN(nuevos.length);
        if (anterior >= 0 && nuevos.length > anterior) avisar(nuevos[0]!);
        anterior = nuevos.length;
      } catch {
        /* silencioso: es un contador */
      }
    };
    asistente
      .estado()
      .then((e) => {
        if (!vivo || !e.configurado) return;
        void mirar();
        timer = setInterval(mirar, 3 * 60_000);
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
      if (timer) clearInterval(timer);
    };
  }, [activo]);
  return n;
}

function avisar(h: ResumenHilo) {
  try {
    if (typeof Notification === 'undefined') return;
    const mostrar = () =>
      new Notification(`Respuesta del asistente · ${h.canal === 'duda' ? 'Duda' : 'Pedido'} #${h.numero}`, {
        body: h.titulo,
        tag: `asistente-${h.numero}`,
      });
    if (Notification.permission === 'granted') mostrar();
    else if (Notification.permission !== 'denied') void Notification.requestPermission().then((p) => p === 'granted' && mostrar());
  } catch {
    /* sin notificaciones */
  }
}
