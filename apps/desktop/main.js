/**
 * Santa Teresita — Desktop App
 * Orquesta todo el stack local: Postgres embebido + API Fastify + Next.js standalone.
 * El usuario solo ve una ventana — el WebView apunta a 127.0.0.1:3000.
 */

// IMPORTANTE: si ELECTRON_RUN_AS_NODE=1 está seteado, Electron corre como Node puro
// y require('electron') devuelve un string (path al binario), no la API.
// El proceso main NO debe tener esa env. Los child processes (API/Next) SÍ.
if (process.env.ELECTRON_RUN_AS_NODE === '1') {
  delete process.env.ELECTRON_RUN_AS_NODE;
}
const { app, BrowserWindow, Menu, shell, dialog, screen, ipcMain, session } = require('electron');

// Nombre de la app (controla %APPDATA%/<name>/) — antes de cualquier otra cosa
app.setName('Santa Teresita');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const net = require('net');
const { autoUpdater } = require('electron-updater');

// ═══ Configuración ═══════════════════════════════════════════════════════
//
// Cloud-first desde la v2.x: la app NO corre Postgres local. La API se
// conecta directo a Supabase con la URL del cloud-config.json. Todo el
// código de embedded-postgres + pg.Client fue removido en alpha.18
// (ahorra ~107MB del bundle y elimina ~270 líneas de código muerto).

const APP_NAME = 'SantaTeresita';
const API_PORT = 3001;
const WEB_PORT = 3000;

// Directorio de recursos: en dev → ./resources, packageado → process.resourcesPath/app/resources
function isDev() {
  return !app.isPackaged;
}

function resourcesDir() {
  if (isDev()) return path.join(__dirname, 'resources');
  return path.join(process.resourcesPath, 'resources');
}

// Directorio de datos persistente: %APPDATA%/SantaTeresita
function dataDir() {
  return path.join(app.getPath('userData'), 'data');
}

function logsDir() {
  return path.join(dataDir(), 'logs');
}

function logFile() {
  return path.join(logsDir(), `app-${new Date().toISOString().slice(0, 10)}.log`);
}

/**
 * Devuelve el secret pedido (AUTH_SECRET / AUDIT_HASH_SALT). Lo genera
 * aleatoriamente al primer arranque y lo persiste en `userData/secrets.json`,
 * para que cada instalación tenga sus propios secrets — los del .exe no son
 * extraíbles (a diferencia de strings hardcodeadas).
 *
 * Si el archivo de secrets no es legible/escribible, fallback a un derivado
 * del nombre del usuario + machineId para no bloquear el arranque, pero loggea
 * un warning. NO usamos un default hardcodeado porque sería un downgrade.
 */
function getOrCreateSecret(name) {
  const secretsPath = path.join(app.getPath('userData'), 'secrets.json');
  let store = {};
  try {
    if (fs.existsSync(secretsPath)) {
      store = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    }
  } catch (e) {
    log(`secrets.json no se pudo leer: ${e?.message || e}`);
    store = {};
  }
  if (typeof store[name] === 'string' && store[name].length >= 32) {
    return store[name];
  }
  // Generar nuevo secret
  const secret = crypto.randomBytes(32).toString('hex');
  store[name] = secret;
  try {
    fs.mkdirSync(path.dirname(secretsPath), { recursive: true });
    fs.writeFileSync(secretsPath, JSON.stringify(store, null, 2), { mode: 0o600 });
    log(`secret "${name}" generado y persistido en secrets.json`);
  } catch (e) {
    log(`WARNING: no se pudo persistir secret "${name}": ${e?.message || e}. Continuamos en memoria.`);
  }
  return secret;
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(logsDir(), { recursive: true });
    fs.appendFileSync(logFile(), line + '\n');
  } catch {
    /* ignore */
  }
}

// ═══ Estado global ═══════════════════════════════════════════════════════

let mainWindow = null;
let splashWindow = null;
let apiProcess = null;
let webProcess = null;
let agentProcess = null;
let shuttingDown = false;

// ═══ Splash window ════════════════════════════════════════════════════════

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 480,
    height: 320,
    frame: false,
    transparent: false,
    resizable: false,
    alwaysOnTop: true,
    backgroundColor: '#FAF8F3',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  splashWindow.center();
}

function setSplashStatus(text) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents
      .executeJavaScript(`document.getElementById('status').textContent = ${JSON.stringify(text)};`)
      .catch(() => {});
  }
}

// ═══ Postgres local ═════════════════════════════════════════════════════
//
// Removido en alpha.18: la app es cloud-first contra Supabase. El bloque
// anterior (startPostgres, applySchema, runSeed, upgradeSchema, etc.) era
// código muerto que arrastraba @embedded-postgres (107 MB en el bundle).
// Si en algún momento se reactiva el modo local-only, ver el commit que
// hizo la limpieza.


/**
 * Lee la URL de la cloud DB en orden de precedencia:
 *
 *   1. ENV var `SUPABASE_DB_URL` (override para dev / CI)
 *   2. `userData/config.json` → `cloudDbUrl` (configurable desde la UI admin)
 *   3. Bundle compilado: `resources/cloud-config.json` → `cloudDbUrl`
 *      (default que ship con el .exe)
 *   4. null (la app va a fallar al boot con mensaje claro)
 *
 * Por qué este orden: queremos que el .exe pueda venir con un default
 * (apuntando a la Supabase de Santa Teresita) pero permitir override
 * para testing / dev / staging sin recompilar.
 *
 * Si la URL es del pooler de Supabase, automáticamente le agregamos los
 * flags `?pgbouncer=true&connection_limit=1` que necesita Prisma para
 * funcionar bien en transaction-mode pooling. Si ya los tiene, no los
 * duplicamos.
 */
