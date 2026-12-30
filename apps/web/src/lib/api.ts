/**
 * Cliente HTTP para la API.
 *
 * BASE_URL:
 *   - Modo dev / desktop bundleado: `/api/v1` (relativo, proxied por Next).
 *   - Modo Vercel + API local cross-origin: `${NEXT_PUBLIC_API_URL}/api/v1`
 *     donde NEXT_PUBLIC_API_URL=http://127.0.0.1:3001. El browser hace
 *     fetch directo al API local de cada PC. El API responde con CORS
 *     allowlist + el web manda token en Authorization header (no usa
 *     cookies por restricciones SameSite/Secure cross-origin).
 *
 * Auth:
 *   - Si hay token en localStorage (tras login exitoso), se manda como
 *     `Authorization: Bearer <token>`.
 *   - Si no hay token, se envía igual con `credentials: 'include'` para
 *     que la cookie funcione (mismo-origen / dev).
 *   - 401 → limpia el token (sesión expirada).
 *
 * En modo demo (NEXT_PUBLIC_DEMO_MODE=true) cortocircuitamos a un router
 * mock en memoria — no hay backend.
 */

// El módulo demo SOLO se carga cuando NEXT_PUBLIC_DEMO_MODE='true'.

const RAW_API_URL =
  process.env.NEXT_PUBLIC_API_MISMO_SITIO === '1' ? '' : (process.env.NEXT_PUBLIC_API_URL ?? '');
const BASE_URL = RAW_API_URL ? `${RAW_API_URL.replace(/\/$/, '')}/api/v1` : '/api/v1';
const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

const TOKEN_KEY = 'sta_auth_token';

export function setAuthToken(token: string): void {
  try {
    if (typeof window !== 'undefined') {
      // Limpiar cache cliente al cambiar de sesión: si el usuario anterior
      // era VENDEDOR y este es ADMIN (o viceversa), el /auth/me cacheado
      // tiene datos del usuario viejo y los layouts redirigen mal.
      // Igual con /catalogo/cuentas etc — pueden depender del rol.
      memCache.clear();
      window.localStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    /* localStorage bloqueado (modo privado) — la cookie hace fallback */
  }
}

export function getAuthToken(): string | null {
  try {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem(TOKEN_KEY);
    }
  } catch {
    /* idem */
  }
  return null;
}

