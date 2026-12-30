'use client';

import { useEffect, useRef, useState } from 'react';
import { Marca } from '@/components/Marca';
import { detectStandalone } from '@/components/InstallPrompt';

/**
 * /instalar — el link para pasarle a cualquiera que quiera la app en su celular,
 * sin App Store ni Play Store.
 *   - iPhone / iPad: baja el perfil de ./iphone/route.ts.
 *   - Android: Chrome instala la app web como una app de verdad.
 */

type Equipo = 'iphone' | 'android' | 'otro';
type EventoInstalar = Event & { prompt: () => Promise<void> };

function detectarEquipo(): Equipo {
  const ua = navigator.userAgent;
  // El iPad se presenta como Mac; lo delata la pantalla táctil.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iphone';
  return /Android/.test(ua) ? 'android' : 'otro';
}

function Pasos({ children }: { children: React.ReactNode[] }) {
  return (
    <ol className="space-y-3">
      {children.map((paso, i) => (
        <li key={i} className="flex gap-3 text-sm text-ink-700 leading-relaxed">
          <span className="shrink-0 w-6 h-6 rounded-full bg-cream-200 text-ink-900 text-xs font-semibold flex items-center justify-center">
            {i + 1}
          </span>
          <span className="min-w-0">{paso}</span>
        </li>
      ))}
    </ol>
  );
}

const BOTON = 'block w-full text-center bg-teresita-700 text-white rounded-full py-3 font-semibold';

export default function InstalarPage() {
  const [equipo, setEquipo] = useState<Equipo | null>(null);
  const [instalada, setInstalada] = useState(false);
  const [listo, setListo] = useState(false);
  const evento = useRef<EventoInstalar | null>(null);

  useEffect(() => {
    setEquipo(detectarEquipo());
    setInstalada(detectStandalone());
    const guardar = (e: Event) => {
      e.preventDefault();
      evento.current = e as EventoInstalar;
      setListo(true);
    };
    const hecho = () => setInstalada(true);
    window.addEventListener('beforeinstallprompt', guardar);
    window.addEventListener('appinstalled', hecho);
    return () => {
      window.removeEventListener('beforeinstallprompt', guardar);
      window.removeEventListener('appinstalled', hecho);
    };
  }, []);

  return (
    <div className="min-h-dvh flex flex-col items-center px-5 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <Marca version="completo" className="w-40 mb-6" />
      <main className="w-full max-w-sm space-y-4">
        <h1 className="text-xl font-semibold text-ink-900 text-center">Instalar la app</h1>

        {instalada && (
          <p className="card p-4 text-sm text-ink-700 text-center">
            Ya está instalada. Abrila desde el ícono de la pantalla de inicio.
          </p>
        )}

        {!instalada && (equipo === 'iphone' || equipo === 'otro') && (
          <section className="card p-5 space-y-4" aria-label="iPhone y iPad">
            <h2 className="font-semibold text-ink-900">🍎 iPhone o iPad</h2>
            <a href="/instalar/iphone" className={BOTON}>
              Descargar para iPhone
            </a>
            <Pasos>
              {[
                <>
                  Tiene que ser en <b>Safari</b>. Si arriba ves una ✕, tocá primero la <b>brújula</b> de abajo.
                </>,
                <>
                  Tocá <b>Descargar para iPhone</b> y después <b>Permitir</b>.
                </>,
                <>
                  Abrí <b>Ajustes</b> y tocá <b>Perfil descargado</b>, arriba de todo. Si no está, buscalo en{' '}
                  <b>General → VPN y gestión de dispositivos</b>.
                </>,
                <>
                  Tocá <b>Instalar</b> y poné el código del teléfono. Va a decir <b>No firmado</b>: es porque no pasa por
                  Apple. Sólo agrega el ícono.
                </>,
                <>
                  Si tenías un ícono anterior, borralo y usá el nuevo. La primera vez te pide el PIN.
                </>,
              ]}
            </Pasos>
          </section>
        )}

        {!instalada && (equipo === 'android' || equipo === 'otro') && (
          <section className="card p-5 space-y-4" aria-label="Android">
            <h2 className="font-semibold text-ink-900">🤖 Android</h2>
            {listo && equipo === 'android' && (
              <button type="button" className={BOTON} onClick={() => void evento.current?.prompt()}>
                Instalar
              </button>
            )}
            <Pasos>
              {[
                <>
                  Abrí esta página en <b>Chrome</b>.
                </>,
                <>
                  Tocá <b>Instalar</b>. Si no ves el botón, abrí el menú ⋮ y elegí <b>Agregar a la pantalla principal</b>{' '}
                  → <b>Instalar</b>.
                </>,
                <>Queda con las demás aplicaciones del teléfono, a pantalla completa.</>,
              ]}
            </Pasos>
          </section>
        )}

        <a href="/login" className="block text-center text-sm text-ink-500 py-2">
          Usarla sin instalar
        </a>
      </main>
    </div>
  );
}