/**
 * Lee la URL del web remoto (Vercel) en orden de precedencia:
 *
 *   1. ENV var `STA_WEB_REMOTE_URL` (override para dev / staging)
 *   2. `userData/config.json` → `webRemoteUrl`
 *   3. Bundle compilado: `resources/cloud-config.json` → `webRemoteUrl`
 *   4. Default hardcodeado: 'https://sta-desktop.vercel.app'
 *   5. Para forzar el modo "local-only" (cargar el web bundleado en vez
 *      del remoto), poner `webRemoteUrl: ""` (string vacío) en config.json.
 *      Útil si Vercel está permanentemente caído o para auditorías
 *      offline-only.
 */
function leerWebRemoteUrl() {
  const DEFAULT_URL = 'https://sta-desktop.vercel.app';

  if (typeof process.env.STA_WEB_REMOTE_URL === 'string') {
    return process.env.STA_WEB_REMOTE_URL || null; // string vacío → null = local
  }

  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(userConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
      if (typeof cfg.webRemoteUrl === 'string') {
        return cfg.webRemoteUrl || null;
      }
    } catch (e) {
      log('Error leyendo webRemoteUrl de config.json: ' + (e?.message ?? e));
    }
  }

  const bundleConfigPath = path.join(resourcesDir(), 'cloud-config.json');
  if (fs.existsSync(bundleConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bundleConfigPath, 'utf8'));
      if (typeof cfg.webRemoteUrl === 'string') {
        return cfg.webRemoteUrl || null;
      }
    } catch (e) {
      /* ignore */
    }
  }

  return DEFAULT_URL;
}

function leerCloudDbUrl() {
  let raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    const userConfigPath = path.join(app.getPath('userData'), 'config.json');
    if (fs.existsSync(userConfigPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
        if (typeof cfg.cloudDbUrl === 'string' && cfg.cloudDbUrl) raw = cfg.cloudDbUrl;
      } catch (e) {
        log('Error leyendo config.json: ' + (e?.message ?? e));
      }
    }
  }
  if (!raw) {
    const bundleConfigPath = path.join(resourcesDir(), 'cloud-config.json');
    if (fs.existsSync(bundleConfigPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(bundleConfigPath, 'utf8'));
        if (typeof cfg.cloudDbUrl === 'string' && cfg.cloudDbUrl) raw = cfg.cloudDbUrl;
      } catch (e) {
        log('Error leyendo cloud-config.json bundle: ' + (e?.message ?? e));
      }
    }
  }
  if (!raw) return null;

  // Agregar flags de pgbouncer si la URL es del pooler de Supabase y no
  // los trae ya. Esto hace que Prisma desactive prepared statements y
  // limite conexiones — necesario en transaction-mode pooling.
  const hasFlags = raw.includes('pgbouncer=') || raw.includes('connection_limit=');
  if (raw.includes('.pooler.supabase.com') && !hasFlags) {
    const sep = raw.includes('?') ? '&' : '?';
    raw = `${raw}${sep}pgbouncer=true&connection_limit=1`;
  }
  return raw;
}

/**
 * URL del Postgres del SERVER LOCAL LAN (mini PC). Orden:
 *   1. userData/config.json → `lanDbUrl`  (override por-máquina).
 *   2. Bundle resources/cloud-config.json → `lanDbUrl`  (permite apuntar TODAS
 *      las cajas al server LAN vía un UPDATE del .exe, sin tocar cada máquina).
 * Si está presente, la caja opera contra el LAN (rápido) y cae a Supabase
 * (cloudDbUrl) read-only + outbox si el LAN no responde. Si NO está,
 * comportamiento legacy: un solo DATABASE_URL = Supabase. Ver SERVIDOR-LOCAL.md §4.
 */
function leerLanDbUrl() {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(userConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
      if (typeof cfg.lanDbUrl === 'string' && cfg.lanDbUrl) return cfg.lanDbUrl;
    } catch (e) {
      log('Error leyendo lanDbUrl de config.json: ' + (e?.message ?? e));
    }
  }
  const bundleConfigPath = path.join(resourcesDir(), 'cloud-config.json');
  if (fs.existsSync(bundleConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bundleConfigPath, 'utf8'));
      if (typeof cfg.lanDbUrl === 'string' && cfg.lanDbUrl) return cfg.lanDbUrl;
    } catch (e) {
      log('Error leyendo lanDbUrl de cloud-config.json: ' + (e?.message ?? e));
    }
  }
  return null;
}

/**
 * URL de origen del ESPEJO de solo lectura (nube → local). Solo aplica en la
 * máquina del dueño que corre contra una DB local pero quiere ver producción.
 * Se activa con `mirrorFromCloud: true` en userData/config.json. El origen es
 * `mirrorSourceUrl` (si está) o la Supabase del bundle (cloud-config.json).
 * En las cajas reales no se setea `mirrorFromCloud` → no hay espejo.
 */
