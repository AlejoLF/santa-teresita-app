// Prueba los dos Code nodes SIN n8n y sin red: se ejecutan con un `this.helpers`
// falso que simula Telegram, Whisper y GitHub en memoria.
//
//   node tools/n8n/pedidos/test.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const aqui = dirname(fileURLToPath(import.meta.url));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const cargar = (f) => new AsyncFunction('$env', '$getWorkflowStaticData', readFileSync(join(aqui, f), 'utf8'));
const entrantes = cargar('entrantes.js');
const salientes = cargar('salientes.js');

// ── mundo falso ──────────────────────────────────────────────────────────
const mundo = {
  updates: [], etiquetas: {}, fires: [], firesDudas: [], fireFalla: false, enviados: [], issues: [], comentarios: [], archivos: {}, whisper: [], ack: [],
};
let reloj = Date.parse('2026-12-28T15:00:00Z');
const realNow = Date.now;
Date.now = () => reloj;

async function httpRequest(o) {
  const url = o.url;
  if (url.includes('/getUpdates')) {
    if (o.qs.limit === 1) { mundo.ack.push(o.qs.offset); return { ok: true, result: [] }; }
    const r = mundo.updates.filter((u) => u.update_id >= o.qs.offset).slice(0, o.qs.limit);
    return { ok: true, result: r };
  }
  if (url.endsWith('/fire')) {
    assert.equal(o.method, 'POST');
    const esDudas = url.includes('/trig_d/');
    assert.equal(o.headers.Authorization, esDudas ? 'Bearer cc-dudas' : 'Bearer cc-test');
    assert.equal(o.headers['anthropic-beta'], 'experimental-cc-routine-2026-04-01');
    if (mundo.fireFalla) { const e = new Error('Too Many Requests'); e.httpCode = 429; throw e; }
    if (esDudas) { mundo.firesDudas.push(o.body.text); return { type: 'routine_fire' }; }
    mundo.fires.push(o.body.text);
    return { type: 'routine_fire' };
  }
  if (url.includes('/sendMessage')) { mundo.enviados.push(o.body); return { ok: true }; }
  if (url.includes('/getFile')) return { ok: true, result: { file_path: o.qs.file_id.startsWith('voz') ? 'voice/file_1.oga' : 'photos/file_2.jpg' } };
  if (url.includes('/file/bot') || url.includes('api.openai.com')) {
    throw new Error('los bytes crudos NO pueden ir por httpRequest (se rompen al salir del task runner): ' + url);
  }
  if (url.startsWith('https://api.github.com')) {
    const p = url.replace('https://api.github.com/repos/AlejoLF/santa-teresita-pedidos', '');
    assert.equal(o.headers.Authorization, 'Bearer gh-test');
    if (o.method === 'POST' && p === '/issues') {
      const n = mundo.issues.length + 1;
      mundo.issues.push({ number: n, ...o.body });
      return { number: n };
    }
    const ml = p.match(/^\/issues\/(\d+)\/labels$/);
    if (o.method === 'POST' && ml) { (mundo.etiquetas[ml[1]] ||= []).push(...o.body.labels); return []; }
    const mp = p.match(/^\/issues\/(\d+)$/);
    if (o.method === 'PATCH' && mp) { mundo.issues[Number(mp[1]) - 1].state = o.body.state; return {}; }
    const mc = p.match(/^\/issues\/(\d+)\/comments$/);
    if (o.method === 'POST' && mc) {
      const c = { id: 1000 + mundo.comentarios.length, issue_url: `https://api.github.com/repos/x/y/issues/${mc[1]}`, body: o.body.body, updated_at: new Date(reloj).toISOString() };
      mundo.comentarios.push(c);
      return c;
    }
    if (o.method === 'PUT' && p.startsWith('/contents/')) {
      mundo.archivos[p] = o.body.content;
      return { content: { html_url: 'https://github.com/AlejoLF/santa-teresita-pedidos/blob/main' + p.replace('/contents', '') } };
    }
    if (p === '/issues/comments') return mundo.comentarios.filter((c) => c.updated_at >= o.qs.since);
    const mi = p.match(/^\/issues\/(\d+)$/);
    if (mi) return mundo.issues[Number(mi[1]) - 1];
  }
  throw new Error('URL no simulada: ' + (o.method || 'GET') + ' ' + url);
}

