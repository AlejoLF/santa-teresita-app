'use client';

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCompartir, type ParaCompartir } from '@/components/admin/CompartirChat';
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
 *
 * En el celular se comporta como una app de mensajería: ocupa toda la pantalla
 * entre los menús, sin recuadros, scrollean sólo los mensajes y el campo de
 * escribir está siempre a la vista. En la compu, lista y chat lado a lado.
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

const TZ = 'America/Argentina/Buenos_Aires';

const fechaHora = (iso: string) =>
  new Date(iso).toLocaleString('es-AR', {
    timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-AR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const dia = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });

function nombreDelDia(iso: string): string {
  const d = dia(new Date(iso));
  if (d === dia(new Date())) return 'Hoy';
  if (d === dia(new Date(Date.now() - 86_400_000))) return 'Ayer';
  return new Date(iso).toLocaleDateString('es-AR', { timeZone: TZ, day: 'numeric', month: 'long' });
}

// ── Texto para compartir ────────────────────────────────────────────────

const sinMarcas = (t: string) => t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

function textoDeMensaje(m: Mensaje): string {
  const t = sinMarcas(m.texto).trim();
  return m.tipo === 'captura' ? ['📷 (captura)', t].filter(Boolean).join('\n') : t;
}

function textoDeHilo(h: Hilo): string {
  const cabeza = `${h.canal === 'duda' ? 'Duda' : 'Pedido'} #${h.numero} · Santa Teresita`;
  const cuerpo = h.mensajes.map(
    (m) => `${m.de === 'ella' ? m.autor : 'Asistente'} (${fechaHora(m.fecha)}):\n${textoDeMensaje(m)}`,
  );
  return [cabeza, ...cuerpo].join('\n\n');
}

/** Capturas ya bajadas: compartir tiene que salir en el acto (iOS lo exige). */
const capturas = new Map<string, File>();

