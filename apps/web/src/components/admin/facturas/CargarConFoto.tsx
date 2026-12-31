'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Icono } from '@/iconos/Icono';
import { achicarFoto, FotoError, fotosFactura, type EstadoFoto } from '@/lib/fotosFactura';
import { cn } from '@/lib/cn';

type Fila =
  | (EstadoFoto & { clave: string; nombre?: string })
  | { clave: string; nombre?: string; id: null; estado: 'SUBIENDO' | 'NO_SUBIO'; error: string | null; facturaId: null; archivo: File };

const CADA_MS = 2500;
const texto = (e: unknown) => (e instanceof FotoError ? e.message : 'Algo falló. Probá de nuevo.');
const deServidor = (f: EstadoFoto, nombre?: string): Fila => ({ ...f, clave: f.id, nombre });

/**
 * El botón de cargar facturas con fotos y, abajo, cómo va cada una.
 *
 * La lectura sigue en el servidor aunque se cierre la pantalla: al volver se
 * retoma lo que quedó a medias.
 */
export function CargarConFoto({ onCargada }: { onCargada: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [filas, setFilas] = useState<Fila[]>([]);

  const cambiar = useCallback((clave: string, nueva: Fila | null) => {
    setFilas((fs) => {
      // Dos fotos iguales son la misma lectura: que no salga repetida.
      const resto = fs.filter((f) => f.clave === clave || f.clave !== nueva?.clave);
      return nueva ? resto.map((f) => (f.clave === clave ? nueva : f)) : resto.filter((f) => f.clave !== clave);
    });
  }, []);

  useEffect(() => {
    let vivo = true;
    fotosFactura
      .pendientes()
      .then((fs) => vivo && setFilas((a) => [...fs.filter((f) => !a.some((x) => x.clave === f.id)).map((f) => deServidor(f)), ...a]))
      .catch(() => undefined); // sin servidor: ya lo va a decir al subir
    return () => {
      vivo = false;
    };
  }, []);

  // Mientras haya alguna leyéndose, preguntar. Un corte de internet no la da por
  // fallida: se vuelve a preguntar.
  const leyendo = filas.filter((f) => f.estado === 'LEYENDO').map((f) => f.clave).join();
  useEffect(() => {
    if (!leyendo) return;
    let vivo = true;
    const t = setInterval(() => {
      for (const id of leyendo.split(',')) {
        fotosFactura
          .estado(id)
          .then((f) => {
            if (!vivo || f.estado === 'LEYENDO') return;
            setFilas((fs) => fs.map((x) => (x.clave === id ? deServidor(f, x.nombre) : x)));
            if (f.estado === 'LISTA') onCargada();
          })
          .catch(() => undefined);
      }
    }, CADA_MS);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [leyendo, onCargada]);

  async function subir(archivo: File, clave: string) {
    const base = { clave, nombre: archivo.name, id: null, facturaId: null, archivo } as const;
    cambiar(clave, { ...base, estado: 'SUBIENDO', error: null });
    try {
      cambiar(clave, deServidor(await fotosFactura.subir(await achicarFoto(archivo)), archivo.name));
    } catch (e) {
      cambiar(clave, { ...base, estado: 'NO_SUBIO', error: texto(e) });
    }
  }

  async function elegidas(lista: FileList | null) {
    const nuevas = [...(lista ?? [])].map((archivo, i) => ({ archivo, clave: `sube-${Date.now()}-${i}` }));
    if (input.current) input.current.value = '';
    setFilas((fs) => [
      ...nuevas.map(({ archivo, clave }): Fila => ({ clave, nombre: archivo.name, id: null, facturaId: null, archivo, estado: 'SUBIENDO', error: null })),
      ...fs,
    ]);
    // De a una: varias fotos juntas ahogan la subida de un celular.
    for (const n of nuevas) await subir(n.archivo, n.clave);
  }

  async function hacer(f: Fila & EstadoFoto, accion: (id: string) => Promise<EstadoFoto | void>) {
    try {
      const r = await accion(f.id);
      cambiar(f.clave, r ? deServidor(r, f.nombre) : null);
      if (r?.estado === 'LISTA') onCargada();
    } catch (e) {
      cambiar(f.clave, { ...f, error: texto(e) });
    }
  }

  return (
    <div className="space-y-3">
      <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void elegidas(e.target.files)} />
      <Button onClick={() => input.current?.click()} type="button" className="gap-2">
        <Icono nombre="camara" className="text-lg" />
        Cargar facturas con foto
      </Button>

      {filas.length > 0 && (
        <ul className="card divide-y divide-cream-200" aria-live="polite">
          {filas.map((f) => (
            <li key={f.clave} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm">
              <Marca estado={f.estado} />
              <div className="min-w-0 flex-1 basis-52">
                <p className="text-ink-900">
                  {f.estado === 'SUBIENDO' && 'Subiendo la foto…'}
                  {f.estado === 'LEYENDO' && 'Leyendo la factura…'}
                  {f.estado === 'LISTA' && 'Factura cargada. Falta que la revises.'}
                  {f.estado === 'DUPLICADA' && 'Esta factura ya estaba cargada.'}
                  {(f.estado === 'FALLO' || f.estado === 'NO_SUBIO') && (f.error ?? 'No se pudo cargar.')}
                </p>
                <p className="truncate text-2xs text-ink-500">
                  {f.estado === 'LEYENDO' ? 'Tarda menos de un minuto. Podés seguir con otra cosa.' : f.nombre}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {f.facturaId && (
                  <Link href={`/admin/facturas/${f.facturaId}`} className="btn btn-secondary px-3 py-1.5 text-sm">
                    {f.estado === 'LISTA' ? 'Revisar' : 'Verla'}
                  </Link>
                )}
                {f.estado === 'NO_SUBIO' && (
                  <Button size="sm" variant="secondary" onClick={() => void subir(f.archivo, f.clave)}>
                    Reintentar
                  </Button>
                )}
                {f.estado === 'FALLO' && (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => void hacer(f, fotosFactura.reintentar)}>
                      Reintentar
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => void hacer(f, fotosFactura.aMano)}>
                      Completar a mano
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void hacer(f, fotosFactura.descartar)}>
                      Descartar
                    </Button>
                  </>
                )}
                {(f.estado === 'LISTA' || f.estado === 'DUPLICADA' || f.estado === 'NO_SUBIO') && (
                  <button type="button" aria-label="Quitar este aviso" onClick={() => cambiar(f.clave, null)} className="p-1.5 text-ink-500 hover:text-ink-900">
                    <Icono nombre="cruz" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Marca({ estado }: { estado: Fila['estado'] }) {
  if (estado === 'SUBIENDO' || estado === 'LEYENDO') return <Icono nombre="actualizar" className="animate-spin text-lg text-teresita-700" />;
  if (estado === 'LISTA') return <Icono nombre="checkCirculo" className="text-lg text-basil-600" />;
  return <Icono nombre={estado === 'DUPLICADA' ? 'info' : 'aviso'} className={cn('text-lg', estado === 'DUPLICADA' ? 'text-ink-500' : 'text-pomodoro-600')} />;
}
