# Mercado Pago Point — integración con el POS (referencia + plan)

> Estado (14/12/2026): **relevamiento hecho, sin código todavía.** Este doc
> transcribe la API nueva de *Orders* para Point (la de *Payment Intents* es la
> vieja: no usarla) y deja el plan. Fuentes: referencia
> `mercadopago.com.br/developers/en/reference/in-person-payments/point/*` y guía
> `mercadopago.com.ar/developers/es/docs/mp-point/*`.
> Relevamiento de los posnets del local: [POSNETS.md](POSNETS.md) (el Point
> Smart A910 es el único con API pública: por eso va primero).

## Qué resuelve

La cajera cobra desde el POS → el importe aparece solo en el Point → Mercado
Pago avisa por webhook → la venta queda cobrada con el medio real (crédito /
débito / QR, marca, cuotas, últimos 4) y con el id del pago de MP para
conciliar contra la liquidación. Se terminan los montos mal tipeados y el
cuadre manual.

## Piezas de la API (base `https://api.mercadopago.com`, `Authorization: Bearer <ACCESS_TOKEN>`)

| Qué | Método y ruta | Notas |
|-|-|-|
| Listar terminales | `GET /terminals/v1/list?limit&offset&store_id&pos_id` | id = `<TIPO>__<SERIE>`, p. ej. `PAX_A910__…` (doble guión bajo; la serie está en la etiqueta de atrás). `operating_mode`: `PDV` · `STANDALONE` (default) · `SELF_SERVICE` · `UNDEFINED` |
| Modo de la terminal | `PATCH /terminals/v1/setup` `{ "terminals": [{ "id", "operating_mode": "PDV" }] }` | Después reiniciar el Point y verificar *Más opciones → Configuraciones → Modo de vinculación = Punto de Venta (PDV)*. Error 412: un solo PDV por caja |
| Crear sucursal | `POST /users/{user_id}/stores` | `name`, `location` obligatoria (dirección + lat/lng), `external_id` |
| Crear caja | `POST /v2/pos` (`X-Idempotency-Key`) | `name`, `store_id` o `external_store_id`, `external_id`. **Una terminal por caja y una caja por terminal** |
| Cobrar | `POST /v1/orders` (`X-Idempotency-Key` obligatorio) | ver abajo |
| Consultar | `GET /v1/orders/{id}` | sólo < 3 meses; MP pide no pollear: usar webhooks |
| Cancelar | `POST /v1/orders/{id}/cancel` (`X-Idempotency-Key`) | `created` → 200 al toque. `at_terminal` → header `x-allow-cancelable-status: at_terminal`, responde 202 y lo confirma el webhook |
| Devolver | `POST /v1/orders/{id}/refund` (`X-Idempotency-Key`, body `{}` = total) | sólo `processed`; hasta 90 días con tarjeta física |
| Simular (pruebas) | `POST /v1/orders/{id}/events` `{ "status": "processed", "payment_method_type": "credit_card", "installments": 1, "payment_method_id": "visa", "status_detail": "accredited" }` | sólo con credenciales de prueba; terminal virtual `…__SBX0000001` |

La terminal tiene que estar **asociada a una sucursal y a una caja** (se hace
en la app de Mercado Pago escaneando el QR del Point). Con `terminal_id` solo
no alcanza.

### Crear la orden

```json
{
  "type": "point",
  "external_reference": "<id de la venta, sin datos personales, ≤64, [A-Za-z0-9_-]>",
  "expiration_time": "PT10M",
  "transactions": { "payments": [{ "amount": "18070.00" }] },
  "config": { "point": { "terminal_id": "PAX_A910__XXXXXXXX", "print_on_terminal": "no_ticket" } },
  "description": "Santa Teresita — Venta #24760"
}
```

- `expiration_time`: de `PT30S` a `PT3H` (default 15 min).
- `print_on_terminal`: `seller_ticket` (default) o `no_ticket` en PDV.
- `config.payment_method.default_type` (`debit_card`, `credit_card`, `qr`…) y
  cuotas: opcional; las cuotas preconfiguradas las habilita el comercial de MP.
