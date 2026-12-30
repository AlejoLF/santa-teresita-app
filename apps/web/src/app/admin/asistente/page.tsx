'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  asistente,
  AsistenteError,
  blobABase64,
  marcarVisto,
  prepararImagen,
  tieneNovedad,
  type Canal,
  type EstadoAsistente,
  type Entrada,
  type Hilo,
  type Mensaje,
  type ResumenHilo,
} from '@/lib/asistente';

/**
 * ASISTENTE — los pedidos y las dudas de la encargada, dentro del programa.
 *
 * Es el mismo circuito que el bot de Telegram (workflows/pedidos-encargada.md
 * y dudas-encargada.md): cada conversación es un issue del repo privado de
 * pedidos y la contesta la tarea programada de Claude. Lo que manda por
 * Telegram aparece acá, y viceversa.
 */

const CANALES: { id: Canal; label: string; icono: string; ayuda: string }[] = [
  {
    id: 'pedido',
    label: 'Pedidos',
    icono: '📝',
    ayuda: 'Cambios o arreglos que querés en el programa. Contalo como se lo contarías a alguien: qué pantalla, qué pasa y qué querías que pase.',
  },
  {
    id: 'duda',
    label: 'Dudas',
    icono: '❓',
    ayuda: 'Preguntas de cómo se usa el programa. No cambia nada: te explica dónde está cada cosa y cómo se hace.',
  },
];

const COLOR_SEMAFORO: Record<string, string> = { verde: '🟢', amarillo: '🟡', rojo: '🔴' };

const hora = (iso: string) =>
  new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

