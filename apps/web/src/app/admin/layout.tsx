'use client';

import { detectStandalone } from '@/components/InstallPrompt';
import { Marca } from '@/components/Marca';
import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { SyncStatusBadge } from '@/components/admin/SyncStatusBadge';
import { SolapasPrincipales } from '@/components/nav/SolapasPrincipales';
import { SelectorTema } from '@/components/nav/SelectorTema';
import { Icono } from '@/iconos/Icono';
import { useNovedadesAsistente } from '@/lib/asistente';
import { useAltoVisible } from '@/lib/useAltoVisible';

interface NavItem {
  label: string;
  href: string;
  icon: string;
  hint?: string;
  group?: string;
}

// Tabs principales en mobile (Wireframe 09): 4 ítems máximo + "Más"
const MOBILE_TABS = [
  { label: 'Inicio', href: '/admin', icon: '🏠' },
  { label: 'Ventas', href: '/admin/ventas', icon: '🧾' },
  { label: 'Movimientos', href: '/admin/movimientos', icon: '💸' },
];

const NAV: NavItem[] = [
  { group: 'Inicio', label: 'Dashboard', href: '/admin', icon: '📊' },
  { group: 'Inicio', label: 'Asistente', href: '/admin/asistente', icon: '💬' },
  { group: 'Movimientos', label: 'Ventas', href: '/admin/ventas', icon: '🧾' },
  { group: 'Movimientos', label: 'Encargos', href: '/admin/encargos', icon: '🗓️' },
  { group: 'Movimientos', label: 'Aportes y egresos', href: '/admin/movimientos', icon: '💸' },
  { group: 'Movimientos', label: 'Cuentas y saldos', href: '/admin/cuentas', icon: '💰' },
  { group: 'Movimientos', label: 'Facturas de compra', href: '/admin/facturas', icon: '📑' },
  { group: 'Productos', label: 'Catálogo', href: '/admin/productos', icon: '📋' },
  { group: 'Administración', label: 'Empleados', href: '/admin/empleados', icon: '👥' },
  { group: 'Administración', label: 'Banco de horas', href: '/admin/banco-horas', icon: '⏱️' },
  { group: 'Administración', label: 'Clientes', href: '/admin/clientes', icon: '🤝' },
  { group: 'Administración', label: 'Mayoristas / Cta. Cte.', href: '/admin/mayoristas', icon: '🏢' },
  { group: 'Administración', label: 'Insumos y proveedores', href: '/admin/insumos', icon: '📦' },
  { group: 'Administración', label: 'Delivery', href: '/admin/delivery', icon: '🛵' },
  { group: 'Administración', label: 'Horarios', href: '/admin/horarios', icon: '🕐' },
  { group: 'Administración', label: 'Analytics', href: '/admin/analytics', icon: '📈' },
  { group: 'Administración', label: 'Configuración', href: '/admin/configuracion', icon: '⚙️' },
  { group: 'Administración', label: 'Errores', href: '/admin/errores', icon: '🚨' },
  { group: 'Administración', label: 'Listas y opciones', href: '/admin/listas', icon: '🧩' },
  { group: 'Caja', label: 'Sesión actual', href: '/admin/sesion-actual', icon: '📅' },
  { group: 'Caja', label: 'Cierres', href: '/admin/cierres', icon: '💵' },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [usuario, setUsuario] = useState<{ nombre: string; rol: string } | null>(null);
  const [verificando, setVerificando] = useState(true);
  const [pendientes, setPendientes] = useState(0);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  // Sheet: en mobile, sidebar oculta detrás de hamburger / "Más"
  const [sheetOpen, setSheetOpen] = useState(false);
  // Respuestas del asistente sin leer (pedidos y dudas). Sólo con sesión de admin.
  const novedadesAsistente = useNovedadesAsistente(!!usuario);
  // Celular: la app ocupa exactamente lo que se ve y sólo scrollea el contenido.
  const tecladoAbierto = useAltoVisible();
  // El chat ocupa todo el alto y maneja su propio scroll.
  const pantallaCompleta = pathname.startsWith('/admin/asistente');

  // Versión del .exe — la trae /version del API local. Cacheamos el
  // resultado 1h porque la versión solo cambia al instalar update.
  useEffect(() => {
    api
      .getCached<{ version: string }>('/version', 60 * 60_000)
      .then((r) => setAppVersion(r.version))
      .catch(() => setAppVersion(null));
  }, []);

  // Cerrar el sheet al cambiar de ruta
  useEffect(() => {
    setSheetOpen(false);
  }, [pathname]);

  useEffect(() => {
    (async () => {
      try {
        const me = await api.getCached<{ usuario: { nombre: string; rol: string } }>(
          '/auth/me',
          5 * 60_000,
        );
        if (me.usuario.rol !== 'ADMIN') {
          router.replace('/cargar-pedido');
          return;
        }
        setUsuario(me.usuario);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) router.replace('/login');
      } finally {
        setVerificando(false);
      }
    })();
  }, [router]);

  // Polling de pendientes para badge de notificaciones
  useEffect(() => {
    const fetchPendientes = async () => {
      try {
        // Endpoint dedicado y liviano: 3 counts en paralelo (~100 bytes)
        // en lugar del dashboard completo (~5-10KB y 15 queries) que se
        // usaba antes solo para leer estos 3 contadores.
        const d = await api.get<{
          pendientes: {
            facturasSinValidar: number;
            cambiosExcelPendientes: number;
            sesionesSinAprobar: number;
          };
        }>('/admin/pendientes');
        const total =
          d.pendientes.facturasSinValidar +
          d.pendientes.cambiosExcelPendientes +
          d.pendientes.sesionesSinAprobar;
        setPendientes(total);
      } catch {
        /* silencioso */
      }
    };
    void fetchPendientes();
    // 60s en lugar de 30s: el badge de notificaciones no es urgente al segundo.
    // En layout admin esto evita doblar requests al dashboard cuando se
    // navega entre tabs.
    const id = setInterval(fetchPendientes, 60_000);
    return () => clearInterval(id);
  }, []);

  if (verificando) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 text-ink-500">
        <Marca version="icono" className="h-16 animate-pulse" />
        Verificando sesión...
      </div>
    );
  }

  // Agrupar NAV por group
  const groups = NAV.reduce<Record<string, NavItem[]>>((acc, item) => {
    const g = item.group ?? 'Otros';
    if (!acc[g]) acc[g] = [];
    acc[g].push(item);
    return acc;
  }, {});

  const renderNavGroups = (compact = false) =>
    Object.entries(groups).map(([group, items]) => (
      <div key={group} className="mb-4">
        <div
          className={cn(
            'px-6 py-1 text-2xs font-medium text-ink-400',
            compact && 'px-4',
          )}
        >
          {group}
        </div>
        {items.map((item) => {
          const active =
            pathname === item.href ||
            (item.href !== '/admin' && pathname.startsWith(item.href));
          const disabled = item.hint === 'pronto';
          return disabled ? (
            <div
              key={item.href}
              className="px-5 py-2 flex items-center justify-between text-sm text-ink-300 cursor-not-allowed"
            >
              <span className="flex items-center gap-2">
                <span>{item.icon}</span>
                <span>{item.label}</span>
              </span>
              <span className="text-2xs">pronto</span>
            </div>
          ) : (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'mx-3 px-3 py-2 rounded-md flex items-center gap-3 text-sm transition-colors',
                active
                  ? 'bg-steel-100 text-steel-700 font-semibold'
                  : 'text-ink-600 hover:bg-steel-50 hover:text-ink-900',
              )}
            >
              <span className="text-md leading-none">{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.href === '/admin/asistente' && novedadesAsistente > 0 && (
                <span className="bg-pomodoro-600 text-white text-2xs font-mono rounded-full min-w-4 h-4 px-1 flex items-center justify-center">
                  {novedadesAsistente}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    ));

  return (
    // Identidad ADMIN: celeste acero (steel). Convive con el verde de PEDIDOS
    // y el marrón de ENCARGOS — misma saturación baja, distinto tono.
    //
    // En el celular es una "cáscara" de alto fijo (.pantalla-app): solapas,
    // encabezado y menú de abajo quedan quietos y lo ÚNICO que scrollea es
    // <main>. En la compu sigue scrolleando la página, como siempre.
    <div className="pantalla-app lg:min-h-screen flex flex-col bg-surface-app-admin">
      <SolapasPrincipales activa="admin" />
      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[240px_1fr]">
      {/* Sidebar — solo desktop */}
      <aside className="hidden lg:flex bg-white border-r border-cream-200 flex-col">
        <div className="px-5 py-4 border-b border-cream-200">
          <Link href="/admin" className="block">
            <Marca className="w-full" />
          </Link>
        </div>

        <nav className="flex-1 overflow-y-auto py-3">{renderNavGroups()}</nav>

        <div className="px-5 py-3 border-t border-cream-200 text-xs text-ink-500">
          {appVersion ? `v${appVersion}` : 'v?'} · {usuario?.nombre}
        </div>
      </aside>

      {/* Main */}
      <div className="flex-1 min-h-0 flex flex-col min-w-0">
        {/* Header — desktop */}
        <header className="hidden lg:flex bg-white border-b border-cream-200 px-6 py-3 items-center justify-between">
          <div className="text-sm text-ink-500">
            Sesión Admin · <span className="text-ink-700 font-medium">{usuario?.nombre}</span>
          </div>
          <div className="flex items-center gap-4">
            <SyncStatusBadge />
            <button
              onClick={() => router.push('/cargar-pedido')}
              className="bg-teresita-700 text-white hover:bg-teresita-800 shadow-sm px-4 py-1.5 rounded-full text-sm font-medium transition-colors flex items-center gap-1.5"
              title="Cargar un pedido como vendedor"
            >
              <Icono nombre="mas" />
              <span>Cargar pedido</span>
            </button>
            <button
              onClick={() => router.push('/admin')}
              className="relative text-ink-600 hover:text-ink-900 text-md leading-none"
              title="Notificaciones"
            >
              🔔
              {pendientes > 0 && (
                <span className="absolute -top-1 -right-1 bg-pomodoro-600 text-white text-[10px] leading-none font-semibold rounded-full w-4 h-4 flex items-center justify-center">
                  {pendientes}
                </span>
              )}
            </button>
            <button
              onClick={async () => {
                await api.post('/auth/logout', {});
                router.push('/login');
              }}
              className="text-sm text-ink-500 hover:text-pomodoro-600"
            >
              Cerrar sesión
            </button>
          </div>
        </header>

        {/* Header — mobile (Wireframe 09) */}
        <header className="lg:hidden shrink-0 bg-white border-b border-cream-200 text-ink-700 px-3 py-1.5 flex items-center justify-between z-30">
          <button
            onClick={() => setSheetOpen(true)}
            className="relative p-1.5 text-lg leading-none"
            aria-label="Abrir menú"
          >
            ☰
            {novedadesAsistente > 0 && (
              <span className="absolute top-0.5 right-0.5 w-2.5 h-2.5 rounded-full bg-pomodoro-600 border-2 border-white" />
            )}
          </button>
          <Link href="/admin" className="flex items-center gap-2">
            <Marca className="h-[14px]" />
          </Link>
          <div className="flex items-center gap-1">
            <button
              onClick={() => router.push('/cargar-pedido')}
              className="p-1.5 text-lg leading-none"
              aria-label="Cargar pedido"
              title="Cargar pedido"
            >
              <Icono nombre="mas" />
            </button>
            <button
              onClick={() => router.push('/admin')}
              className="relative p-1.5 text-lg leading-none"
              aria-label="Notificaciones"
            >
              🔔
              {pendientes > 0 && (
                <span className="absolute -top-1 -right-1 bg-pomodoro-600 text-white text-[10px] leading-none font-semibold rounded-full w-4 h-4 flex items-center justify-center">
                  {pendientes}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* El padding va en el div de adentro y no en <main>: así lo que quede
            `sticky top-0` se pega al borde de arriba, sin una franja en el medio. */}
        <main
          className={cn(
            // lg:overscroll-auto: en la compu scrollea la página, no <main>; con contain
            // Chrome se traga la rueda del mouse.
            'flex-1 min-h-0 overflow-x-hidden lg:overflow-x-auto overscroll-contain lg:overscroll-auto',
            // Un costado fijo (la foto de la factura) se pega al que scrollea: en la compu
            // es la página, así que ahí <main> no puede ser un contenedor con scroll.
            'xl:has-[[data-costado-fijo]]:!overflow-visible',
            pantallaCompleta ? 'overflow-y-hidden lg:overflow-y-auto' : 'overflow-y-auto',
          )}
        >
          <div className={pantallaCompleta ? 'h-full lg:h-auto lg:p-6' : 'p-3 sm:p-4 lg:p-6'}>{children}</div>
        </main>

        {/* Bottom tabs — solo mobile. Sólo símbolos (el nombre va en aria-label).
            El padding de abajo los despega de la barra de gestos del celular. */}
        <nav
          className={cn(
            'lg:hidden shrink-0 bg-white border-t border-cream-200 grid grid-cols-3 z-30 pt-1',
            'pb-[max(0.5rem,env(safe-area-inset-bottom))]',
            tecladoAbierto && 'hidden',
          )}
          aria-label="Menú principal"
        >
          {MOBILE_TABS.map((tab) => {
            const active =
              pathname === tab.href ||
              (tab.href !== '/admin' && pathname.startsWith(tab.href));
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-label={tab.label}
                aria-current={active ? 'page' : undefined}
                className="flex items-center justify-center"
              >
                <span
                  className={cn(
                    'h-10 w-14 flex items-center justify-center rounded-full text-lg transition-colors',
                    active ? 'bg-steel-100 text-steel-700' : 'text-ink-500',
                  )}
                >
                  {tab.icon}
                </span>
              </Link>
            );
          })}
        </nav>

        {/* Sheet de navegación secundaria — mobile */}
        {sheetOpen && (
          <div
            className="lg:hidden fixed inset-0 bg-black/50 z-40"
            onClick={() => setSheetOpen(false)}
          >
            <aside
              className="absolute bottom-0 inset-x-0 bg-white rounded-t-xl shadow-modal max-h-[85vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="px-5 py-4 border-b border-cream-200 flex items-center justify-between">
                <div>
                  <div className="font-display text-md text-ink-900">Más opciones</div>
                  <div className="text-2xs text-ink-500">{usuario?.nombre}</div>
                </div>
                <button
                  onClick={() => setSheetOpen(false)}
                  className="text-ink-500 text-xl leading-none"
                  aria-label="Cerrar"
                >
                  ✕
                </button>
              </header>
              <nav className="flex-1 overflow-y-auto py-3">
                {renderNavGroups()}
                {!detectStandalone() && (
                  <button
                    onClick={() => {
                      setSheetOpen(false);
                      window.dispatchEvent(new Event('sta:install-open'));
                    }}
                    className="mx-5 mt-2 flex items-center gap-2 text-sm font-medium text-teresita-700"
                  >
                    📱 Usar como app (sin la barra del navegador)
                  </button>
                )}
              </nav>
              <footer className="px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-cream-200 flex items-center justify-between gap-3">
                <SelectorTema compacto />
                <button
                  onClick={async () => {
                    await api.post('/auth/logout', {});
                    router.push('/login');
                  }}
                  className="flex items-center gap-1.5 text-sm text-pomodoro-600 hover:underline"
                >
                  <Icono nombre="salir" />
                  Cerrar sesión
                </button>
              </footer>
            </aside>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
