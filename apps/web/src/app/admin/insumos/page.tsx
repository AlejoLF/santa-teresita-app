'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { AvisosDePrecio } from '@/components/admin/AvisosDePrecio';
import { ExcelProveedores } from '@/components/admin/ExcelProveedores';
import { ActividadProveedores } from '@/components/admin/ActividadProveedores';
import { ConciliacionProveedores } from '@/components/admin/ConciliacionProveedores';
import { cn } from '@/lib/cn';

interface Proveedor {
  id: string;
  nombre: string;
  categoriaPrincipal: string | null;
  cuit: string | null;
  telefono: string | null;
  saldoAdeudado: string;
  facturasPendientes: number;
  proximoVencimiento: string | null;
  activo: boolean;
}

interface Insumo {
  id: string;
  nombre: string;
  categoria: string;
  unidadCompra: string;
  presentacion: string | null;
  stockActual: string;
  stockMinimo: string | null;
  proveedorPrincipal: { id: string; nombre: string } | null;
  proveedores: Array<{
    id: string;
    nombre: string;
    esPrincipal: boolean;
    precioUltimo: string | null;
    fechaUltimoPrecio: string | null;
  }>;
  precioVigente: string | null;
  fechaVigente: string | null;
  diasDesdePrecio: number | null;
  frescura: 'reciente' | 'medio' | 'viejo' | null;
}

const UNIDAD_LABEL: Record<string, string> = {
  KG: 'kg',
  GRAMOS: 'g',
  UNIDAD: 'u',
  LITRO: 'L',
  CAJA: 'caja',
  BOLSA: 'bolsa',
  PAQUETE: 'paq',
  DOCENA: 'doc',
  OTRO: '—',
};

const CATEGORIA_LABEL: Record<string, string> = {
  VERDULERIA: 'Verdulería',
  LACTEOS: 'Lácteos',
  CARNES: 'Carnes',
  POLLO: 'Pollo',
  HUEVOS: 'Huevos',
  HARINAS: 'Harinas',
  CONDIMENTOS: 'Condimentos',
  ENVASES: 'Envases',
  LIMPIEZA: 'Limpieza',
  BEBIDAS: 'Bebidas',
  SIN_TACC: 'Sin TACC',
  POSTRES: 'Postres',
  OTROS: 'Otros',
};

type Tab = 'proveedores' | 'insumos' | 'avisos' | 'excel';

const TABS = ['proveedores', 'insumos', 'avisos', 'excel'] as const;

