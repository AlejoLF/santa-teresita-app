/**
 * El API de la NUBE (Railway), para lo que sólo él sabe hacer.
 *
 * La mayoría de las pantallas de una caja hablan con SU API local (`lib/api.ts`).
 * Hay cosas que no pueden: necesitan claves que viven únicamente en Railway (el
 * Asistente, el lector de facturas). La sesión vale en los dos porque comparten
 * la base. `NEXT_PUBLIC_ASISTENTE_API_URL` es la dirección; sin ella se usa el
 * mismo API que el resto (la web del celu, que ya va a Railway).
 */
const RAW =
  process.env.NEXT_PUBLIC_API_MISMO_SITIO === '1'
    ? ''
    : (process.env.NEXT_PUBLIC_ASISTENTE_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? '');

export const NUBE_URL = RAW ? `${RAW.replace(/\/$/, '')}/api/v1` : '/api/v1';

export function blobABase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}
