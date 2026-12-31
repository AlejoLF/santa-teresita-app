/**
 * NOVEDADES — el "qué cambió" que ve el personal al abrir la app después de
 * una actualización.
 *
 * ────────────────────────────────────────────────────────────────────────
 *  CÓMO AGREGAR NOVEDADES EN CADA RELEASE  (hacelo SIEMPRE, es el punto)
 * ────────────────────────────────────────────────────────────────────────
 *  1. Agregá una entrada NUEVA arriba de todo del array (la primera es la
 *     que se muestra).
 *  2. `version` tiene que coincidir con la versión que va a publicar el
 *     workflow *Release Desktop* (hoy bumpea alpha.N → alpha.N+1).
 *  3. Escribí `cambios` para la encargada y las empleadas, NO para
 *     programadores: qué van a notar ellas usando el sistema. Nada de
 *     nombres de archivos, endpoints ni jerga.
 *
 * El cartel se muestra una sola vez por versión: se compara `version` de la
 * primera entrada contra lo guardado en localStorage. Deliberadamente NO
 * usamos el endpoint /version del API: en la nube (Railway) devuelve 'dev'
 * porque STA_DESKTOP_VERSION sólo existe dentro del .exe, así que el aviso
 * no volvería a aparecer nunca en la web. Atarlo al changelog del bundle
 * hace que funcione igual en las cajas y en el celular.
 */

export interface Novedad {
  /** Debe coincidir con la versión publicada (ej. '2.0.0-alpha.57'). */
  version: string;
  /** Fecha legible que se muestra bajo el título (ej. '27 de julio'). */
  fecha: string;
  /** Titular corto y humano. */
  titulo: string;
  /** Qué van a notar. Una línea por cambio, en criollo. */
  cambios: string[];
}