export default function InsumosYProveedoresPage() {
  // El tab puede venir por URL: el dashboard linkea directo a los avisos de
  // aumento, y sin esto caería en Proveedores y habría que buscarlos.
  const searchParams = useSearchParams();
  const inicial = searchParams.get('tab');
  const [tab, setTab] = useState<Tab>(
    TABS.includes(inicial as Tab) ? (inicial as Tab) : 'proveedores',
  );
  const [avisosPendientes, setAvisosPendientes] = useState(0);

  // Contador para el badge del tab. La pantalla de avisos lo actualiza al
  // resolver uno (ver `onCambio`), así que esto es sólo el valor inicial.
  useEffect(() => {
    api
      .get<{ pendientes: { avisosPrecio: number } }>('/admin/pendientes')
      .then((r) => setAvisosPendientes(r.pendientes.avisosPrecio ?? 0))
      .catch(() => {
        /* silencioso: el badge no vale una pantalla de error */
      });
  }, []);

  // Estable a propósito: `AvisosDePrecio` la tiene como dependencia de su
  // fetch. Una función nueva en cada render lo dispararía en loop.
  const handleAvisos = useCallback((n: number) => setAvisosPendientes(n), []);

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <header className="flex items-baseline justify-between">
        <div>
          <h1 className="font-display text-xl text-ink-900">Insumos y proveedores</h1>
          <p className="text-sm text-ink-500">Catálogo de insumos y proveedores con saldos.</p>
        </div>
      </header>

      <nav className="flex gap-1 border-b border-cream-300 overflow-x-auto">
        {(
          [
            { v: 'proveedores', label: 'Proveedores' },
            { v: 'insumos', label: 'Insumos' },
            { v: 'avisos', label: 'Avisos de precio' },
            { v: 'excel', label: 'Excel' },
          ] as const
        ).map((t) => (
          <button
            key={t.v}
            onClick={() => setTab(t.v)}
            className={cn(
              'px-4 py-2 text-sm font-medium transition-colors border-b-2 whitespace-nowrap',
              tab === t.v
                ? 'border-teresita-700 text-teresita-700'
                : 'border-transparent text-ink-500 hover:text-ink-700',
            )}
          >
            {t.label}
            {t.v === 'avisos' && avisosPendientes > 0 && (
              <span className="ml-1.5 bg-pomodoro-600 text-white text-2xs font-mono rounded-full px-1.5 py-0.5">
                {avisosPendientes}
              </span>
            )}
          </button>
        ))}
      </nav>

      {tab === 'proveedores' && <ProveedoresTab />}
      {tab === 'insumos' && <InsumosTab />}
      {tab === 'avisos' && <AvisosDePrecio onCambio={handleAvisos} />}
      {tab === 'excel' && <ExcelProveedores />}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Tab: Proveedores
// ────────────────────────────────────────────────────────────────────────

function ProveedoresTab() {
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalEdit, setModalEdit] = useState<'nuevo' | string | null>(null);
  const [vista, setVista] = useState<'lista' | 'buscar'>('lista');

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('q', search.trim());
      const res = await api.get<{ proveedores: Proveedor[] }>(
        `/admin/proveedores?${params.toString()}`,
      );
      setProveedores(res.proveedores);
      setError(null);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) {
        setError('No se pudieron cargar los proveedores');
      }
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  async function eliminarProveedor(id: string, nombre: string) {
    if (!confirm(`¿Eliminar el proveedor "${nombre}"? Se oculta de los listados (las facturas históricas se conservan).`)) {
      return;
    }
    try {
      await api.delete(`/admin/proveedores/${id}`);
      void fetchData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo eliminar el proveedor');
    }
  }

  const totalAdeudado = proveedores.reduce((acc, p) => acc + Math.max(0, Number(p.saldoAdeudado)), 0);
  const conSaldo = proveedores.filter((p) => Number(p.saldoAdeudado) > 0);

  return (
    <div className="space-y-3">
      <ConciliacionProveedores onAplicada={() => void fetchData()} />
      {/* Dos vistas: la lista de proveedores (con su saldo) y el buscador de
          facturas y pagos de todos, igual al de Aportes y egresos. */}
      <nav className="flex gap-1" role="tablist">
        {([
          ['lista', 'Proveedores'],
          ['buscar', '🔎 Buscar facturas y pagos'],
        ] as const).map(([clave, label]) => (
          <button
            key={clave}
            role="tab"
            aria-selected={vista === clave}
            onClick={() => setVista(clave)}
            className={cn(
              'px-3 py-1.5 rounded-md text-sm transition-colors',
              vista === clave ? 'bg-teresita-700 text-cream-50 font-medium' : 'bg-cream-200 text-ink-700 hover:bg-cream-300',
            )}
          >
            {label}
          </button>
        ))}
      </nav>
      {vista === 'buscar' ? (
        <ActividadProveedores />
      ) : (
      <>
      <div className="flex items-baseline justify-between">
        <div>
          <p className="text-sm text-ink-500">
            {proveedores.length} proveedores · {conSaldo.length} con saldo adeudado
          </p>
        </div>
        <div className="flex items-baseline gap-4">
          <button
            type="button"
            onClick={() => setModalEdit('nuevo')}
            className="text-sm text-teresita-700 hover:underline font-medium"
          >
            + Nuevo proveedor
          </button>
          <div className="text-right">
            <div className="text-2xs text-ink-500 first-letter:uppercase">Total adeudado</div>
            <MoneyAmount value={totalAdeudado.toFixed(2)} className="text-lg text-pomodoro-600" />
          </div>
        </div>
      </div>

      <section className="card p-3">
        <input
          type="search"
          placeholder="🔍 Buscar por nombre, CUIT, rubro, localidad..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="input"
        />
      </section>

      {error && (
        <div className="bg-pomodoro-100 text-pomodoro-600 px-4 py-2 rounded text-sm">{error}</div>
      )}

      <section className="card overflow-hidden">
        <table className="w-full text-sm hidden md:table">
          <thead className="bg-surface-sunken text-2xs first-letter:uppercase text-ink-500 border-b border-cream-300">
            <tr>
              <th className="text-left px-4 py-2">Proveedor</th>
              <th className="text-left px-4 py-2">Categoría</th>
              <th className="text-right px-4 py-2">Facturas pendientes</th>
              <th className="text-right px-4 py-2">Saldo adeudado</th>
              <th className="text-left px-4 py-2">Próx. venc.</th>
              <th className="px-4 py-2 w-8"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {loading && (
              <tr>
                <td colSpan={6} className="text-center text-ink-500 py-8">
                  Cargando...
                </td>
              </tr>
            )}
            {!loading && proveedores.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-ink-500 py-8">
                  Sin proveedores
                </td>
              </tr>
            )}
            {proveedores.map((p) => {
              const saldo = Number(p.saldoAdeudado);
              const venc = p.proximoVencimiento ? new Date(p.proximoVencimiento) : null;
              const venceProximo = venc && venc.getTime() < Date.now() + 7 * 86400 * 1000;
              const vencido = venc && venc.getTime() < Date.now();
              return (
                <tr key={p.id} className="hover:bg-cream-100 transition-colors">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/insumos/${p.id}`}
                      className="font-medium text-ink-900 hover:text-teresita-700"
                    >
                      {p.nombre}
                    </Link>
                    {p.cuit && (
                      <div className="text-2xs font-mono text-ink-500">{p.cuit}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-ink-700 text-xs">
                    {p.categoriaPrincipal ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-right text-ink-700 font-mono">
                    {p.facturasPendientes}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {saldo > 0 ? (
                      <MoneyAmount
                        value={p.saldoAdeudado}
                        className="text-pomodoro-600 font-medium"
                      />
                    ) : saldo < -0.01 ? (
                      <span className="text-basil-600 font-medium" title="Las notas de crédito superan a lo adeudado">
                        a favor <MoneyAmount value={String(-saldo)} />
                      </span>
                    ) : (
                      <span className="text-ink-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {venc ? (
                      <span
                        className={cn(
                          'font-mono',
                          vencido && 'text-pomodoro-600 font-semibold',
                          !vencido && venceProximo && 'text-saffron-600',
                          !vencido && !venceProximo && 'text-ink-500',
                        )}
                      >
                        {vencido && '⚠ '}
                        {venc.toLocaleDateString('es-AR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' })}
                      </span>
                    ) : (
                      <span className="text-ink-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-ink-300 whitespace-nowrap">
                    <button
                      onClick={() => setModalEdit(p.id)}
                      className="text-xs text-teresita-700 hover:underline mr-2"
                      title="Editar datos del proveedor"
                    >
                      ✎
                    </button>
                    <button
                      onClick={() => eliminarProveedor(p.id, p.nombre)}
                      className="text-xs text-pomodoro-600 hover:underline mr-2"
                      title="Eliminar proveedor"
                    >
                      🗑
                    </button>
                    <Link href={`/admin/insumos/${p.id}`} className="hover:text-teresita-700">
                      →
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Tarjetas (mobile) */}
        <div className="md:hidden divide-y divide-cream-200">
          {loading && <div className="p-6 text-center text-ink-500">Cargando...</div>}
          {!loading && proveedores.length === 0 && (
            <div className="p-6 text-center text-ink-500">Sin proveedores</div>
          )}
          {proveedores.map((p) => {
            const saldo = Number(p.saldoAdeudado);
            const venc = p.proximoVencimiento ? new Date(p.proximoVencimiento) : null;
            const venceProximo = venc && venc.getTime() < Date.now() + 7 * 86400 * 1000;
            const vencido = venc && venc.getTime() < Date.now();
            return (
              <div key={p.id} className="p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      href={`/admin/insumos/${p.id}`}
                      className="font-medium text-ink-900 hover:text-teresita-700 truncate block"
                    >
                      {p.nombre}
                    </Link>
                    <div className="text-2xs font-mono text-ink-500 truncate">
                      {p.categoriaPrincipal ?? '—'}
                      {p.cuit && ` · ${p.cuit}`}
                      {' · '}
                      {p.facturasPendientes} fact. pend.
                    </div>
                    {venc && (
                      <div
                        className={cn(
                          'text-2xs font-mono mt-0.5',
                          vencido && 'text-pomodoro-600 font-semibold',
                          !vencido && venceProximo && 'text-saffron-600',
                          !vencido && !venceProximo && 'text-ink-500',
                        )}
                      >
                        {vencido && '⚠ '}
                        vence{' '}
                        {venc.toLocaleDateString('es-AR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' })}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-right flex flex-col items-end gap-1">
                    {saldo > 0 ? (
                      <MoneyAmount
                        value={p.saldoAdeudado}
                        className="text-md text-pomodoro-600 font-medium"
                      />
                    ) : (
                      <span className="text-ink-300">—</span>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setModalEdit(p.id)}
                        className="text-xs text-teresita-700"
                        title="Editar datos del proveedor"
                      >
                        ✎
                      </button>
                      <button
                        onClick={() => eliminarProveedor(p.id, p.nombre)}
                        className="text-xs text-pomodoro-600"
                        title="Eliminar proveedor"
                      >
                        🗑
                      </button>
                      <Link
                        href={`/admin/insumos/${p.id}`}
                        className="text-ink-300 hover:text-teresita-700"
                      >
                        →
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      </>
      )}

      {modalEdit && (
        <ProveedorEditModal
          proveedorId={modalEdit === 'nuevo' ? null : modalEdit}
          onClose={() => setModalEdit(null)}
          onSaved={() => {
            setModalEdit(null);
            void fetchData();
          }}
        />
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Modal de crear / editar proveedor
// ────────────────────────────────────────────────────────────────────────

interface ProveedorEditable {
  nombre: string;
  razonSocial?: string | null;
  cuit?: string | null;
  condicionIva?:
    | 'RESPONSABLE_INSCRIPTO'
    | 'MONOTRIBUTO'
    | 'EXENTO'
    | 'CONSUMIDOR_FINAL'
    | null;
  direccion?: string | null;
  localidad?: string | null;
  telefono?: string | null;
  email?: string | null;
  personaContacto?: string | null;
  categoriaPrincipal?: string | null;
  plazoPagoDias?: number;
  observaciones?: string | null;
  activo?: boolean;
}

function ProveedorEditModal({
  proveedorId,
  onClose,
  onSaved,
}: {
  proveedorId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const esNuevo = proveedorId === null;
  const [form, setForm] = useState<ProveedorEditable>({ nombre: '', plazoPagoDias: 0, activo: true });
  const [cargando, setCargando] = useState(!esNuevo);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (esNuevo) return;
    void (async () => {
      try {
        const r = await api.get<{ proveedor: ProveedorEditable }>(
          `/admin/proveedores/${proveedorId}`,
        );
        setForm({
          nombre: r.proveedor.nombre,
          razonSocial: r.proveedor.razonSocial ?? '',
          cuit: r.proveedor.cuit ?? '',
          condicionIva: r.proveedor.condicionIva ?? null,
          direccion: r.proveedor.direccion ?? '',
          localidad: r.proveedor.localidad ?? '',
          telefono: r.proveedor.telefono ?? '',
          email: r.proveedor.email ?? '',
          personaContacto: r.proveedor.personaContacto ?? '',
          categoriaPrincipal: r.proveedor.categoriaPrincipal ?? '',
          plazoPagoDias: r.proveedor.plazoPagoDias ?? 0,
          observaciones: r.proveedor.observaciones ?? '',
          activo: r.proveedor.activo ?? true,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo cargar el proveedor');
      } finally {
        setCargando(false);
      }
    })();
  }, [proveedorId, esNuevo]);

  function setField<K extends keyof ProveedorEditable>(k: K, v: ProveedorEditable[K]) {
    setForm((prev) => ({ ...prev, [k]: v }));
  }

  async function guardar() {
    if (!form.nombre.trim()) {
      setError('El nombre es obligatorio');
      return;
    }
    setGuardando(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        nombre: form.nombre.trim(),
        razonSocial: form.razonSocial || null,
        cuit: form.cuit || null,
        condicionIva: form.condicionIva || null,
        direccion: form.direccion || null,
        localidad: form.localidad || null,
        telefono: form.telefono || null,
        email: form.email || null,
        personaContacto: form.personaContacto || null,
        categoriaPrincipal: form.categoriaPrincipal || null,
        plazoPagoDias: form.plazoPagoDias ?? 0,
        observaciones: form.observaciones || null,
      };
      if (esNuevo) {
        await api.post('/admin/proveedores', body);
      } else {
        body.activo = form.activo;
        await api.patch(`/admin/proveedores/${proveedorId}`, body);
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center p-4 pt-12"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-lg shadow-modal w-full max-w-2xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-cream-300 flex items-baseline justify-between sticky top-0 bg-white z-10">
          <h2 className="font-display text-md text-teresita-700">
            {esNuevo ? 'Nuevo proveedor' : `Editar: ${form.nombre || '—'}`}
          </h2>
          <button onClick={onClose} className="text-ink-500 text-xl leading-none">
            ×
          </button>
        </header>

        {cargando ? (
          <div className="p-6 text-center text-ink-500">Cargando…</div>
        ) : (
          <div className="p-4 space-y-3">
            {error && (
              <div className="bg-pomodoro-100 text-pomodoro-600 px-3 py-2 rounded text-sm">
                {error}
              </div>
            )}

            <Field label="Nombre / razón comercial *">
              <input
                type="text"
                value={form.nombre}
                onChange={(e) => setField('nombre', e.target.value)}
                maxLength={120}
                className="input w-full"
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Razón social (formal)">
                <input
                  type="text"
                  value={form.razonSocial ?? ''}
                  onChange={(e) => setField('razonSocial', e.target.value)}
                  maxLength={160}
                  className="input w-full"
                />
              </Field>
              <Field label="CUIT">
                <input
                  type="text"
                  value={form.cuit ?? ''}
                  onChange={(e) => setField('cuit', e.target.value)}
                  maxLength={20}
                  placeholder="20-12345678-9"
                  className="input w-full font-mono"
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Condición frente a IVA">
                <select
                  value={form.condicionIva ?? ''}
                  onChange={(e) =>
                    setField('condicionIva', (e.target.value || null) as ProveedorEditable['condicionIva'])
                  }
                  className="input w-full"
                >
                  <option value="">—</option>
                  <option value="RESPONSABLE_INSCRIPTO">Responsable Inscripto</option>
                  <option value="MONOTRIBUTO">Monotributo</option>
                  <option value="EXENTO">Exento</option>
                  <option value="CONSUMIDOR_FINAL">Consumidor Final</option>
                </select>
              </Field>
              <Field label="Categoría principal">
                <input
                  type="text"
                  value={form.categoriaPrincipal ?? ''}
                  onChange={(e) => setField('categoriaPrincipal', e.target.value)}
                  maxLength={80}
                  placeholder="Lácteos, Harinas, etc."
                  className="input w-full"
                />
              </Field>
            </div>

            <Field label="Dirección">
              <input
                type="text"
                value={form.direccion ?? ''}
                onChange={(e) => setField('direccion', e.target.value)}
                maxLength={200}
                placeholder="Calle, número, piso/dpto"
                className="input w-full"
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Localidad">
                <input
                  type="text"
                  value={form.localidad ?? ''}
                  onChange={(e) => setField('localidad', e.target.value)}
                  maxLength={80}
                  className="input w-full"
                />
              </Field>
              <Field label="Persona de contacto">
                <input
                  type="text"
                  value={form.personaContacto ?? ''}
                  onChange={(e) => setField('personaContacto', e.target.value)}
                  maxLength={120}
                  className="input w-full"
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Teléfono">
                <input
                  type="tel"
                  value={form.telefono ?? ''}
                  onChange={(e) => setField('telefono', e.target.value)}
                  maxLength={40}
                  className="input w-full"
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  value={form.email ?? ''}
                  onChange={(e) => setField('email', e.target.value)}
                  maxLength={120}
                  className="input w-full"
                />
              </Field>
            </div>

            <Field label="Plazo de pago (días)">
              <input
                type="number"
                min="0"
                max="365"
                value={form.plazoPagoDias ?? 0}
                onChange={(e) => setField('plazoPagoDias', Number(e.target.value) || 0)}
                className="input w-32"
              />
            </Field>

            <Field label="Observaciones">
              <textarea
                value={form.observaciones ?? ''}
                onChange={(e) => setField('observaciones', e.target.value)}
                maxLength={500}
                rows={3}
                className="input w-full"
              />
            </Field>

            {!esNuevo && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.activo ?? true}
                  onChange={(e) => setField('activo', e.target.checked)}
                />
                <span>Proveedor activo (visible en listas y formularios)</span>
              </label>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-cream-300">
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm text-ink-500 hover:text-ink-700"
              >
                Cancelar
              </button>
              <button
                onClick={guardar}
                disabled={guardando}
                className="px-4 py-2 bg-teresita-700 text-cream-50 rounded text-sm font-medium hover:bg-teresita-900 disabled:opacity-50"
              >
                {guardando ? 'Guardando…' : esNuevo ? 'Crear proveedor' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-2xs first-letter:uppercase text-ink-500 mb-1">{label}</div>
      {children}
    </label>
  );
}

// ────────────────────────────────────────────────────────────────────────
//   Tab: Insumos (búsqueda por insumo)
// ────────────────────────────────────────────────────────────────────────

function InsumosTab() {
  const [insumos, setInsumos] = useState<Insumo[]>([]);
  const [search, setSearch] = useState('');
  const [categoria, setCategoria] = useState('');
  const [expandido, setExpandido] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '500' });
      if (search.trim()) params.set('q', search.trim());
      if (categoria) params.set('categoria', categoria);
      const res = await api.get<{ insumos: Insumo[] }>(
        `/admin/insumos-catalogo?${params.toString()}`,
      );
      setInsumos(res.insumos);
      setError(null);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) {
        setError('No se pudieron cargar los insumos');
      }
    } finally {
      setLoading(false);
    }
  }, [search, categoria]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const categorias = useMemo(() => {
    return Array.from(new Set(insumos.map((i) => i.categoria))).sort();
  }, [insumos]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-500">
        {insumos.length} insumos en catálogo · buscá por nombre y vé qué proveedor lo provee al
        mejor precio.
      </p>

      <section className="card p-3 flex flex-wrap gap-3 items-center">
        <input
          type="search"
          placeholder="🔍 Buscar por nombre, presentación o proveedor..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="input flex-1 min-w-[260px]"
        />
        <select
          value={categoria}
          onChange={(e) => setCategoria(e.target.value)}
          className="input w-auto"
        >
          <option value="">Todas las categorías</option>
          {categorias.map((c) => (
            <option key={c} value={c}>
              {CATEGORIA_LABEL[c] ?? c}
            </option>
          ))}
        </select>
      </section>

      {error && (
        <div className="bg-pomodoro-100 text-pomodoro-600 px-4 py-2 rounded text-sm">{error}</div>
      )}

      <section className="card overflow-hidden">
        <table className="w-full text-sm hidden md:table">
          <thead className="bg-surface-sunken text-2xs first-letter:uppercase text-ink-500 border-b border-cream-300">
            <tr>
              <th className="text-left px-4 py-2">Insumo</th>
              <th className="text-left px-4 py-2">Categoría</th>
              <th className="text-left px-4 py-2">Presentación / unidad</th>
              <th className="text-left px-4 py-2">Proveedor principal</th>
              <th className="text-right px-4 py-2">Precio actual</th>
              <th className="text-left px-4 py-2">Última actualización</th>
              <th className="px-3 py-2 w-8"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-cream-200">
            {loading && (
              <tr>
                <td colSpan={7} className="text-center text-ink-500 py-8">
                  Cargando...
                </td>
              </tr>
            )}
            {!loading && insumos.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center text-ink-500 py-8">
                  No hay insumos en el catálogo todavía. Cargá uno desde la página del proveedor.
                </td>
              </tr>
            )}
            {insumos.map((i) => {
              const expanded = expandido === i.id;
              const presentacion =
                i.presentacion ??
                `por ${UNIDAD_LABEL[i.unidadCompra] ?? i.unidadCompra.toLowerCase()}`;
              return (
                <FilaInsumo
                  key={i.id}
                  insumo={i}
                  expanded={expanded}
                  presentacion={presentacion}
                  onToggle={() => setExpandido(expanded ? null : i.id)}
                />
              );
            })}
          </tbody>
        </table>

        {/* Tarjetas (mobile) */}
        <div className="md:hidden divide-y divide-cream-200">
          {loading && <div className="p-6 text-center text-ink-500">Cargando...</div>}
          {!loading && insumos.length === 0 && (
            <div className="p-6 text-center text-ink-500">
              No hay insumos en el catálogo todavía. Cargá uno desde la página del proveedor.
            </div>
          )}
          {insumos.map((i) => {
            const expanded = expandido === i.id;
            const presentacion =
              i.presentacion ??
              `por ${UNIDAD_LABEL[i.unidadCompra] ?? i.unidadCompra.toLowerCase()}`;
            return (
              <TarjetaInsumo
                key={i.id}
                insumo={i}
                expanded={expanded}
                presentacion={presentacion}
                onToggle={() => setExpandido(expanded ? null : i.id)}
              />
            );
          })}
        </div>
      </section>
    </div>
  );
}

function FilaInsumo({
  insumo: i,
  expanded,
  presentacion,
  onToggle,
}: {
  insumo: Insumo;
  expanded: boolean;
  presentacion: string;
  onToggle: () => void;
}) {
  const tieneVarios = i.proveedores.length > 1;
  const frescuraTone =
    i.frescura === 'reciente'
      ? 'bg-basil-100 text-basil-600'
      : i.frescura === 'medio'
        ? 'bg-saffron-100 text-saffron-600'
        : i.frescura === 'viejo'
          ? 'bg-pomodoro-100 text-pomodoro-600'
          : 'bg-cream-200 text-ink-500';
  const frescuraLabel =
    i.diasDesdePrecio === null
      ? 'sin precio'
      : i.diasDesdePrecio === 0
        ? 'hoy'
        : i.diasDesdePrecio === 1
          ? 'ayer'
          : `hace ${i.diasDesdePrecio} días`;

  return (
    <>
      <tr className="hover:bg-cream-100 transition-colors">
        <td className="px-4 py-3">
          <div className="font-medium text-ink-900">{i.nombre}</div>
          {Number(i.stockActual) > 0 && (
            <div className="text-2xs text-ink-500">stock: {i.stockActual}</div>
          )}
        </td>
        <td className="px-4 py-3 text-xs text-ink-700">
          {CATEGORIA_LABEL[i.categoria] ?? i.categoria}
        </td>
        <td className="px-4 py-3 text-xs text-ink-700">{presentacion}</td>
        <td className="px-4 py-3 text-xs">
          {i.proveedorPrincipal ? (
            <Link
              href={`/admin/insumos/${i.proveedorPrincipal.id}`}
              className="text-teresita-700 hover:underline"
            >
              {i.proveedorPrincipal.nombre}
            </Link>
          ) : (
            <span className="text-ink-300">— sin asignar</span>
          )}
          {tieneVarios && (
            <span className="ml-1 text-2xs text-ink-500">
              (+{i.proveedores.length - 1} más)
            </span>
          )}
        </td>
        <td className="px-4 py-3 text-right">
          {i.precioVigente ? (
            <MoneyAmount value={i.precioVigente} className="font-mono" />
          ) : (
            <span className="text-ink-300">—</span>
          )}
        </td>
        <td className="px-4 py-3 text-xs">
          <span
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded',
              frescuraTone,
            )}
          >
            {i.frescura === 'reciente' && '↑'}
            {i.frescura === 'medio' && '⏰'}
            {i.frescura === 'viejo' && '⚠'}
            {frescuraLabel}
          </span>
        </td>
        <td className="px-3 py-3 text-right">
          {tieneVarios && (
            <button
              onClick={onToggle}
              className="text-xs text-teresita-700 hover:underline whitespace-nowrap"
            >
              {expanded ? '−' : '+'} {expanded ? 'cerrar' : 'comparar'}
            </button>
          )}
        </td>
      </tr>
      {expanded && tieneVarios && (
        <tr>
          <td colSpan={7} className="px-4 py-3 bg-cream-100">
            <div className="text-2xs first-letter:uppercase text-ink-500 mb-2">
              Proveedores que venden este insumo
            </div>
            <table className="w-full text-xs">
              <thead className="text-ink-500">
                <tr>
                  <th className="text-left py-1">Proveedor</th>
                  <th className="text-right py-1">Precio</th>
                  <th className="text-left py-1">Última actualización</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cream-200">
                {i.proveedores.map((p) => {
                  const fecha = p.fechaUltimoPrecio ? new Date(p.fechaUltimoPrecio) : null;
                  return (
                    <tr key={p.id}>
                      <td className="py-1.5">
                        <Link
                          href={`/admin/insumos/${p.id}`}
                          className="text-ink-900 hover:text-teresita-700"
                        >
                          {p.nombre}
                        </Link>
                        {p.esPrincipal && (
                          <span className="ml-2 text-2xs bg-teresita-50 text-teresita-700 px-1.5 py-0.5 rounded">
                            principal
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 text-right font-mono">
                        {p.precioUltimo ? (
                          <MoneyAmount value={p.precioUltimo} />
                        ) : (
                          <span className="text-ink-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 text-ink-700">
                        {fecha
                          ? fecha.toLocaleDateString('es-AR', {
                              timeZone: 'UTC', // fechaUltimoPrecio es @db.Date
                              day: '2-digit',
                              month: '2-digit',
                              year: 'numeric',
                            })
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

function TarjetaInsumo({
  insumo: i,
  expanded,
  presentacion,
  onToggle,
}: {
  insumo: Insumo;
  expanded: boolean;
  presentacion: string;
  onToggle: () => void;
}) {
  const tieneVarios = i.proveedores.length > 1;
  const frescuraTone =
    i.frescura === 'reciente'
      ? 'bg-basil-100 text-basil-600'
      : i.frescura === 'medio'
        ? 'bg-saffron-100 text-saffron-600'
        : i.frescura === 'viejo'
          ? 'bg-pomodoro-100 text-pomodoro-600'
          : 'bg-cream-200 text-ink-500';
  const frescuraLabel =
    i.diasDesdePrecio === null
      ? 'sin precio'
      : i.diasDesdePrecio === 0
        ? 'hoy'
        : i.diasDesdePrecio === 1
          ? 'ayer'
          : `hace ${i.diasDesdePrecio} días`;

  return (
    <div className="p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-medium text-ink-900 truncate">{i.nombre}</div>
          <div className="text-2xs font-mono text-ink-500 truncate">
            {CATEGORIA_LABEL[i.categoria] ?? i.categoria} · {presentacion}
            {Number(i.stockActual) > 0 && ` · stock ${i.stockActual}`}
          </div>
          <div className="text-2xs text-ink-500 truncate mt-0.5">
            {i.proveedorPrincipal ? (
              <Link
                href={`/admin/insumos/${i.proveedorPrincipal.id}`}
                className="text-teresita-700 hover:underline"
              >
                {i.proveedorPrincipal.nombre}
              </Link>
            ) : (
              <span className="text-ink-300">— sin proveedor</span>
            )}
            {tieneVarios && (
              <span className="ml-1 text-ink-500">(+{i.proveedores.length - 1} más)</span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          {i.precioVigente ? (
            <MoneyAmount value={i.precioVigente} className="text-md font-mono" />
          ) : (
            <span className="text-ink-300">—</span>
          )}
          <div className="mt-1">
            <span
              className={cn(
                'inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs',
                frescuraTone,
              )}
            >
              {i.frescura === 'reciente' && '↑'}
              {i.frescura === 'medio' && '⏰'}
              {i.frescura === 'viejo' && '⚠'}
              {frescuraLabel}
            </span>
          </div>
        </div>
      </div>
      {tieneVarios && (
        <button
          onClick={onToggle}
          className="mt-2 text-xs text-teresita-700 hover:underline"
        >
          {expanded ? '− cerrar' : '+ comparar proveedores'}
        </button>
      )}
      {expanded && tieneVarios && (
        <div className="mt-2 bg-cream-100 rounded-md p-2 space-y-1">
          <div className="text-2xs first-letter:uppercase text-ink-500">
            Proveedores que venden este insumo
          </div>
          {i.proveedores.map((p) => {
            const fecha = p.fechaUltimoPrecio ? new Date(p.fechaUltimoPrecio) : null;
            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 py-1 border-b border-cream-200 last:border-0 text-xs"
              >
                <div className="min-w-0">
                  <Link
                    href={`/admin/insumos/${p.id}`}
                    className="text-ink-900 hover:text-teresita-700"
                  >
                    {p.nombre}
                  </Link>
                  {p.esPrincipal && (
                    <span className="ml-1 text-2xs bg-teresita-50 text-teresita-700 px-1.5 py-0.5 rounded">
                      principal
                    </span>
                  )}
                  <div className="text-2xs text-ink-500">
                    {fecha
                      ? fecha.toLocaleDateString('es-AR', {
                          timeZone: 'UTC', // fechaUltimoPrecio es @db.Date
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                        })
                      : '—'}
                  </div>
                </div>
                <div className="shrink-0 text-right font-mono">
                  {p.precioUltimo ? (
                    <MoneyAmount value={p.precioUltimo} />
                  ) : (
                    <span className="text-ink-300">—</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