export function clearAuthToken(): void {
  try {
    if (typeof window !== 'undefined') {
      // Idem setAuthToken: al cerrar sesión limpiamos el cache para que el
      // próximo login no vea datos del usuario anterior.
      memCache.clear();
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    /* idem */
  }
}

let demoModulePromise:
  | Promise<typeof import('./demo/mocks')>
  | null = null;

function getDemoModule() {
  if (!demoModulePromise) demoModulePromise = import('./demo/mocks');
  return demoModulePromise;
}

/**
 * Alfabeto sin 0/O/1/I/L: el código se dicta por teléfono y esos se confunden.
 * Igual que el del servidor (apps/api/src/services/errores.ts).
 */
const ALFABETO_CODIGO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * Código para los errores que NUNCA llegaron al servidor (internet caída, el
 * server del local apagado). El servidor no los vio, así que no puede darles
 * código él: se genera acá con prefijo RED para que se distinga de un error
 * del sistema con sólo mirarlo.
 */
function codigoDeRed(): string {
  let s = '';
  for (let i = 0; i < 6; i++) {
    s += ALFABETO_CODIGO[Math.floor(Math.random() * ALFABETO_CODIGO.length)];
  }
  return `STA-RED-${s}`;
}

class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
    /**
     * El código que identifica ESTA falla. Viene del servidor cuando llegó a
     * responder; si ni llegó, es un `STA-RED-…` generado acá. Se puede leer por
     * teléfono y buscar en Admin → Errores.
     */
    public readonly codigo?: string,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Encola un write en el outbox local (POST /sync/queue) y SIEMPRE tira:
 *   - ApiError(202, {queued:true}) si encoló bien → el caller muestra UX
 *     optimista ("guardado, sincroniza solo").
 *   - ApiError(0) si ni la API local responde (catastrófico).
 *
 * Se usa tanto ante error de red (cloud/LAN caída) como ante 503
 * DB_DEGRADED (server LAN caído pero la API viva). Mismo comportamiento:
 * el outbox-flusher reproduce el write cuando la conexión vuelve.
 */
async function queueWrite(
  method: Method,
  path: string,
  body: unknown,
  baseHeaders: Record<string, string>,
): Promise<never> {
  try {
    await fetch(`${BASE_URL}/sync/queue`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, url: path, body }),
    });
    throw new ApiError(
      202,
      'Sin conexión — guardado localmente, se va a sincronizar cuando vuelva',
      { queued: true },
    );
  } catch (queueErr) {
    if (queueErr instanceof ApiError) throw queueErr;
    throw new ApiError(0, 'No se pudo guardar localmente (API local caída)', undefined);
  }
}

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  if (DEMO_MODE) {
    const { handleMock, buildCierrePayloadFromDemo } = await getDemoModule();
    // Caso especial: cerrar caja → además del mock, dispara email real
    if (path === '/admin/caja/sesion-actual/cerrar' && method === 'POST') {
      const b = (body ?? {}) as { existenciaFinal?: string; observaciones?: string };
      const payload = buildCierrePayloadFromDemo({
        contado: b.existenciaFinal,
        observaciones: b.observaciones,
      });
      try {
        const emailRes = await fetch('/api/cierre', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const emailBody = await emailRes.json().catch(() => ({}));
        if (!emailRes.ok) {
          throw new ApiError(
            emailRes.status,
            (emailBody as { error?: string })?.error ?? 'No se pudo enviar el email del cierre',
            emailBody,
          );
        }
      } catch (e) {
        if (e instanceof ApiError) throw e;
        throw new ApiError(0, e instanceof Error ? e.message : 'Error de red enviando el cierre', undefined);
      }
      // Y procesamos el mock (que solo devuelve ok)
      handleMock(method, path, body);
      return undefined as T;
    }

    const res = handleMock(method, path, body);
    if (res.status >= 400) {
      throw new ApiError(res.status, (res.body as { error?: string })?.error ?? `HTTP ${res.status}`, res.body);
    }
    return res.body as T;
  }

  const isWrite = method !== 'GET';
  const token = getAuthToken();
  // Auth-only base headers. NO seteamos Content-Type si no hay body: Fastify
  // rechaza requests con `Content-Type: application/json` y body vacío con
  // FST_ERR_CTP_EMPTY_JSON_BODY (400). Eso rompía todos los DELETE sin body
  // (quitar item del pedido, eliminar producto, etc.).
  const baseHeaders: Record<string, string> = {};
  if (token) baseHeaders['Authorization'] = `Bearer ${token}`;
  const headers: Record<string, string> = { ...baseHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    // Error de red (cloud caída, internet flaky, etc.). Para writes, auto-
    // encolamos en el outbox local — el flusher en background los va a
    // reintentar cuando la cloud vuelva. Para reads, propagamos el error
    // (los reads no se pueden "encolar", el usuario tiene que reintentar).
    if (isWrite) {
      await queueWrite(method, path, body, baseHeaders);
      // queueWrite siempre tira (ApiError 202 si encoló, o el error de red).
    }
    const codigo = codigoDeRed();
    throw new ApiError(
      0,
      `No se pudo conectar con el servidor. (código ${codigo})`,
      { motivo: e instanceof Error ? e.message : String(e) },
      codigo,
    );
  }
  if (!res.ok) {
    // Failover Fase 1B: el server local cayó (LAN_DOWN). La API responde
    // 503 DB_DEGRADED para los writes. Lo tratamos IGUAL que un error de
    // red: encolamos en el outbox y el flusher lo reproduce al volver el
    // LAN. Excepción: /auth/* (encolar un login no tiene sentido) → error
    // claro para que el usuario sepa que necesita conexión al server.
    if (res.status === 503 && isWrite) {
      const degradedBody = await res.json().catch(() => ({}));
      if ((degradedBody as { code?: string })?.code === 'DB_DEGRADED') {
        if (path.startsWith('/auth/')) {
          throw new ApiError(
            503,
            'Sin conexión con el servidor del local — no se puede iniciar/cerrar sesión hasta que vuelva.',
            degradedBody,
          );
        }
        await queueWrite(method, path, body, baseHeaders);
      }
    }
    if (res.status === 401) {
      // Sesión expirada/invalidada — limpiamos el token de localStorage
      // para que el próximo render redirija a /login. El layout de cada
      // sección hace el redirect cuando /auth/me devuelve 401.
      clearAuthToken();
    }
    const errBody = await res.json().catch(() => ({}));
    const b = errBody as { error?: string; codigo?: string };
    // El servidor ya mete el código dentro de `error`, así que todas las
    // pantallas que hoy muestran el mensaje lo muestran sin tocar nada. El
    // campo aparte queda para quien quiera mostrarlo destacado.
    throw new ApiError(res.status, b?.error ?? `HTTP ${res.status}`, errBody, b?.codigo);
  }
  // Logout exitoso → limpiamos el token (la cookie ya la limpia el server)
  if (path === '/auth/logout' && method === 'POST') {
    clearAuthToken();
  }
  // Si fue un write a admin que afecta catálogo, invalidamos el cache
  // cliente para que el usuario vea su cambio al instante (sin esperar TTL).
  // El cache del API server ya se invalida vía hook onResponse.
  if (
    isWrite &&
    /\/admin\/(productos|categorias|tipos-producto|precios|listas-precios|grupos-modificador|opciones-modificador|cuentas)\b/.test(
      path,
    )
  ) {
    for (const k of memCache.keys()) {
      if (k.startsWith('/catalogo')) memCache.delete(k);
    }
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ── Cliente-side cache para reads frecuentes ──────────────────────────
//
// Por qué: en cross-origin (Vercel ↔ API local en La Plata o donde sea),
// cada request tiene latencia inevitable. Si el catálogo no cambió hace
// 1 minuto, no tiene sentido pegarle a Supabase otra vez. El cache vive
// en RAM del browser (igual que el del API process en alpha.8) y se
// limpia al cerrar la pestaña.
//
// Diferencia con el cache del API: este es por-tab. Múltiples requests
// simultáneos del mismo path se deduplican (returning la misma promise).

interface CachedEntry {
  data: unknown;
  expiresAt: number;
  /** Promise inflight si la primera request todavía no terminó — para deduplicar. */
  inflight?: Promise<unknown>;
}

const memCache = new Map<string, CachedEntry>();

async function getCached<T>(path: string, ttlMs: number): Promise<T> {
  const now = Date.now();
  const hit = memCache.get(path);
  if (hit) {
    if (hit.expiresAt > now) return hit.data as T;
    if (hit.inflight) return hit.inflight as Promise<T>;
  }
  const promise = request<T>('GET', path);
  memCache.set(path, { data: undefined, expiresAt: 0, inflight: promise });
  try {
    const data = await promise;
    memCache.set(path, { data, expiresAt: now + ttlMs });
    return data;
  } catch (e) {
    memCache.delete(path); // no cacheamos errores
    throw e;
  }
}

/** Invalida una entrada del cache cliente. Usar después de mutaciones. */
export function invalidateClientCache(pathPrefix: string): void {
  for (const k of memCache.keys()) {
    if (k.startsWith(pathPrefix)) memCache.delete(k);
  }
}

/**
 * Fire-and-forget GET para precalentar el cache cliente. Útil después del
 * login para que cuando el usuario navegue a cargar-pedido el catálogo ya
 * esté cacheado tanto en el cliente como en el API local.
 *
 * Si la request falla, no propagamos — el caller hará la llamada normal
 * después y verá el error si persiste.
 */
export function prefetch(path: string, ttlMs = 5 * 60_000): void {
  if (DEMO_MODE) return; // en demo es todo mock instantáneo, no hace falta
  void getCached(path, ttlMs).catch(() => {
    /* swallow — el caller real reintentará */
  });
}

/**
 * Baja un archivo del API (Excel, PDF) y dispara el "Guardar como" del browser.
 *
 * No se puede resolver con un `<a href>`: el API pide `Authorization: Bearer`,
 * y una navegación normal no manda ese header — el link daría 401. Así que se
 * baja por fetch, se arma un blob y se hace click sobre un anchor temporal.
 *
 * El nombre sale del `Content-Disposition` que manda el server; `nombrePorDefecto`
 * es el plan B por si el header viene raro o falta.
 */
export async function descargarArchivo(path: string, nombrePorDefecto: string): Promise<void> {
  const token = getAuthToken();
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: token ? 'same-origin' : 'include',
  });
  if (!res.ok) {
    let msg = `No se pudo generar el archivo (${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j?.error) msg = j.error;
    } catch {
      /* el server no mandó JSON: queda el mensaje genérico */
    }
    throw new ApiError(res.status, msg);
  }

  const cd = res.headers.get('Content-Disposition') ?? '';
  const m = /filename="?([^";]+)"?/i.exec(cd);
  const nombre = m?.[1]?.trim() || nombrePorDefecto;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Liberar el object URL: sin esto el blob queda en memoria hasta recargar la
  // página, y son archivos de varios MB.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  /** GET con cache cliente. TTL en ms. Devuelve respuesta cacheada si está fresh. */
  getCached: <T>(path: string, ttlMs: number) => getCached<T>(path, ttlMs),
  post: <T>(path: string, body: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

export { ApiError };
