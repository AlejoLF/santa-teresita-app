import { useEffect, useState } from 'react';
import { getAuthToken } from './api';
import { blobABase64, NUBE_URL } from './nube';

/**
 * Facturas de compra cargadas con una foto (services/fotos-factura.ts del API).
 *
 * Va contra la nube y no contra el API de la caja: el lector necesita una clave
 * que sólo está allá. Y aparte de `lib/api.ts` por lo mismo que el Asistente: un
 * 401 de ese servidor no tiene que cerrar la sesión de la caja, y una foto no se
 * encola sin internet.
 */

export interface EstadoFoto {
  id: string;
  estado: 'LEYENDO' | 'LISTA' | 'FALLO' | 'DUPLICADA';
  error: string | null;
  facturaId: string | null;
}

export class FotoError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function ir(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Response> {
  const token = getAuthToken();
  let res: Response;
  try {
    res = await fetch(`${NUBE_URL}${path}`, {
      method,
      credentials: 'include',
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new FotoError(0, 'No hay conexión con el servidor (¿hay internet?).');
  }
  if (!res.ok) {
    if (res.status === 401) throw new FotoError(401, 'El servidor no reconoce tu sesión. Cerrá sesión y volvé a entrar.');
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    // 404 sin explicación = ese servidor todavía no tiene esta función.
    throw new FotoError(res.status, j.error ?? 'El servidor todavía no puede con las fotos de facturas.');
  }
  return res;
}
const json = async <T,>(r: Promise<Response>) => (await (await r).json()) as T;

const FOTOS = '/admin/facturas-fotos';

export const fotosFactura = {
  pendientes: () => json<{ fotos: EstadoFoto[] }>(ir('GET', `${FOTOS}/pendientes`)).then((r) => r.fotos),
  subir: async (f: Blob) => json<EstadoFoto>(ir('POST', FOTOS, { imagen: { base64: await blobABase64(f), mime: f.type } })),
  estado: (id: string) => json<EstadoFoto>(ir('GET', `${FOTOS}/${id}`)),
  reintentar: (id: string) => json<EstadoFoto>(ir('POST', `${FOTOS}/${id}/reintentar`)),
  aMano: (id: string) => json<EstadoFoto>(ir('POST', `${FOTOS}/${id}/a-mano`)),
  descartar: (id: string) => ir('DELETE', `${FOTOS}/${id}`).then(() => undefined),
  deFactura: (facturaId: string) => json<{ fotos: Array<{ id: string }> }>(ir('GET', `/admin/facturas/${facturaId}/fotos`)).then((r) => r.fotos),
  sumar: async (facturaId: string, f: Blob) =>
    json<{ id: string }>(ir('POST', `/admin/facturas/${facturaId}/fotos`, { imagen: { base64: await blobABase64(f), mime: f.type } })),
};

/**
 * Achica la foto a 2200 px de lado: se lee la letra chica y pesa ~500 KB en vez
 * de los 4-8 MB del celular. De paso la endereza (el canvas respeta la
 * orientación con la que se sacó).
 */
export async function achicarFoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, mal) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => mal(new FotoError(0, 'No pude abrir esa imagen. Probá con una foto JPG o PNG.'));
      i.src = url;
    });
    const escala = Math.min(1, 2200 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * escala);
    c.height = Math.round(img.height * escala);
    const g = c.getContext('2d')!;
    // Fondo blanco: un PNG con transparencia saldría negro en JPEG.
    g.fillStyle = 'white';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.8));
    if (!blob) throw new FotoError(0, 'No pude preparar la imagen.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// La imagen va con token, así que no sirve un <img src> directo: se baja y se
// muestra desde memoria. Se guardan las últimas para no bajarlas en cada clic.
const memoria = new Map<string, string>();

export function useImagenFoto(id: string | null): { url: string | null; error: string | null } {
  const [r, setR] = useState<{ id: string | null; url: string | null; error: string | null }>({ id: null, url: null, error: null });
  useEffect(() => {
    if (!id) return;
    const ya = memoria.get(id);
    if (ya) {
      setR({ id, url: ya, error: null });
      return;
    }
    let vivo = true;
    ir('GET', `${FOTOS}/${id}/imagen`)
      .then((res) => res.blob())
      .then((b) => {
        const url = URL.createObjectURL(b);
        memoria.set(id, url);
        const vieja = memoria.size > 12 ? memoria.entries().next().value : undefined;
        if (vieja) {
          memoria.delete(vieja[0]);
          URL.revokeObjectURL(vieja[1]);
        }
        if (vivo) setR({ id, url, error: null });
      })
      .catch((e) => vivo && setR({ id, url: null, error: e instanceof FotoError ? e.message : 'No se pudo cargar la foto.' }));
    return () => {
      vivo = false;
    };
  }, [id]);
  return r.id === id ? r : { url: null, error: null };
}