export const NOVEDADES: Novedad[] = [
  {
    version: '2.0.0-alpha.88',
    fecha: '31 de diciembre',
    titulo: 'Facturas de compra con foto',
    cambios: [
      'En "Facturas de compra" hay un botón nuevo: "Cargar facturas con foto" 📷. Elegís una o varias fotos y el programa las lee solo. Después hay que revisarlas y aceptarlas, como siempre.',
      'Si una foto no se puede leer, podés reintentar o completar la factura a mano.',
      'En la lista, las facturas con foto tienen un dibujo 🖼 al lado del nombre: tocalo para verla.',
      'Al abrir una factura, la foto aparece al lado de los datos para corregir sin buscar el papel. Se acerca con doble clic o con la lupa 🔍 y se mueve arrastrando.',
      'A las facturas viejas se les puede agregar la foto con "Agregar la foto".',
      'Si una factura ya tiene pagos, debajo del aviso está "Ir a los pagos adjuntos": ahí se corrigen o se eliminan para poder editarla. Al eliminar un pago, la plata vuelve a la cuenta de la que salió.',
      'En el Inicio, lo vendido y cómo se cobró están juntos en un mismo recuadro. Aportes y egresos van en otro, en verde y en rojo.',
    ],
  },
  {
    version: '2.0.0-alpha.87',
    fecha: '30 de diciembre',
    titulo: 'Diseño nuevo y Asistente dentro del programa',
    cambios: [
      'El programa tiene diseño nuevo, con el logo oficial y dibujos propios. Los botones siguen en el mismo lugar y todo se usa igual que antes.',
      'Ahora hay modo claro y modo oscuro. Se elige arriba a la derecha (en el celular, en "Más opciones") y queda guardado en cada equipo. Los tickets salen igual que siempre.',
      'En el celular la pantalla ya no se agranda al tocarla dos veces, y la app se puede instalar: en la pantalla de ingreso tocá el botón 📱.',
      'Al cargar un pedido, la opción "Mostrador" ahora se llama "Local". Es lo mismo. La impresora se sigue llamando Mostrador.',
      'Nueva pantalla "Asistente" en el menú de Admin. Tiene dos pestañas: Pedidos (cambios o arreglos que quieras en el programa) y Dudas (preguntas de cómo se usa).',
      'Podés escribir, grabar un audio con el botón 🎙️ o adjuntar una captura con 📷. La respuesta aparece en la misma conversación, en un par de minutos.',
      'Es lo mismo que el bot de Telegram: lo que mandás por un lado aparece en el otro. Seguí usando el que te quede más cómodo.',
      'Cuando llega una respuesta nueva, en el menú aparece un número rojo al lado de "Asistente".',
    ],
  },
  {
    version: '2.0.0-alpha.86',
    fecha: '28 de diciembre',
    titulo: 'Mejora de seguridad',
    cambios: [
      'Reforzamos la seguridad del programa de la impresora. No cambia nada en cómo usan el sistema: todo sigue igual.',
    ],
  },
  {
    version: '2.0.0-alpha.85',
    fecha: '28 de diciembre',
    titulo: 'Encargos: seña y detalle para preparar',
    cambios: [
      'Nuevo botón "Imprimir detalle" arriba en Encargos: elegís el día y salen 2 tickets. El primero trae todo lo que hay que hacer ese día sumado (de mayor a menor cantidad, o de la A a la Z), sin importar para quién es. El segundo trae los encargos uno por uno, por horario, para armar cada pedido.',
      'El detalle deja afuera los encargos anulados y los ya retirados (si querés, podés incluir los retirados).',
      'Al cargar un encargo podés tocar "Deja seña": ponés cuánto deja el cliente y con qué paga. El monto lo escribís vos cada vez.',
      'También podés dejar (o sumar) una seña desde un encargo ya cargado: abrilo y tocá "Deja seña".',
      'La seña entra en la caja del día en que la dejan. Cuando el cliente retira, "Cobrar el resto" te pide sólo lo que falta, y eso entra en la caja de ese día.',
      'En la lista los encargos señados dicen "Señado", con cuánto dejaron y cuánto resta. La comanda también lo trae.',
      'Si el encargo se anula, la seña no se devuelve: queda en la caja del día en que entró.',
    ],
  },
  {
    version: '2.0.0-alpha.84',
    fecha: '5 de diciembre',
    titulo: 'Pedidos de RAPPI directo al sistema',
    cambios: [
      'Los pedidos de RAPPI entran solos al sistema: se crea la venta, se acepta en RAPPI y sale la comanda, sin cargar nada a mano.',
      'La comanda de RAPPI trae todo lo que eligió el cliente: relleno, salsa y tipo de pasta debajo de cada plato.',
      'Los productos de RAPPI cuentan como los nuestros en las estadísticas (con el precio de RAPPI). La "Picada para 2" de RAPPI cuenta como 2 picadas.',
      'Si cargás a mano una venta de RAPPI, Pedidos Ya o Mercado Libre, la comanda sale en todas las comanderas que tienen ese canal marcado en Impresoras.',
    ],
  },
  {
    version: '2.0.0-alpha.83',
    fecha: '23 de noviembre',
    titulo: 'Email del cierre: arreglo',
    cambios: [
      'El email del cierre vuelve a salir en el momento desde la caja, como antes. Si cerrás el programa enseguida, igual sale: queda guardado y lo termina de mandar el servidor del local.',
      'Los emails que se pidieron desde el celular y no llegaban ahora salen solos.',
    ],
  },
  {
    version: '2.0.0-alpha.82',
    fecha: '23 de noviembre',
    titulo: 'El email del cierre de caja ya no se pierde',
    cambios: [
      'Cuando cerrás la caja o tocás "Enviar por email", el envío queda guardado y lo manda el servidor del local. Podés cerrar el programa enseguida: el email sale igual.',
      'Desde el celular también se puede enviar el cierre por email (antes daba error de conexión).',
      'Si el correo falla, se reintenta solo. En Cierres de caja ves si el email está en cola, si ya salió o qué error tuvo.',
    ],
  },
  {
    version: '2.0.0-alpha.81',
    fecha: '23 de noviembre',
    titulo: 'Comanda de RAPPI más corta',
    cambios: [
      'La comanda de RAPPI ya no trae la parte de "Verifica los productos": después del total sugerido a facturar va el nombre del cliente, el ID, el restaurante y el número de pedido.',
    ],
  },
  {
    version: '2.0.0-alpha.80',
    fecha: '22 de noviembre',
    titulo: 'Comanda de RAPPI igual al ticket de RAPPI',
    cambios: [
      'Los pedidos de RAPPI salen con el mismo formato del ticket de RAPPI (cliente, ID, detalle con precios, total sugerido a facturar y la lista para verificar los productos), pero todo en un solo papel.',
      'Si el pedido es para retirar o está programado, la comanda lo dice arriba.',
      'Las comandas ahora muestran la hora argentina (antes salían con 3 horas de más).',
    ],
  },
  {
    version: '2.0.0-alpha.79',
    fecha: '14 de noviembre',
    titulo: 'Buscador en proveedores',
    cambios: [
      'En Insumos y proveedores hay un botón "Buscar facturas y pagos": buscás por proveedor, número de factura, monto, cuenta o referencia, y filtrás por tipo, estado y fecha, igual que en Aportes y egresos. Se puede exportar a Excel.',
      'Adentro de cada proveedor está el mismo buscador, sólo con lo de ese proveedor.',
      'En Aportes y egresos ahora aparecen los pagos a proveedores cuando buscás por el nombre del proveedor o por el número de factura (antes sólo si estaba escrito en la aclaración).',
      'Los pagos viejos repartidos en varias cuentas ahora aparecen al filtrar por cuenta.',
    ],
  },
  {
    version: '2.0.0-alpha.78',
    fecha: '14 de noviembre',
    titulo: 'Saldos de proveedores arreglados',
    cambios: [
      'El saldo de cada proveedor ahora da lo mismo en la lista y adentro de la ficha.',
      'Los pagos viejos que se hicieron sin factura (antes de cargar facturas en el sistema) ya no aparecen como saldo a favor: se muestran aparte, como ya saldados.',
      'Si pagás a un proveedor por el monto exacto de una de sus facturas, esa factura se marca sola como pagada, aunque no la hayas tildado.',
      'En Insumos → Proveedores aparece un aviso para dejar al día las facturas que ya estaban pagadas pero seguían como pendientes. Revisás la lista y tocás "Aplicar lo tildado".',
    ],
  },
  {
    version: '2.0.0-alpha.77',
    fecha: '18 de octubre',
    titulo: 'Unificar dos fichas de la misma persona',
    cambios: [
      'Si una empleada quedó cargada dos veces, en su ficha hay un botón nuevo: "Unificar con otra ficha". Elegís la otra y te muestra qué va a pasar antes de hacer nada.',
      'Queda la ficha más vieja, la que tiene el historial, con todo lo de las dos: pagos, adelantos, horas y liquidaciones. Los datos (teléfono, categoría, valor hora…) se toman de la que se modificó último.',
      'La otra ficha queda inactiva y vacía. No se borra nada.',
      'Recordatorio: "eliminar" un empleado no borra su historial, sólo lo oculta. Para volver a verlo, tildá "Mostrar inactivos" en Empleados y reactivalo desde su ficha.',
    ],
  },
  {
    version: '2.0.0-alpha.76',
    fecha: '1 de octubre',
    titulo: 'Pestaña APPS para RAPPI, notas de crédito y pagos editados',
    cambios: [
      'Arriba, al lado de PEDIDOS y ENCARGOS, hay una pestaña nueva: APPS. Ahí aparecen los pedidos que entran por RAPPI, solos, sin tocar nada: se actualiza cada 10 segundos y suena cuando entra uno nuevo.',
      'Cada pedido muestra los dos números: el de RAPPI (para buscarlo en la web de RAPPI) y el número de orden nuestro (para buscarlo acá). Tocando el número de RAPPI se copia.',
      'Desde ahí mismo se toma el pedido, se avisa que está listo o se rechaza. Los botones se apagan solos cuando ya no corresponden: un pedido tomado no se puede rechazar (eso lo hace RAPPI).',
      '"Más detalle" muestra lo que mandó RAPPI: cómo pagó el cliente, el tiempo de cocina que pide, el total y el envío de la app, la propina y la dirección.',
      'Los clientes que llegan por RAPPI con nombre y teléfono o dirección quedan agendados solos en Clientes, marcados como "Plataforma · RAPPI".',
      'En Admin → Integraciones → RAPPI, los pedidos también se refrescan solos y los botones muestran lo que ya pasó (Tomada, Lista, Rechazada).',
      'Notas de crédito: ahora aparecen en la lista de comprobantes al cargar una factura. Se cargan en positivo, como figuran en el papel, y restan solas del saldo del proveedor. Las que entraron por foto también restan. Se ven como "a favor" y no se ofrecen para pagar.',
      'Si cambiás la cuenta de un pago en Aportes y egresos (por ejemplo de transferencia a efectivo), el cierre de caja ahora toma el cambio. Si había pagos que quedaron con lo viejo, en Movimientos aparece un aviso con la lista y un botón para corregirlos.',
    ],
  },
  {
    version: '2.0.0-alpha.75',
    fecha: '26 de septiembre',
    titulo: 'RAPPI: el sistema ya habla con RAPPI',
    cambios: [
      'INTEGRACIONES: en Configuración → Integraciones hay un panel nuevo de RAPPI. Desde ahí se elige la tienda, se manda el menú (se arma solo desde el catálogo con los precios de la lista RAPPI), se cargan las direcciones que RAPPI necesita y se ven los pedidos.',
      'Cuando entra un pedido de RAPPI se crea la venta y sale la comanda a la cocina, como con cualquier pedido. Si RAPPI lo cancela, la venta se anula sola y la cocina recibe la cancelación.',
      'Cada pedido de RAPPI hay que TOMARLO para que RAPPI no lo cancele a los 6 minutos: hay un botón "Tomar" en el panel, y un tilde para que se tomen solos. El tilde arranca apagado — lo decide Julio.',
      'Todo lo que le mandamos a RAPPI y lo que nos contesta queda anotado abajo del panel, para saber qué pasó cuando algo no anda.',
      'Esto todavía está en ambiente de PRUEBA de RAPPI: falta cargar las credenciales y certificar. No cambia nada del mostrador.',
    ],
  },
  {
    version: '2.0.0-alpha.74',
    fecha: '25 de septiembre',
    titulo: 'Tocá cualquier número de empleados y vas al detalle',
    cambios: [
      'EMPLEADOS: los montos de arriba (jornada, horas extra, plus, adelanto…) ahora son botones. Se ven en un recuadro para que se note que se pueden tocar.',
      'Al tocar uno se abre una ventana con TODOS los pagos que forman ese número: de quién, qué día, de qué cuenta salió y la observación. Así, si un número no cierra, podés ver de qué está hecho sin salir de la pantalla.',
      'Adentro podés seguir filtrando: por día, ayer, 7 días, 30 días, por sesión o un rango que elijas vos.',
      'Y hay un menú desplegable con todos los empleados, para ver sólo los pagos de una persona.',
      'También funciona tocando el número grande de arriba de todo: ahí salen todos los pagos del período juntos.',
    ],
  },
  {
    version: '2.0.0-alpha.73',
    fecha: '25 de septiembre',
    titulo: 'Pedidos largos, cumpleaños de clientes y lo pagado a cada empleado',
    cambios: [
      'PEDIDOS GRANDES: los pedidos con muchos artículos ya entran de una. Antes, pasados unos cuantos renglones, saltaba "la base de datos rechazó la operación" y había que partirlo en dos o tres. No hay tope de artículos.',
      'CUMPLEAÑOS: en la ficha de cada cliente (Clientes → el cliente → Editar datos) ahora se puede cargar la fecha de cumpleaños. También al crear uno nuevo.',
      'El día ANTERIOR, al abrir Inicio, aparece arriba un aviso: "Mañana cumple años Fulano", con el teléfono a mano para poder prepararle algo. Los de hoy también se muestran, por si el aviso de ayer no lo vio nadie.',
      'EMPLEADOS: al abrir a un empleado ahora están los mismos filtros de la pantalla general (hoy, ayer, 7 días, 30 días, por sesión, o personalizado). Antes mostraba el año entero y no se podía acotar.',
      'Y arriba de todo, en las dos pantallas, está lo pagado en el período ABIERTO POR CONCEPTO: cuánto de jornada, cuánto de horas extra, cuánto de plus, cuánto de adelanto. Los números cambian con el filtro que elijas.',
      'Los pagos que ya venías cargando también aparecen discriminados — no hay que volver a cargar nada.',
    ],
  },
  {
    version: '2.0.0-alpha.72',
    fecha: '21 de septiembre',
    titulo: 'Percepciones al cargar una factura a mano',
    cambios: [
      'FACTURAS: al cargar una factura a mano, abajo del IVA ahora hay una sección "Percepciones y otros conceptos". Ahí cargás lo que la factura suma DESPUÉS del IVA: percepción de IIBB, de ganancias, sellados, fletes.',
      'Cada una lleva SU nombre, el que trae el comprobante. Así, cuando revisás la factura tres meses después, sabés qué era cada cosa.',
      'El total las suma solo. Ya no hace falta inflar el neto para que cierre — el neto queda como el del papel.',
      'Podés cargar varias, y también verlas y corregirlas después desde la ficha de la factura.',
    ],
  },
  {
    version: '2.0.0-alpha.71',
    fecha: '21 de septiembre',
    titulo: 'Encargos para mayoristas, y proveedor repetido más claro',
    cambios: [
      'ENCARGOS PARA MAYORISTAS: arriba de todo, al cargar un encargo, ahora hay una barra que dice CON QUÉ LISTA DE PRECIOS estás trabajando, y te deja cambiarla. Si elegís una que no es la del local, la barra se pone naranja para que no se te pase.',
      'Los precios que ves en pantalla cambian al cambiar la lista: lo que mirás es lo que se va a guardar.',
      'Al lado podés elegir el CLIENTE MAYORISTA. Cuando lo elegís, se pone sola su lista de precios y se completan nombre y teléfono. Igual podés usar cualquier otra lista con cualquier cliente.',
      'CUENTA CORRIENTE: con un mayorista elegido aparece un casillero "Va a la cuenta corriente". Tildado, el encargo NO se cobra en el mostrador: cuando marcás la entrega se genera solo el remito que suma a su deuda, y se cobra después desde Mayoristas como siempre.',
      'Si deshacés la entrega o anulás el encargo, esa deuda se va sola. Si el remito ya se cobró, no te deja y te explica por qué.',
      'PROVEEDORES: si al editar un proveedor le ponés un nombre que YA tiene otro, antes salía "la base de datos rechazó la operación" y no se entendía nada. Ahora te dice cuál es el proveedor que ya existe con ese nombre, y qué hacer.',
      'Ojo, porque casi siempre lo que hace falta es otra cosa: si una factura entró con el proveedor equivocado (pasa cuando la carga el lector de facturas), NO le cambies el nombre al proveedor. Abrí la factura y tocá "no es este" para pasarla al proveedor correcto, dejando tildado "recordar". Así las próximas facturas de ese proveedor entran solas donde van.',
      'También avisa cuando el nombre lo está ocupando un proveedor DESACTIVADO, que no aparece en la lista pero igual reserva el nombre.',
    ],
  },
  {
    version: '2.0.0-alpha.70',
    fecha: '2 de septiembre',
    titulo: 'Corregir facturas y horas ya cargadas, y el cierre más claro',
    cambios: [
      'CIERRE DE CAJA: cuando a alguien le pagás una parte en efectivo y otra por transferencia, la parte transferida ahora aparece ABAJO, junto con los demás pagos por banco. Antes sólo figuraba en la letra chica arriba y había que buscarla. Los totales no cambian: lo que cambia es que se ve dónde estaba.',
      'FACTURAS: ahora se pueden CORREGIR y BORRAR las facturas ya cargadas — el total mal tipeado, un concepto equivocado, o la factura entera pasada a otro proveedor. Entrás a la factura y tocás "Editar factura".',
      'Si la factura ya tiene pagos imputados no se deja tocar, y te explica por qué: cambiarla dejaría mal el saldo de ese proveedor. Primero hay que desimputar el pago.',
      'BANCO DE HORAS: las horas que cargaste y todavía no se cobraron se pueden corregir o borrar. Al final de cada fila aparece "corregir". Sirve para las 8 horas que eran 6, el día equivocado, o la jornada cargada dos veces.',
      'Las horas YA cobradas no se tocan: son parte de un pago hecho. Ahí el error se sigue arreglando con un movimiento nuevo.',
      'Todo lo que se corrige o se borra queda registrado, con quién lo hizo y cuándo.',
    ],
  },
  {
    version: '2.0.0-alpha.68',
    fecha: '29 de agosto',
    titulo: 'Arreglos en cobros de mayoristas, cierre de caja y comandas',
    cambios: [
      'COBROS DE MAYORISTAS: al tildar el remito que se está pagando, ya NO se te suma solo el monto arriba del que escribiste. Escribís lo que te pagaron y ese número no se mueve más. Abajo del listado te avisa si lo que tildaste no coincide con el monto.',
      'Si tildás remitos que suman MÁS de lo que te pagaron, ahora no te deja: antes los marcaba cobrados igual y la deuda bajaba sola.',
      'CIERRE DE CAJA: los cobros a mayoristas ahora aparecen arriba, junto con las ventas de mostrador, y no al final entre los aportes y egresos. Igual en el mail del cierre.',
      'PAGOS DIVIDIDOS: cuando a una empleada le pagás una parte en efectivo y otra por transferencia, la parte en efectivo ahora SÍ se descuenta de la caja. Antes no se descontaba y la caja te daba mal al cerrar.',
      'En la lista de movimientos ahora se ve cómo se repartió el pago ("$40.000 Caja física + $60.000 Santander") sin tener que entrar al detalle.',
      'BANCO DE HORAS: las horas que cargás aparecen en el día que las cargaste. Antes se veían un día antes.',
      'COMANDAS: si se corta la luz o la comandera se resetea a mitad de un pedido, ya no salen el mismo pedido dos o tres veces. Si la comandera está apagada, el pedido espera y sale cuando vuelve.',
      'EXCELS: ahora los archivos salen con nombre de verdad ("movimientos-2026-08-01-a-2026-08-29") en vez de "Excel", así no se pisan y se entienden sin abrirlos. Y en Configuración → Exportación podés elegir la carpeta donde se guardan siempre.',
      'FACTURAS POR TELEGRAM: las facturas donde el nombre del proveedor está como logo (y el sistema no lo puede leer) ya no se pierden. Entran igual, aparecen en rojo con "no pude leer de quién es", y le asignás el proveedor de la lista. Hasta que no se lo asignes no se puede pagar por error.',
    ],
  },
  {
    version: '2.0.0-alpha.67',
    fecha: '26 de agosto',
    titulo: 'Se arreglaron las cuentas de mayoristas y de proveedores',
    cambios: [
      'Mayoristas: el saldo que debía cada empresa estaba mal. Cuando un remito se marcaba con "Marcar cobrado", el sistema lo dejaba en verde pero seguía contándolo entero como deuda — por eso en La Juanita el saldo daba igual que el total remitado. Ahora el saldo baja como corresponde.',
      'Y si algún remito quedó marcado cobrado sin que se haya cargado el cobro, la ficha de esa empresa te lo avisa arriba con el monto y el número de remito: esa plata no está en ninguna cuenta. Si el cliente pagó, cargás el cobro; si fue un error, volvés el remito a pendiente.',
      'Al usar "Marcar cobrado" sin tener un cobro cargado que lo cubra, ahora avisa antes de hacerlo. Se puede seguir haciendo, pero ya no pasa de largo sin que nadie se entere.',
      'Proveedores: cuando pagabas desde Aportes y egresos, la plata salía de la caja pero las facturas seguían figurando impagas. Había que ir a marcarlas a mano desde Insumos.',
      'Ahora, al cargar un egreso a un proveedor, aparece la lista de sus facturas impagas y tildás de cuáles se descuenta. Si le pagás sólo una parte a una, escribís cuánto en el casillero de al lado y esa factura queda como pago parcial, con lo que falta a la vista.',
      'Podés tildar varias de una: el botón "Las más viejas primero" las llena solo, dejando las viejas saldadas del todo y la última como parcial si el monto no alcanza.',
      'Si no tildás ninguna sigue funcionando como antes: pago a cuenta, que baja el total que se le debe al proveedor sin tocar ninguna factura en particular.',
      'Las facturas y los saldos de proveedores quedaron puestos al día con todos los pagos que ya estaban cargados.',
      'Aportes y egresos: un pago que se cargó todo en una cuenta ahora se puede repartir después. Abrís el movimiento, "Editar", y con "Dividir entre cuentas" lo dejás por ejemplo 70% en efectivo y 30% por transferencia. Antes había que anularlo y cargarlo de nuevo.',
      'Se sacó del panel de Julio el cartel de "pedidos abiertos en el cajero": contaba todos los pedidos sin terminar desde que arrancó el sistema, no los del turno, así que el número no quería decir nada.',
    ],
  },
  {
    version: '2.0.0-alpha.65',
    fecha: '24 de agosto',
    titulo: 'Cargar las horas y pagarlas en el mismo paso',
    cambios: [
      'Al cargar las horas de alguien ahora aparece "Pagarle ahora". Si lo tildás, en el mismo paso se le paga: no hace falta cargar las horas y después ir a liquidar. Antes de confirmar te muestra la cuenta hecha, así ves exactamente cuánto va a salir.',
      'Los préstamos ya NO se descuentan solos. Si alguien debe $100.000 y trabaja un día, cobra su día completo y el préstamo queda igual — antes se le comía todo el sueldo hasta cubrirlo. Cuando le quieras descontar, ponés cuánto en el casillero "Va contra el préstamo": esta vez $10.000, la próxima lo que decidas, o nada.',
      'También podés pagarle sólo una parte de lo que trabajó y dejar el resto para otro día: lo que queda sin cobrar sigue guardado en HORAS, así que si sube el valor de la hora, sube también lo que le falta cobrar.',
      'Y si alguien trabaja un día entero para bajar el préstamo, se puede: ponés 0 en "se le paga" y el monto en "va contra el préstamo". No sale plata de la caja.',
      'Si en vez de trabajarlo devuelven la plata, ahora se puede cargar: botón "Devolvió plata" en su ficha del banco de horas, o desde Aportes y egresos eligiendo la categoría "Devolución de préstamo" y a quién corresponde. La plata entra a la caja del turno y la deuda baja sola — si cubre todo, el préstamo queda cancelado.',
      'En las dos formas, el sistema no te deja cargar más de lo que la persona debe, así que no queda una deuda en negativo.',
      'Ese pago tiene las mismas opciones que el pago de sueldo de siempre: elegís el concepto (Sueldo, Jornada, Horas extra…) y podés repartirlo entre dos cuentas, una parte en efectivo y otra por transferencia.',
      'Al cargar las horas podés cambiar la categoría SÓLO POR ESE DÍA. Sirve para cuando alguien de mostrador cubre cocina y ese día cobra distinto: se le paga a la tarifa de cocina y su categoría de siempre no cambia. En el listado, esos días quedan marcados con la categoría entre paréntesis para que se vean de un vistazo.',
      'Al dar de alta a un empleado ahora se le elige la categoría ahí mismo. Y en la lista de empleados, el que no tenga ninguna aparece avisado: sin categoría, las horas que le cargues valen $0.',
      'En la ficha de cada persona podés cambiar de dónde sale su valor hora (por categoría o un valor propio) con el botón "cambiar", al lado del nombre.',
    ],
  },
  {
    version: '2.0.0-alpha.64',
    fecha: '22 de agosto',
    titulo: 'Banco de horas: llevá la cuenta de lo que se le debe a cada uno',
    cambios: [
      'Nueva pestaña "Banco de horas": cargás las horas que trabajó cada persona y el sistema te dice cuánto se le debe, en horas y en plata.',
      'Los adelantos se cargan desde ahí: salen de la caja como siempre y además se descuentan solos del saldo de esa persona.',
      'Para pagarle, el botón "Liquidar" hace la cuenta completa —horas menos adelantos— y descuenta de la cuenta que elijas.',
      'El valor de la hora se configura por categoría (Cocina, Mostrador…): la cambiás una vez y vale para todos los de esa categoría, sin tocar empleado por empleado.',
      'Si aumentás una categoría, antes de confirmar te muestra cuánto sube la deuda que ya tenías acumulada.',
      'En Empleados ahora hay buscador con filtro por período y botón para bajar todo a Excel.',
      'Las pantallas que leen y escriben los Excels ahora los agarran directo del Drive. Antes andaban sólo desde las computadoras del local; ahora funcionan también desde el celular y desde cualquier lado.',
      'Cuando el sistema escribe en un Excel, Drive te guarda la versión anterior: si algo sale mal, se puede volver atrás desde el propio Drive.',
    ],
  },
  {
    version: '2.0.0-alpha.63',
    fecha: '20 de agosto',
    titulo: 'Se arregló el error al mandar porciones calientes',
    cambios: [
      'Ya se pueden mandar de nuevo las porciones calientes con aceite, aceite de oliva, manteca, mixta o rosa. Desde la actualización anterior, elegir cualquiera de ésas hacía que el pedido no saliera y apareciera "error interno del servidor". Los pedidos que no llevaban ninguna de esas opciones nunca tuvieron problema — por eso fallaba a veces sí y a veces no.',
      'Los precios no cambian: esas opciones siguen sin costar nada y se siguen imprimiendo en la comanda igual que siempre.',
      'De ahora en adelante, cuando algo falle el cartel te va a dar un código, tipo "STA-DB-7K4M2P". Anotalo o sacale una foto y pasalo — con ese código se puede ver exactamente qué pasó, en vez de tener que adivinar.',
      'El cartel también dice mejor qué pasó. Antes, muchas cosas salían como "error interno del servidor"; ahora, si el problema es que falta un producto o que no hay lista de precios, lo dice con esas palabras.',
      'Julio: en Administración hay una pantalla nueva, "Errores". Pegás ahí el código que te pasaron y aparece qué falló, en qué pantalla, quién lo hizo y a qué hora.',
    ],
  },
  {
    version: '2.0.0-alpha.62',
    fecha: '16 de agosto',
    titulo: 'Exportar a Excel, precios por sabor y remitos que se cobran solos',
    cambios: [
      'Botón "Exportar a Excel" en Ventas, Movimientos, Encargos y Facturas: baja TODO lo que buscaste (no sólo la página que estás viendo), con los totales arriba y bien grandes. Los importes bajan como números, así que podés sumarlos y filtrarlos en el Excel.',
      'En las listas de precios ahora se ven los sabores que cambian el precio del producto (las pizzas, por ejemplo) y cuánto queda cada uno. En una lista de mayorista le podés poner precio propio a un sabor, y volverlo al precio general cuando quieras.',
      'Al armar un remito ya podés elegir el sabor, igual que cuando cargás un pedido. El precio sale bien y los sabores salen impresos debajo de cada producto.',
      'Al crear un remito podés marcar "Lo paga ahora": queda cobrado y pagado de una, sin tener que volver a la ficha del cliente a cargar el cobro.',
      'Los cobros de mayoristas aceptan varios medios de pago a la vez (una parte en efectivo y otra por transferencia, por ejemplo). Cada parte entra a la cuenta que corresponde.',
      'El remito de un mayorista sólo ofrece los productos que están en la lista de ese cliente, no todo el catálogo.',
      'El cobro a un mayorista ahora entra en la caja del turno, así que aparece en el cierre.',
      'En el ticket de una venta cancelada, el cartel "CANCELADA" se ve mucho más grande y en negativo — no se pasa por alto.',
      'Aviso de aumentos: cuando llega una factura con un producto más caro que la última vez, el sistema te avisa en vez de cambiar el precio solo. Lo ves en Insumos y proveedores → Avisos de precio, con el precio de antes, el de ahora y cuánto subió, y ahí decidís si lo aprobás o no. Si lo aprobás, se actualiza el precio del programa y también el del Excel.',
      'En Insumos y proveedores hay una pestaña nueva "Excel" para pasar al archivo de Drive lo que el sistema ya sabe: lo que llegó y lo que se pagó de cada proveedor en la semana, y las cantidades compradas de cada producto. Siempre te muestra primero qué va a escribir, y recién si estás de acuerdo lo escribe.',
      'Nunca pisa lo que vos hayas escrito a mano: si una celda no coincide con lo que calculó, te la marca y la deja como está.',
      'Al entrar a cada proveedor hay una pestaña "Insumos" con todos sus productos, la presentación, la unidad y el precio, y los podés editar ahí mismo.',
    ],
  },
  {
    version: '2.0.0-alpha.61',
    fecha: '11 de agosto',
    titulo: 'Las aclaraciones de los movimientos ahora se ven en la tabla',
    cambios: [
      'En Movimientos hay una columna nueva "Aclaración" con el comentario que escribiste al cargar el aporte o el egreso.',
      'Aparecen también las aclaraciones de TODOS los movimientos viejos: siempre se guardaron, lo que faltaba era mostrarlas.',
      'En la caja del turno, cada egreso muestra su aclaración debajo de la categoría. Sirve para distinguir dos pagos de la misma categoría.',
      'Si la aclaración es larga se corta para que la fila no se desarme; pasando el mouse por encima se ve completa.',
    ],
  },
  {
    version: '2.0.0-alpha.60',
    fecha: '7 de agosto',
    titulo: 'Elegís si el remito se imprime al guardarlo',
    cambios: [
      'Al cargar o editar un remito hay una casilla "Imprimir al guardar", arriba del botón. Viene marcada.',
      'Si la destildás, el remito se guarda y no sale por la comandera. Después lo podés imprimir cuando quieras desde la ficha del cliente.',
      'El botón te avisa qué va a hacer: dice "Guardar remito e imprimir" o solo "Guardar remito".',
    ],
  },
  {
    version: '2.0.0-alpha.59',
    fecha: '7 de agosto',
    titulo: 'El remito ahora sale por la comandera, y el descuento vale con cualquier pago',
    cambios: [
      'Los remitos de mayorista se imprimen como ticket en la comandera del mostrador, igual que una venta. Antes salía una hoja A4 desde el navegador.',
      'En el ticket del remito va el nombre de la empresa donde iría el cliente, y queda un espacio para la firma de quien recibe.',
      'El resumen de cuenta del período no cambió: sigue siendo la hoja grande de siempre, con todos los remitos juntos.',
      'Si querés que los remitos salgan por otra comandera, se elige en Configuración → Impresoras (cada comandera tiene un check 🧾).',
      'El descuento al cobrar ya no es solo para efectivo: se puede aplicar con débito, crédito, transferencia o QR. Sirve para los días que hay promo con tarjeta.',
      'En el pago dividido el descuento se aplica sobre todo lo cobrado, no solo sobre la parte en efectivo.',
    ],
  },
  {
    version: '2.0.0-alpha.58',
    fecha: '5 de agosto',
    titulo: 'Remitos: imprimirlos de a uno, ver qué tienen adentro y marcarlos cobrados',
    cambios: [
      'En la lista de remitos de cada empresa hay una columna nueva con el dibujito de la impresora. Imprime ESE remito solo, con el título "Remito #N" y la fecha en que se emitió, en vez del resumen de cuenta entero.',
      'El resumen de cuenta de todo el período sigue estando igual que siempre, con su botón "Imprimir resumen".',
      'Ahora podés tocar un remito para abrirlo y ver qué productos se le cargaron, con las cantidades y los precios.',
      'Desde ahí también podés editarlo si te equivocaste al cargarlo (mientras no esté cobrado ni anulado).',
      'Los remitos ya no quedan todos en "pendiente" para siempre: podés marcarlos como cobrados. Cuando registrás un cobro, el sistema te deja tildar qué remitos se están pagando y te va sumando el monto solo.',
      'El saldo de la cuenta corriente sigue calculándose igual — marcar un remito como cobrado no le cambia la deuda al cliente, sólo te deja saber cuáles ya se pagaron.',
    ],
  },
  {
    version: '2.0.0-alpha.57',
    fecha: '27 de julio',
    titulo: 'Arreglamos el envío del cierre por email',
    cambios: [
      'Cuando mandabas el cierre de caja por email, la pantalla se quedaba cargando un montón de tiempo y terminaba en error, sin decir por qué. Eso ya está arreglado.',
      'Ahora, si el email no puede salir, el sistema avisa en pocos segundos y explica el motivo en castellano (por ejemplo, si el problema es la conexión o la contraseña de la casilla).',
      'Desde ahora vas a ver este cartel cada vez que el sistema se actualice, contando qué se cambió.',
    ],
  },
];

/** Versión de la novedad más reciente — es la que se compara con lo visto. */
export const VERSION_NOVEDADES: string = NOVEDADES[0]?.version ?? '';

/** Clave de localStorage donde se recuerda la última novedad ya leída. */
export const NOVEDADES_STORAGE_KEY = 'sta_novedades_vistas_v1';
