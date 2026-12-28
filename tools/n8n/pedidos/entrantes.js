// ── Pedidos entrantes: Telegram → (Whisper) → issue en santa-teresita-pedidos ──
//
// Corre cada 20 segundos. Cada mensaje de la encargada (audio, texto o captura) se
// vuelve un PEDIDO: un issue en el repo PRIVADO de pedidos, que después lee la
// sesión de Claude Code que corre cada hora (ver workflows/pedidos-encargada.md).
//
// POR QUÉ UN REPO PRIVADO Y NO EL DEL PROGRAMA: santa-teresita-app es PÚBLICO.
// Lo que cuenta la encargada (clientes, plata, problemas del local) no puede
// quedar a la vista de cualquiera.
//
// POR QUÉ POLLING: igual que el bot de facturas. S1 no tiene IP pública; con
// getUpdates S1 SALE a internet y no hay que abrir puertos.
//
// Varios mensajes seguidos son UN pedido: lo que llega dentro de VENTANA_MIN
// minutos del último se suma como comentario al mismo issue. Es como habla la
// gente: un audio, después "ah, y otra cosa", después una captura. "/nuevo"
// corta la ventana a mano.

// Bases sobreescribibles SOLO para probar el workflow en un n8n de verdad contra
// un servidor falso (ver test.mjs / la nota en workflows/pedidos-encargada.md).
// En S1 no se setean: quedan los servicios reales.
const TG_BASE = String($env.PEDIDOS_TELEGRAM_BASE || 'https://api.telegram.org');
const GH_BASE = String($env.PEDIDOS_GITHUB_BASE || 'https://api.github.com');
const OPENAI_BASE = String($env.PEDIDOS_OPENAI_BASE || 'https://api.openai.com');
const est = $getWorkflowStaticData('global');
const env = $env;
const token = env.PEDIDOS_BOT_TOKEN;
if (!token) throw new Error('Falta PEDIDOS_BOT_TOKEN en el entorno de n8n');
const ghToken = env.PEDIDOS_GITHUB_TOKEN;
if (!ghToken) throw new Error('Falta PEDIDOS_GITHUB_TOKEN en el entorno de n8n');
const openaiKey = env.OPENAI_API_KEY;
const REPO = env.PEDIDOS_REPO || 'AlejoLF/santa-teresita-pedidos';
const VENTANA_MIN = Number(env.PEDIDOS_VENTANA_MIN || 5);
const LOTE = 10;
const TG = `${TG_BASE}/bot${token}`;
const h = this.helpers;

// ── utilidades ───────────────────────────────────────────────────────────
async function tg(metodo, body) {
  return h.httpRequest({ method: 'POST', url: `${TG}/${metodo}`, body, json: true, timeout: 20000 });
}
async function decir(chatId, texto) {
  try {
    // Sin parse_mode A PROPÓSITO: la transcripción de un audio puede traer
    // asteriscos o guiones bajos, y con Markdown Telegram rechaza el mensaje
    // entero ("can't parse entities"). Una respuesta que no llega es peor que
    // una sin negritas.
    await tg('sendMessage', { chat_id: chatId, text: texto.slice(0, 4000) });
  } catch (e) {
    console.log('No pude contestarle a ' + chatId + ': ' + (e.message ?? e));
  }
}
async function gh(method, path, body) {
  return h.httpRequest({
    method,
    url: `${GH_BASE}${path}`,
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'sta-pedidos-bot',
    },
    body,
    json: true,
    timeout: 30000,
  });
}
// Bytes crudos (audio, fotos) con el módulo https de Node, NO con
// this.helpers.httpRequest: el Code node corre en el task runner y lo que le pasa
// al proceso principal de n8n viaja como JSON, así que un Buffer llega como
// {type:'Buffer', data:[…]} y n8n lo manda como campos de formulario, byte por
// byte. Whisper respondía 400 a todos los audios (incidente 2026-12-28; los
// tests sin n8n no lo veían). Necesita 'https' en NODE_FUNCTION_ALLOW_BUILTIN:
// lo agrega setup-pedidos.ps1. (`http` sólo para las pruebas contra un falso.)
function crudo(url, { method = 'GET', headers = {}, body = null, timeout = 60000 } = {}) {
  let mod;
  try {
    mod = require(url.startsWith('http:') ? 'http' : 'https');
  } catch (e) {
    throw new Error('n8n no permite el módulo https (volvé a correr setup-pedidos.ps1)');
  }
  return new Promise((ok, mal) => {
    const cab = body ? { ...headers, 'Content-Length': body.length } : headers;
    const q = mod.request(url, { method, headers: cab, timeout }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => ok({ status: res.statusCode, buf: Buffer.concat(partes) }));
      res.on('error', mal);
    });
    q.on('timeout', () => q.destroy(new Error('se cortó por tiempo')));
    q.on('error', mal);
    q.end(body || undefined);
  });
}

