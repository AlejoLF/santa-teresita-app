/**
 * ASISTENTE — el chat interno del programa para los pedidos y las dudas de la
 * encargada (la pestaña "Asistente" del admin).
 *
 * Es OTRA ENTRADA al mismo circuito que el bot de Telegram (ver
 * workflows/pedidos-encargada.md y workflows/dudas-encargada.md): todo termina
 * en un issue del repo PRIVADO `santa-teresita-pedidos`, con el mismo formato
 * que arma n8n (`tools/n8n/pedidos/entrantes.js`), y lo contesta la misma tarea
 * programada de Claude Code. Por eso da igual por dónde mande ella: lo que
 * manda por Telegram aparece acá y viceversa. No hay tabla propia en la base:
 * la fuente de verdad son los issues (cero migraciones, cero desfasaje entre
 * los dos canales).
 *
 * Diferencias con el bot de Telegram:
 *  - No hay lista blanca: entra con su PIN de ADMIN.
 *  - Las respuestas no se "mandan": la pantalla lee los comentarios
 *    `<!-- para-encargada -->` del issue cuando ella la abre.
 *  - El disparo de la tarea (API trigger) lo hace este proceso, con la misma
 *    espera desde el último mensaje (60 s pedidos, 20 s dudas). Vive en memoria:
 *    si el API se reinicia en el medio, la pasada por horario lo levanta.
 *
 * DÓNDE CORRE: en el API de la NUBE (Railway). Las cajas le hablan directo
 * (NEXT_PUBLIC_ASISTENTE_API_URL en la web) porque el API local de cada caja no
 * tiene ni debe tener estas claves. La sesión de la caja vale en Railway porque
 * los dos validan contra la misma base (Supabase).
 *
 * CONFIG (Railway, SIN validación en config.ts a propósito, como RAPPI_*: una
 * clave mal cargada no puede impedir que el API arranque; la pantalla dice qué
 * falta):
 *   PEDIDOS_GITHUB_TOKEN       fine-grained, sólo el repo de pedidos, Issues + Contents RW
 *   PEDIDOS_REPO               (default AlejoLF/santa-teresita-pedidos)
 *   OPENAI_API_KEY             Whisper, para los audios
 *   PEDIDOS_CLAUDE_FIRE_URL / PEDIDOS_CLAUDE_TOKEN   API trigger de la tarea de pedidos
 *   PEDIDOS_DUDAS_FIRE_URL  / PEDIDOS_DUDAS_TOKEN    API trigger de la tarea de dudas
 */

export type Canal = 'pedido' | 'duda';

const env = (k: string) => String(process.env[k] ?? '').trim();

// Sólo para pruebas contra un servidor falso. En Railway no se setean.
const GH_BASE = () => env('ASISTENTE_GITHUB_BASE') || 'https://api.github.com';
const OPENAI_BASE = () => env('ASISTENTE_OPENAI_BASE') || 'https://api.openai.com';

const FIRE_RE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;

export function getAsistenteConfig() {
  const fire = (url: string, token: string) => {
    if (!url && !token) return { ok: false, motivo: 'sin configurar (se contesta en la pasada por horario)' };
    if (!url || !token) return { ok: false, motivo: 'falta la URL o el token del API trigger' };
    if (!FIRE_RE.test(url) && !env('ASISTENTE_GITHUB_BASE')) return { ok: false, motivo: 'la URL del API trigger no tiene la forma esperada' };
    return { ok: true, motivo: null as string | null };
  };
  const ghToken = env('PEDIDOS_GITHUB_TOKEN');
  const faltan: string[] = [];
  if (!ghToken) faltan.push('PEDIDOS_GITHUB_TOKEN');
  return {
    configurado: faltan.length === 0,
    faltan,
    repo: env('PEDIDOS_REPO') || 'AlejoLF/santa-teresita-pedidos',
    ghToken,
    openaiKey: env('OPENAI_API_KEY'),
    audio: !!env('OPENAI_API_KEY'),
    disparo: {
      pedido: { url: env('PEDIDOS_CLAUDE_FIRE_URL'), token: env('PEDIDOS_CLAUDE_TOKEN'), ...fire(env('PEDIDOS_CLAUDE_FIRE_URL'), env('PEDIDOS_CLAUDE_TOKEN')) },
      duda: { url: env('PEDIDOS_DUDAS_FIRE_URL'), token: env('PEDIDOS_DUDAS_TOKEN'), ...fire(env('PEDIDOS_DUDAS_FIRE_URL'), env('PEDIDOS_DUDAS_TOKEN')) },
    },
  };
}

