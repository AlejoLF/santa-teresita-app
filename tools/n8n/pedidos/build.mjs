// Arma tools/n8n/workflow-pedidos.json a partir de entrantes.js y salientes.js.
//
// El código vive en archivos .js (y no pegado adentro del JSON, como el bot de
// facturas) para poder leerlo, diffearlo y probarlo con test.mjs. Si tocás un
// .js, corré esto y commiteá también el JSON:
//
//   node tools/n8n/pedidos/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const code = (f) => readFileSync(join(aqui, f), 'utf8');

const wf = {
  // Id fijo: setup-pedidos.ps1 lo publica por id, y re-importar ACTUALIZA el
  // workflow en vez de duplicarlo.
  id: 'staPedidosEnc01',
  name: 'Pedidos de la encargada (Telegram → Claude Code)',
  nodes: [
    {
      // Cada 20 s y no cada minuto: es un chat, la confirmación "Anotado" tiene
      // que llegar enseguida. getUpdates y la lista de comentarios son baratos
      // (GitHub: ~180 consultas/hora de 5.000 permitidas).
      parameters: { rule: { interval: [{ field: 'seconds', secondsInterval: 20 }] } },
      name: 'Cada 20 segundos',
      type: 'n8n-nodes-base.scheduleTrigger',
      typeVersion: 1.2,
      position: [-400, 300],
    },
    {
      parameters: { jsCode: code('entrantes.js') },
      name: 'Pedidos entrantes',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [-160, 200],
    },
    {
      parameters: { jsCode: code('salientes.js') },
      name: 'Respuestas salientes',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [-160, 420],
    },
  ],
  connections: {
    'Cada 20 segundos': {
      main: [[
        { node: 'Pedidos entrantes', type: 'main', index: 0 },
        { node: 'Respuestas salientes', type: 'main', index: 0 },
      ]],
    },
  },
  settings: {
    executionOrder: 'v1',
    saveDataErrorExecution: 'all',
    // Los audios transcriptos son lo único que se guarda: con 'none' en los
    // éxitos no queda en la base de n8n el texto de cada pedido para siempre.
    saveDataSuccessExecution: 'none',
    timezone: 'America/Argentina/Buenos_Aires',
  },
  active: false,
};

const destino = join(aqui, '..', 'workflow-pedidos.json');
writeFileSync(destino, JSON.stringify(wf, null, 2) + '\n');
console.log('OK ' + destino);
