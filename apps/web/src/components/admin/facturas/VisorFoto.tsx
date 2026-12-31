'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointer, type ReactNode } from 'react';
import { Icono, type NombreIcono } from '@/iconos/Icono';
import { useImagenFoto } from '@/lib/fotosFactura';
import { cn } from '@/lib/cn';

/**
 * La foto de una factura, para leerla sin tener el papel.
 *
 * Doble clic (o la lupa) acerca en ese punto y otra vez vuelve; la rueda y
 * pellizcar también acercan; arrastrando se mueve. Con varias hojas, se pasa de
 * una a otra abajo.
 */

const MAX = 6;
const LUPA = 2.5;

interface Vista {
  z: number;
  x: number;
  y: number;
}
const ENTERA: Vista = { z: 1, x: 0, y: 0 };

export function VisorFoto({
  fotos,
  className,
  extra,
  onAmpliar,
}: {
  fotos: string[];
  className?: string;
  /** Botones propios de la pantalla (sumar hoja, cerrar…). */
  extra?: ReactNode;
  onAmpliar?: () => void;
}) {
  const [i, setI] = useState(0);
  const hoja = Math.min(i, fotos.length - 1);
  const { url, error } = useImagenFoto(fotos[hoja] ?? null);
  const caja = useRef<HTMLDivElement>(null);
  const [medida, setMedida] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [giro, setGiro] = useState(0);
  const [v, setV] = useState<Vista>(ENTERA);
  const [suave, setSuave] = useState(false);

  useEffect(() => {
    setV(ENTERA);
    setGiro(0);
  }, [url]);

  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const o = new ResizeObserver(() => setMedida({ w: el.clientWidth, h: el.clientHeight }));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const deCostado = giro % 180 !== 0;
  const anchoReal = deCostado ? natural.h : natural.w;
  const altoReal = deCostado ? natural.w : natural.h;
  const entra = anchoReal && medida.w ? Math.min(medida.w / anchoReal, medida.h / altoReal) : 0;

  /** Que la foto no se pueda perder de vista: los bordes no pasan del recuadro. */
  const acotar = useCallback(
    (n: Vista): Vista => {
      const z = Math.min(MAX, Math.max(1, n.z));
      const mx = Math.max(0, (anchoReal * entra * z - medida.w) / 2);
      const my = Math.max(0, (altoReal * entra * z - medida.h) / 2);
      return { z, x: Math.min(mx, Math.max(-mx, n.x)), y: Math.min(my, Math.max(-my, n.y)) };
    },
    [anchoReal, altoReal, entra, medida],
  );

  /** Acercar dejando quieto el punto (cx, cy) de la pantalla. */
  const acercar = useCallback(
    (z2: (z: number) => number, cx?: number, cy?: number) => {
      const r = caja.current?.getBoundingClientRect();
      if (!r) return;
      const px = (cx ?? r.left + r.width / 2) - r.left - r.width / 2;
      const py = (cy ?? r.top + r.height / 2) - r.top - r.height / 2;
      setV((a) => {
        const z = Math.min(MAX, Math.max(1, z2(a.z)));
        const k = z / a.z;
        return acotar({ z, x: px - (px - a.x) * k, y: py - (py - a.y) * k });
      });
    },
    [acotar],
  );

  const alternar = (cx?: number, cy?: number) => {
    setSuave(true);
    acercar((z) => (z > 1.05 ? 1 : LUPA), cx, cy);
  };
  const paso = (k: number) => {
    setSuave(true);
    acercar((z) => z * k);
  };

  // A mano y no con onWheel: React lo registra pasivo y no deja frenar el scroll.
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const rueda = (e: WheelEvent) => {
      e.preventDefault();
      setSuave(false);
      acercar((z) => z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018)), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', rueda, { passive: false });
    return () => el.removeEventListener('wheel', rueda);
  }, [acercar]);

  const dedos = useRef(new Map<number, { x: number; y: number }>());
  const toque = useRef({ t: 0, x: 0, y: 0, movio: false });

  const baja = (e: RPointer<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dedos.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    toque.current.movio = dedos.current.size > 1;
    setSuave(false);
  };
  const mueve = (e: RPointer<HTMLDivElement>) => {
    const antes = dedos.current.get(e.pointerId);
    if (!antes) return;
    const ahora = { x: e.clientX, y: e.clientY };
    const otro = [...dedos.current.entries()].find(([k]) => k !== e.pointerId)?.[1];
    dedos.current.set(e.pointerId, ahora);
    if (Math.hypot(ahora.x - antes.x, ahora.y - antes.y) > 2) toque.current.movio = true;
    if (otro) {
      const d1 = Math.hypot(antes.x - otro.x, antes.y - otro.y);
      const d2 = Math.hypot(ahora.x - otro.x, ahora.y - otro.y);
      if (d1 > 0) acercar((z) => (z * d2) / d1, (ahora.x + otro.x) / 2, (ahora.y + otro.y) / 2);
    }
    const parte = otro ? 0.5 : 1;
    setV((a) => acotar({ z: a.z, x: a.x + (ahora.x - antes.x) * parte, y: a.y + (ahora.y - antes.y) * parte }));
  };
  const sube = (e: RPointer<HTMLDivElement>) => {
    if (!dedos.current.delete(e.pointerId) || dedos.current.size > 0 || toque.current.movio || e.type === 'pointercancel') return;
    // Doble toque a mano: `dblclick` no sale en todos los celulares.
    const u = toque.current;
    if (e.timeStamp - u.t < 350 && Math.hypot(e.clientX - u.x, e.clientY - u.y) < 30) {
      u.t = 0;
      alternar(e.clientX, e.clientY);
    } else Object.assign(u, { t: e.timeStamp, x: e.clientX, y: e.clientY });
  };

  const cerca = v.z > 1.05;
  return (
    <div className={cn('flex flex-col overflow-hidden rounded-lg border border-cream-300 bg-surface-sunken', className)}>
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-cream-300 bg-white">
        <Boton icono="lupa" activo={cerca} onClick={() => alternar()} titulo={cerca ? 'Ver la foto entera' : 'Acercar (o doble clic en la foto)'} />
        <Boton icono="menos" onClick={() => paso(1 / 1.5)} disabled={!cerca} titulo="Alejar" />
        <Boton icono="mas" onClick={() => paso(1.5)} disabled={v.z >= MAX - 0.01} titulo="Acercar más" />
        <Boton
          icono="girar"
          titulo="Girar la foto"
          onClick={() => {
            setSuave(false);
            setV(ENTERA);
            setGiro((g) => (g + 90) % 360);
          }}
        />
        {onAmpliar && <Boton icono="ampliar" onClick={onAmpliar} titulo="Ver a pantalla completa" />}
        <span className="flex-1" />
        {extra}
      </div>

      <div
        ref={caja}
        role="img"
        aria-label="Foto de la factura"
        className={cn('relative flex-1 min-h-0 overflow-hidden select-none', cerca ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in')}
        // Entera, un dedo sigue moviendo la página; acercada, mueve la foto.
        style={{ touchAction: cerca ? 'none' : 'pan-y' }}
        onPointerDown={baja}
        onPointerMove={mueve}
        onPointerUp={sube}
        onPointerCancel={sube}
      >
        {url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt=""
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            className={cn('absolute left-1/2 top-1/2 max-w-none', suave && 'transition-transform duration-200')}
            style={{
              width: natural.w * entra || undefined,
              height: natural.h * entra || undefined,
              visibility: entra ? 'visible' : 'hidden',
              transform: `translate(-50%, -50%) translate(${v.x}px, ${v.y}px) scale(${v.z}) rotate(${giro}deg)`,
            }}
          />
        )}
        {!url && (
          <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-ink-500">{error ?? 'Cargando la foto…'}</p>
        )}
      </div>

      {fotos.length > 1 && (
        <div className="flex items-center justify-center gap-3 px-2 py-1.5 border-t border-cream-300 bg-white text-sm text-ink-700">
          <Boton icono="volver" onClick={() => setI(hoja - 1)} disabled={hoja === 0} titulo="Hoja anterior" />
          Hoja {hoja + 1} de {fotos.length}
          <Boton icono="abrir" onClick={() => setI(hoja + 1)} disabled={hoja === fotos.length - 1} titulo="Hoja siguiente" />
        </div>
      )}
    </div>
  );
}

