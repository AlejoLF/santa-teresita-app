'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { SolapasPrincipales } from '@/components/nav/SolapasPrincipales';

/**
 * Layout de la pestaña APPS: los pedidos que entran por las aplicaciones
 * (RAPPI hoy; PedidosYa y MELI cuando se conecten). Identidad NARANJA
 * AZAFRÁN para que no se confunda con el POS ni con Encargos. Accesible por
 * vendedor y admin.
 */
export default function AplicacionesLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [rol, setRol] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const me = await api.getCached<{ usuario: { rol: string } }>('/auth/me', 5 * 60_000);
        setRol(me.usuario.rol);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) router.replace('/login');
      }
    })();
  }, [router]);

  return (
    <div className="min-h-screen bg-surface-app-vendedor text-ink-700">
      <SolapasPrincipales activa="aplicaciones" />
      <header className="bg-white border-b border-cream-200 text-saffron-600 px-3 lg:px-6 py-2.5 flex items-center justify-between gap-3 sticky top-solapas z-30">
        <Link href="/aplicaciones" className="flex items-center gap-2 min-w-0">
          <span className="text-xl">📱</span>
          <span className="font-display text-lg text-ink-900">Apps</span>
          <span className="text-xs text-ink-500 hidden sm:inline">pedidos de RAPPI y las otras aplicaciones</span>
        </Link>
        <div className="flex items-center gap-4 text-sm">
          {rol === 'ADMIN' && (
            <button onClick={() => router.push('/admin/configuracion/integraciones')} className="text-ink-500 hover:text-ink-900 transition-colors">
              Integraciones
            </button>
          )}
        </div>
      </header>
      {children}
    </div>
  );
}