export class AsistenteError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

// ── GitHub ────────────────────────────────────────────────────────────────

async function gh<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const cfg = getAsistenteConfig();
  if (!cfg.ghToken) throw new AsistenteError(503, 'El asistente no está configurado en el servidor (falta PEDIDOS_GITHUB_TOKEN).');
  const res = await fetch(`${GH_BASE()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'sta-asistente',
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new AsistenteError(502, `GitHub rechazó el token del asistente (HTTP ${res.status}). Revisá PEDIDOS_GITHUB_TOKEN.`);
    }
    if (res.status === 404) throw new AsistenteError(404, 'No existe (o el token no ve el repo de pedidos).');
    throw new AsistenteError(502, `GitHub respondió ${res.status}: ${txt.slice(0, 200)}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

interface GhLabel { name: string }
interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: (GhLabel | string)[];
  created_at: string;
  updated_at: string;
  comments: number;
  pull_request?: unknown;
}
interface GhComment { id: number; body: string | null; created_at: string; updated_at: string }

const nombres = (labels: GhIssue['labels']) => labels.map((l) => (typeof l === 'string' ? l : l.name));
export const canalDe = (labels: GhIssue['labels']): Canal => (nombres(labels).includes('duda') ? 'duda' : 'pedido');

export const ETIQUETAS: Record<Canal, string[]> = { pedido: ['nuevo'], duda: ['duda', 'por-responder'] };
export const PENDIENTE: Record<Canal, string> = { pedido: 'nuevo', duda: 'por-responder' };

// ── Parseo de un issue a "mensajes de chat" ──────────────────────────────
//
// El formato lo arma n8n (y este servicio, igual):
//   cuerpo:      <!-- pedido: {...} -->\n**De:** Ana · 28/12/2026, 17:02:40\n\n<bloque>
//   ella suma:   **Ana** · 28/12/2026, 17:05:00\n\n<bloque>
//   respuesta:   <!-- para-encargada -->\n<texto>\n\n---\n_Generated by [Claude Code](…)_
//   el resto (comentarios internos, <!-- para-alejo -->) NO se muestra.
// <bloque>:
//   🎙️ **Audio** (transcripción automática, puede tener errores):\n\n> texto
//   💬 **Texto:**\n\n> texto
//   🖼️ **Captura** (`adjuntos/AAAA-MM/x.jpg`):\n\n![captura](url)\n\n> pie

export interface Mensaje {
  id: string;
  de: 'ella' | 'asistente';
  autor: string;
  fecha: string;
  tipo: 'texto' | 'audio' | 'captura';
  texto: string;
  /** Ruta de la captura en el repo privado (se baja por /asistente/adjunto). */
  adjunto: string | null;
}

export function sinFirma(t: string): string {
  return String(t)
    .replace(/\n*-{3,}\s*\n+\s*_?\s*Generated (by|with) \[?Claude Code\]?[^\n]*\s*$/i, '')
    .replace(/\n*🤖\s*Generated with \[?Claude Code\]?[^\n]*\s*$/i, '')
    .trim();
}

function citado(bloque: string): string {
  return bloque
    .split('\n')
    .filter((l) => l.startsWith('>'))
    .map((l) => l.replace(/^>\s?/, ''))
    .join('\n')
    .trim();
}

