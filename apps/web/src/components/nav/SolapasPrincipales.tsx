'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { SelectorTema } from './SelectorTema';

export type AreaPrincipal = 'admin' | 'pedidos' | 'encargos' | 'aplicaciones';

/**
 * Barra de áreas — la navegación principal entre las áreas del programa. Cada una tiene su color (el mismo que su pantalla) para
 * que el personal sepa dónde está de un vistazo:
 *
 *   ADMIN (celeste acero) · PEDIDOS (verde teresita) · ENCARGOS (marrón madera)
 *   · APPS (naranja azafrán: los pedidos que entran por RAPPI y las otras apps)
 *
 * La solapa ADMIN sólo aparece para usuarios ADMIN. En el login (401) no se
 * renderiza nada: `visible` queda en false y la barra no ocupa alto.
 *
 * Queda SIEMPRE fija arriba (sticky). En el celular la solapa activa muestra
 * símbolo + nombre y las demás sólo el símbolo: con los cuatro nombres la barra
 * medía más que la pantalla y toda la página se podía correr de costado.
 */
const SOLAPAS: Array<{
  area: AreaPrincipal;
  label: string;
  icono: string;
  href: string;
  soloAdmin?: boolean;
  activa: string;
  inactiva: string;
}> = [
  {
    area: 'admin',
    label: 'Admin',
    icono: '📊',
    href: '/admin',
    soloAdmin: true,
    activa: 'bg-steel-700 text-white',
    inactiva: 'text-steel-600 hover:bg-steel-100',
  },
  {
    area: 'pedidos',
    label: 'Pedidos',
    icono: '🍝',
    href: '/cargar-pedido',
    activa: 'bg-teresita-700 text-white',
    inactiva: 'text-teresita-700 hover:bg-teresita-50',
  },
  {
    area: 'encargos',
    label: 'Encargos',
    icono: '📦',
    href: '/encargos',
    activa: 'bg-wood-700 text-white',
    inactiva: 'text-wood-600 hover:bg-wood-100',
  },
  {
    area: 'aplicaciones',
    label: 'Apps',
    icono: '📱',
    href: '/aplicaciones',
    activa: 'bg-saffron-600 text-white',
    inactiva: 'text-saffron-600 hover:bg-saffron-50',
  },
];

export function SolapasPrincipales({ activa }: { activa: AreaPrincipal }) {
  const pathname = usePathname();
  const [rol, setRol] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  // El login está dentro del segmento (vendedor): ahí no hay áreas que ofrecer.
  // (En modo demo /auth/me responde igual, así que no alcanza con el 401.)
  const esLogin = pathname === '/login';

  useEffect(() => {
    if (esLogin) return;
    api
      .getCached<{ usuario: { rol: string } }>('/auth/me', 5 * 60_000)
      .then((me) => {
        setRol(me.usuario.rol);
        setVisible(true);
      })
      .catch(() => setVisible(false));
  }, [esLogin]);

  if (esLogin || !visible) return null;

  const solapas = SOLAPAS.filter((s) => !s.soloAdmin || rol === 'ADMIN');

  return (
    <nav
      // h-solapas: los layouts a pantalla completa restan este alto (ver
      // --solapas-h en globals.css). No cambiar el alto sin ajustar esa var.
      className="h-solapas shrink-0 sticky top-0 z-40 flex items-center gap-1 px-2 lg:px-4 bg-white border-b border-cream-200"
      aria-label="Áreas del programa"
    >
      {solapas.map((s) => {
        const esActiva = s.area === activa;
        return (
          <Link
            key={s.area}
            href={s.href}
            aria-current={esActiva ? 'page' : undefined}
            aria-label={s.label}
            className={cn(
              'h-10 flex items-center justify-center gap-2 rounded-full select-none transition-colors',
              esActiva
                ? cn('px-4 text-sm font-semibold shadow-sm', s.activa)
                : cn('flex-1 md:flex-none px-1 md:px-4 text-sm font-medium', s.inactiva),
            )}
          >
            <span aria-hidden className="text-md leading-none">{s.icono}</span>
            <span className={cn(!esActiva && 'hidden md:inline')}>{s.label}</span>
          </Link>
        );
      })}
      {/* En el celular se elige desde «Más opciones»: acá no entra. */}
      <div className="hidden md:block ml-auto">
        <SelectorTema compacto />
      </div>
    </nav>
  );
}
