import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@sta/db/client';
import { ambienteRappi } from './config.js';
import { ReglaNegocioError } from '../errores.js';

/**
 * Login del COMERCIO en Rappi Partners (self-onboarding, 02/12).
 *
 * Aprovisionar tiendas por API (`POST /stores/provisioning`, la capacidad
 * "Auto-onboarding" del checklist) exige DOS tokens: el nuestro de siempre
 * (`x-authorization`) y uno del dueño del comercio (`Authorization-Partners:
 * Bearer <id_token>`). El del dueño sale de un login OAuth2 con PKCE en Rappi
 * Partners, en el navegador del dueño:
 *
 *   1. El panel pide la URL de login (`iniciarLoginPartners`): se genera un
 *      `code_verifier` y un `state`, se guardan, y se arma la URL de /authorize.
 *   2. El dueño inicia sesión en Rappi y Rappi lo manda de vuelta a nuestro
 *      callback con `?code=…&state=…`.
 *   3. `completarLoginPartners` valida el `state`, canjea el código por los
 *      tokens en /oauth/token y guarda el **id_token** (NO el access_token: es
 *      un JWE que la API rechaza con "Invalid merchant token signature").
 *
 * Sin refresh token: cuando vence, el dueño repite el login.
 *
 * Datos que se configuran en Rappi (Integrations Manager → Self Onboarding,
 * por ambiente): "Activar Self Onboarding" da el **Client ID** (público, no es
 * secreto), y en "Callback URIs" se registra EXACTO nuestro callback (https,
 * sin comodines; tiene que coincidir carácter por carácter).
 *
 * Todo vive en `configuracion_sistema.rappi_partners`, aparte de `rappi_config`
 * a propósito: ésa la devuelve entera el GET /admin/rappi/estado, y el token del
 * comercio no tiene por qué viajar a la pantalla.
 */

const CLAVE = 'rappi_partners';
/** Cuánto vale un login empezado (de la URL al callback). */
const VIGENCIA_LOGIN_MS = 20 * 60_000;

interface DatosPartners {
  clientId: string | null;
  idToken: string | null;
  expiraAt: string | null;
  email: string | null;
  conectadoAt: string | null;
  pkce: { state: string; verifier: string; redirectUri: string; creadoAt: string } | null;
}

const VACIO: DatosPartners = { clientId: null, idToken: null, expiraAt: null, email: null, conectadoAt: null, pkce: null };

async function leer(): Promise<DatosPartners> {
  const row = await prisma.configuracionSistema.findUnique({ where: { clave: CLAVE } }).catch(() => null);
  if (!row?.valor) return { ...VACIO };
  try {
    return { ...VACIO, ...(JSON.parse(row.valor) as Partial<DatosPartners>) };
  } catch {
    return { ...VACIO };
  }
}

async function guardar(patch: Partial<DatosPartners>, por?: string): Promise<DatosPartners> {
  const nuevo = { ...(await leer()), ...patch };
  await prisma.configuracionSistema.upsert({
    where: { clave: CLAVE },
    create: {
      clave: CLAVE,
      valor: JSON.stringify(nuevo),
      tipo: 'json',
      categoria: 'integraciones',
      descripcion: 'RAPPI: login del comercio en Rappi Partners (self-onboarding)',
      editable: false,
      actualizadoPor: por ?? null,
    },
    update: { valor: JSON.stringify(nuevo), actualizadoPor: por ?? null },
  });
  return nuevo;
}

/** Dónde vive el login de Rappi Partners según el ambiente. */
function hostLogin(): string {
  return ambienteRappi() === 'prod' ? 'https://login.partners.rappi.com' : 'https://login.partners.dev.rappi.com';
}

const base64url = (b: Buffer) => b.toString('base64url');

/** Lo que la pantalla puede ver: nunca el token. */
export async function estadoPartners() {
  const d = await leer();
  const vigente = !!d.idToken && (!d.expiraAt || new Date(d.expiraAt).getTime() > Date.now());
  return {
    clientId: d.clientId,
    conectado: vigente,
    vencido: !!d.idToken && !vigente,
    expiraAt: d.expiraAt,
    email: d.email,
    conectadoAt: d.conectadoAt,
    host: hostLogin(),
  };
}