function parsearBloque(bloque: string): Pick<Mensaje, 'tipo' | 'texto' | 'adjunto'> {
  const b = bloque.trim();
  if (b.startsWith('🎙️')) return { tipo: 'audio', texto: citado(b), adjunto: null };
  if (b.startsWith('🖼️')) {
    const ruta = b.match(/`(adjuntos\/[^`]+)`/)?.[1] ?? null;
    return { tipo: 'captura', texto: citado(b), adjunto: ruta };
  }
  if (b.startsWith('💬')) return { tipo: 'texto', texto: citado(b), adjunto: null };
  return { tipo: 'texto', texto: b, adjunto: null };
}

/** "28/12/2026, 17:02:40" (hora AR) → ISO. Si no se entiende, la fecha de GitHub. */
function fechaDe(txt: string | undefined, fallback: string): string {
  const m = txt?.match(/(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return fallback;
  const [, d, mo, y, h, mi, s] = m;
  const iso = `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}T${h!.padStart(2, '0')}:${mi}:${s ?? '00'}-03:00`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
}

export function mensajeDelCuerpo(issue: Pick<GhIssue, 'number' | 'body' | 'created_at'>): Mensaje {
  const body = String(issue.body ?? '');
  const sinMeta = body.replace(/^\s*<!--\s*pedido:.*?-->\s*/s, '');
  const cab = sinMeta.match(/^\*\*De:\*\*\s*(.+?)\s*·\s*([^\n]+)\n+/);
  const resto = cab ? sinMeta.slice(cab[0].length) : sinMeta;
  return {
    id: `issue-${issue.number}`,
    de: 'ella',
    autor: cab?.[1] ?? 'Encargada',
    fecha: fechaDe(cab?.[2], issue.created_at),
    ...parsearBloque(resto),
  };
}

export function mensajeDeComentario(c: GhComment): Mensaje | null {
  const body = String(c.body ?? '');
  const resp = body.match(/^\s*<!--\s*para-encargada\s*-->\s*/);
  if (resp) {
    const texto = sinFirma(body.slice(resp[0].length));
    if (!texto) return null;
    return { id: `c-${c.id}`, de: 'asistente', autor: 'Asistente', fecha: c.created_at, tipo: 'texto', texto, adjunto: null };
  }
  // Lo que ella suma (desde Telegram o desde acá): "**Nombre** · fecha\n\n<bloque>"
  const cab = body.match(/^\*\*([^*\n]+)\*\*\s*·\s*([^\n]+)\n+/);
  if (cab && /^(🎙️|💬|🖼️)/.test(body.slice(cab[0].length).trim())) {
    return { id: `c-${c.id}`, de: 'ella', autor: cab[1]!, fecha: fechaDe(cab[2], c.created_at), ...parsearBloque(body.slice(cab[0].length)) };
  }
  return null;   // comentario interno o aviso para Alejo: no es parte del chat
}

/** "Esperando" = todavía nadie le contestó lo último que mandó. */
export function estadoDelHilo(issue: Pick<GhIssue, 'state' | 'labels'>, mensajes: Mensaje[]): {
  pendiente: boolean;
  esperandole: boolean;
  color: 'verde' | 'amarillo' | 'rojo' | null;
} {
  const ls = nombres(issue.labels);
  const canal = canalDe(issue.labels);
  const color = (['rojo', 'amarillo', 'verde'] as const).find((c) => ls.includes(c)) ?? null;
  const ultimo = mensajes.at(-1);
  return {
    pendiente: issue.state === 'open' && ls.includes(PENDIENTE[canal]),
    // El asistente le hizo una pregunta y espera que ella conteste.
    esperandole: ls.includes('esperando-encargada') && ultimo?.de === 'asistente',
    color,
  };
}

// ── Lecturas ─────────────────────────────────────────────────────────────

export interface ResumenHilo {
  numero: number;
  canal: Canal;
  titulo: string;
  abierto: boolean;
  actualizado: string;
  pendiente: boolean;
  color: 'verde' | 'amarillo' | 'rojo' | null;
}

export async function listarHilos(canal: Canal): Promise<ResumenHilo[]> {
  const repo = getAsistenteConfig().repo;
  // Los de los últimos 60 días, abiertos o cerrados, lo último arriba.
  const desde = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const issues = await gh<GhIssue[]>(
    'GET',
    `/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=100&since=${encodeURIComponent(desde)}` +
      (canal === 'duda' ? '&labels=duda' : ''),
  );
  return issues
    .filter((i) => !i.pull_request && canalDe(i.labels) === canal)
    .map((i) => {
      const ls = nombres(i.labels);
      return {
        numero: i.number,
        canal,
        titulo: i.title.replace(/^❓\s*/, ''),
        abierto: i.state === 'open',
        actualizado: i.updated_at,
        pendiente: i.state === 'open' && ls.includes(PENDIENTE[canal]),
        color: (['rojo', 'amarillo', 'verde'] as const).find((c) => ls.includes(c)) ?? null,
      };
    });
}

export async function leerHilo(numero: number) {
  const repo = getAsistenteConfig().repo;
  const issue = await gh<GhIssue>('GET', `/repos/${repo}/issues/${numero}`);
  if (issue.pull_request) throw new AsistenteError(404, 'No existe.');
  const comentarios: GhComment[] = [];
  for (let page = 1; page <= 5; page++) {
    const lote = await gh<GhComment[]>('GET', `/repos/${repo}/issues/${numero}/comments?per_page=100&page=${page}`);
    comentarios.push(...lote);
    if (lote.length < 100) break;
  }
  const mensajes = [mensajeDelCuerpo(issue), ...comentarios.map(mensajeDeComentario).filter((m): m is Mensaje => !!m)];
  return {
    numero: issue.number,
    canal: canalDe(issue.labels),
    titulo: issue.title.replace(/^❓\s*/, ''),
    abierto: issue.state === 'open',
    ...estadoDelHilo(issue, mensajes),
    mensajes,
  };
}

/** Los bytes de una captura del repo privado (la pantalla no tiene el token). */
export async function bajarAdjunto(ruta: string): Promise<{ bin: Buffer; tipo: string }> {
  if (!/^adjuntos\/[\w.\-/]+$/.test(ruta) || ruta.includes('..')) throw new AsistenteError(400, 'Ruta inválida.');
  const repo = getAsistenteConfig().repo;
  const r = await gh<{ content?: string; encoding?: string; download_url?: string }>('GET', `/repos/${repo}/contents/${ruta}`);
  if (r.content && r.encoding === 'base64') {
    return { bin: Buffer.from(r.content, 'base64'), tipo: ruta.endsWith('.png') ? 'image/png' : 'image/jpeg' };
  }
  throw new AsistenteError(502, 'GitHub no devolvió el archivo.');
}

// ── Escrituras ───────────────────────────────────────────────────────────

export interface Entrada {
  texto?: string;
  /** Audio grabado en la pantalla, en base64. */
  audio?: { base64: string; mime: string };
  /** Captura (ya achicada en el navegador), en base64. */
  imagen?: { base64: string; mime: string };
}

const ahoraAR = () =>
  new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false });

async function transcribir(base64: string, mime: string): Promise<string> {
  const key = getAsistenteConfig().openaiKey;
  if (!key) throw new AsistenteError(503, 'Los audios no están habilitados (falta OPENAI_API_KEY en el servidor). Escribilo.');
  const ext = /webm/.test(mime) ? 'webm' : /mp4|m4a|aac/.test(mime) ? 'mp4' : /ogg|opus/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'webm';
  const form = new FormData();
  form.append('model', 'whisper-1');
  form.append('language', 'es');
  // Mismo vocabulario que el bot de Telegram (entrantes.js).
  form.append(
    'prompt',
    'Encargada de Santa Teresita Pastas, una fábrica de pastas de La Plata. Habla del programa ' +
      'del local: caja, cierre de caja, comandas, comandera, ticket, encargos, seña, señado, ' +
      'RAPPI, Pedidos Ya, Mercado Pago, proveedores, facturas, sorrentinos, ravioles, ñoquis.',
  );
  form.append('file', new Blob([Buffer.from(base64, 'base64')], { type: mime || 'audio/webm' }), `audio.${ext}`);
  const res = await fetch(`${OPENAI_BASE()}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  const j = (await res.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
  if (!res.ok) throw new AsistenteError(502, `No pude pasar el audio a texto (OpenAI ${res.status}: ${j.error?.message ?? 'sin detalle'}).`);
  const texto = String(j.text ?? '').trim();
  if (!texto) throw new AsistenteError(422, 'El audio llegó vacío. ¿Lo grabás de nuevo?');
  return texto;
}

