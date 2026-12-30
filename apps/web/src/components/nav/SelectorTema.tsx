'use client';

import { useEffect, useState } from 'react';
import { Icono, type NombreIcono } from '@/iconos/Icono';
import { cn } from '@/lib/cn';
import { aplicarTema, escucharTema, guardarTema, leerTema, type Tema } from '@/tema/tema';

const OPCIONES: Array<{ tema: Tema; label: string; icono: NombreIcono }> = [
  { tema: 'claro', label: 'Claro', icono: 'sol' },
  { tema: 'oscuro', label: 'Oscuro', icono: 'luna' },
  { tema: 'auto', label: 'Automático', icono: 'pantalla' },
];

/** Claro / oscuro / automático. `compacto` = sólo los símbolos. */
export function SelectorTema({ compacto = false }: { compacto?: boolean }) {
  const [tema, setTema] = useState<Tema>('claro');

  useEffect(() => {
    setTema(leerTema());
    aplicarTema();
    return escucharTema(setTema);
  }, []);

  return (
    <div role="radiogroup" aria-label="Apariencia" className="inline-flex gap-0.5 rounded-full bg-cream-200 p-0.5">
      {OPCIONES.map((o) => {
        const elegido = tema === o.tema;
        return (
          <button
            key={o.tema}
            type="button"
            role="radio"
            aria-checked={elegido}
            aria-label={o.label}
            title={o.label}
            onClick={() => guardarTema(o.tema)}
            className={cn(
              'flex items-center gap-1.5 rounded-full text-sm transition-colors',
              compacto ? 'p-1.5' : 'px-3 py-1.5',
              elegido ? 'bg-white text-ink-900 shadow-sm font-medium' : 'text-ink-500 hover:text-ink-900',
            )}
          >
            <Icono nombre={o.icono} />
            {!compacto && o.label}
          </button>
        );
      })}
    </div>
  );
}
