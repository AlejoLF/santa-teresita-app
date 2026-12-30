/** Nombre del canal de venta para mostrar en pantalla. */
const NOMBRES: Record<string, string> = {
  MOSTRADOR: 'Mostrador',
  TELEFONO: 'Teléfono',
  WHATSAPP: 'WhatsApp',
  WEB: 'Web',
  RAPPI: 'RAPPI',
  PEDIDOS_YA: 'Pedidos Ya',
  MERCADO_LIBRE: 'Mercado Libre',
  DELIVERATE: 'DELIVERATE',
};

export function nombreCanal(canal: string): string {
  if (NOMBRES[canal]) return NOMBRES[canal];
  const s = canal.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