export default function AsistentePage() {
  const [canal, setCanal] = useState<Canal>('pedido');
  const [estado, setEstado] = useState<EstadoAsistente | null>(null);
  const [hilos, setHilos] = useState<ResumenHilo[] | null>(null);
  const [abierto, setAbierto] = useState<number | null>(null); // null = conversación nueva
  const [hilo, setHilo] = useState<Hilo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verLista, setVerLista] = useState(true); // mobile: lista o conversación
  // El mensaje que se está mandando aparece en el acto, como en cualquier chat.
  const [enCamino, setEnCamino] = useState<Mensaje | null>(null);
  const { compartir, ui: dialogoCompartir } = useCompartir();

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
    setVerLista(true);
    void cargarHilos();
    const id = setInterval(cargarHilos, 60_000);
    return () => clearInterval(id);
  }, [cargarHilos]);

  const abiertoRef = useRef<number | null>(null);
  abiertoRef.current = abierto;
  const cargarHilo = useCallback(async (n: number) => {
    try {
      const h = await asistente.hilo(n);
      if (abiertoRef.current !== n) return; // ya abrió otra conversación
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
    // Si vuelve a la misma, queda lo que ya estaba cargado.
    if (n !== abierto) setHilo(null);
    setAbierto(n);
    setVerLista(false);
  };

  const enviar = async (e: Entrada) => {
    setEnCamino({
      id: 'en-camino',
      de: 'ella',
      autor: '',
      fecha: new Date().toISOString(),
      tipo: e.audio ? 'audio' : e.imagen ? 'captura' : 'texto',
      texto: e.audio ? 'Pasando el audio a texto…' : (e.texto ?? ''),
      adjunto: null,
    });
    try {
      if (abierto === null) {
        const r = await asistente.crear(canal, e);
        marcarVisto(r.numero);
        abiertoRef.current = r.numero;
        await cargarHilo(r.numero);
        setAbierto(r.numero);
      } else {
        await asistente.sumar(abierto, e);
        marcarVisto(abierto);
        await cargarHilo(abierto);
      }
      void cargarHilos();
    } finally {
      setEnCamino(null);
    }
  };

  const info = CANALES.find((c) => c.id === canal)!;

  const esDuda = canal === 'duda';

  return (
    <div className="h-full flex flex-col lg:block lg:h-auto max-w-6xl mx-auto">
      <div className="shrink-0 flex items-center justify-between gap-3 px-3 py-1.5 lg:p-0 lg:mb-3">
        <h1 className="font-display text-md lg:text-2xl text-steel-700">Asistente</h1>
        <div className="inline-flex rounded-lg border border-steel-200 bg-white p-0.5">
          {CANALES.map((c) => (
            <button
              key={c.id}
              onClick={() => setCanal(c.id)}
              aria-pressed={canal === c.id}
              className={cn(
                'px-3 py-1 lg:px-4 lg:py-1.5 rounded-md text-xs lg:text-sm font-medium whitespace-nowrap transition-colors',
                canal === c.id ? 'bg-steel-700 text-white' : 'text-ink-700 hover:bg-steel-50',
              )}
            >
              {c.icono} {c.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="shrink-0 lg:mb-3 lg:rounded-md bg-pomodoro-100 text-pomodoro-600 px-3 py-2 text-sm">{error}</div>
      )}
      {estado && !estado.configurado && (
        <div className="shrink-0 lg:mb-3 lg:rounded-md bg-saffron-100 text-saffron-700 px-3 py-2 text-sm">
          El asistente todavía no está configurado en el servidor. Mientras tanto seguí usando el bot de Telegram.
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[300px_1fr] lg:gap-4 lg:h-[calc(100dvh-14rem)] lg:min-h-[420px]">
        {/* Lista de conversaciones */}
        <aside
          className={cn(
            'flex-1 min-h-0 flex-col bg-white border-t border-steel-200 lg:flex lg:rounded-lg lg:border overflow-hidden',
            verLista ? 'flex' : 'hidden',
          )}
        >
          <button
            onClick={() => abrir(null)}
            className={cn(
              'shrink-0 w-full text-left px-4 py-3 border-b border-steel-200 font-medium text-steel-700 hover:bg-steel-50',
              abierto === null && 'lg:bg-steel-50',
            )}
          >
            + {esDuda ? 'Nueva duda' : 'Nuevo pedido'}
          </button>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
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
                  {h.pendiente ? '⏳ esperando respuesta' : h.abierto ? 'abierto' : 'resuelto'} · {fechaHora(h.actualizado)}
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Conversación */}
        <section
          className={cn(
            'flex-1 min-h-0 min-w-0 flex-col bg-white border-t border-steel-200 lg:flex lg:rounded-lg lg:border overflow-hidden',
            verLista ? 'hidden' : 'flex',
          )}
        >
          <div className="shrink-0 h-11 lg:h-12 pl-1 lg:pl-4 pr-1 border-b border-steel-200 flex items-center gap-1">
            <button
              className="lg:hidden w-10 h-10 text-steel-700 text-lg"
              onClick={() => setVerLista(true)}
              aria-label="Volver a la lista"
            >
              ←
            </button>
            <div className="flex-1 min-w-0 text-sm lg:text-base font-medium text-ink-900 truncate">
              {abierto === null
                ? esDuda ? 'Nueva duda' : 'Nuevo pedido'
                : `${esDuda ? 'Duda' : 'Pedido'} #${abierto}${hilo ? ` · ${hilo.titulo}` : ''}`}
            </div>
            {abierto !== null && hilo && (
              <button
                onClick={() =>
                  void compartir({
                    titulo: `${esDuda ? 'Duda' : 'Pedido'} #${hilo.numero}`,
                    texto: textoDeHilo(hilo),
                  })
                }
                className="h-10 px-2.5 flex items-center gap-1.5 rounded-md text-sm text-steel-700 hover:bg-steel-50"
                aria-label="Compartir toda la conversación"
                title="Compartir toda la conversación"
              >
                <IconoCompartir className="w-5 h-5" />
                <span className="hidden lg:inline">Compartir</span>
              </button>
            )}
          </div>

          <Conversacion
            hilo={abierto === null ? null : hilo}
            cargando={abierto !== null && !hilo}
            enCamino={enCamino}
            ayuda={info.ayuda}
            onCompartir={(c) => void compartir(c)}
          />

          <Composer
            key={`${canal}-${abierto ?? 'nuevo'}`}
            onEnviar={enviar}
            audioHabilitado={estado?.audio ?? true}
            placeholder={abierto === null ? (esDuda ? 'Tu pregunta…' : '¿Qué cambiarías?') : 'Mensaje'}
            deshabilitado={estado ? !estado.configurado : false}
          />
        </section>
      </div>
      {dialogoCompartir}
    </div>
  );
}

/** El cuadradito con la flecha para arriba: el mismo dibujo que usa el teléfono. */
function IconoCompartir({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 15V3.5M8 7l4-3.8L16 7M7 10.5H5.5v10h13v-10H17" />
    </svg>
  );
}

function Conversacion({
  hilo,
  cargando,
  enCamino,
  ayuda,
  onCompartir,
}: {
  hilo: Hilo | null;
  cargando: boolean;
  enCamino: Mensaje | null;
  ayuda: string;
  onCompartir: (c: ParaCompartir) => void;
}) {
  const caja = useRef<HTMLDivElement>(null);
  const abajo = useRef(true); // ¿está mirando lo último?
  const [lejos, setLejos] = useState(false);

  const irAlFinal = useCallback(() => {
    const c = caja.current;
    if (c) c.scrollTop = c.scrollHeight;
  }, []);

  // Mensaje nuevo → al final. (scrollTop y no scrollIntoView: éste en el
  // celular también corre la pantalla y se lleva los menús.)
  useLayoutEffect(irAlFinal, [hilo?.numero, hilo?.mensajes.length, enCamino, irAlFinal]);

  // Se abrió el teclado o cargó una captura: si estaba al final, sigue al final.
  useEffect(() => {
    const c = caja.current;
    if (!c) return;
    const ro = new ResizeObserver(() => abajo.current && irAlFinal());
    ro.observe(c);
    if (c.firstElementChild) ro.observe(c.firstElementChild);
    return () => ro.disconnect();
  }, [irAlFinal, cargando]);

  const mensajes = [...(hilo?.mensajes ?? []), ...(enCamino ? [enCamino] : [])];

  return (
    <div className="relative flex-1 min-h-0 bg-steel-50">
      <div
        ref={caja}
        onScroll={(e) => {
          const c = e.currentTarget;
          const falta = c.scrollHeight - c.scrollTop - c.clientHeight;
          abajo.current = falta < 60;
          setLejos(falta > 240);
        }}
        className="h-full overflow-y-auto overscroll-contain"
      >
        <div className="px-2.5 py-3 lg:px-4">
          {cargando && <div className="text-center text-sm text-ink-500">Cargando…</div>}
          {!cargando && mensajes.length === 0 && (
            <p className="mx-auto mt-6 max-w-xs rounded-xl bg-white px-4 py-3 text-center text-sm text-ink-500 shadow-sm">
              {ayuda}
            </p>
          )}
          {mensajes.map((m, i) => {
            const previo = mensajes[i - 1];
            const otroDia = !previo || dia(new Date(previo.fecha)) !== dia(new Date(m.fecha));
            return (
              <Fragment key={m.id}>
                {otroDia && (
                  <div className="my-2 text-center">
                    <span className="rounded-full bg-steel-200/70 px-2.5 py-0.5 text-2xs text-steel-700">
                      {nombreDelDia(m.fecha)}
                    </span>
                  </div>
                )}
                <Burbuja
                  m={m}
                  seguido={!otroDia && previo?.de === m.de}
                  enviando={m === enCamino}
                  onCompartir={onCompartir}
                />
              </Fragment>
            );
          })}
          {hilo?.pendiente && !enCamino && (
            <div className="mt-2 flex">
              <div className="rounded-2xl rounded-bl-sm bg-white px-3.5 py-2 text-sm text-ink-500 shadow-sm">
                <span className="animate-pulse">
                  {hilo.canal === 'duda' ? 'Buscando la respuesta…' : 'Recibido. Lo estoy mirando…'}
                </span>
              </div>
            </div>
          )}
          {hilo?.esperandole && (
            <div className="mt-2 text-center text-xs text-saffron-700">Te hice una pregunta: contestame acá abajo.</div>
          )}
        </div>
      </div>
      {lejos && (
        <button
          onClick={irAlFinal}
          aria-label="Ir al último mensaje"
          className="absolute bottom-3 right-3 h-10 w-10 rounded-full border border-steel-200 bg-white text-steel-700 shadow-md"
        >
          ↓
        </button>
      )}
    </div>
  );
}

function Burbuja({
  m,
  seguido,
  enviando,
  onCompartir,
}: {
  m: Mensaje;
  seguido: boolean;
  enviando: boolean;
  onCompartir: (c: ParaCompartir) => void;
}) {
  const mia = m.de === 'ella';
  return (
    <div className={cn('flex items-end gap-1', mia ? 'justify-end' : 'justify-start', seguido ? 'mt-0.5' : 'mt-2')}>
      <div
        className={cn(
          'min-w-0 max-w-[82%] lg:max-w-[70%] rounded-2xl px-3 py-1.5 text-sm whitespace-pre-wrap break-words shadow-sm',
          mia ? 'order-2 bg-steel-700 text-white rounded-br-sm' : 'bg-white text-ink-900 rounded-bl-sm',
          enviando && 'opacity-70',
        )}
      >
        {m.tipo === 'audio' && <span className="mr-1">🎙️</span>}
        {m.adjunto && <Captura ruta={m.adjunto} />}
        {m.tipo === 'captura' && !m.adjunto && <span className="mr-1">📷</span>}
        {m.texto && <TextoConFormato texto={m.texto} />}
        {/* La hora va al final del último renglón, como en Telegram. */}
        <span className={cn('float-right ml-2.5 mt-1.5 text-[11px] leading-none', mia ? 'text-steel-200' : 'text-ink-500')}>
          {enviando ? '🕓' : hora(m.fecha)}
        </span>
      </div>
      {!enviando && (
        <button
          onClick={() =>
            onCompartir({
              titulo: 'Mensaje del Asistente · Santa Teresita',
              texto: textoDeMensaje(m),
              archivo: m.adjunto ? capturas.get(m.adjunto) : undefined,
            })
          }
          className={cn(
            'shrink-0 h-9 w-9 flex items-center justify-center rounded-full text-steel-500 hover:bg-steel-200/60 hover:text-steel-700',
            mia && 'order-1',
          )}
          aria-label="Compartir este mensaje"
          title="Compartir este mensaje"
        >
          <IconoCompartir className="w-4 h-4" />
        </button>
      )}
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
      .then(async (x) => {
        u = x;
        setUrl(x);
        const b = await (await fetch(x)).blob();
        capturas.set(ruta, new File([b], ruta.split('/').pop() ?? 'captura.jpg', { type: b.type }));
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
  const campo = useRef<HTMLTextAreaElement>(null);

  // El campo crece con lo que se escribe, hasta 5 renglones.
  useLayoutEffect(() => {
    const c = campo.current;
    if (!c) return;
    c.style.height = 'auto';
    c.style.height = `${c.scrollHeight + 2}px`;
  }, [texto, grabando]);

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
    const antes = { texto, imagen };
    setEnviando(true);
    setError(null);
    setTexto('');
    setImagen(null);
    try {
      await onEnviar(e);
    } catch (err) {
      // No salió: vuelve a quedar escrito para no tipearlo de nuevo.
      setTexto(antes.texto);
      setImagen(antes.imagen);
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
          setError('El audio quedó vacío. Grabalo de nuevo, un poco más largo.');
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

  const mandarEscrito = () => void mandar({ texto: texto.trim() || undefined, imagen: imagen ?? undefined });

  return (
    <div className="shrink-0 border-t border-steel-200 bg-white px-1.5 py-1.5 lg:p-3">
      {error && <div className="mb-1.5 px-2 text-sm text-pomodoro-600">{error}</div>}
      {imagen && (
        <div className="mb-1.5 px-2 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imagen.vista} alt="captura" className="h-20 rounded border border-steel-200" />
          <button className="text-xs text-pomodoro-600" onClick={() => setImagen(null)}>
            quitar
          </button>
        </div>
      )}
      {grabando ? (
        <div className="flex items-center gap-3 pl-2 min-h-10">
          <span className="w-3 h-3 rounded-full bg-pomodoro-600 animate-pulse" />
          <span className="flex-1 text-sm text-ink-700">
            Grabando… {Math.floor(segundos / 60)}:{String(segundos % 60).padStart(2, '0')}
          </span>
          <button onClick={() => terminarGrabacion(true)} className="text-sm text-ink-500 px-2 py-2">
            Descartar
          </button>
          <button
            onClick={() => terminarGrabacion()}
            className="bg-teresita-700 text-cream-50 px-4 py-2 rounded-full text-sm font-medium"
          >
            Enviar
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-1.5">
          <button
            onClick={() => inputFoto.current?.click()}
            disabled={enviando || deshabilitado}
            className="shrink-0 h-10 w-10 text-lg disabled:opacity-40"
            aria-label="Adjuntar una captura o foto"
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
          {/* text-base (16px): con menos, el iPhone hace zoom al tocar el campo. */}
          <textarea
            ref={campo}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              // En el celular Enter baja de renglón; se manda con el botón.
              const tactil = window.matchMedia('(pointer: coarse)').matches;
              if (e.key === 'Enter' && !e.shiftKey && !tactil) {
                e.preventDefault();
                if (puedeMandar) mandarEscrito();
              }
            }}
            rows={1}
            placeholder={placeholder}
            aria-label={placeholder}
            disabled={deshabilitado}
            className="flex-1 min-w-0 max-h-32 resize-none rounded-[20px] border border-steel-200 bg-white px-3.5 py-[7px] text-base lg:text-sm leading-6 lg:leading-6 focus:outline-none focus:ring-2 focus:ring-steel-300"
          />
          {puedeMandar || !audioHabilitado ? (
            <button
              onClick={mandarEscrito}
              disabled={!puedeMandar}
              aria-label="Enviar"
              title="Enviar"
              className="shrink-0 h-10 w-10 flex items-center justify-center rounded-full bg-teresita-700 text-cream-50 disabled:opacity-40"
            >
              <svg viewBox="0 0 24 24" aria-hidden className="w-5 h-5" fill="currentColor">
                <path d="M3.4 20.4 21 12 3.4 3.6l-.01 6.5L15 12 3.39 13.9z" />
              </svg>
            </button>
          ) : (
            <button
              onClick={() => void empezarGrabacion()}
              disabled={enviando || deshabilitado}
              aria-label="Grabar un audio"
              title="Grabar un audio"
              className="shrink-0 h-10 w-10 flex items-center justify-center rounded-full bg-steel-700 text-lg text-white disabled:opacity-40"
            >
              🎙️
            </button>
          )}
        </div>
      )}
    </div>
  );
}