export default function AsistentePage() {
  const [canal, setCanal] = useState<Canal>('pedido');
  const [estado, setEstado] = useState<EstadoAsistente | null>(null);
  const [hilos, setHilos] = useState<ResumenHilo[] | null>(null);
  const [abierto, setAbierto] = useState<number | null>(null); // null = conversación nueva
  const [hilo, setHilo] = useState<Hilo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verLista, setVerLista] = useState(true); // mobile: lista o conversación

  useEffect(() => {
    asistente
      .estado()
      .then(setEstado)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const cargarHilos = useCallback(async () => {
    try {
      setHilos(await asistente.hilos(canal));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [canal]);

  useEffect(() => {
    setHilos(null);
    setAbierto(null);
    setHilo(null);
    void cargarHilos();
    const id = setInterval(cargarHilos, 60_000);
    return () => clearInterval(id);
  }, [cargarHilos]);

  const cargarHilo = useCallback(async (n: number) => {
    try {
      const h = await asistente.hilo(n);
      setHilo(h);
      marcarVisto(n);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Mientras espera respuesta, mirar seguido; si no, cada tanto.
  useEffect(() => {
    if (abierto === null) return;
    void cargarHilo(abierto);
    const id = setInterval(() => void cargarHilo(abierto), hilo?.pendiente ? 15_000 : 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto, hilo?.pendiente, cargarHilo]);

  const abrir = (n: number | null) => {
    setAbierto(n);
    setHilo(null);
    setVerLista(false);
  };

  const enviar = async (e: Entrada) => {
    if (abierto === null) {
      const r = await asistente.crear(canal, e);
      marcarVisto(r.numero);
      setAbierto(r.numero);
    } else {
      await asistente.sumar(abierto, e);
      marcarVisto(abierto);
      await cargarHilo(abierto);
    }
    void cargarHilos();
  };

  const info = CANALES.find((c) => c.id === canal)!;

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h1 className="font-display text-2xl text-steel-700">Asistente</h1>
        <div className="inline-flex rounded-lg border border-steel-200 bg-white p-0.5">
          {CANALES.map((c) => (
            <button
              key={c.id}
              onClick={() => setCanal(c.id)}
              className={cn(
                'px-4 py-1.5 rounded-md text-sm font-medium transition-colors',
                canal === c.id ? 'bg-steel-700 text-white' : 'text-ink-700 hover:bg-steel-50',
              )}
            >
              {c.icono} {c.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="mb-3 rounded-md bg-pomodoro-100 text-pomodoro-600 px-3 py-2 text-sm">{error}</div>
      )}
      {estado && !estado.configurado && (
        <div className="mb-3 rounded-md bg-saffron-100 text-saffron-700 px-3 py-2 text-sm">
          El asistente todavía no está configurado en el servidor. Mientras tanto seguí usando el bot de Telegram.
        </div>
      )}

      <div className="lg:grid lg:grid-cols-[300px_1fr] gap-4">
        {/* Lista de conversaciones */}
        <aside className={cn('bg-white rounded-lg border border-steel-200 overflow-hidden', !verLista && 'hidden lg:block')}>
          <button
            onClick={() => abrir(null)}
            className={cn(
              'w-full text-left px-4 py-3 border-b border-steel-200 font-medium text-steel-700 hover:bg-steel-50',
              abierto === null && 'bg-steel-50',
            )}
          >
            + {canal === 'duda' ? 'Nueva duda' : 'Nuevo pedido'}
          </button>
          <div className="max-h-[65vh] overflow-y-auto">
            {hilos === null && <div className="px-4 py-3 text-sm text-ink-500">Cargando…</div>}
            {hilos?.length === 0 && (
              <div className="px-4 py-3 text-sm text-ink-500">Todavía no hay {info.label.toLowerCase()}.</div>
            )}
            {hilos?.map((h) => (
              <button
                key={h.numero}
                onClick={() => abrir(h.numero)}
                className={cn(
                  'w-full text-left px-4 py-2.5 border-b border-cream-200 hover:bg-steel-50',
                  abierto === h.numero && 'bg-steel-50',
                )}
              >
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-mono text-2xs text-ink-500">#{h.numero}</span>
                  {h.color && <span>{COLOR_SEMAFORO[h.color]}</span>}
                  <span className={cn('flex-1 truncate', !h.abierto && 'text-ink-500')}>{h.titulo}</span>
                  {tieneNovedad(h) && <span className="w-2 h-2 rounded-full bg-pomodoro-600 shrink-0" title="Respuesta nueva" />}
                </div>
                <div className="text-2xs text-ink-500 mt-0.5">
                  {h.pendiente ? '⏳ esperando respuesta' : h.abierto ? 'abierto' : 'resuelto'} · {hora(h.actualizado)}
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Conversación */}
        <section className={cn('bg-white rounded-lg border border-steel-200 flex flex-col min-h-[60vh]', verLista && 'hidden lg:flex')}>
          <div className="px-4 py-3 border-b border-steel-200 flex items-center gap-3">
            <button className="lg:hidden text-steel-700" onClick={() => setVerLista(true)} aria-label="Volver">
              ←
            </button>
            <div className="flex-1 min-w-0">
              <div className="font-medium text-ink-900 truncate">
                {abierto === null
                  ? canal === 'duda' ? 'Nueva duda' : 'Nuevo pedido'
                  : `${canal === 'duda' ? 'Duda' : 'Pedido'} #${abierto}${hilo ? ` · ${hilo.titulo}` : ''}`}
              </div>
              {abierto === null && <div className="text-xs text-ink-500">{info.ayuda}</div>}
            </div>
          </div>

          <Conversacion hilo={abierto === null ? null : hilo} cargando={abierto !== null && !hilo} />

          <Composer
            key={`${canal}-${abierto ?? 'nuevo'}`}
            onEnviar={enviar}
            audioHabilitado={estado?.audio ?? true}
            placeholder={
              abierto === null
                ? canal === 'duda' ? 'Escribí tu pregunta…' : 'Contá qué querés que cambie…'
                : 'Sumá algo más…'
            }
            deshabilitado={estado ? !estado.configurado : false}
          />
        </section>
      </div>
    </div>
  );
}

function Conversacion({ hilo, cargando }: { hilo: Hilo | null; cargando: boolean }) {
  const fin = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fin.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [hilo?.mensajes.length]);

  if (cargando) return <div className="flex-1 p-4 text-sm text-ink-500">Cargando…</div>;
  if (!hilo) return <div className="flex-1" />;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[60vh]">
      {hilo.mensajes.map((m) => (
        <Burbuja key={m.id} m={m} />
      ))}
      {hilo.pendiente && (
        <div className="text-center text-xs text-ink-500">
          ⏳ {hilo.canal === 'duda' ? 'Buscando la respuesta…' : 'Recibido. Lo estoy mirando…'}
        </div>
      )}
      {hilo.esperandole && (
        <div className="text-center text-xs text-saffron-700">Te hice una pregunta: contestame acá abajo.</div>
      )}
      <div ref={fin} />
    </div>
  );
}

function Burbuja({ m }: { m: Mensaje }) {
  const mia = m.de === 'ella';
  return (
    <div className={cn('flex', mia ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap break-words',
          mia ? 'bg-steel-700 text-white rounded-br-sm' : 'bg-cream-100 text-ink-900 rounded-bl-sm',
        )}
      >
        {m.tipo === 'audio' && <div className={cn('text-2xs mb-0.5', mia ? 'text-steel-100' : 'text-ink-500')}>🎙️ audio</div>}
        {m.adjunto && <Captura ruta={m.adjunto} />}
        {m.texto && <TextoConFormato texto={m.texto} />}
        <div className={cn('text-2xs mt-1 text-right', mia ? 'text-steel-100' : 'text-ink-500')}>
          {mia ? m.autor : 'Asistente'} · {hora(m.fecha)}
        </div>
      </div>
    </div>
  );
}

/** Markdown mínimo de las respuestas: **negrita** y `código`. */
function TextoConFormato({ texto }: { texto: string }) {
  const partes = texto.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {partes.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') ? (
          <strong key={i}>{p.slice(2, -2)}</strong>
        ) : p.startsWith('`') && p.endsWith('`') ? (
          <code key={i} className="font-mono text-xs">{p.slice(1, -1)}</code>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function Captura({ ruta }: { ruta: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [falla, setFalla] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    asistente
      .adjunto(ruta)
      .then((x) => {
        u = x;
        setUrl(x);
      })
      .catch(() => setFalla(true));
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [ruta]);
  if (falla) return <div className="text-xs italic">(no se pudo cargar la captura)</div>;
  if (!url) return <div className="text-xs italic">cargando captura…</div>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="captura" className="rounded-lg mb-1 max-h-72" />;
}

function mimeDeGrabacion(): string {
  const opciones = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (typeof MediaRecorder === 'undefined') return '';
  return opciones.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}

function Composer({
  onEnviar,
  placeholder,
  audioHabilitado,
  deshabilitado,
}: {
  onEnviar: (e: Entrada) => Promise<void>;
  placeholder: string;
  audioHabilitado: boolean;
  deshabilitado: boolean;
}) {
  const [texto, setTexto] = useState('');
  const [imagen, setImagen] = useState<{ base64: string; mime: string; vista: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [grabando, setGrabando] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const trozos = useRef<Blob[]>([]);
  const cancelado = useRef(false);
  const inputFoto = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!grabando) return;
    setSegundos(0);
    const id = setInterval(() => setSegundos((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [grabando]);

  // Si se va de la pantalla grabando, soltar el micrófono.
  useEffect(
    () => () => {
      cancelado.current = true;
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  const mandar = async (e: Entrada) => {
    setEnviando(true);
    setError(null);
    try {
      await onEnviar(e);
      setTexto('');
      setImagen(null);
    } catch (err) {
      setError(err instanceof AsistenteError || err instanceof Error ? err.message : String(err));
    } finally {
      setEnviando(false);
    }
  };

  const empezarGrabacion = async () => {
    setError(null);
    const mime = mimeDeGrabacion();
    if (!navigator.mediaDevices?.getUserMedia || !mime) {
      setError('Este equipo no permite grabar audio desde el programa. Escribilo.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream, { mimeType: mime });
      trozos.current = [];
      cancelado.current = false;
      r.ondataavailable = (ev) => ev.data.size && trozos.current.push(ev.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setGrabando(false);
        if (cancelado.current) return;
        const blob = new Blob(trozos.current, { type: mime.split(';')[0] });
        if (blob.size < 1000) {
          setError('El audio quedó vacío. Mantené apretado un poco más.');
          return;
        }
        await mandar({ audio: { base64: await blobABase64(blob), mime: blob.type }, texto: texto.trim() || undefined });
      };
      recorder.current = r;
      r.start();
      setGrabando(true);
    } catch {
      setError('No pude usar el micrófono. Fijate que esté conectado y que el programa tenga permiso.');
    }
  };

  const terminarGrabacion = (descartar = false) => {
    cancelado.current = descartar;
    recorder.current?.stop();
    recorder.current = null;
  };

  // Tope de 3 minutos: más largo conviene partirlo.
  useEffect(() => {
    if (grabando && segundos >= 180) terminarGrabacion();
  }, [grabando, segundos]);

  const elegirFoto = async (f: File | undefined) => {
    if (!f) return;
    try {
      setImagen(await prepararImagen(f));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const puedeMandar = !enviando && !deshabilitado && (texto.trim() || imagen);

  return (
    <div className="border-t border-steel-200 p-3">
      {error && <div className="mb-2 text-sm text-pomodoro-600">{error}</div>}
      {imagen && (
        <div className="mb-2 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imagen.vista} alt="captura" className="h-20 rounded border border-steel-200" />
          <button className="text-xs text-pomodoro-600" onClick={() => setImagen(null)}>
            quitar
          </button>
        </div>
      )}
      {grabando ? (
        <div className="flex items-center gap-3">
          <span className="w-3 h-3 rounded-full bg-pomodoro-600 animate-pulse" />
          <span className="flex-1 text-sm text-ink-700">
            Grabando… {Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, '0')}
          </span>
          <button onClick={() => terminarGrabacion(true)} className="text-sm text-ink-500 px-3 py-2">
            Descartar
          </button>
          <button
            onClick={() => terminarGrabacion()}
            className="bg-teresita-700 text-cream-50 px-4 py-2 rounded-md text-sm font-medium"
          >
            Enviar audio
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <button
            onClick={() => inputFoto.current?.click()}
            disabled={enviando || deshabilitado}
            className="text-xl px-2 py-2 text-steel-700 disabled:opacity-40"
            title="Adjuntar una captura o foto"
          >
            📷
          </button>
          <input
            ref={inputFoto}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void elegirFoto(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && puedeMandar) {
                e.preventDefault();
                void mandar({ texto: texto.trim() || undefined, imagen: imagen ?? undefined });
              }
            }}
            rows={Math.min(5, Math.max(1, texto.split('\n').length))}
            placeholder={placeholder}
            disabled={enviando || deshabilitado}
            className="flex-1 resize-none rounded-lg border border-steel-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-steel-300"
          />
          {puedeMandar || !audioHabilitado ? (
            <button
              onClick={() => void mandar({ texto: texto.trim() || undefined, imagen: imagen ?? undefined })}
              disabled={!puedeMandar}
              className="bg-teresita-700 text-cream-50 px-4 py-2 rounded-md text-sm font-medium disabled:opacity-40"
            >
              {enviando ? 'Enviando…' : 'Enviar'}
            </button>
          ) : (
            <button
              onClick={() => void empezarGrabacion()}
              disabled={enviando || deshabilitado}
              className="bg-steel-700 text-white px-4 py-2 rounded-md text-sm font-medium disabled:opacity-40"
              title="Grabar un audio"
            >
              {enviando ? 'Enviando…' : '🎙️ Audio'}
            </button>
          )}
        </div>
      )}
      {enviando && !grabando && <div className="mt-1 text-2xs text-ink-500">Enviando… (si es un audio, lo estoy pasando a texto)</div>}
    </div>
  );
}