const env = {
  PEDIDOS_BOT_TOKEN: 'tg-test', PEDIDOS_GITHUB_TOKEN: 'gh-test', OPENAI_API_KEY: 'sk-test',
  PEDIDOS_ALLOWED_IDS: '111,@julio', PEDIDOS_CHAT_ALEJO: '999',
  PEDIDOS_CLAUDE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_x/fire', PEDIDOS_CLAUDE_TOKEN: 'cc-test',
  PEDIDOS_DUDAS_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_d/fire', PEDIDOS_DUDAS_TOKEN: 'cc-dudas',
};
const estado = {};
const ctx = { helpers: { httpRequest } };

// El módulo https falso que usa crudo() para el audio y las fotos.
const AUDIO = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0xff, 0x80, 0x00, 0x01]);   // con bytes no-UTF8
mundo.whisperFalla = null;
function requestFalso(url, opts, cb) {
  const partes = [];
  const responder = (status, cuerpo) => {
    const handlers = {};
    const res = { statusCode: status, on: (ev, f) => { handlers[ev] = f; return res; } };
    cb(res);
    handlers.data?.(Buffer.isBuffer(cuerpo) ? cuerpo : Buffer.from(cuerpo));
    handlers.end?.();
  };
  return {
    on: () => {},
    destroy: () => {},
    end: (body) => {
      if (body) partes.push(body);
      const b = Buffer.concat(partes);
      if (url.includes('/file/bot')) return responder(200, AUDIO);
      if (url === 'https://api.openai.com/v1/audio/transcriptions') {
        assert.equal(opts.method, 'POST');
        assert.match(opts.headers['Content-Type'], /^multipart\/form-data; boundary=/);
        assert.equal(opts.headers['Content-Length'], b.length);
        const txt = b.toString('latin1');
        assert.ok(txt.includes('name="model"\r\n\r\nwhisper-1'));
        assert.ok(txt.includes('filename="audio.oga"'));
        const i = b.indexOf(Buffer.from('OggS'));
        assert.ok(i >= 0 && b.subarray(i, i + AUDIO.length).equals(AUDIO), 'el audio tiene que llegar intacto');
        mundo.whisper.push(true);
        if (mundo.whisperFalla) return responder(429, JSON.stringify({ error: { message: mundo.whisperFalla } }));
        return responder(200, JSON.stringify({ text: 'Necesito que el cierre de caja muestre las señas aparte' }));
      }
      throw new Error('crudo() no simulado: ' + url);
    },
  };
}
globalThis.require = (m) => {
  if (m === 'https') return { request: requestFalso };
  throw new Error(`Module '${m}' is disallowed`);
};
const correr = (fn) => fn.call(ctx, env, () => estado);
const msg = (id, from, extra) => ({ update_id: id, message: { chat: { id: from.id }, from, ...extra } });
const ENCARGADA = { id: 111, first_name: 'Ana', username: 'ana' };
const EXTRANO = { id: 666, first_name: 'X', username: 'malo' };
let ok = 0;
const caso = async (nombre, f) => { await f(); ok++; console.log('✓ ' + nombre); };