export async function guardarClientIdPartners(clientId: string | null, por?: string) {
  // Cambiar de Client ID invalida la sesión: el token era de la otra app.
  await guardar({ clientId: clientId?.trim() || null, idToken: null, expiraAt: null, email: null, pkce: null }, por);
  return estadoPartners();
}

export async function desconectarPartners(por?: string) {
  await guardar({ idToken: null, expiraAt: null, email: null, conectadoAt: null, pkce: null }, por);
  return estadoPartners();
}

/** Paso 1: la URL de login de Rappi Partners para abrir en el navegador. */
export async function iniciarLoginPartners(redirectUri: string, por?: string): Promise<{ url: string; redirectUri: string }> {
  const d = await leer();
  if (!d.clientId) {
    throw new ReglaNegocioError(
      'Falta el Client ID de Self Onboarding: copialo del Integrations Manager (módulo Self Onboarding) y guardalo acá primero.',
    );
  }
  const verifier = base64url(randomBytes(48)); // 64 caracteres URL-safe (43–128)
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(24));
  await guardar({ pkce: { state, verifier, redirectUri, creadoAt: new Date().toISOString() } }, por);
  const qs = new URLSearchParams({
    client_id: d.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid profile email',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return { url: `${hostLogin()}/authorize?${qs.toString()}`, redirectUri };
}

function decodificarJwt(token: string): Record<string, unknown> | null {
  const partes = token.split('.');
  if (partes.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(partes[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Paso 3: Rappi volvió al callback con el código. Lo canjea y guarda el id_token. */
export async function completarLoginPartners(args: { code?: string; state?: string; error?: string; errorDescription?: string }) {
  if (args.error) throw new Error(`Rappi no completó el login: ${args.errorDescription || args.error}`);
  const d = await leer();
  const p = d.pkce;
  if (!p || !args.state || args.state !== p.state) {
    throw new Error('Este login no lo inició el sistema o ya se usó. Volvé a tocar "Conectar cuenta del comercio" en el panel.');
  }
  if (Date.now() - new Date(p.creadoAt).getTime() > VIGENCIA_LOGIN_MS) {
    throw new Error('El login tardó demasiado y venció. Volvé a tocar "Conectar cuenta del comercio" en el panel.');
  }
  if (!args.code) throw new Error('Rappi volvió sin código de autorización.');
  if (!d.clientId) throw new Error('Falta el Client ID de Self Onboarding.');

  const res = await fetch(`${hostLogin()}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: args.code,
      client_id: d.clientId,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const texto = await res.text();
  let body: { id_token?: string; error?: string; error_description?: string } = {};
  try {
    body = JSON.parse(texto) as typeof body;
  } catch {
    /* no JSON */
  }
  // El código PKCE sirve una sola vez: se descarta pase lo que pase.
  await guardar({ pkce: null });
  if (!res.ok || !body.id_token) {
    throw new Error(
      `Rappi no entregó el token del comercio (${res.status}${body.error ? `: ${body.error_description || body.error}` : ''}). ` +
        'Si dice "Callback URL mismatch", la dirección registrada en Rappi no es exactamente la que muestra el panel.',
    );
  }
  const claims = decodificarJwt(body.id_token);
  const exp = typeof claims?.exp === 'number' ? new Date(claims.exp * 1000).toISOString() : null;
  const email = typeof claims?.email === 'string' ? claims.email : null;
  await guardar({ idToken: body.id_token, expiraAt: exp, email, conectadoAt: new Date().toISOString() });
  return { email, expiraAt: exp };
}

/** El id_token vigente del comercio, o null. */
export async function tokenComercio(): Promise<string | null> {
  const d = await leer();
  if (!d.idToken) return null;
  if (d.expiraAt && new Date(d.expiraAt).getTime() <= Date.now()) return null;
  return d.idToken;
}
