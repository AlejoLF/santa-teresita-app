import type { NombreIcono } from './trazos';

/**
 * Qué icono corresponde a cada emoji.
 *
 * En el código (y en la base: las categorías y los modificadores guardan el
 * suyo) se sigue escribiendo el emoji; al dibujar la pantalla, `jsx-runtime.ts`
 * lo cambia por el icono de esta tabla. Un emoji que no está acá se ve tal cual.
 */
const TABLA: Record<string, NombreIcono> = {
  // Áreas y navegación
  '🏠': 'inicio', '📊': 'panel', '📈': 'grafico', '🧾': 'recibo', '💸': 'movimientos', '💵': 'billete',
  '💰': 'billetera', '📑': 'facturas', '📋': 'catalogo', '👥': 'personas', '👤': 'persona', '🤝': 'clientes',
  '🏢': 'edificio', '📦': 'caja', '🛵': 'moto', '🏪': 'tienda', '📱': 'celular', '⚙': 'ajustes',
  '🛠': 'controles', '🧩': 'piezas', '🔌': 'enchufe', '☰': 'menu',
  // Tiempo
  '🕐': 'reloj', '🕒': 'reloj', '🕓': 'reloj', '⏱': 'cronometro', '⏰': 'alarma', '📅': 'calendario',
  '🗓': 'calendario', '⏳': 'espera', '🌅': 'amanecer', '🌆': 'atardecer',
  // Plata
  '💳': 'tarjeta', '🏦': 'banco', '🏧': 'banco', '🪙': 'moneda', '💚': 'cobrar', '⚖': 'balanza',
  '🛒': 'carrito', '🎁': 'regalo', '🏷': 'etiqueta',
  // Comunicación
  '📞': 'telefono', '💬': 'chat', '📧': 'mail', '✉': 'mail', '✈': 'telegram', '🎙': 'microfono',
  '📷': 'camara', '🖼': 'imagen', '🔔': 'campana', '🌐': 'web', '🗺': 'mapa', '📍': 'pin',
  // Acciones y objetos
  '🔍': 'lupa', '🔎': 'lupa', '🖨': 'impresora', '🗑': 'tacho', '✏': 'lapiz', '✎': 'lapiz', '📝': 'nota',
  '📄': 'hoja', '📁': 'carpeta', '🗂': 'carpeta', '💾': 'guardar', '🔒': 'candado', '🔓': 'candadoAbierto',
  '👁': 'ojo', '🙈': 'ojoTachado', '🔄': 'actualizar', '↩': 'deshacer', '⌫': 'borrar', '➕': 'mas', '➖': 'menos',
  // Estados
  '✓': 'check', '✔': 'check', '✅': 'checkCirculo', '✕': 'cruz', '✗': 'cruz', '⚠': 'aviso', '🚨': 'alerta',
  'ℹ': 'info', '❓': 'pregunta', '🚫': 'prohibido', '✨': 'brillos', '🎉': 'brillos', '⭐': 'estrella',
  '★': 'estrella', '🔥': 'fuego', '🟢': 'punto', '🟡': 'punto', '🔴': 'punto',
  // Flechas
  '→': 'derecha', '←': 'izquierda', '↑': 'arriba', '↓': 'abajo', '↔': 'vaiven', '↳': 'subitem', '↵': 'enter',
  '▾': 'desplegar', '▼': 'desplegar', '▲': 'plegar', '▴': 'plegar', '▸': 'abrir', '▶': 'abrir', '◀': 'volver', '⏮': 'anterior',
  // Comida
  '🍝': 'pasta', '🍳': 'cocina', '🥫': 'frasco', '🥟': 'pasta', '🥧': 'tarta', '🥮': 'tarta', '🎂': 'torta',
  '🍰': 'postre', '🍕': 'pizza', '🥤': 'bebida', '🍷': 'vino', '🧴': 'botella', '🥖': 'pan', '🧀': 'queso',
  '🌶': 'picante', '🍅': 'tomate', '🥩': 'carne', '🍗': 'pollo', '🍤': 'camaron', '🥬': 'verdura', '🧂': 'sal',
  '🍽': 'cubiertos', '📏': 'regla',
  // Sistemas de teléfono
  '🤖': 'android', '🍎': 'manzana',
};

/** El semáforo de los pedidos es lo único que conserva su color. */
export const COLOR_PUNTO: Record<string, string> = {
  '🟢': 'text-basil-600',
  '🟡': 'text-saffron-600',
  '🔴': 'text-pomodoro-600',
};

const VARIACION = '\uFE0F';
const SIMBOLOS = Object.keys(TABLA).join('|');
/** Con o sin el «selector de variación» que agregan algunos teclados. */
const PATRON = new RegExp(`(${SIMBOLOS})${VARIACION}?`, 'u');
const PATRON_GLOBAL = new RegExp(`(${SIMBOLOS})${VARIACION}?`, 'gu');

export const tieneIcono = (texto: string): boolean => PATRON.test(texto);

export type Pedazo = string | { emoji: string; nombre: NombreIcono };

/** «🖨 Imprimir» → [icono impresora, " Imprimir"] */
export function separarIconos(texto: string): Pedazo[] {
  const pedazos: Pedazo[] = [];
  let desde = 0;
  for (const m of texto.matchAll(PATRON_GLOBAL)) {
    if (m.index > desde) pedazos.push(texto.slice(desde, m.index));
    desde = m.index + m[0].length;
    const emoji = m[1]!;
    // El globito genérico pasa a ser el logo cuando al lado dice WhatsApp.
    const nombre = emoji === '💬' && /^\s*whatsapp/i.test(texto.slice(desde)) ? 'whatsapp' : TABLA[emoji]!;
    pedazos.push({ emoji, nombre });
  }
  if (desde < texto.length) pedazos.push(texto.slice(desde));
  return pedazos;
}

/** Para donde sólo entra texto (un <option>, un placeholder): saca los emojis. */
export const sinIconos = (texto: string): string =>
  tieneIcono(texto)
    ? texto.replace(PATRON_GLOBAL, (todo, emoji: string) => (/[→←↑↓↔✓]/.test(emoji) ? todo : '')).trimStart()
    : texto;