async function bajarDeTelegram(fileId) {
  const meta = await h.httpRequest({ url: `${TG}/getFile`, qs: { file_id: fileId }, json: true, timeout: 20000 });
  if (!meta.ok) throw new Error('getFile falló: ' + JSON.stringify(meta));
  const filePath = meta.result.file_path;
  const r = await crudo(`${TG_BASE}/file/bot${token}/${filePath}`);
  if (r.status !== 200) throw new Error(`Telegram no dejó bajar el archivo (${r.status})`);
  return { bin: r.buf, filePath };
}

// Whisper. El multipart se arma A MANO: FormData/Blob no están garantizados en
// el sandbox del task runner de n8n, y un Buffer sí.
async function transcribir(bin, nombre) {
  if (!openaiKey) throw new Error('falta OPENAI_API_KEY');
  const borde = '----staPedidos' + Date.now().toString(16);
  const campo = (k, v) => `--${borde}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  const cuerpo = Buffer.concat([
    Buffer.from(campo('model', 'whisper-1')),
    Buffer.from(campo('language', 'es')),
    // El prompt orienta el vocabulario: sin él, "comandera" sale "comandería"
    // y "señado" sale "cenado".
    Buffer.from(campo('prompt',
      'Encargada de Santa Teresita Pastas, una fábrica de pastas de La Plata. Habla del programa ' +
      'del local: caja, cierre de caja, comandas, comandera, ticket, encargos, seña, señado, ' +
      'RAPPI, Pedidos Ya, Mercado Pago, proveedores, facturas, sorrentinos, ravioles, ñoquis.')),
    Buffer.from(`--${borde}\r\nContent-Disposition: form-data; name="file"; filename="${nombre}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    bin,
    Buffer.from(`\r\n--${borde}--\r\n`),
  ]);
  const r = await crudo(`${OPENAI_BASE}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': `multipart/form-data; boundary=${borde}` },
    body: cuerpo,
    timeout: 120000,
  });
  let resp = {};
  try { resp = JSON.parse(r.buf.toString('utf8')); } catch (e) { /* respuesta no JSON */ }
  if (r.status !== 200) {
    // El mensaje de OpenAI dice el motivo real (saldo, key, formato): mejor que
    // un "status code 400" pelado.
    throw new Error(`OpenAI ${r.status}: ${resp?.error?.message || r.buf.toString('utf8').slice(0, 200)}`);
  }
  const texto = String(resp?.text ?? '').trim();
  if (!texto) throw new Error('Whisper devolvió vacío');
  return texto;
}

// Las capturas se suben al repo privado (contents API) y se linkean en el
// issue: la API de issues no acepta adjuntos.
async function subirCaptura(bin, updateId) {
  const mes = new Date().toISOString().slice(0, 7);
  const ruta = `adjuntos/${mes}/${updateId}.jpg`;
  const r = await gh('PUT', `/repos/${REPO}/contents/${ruta}`, {
    message: `captura del pedido (update ${updateId})`,
    content: bin.toString('base64'),
  });
  return { ruta, url: r?.content?.html_url ? r.content.html_url + '?raw=true' : ruta };
}

// ── Disparo inmediato de la revisión de Claude Code ─────────────────────
// En vez de esperar la revisión de cada hora, n8n "toca el timbre" de la tarea
// programada (API trigger: POST .../routines/<id>/fire) cuando llega algo.
//
// CON UNA ESPERA (PEDIDOS_ESPERA_SEG, 60 s por defecto) desde el ÚLTIMO
// mensaje: la gente manda 3 audios seguidos, y disparar con cada uno abriría
// 3 sesiones trabajando el mismo pedido a la vez. Se dispara una sola vez,
// cuando ella deja de mandar. Si el disparo falla (429, red), queda pendiente
// y se reintenta al minuto siguiente; la revisión horaria es la red de abajo.
const FIRE_URL = String(env.PEDIDOS_CLAUDE_FIRE_URL || '').trim();
const FIRE_TOKEN = String(env.PEDIDOS_CLAUDE_TOKEN || '').trim();
const ESPERA_MS = Number(env.PEDIDOS_ESPERA_SEG || 60) * 1000;
async function dispararSiCorresponde() {
  const p = est.porDisparar;
  if (!p || !p.issues?.length) return;
  if (!FIRE_URL || !FIRE_TOKEN) return;          // sin API trigger: queda la horaria
  if (Date.now() - p.ultimo < ESPERA_MS) return;  // ella sigue mandando
  try {
    await h.httpRequest({
      method: 'POST',
      url: FIRE_URL,
      headers: {
        Authorization: `Bearer ${FIRE_TOKEN}`,
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: { text: 'Pedidos con novedades: ' + p.issues.map((n) => '#' + n).join(', ') },
      json: true,
      timeout: 30000,
    });
    console.log('Revisión disparada para ' + p.issues.join(', '));
    delete est.porDisparar;
  } catch (e) {
    const codigo = e.httpCode ?? e.response?.status ?? '';
    console.log('No pude disparar la revisión' + (codigo ? ' (HTTP ' + codigo + ')' : '') + ': ' + (e.message ?? e) +
      (String(codigo) === '401' ? ' | 401 = el token del API trigger es inválido o se regeneró.' : '') +
      ' | Queda pendiente para el minuto que viene.');
  }
}
function anotarParaDisparar(numero) {
  const p = est.porDisparar || { issues: [], ultimo: 0 };
  if (!p.issues.includes(numero)) p.issues.push(numero);
  p.ultimo = Date.now();
  est.porDisparar = p;
}

// hour12:false explícito: en el runner de n8n el locale es-AR salía en formato
// de 12 horas SIN a.m./p.m. ("04:59" a las 16:59).
const ahoraAR = () => new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour12: false });

// ── 1. traer mensajes ────────────────────────────────────────────────────
const offset = est.offset ?? 0;
let resp;
try {
  resp = await h.httpRequest({
    url: `${TG}/getUpdates`,
    qs: { offset, timeout: 0, limit: LOTE, allowed_updates: JSON.stringify(['message']) },
    json: true,
    timeout: 20000,
  });
} catch (e) {
  const codigo = e.httpCode ?? e.response?.status ?? '';
  console.log('No se pudo consultar Telegram' + (codigo ? ' (HTTP ' + codigo + ')' : '') + ': ' + (e.message ?? e) +
    (String(codigo) === '409' ? ' | 409 = OTRO n8n está poleando ESTE MISMO bot.' : ''));
  await dispararSiCorresponde();   // un corte de Telegram no tiene que frenar el disparo pendiente
  return [];
}
if (!resp.ok) throw new Error('getUpdates falló: ' + JSON.stringify(resp));
const updates = resp.result || [];
if (!updates.length) { await dispararSiCorresponde(); return []; }

// ACK inmediato, ANTES de procesar: transcribir lleva segundos, el trigger
// vuelve a disparar al minuto, y una ejecución encimada que leyera el offset
// viejo duplicaría pedidos. Mismo incidente que el bot de facturas (14/08).
const maxId = Math.max(...updates.map((u) => u.update_id));
est.offset = maxId + 1;
try {
  await h.httpRequest({ url: `${TG}/getUpdates`, qs: { offset: maxId + 1, timeout: 0, limit: 1 }, json: true, timeout: 20000 });
} catch (e) {
  console.log('No se pudo confirmar el offset en Telegram: ' + (e.message ?? e));
}

// ── 2. whitelist (falla cerrado) ─────────────────────────────────────────
const permitidos = String(env.PEDIDOS_ALLOWED_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const idsOk = permitidos.filter((p) => /^\d+$/.test(p));
const usuariosOk = permitidos.filter((p) => !/^\d+$/.test(p)).map((p) => p.replace(/^@/, '').toLowerCase());

est.ultimo = est.ultimo || {};
const rechazados = [];
const hechos = [];

for (const up of updates) {
  const msg = up.message;
  if (!msg) continue;
  const chatId = msg.chat?.id;
  const fromId = String(msg.from?.id ?? '');
  const usuario = String(msg.from?.username ?? '').toLowerCase();
  const ok = idsOk.includes(fromId) || (usuario && usuariosOk.includes(usuario));
  if (!permitidos.length || !ok) {
    rechazados.push(fromId + (usuario ? ' (@' + usuario + ')' : ''));
    continue;   // en silencio: contestarle a un desconocido le confirma que el bot existe
  }
  const quien = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || ('@' + usuario);
  const texto = String(msg.text ?? '').trim();

  try {
    // Comandos
    if (texto === '/start' || texto === '/ayuda') {
      await decir(chatId,
        'Hola! Mandame por acá lo que necesites del programa: una idea nueva, algo que no anda, ' +
        'una duda. Puede ser un audio, un texto o una captura de pantalla.\n\n' +
        `Si mandás varias cosas seguidas (dentro de ${VENTANA_MIN} minutos) las junto en un mismo pedido. ` +
        'Si querés arrancar un pedido nuevo, escribí /nuevo.\n\n' +
        'Para agregar algo a un pedido viejo, respondé (deslizá a la derecha) un mensaje mío que diga "Pedido #...".\n\n' +
        'Te voy avisando por acá cómo va cada pedido.');
      continue;
    }
    if (texto === '/nuevo') {
      delete est.ultimo[chatId];
      await decir(chatId, 'Listo, lo próximo que mandes arranca un pedido nuevo.');
      continue;
    }

    // Contenido del mensaje
    let contenido = '';
    let tipo = 'texto';
    let captura = null;
    const audio = msg.voice || msg.audio || msg.video_note;
    if (audio) {
      tipo = 'audio';
      const { bin, filePath } = await bajarDeTelegram(audio.file_id);
      const ext = (filePath.split('.').pop() || 'ogg').toLowerCase();
      // Telegram guarda las notas de voz como .oga: Whisper lo acepta, pero hay
      // que mandarlo con una extensión que reconozca.
      const nombre = 'audio.' + (['oga', 'ogg', 'mp3', 'm4a', 'wav', 'webm', 'mp4', 'mpeg', 'mpga', 'flac'].includes(ext) ? ext : 'ogg');
      try {
        contenido = await transcribir(bin, nombre);
      } catch (e) {
        await decir(chatId, '⚠️ No pude pasar el audio a texto (' + (e.message ?? e) + '). ¿Me lo escribís?');
        continue;
      }
    } else if (Array.isArray(msg.photo) && msg.photo.length) {
      tipo = 'captura';
      const { bin } = await bajarDeTelegram(msg.photo[msg.photo.length - 1].file_id);
      captura = await subirCaptura(bin, up.update_id);
      contenido = String(msg.caption ?? '').trim();
    } else if (texto) {
      contenido = texto;
    } else {
      await decir(chatId, 'Por ahora entiendo audios, textos y capturas de pantalla. ¿Me lo mandás de alguna de esas formas?');
      continue;
    }

    const bloque =
      (tipo === 'audio' ? '🎙️ **Audio** (transcripción automática, puede tener errores):\n\n> ' + contenido.replace(/\n/g, '\n> ') : '') +
      (tipo === 'texto' ? '💬 **Texto:**\n\n> ' + contenido.replace(/\n/g, '\n> ') : '') +
      (tipo === 'captura' ? `🖼️ **Captura** (\`${captura.ruta}\`):\n\n![captura](${captura.url})` + (contenido ? '\n\n> ' + contenido.replace(/\n/g, '\n> ') : '') : '');

    // ¿Se suma a un pedido que ya existe? Dos formas:
    //  - RESPONDIENDO (reply de Telegram) a un mensaje del bot que diga
    //    "pedido #N": así contesta una pregunta mía días después sin abrir
    //    un pedido nuevo.
    //  - mandándolo dentro de la ventana de VENTANA_MIN minutos del último.
    const citado = String(msg.reply_to_message?.text ?? '').match(/pedido #(\d+)/i);
    const previo = est.ultimo[chatId];
    const dentroDeVentana = previo && (Date.now() - previo.ts) < VENTANA_MIN * 60000;
    const destino = citado ? Number(citado[1]) : (dentroDeVentana ? previo.issue : null);
    if (destino) {
      await gh('POST', `/repos/${REPO}/issues/${destino}/comments`, {
        body: `**${quien}** · ${ahoraAR()}\n\n${bloque}`,
      });
      // Vuelve a "nuevo" para que la próxima revisión lo lea de nuevo (si ya
      // estaba clasificado, esto es información nueva). Si el pedido estaba
      // cerrado, se reabre.
      await gh('POST', `/repos/${REPO}/issues/${destino}/labels`, { labels: ['nuevo'] });
      await gh('PATCH', `/repos/${REPO}/issues/${destino}`, { state: 'open' });
      est.ultimo[chatId] = { issue: destino, ts: Date.now() };
      await decir(chatId, `➕ Lo sumé al pedido #${destino}.` +
        (tipo === 'audio' ? `\nEntendí: «${contenido.slice(0, 600)}»` : ''));
      anotarParaDisparar(destino);
      hechos.push({ issue: destino, tipo, sumado: true });
      continue;
    }

    const base = contenido || 'Captura de pantalla';
    const titulo = base.replace(/\s+/g, ' ').slice(0, 80) + (base.length > 80 ? '…' : '');
    const meta = { chatId, fromId, quien, updateId: up.update_id };
    const issue = await gh('POST', `/repos/${REPO}/issues`, {
      title: titulo,
      // El bloque <!-- pedido: --> lo lee "Respuestas salientes" para saber a
      // qué chat mandar las respuestas. No lo borres al editar el issue.
      body: `<!-- pedido: ${JSON.stringify(meta)} -->\n**De:** ${quien} · ${ahoraAR()}\n\n${bloque}`,
      labels: ['nuevo'],
    });
    est.ultimo[chatId] = { issue: issue.number, ts: Date.now() };
    await decir(chatId,
      `📝 Anotado, es el pedido #${issue.number}.` +
      (tipo === 'audio' ? `\nEntendí: «${contenido.slice(0, 600)}»` : '') +
      `\n\nSi querés agregar algo, mandalo en los próximos ${VENTANA_MIN} minutos y lo sumo. Te aviso por acá cuando lo vea.`);
    anotarParaDisparar(issue.number);
    hechos.push({ issue: issue.number, tipo, sumado: false });
  } catch (e) {
    console.log('Falló el mensaje ' + up.update_id + ': ' + (e.message ?? e));
    await decir(chatId, '⚠️ Algo falló al anotar tu mensaje (' + String(e.message ?? e).slice(0, 200) + '). ' +
      'Probá de nuevo en un rato; si sigue, avisale a Alejo.');
  }
}

