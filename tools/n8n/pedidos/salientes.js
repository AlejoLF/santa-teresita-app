// ── Respuestas salientes: comentario en el issue → Telegram ──
//
// La sesión de Claude Code que procesa los pedidos NO tiene el token del bot
// (a propósito: queda sólo en S1). Para hablarle a la encargada deja un
// comentario en el issue que EMPIEZA con una de estas marcas:
//
//   <!-- para-encargada -->   → se le manda al chat que abrió el pedido
//   <!-- para-alejo -->       → se le manda a PEDIDOS_CHAT_ALEJO (avisos rojos)
//
// Todo lo que sigue a la marca se manda tal cual, como texto plano. Este nodo
// lo levanta en el minuto siguiente.
//
// Sólo pueden comentar en el repo los colaboradores (es privado), así que la
// marca no la puede poner un desconocido.

// Bases sobreescribibles SOLO para probar el workflow en un n8n de verdad contra
// un servidor falso (ver test.mjs / la nota en workflows/pedidos-encargada.md).
// En S1 no se setean: quedan los servicios reales.
const TG_BASE = String($env.PEDIDOS_TELEGRAM_BASE || 'https://api.telegram.org');
const GH_BASE = String($env.PEDIDOS_GITHUB_BASE || 'https://api.github.com');
const est = $getWorkflowStaticData('global');
const env = $env;
const token = env.PEDIDOS_BOT_TOKEN;
const ghToken = env.PEDIDOS_GITHUB_TOKEN;
if (!token || !ghToken) throw new Error('Faltan PEDIDOS_BOT_TOKEN / PEDIDOS_GITHUB_TOKEN en el entorno de n8n');
const REPO = env.PEDIDOS_REPO || 'AlejoLF/santa-teresita-pedidos';
const CHAT_ALEJO = String(env.PEDIDOS_CHAT_ALEJO || '').trim();
const h = this.helpers;

async function gh(path, qs) {
  return h.httpRequest({
    url: `${GH_BASE}${path}`,
    qs,
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'sta-pedidos-bot',
    },
    json: true,
    timeout: 30000,
  });
}

// Primera corrida: arranca desde AHORA. Sin esto, instalar el bot mandaría de
// golpe todos los comentarios viejos del repo.
if (!est.desde) {
  est.desde = new Date(Date.now()).toISOString();
  est.enviados = [];
  return [];
}
est.enviados = est.enviados || [];

let comentarios;
try {
  comentarios = await gh(`/repos/${REPO}/issues/comments`, {
    since: est.desde, sort: 'created', direction: 'asc', per_page: 50,
  });
} catch (e) {
  console.log('No pude leer los comentarios de GitHub: ' + (e.message ?? e));
  return [];
}

const chatDeIssue = {};
const salida = [];
let ultimo = est.desde;
for (const c of comentarios || []) {
  // `since` filtra por updated_at: un comentario editado vuelve a aparecer.
  // La lista de ids enviados evita mandarlo dos veces.
  if (c.updated_at > ultimo) ultimo = c.updated_at;
  if (est.enviados.includes(c.id)) continue;
  const cuerpo = String(c.body ?? '');
  const m = cuerpo.match(/^\s*<!--\s*para-(encargada|alejo)\s*-->\s*/);
  if (!m) continue;
  const texto = cuerpo.slice(m[0].length).trim();
  if (!texto) continue;
  const numero = Number(String(c.issue_url).split('/').pop());

  let chatId = null;
  if (m[1] === 'alejo') {
    if (!CHAT_ALEJO) {
      console.log(`Aviso para Alejo en #${numero} sin PEDIDOS_CHAT_ALEJO configurado: no se manda.`);
      est.enviados.push(c.id);
      continue;
    }
    chatId = CHAT_ALEJO;
  } else {
    if (!(numero in chatDeIssue)) {
      try {
        const issue = await gh(`/repos/${REPO}/issues/${numero}`);
        const meta = String(issue.body ?? '').match(/<!--\s*pedido:\s*(\{.*?\})\s*-->/);
        chatDeIssue[numero] = meta ? JSON.parse(meta[1]).chatId : null;
      } catch (e) {
        console.log(`No pude leer el issue #${numero}: ` + (e.message ?? e));
        continue;   // se reintenta el minuto que viene (no se marca enviado)
      }
    }
    chatId = chatDeIssue[numero];
    if (!chatId) {
      console.log(`El issue #${numero} no tiene el bloque <!-- pedido: --> con el chatId: no sé a quién mandarle.`);
      est.enviados.push(c.id);
      continue;
    }
  }

  try {
    await h.httpRequest({
      method: 'POST',
      url: `${TG_BASE}/bot${token}/sendMessage`,
      body: { chat_id: chatId, text: (`Pedido #${numero}\n\n` + texto).slice(0, 4000) },
      json: true,
      timeout: 20000,
    });
    est.enviados.push(c.id);
    salida.push({ json: { issue: numero, a: m[1], comentario: c.id } });
  } catch (e) {
    // No se marca como enviado: vuelve a intentarse en el próximo minuto.
    console.log(`No pude mandar el comentario ${c.id} de #${numero}: ` + (e.message ?? e));
  }
}
// Sólo los últimos 500 ids: alcanza de sobra para cubrir ediciones recientes.
est.enviados = est.enviados.slice(-500);
// Se avanza al último visto MENOS un margen chico, por si GitHub entrega un
// comentario con un timestamp apenas anterior al último procesado.
est.desde = new Date(Math.max(new Date(est.desde).getTime(), new Date(ultimo).getTime() - 60000)).toISOString();
return salida;