function leerMirrorSourceUrl() {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  let cfg = {};
  if (fs.existsSync(userConfigPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
    } catch {
      return null;
    }
  }
  if (cfg.mirrorFromCloud !== true) return null;
  // Origen explícito, o la Supabase real del bundle.
  if (typeof cfg.mirrorSourceUrl === 'string' && cfg.mirrorSourceUrl) {
    return aplicarFlagsPooler(cfg.mirrorSourceUrl);
  }
  const bundleConfigPath = path.join(resourcesDir(), 'cloud-config.json');
  if (fs.existsSync(bundleConfigPath)) {
    try {
      const bundle = JSON.parse(fs.readFileSync(bundleConfigPath, 'utf8'));
      if (typeof bundle.cloudDbUrl === 'string' && bundle.cloudDbUrl) {
        return aplicarFlagsPooler(bundle.cloudDbUrl);
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Token de ingesta de ÓRDENES de canal (integradores RAPPI/PYA/MELI →
 * POST /channel/orders). Si está presente, habilita el endpoint en la API
 * embebida. Orden:
 *   1. process.env.CHANNEL_INGEST_TOKEN (dev/test).
 *   2. userData/config.json → `channelIngestToken` (SOLO la máquina designada
 *      a recibir órdenes de canal).
 * A propósito NO se lee del bundle cloud-config.json: así el token NO viaja en
 * el instalador a TODAS las cajas. Una caja sin token deja el endpoint en 503
 * (correcto: en producción el integrador le pega a la API cloud, no al .exe).
 */
function leerChannelIngestToken() {
  if (typeof process.env.CHANNEL_INGEST_TOKEN === 'string' && process.env.CHANNEL_INGEST_TOKEN) {
    return process.env.CHANNEL_INGEST_TOKEN;
  }
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(userConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
      if (typeof cfg.channelIngestToken === 'string' && cfg.channelIngestToken) {
        return cfg.channelIngestToken;
      }
    } catch (e) {
      log('Error leyendo channelIngestToken de config.json: ' + (e?.message ?? e));
    }
  }
  return null;
}

/** Agrega flags de pgbouncer si es el pooler de Supabase (idéntico a leerCloudDbUrl). */
function aplicarFlagsPooler(raw) {
  const hasFlags = raw.includes('pgbouncer=') || raw.includes('connection_limit=');
  if (raw.includes('.pooler.supabase.com') && !hasFlags) {
    const sep = raw.includes('?') ? '&' : '?';
    return `${raw}${sep}pgbouncer=true&connection_limit=1`;
  }
  return raw;
}

async function runSeed() {
  log('Ejecutando seed...');
  const seedPath = path.join(resourcesDir(), 'seed', 'seed.mjs');
  const apiNodeModules = path.join(resourcesDir(), 'api', 'node_modules');

  await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [seedPath], {
      env: {
        ...process.env,
        DATABASE_URL: dbUrl(),
        NODE_PATH: apiNodeModules,
        ELECTRON_RUN_AS_NODE: '1',
        TZ: 'America/Argentina/Buenos_Aires',
      },
      cwd: path.join(resourcesDir(), 'seed'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', (d) => log('[seed] ' + d.toString().trim()));
    proc.stderr.on('data', (d) => log('[seed:err] ' + d.toString().trim()));
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error('seed exit ' + code));
    });
  });
}

// ═══ API server ════════════════════════════════════════════════════════════

/**
 * Test rápido de TCP: ¿el server LAN responde en host:port? Resuelve true/false,
 * nunca rechaza. Se usa al boot para decidir local-first vs cloud-first.
 */
function tcpReachable(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    try { sock.connect(port, host); } catch { done(false); }
  });
}

/**
 * URL del **API** del servidor local (S1), ej. `http://192.168.1.10:3001`.
 * Mismo orden que `lanDbUrl`: userData/config.json primero, bundle después.
 *
 * Si está presente, la caja arranca en modo PROXY: no recibe credenciales de
 * base de datos y le reenvía todo a S1, que es el único que habla con Postgres
 * (pendiente de seguridad C4). Tiene PRIORIDAD sobre `lanDbUrl`: si están las
 * dos, gana ésta — la idea es migrar sin tener que borrar la vieja de golpe en
 * todas las cajas.
 */
function leerLanApiUrl() {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(userConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
      if (typeof cfg.lanApiUrl === 'string' && cfg.lanApiUrl) return cfg.lanApiUrl;
    } catch (e) {
      log('Error leyendo lanApiUrl de config.json: ' + (e?.message ?? e));
    }
  }
  const bundleConfigPath = path.join(resourcesDir(), 'cloud-config.json');
  if (fs.existsSync(bundleConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(bundleConfigPath, 'utf8'));
      if (typeof cfg.lanApiUrl === 'string' && cfg.lanApiUrl) return cfg.lanApiUrl;
    } catch (e) {
      log('Error leyendo lanApiUrl de cloud-config.json: ' + (e?.message ?? e));
    }
  }
  return null;
}

/** API de la nube (Railway) para lecturas cuando S1 no responde. */
function leerCloudApiUrl() {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  for (const p of [userConfigPath, path.join(resourcesDir(), 'cloud-config.json')]) {
    if (!fs.existsSync(p)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (typeof cfg.cloudApiUrl === 'string' && cfg.cloudApiUrl) return cfg.cloudApiUrl;
    } catch {
      /* siguiente */
    }
  }
  return null;
}

/**
 * Modo PROXY (C4): la caja NO tiene credenciales de base. Levanta `proxy.mjs`,
 * que reenvía a S1 y conserva el outbox local.
 *
 * A diferencia del modo con `lanDbUrl`, acá NO hay chequeo de alcanzabilidad al
 * arranque para caer a otra cosa: si S1 no responde, el proxy arranca igual en
 * DEGRADED (lecturas por la nube, escrituras al outbox) y se recupera solo
 * cuando S1 vuelve. Caer a "cloud-first" implicaría darle credenciales a la
 * caja, que es exactamente lo que este modo viene a eliminar.
 */