if (rechazados.length) {
  console.log('Descartados por la whitelist: ' + rechazados.join(', ') +
    ' | PEDIDOS_ALLOWED_IDS actual: ' + (permitidos.join(', ') || '(vacía)'));
  // Las ejecuciones exitosas NO se guardan en n8n (saveDataSuccessExecution:
  // none), así que ese log no lo ve nadie. Se le avisa a Alejo por Telegram, UNA
  // vez por persona: si es alguien que tiene que usar el bot (o él mismo, con la
  // lista mal cargada), ahí tiene el ID exacto para sumar a -AllowedIds.
  const chatAlejo = String(env.PEDIDOS_CHAT_ALEJO || '').trim();
  est.avisados = est.avisados || [];
  const nuevos = rechazados.filter((r) => !est.avisados.includes(r));
  if (chatAlejo && nuevos.length) {
    await decir(chatAlejo,
      '🚫 Le escribieron al bot de pedidos desde una cuenta que NO está en la lista: ' + nuevos.join(', ') + '.\n\n' +
      'Si es alguien que tiene que poder usarlo, sumá ese número a -AllowedIds y volvé a correr setup-pedidos.ps1. ' +
      'Lista actual: ' + (permitidos.join(', ') || '(vacía)'));
    est.avisados = [...est.avisados, ...nuevos].slice(-50);
  }
}
await dispararSiCorresponde();
return hechos.map((j) => ({ json: j }));