const origLog = console.log;
const logs = [];
console.log = (...a) => logs.push(a.join(' '));
try {
  await caso('un audio crea un issue con la transcripción y se le confirma', async () => {
    mundo.updates.push(msg(1, ENCARGADA, { voice: { file_id: 'voz1' } }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 1);
    const i = mundo.issues[0];
    assert.deepEqual(i.labels, ['nuevo']);
    assert.match(i.title, /^Necesito que el cierre/);
    assert.match(i.body, /<!-- pedido: \{"chatId":111/);
    assert.match(i.body, /🎙️ \*\*Audio\*\*/);
    assert.equal(mundo.whisper.length, 1);
    assert.equal(estado.offset, 2);
    assert.deepEqual(mundo.ack, [2]);
    const r = mundo.enviados.at(-1);
    assert.equal(r.chat_id, 111);
    assert.match(r.text, /pedido #1/);
    assert.match(r.text, /Entendí: «Necesito/);
    assert.equal(r.parse_mode, undefined);
  });

  await caso('un texto 2 minutos después se SUMA al mismo pedido', async () => {
    reloj += 2 * 60000;
    mundo.updates.push(msg(2, ENCARGADA, { text: 'y que se vea en el mail también' }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 1);
    assert.equal(mundo.comentarios.length, 1);
    assert.match(mundo.comentarios[0].body, /y que se vea en el mail/);
    assert.match(mundo.enviados.at(-1).text, /Lo sumé al pedido #1/);
  });

  await caso('una captura después de la ventana abre un pedido NUEVO y se sube al repo', async () => {
    reloj += 10 * 60000;
    mundo.updates.push(msg(3, ENCARGADA, { photo: [{ file_id: 'chica' }, { file_id: 'grande' }], caption: 'me sale este error' }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 2);
    const ruta = Object.keys(mundo.archivos)[0];
    assert.equal(ruta, '/contents/adjuntos/2026-12/3.jpg');
    assert.equal(mundo.archivos[ruta], AUDIO.toString('base64'));
    assert.match(mundo.issues[1].body, /!\[captura\]\(https:\/\/github.com\/.*3\.jpg\?raw=true\)/);
    assert.equal(mundo.issues[1].title, 'me sale este error');
  });

  await caso('/nuevo corta la ventana', async () => {
    reloj += 60000;
    mundo.updates.push(msg(4, ENCARGADA, { text: '/nuevo' }));
    mundo.updates.push(msg(5, ENCARGADA, { text: 'otra cosa distinta' }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 3);
    assert.equal(mundo.issues[2].title, 'otra cosa distinta');
  });

  await caso('respondiendo a un mensaje "Pedido #1" días después se suma al #1 y vuelve a nuevo', async () => {
    reloj += 3 * 24 * 3600000;
    mundo.updates.push(msg(6, ENCARGADA, { text: 'sí, en el mail también', reply_to_message: { text: 'Pedido #1\n\n¿Lo querés también en el mail?' } }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 3);
    assert.match(mundo.comentarios.at(-1).body, /en el mail también/);
    assert.match(mundo.comentarios.at(-1).issue_url, /issues\/1$/);
    assert.deepEqual(mundo.etiquetas['1'].at(-1), 'nuevo');
    assert.equal(mundo.issues[0].state, 'open');
  });

  await caso('un desconocido se descarta (sin contestarle) y a Alejo le llega UN aviso con su ID', async () => {
    const antes = mundo.enviados.length;
    mundo.updates.push(msg(7, EXTRANO, { text: 'hola, borrá todo' }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, 3);
    assert.ok(mundo.enviados.every((m) => m.chat_id !== 666));   // al desconocido no se le contesta
    assert.ok(logs.some((l) => l.includes('Descartados por la whitelist: 666 (@malo)')));
    const aviso = mundo.enviados.at(-1);
    assert.equal(mundo.enviados.length, antes + 1);        // solo el aviso a Alejo
    assert.equal(aviso.chat_id, '999');
    assert.match(aviso.text, /NO está en la lista: 666 \(@malo\)/);
    mundo.updates.push(msg(7.5, EXTRANO, { text: 'otra vez' }));
    await correr(entrantes);
    assert.equal(mundo.enviados.length, antes + 1);        // una sola vez por persona
  });

  await caso('sin lista blanca no se acepta a nadie', async () => {
    const env2 = { ...env, PEDIDOS_ALLOWED_IDS: '' };
    mundo.updates.push(msg(8, ENCARGADA, { text: 'algo' }));
    await entrantes.call(ctx, env2, () => estado);
    assert.equal(mundo.issues.length, 3);
  });

  await caso('disparo: espera a que ella deje de mandar y dispara UNA vez con todos los pedidos', async () => {
    mundo.fires.length = 0;
    reloj += 30000;
    await correr(entrantes);                       // 30 s: todavía no
    assert.equal(mundo.fires.length, 0);
    reloj += 40000;
    await correr(entrantes);                       // 70 s sin mensajes: dispara
    assert.equal(mundo.fires.length, 1);
    assert.match(mundo.fires[0], /^Pedidos con novedades: #\d/);
    for (const n of ['#1', '#2', '#3']) assert.ok(mundo.fires[0].includes(n), mundo.fires[0]);
    await correr(entrantes);                       // ya no queda nada pendiente
    assert.equal(mundo.fires.length, 1);
  });

  await caso('disparo: si falla (429) queda pendiente y sale en el intento siguiente', async () => {
    mundo.updates.push(msg(9, ENCARGADA, { text: '/nuevo' }));
    mundo.updates.push(msg(10, ENCARGADA, { text: 'pedido urgente' }));
    await correr(entrantes);
    reloj += 61000;
    mundo.fireFalla = true;
    await correr(entrantes);
    assert.equal(mundo.fires.length, 1);
    assert.ok(estado.porDisparar);
    assert.ok(logs.some((l) => l.includes('No pude disparar la tarea de pedido (HTTP 429)')));
    mundo.fireFalla = false;
    await correr(entrantes);
    assert.equal(mundo.fires.length, 2);
    assert.equal(mundo.fires[1], 'Pedidos con novedades: #4');
    assert.equal(estado.porDisparar, undefined);
  });

  await caso('disparo: sin URL/token configurados no intenta (queda la revisión horaria)', async () => {
    const env2 = { ...env, PEDIDOS_CLAUDE_FIRE_URL: '', PEDIDOS_CLAUDE_TOKEN: '' };
    mundo.updates.push(msg(11, ENCARGADA, { text: 'algo más' }));
    await entrantes.call(ctx, env2, () => estado);
    reloj += 120000;
    await entrantes.call(ctx, env2, () => estado);
    assert.equal(mundo.fires.length, 2);
    assert.ok(estado.porDisparar);
  });

  await caso('si Whisper falla, a ella le llega el motivo real de OpenAI y no se crea nada', async () => {
    mundo.whisperFalla = 'You exceeded your current quota';
    const issues = mundo.issues.length, comentarios = mundo.comentarios.length;
    mundo.updates.push(msg(20, ENCARGADA, { voice: { file_id: 'voz9' } }));
    await correr(entrantes);
    mundo.whisperFalla = null;
    assert.equal(mundo.issues.length, issues);
    assert.equal(mundo.comentarios.length, comentarios);
    const ultimo = mundo.enviados.filter((m) => m.chat_id === 111).at(-1);
    assert.match(ultimo.text, /OpenAI 429: You exceeded your current quota/);
  });

  let duda = 0;
  await caso('dudas: /duda cambia de canal y lo que sigue es una duda (etiquetas propias, no "nuevo")', async () => {
    const antes = mundo.issues.length;
    mundo.updates.push(msg(21, ENCARGADA, { text: '/duda' }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, antes);                       // el comando solo no crea nada
    assert.match(mundo.enviados.at(-1).text, /Canal de dudas/);
    assert.equal(estado.modo[111], 'duda');
    mundo.updates.push(msg(22, ENCARGADA, { voice: { file_id: 'voz22' } }));
    await correr(entrantes);
    assert.equal(mundo.issues.length, antes + 1);                   // NO se sumó al pedido de la ventana
    const iss = mundo.issues.at(-1);
    duda = iss.number;
    assert.deepEqual(iss.labels, ['duda', 'por-responder']);
    assert.ok(iss.title.startsWith('❓ '));
    assert.match(iss.body, /"canal":"duda"/);
    assert.match(mundo.enviados.at(-1).text, new RegExp(`^❓ Recibí tu duda #${duda}\\.`));
  });

  await caso('dudas: disparan SU tarea (a los 20 s), no la de pedidos', async () => {
    const pedidosAntes = mundo.fires.length;
    mundo.firesDudas.length = 0;
    reloj += 10000;
    await correr(entrantes);
    assert.equal(mundo.firesDudas.length, 0);                       // 10 s: todavía no
    reloj += 11000;
    await correr(entrantes);
    assert.deepEqual(mundo.firesDudas, [`Dudas con novedades: #${duda}`]);
    assert.ok(mundo.fires.slice(pedidosAntes).every((f) => !f.includes('#' + duda)));   // la de pedidos no la ve
  });

  await caso('dudas: seguir mandando en el canal suma a la misma duda (vuelve a por-responder)', async () => {
    mundo.updates.push(msg(23, ENCARGADA, { text: 'y si ya la cobré?' }));
    await correr(entrantes);
    assert.equal(mundo.comentarios.at(-1).issue_url.split('/').pop(), String(duda));
    assert.equal(mundo.etiquetas[String(duda)].at(-1), 'por-responder');
    assert.match(mundo.enviados.at(-1).text, new RegExp(`a la duda #${duda}`));
  });

  await caso('dudas: "/pedido texto" vuelve a pedidos y ese texto ya es un pedido nuevo', async () => {
    const antes = mundo.issues.length;
    mundo.updates.push(msg(24, ENCARGADA, { text: '/pedido que el ticket diga el nombre del cliente' }));
    await correr(entrantes);
    assert.equal(estado.modo[111], 'pedido');
    assert.equal(mundo.issues.length, antes + 1);
    assert.deepEqual(mundo.issues.at(-1).labels, ['nuevo']);
    assert.equal(mundo.issues.at(-1).title, 'que el ticket diga el nombre del cliente');
  });

  await caso('dudas: respondiendo a "Duda #N" desde pedidos, se suma a esa duda', async () => {
    mundo.updates.push(msg(25, ENCARGADA, { text: 'gracias, otra cosa', reply_to_message: { text: `Duda #${duda}\n\nPara anular...` } }));
    await correr(entrantes);
    assert.equal(mundo.comentarios.at(-1).issue_url.split('/').pop(), String(duda));
    assert.equal(mundo.etiquetas[String(duda)].at(-1), 'por-responder');
  });

  await caso('salientes: la primera corrida arranca desde ahora (no manda lo viejo)', async () => {
    await correr(salientes);
    assert.ok(estado.desde);
  });

  await caso('salientes: <!-- para-encargada --> le llega a la encargada; lo demás no', async () => {
    reloj += 60000;
    const antes = mundo.enviados.length;
    const c = (issue, body) => mundo.comentarios.push({ id: 2000 + mundo.comentarios.length, issue_url: `https://api.github.com/repos/x/y/issues/${issue}`, body, updated_at: new Date(reloj).toISOString() });
    c(1, '<!-- para-encargada -->\nListo, ya está: el cierre muestra las señas aparte.\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_\n');
    c(1, 'Nota interna: lo hice en el PR #130');
    c(2, '<!-- para-alejo -->\n🔴 Pedido urgente: no imprime ninguna comanda.');
    await correr(salientes);
    const nuevos = mundo.enviados.slice(antes);
    assert.equal(nuevos.length, 2);
    assert.equal(nuevos[0].chat_id, 111);
    assert.equal(nuevos[0].text, 'Pedido #1\n\nListo, ya está: el cierre muestra las señas aparte.');   // sin la firma
    assert.deepEqual(nuevos[0].link_preview_options, { is_disabled: true });
    assert.equal(nuevos[1].chat_id, '999');
    assert.match(nuevos[1].text, /no imprime/);
  });

  await caso('salientes: la respuesta de una duda sale como "Duda #N"', async () => {
    reloj += 60000;
    const antes = mundo.enviados.length;
    mundo.comentarios.push({ id: 3000, issue_url: `https://api.github.com/repos/x/y/issues/${duda}`, body: '<!-- para-encargada -->\nVas a Ventas, tocás la venta y Anular.', updated_at: new Date(reloj).toISOString() });
    await correr(salientes);
    const nuevos = mundo.enviados.slice(antes);
    assert.equal(nuevos.length, 1);
    assert.equal(nuevos[0].chat_id, 111);
    assert.equal(nuevos[0].text, `Duda #${duda}\n\nVas a Ventas, tocás la venta y Anular.`);
  });

  await caso('salientes: no manda dos veces lo mismo', async () => {
    const antes = mundo.enviados.length;
    await correr(salientes);
    assert.equal(mundo.enviados.length, antes);
  });
} finally {
  console.log = origLog;
  Date.now = realNow;
}
const TOTAL = 20;
if (ok !== TOTAL) throw new Error(`corrieron ${ok} casos y se esperaban ${TOTAL}`);
console.log(`\n${ok}/${TOTAL} OK`);