function Boton({ icono, titulo, activo, ...p }: { icono: NombreIcono; titulo: string; activo?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={titulo}
      aria-label={titulo}
      aria-pressed={activo}
      className={cn(
        'grid h-9 w-9 place-items-center rounded-md text-lg transition-colors disabled:opacity-30',
        activo ? 'bg-teresita-700 text-white' : 'text-ink-700 hover:bg-cream-200',
      )}
      {...p}
    >
      <Icono nombre={icono} />
    </button>
  );
}

/** La foto en una ventana, encima de todo. */
export function VentanaFoto({ fotos, titulo, pie, onCerrar }: { fotos: string[]; titulo: string; pie?: ReactNode; onCerrar: () => void }) {
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [onCerrar]);
  return (
    <div
      // !m-0: el space-y de la página le corría el borde de arriba.
      className="fixed inset-0 z-50 !m-0 flex items-center justify-center bg-black/70 p-2 sm:p-6"
      onClick={onCerrar}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        className="card flex h-full w-full max-w-4xl flex-col gap-2 p-3 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="truncate font-display text-md text-ink-900">{titulo}</h2>
          <button type="button" onClick={onCerrar} aria-label="Cerrar" className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-lg text-ink-700 hover:bg-cream-200">
            <Icono nombre="cruz" />
          </button>
        </div>
        <VisorFoto fotos={fotos} className="min-h-0 flex-1" />
        {pie}
      </div>
    </div>
  );
}