async function subirCaptura(base64: string, mime: string): Promise<{ ruta: string; url: string }> {
  const repo = getAsistenteConfig().repo;
  const mes = new Date().toISOString().slice(0, 7);
  const ext = /png/.test(mime) ? 'png' : 'jpg';
  const ruta = `adjuntos/${mes}/app-${Date.now()}.${ext}`;
  const r = await gh<{ content?: { html_url?: string } }>('PUT', `/repos/${repo}/contents/${ruta}`, {
    message: 'captura (desde el programa)',
    content: base64,
  });
  return { ruta, url: r?.content?.html_url ? `${r.content.html_url}?raw=true` : ruta };
}

/** Arma el bloque del mensaje con el MISMO formato que n8n. */
async function armarBloque(e: Entrada): Promise<{ bloque: string; resumen: string; tipo: Mensaje['tipo']; texto: string }> {
  const texto = String(e.texto ?? '').trim();
  const cita = (t: string) => '> ' + t.replace(/\n/g, '\n> ');
  if (e.audio?.base64) {
    const t = await transcribir(e.audio.base64, e.audio.mime);
    return {
      bloque: '🎙️ **Audio** (transcripción automática, puede tener errores):\n\n' + cita(t) + (texto ? '\n\n💬 ' + texto : ''),
      resumen: t,
      tipo: 'audio',
      texto: t,
    };
  }
  if (e.imagen?.base64) {
    const c = await subirCaptura(e.imagen.base64, e.imagen.mime);
    return {
      bloque: `🖼️ **Captura** (\`${c.ruta}\`):\n\n![captura](${c.url})` + (texto ? '\n\n' + cita(texto) : ''),
      resumen: texto || 'Captura de pantalla',
      tipo: 'captura',
      texto,
    };
  }
  if (!texto) throw new AsistenteError(400, 'El mensaje está vacío.');
  return { bloque: '💬 **Texto:**\n\n' + cita(texto), resumen: texto, tipo: 'texto', texto };
}

