'use client';

import { Fragment, use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { Button } from '@/components/ui/Button';
import { usePrompt } from '@/components/ui/usePrompt';
import { VentanaFoto, VisorFoto } from '@/components/admin/facturas/VisorFoto';
import { Icono } from '@/iconos/Icono';
import { useCapacidad } from '@/lib/capacidades';
import { achicarFoto, FotoError, fotosFactura } from '@/lib/fotosFactura';
import { cn } from '@/lib/cn';

interface FacturaItem {
  id: string;
  descripcion: string;
  cantidad: string;
  unidad: string;
  precioUnitario: string;
  alicuotaIva: string;
  subtotal: string;
  insumo: { id: string; nombre: string; categoria: string } | null;
}

interface PagoFactura {
  id: string;
  montoAplicado: string;
  pago: {
    id: string;
    metodo: string;
    numeroReferencia: string | null;
    fecha: string;
    cuenta: { nombre: string };
  };
}

interface FacturaDetalle {
  id: string;
  proveedor: { id: string; nombre: string };
  /** El OCR no pudo leer de quién es: está en el casillero de espera. */
  proveedorSinIdentificar?: boolean;
  tipoComprobante: string;
  puntoVenta: string | null;
  numero: string;
  fechaEmision: string;
  fechaVencimiento: string | null;
  netoGravado: string;
  iva21: string;
  /** Conceptos posteriores al IVA: percepciones, sellados, fletes. */
  percepciones?: Array<{ id: string; concepto: string; monto: string }>;
  total: string;
  totalPagado: string;
  saldo: string;
  estado: string;
  origen: string;
  ocrConfianza: string | null;
  observaciones: string | null;
  items: FacturaItem[];
  pagosFactura: PagoFactura[];
}

const TIPOS = ['FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'FACTURA_X', 'NOTA_CREDITO', 'NOTA_DEBITO', 'TICKET', 'REMITO', 'OTRO'];

const estadoBadgeMap: Record<string, { label: string; cls: string }> = {
  PENDIENTE_VALIDACION: { label: 'sin validar', cls: 'bg-saffron-100 text-saffron-600' },
  PENDIENTE_PAGO: { label: 'deuda', cls: 'bg-pomodoro-100 text-pomodoro-600' },
  PAGADA_PARCIAL: { label: 'pagada parcial', cls: 'bg-saffron-100 text-saffron-600' },
  PAGADA: { label: 'pagada', cls: 'bg-basil-100 text-basil-600' },
  ANULADA: { label: 'anulada', cls: 'bg-cream-200 text-ink-500' },
};

export default function FacturaDetallePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { prompt, promptModal } = usePrompt();
  const [factura, setFactura] = useState<FacturaDetalle | null>(null);
  const [error, setError] = useState<string | null>(null);
  // `?editar=1`: vuelve de borrar los pagos y sigue corrigiendo la factura.
  const [editando, setEditando] = useState(useSearchParams().get('editar') === '1');
  const { fotos, sumar, subiendo, errorFoto } = useFotos(id);
  const [grande, setGrande] = useState(false);

  useEffect(() => {
    void cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function cargar() {
    try {
      const res = await api.get<FacturaDetalle>(`/admin/facturas/${id}`);
      setFactura(res);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) setError('No se pudo cargar la factura');
    }
  }

  if (error) return <div className="text-pomodoro-600 p-6">{error}</div>;
  if (!factura) return <div className="text-ink-500 p-6">Cargando...</div>;

  const esValidacion = factura.estado === 'PENDIENTE_VALIDACION';
  // Una nota de crédito no es deuda: es plata a favor que descuenta del saldo.
  const estadoBadge = factura.tipoComprobante === 'NOTA_CREDITO' && ['PENDIENTE_PAGO', 'PAGADA_PARCIAL'].includes(factura.estado)
    ? { label: 'a favor', cls: 'bg-basil-100 text-basil-600' }
    : estadoBadgeMap[factura.estado] ?? { label: factura.estado, cls: 'bg-cream-200 text-ink-500' };

  const conFoto = fotos.length > 0;
  const imputada = Number(factura.totalPagado) > 0.01;

  return (
    <div className={cn('mx-auto space-y-4', conFoto ? 'max-w-[1500px]' : 'max-w-4xl')}>
      {promptModal}
      {grande && <VentanaFoto fotos={fotos} titulo={`${factura.proveedor.nombre} · ${factura.numero}`} onCerrar={() => setGrande(false)} />}
      <header>
        <Link href="/admin/facturas" className="text-sm text-ink-500 hover:underline">
          ← Volver a facturas
        </Link>
        <div className="flex items-baseline justify-between mt-1">
          <div>
            <h1 className="font-display text-xl text-ink-900">
              {factura.tipoComprobante.replace('_', ' ')}{' '}
              <span className="font-mono">
                {factura.puntoVenta ? `${factura.puntoVenta}-` : ''}
                {factura.numero}
              </span>
            </h1>
            <p className="text-sm text-ink-500">
              {factura.proveedor.nombre} · Emitida el{' '}
              {new Date(factura.fechaEmision).toLocaleDateString('es-AR', { timeZone: 'UTC' })}
            </p>
          </div>
          <span className={cn('shrink-0 whitespace-nowrap text-2xs font-medium px-2 py-0.5 rounded first-letter:uppercase', estadoBadge.cls)}>
            {estadoBadge.label}
          </span>
        </div>
        {!conFoto && <SumarFoto onFoto={sumar} subiendo={subiendo} texto="Agregar la foto" />}
        {errorFoto && <p className="mt-1 text-sm text-pomodoro-600">{errorFoto}</p>}
      </header>

      {/* Con foto: la imagen al lado (40%) y los datos (60%), para corregir sin
          tener el papel. En pantallas angostas va arriba. */}
      <div data-costado-fijo={conFoto || undefined} className={cn(conFoto && 'grid gap-4 xl:grid-cols-5 xl:items-start')}>
        {conFoto && (
          <VisorFoto
            fotos={fotos}
            onAmpliar={() => setGrande(true)}
            extra={<SumarFoto onFoto={sumar} subiendo={subiendo} texto="Otra hoja" />}
            className="h-[52dvh] xl:sticky xl:top-[4.5rem] xl:col-span-2 xl:h-[calc(100dvh-5.5rem)]"
          />
        )}
        <div className={cn('min-w-0 space-y-4', conFoto && 'xl:col-span-3')}>
          {esValidacion || (editando && !imputada) ? (
            <ValidacionForm
              key={editando ? 'edicion' : 'validacion'}
              factura={factura}
              modo={esValidacion ? 'validacion' : 'edicion'}
              onDone={
                editando
                  ? () => {
                      setEditando(false);
                      void cargar();
                    }
                  : () => router.push('/admin/facturas')
              }
              onEliminada={() => router.push('/admin/facturas')}
              onReload={cargar}
              prompt={prompt}
            />
          ) : (
            <ReadOnlyView factura={factura} onEditar={() => setEditando(true)} />
          )}
        </div>
      </div>
    </div>
  );
}

/** Las fotos de la factura. Si el servidor no contesta, la factura se ve igual sin ellas. */
function useFotos(facturaId: string) {
  const [fotos, setFotos] = useState<string[]>([]);
  const [subiendo, setSubiendo] = useState(false);
  const [errorFoto, setErrorFoto] = useState<string | null>(null);
  const traer = useCallback(
    () => fotosFactura.deFactura(facturaId).then((f) => setFotos(f.map((x) => x.id))),
    [facturaId],
  );
  useEffect(() => {
    traer().catch(() => undefined);
  }, [traer]);
  const sumar = useCallback(
    async (archivo: File) => {
      setSubiendo(true);
      setErrorFoto(null);
      try {
        await fotosFactura.sumar(facturaId, await achicarFoto(archivo));
        await traer();
      } catch (e) {
        setErrorFoto(e instanceof FotoError ? e.message : 'No se pudo subir la foto.');
      } finally {
        setSubiendo(false);
      }
    },
    [facturaId, traer],
  );
  return { fotos, sumar, subiendo, errorFoto };
}

function SumarFoto({ onFoto, subiendo, texto }: { onFoto: (f: File) => void; subiendo: boolean; texto: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFoto(f);
        }}
      />
      <button
        type="button"
        disabled={subiendo}
        onClick={() => input.current?.click()}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-teresita-700 hover:bg-cream-200 disabled:opacity-50"
      >
        <Icono nombre="camara" />
        {subiendo ? 'Subiendo…' : texto}
      </button>
    </>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Formulario editable de la factura.
//
//   Dos modos, mismo formulario. `validacion` es el paso del OCR (la factura
//   todavía no fue aceptada): abajo van Rechazar / Guardar / Aceptar. `edicion`
//   es corregir una factura YA cargada —el total mal tipeado, un concepto que
//   va a otro insumo, o la factura entera cargada al proveedor equivocado—:
//   abajo van Eliminar / Guardar.
//
//   Se reusa en vez de duplicarse porque los campos son exactamente los mismos
//   y el selector de proveedor —lo que más se corrige— ya vive acá.
// ────────────────────────────────────────────────────────────────────────

interface ItemEdit {
  descripcion: string;
  cantidad: string;
  unidad: string;
  precioUnitario: string;
  alicuotaIva: string;
  subtotal: string;
}

function ValidacionForm({
  factura,
  onDone,
  onReload,
  prompt,
  modo = 'validacion',
  onEliminada,
}: {
  factura: FacturaDetalle;
  /** Salir del formulario sin borrar nada (Cancelar, o factura aceptada). */
  onDone: () => void;
  onReload: () => Promise<void>;
  prompt: ReturnType<typeof usePrompt>['prompt'];
  modo?: 'validacion' | 'edicion';
  /**
   * La factura dejó de existir. Va aparte de `onDone` porque el destino es
   * otro: cancelar vuelve a la ficha, borrar tiene que salir del detalle —
   * si volviera a la ficha, la pantalla intentaría cargar un id que ya no
   * está y mostraría "no se pudo cargar" como si algo hubiera fallado.
   */
  onEliminada?: () => void;
}) {
  const router = useRouter();
  const [tipo, setTipo] = useState(factura.tipoComprobante);
  const [puntoVenta, setPuntoVenta] = useState(factura.puntoVenta ?? '');
  const [numero, setNumero] = useState(factura.numero);
  const [fechaEmision, setFechaEmision] = useState(factura.fechaEmision.slice(0, 10));
  const [fechaVto, setFechaVto] = useState(factura.fechaVencimiento?.slice(0, 10) ?? '');
  const [neto, setNeto] = useState(factura.netoGravado);
  const [iva, setIva] = useState(factura.iva21);
  const [total, setTotal] = useState(factura.total);
  const [observaciones, setObservaciones] = useState(factura.observaciones ?? '');
  const [items, setItems] = useState<ItemEdit[]>(
    factura.items.map((it) => ({
      descripcion: it.descripcion,
      cantidad: it.cantidad,
      unidad: it.unidad,
      precioUnitario: it.precioUnitario,
      alicuotaIva: it.alicuotaIva,
      subtotal: it.subtotal,
    })),
  );
  const [busy, setBusy] = useState<null | 'guardar' | 'aceptar' | 'rechazar' | 'eliminar'>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // Aumentos que detectó el sistema al aceptar esta factura. Se muestran acá
  // y no se navega: es el único momento en que quien acepta tiene la factura
  // de papel delante para decidir si el precio nuevo es real.
  const [avisos, setAvisos] = useState<string[] | null>(null);

  const sumaItems = items.reduce((a, it) => a + (Number(it.subtotal) || 0), 0);
  const descuadre = items.length > 0 && Math.abs(sumaItems - Number(total)) > Number(total) * 0.02;

  function setItem(idx: number, patch: Partial<ItemEdit>) {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const next = { ...it, ...patch };
        // Auto-recalcular subtotal si cambió cantidad o precio (no si editan subtotal directo).
        if (('cantidad' in patch || 'precioUnitario' in patch) && !('subtotal' in patch)) {
          const sub = (Number(next.cantidad) || 0) * (Number(next.precioUnitario) || 0);
          next.subtotal = sub ? sub.toFixed(2) : '0';
        }
        return next;
      }),
    );
  }

  function addItem() {
    setItems((p) => [...p, { descripcion: '', cantidad: '1', unidad: 'u', precioUnitario: '0', alicuotaIva: '21', subtotal: '0' }]);
  }
  function delItem(idx: number) {
    setItems((p) => p.filter((_, i) => i !== idx));
  }

  function buildPatch() {
    const dec = (v: string) => (v === '' ? '0' : Number(v).toFixed(2));
    return {
      tipoComprobante: tipo,
      puntoVenta: puntoVenta || null,
      numero,
      fechaEmision,
      fechaVencimiento: fechaVto || null,
      neto: dec(neto),
      iva: dec(iva),
      total: dec(total),
      observaciones: observaciones || null,
      items: items
        .filter((it) => it.descripcion.trim())
        .map((it) => ({
          descripcion: it.descripcion,
          cantidad: (Number(it.cantidad) || 0).toFixed(3),
          unidad: it.unidad || 'u',
          precioUnitario: (Number(it.precioUnitario) || 0).toFixed(4),
          alicuotaIva: (Number(it.alicuotaIva) || 0).toFixed(2),
          subtotal: (Number(it.subtotal) || 0).toFixed(2),
        })),
    };
  }

  async function guardar(): Promise<boolean> {
    setMsg(null);
    try {
      await api.patch(`/admin/facturas/${factura.id}`, buildPatch());
      return true;
    } catch (e) {
      setMsg(e instanceof ApiError ? `Error al guardar: ${e.message}` : 'Error al guardar');
      return false;
    }
  }

  async function onGuardar() {
    setBusy('guardar');
    const ok = await guardar();
    if (ok) {
      setMsg('Cambios guardados ✓');
      await onReload();
    }
    setBusy(null);
  }

  async function onAceptar() {
    if (!numero.trim() || Number(total) <= 0) {
      setMsg('Falta el número o el total de la factura.');
      return;
    }
    setBusy('aceptar');
    const ok = await guardar();
    if (!ok) return setBusy(null);
    try {
      const r = await api.post<{ avisosPrecio?: Array<{ mensaje: string }> }>(
        `/admin/facturas/${factura.id}/validar`,
        undefined,
      );
      if (r.avisosPrecio && r.avisosPrecio.length > 0) {
        setAvisos(r.avisosPrecio.map((a) => a.mensaje));
        setBusy(null);
        return;
      }
      onDone();
    } catch (e) {
      setMsg(e instanceof ApiError ? `Error al aceptar: ${e.message}` : 'Error al aceptar');
      setBusy(null);
    }
  }

  async function onRechazar() {
    const motivo = await prompt({
      title: 'Rechazar factura',
      message: 'Se va a anular. ¿Por qué? (opcional)',
      placeholder: 'OCR ilegible, duplicada, no es factura…',
      confirmLabel: 'Rechazar',
    });
    if (motivo === null) return;
    setBusy('rechazar');
    try {
      await api.post(`/admin/facturas/${factura.id}/anular`, { motivo: motivo || undefined });
      onDone();
    } catch (e) {
      setMsg(e instanceof ApiError ? `Error al rechazar: ${e.message}` : 'Error al rechazar');
      setBusy(null);
    }
  }

  // Borrar de verdad, no anular: es para la fila que nunca debió existir —la
  // misma factura cargada dos veces, una foto de otra cosa—. Anularla la
  // dejaría en el listado para siempre. El backend igual guarda la factura
  // entera en el audit log antes de borrarla, y rechaza el pedido si tiene
  // pagos imputados.
  async function onEliminar() {
    const motivo = await prompt({
      title: `Eliminar la factura ${factura.numero}`,
      message:
        'Se borra del sistema. Sólo se puede si no tiene pagos imputados. ' +
        '¿Por qué la borrás? (opcional)',
      placeholder: 'Cargada dos veces, no era una factura…',
      confirmLabel: 'Eliminar',
    });
    if (motivo === null) return;
    setBusy('eliminar');
    try {
      const qs = motivo ? `?motivo=${encodeURIComponent(motivo)}` : '';
      await api.delete(`/admin/facturas/${factura.id}${qs}`);
      (onEliminada ?? onDone)();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'No pude eliminar la factura.');
      setBusy(null);
    }
  }

  const inputSm = 'input py-1 text-sm';

  return (
    <div className="space-y-4">
      {/* Banner OCR — sólo mientras la factura está sin aceptar. */}
      {modo === 'validacion' && (
      <div className="card p-4 bg-saffron-50 border border-saffron-200 flex items-start gap-3">
        <span className="text-xl">🧾</span>
        <div className="text-sm text-ink-700">
          <p className="font-medium text-ink-900">
            Leída de una foto{factura.origen === 'TELEGRAM_OCR' ? ' (Telegram)' : ''}: revisá los datos antes de aceptar.
          </p>
          <p className="text-2xs text-ink-500 mt-0.5">
            {factura.ocrConfianza != null && `Confianza del lector: ${Math.round(Number(factura.ocrConfianza) * 100)}%. `}
            Corregí lo que esté mal y tocá <b>Aceptar</b>. Aceptar NO mueve plata — solo pasa la factura a “deuda” para pagarla después.
          </p>
        </div>
      </div>
      )}

      {/* Cabecera editable */}
      <section className="card p-5 space-y-3">
        <h2 className="font-display text-md text-ink-900">Datos del comprobante</h2>
        <SelectorProveedor factura={factura} onReload={onReload} />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <label className="text-2xs first-letter:uppercase text-ink-500">
            Tipo
            <select className={inputSm} value={tipo} onChange={(e) => setTipo(e.target.value)}>
              {TIPOS.map((t) => (
                <option key={t} value={t}>
                  {t.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="text-2xs first-letter:uppercase text-ink-500">
            Pto. venta
            <input className={inputSm} value={puntoVenta} onChange={(e) => setPuntoVenta(e.target.value)} />
          </label>
          <label className="text-2xs first-letter:uppercase text-ink-500">
            Número
            <input className={inputSm} value={numero} onChange={(e) => setNumero(e.target.value)} />
          </label>
          <label className="text-2xs first-letter:uppercase text-ink-500">
            Emisión
            <input type="date" className={inputSm} value={fechaEmision} onChange={(e) => setFechaEmision(e.target.value)} />
          </label>
          <label className="text-2xs first-letter:uppercase text-ink-500">
            Vencimiento
            <input type="date" className={inputSm} value={fechaVto} onChange={(e) => setFechaVto(e.target.value)} />
          </label>
        </div>
      </section>

      {/* Items editables */}
      <section className="card overflow-hidden">
        <header className="px-4 py-3 border-b border-cream-300 bg-surface-sunken flex items-center justify-between">
          <h2 className="font-display text-md text-ink-900">Productos ({items.length})</h2>
          <Button variant="ghost" size="sm" onClick={addItem} type="button">
            + Agregar item
          </Button>
        </header>
        <div className="overflow-x-auto hidden md:block">
          <table className="w-full text-sm">
            <thead className="text-2xs first-letter:uppercase text-ink-500 border-b border-cream-200">
              <tr>
                <th className="text-left px-3 py-2">Descripción</th>
                <th className="text-right px-2 py-2 w-20">Cant.</th>
                <th className="text-left px-2 py-2 w-20">Un.</th>
                <th className="text-right px-2 py-2 w-24">Precio u.</th>
                <th className="text-right px-2 py-2 w-16">IVA%</th>
                <th className="text-right px-2 py-2 w-28">Subtotal</th>
                <th className="w-8"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {items.map((it, idx) => (
                <tr key={idx}>
                  <td className="px-2 py-1">
                    <input className={inputSm} value={it.descripcion} onChange={(e) => setItem(idx, { descripcion: e.target.value })} />
                  </td>
                  <td className="px-1 py-1">
                    <input className={cn(inputSm, 'text-right font-mono')} value={it.cantidad} onChange={(e) => setItem(idx, { cantidad: e.target.value })} />
                  </td>
                  <td className="px-1 py-1">
                    <input className={cn(inputSm, 'px-2')} value={it.unidad} onChange={(e) => setItem(idx, { unidad: e.target.value })} />
                  </td>
                  <td className="px-1 py-1">
                    <input className={cn(inputSm, 'text-right font-mono')} value={it.precioUnitario} onChange={(e) => setItem(idx, { precioUnitario: e.target.value })} />
                  </td>
                  <td className="px-1 py-1">
                    <input className={cn(inputSm, 'text-right font-mono')} value={it.alicuotaIva} onChange={(e) => setItem(idx, { alicuotaIva: e.target.value })} />
                  </td>
                  <td className="px-1 py-1">
                    <input className={cn(inputSm, 'text-right font-mono')} value={it.subtotal} onChange={(e) => setItem(idx, { subtotal: e.target.value })} />
                  </td>
                  <td className="px-1 py-1 text-center">
                    <button type="button" onClick={() => delItem(idx)} className="text-pomodoro-500 hover:text-pomodoro-700 text-lg leading-none" title="Quitar">
                      ×
                    </button>
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-3 text-center text-ink-500 italic text-sm">
                    Sin items. Agregá al menos uno o aceptá sin desglose.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Tarjetas editables (mobile) */}
        <div className="md:hidden divide-y divide-cream-200">
          {items.length === 0 && (
            <div className="p-4 text-center text-ink-500 italic text-sm">
              Sin items. Agregá al menos uno o aceptá sin desglose.
            </div>
          )}
          {items.map((it, idx) => (
            <div key={idx} className="p-3 space-y-2">
              <div className="flex items-start gap-2">
                <input
                  className={cn(inputSm, 'flex-1')}
                  value={it.descripcion}
                  onChange={(e) => setItem(idx, { descripcion: e.target.value })}
                  placeholder="Descripción"
                />
                <button
                  type="button"
                  onClick={() => delItem(idx)}
                  className="text-pomodoro-500 hover:text-pomodoro-700 text-lg leading-none px-1 pt-1.5"
                  title="Quitar"
                >
                  ×
                </button>
              </div>
              <div className="grid grid-cols-4 gap-2">
                <label className="text-2xs first-letter:uppercase text-ink-500">
                  Cant.
                  <input
                    className={cn(inputSm, 'text-right font-mono')}
                    value={it.cantidad}
                    onChange={(e) => setItem(idx, { cantidad: e.target.value })}
                  />
                </label>
                <label className="text-2xs first-letter:uppercase text-ink-500">
                  Un.
                  <input
                    className={inputSm}
                    value={it.unidad}
                    onChange={(e) => setItem(idx, { unidad: e.target.value })}
                  />
                </label>
                <label className="text-2xs first-letter:uppercase text-ink-500">
                  Precio u.
                  <input
                    className={cn(inputSm, 'text-right font-mono')}
                    value={it.precioUnitario}
                    onChange={(e) => setItem(idx, { precioUnitario: e.target.value })}
                  />
                </label>
                <label className="text-2xs first-letter:uppercase text-ink-500">
                  IVA%
                  <input
                    className={cn(inputSm, 'text-right font-mono')}
                    value={it.alicuotaIva}
                    onChange={(e) => setItem(idx, { alicuotaIva: e.target.value })}
                  />
                </label>
              </div>
              <label className="block text-2xs first-letter:uppercase text-ink-500">
                Subtotal
                <input
                  className={cn(inputSm, 'text-right font-mono')}
                  value={it.subtotal}
                  onChange={(e) => setItem(idx, { subtotal: e.target.value })}
                />
              </label>
            </div>
          ))}
        </div>
      </section>

      {/* Totales editables */}
      <section className="card p-5">
        <div className="grid grid-cols-2 gap-2 text-sm font-mono max-w-sm ml-auto items-center">
          <span className="text-ink-500">Neto gravado:</span>
          <input className={cn(inputSm, 'text-right font-mono')} value={neto} onChange={(e) => setNeto(e.target.value)} />
          <span className="text-ink-500">IVA 21%:</span>
          <input className={cn(inputSm, 'text-right font-mono')} value={iva} onChange={(e) => setIva(e.target.value)} />
          <span className="font-semibold text-ink-900 pt-1">Total:</span>
          <input className={cn(inputSm, 'text-right font-mono font-semibold text-teresita-700')} value={total} onChange={(e) => setTotal(e.target.value)} />
        </div>
        {descuadre && (
          <p className="text-2xs text-pomodoro-600 text-right mt-2">
            ⚠ Los items suman {sumaItems.toFixed(2)} pero el total dice {Number(total).toFixed(2)}. Revisá.
          </p>
        )}
      </section>

      {/* Observaciones */}
      <section className="card p-5">
        <label className="text-2xs first-letter:uppercase text-ink-500">
          Observaciones
          <textarea className="input text-sm" rows={2} value={observaciones} onChange={(e) => setObservaciones(e.target.value)} />
        </label>
      </section>

      {msg && <p className={cn('text-sm', msg.startsWith('Error') || msg.startsWith('Falta') ? 'text-pomodoro-600' : 'text-basil-600')}>{msg}</p>}

      {/* La factura ya quedó aceptada. Lo que falta es decidir si esos precios
          nuevos son buenos — y eso NO se aplica solo: un salto raro suele ser
          el OCR leyendo mal o una presentación distinta. */}
      {avisos && (
        <div className="card p-4 border-l-4 border-l-saffron-600 space-y-2">
          <p className="text-sm text-ink-900 font-medium">
            La factura quedó aceptada. Ojo con estos precios:
          </p>
          <ul className="text-sm text-ink-700 space-y-1">
            {avisos.map((a) => (
              <li key={a}>· {a}</li>
            ))}
          </ul>
          <p className="text-2xs text-ink-500">
            El precio del sistema todavía NO cambió. Se aprueba o se rechaza en Insumos y
            proveedores → Avisos de precio.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => router.push('/admin/insumos?tab=avisos')}>
              Ir a los avisos
            </Button>
            <Button size="sm" variant="secondary" onClick={onDone}>
              Después lo veo
            </Button>
          </div>
        </div>
      )}

      {/* Acciones */}
      <div className="flex items-center justify-between gap-3 sticky bottom-0 bg-cream-50/80 backdrop-blur py-3">
        {modo === 'validacion' ? (
          <>
            <Button variant="destructive" onClick={onRechazar} disabled={busy !== null} type="button">
              {busy === 'rechazar' ? 'Rechazando…' : 'Rechazar'}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onGuardar} disabled={busy !== null} type="button">
                {busy === 'guardar' ? 'Guardando…' : 'Guardar borrador'}
              </Button>
              <Button variant="primary" onClick={onAceptar} disabled={busy !== null} type="button">
                {busy === 'aceptar' ? 'Aceptando…' : 'Aceptar factura'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Button variant="destructive" onClick={onEliminar} disabled={busy !== null} type="button">
              {busy === 'eliminar' ? 'Eliminando…' : 'Eliminar factura'}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onDone} disabled={busy !== null} type="button">
                Cancelar
              </Button>
              <Button variant="primary" onClick={onGuardar} disabled={busy !== null} type="button">
                {busy === 'guardar' ? 'Guardando…' : 'Guardar cambios'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Proveedor de la factura — con memoria
// ────────────────────────────────────────────────────────────────────────

/**
 * El nombre impreso en la factura casi nunca es el que usamos en el sistema
 * ("GRAFIPACK SAN MARTIN S.R.L." contra "Grafipack"). Acá se corrige, y si se
 * deja tildado "Recordar", la próxima factura con ese mismo nombre impreso
 * entra derecho al proveedor correcto sin que nadie toque nada.
 */
function SelectorProveedor({
  factura,
  onReload,
}: {
  factura: FacturaDetalle;
  onReload: () => Promise<void>;
}) {
  const [abierto, setAbierto] = useState(false);
  const [proveedores, setProveedores] = useState<Array<{ id: string; nombre: string }>>([]);
  const [elegido, setElegido] = useState('');
  const [recordar, setRecordar] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!abierto || proveedores.length) return;
    void (async () => {
      try {
        const res = await api.get<{ proveedores: Array<{ id: string; nombre: string }> }>(
          '/admin/proveedores',
        );
        setProveedores(res.proveedores ?? []);
      } catch {
        setMsg('No pude traer la lista de proveedores.');
      }
    })();
  }, [abierto, proveedores.length]);

  async function guardar() {
    if (!elegido) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.patch<{ aliasGuardado: string | null; aliasConflicto: string | null }>(
        `/admin/facturas/${factura.id}/proveedor`,
        { proveedorId: elegido, guardarAlias: recordar },
      );
      if (r.aliasConflicto) {
        // No se pisa en silencio: redirigir facturas futuras sin avisar es
        // peor que no recordar nada.
        setMsg(
          `Cambié el proveedor, pero NO guardé el vínculo: "${r.aliasConflicto}" ya está` +
            ' asociado a otro proveedor. Corregilo desde la ficha del proveedor.',
        );
      } else {
        setAbierto(false);
      }
      await onReload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'No pude cambiar el proveedor.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="text-sm text-ink-500">
      <div className="flex items-center gap-2 flex-wrap">
        <span>
          Proveedor:{' '}
          <span
            className={cn(
              'font-medium',
              factura.proveedorSinIdentificar ? 'text-pomodoro-600' : 'text-ink-900',
            )}
          >
            {factura.proveedor.nombre}
          </span>
        </span>
        <button
          type="button"
          onClick={() => setAbierto((v) => !v)}
          className="text-2xs text-teresita-700 hover:underline"
        >
          {abierto ? 'cancelar' : factura.proveedorSinIdentificar ? 'asignar proveedor' : 'no es este'}
        </button>
      </div>

      {/* Sin esto la factura queda colgada del casillero de espera sumando
          deuda de nadie, y en la pantalla no se distingue de una normal. */}
      {factura.proveedorSinIdentificar && !abierto && (
        <p className="mt-1 text-2xs text-pomodoro-600">
          El sistema no pudo leer de quién es esta factura. Asignale el proveedor antes de
          aprobarla: hasta que lo hagas, no se le suma la deuda a nadie.
        </p>
      )}

      {abierto && (
        <div className="mt-2 bg-surface-sunken rounded-md p-3 space-y-2">
          <p className="text-2xs text-ink-500">
            {factura.proveedorSinIdentificar ? (
              <>Elegí de quién es esta factura. El sistema no pudo leer el nombre del papel.</>
            ) : (
              <>
                Elegí el proveedor que ya tenés cargado. El nombre que trajo la factura fue{' '}
                <span className="font-medium text-ink-700">{factura.proveedor.nombre}</span>.
              </>
            )}
          </p>
          <select
            value={elegido}
            onChange={(e) => setElegido(e.target.value)}
            className="input text-sm py-1.5 w-full"
          >
            <option value="">— elegir proveedor —</option>
            {proveedores
              .filter((p) => p.id !== factura.proveedor.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre}
                </option>
              ))}
          </select>
          {/* Sin nombre leído no hay nada que recordar: el que tiene es el del
              casillero del sistema. Guardarlo mandaría TODAS las facturas
              ilegibles a este proveedor. El server también lo bloquea. */}
          <label
            className={cn(
              'flex items-start gap-2 cursor-pointer text-2xs text-ink-700',
              factura.proveedorSinIdentificar && 'hidden',
            )}
          >
            <input
              type="checkbox"
              checked={recordar}
              onChange={(e) => setRecordar(e.target.checked)}
              className="w-3.5 h-3.5 mt-0.5"
            />
            <span>
              Recordar para la próxima
              <span className="block text-ink-500">
                Las facturas que vengan con el nombre{' '}
                <span className="font-medium">{factura.proveedor.nombre}</span> van a ir solas a
                este proveedor. Se puede cambiar después.
              </span>
            </span>
          </label>
          {msg && <p className="text-2xs text-pomodoro-600">{msg}</p>}
          <Button size="sm" onClick={guardar} disabled={busy || !elegido}>
            {busy ? 'Guardando...' : 'Cambiar proveedor'}
          </Button>
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Vista read-only (estados ya validados)
// ────────────────────────────────────────────────────────────────────────

function ReadOnlyView({
  factura,
  onEditar,
}: {
  factura: FacturaDetalle;
  onEditar: () => void;
}) {
  // Con plata ya imputada, editar dejaría el saldo del proveedor mintiendo
  // (pagado > total, o una deuda que no existe). El backend lo rechaza igual;
  // acá se explica antes de que la encargada toque el botón.
  const imputada = Number(factura.totalPagado) > 0.01;
  const verPagos = useCapacidad('pagos-factura');
  return (
    <>
      <div className="flex items-center justify-end gap-3">
        {imputada && (
          <div className="text-right text-2xs text-ink-500">
            <p>Tiene pagos imputados: para corregirla, desimputá los pagos primero.</p>
            {verPagos && (
              <Link href={`/admin/facturas/${factura.id}/pagos`} className="text-sm text-teresita-700 underline hover:text-teresita-900">
                Ir a los pagos adjuntos
              </Link>
            )}
          </div>
        )}
        <Button variant="secondary" size="sm" onClick={onEditar} disabled={imputada} type="button">
          Editar factura
        </Button>
      </div>
      {factura.items.length > 0 ? (
        <section className="card overflow-hidden">
          <header className="px-4 py-3 border-b border-cream-300 bg-surface-sunken">
            <h2 className="font-display text-md text-ink-900">Productos ({factura.items.length})</h2>
          </header>
          <table className="w-full text-sm hidden md:table">
            <thead className="text-2xs first-letter:uppercase text-ink-500 border-b border-cream-200">
              <tr>
                <th className="text-left px-4 py-2">Producto</th>
                <th className="text-right px-4 py-2">Cantidad</th>
                <th className="text-right px-4 py-2">Precio u.</th>
                <th className="text-right px-4 py-2">IVA%</th>
                <th className="text-right px-4 py-2">Subtotal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-200">
              {factura.items.map((it) => (
                <tr key={it.id}>
                  <td className="px-4 py-2">
                    <div className="text-ink-900">{it.descripcion}</div>
                    {it.insumo && <div className="text-2xs text-ink-500">↳ {it.insumo.categoria}</div>}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-ink-700">
                    {Number(it.cantidad).toFixed(2)} {it.unidad.toLowerCase()}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-ink-700">
                    <MoneyAmount value={it.precioUnitario} />
                  </td>
                  <td className="px-4 py-2 text-right text-2xs text-ink-500">{Number(it.alicuotaIva).toFixed(0)}%</td>
                  <td className="px-4 py-2 text-right">
                    <MoneyAmount value={it.subtotal} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Tarjetas (mobile) */}
          <div className="md:hidden divide-y divide-cream-200">
            {factura.items.map((it) => (
              <div key={it.id} className="p-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-ink-900 truncate">{it.descripcion}</div>
                  <div className="text-2xs font-mono text-ink-500 truncate">
                    {Number(it.cantidad).toFixed(2)} {it.unidad.toLowerCase()} ×{' '}
                    <MoneyAmount value={it.precioUnitario} /> · IVA{' '}
                    {Number(it.alicuotaIva).toFixed(0)}%
                    {it.insumo && ` · ↳ ${it.insumo.categoria}`}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <MoneyAmount value={it.subtotal} className="text-md" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <section className="card p-4 text-sm text-ink-500 italic">Esta factura se cargó sin desglose de items.</section>
      )}

      <section className="card p-5">
        <div className="grid grid-cols-2 gap-2 text-sm font-mono max-w-sm ml-auto">
          <span className="text-ink-500">Neto gravado:</span>
          <span className="text-right">
            <MoneyAmount value={factura.netoGravado} />
          </span>
          <span className="text-ink-500">IVA 21%:</span>
          <span className="text-right">
            <MoneyAmount value={factura.iva21} />
          </span>
          {/* Cada percepción con SU nombre, y no un "otros impuestos" mudo:
              el punto de cargarlas es poder reconocerlas tres meses después. */}
          {(factura.percepciones ?? []).map((pc) => (
            <Fragment key={pc.id}>
              <span className="text-ink-500">{pc.concepto}:</span>
              <span className="text-right">
                <MoneyAmount value={pc.monto} />
              </span>
            </Fragment>
          ))}
          <span className="border-t border-cream-300 pt-2 font-semibold text-ink-900">Total:</span>
          <span className="border-t border-cream-300 pt-2 text-right font-semibold">
            <MoneyAmount value={factura.total} className="text-md text-teresita-700" />
          </span>
          {Number(factura.totalPagado) > 0 && (
            <>
              <span className="text-ink-500">Pagado:</span>
              <span className="text-right text-basil-600">
                <MoneyAmount value={factura.totalPagado} />
              </span>
              <span className="font-medium text-pomodoro-600">Saldo:</span>
              <span className="text-right font-medium text-pomodoro-600">
                <MoneyAmount value={factura.saldo} />
              </span>
            </>
          )}
        </div>
      </section>

      {factura.pagosFactura.length > 0 && (
        <section className="card p-5">
          <h2 className="font-display text-md text-ink-900 mb-3">Pagos aplicados</h2>
          <ul className="space-y-1 text-sm">
            {factura.pagosFactura.map((pf) => (
              <li key={pf.id} className="flex justify-between border-b border-cream-200 pb-2 last:border-0">
                <div>
                  <div className="text-ink-700">
                    {pf.pago.cuenta.nombre} · {pf.pago.metodo}
                  </div>
                  <div className="text-2xs text-ink-500">
                    {new Date(pf.pago.fecha).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}
                    {pf.pago.numeroReferencia && ` · ref. ${pf.pago.numeroReferencia}`}
                  </div>
                </div>
                <MoneyAmount value={pf.montoAplicado} className="text-basil-600 font-medium" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {factura.observaciones && (
        <section className="card p-5">
          <h2 className="font-display text-md text-ink-900 mb-2">Observaciones</h2>
          <p className="text-sm text-ink-700 italic">{factura.observaciones}</p>
        </section>
      )}
    </>
  );
}
