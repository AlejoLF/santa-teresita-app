/**
 * Puente con el API, SÓLO para las versiones de PRUEBA de Vercel. En producción
 * y en el .exe no interviene: ahí el rewrite de next.config.mjs va primero, y si
 * igual llegara un pedido hasta acá contesta 404.
 *
 * Por qué: el API sólo acepta pedidos del navegador que vengan de la web de
 * producción, y cada versión de prueba tiene su propia dirección. Desde acá el
 * pedido sale de servidor a servidor, sin `Origin`. No saltea ningún permiso: el
 * API sigue pidiendo el PIN y el token de siempre, y para llegar a la versión de
 * prueba hay que haber entrado a Vercel.
 */
export const dynamic = 'force-dynamic';

const ES_PRUEBA = process.env.NEXT_PUBLIC_API_MISMO_SITIO === '1';

// Si a las versiones de prueba no les configuraron la dirección, van a la misma
// que ya usa la web pública.
const API = (
  process.env.NEXT_PUBLIC_API_URL || 'https://api-production-745d.up.railway.app'
).replace(/\/$/, '');

// Lista cerrada: ni las cookies de Vercel ni el resto tienen por qué viajar.
const PASAN = ['authorization', 'content-type', 'accept', 'user-agent', 'x-pc-origen', 'x-forwarded-for'];
const VUELVEN = ['content-type', 'content-disposition', 'cache-control', 'retry-after'];

function elegir(de: Headers, nombres: string[]): Headers {
  const h = new Headers();
  for (const n of nombres) {
    const v = de.get(n);
    if (v) h.set(n, v);
  }
  return h;
}

async function reenviar(req: Request): Promise<Response> {
  if (!ES_PRUEBA) return new Response(null, { status: 404 });
  const { pathname, search } = new URL(req.url);
  const cuerpo = req.method === 'GET' ? undefined : await req.arrayBuffer();
  const res = await fetch(`${API}${pathname}${search}`, {
    method: req.method,
    headers: elegir(req.headers, PASAN),
    body: cuerpo?.byteLength ? cuerpo : undefined,
    cache: 'no-store',
    redirect: 'manual',
  });
  return new Response(res.body, { status: res.status, headers: elegir(res.headers, VUELVEN) });
}

export {
  reenviar as GET,
  reenviar as POST,
  reenviar as PUT,
  reenviar as PATCH,
  reenviar as DELETE,
};