export async function crearHilo(canal: Canal, quien: { id: string; nombre: string }, e: Entrada) {
  const repo = getAsistenteConfig().repo;
  const { bloque, resumen, tipo, texto } = await armarBloque(e);
  const base = resumen.replace(/\s+/g, ' ');
  const titulo = (canal === 'duda' ? '❓ ' : '') + base.slice(0, 80) + (base.length > 80 ? '…' : '');
  // chatId null: no vino de Telegram, así que "Respuestas salientes" de n8n no
  // le manda nada (la respuesta la ve en la pantalla). `origen` para el SOP.
  const meta = { chatId: null, fromId: `app:${quien.id}`, quien: quien.nombre, origen: 'programa', canal };
  const issue = await gh<GhIssue>('POST', `/repos/${repo}/issues`, {
    title: titulo,
    body: `<!-- pedido: ${JSON.stringify(meta)} -->\n**De:** ${quien.nombre} · ${ahoraAR()}\n\n${bloque}`,
    labels: ETIQUETAS[canal],
  });
  programarDisparo(canal, issue.number);
  return { numero: issue.number, canal, tipo, texto };
}

export async function sumarAlHilo(numero: number, quien: { nombre: string }, e: Entrada) {
  const repo = getAsistenteConfig().repo;
  const issue = await gh<GhIssue>('GET', `/repos/${repo}/issues/${numero}`);
  if (issue.pull_request) throw new AsistenteError(404, 'No existe.');
  const canal = canalDe(issue.labels);
  const { bloque, tipo, texto } = await armarBloque(e);
  await gh('POST', `/repos/${repo}/issues/${numero}/comments`, { body: `**${quien.nombre}** · ${ahoraAR()}\n\n${bloque}` });
  // Vuelve a quedar pendiente (es información nueva) y si estaba cerrado se reabre.
  await gh('POST', `/repos/${repo}/issues/${numero}/labels`, { labels: [PENDIENTE[canal]] });
  if (issue.state !== 'open') await gh('PATCH', `/repos/${repo}/issues/${numero}`, { state: 'open' });
  programarDisparo(canal, numero);
  return { numero, canal, tipo, texto };
}

// ── Disparo de la tarea programada (con espera desde el último mensaje) ──

// Los mismos nombres que en n8n (pedidos.env), por si se quiere ajustar.
const esperaMs = (canal: Canal) =>
  1000 * (Number(env(canal === 'duda' ? 'PEDIDOS_DUDAS_ESPERA_SEG' : 'PEDIDOS_ESPERA_SEG')) || (canal === 'duda' ? 20 : 60));
const colas: Record<Canal, { issues: Set<number>; timer: NodeJS.Timeout | null; intentos: number }> = {
  pedido: { issues: new Set(), timer: null, intentos: 0 },
  duda: { issues: new Set(), timer: null, intentos: 0 },
};

function programarDisparo(canal: Canal, numero: number) {
  const c = colas[canal];
  c.issues.add(numero);
  if (c.timer) clearTimeout(c.timer);
  c.timer = setTimeout(() => void disparar(canal), esperaMs(canal));
  c.timer.unref?.();
}

async function disparar(canal: Canal) {
  const c = colas[canal];
  c.timer = null;
  const d = getAsistenteConfig().disparo[canal];
  if (!d.ok || c.issues.size === 0) {
    c.issues.clear();   // sin API trigger: queda la pasada por horario
    return;
  }
  const lista = [...c.issues];
  try {
    const res = await fetch(d.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${d.token}`,
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: (canal === 'duda' ? 'Dudas con novedades: ' : 'Pedidos con novedades: ') + lista.map((n) => '#' + n).join(', '),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const n of lista) c.issues.delete(n);
    c.intentos = 0;
  } catch (e) {
    // Reintento con espera creciente (429 = tope de disparos por hora). Después
    // de 5 se abandona: la pasada por horario lo levanta igual.
    c.intentos++;
    console.warn(`[asistente] no pude disparar la tarea de ${canal} (${(e as Error).message}); intento ${c.intentos}`);
    if (c.intentos < 5) {
      c.timer = setTimeout(() => void disparar(canal), 60_000 * c.intentos);
      c.timer.unref?.();
    } else {
      c.issues.clear();
      c.intentos = 0;
    }
  }
}
