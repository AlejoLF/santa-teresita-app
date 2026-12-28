import { EstadoVenta, type Prisma } from '@sta/db';

/**
 * Qué pagos cuentan en el cierre de UNA caja (sesión).
 *
 * Hasta el 28/12/2026 la regla era "los pagos de las ventas finalizadas de esta
 * sesión": cada venta tenía todos sus pagos en la misma caja. La SEÑA de un
 * encargo la rompe: el mismo pedido tiene un pago el día que dejan la seña y
 * otro el día del retiro, cada uno en la caja de su día.
 *
 * Por eso el pago guarda `sesionCajaId` (la caja en la que entró):
 *   - con caja propia → cuenta en ESA caja, sin importar dónde quedó su venta
 *     ni si la venta ya se finalizó (la seña se cobra con el encargo abierto)
 *     o se anuló (la seña no se devuelve);
 *   - sin caja propia (todos los pagos viejos y las ventas comunes) → como
 *     siempre: la caja de su venta, sólo si la venta está finalizada.
 *
 * `venta` agrega condiciones sobre la venta en las dos ramas (p. ej. excluir
 * DELIVERATE, cuyo efectivo no entra al cajón).
 */
export function wherePagosDeSesion(
  sesionId: string,
  venta?: Prisma.VentaWhereInput,
): Prisma.PagoWhereInput {
  return {
    estado: 'CONFIRMADO',
    OR: [
      { sesionCajaId: sesionId, ...(venta && { venta }) },
      {
        sesionCajaId: null,
        venta: { ...(venta ?? {}), sesionCajaId: sesionId, estado: EstadoVenta.FINALIZADA },
      },
    ],
  };
}
