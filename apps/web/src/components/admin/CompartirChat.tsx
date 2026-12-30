'use client';

import { useState } from 'react';
import { Icono, type NombreIcono } from '@/iconos/Icono';

/** Lo que se comparte: el texto y, si es una captura, la foto. */
export interface ParaCompartir {
  titulo: string;
  texto: string;
  archivo?: File;
}

/**
 * Compartir un mensaje o la conversación entera.
 *
 * En el celular abre la hoja de compartir del teléfono (WhatsApp, Telegram,
 * mail, lo que tenga instalado). En la compu —o si el teléfono no la tiene—
 * muestra un cartelito con WhatsApp, Telegram, mail y copiar.
 */
export function useCompartir() {
  const [dialogo, setDialogo] = useState<ParaCompartir | null>(null);

  const compartir = async (c: ParaCompartir) => {
    const esTactil = window.matchMedia('(pointer: coarse)').matches;
    if (!esTactil || !navigator.share) {
      setDialogo(c);
      return;
    }
    const conFoto = c.archivo && navigator.canShare?.({ files: [c.archivo] });
    try {
      await navigator.share(
        conFoto ? { files: [c.archivo!], ...(c.texto && { text: c.texto }) } : { text: c.texto },
      );
    } catch (e) {
      // AbortError = cerró la hoja sin elegir nada: no es una falla.
      if ((e as Error).name !== 'AbortError') setDialogo(c);
    }
  };

  const ui = dialogo && <Dialogo c={dialogo} onCerrar={() => setDialogo(null)} />;
  return { compartir, ui };
}

async function copiar(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false;
  }
}

function Dialogo({ c, onCerrar }: { c: ParaCompartir; onCerrar: () => void }) {
  const [aviso, setAviso] = useState<string | null>(null);
  const t = encodeURIComponent(c.texto);
  // Un link de mail muy largo no abre en Windows: se corta y va el texto copiado.
  const cuerpoMail = encodeURIComponent(c.texto.length > 1200 ? `${c.texto.slice(0, 1200)}…` : c.texto);
  const destinos: Array<{ label: string; icono: NombreIcono; href: string }> = [
    { label: 'WhatsApp', icono: 'whatsapp', href: `https://wa.me/?text=${t}` },
    { label: 'Telegram', icono: 'telegram', href: `https://t.me/share/url?url=${t}` },
    { label: 'Mail', icono: 'mail', href: `mailto:?subject=${encodeURIComponent(c.titulo)}&body=${cuerpoMail}` },
  ];
  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-3"
      onClick={onCerrar}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Compartir"
        className="w-full max-w-sm rounded-xl bg-white p-4 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-md text-ink-900">Compartir</h2>
          <button onClick={onCerrar} aria-label="Cerrar" className="text-lg leading-none text-ink-500">
            ✕
          </button>
        </div>
        <p className="mt-2 max-h-24 overflow-hidden whitespace-pre-wrap rounded-md bg-steel-50 px-3 py-2 text-xs text-ink-500">
          {c.texto}
        </p>
        <div className="mt-3 grid grid-cols-4 gap-2 text-center text-xs text-ink-700">
          {destinos.map((d) => (
            <a
              key={d.label}
              href={d.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() =>
                void copiar(c.texto).then(
                  (ok) => ok && setAviso('El texto también quedó copiado: si no aparece solo, pegalo.'),
                )
              }
              className="rounded-lg border border-steel-200 py-2.5 hover:bg-steel-50"
            >
              <div className="text-xl leading-none mb-1.5">
                <Icono nombre={d.icono} />
              </div>
              {d.label}
            </a>
          ))}
          <button
            onClick={() =>
              void copiar(c.texto).then((ok) => setAviso(ok ? 'Copiado ✓' : 'No se pudo copiar.'))
            }
            className="rounded-lg border border-steel-200 py-2.5 hover:bg-steel-50"
          >
            <div className="text-xl leading-none mb-1.5">
              <Icono nombre="catalogo" />
            </div>
            Copiar
          </button>
        </div>
        {aviso && <p className="mt-3 text-xs text-ink-500">{aviso}</p>}
      </div>
    </div>
  );
}