- Errores a manejar: **409 `already_queued_order_for_terminal`** (el Point ya
  tiene una orden: terminarla o cancelarla), 403 terminal ajena, 404 caja
  inexistente, 400 monto inválido / mínimo.

### Estados de la orden

`created` (todavía no la tomó el Point) → `at_terminal` (está en pantalla) →
`processed` (cobrada) · `failed` (rechazada: emisor, datos, riesgo) ·
`canceled` (API o terminal) · `expired` · `refunded` · `action_required`
(PDV: confirmar en la terminal; se concilia a mano).

En el pago (`transactions.payments[]`): `id` (PAY…), `amount`, `paid_amount`,
`status_detail` (`accredited`, `rejected_by_issuer`, `insufficient_amount`,
`high_risk`…), `payment_method { type, id (marca), installments }`,
`card { first_digits, last_digits }`.

### Webhook (tópico **Order (Mercado Pago)**)

- Se configura en *Tus integraciones → la app → Webhooks → Modo productivo*
  (también para probar con la cuenta de prueba). Genera la **clave secreta**.
- Llega `POST <url>?data.id=ORD…&type=order` con `action`: `order.processed`,
  `order.canceled`, `order.refunded`, `order.failed`, `order.expired`,
  `order.action_required`. Responder 2xx en < 22 s (si no, reintenta).
- Firma: header `x-signature: ts=<ts>,v1=<hex>` + `x-request-id`. Se valida
  con HMAC-SHA256 de la clave secreta sobre
  `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (el `data.id` en
  minúsculas). Rechazar si no coincide.
- El aviso trae el id; la verdad se lee con `GET /v1/orders/{id}`.

## Plan para Santa Teresita

**Arquitectura** (igual que RAPPI: el secreto vive sólo en la nube):

- El Access Token y la clave del webhook van en Railway (`MP_ACCESS_TOKEN`,
  `MP_WEBHOOK_SECRET`). **Nunca en las cajas** (pendiente C4 de seguridad) ni
  en el chat.
- La caja pide "cobrar con Point" → la API de la nube crea la orden con
  `external_reference` = id de la venta → el webhook llega a la nube → se
  registra el pago en la venta (Supabase, donde escriben las cajas) → la
  pantalla de cobro de la caja lo ve y cierra la venta.
- Config por caja: qué terminal usa cada caja (`terminal_id`).

**Pasos:**

1. Dueño: con la cuenta MP del local, *Tus integraciones → Crear aplicación*
   (pagos presenciales / Point). Cargar las credenciales **de prueba** en
   Railway.
2. Código: cliente MP (crear / consultar / cancelar / devolver orden, listar
   terminales, modo), webhook firmado, botón "Cobrar con Point" en el cobro
   con estado en vivo (esperando en el Point / cobrado / rechazado → elegir otro
   medio / cancelar), y la venta cerrada con el medio real.
3. Pruebas con la terminal virtual y `/events` (cobrado, rechazado, vencido,
   cancelado, devuelto).
4. Producción: activar credenciales de producción, crear sucursal y cajas,
   asociar cada Point (QR), pasarlo a **PDV** con el local cerrado, primer
   cobro real chico.

**Pendiente de confirmar** (no lo dice la doc): si en modo PDV la cajera
todavía puede cobrar a mano en el Point. Hay que probarlo antes de pasar el
equipo: si no se puede, la caja necesita un "plan B" (volver a STANDALONE).

## Aparte: Mercado Pago Delivery

La misma referencia publica la API de **Mercado Pago Delivery** (los pedidos de
comida de la app de Mercado Libre / Mercado Pago): aceptar / cancelar pedido,
cupón, motivos de cancelación, importar catálogo, tiendas y estado de la tienda
(`/proximity-integration/...`). Es el canal "MERCADO_LIBRE" del puente de
canales; se integra con el mismo molde que RAPPI. Ver la consulta del 03/12 en
el historial: el acceso lo habilita el contacto comercial de MP.