function startApiProxy(lanApiUrl) {
  setSplashStatus('Iniciando servidor de la app...');
  const proxyEntry = path.join(resourcesDir(), 'api', 'proxy.mjs');
  const cloudApiUrl = leerCloudApiUrl();
  log('Spawning API en modo PROXY (sin credenciales de DB): ' + proxyEntry);
  log(`  upstream: ${lanApiUrl}${cloudApiUrl ? ` | respaldo de lectura: ${cloudApiUrl}` : ' | sin respaldo de lectura'}`);

  apiProcess = spawn(process.execPath, [proxyEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      TZ: 'America/Argentina/Buenos_Aires',
      STA_UPSTREAM_URL: lanApiUrl,
      ...(cloudApiUrl ? { STA_CLOUD_API_URL: cloudApiUrl } : {}),
      API_PORT: String(API_PORT),
      OUTBOX_DB_PATH: path.join(dataDir(), 'outbox.sqlite'),
      STA_DESKTOP_VERSION: app.getVersion(),
      LOG_LEVEL: 'info',
    },
    cwd: path.join(resourcesDir(), 'api'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProcess.stdout.on('data', (d) => log('[api] ' + d.toString().trim()));
  apiProcess.stderr.on('data', (d) => log('[api:err] ' + d.toString().trim()));
  apiProcess.on('exit', (code) => {
    log('[api] exited code=' + code);
    if (!shuttingDown) gracefulShutdown('API crashed');
  });
}

async function startApi(cloudDbUrl) {
  // C4: si la caja está configurada para hablarle al API de S1, va por el
  // proxy y no ve una credencial de base en ningún momento.
  const lanApiUrl = leerLanApiUrl();
  if (lanApiUrl) {
    startApiProxy(lanApiUrl);
    return;
  }

  setSplashStatus('Iniciando servidor de la app...');
  const apiEntry = path.join(resourcesDir(), 'api', 'server.mjs');
  log('Spawning API: ' + apiEntry);

  // Failover Fase 1B + chequeo de ARRANQUE: si hay lanDbUrl pero el server LAN
  // NO responde al boot (la caja está en otra red, o el server está apagado),
  // caemos a cloud-first en vez de encolar ventas que nunca llegarían al LAN.
  // Si el LAN responde → local-first (rápido + failover read-only a Supabase).
  let lanDbUrl = leerLanDbUrl();
  if (lanDbUrl) {
    const m = lanDbUrl.match(/@([^:/]+):(\d+)/);
    const lanHost = m ? m[1] : null;
    const lanPort = m ? Number(m[2]) : 5432;
    const reachable = lanHost ? await tcpReachable(lanHost, lanPort, 3000) : false;
    if (!reachable) {
      log(`Server LAN (${lanHost}:${lanPort}) NO responde al arranque → cloud-first (failover de arranque)`);
      lanDbUrl = null;
    } else {
      log(`Server LAN (${lanHost}:${lanPort}) responde → local-first`);
    }
  }
  const dbUrlPrimaria = lanDbUrl ?? cloudDbUrl;
  if (lanDbUrl) {
    log('API → server LAN (DATABASE_URL=lan, failover a Supabase configurado)');
  } else {
    log('API → cloud DB (Supabase) — sin server LAN o LAN no alcanzable');
  }

  // Espejo de solo lectura: si está activado y la DB primaria es LOCAL
  // (no la propia Supabase), bajamos producción a local al arrancar.
  const mirrorSourceUrl = leerMirrorSourceUrl();
  const espejaActivo =
    mirrorSourceUrl && dbUrlPrimaria && dbUrlPrimaria !== mirrorSourceUrl;
  if (espejaActivo) {
    log('Espejo nube → local ACTIVO (baja lo último al arrancar)');
  }

  // Órdenes de canal (RAPPI/PYA/MELI): habilita POST /channel/orders si esta
  // máquina está designada a recibirlas (token en env o userData/config.json).
  const channelIngestToken = leerChannelIngestToken();
  if (channelIngestToken) {
    log('Ingesta de canal HABILITADA (CHANNEL_INGEST_TOKEN presente)');
  }

  apiProcess = spawn(process.execPath, [apiEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      ...(channelIngestToken ? { CHANNEL_INGEST_TOKEN: channelIngestToken } : {}),
      // Forzamos timezone Argentina para que `new Date()` y los buckets de KPIs
      // (inicio del día, agrupaciones por hora, "hoy/ayer") sean consistentes
      // independiente del locale regional de Windows. AR no observa DST desde
      // 2009, valor estable.
      TZ: 'America/Argentina/Buenos_Aires',
      // DATABASE_URL = LAN si está configurado (failover Fase 1B), sino
      // Supabase (legacy cloud-first). STA_FALLBACK_DB_URL solo se setea
      // cuando hay LAN → habilita el db-router (healthcheck + caer a
      // Supabase read-only). STA_ROLE=caja: nunca arranca el replicator.
      DATABASE_URL: dbUrlPrimaria,
      ...(lanDbUrl ? { STA_FALLBACK_DB_URL: cloudDbUrl } : {}),
      ...(espejaActivo ? { STA_MIRROR_SOURCE_URL: mirrorSourceUrl } : {}),
      STA_ROLE: 'caja',
      API_HOST: '127.0.0.1',
      API_PORT: String(API_PORT),
      // CORS: aceptamos el web local (loopback) + el dominio de Vercel
      // donde se hostea la UI. El plugin de cors además acepta wildcard
      // *.vercel.app para preview deploys. Configurable via env
      // STA_WEB_REMOTE_ORIGIN.
      API_CORS_ORIGINS: [
        `http://127.0.0.1:${WEB_PORT}`,
        `http://localhost:${WEB_PORT}`,
        process.env.STA_WEB_REMOTE_ORIGIN ?? 'https://sta-desktop.vercel.app',
      ].join(','),
      // Path del SQLite que persiste el outbox (writes pendientes cuando
      // cloud cae). Vive en data/ del usuario, sobrevive uninstall si
      // deleteAppDataOnUninstall=false.
      OUTBOX_DB_PATH: path.join(dataDir(), 'outbox.sqlite'),
      AUTH_SECRET: getOrCreateSecret('AUTH_SECRET'),
      AUDIT_HASH_SALT: getOrCreateSecret('AUDIT_HASH_SALT'),
      // Token compartido con el local-agent para que pueda autenticar
      // contra la API local sin tener una sesión de usuario.
      AGENT_API_TOKEN: getOrCreateSecret('AGENT_API_TOKEN'),
      // Pasamos la versión del .exe al API para que /health la exponga
      // al UI (Configuración → Acerca de). Sin esto el endpoint reportaba
      // "0.1.0" hardcodeado.
      STA_DESKTOP_VERSION: app.getVersion(),
      LOG_LEVEL: 'info',
    },
    cwd: path.join(resourcesDir(), 'api'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProcess.stdout.on('data', (d) => log('[api] ' + d.toString().trim()));
  apiProcess.stderr.on('data', (d) => log('[api:err] ' + d.toString().trim()));
  apiProcess.on('exit', (code) => {
    log('[api] exited code=' + code);
    if (!shuttingDown) gracefulShutdown('API crashed');
  });
}

// ═══ Web server (Next standalone) ══════════════════════════════════════════

function startWeb() {
  setSplashStatus('Iniciando interfaz web...');
  // Lanzamos Next vía su CLI bundleada: resources/web/node_modules/next/dist/bin/next
  const webDir = path.join(resourcesDir(), 'web');
  const nextBin = path.join(webDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  log('Spawning Next: ' + nextBin + ' start');

  webProcess = spawn(process.execPath, [nextBin, 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1',
      PORT: String(WEB_PORT),
      NEXT_PUBLIC_API_URL: `http://127.0.0.1:${API_PORT}`,
      NEXT_PUBLIC_DEMO_MODE: 'false',
    },
    cwd: webDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  webProcess.stdout.on('data', (d) => log('[web] ' + d.toString().trim()));
  webProcess.stderr.on('data', (d) => log('[web:err] ' + d.toString().trim()));
  webProcess.on('exit', (code) => {
    log('[web] exited code=' + code);
    if (!shuttingDown) gracefulShutdown('Web crashed');
  });
}

// ═══ Auto-update (electron-updater + GitHub Releases) ═══════════════════

function setupAutoUpdater() {
  if (!app.isPackaged) {
    log('autoUpdater: skip — modo dev');
    return;
  }

  // Logging del autoUpdater al mismo archivo que el resto. Reemplaza el
  // logger interno.
  autoUpdater.logger = {
    info: (m) => log('[autoUpdater] ' + m),
    warn: (m) => log('[autoUpdater:warn] ' + m),
    error: (m) => log('[autoUpdater:err] ' + m),
    debug: () => {},
  };

  // Silent install: aplicamos el update automáticamente sin pedir confirmación.
  // El dialog viejo aparecía detrás del splash/mainWindow (race condition:
  // showMessageBox sobre mainWindow no-visible quedaba tapado). El patrón
  // moderno (VS Code, Chrome, Slack) es: descarga en background → reinicio
  // automático con un aviso en el splash. Los datos viven en Supabase, así
  // que un reinicio no pierde nada del estado del cajero.
  autoUpdater.autoDownload = false; // disparamos manual en update-available
  autoUpdater.autoInstallOnAppQuit = true; // fallback si no podemos reiniciar ahora

  autoUpdater.on('update-available', (info) => {
    log(`[autoUpdater] update-available: ${info.version} — descargando en background`);
    autoUpdater.downloadUpdate().catch((e) => {
      log('[autoUpdater] downloadUpdate error: ' + (e?.message ?? e));
    });
  });
  autoUpdater.on('update-not-available', () => {
    log('[autoUpdater] sin updates pendientes');
  });
  autoUpdater.on('error', (err) => {
    log('[autoUpdater] error: ' + (err?.message ?? err));
  });
  autoUpdater.on('download-progress', (p) => {
    log(`[autoUpdater] descargando: ${p.percent.toFixed(0)}% (${(p.bytesPerSecond / 1024).toFixed(0)} KB/s)`);
  });
  autoUpdater.on('update-downloaded', (info) => {
    log(`[autoUpdater] update-downloaded: ${info.version} — reinicio automático en 3s`);
    // Si el splash sigue visible, mostramos el aviso ahí (alwaysOnTop garantiza
    // que se vea). Si ya está la mainWindow, mostramos un toast nativo no-modal
    // así no compite con la UI.
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.webContents
        .executeJavaScript(
          `(function(){
            var el = document.getElementById('status');
            if (el) el.textContent = 'Aplicando actualización ${info.version}...';
          })();`,
        )
        .catch(() => {});
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents
        .executeJavaScript(
          `(function(){
            try {
              if (typeof Notification !== 'undefined') {
                new Notification('Actualización ${info.version} lista', {
                  body: 'Reiniciando en 3 segundos...',
                });
              }
            } catch (e) {}
          })();`,
        )
        .catch(() => {});
    }
    // 3s para que el usuario vea el cartel antes del relaunch silencioso.
    setTimeout(() => {
      try {
        autoUpdater.quitAndInstall(true, true); // isSilent=true, forceRunAfter=true
      } catch (e) {
        log('[autoUpdater] quitAndInstall error: ' + (e?.message ?? e));
      }
    }, 3000);
  });

  // Trigger inicial — chequea al arrancar, pero esperamos 5s para no competir
  // con el boot (loadURL, splash, etc.). Si el update-downloaded llega antes
  // de que mainWindow esté visible, igual cae en el flow silent.
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((e) => {
      log('[autoUpdater] checkForUpdates error inicial: ' + (e?.message ?? e));
    });
  }, 5000);

  // Re-chequear cada 4 horas mientras la app está abierta
  setInterval(
    () => {
      autoUpdater.checkForUpdates().catch((e) => {
        log('[autoUpdater] re-check error: ' + (e?.message ?? e));
      });
    },
    4 * 60 * 60 * 1000,
  );
}

// ═══ Local agent (impresión térmica) ═════════════════════════════════════

function startAgent() {
  const agentEntry = path.join(resourcesDir(), 'agent', 'agent.mjs');
  if (!fs.existsSync(agentEntry)) {
    log('[agent] resources/agent/agent.mjs no existe — saltando arranque del agent');
    return;
  }
  log('Spawning local-agent: ' + agentEntry);

  agentProcess = spawn(process.execPath, [agentEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      TZ: 'America/Argentina/Buenos_Aires',
      API_PUBLIC_URL: `http://127.0.0.1:${API_PORT}`,
      AGENT_API_TOKEN: getOrCreateSecret('AGENT_API_TOKEN'),
      AGENT_POLL_INTERVAL_MS: '3000',
      LOG_LEVEL: 'info',
    },
    cwd: path.join(resourcesDir(), 'agent'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  agentProcess.stdout.on('data', (d) => log('[agent] ' + d.toString().trim()));
  agentProcess.stderr.on('data', (d) => log('[agent:err] ' + d.toString().trim()));
  agentProcess.on('exit', (code) => {
    log('[agent] exited code=' + code);
    // El agent cayendo NO es crítico: el resto de la app sigue funcionando.
    // Las comandas se acumulan en la cola y se imprimen cuando vuelva a
    // arrancar (manualmente desde el panel admin si hace falta).
  });
}

// ═══ Health checks ═════════════════════════════════════════════════════════

async function waitForPort(host, port, name, timeoutMs = 60000) {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const res = await fetch(`http://${host}:${port}/`, { method: 'HEAD' }).catch(() => null);
      if (res) return;
    } catch {
      /* ignore */
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${name} no respondió en ${timeoutMs}ms en ${host}:${port}`);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function waitForApiHealth(timeoutMs = 60000) {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const res = await fetch(`http://127.0.0.1:${API_PORT}/health`).catch(() => null);
      if (res && res.ok) return;
    } catch {
      /* ignore */
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`API no respondió /health en ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

// ═══ Main window ═══════════════════════════════════════════════════════════

/**
 * Calcula el zoom factor del renderer según el ancho efectivo de la pantalla.
 *
 * El UI fue diseñado pensando en monitores 1920×1080 con DPI 100%. En pantallas
 * más chicas (1366×768 típico de notebooks de la encargada, 1440×900 de iMac
 * antiguos, etc.) los elementos se veían "gigantes" porque ocupaban un %
 * mayor del ancho disponible. Con un zoom adaptativo todo encaja proporcional.
 *
 * El `workAreaSize` ya tiene aplicado el DPI scaling de Windows (si la pantalla
 * está al 125% / 150%, ese ancho viene reducido). Por eso no necesitamos un
 * factor extra: lo que medimos acá ya es lo que el browser ve como viewport.
 */
function calcularZoomFactor() {
  try {
    const { width } = screen.getPrimaryDisplay().workAreaSize;
    if (width <= 1024) return 0.75;   // notebooks viejos / pantallas chicas
    if (width <= 1366) return 0.85;   // notebooks típicos (1366x768)
    if (width <= 1600) return 0.92;   // monitores HD intermedios
    return 1.0;                        // 1920x1080 y up — diseño nativo
  } catch (e) {
    log('zoom factor fallback (screen no disponible): ' + (e?.message ?? e));
    return 1.0;
  }
}

// ─── Carpeta donde se guardan los Excels que se exportan ────────────────
//
// La encargada exporta varias tablas por semana y cada archivo caía donde
// Chromium quisiera, con lo cual después no los encontraba. Ahora se puede fijar
// una carpeta: el diálogo de guardar de Windows SIGUE apareciendo (se pidió
// expresamente que no se saque — es la última chance de cambiar el nombre o
// cancelar), pero se abre ya parado en esa carpeta y con el nombre correcto.
//
// Vive en config.json, al lado del resto de la config de la máquina, y NO en la
// base: es una ruta de ESTA PC. Cada caja puede tener la suya y la nube no tiene
// nada que opinar sobre las carpetas de Windows.

function leerCarpetaExports() {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(userConfigPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
      if (typeof cfg.carpetaExports === 'string' && cfg.carpetaExports) {
        return cfg.carpetaExports;
      }
    } catch (e) {
      log('Error leyendo carpetaExports de config.json: ' + (e?.message ?? e));
    }
  }
  return null;
}

function guardarCarpetaExports(carpeta) {
  const userConfigPath = path.join(app.getPath('userData'), 'config.json');
  let cfg = {};
  if (fs.existsSync(userConfigPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
    } catch (e) {
      log('config.json ilegible al guardar carpetaExports, se reescribe: ' + (e?.message ?? e));
      cfg = {};
    }
  }
  // null/'' = volver al default de Windows (Descargas).
  if (carpeta) cfg.carpetaExports = carpeta;
  else delete cfg.carpetaExports;
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(userConfigPath, JSON.stringify(cfg, null, 2), 'utf8');
  log('carpetaExports = ' + (carpeta ?? '(default de Windows)'));
}

function configurarDescargas() {
  session.defaultSession.on('will-download', (_event, item) => {
    const carpeta = leerCarpetaExports();
    if (!carpeta) return; // sin configurar: Electron hace lo de siempre

    // OJO: `setSavePath()` NO — eso SALTEA el diálogo y guarda derecho.
    // `setSaveDialogOptions` deja el diálogo y sólo elige dónde se para.
    try {
      if (!fs.existsSync(carpeta)) fs.mkdirSync(carpeta, { recursive: true });
      item.setSaveDialogOptions({
        defaultPath: path.join(carpeta, item.getFilename()),
        title: 'Guardar exportación',
      });
    } catch (e) {
      // Carpeta borrada, en un pendrive que no está, o sin permisos: que el
      // diálogo salga como siempre en vez de romper la descarga.
      log('No se pudo usar carpetaExports (' + carpeta + '): ' + (e?.message ?? e));
    }
  });
}

// Puente para la pantalla de Configuración → Exportación. `esDesktop` es lo que
// le permite a la web saber que está adentro del .exe: en un navegador común
// esta config no existe (la carpeta la decide el navegador).
function registrarIpcExports() {
  ipcMain.handle('exports:getCarpeta', () => leerCarpetaExports());
  ipcMain.handle('exports:setCarpeta', (_e, carpeta) => {
    guardarCarpetaExports(typeof carpeta === 'string' ? carpeta : null);
    return leerCarpetaExports();
  });
  ipcMain.handle('exports:elegirCarpeta', async () => {
    const actual = leerCarpetaExports();
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Dónde guardar los Excels que exportás',
      defaultPath: actual ?? app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Usar esta carpeta',
    });
    if (r.canceled || r.filePaths.length === 0) return actual;
    guardarCarpetaExports(r.filePaths[0]);
    return r.filePaths[0];
  });
  ipcMain.handle('exports:abrirCarpeta', () => {
    const carpeta = leerCarpetaExports() ?? app.getPath('downloads');
    shell.openPath(carpeta);
    return carpeta;
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'Santa Teresita',
    backgroundColor: '#FAF8F3',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  Menu.setApplicationMenu(null);

  // Zoom adaptativo según ancho de pantalla — calculado UNA vez al crear la
  // ventana y aplicado cuando termina de cargar el renderer (antes de eso no
  // hay webContents listo para recibir setZoomFactor).
  const zoomFactor = calcularZoomFactor();
  log(`Zoom factor calculado: ${zoomFactor} (workArea ancho: ${screen.getPrimaryDisplay().workAreaSize.width}px)`);
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(zoomFactor);
  });

  // Cargamos el web remoto si está configurado, sino el local bundleado.
  // El leerWebRemoteUrl() ya hizo la decisión durante el boot — repetimos
  // la lectura acá para tener la URL en el momento de loadURL.
  const remoteUrl = leerWebRemoteUrl();
  const targetUrl = remoteUrl ?? `http://127.0.0.1:${WEB_PORT}`;
  log('mainWindow.loadURL → ' + targetUrl);
  mainWindow.loadURL(targetUrl);

  // Si el remoto falla (Vercel caído, sin internet), mostramos un mensaje
  // claro en lugar de la pantalla blanca de Chromium. La encargada puede
  // (a) reintentar, (b) editar config.json para forzar webRemoteUrl=""
  // y caer al bundle local.
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    log(`[loadURL FAIL] code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    // -3 = ABORTED (load redirigido o cancelado intencionalmente, no es error real)
    if (errorCode === -3) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadURL(
        'data:text/html;charset=utf-8,' +
          encodeURIComponent(`
            <html><body style="font-family:system-ui;padding:40px;background:#fdfbf7;color:#2a2a2a">
              <h1 style="color:#1f4d3c">No se pudo cargar Santa Teresita</h1>
              <p>URL: <code>${validatedURL}</code></p>
              <p>Error: <code>${errorDescription}</code> (${errorCode})</p>
              <p>Posibles causas:</p>
              <ul>
                <li>Sin conexión a internet</li>
                <li>Vercel está caído (chequeá <a href="https://www.vercel-status.com/" style="color:#1f4d3c">status</a>)</li>
                <li>Firewall corporativo bloqueando vercel.app</li>
                <li>Si webRemoteUrl apunta a localhost: el dev server (pnpm dev) no está corriendo</li>
              </ul>
              <p><button onclick="location.reload()" style="padding:10px 20px;background:#1f4d3c;color:white;border:0;border-radius:4px;cursor:pointer">Reintentar</button></p>
              <p style="color:#888;font-size:12px;margin-top:40px">
                Si el problema persiste, el admin puede editar
                <code>%APPDATA%/Santa Teresita/config.json</code> y agregar
                <code>"webRemoteUrl": ""</code> para usar la versión bundleada del .exe.
              </p>
            </body></html>
          `),
      );
      // Forzar mostrar la ventana + cerrar splash. `ready-to-show` no se
      // dispara para URLs data: (eso dejaba al usuario viendo splash eterno
      // sin ver el mensaje de error). Mostramos directo.
      mainWindow.show();
      if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  });

  // Safety net: si después de 30s el splash sigue abierto (ready-to-show
  // nunca se disparó por una razón rara), forzamos mostrar la ventana
  // principal igual. Mejor mostrar pantalla blanca que splash eterno.
  setTimeout(() => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      log('[safety] Splash timeout 30s — forzando show mainWindow');
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
      splashWindow.close();
    }
  }, 30_000);

  // Atajos
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (key === 'f5' || (input.control && key === 'r')) {
      mainWindow.reload();
      event.preventDefault();
    } else if (key === 'f11') {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      event.preventDefault();
    } else if (input.control && (key === '+' || key === '=')) {
      // Ctrl+= zoom in (subir 5% por step). Cap a 1.5 para no romper layout.
      const next = Math.min(1.5, mainWindow.webContents.getZoomFactor() + 0.05);
      mainWindow.webContents.setZoomFactor(next);
      event.preventDefault();
    } else if (input.control && key === '-') {
      // Ctrl+- zoom out (bajar 5% por step). Floor a 0.5 para que no se evapore.
      const next = Math.max(0.5, mainWindow.webContents.getZoomFactor() - 0.05);
      mainWindow.webContents.setZoomFactor(next);
      event.preventDefault();
    } else if (input.control && key === '0') {
      // Ctrl+0 reset al auto-zoom calculado al inicio.
      mainWindow.webContents.setZoomFactor(zoomFactor);
      event.preventDefault();
    } else if (input.control && key === 'q') {
      app.quit();
      event.preventDefault();
    } else if (input.control && input.shift && key === 'i' && !app.isPackaged) {
      // DevTools solo accesible en dev mode — en producción está bloqueado
      // para evitar que un usuario accidentalmente exponga el renderer.
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  // Whitelist de URLs externas que SE PERMITEN abrir en el browser del SO.
  // Cualquier otra URL (XSS injection, attacker-controlled link en delivery
  // address, etc.) se deniega silenciosamente.
  //
  // Loopback (127.0.0.1 / localhost) la cerramos siempre — son páginas internas
  // de la app, nunca debería abrirse una nueva ventana del SO con esas URLs.
  const ALLOWED_EXTERNAL_HOSTS = [
    'github.com',                       // links a docs, releases del proyecto
    'docs.google.com',                  // Excel sync, comprobantes
    'drive.google.com',
    'mercadopago.com.ar',               // panel MP
    'wa.me',                            // chats WhatsApp
    'api.whatsapp.com',
    't.me',                             // compartir por Telegram (Asistente)
  ];

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { action: 'deny' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { action: 'deny' };
    }
    // Compartir por mail (Asistente): abre el programa de correo, nada más.
    if (parsed.protocol === 'mailto:') {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    // Bloquear loopback explícitamente — no debería intentar abrirse
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      return { action: 'deny' };
    }
    const allowed = ALLOWED_EXTERNAL_HOSTS.some(
      (h) => parsed.hostname === h || parsed.hostname.endsWith('.' + h),
    );
    if (allowed) {
      void shell.openExternal(url);
    } else {
      log(`shell.openExternal bloqueado por whitelist: ${url}`);
    }
    return { action: 'deny' };
  });

  // Guard de navegación TOP-LEVEL del frame principal. setWindowOpenHandler solo
  // cubre window.open/ventanas nuevas, NO la navegación del frame existente. Sin
  // esto, un XSS en el web o un config.json manipulado (webRemoteUrl) podía
  // llevar el frame a un sitio atacante. Por contextIsolation no hay Node/RCE,
  // pero podría phishear el PIN o abusar de la sesión. Permitimos solo: data:
  // (página de error), loopback (web local) y el origen remoto configurado.
  // Seguridad: H1 del audit.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      event.preventDefault();
      return;
    }
    if (parsed.protocol === 'data:') return;
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') return;
    const remoto = leerWebRemoteUrl();
    if (remoto) {
      try {
        if (new URL(remoto).origin === parsed.origin) return;
      } catch {
        /* webRemoteUrl malformado → no permitir */
      }
    }
    event.preventDefault();
    log('will-navigate BLOQUEADO: ' + url);
    // Si es un host externo conocido, lo abrimos en el browser del sistema.
    const externo = ALLOWED_EXTERNAL_HOSTS.some(
      (h) => parsed.hostname === h || parsed.hostname.endsWith('.' + h),
    );
    if (externo && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      void shell.openExternal(url);
    }
  });
}

// ═══ Lifecycle ═════════════════════════════════════════════════════════════

async function bootstrap() {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.mkdirSync(logsDir(), { recursive: true });
    log('═════════════════════════════════════════');
    log('Santa Teresita Desktop v2.x — booting (cloud-first)');
    log('Data dir: ' + dataDir());
    log('Resources: ' + resourcesDir());

    createSplash();

    // Validar que tengamos config de cloud DB. Sin esto la app no puede arrancar.
    const cloudUrl = leerCloudDbUrl();
    if (!cloudUrl) {
      throw new Error(
        'No hay config de Supabase. Esperaba SUPABASE_DB_URL en variables de entorno o en data/config.json. ' +
          'Pedile al admin que la configure (Settings → Cloud).',
      );
    }
    log('Cloud DB URL configurada (host: ' + cloudUrl.replace(/:[^:@/]+@/, ':***@').slice(0, 80) + '...)');

    // Web remoto (Vercel) o local bundleado. En el flujo cloud-first del
    // alpha.9+ cargamos directo desde Vercel — ahí los UI fixes se
    // deployan sin necesidad de actualizar el .exe (hot deploy de UI).
    // Si la config dice webRemoteUrl="" o el archivo bundleado no existe,
    // caemos al modo legacy (spawn local Next y cargar 127.0.0.1:3000).
    const webRemoteUrl = leerWebRemoteUrl();

    setSplashStatus('Iniciando servicios...');
    await startApi(cloudUrl);
    if (!webRemoteUrl) {
      log('Web mode: LOCAL (bundleado en .exe)');
      startWeb();
    } else {
      log('Web mode: REMOTE (' + webRemoteUrl + ')');
    }

    await waitForApiHealth(90000);
    log('API OK');
    if (!webRemoteUrl) {
      await waitForPort('127.0.0.1', WEB_PORT, 'Web', 90000);
      log('Web local OK');
    }

    // Local-agent (impresión térmica) — arranca en cuanto la API responde.
    // No esperamos health check: si el agent crashea, el resto sigue OK.
    startAgent();

    setSplashStatus('Listo. Cargando interfaz...');
    configurarDescargas();
  registrarIpcExports();
  createMainWindow();

    // Auto-update desde GitHub Releases. Solo en builds packageados (en dev
    // electron-updater devuelve error). Si hay update disponible, se descarga
    // en background y al detectarse "downloaded" preguntamos a Nancy si
    // reiniciar ahora o después.
    setupAutoUpdater();
  } catch (err) {
    // Serializar el error de forma robusta — algunos throws de embedded-postgres
    // y otras libs nativas tiran objetos sin .message ni .stack, lo que daba
    // como resultado el infame "FATAL: undefined" que no le decía nada al usuario.
    const mensaje = (() => {
      if (!err) return 'Error desconocido (no se recibió objeto de error)';
      if (typeof err === 'string') return err;
      if (err.message) return String(err.message);
      if (err.stack) return String(err.stack);
      // Último recurso: enumerar las propias keys del error.
      try {
        const json = JSON.stringify(err, Object.getOwnPropertyNames(err));
        if (json && json !== '{}') return json;
      } catch {}
      return `Error sin formato — type: ${typeof err}, ctor: ${err?.constructor?.name ?? 'unknown'}`;
    })();
    log('FATAL: ' + mensaje);
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    dialog.showErrorBox(
      'Santa Teresita — Error de arranque',
      `No se pudo iniciar la aplicación.\n\nError: ${mensaje}\n\nLog: ${logFile()}`,
    );
    app.quit();
  }
}

async function gracefulShutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('Shutdown: ' + reason);
  try { if (agentProcess) agentProcess.kill(); } catch {}
  try { if (apiProcess) apiProcess.kill(); } catch {}
  try { if (webProcess) webProcess.kill(); } catch {}
  app.quit();
}

app.whenReady().then(bootstrap);

app.on('window-all-closed', () => {
  void gracefulShutdown('all windows closed');
});

app.on('before-quit', () => {
  shuttingDown = true;
});

process.on('exit', () => {
  try { if (agentProcess) agentProcess.kill(); } catch {}
  try { if (apiProcess) apiProcess.kill(); } catch {}
  try { if (webProcess) webProcess.kill(); } catch {}
});
