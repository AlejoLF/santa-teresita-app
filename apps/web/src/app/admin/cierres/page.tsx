'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { MoneyAmount } from '@/components/ui/MoneyAmount';
import { usePrompt } from '@/components/ui/usePrompt';
import { cn } from '@/lib/cn';
import { EstadoEnvioEmail, mensajeTrasPedir, type EnvioEmail } from '@/components/admin/EstadoEnvioEmail';

interface SesionCierre {
  id: string;
  fecha: string;
  turno: 'MANANA' | 'TARDE';
  estado: 'CERRADA' | 'APROBADA';
  horarioApertura: string;
  horarioCierre: string;
  existenciaInicial: string;
  existenciaFinal: string;
  recaudacionEsperada: string;
  diferencia: string;
  fechaAprobacion: string | null;
  usuarioApertura: { nombre: string };
  usuarioCierre: { nombre: string } | null;
  aprobadaAdmin: { nombre: string } | null;
  observaciones: string | null;
  emailEnviadoA: string | null;
  emailEnviadoAt: string | null;
  /** Último envío pedido (cola del servidor del local). */
  envioEmail?: EnvioEmail | null;
}

export default function AdminCierresPage() {
  const [sesiones, setSesiones] = useState<SesionCierre[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [enviandoEmail, setEnviandoEmail] = useState<string | null>(null);
  const [sincronizandoExcel, setSincronizandoExcel] = useState<string | null>(null);
  const [resultadoEmail, setResultadoEmail] = useState<{
    sesionId: string;
    mensaje: string;
    previewUrl?: string | null;
    tone: 'success' | 'danger' | 'info';
  } | null>(null);
  const [resultadoExcel, setResultadoExcel] = useState<{
    sesionId: string;
    mensaje: string;
    tone: 'success' | 'danger';
  } | null>(null);
  const { prompt, promptModal } = usePrompt();

  async function fetchData() {
    setLoading(true);
    try {
      const res = await api.get<{ sesiones: SesionCierre[] }>('/admin/caja/cierres');
      setSesiones(res.sesiones);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) {
        setError('No se pudieron cargar los cierres');
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchData();
  }, []);

  async function aprobar(id: string) {
    try {
      await api.post(`/admin/caja/sesion/${id}/aprobar`, {});
      void fetchData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al aprobar');
    }
  }

  async function enviarPorEmail(id: string) {
    const customTo = await prompt({
      title: 'Enviar cierre por email',
      message: 'Email destinatario (vacío = los destinatarios de siempre de la configuración):',
      placeholder: 'nombre@dominio.com (o varios separados por coma)',
    });
    if (customTo === null) return; // canceló
    setEnviandoEmail(id);
    setResultadoEmail(null);
    try {
      const body: { to?: string[] } = customTo.trim()
        ? { to: customTo.split(',').map((s) => s.trim()).filter(Boolean) }
        : {};
      // Queda en cola y lo manda el servidor del local (ver EstadoEnvioEmail).
      const res = await api.post<{ ok: boolean; envio: EnvioEmail }>(
        `/admin/caja/sesion/${id}/enviar-email`,
        body,
      );
      setResultadoEmail({ sesionId: id, ...mensajeTrasPedir(res.envio) });
      await fetchData();
    } catch (e) {
      setResultadoEmail({
        sesionId: id,
        mensaje: e instanceof Error ? e.message : 'Error al enviar el email',
        tone: 'danger',
      });
    } finally {
      setEnviandoEmail(null);
    }
  }

  async function sincronizarCashflow(id: string) {
    setSincronizandoExcel(id);
    setResultadoExcel(null);
    try {
      const res = await api.post<{
        ok: boolean;
        hoja: string;
        dia: string;
        celdasActualizadas: number;
        warnings: string[];
      }>(`/admin/caja/sesion/${id}/sincronizar-cashflow`, {});
      setResultadoExcel({
        sesionId: id,
        mensaje:
          `✓ CASHFLOW actualizado · hoja "${res.hoja}" · día ${res.dia} · ${res.celdasActualizadas} celdas` +
          (res.warnings.length > 0 ? ` · ${res.warnings.length} warnings` : ''),
        tone: 'success',
      });
    } catch (e) {
      setResultadoExcel({
        sesionId: id,
        mensaje: e instanceof Error ? e.message : 'Error sincronizando Excel',
        tone: 'danger',
      });
    } finally {
      setSincronizandoExcel(null);
    }
  }

  async function probarSmtp() {
    const to = await prompt({
      title: 'Probar SMTP',
      message: 'Email destinatario para el test:',
      defaultValue: 'alejolafalce@gmail.com',
      placeholder: 'nombre@dominio.com',
    });
    if (!to) return;
    try {
      const res = await api.post<{
        ok: boolean;
        recipients: string[];
        previewUrl: string | null;
        isEthereal: boolean;
      }>('/admin/email/test', { to });
      alert(
        res.isEthereal
          ? `Test simulado (Ethereal). Preview: ${res.previewUrl}`
          : `✓ Email de prueba enviado a ${res.recipients.join(', ')}`,
      );
    } catch (e) {
      alert('Error: ' + (e instanceof Error ? e.message : 'desconocido'));
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {promptModal}
      <header className="flex items-baseline justify-between">
        <div>
          <h1 className="font-display text-xl text-ink-900">Cierres de caja</h1>
          <p className="text-sm text-ink-500">{sesiones.length} sesiones cerradas</p>
        </div>
        <Button variant="ghost" size="sm" onClick={probarSmtp}>
          ✉️ Probar SMTP
        </Button>
      </header>

      {error && (
        <div className="bg-pomodoro-100 text-pomodoro-600 px-4 py-2 rounded text-sm">{error}</div>
      )}

      {loading && <div className="text-ink-500">Cargando...</div>}
      {!loading && sesiones.length === 0 && (
        <div className="card p-8 text-center text-ink-500">
          No hay sesiones cerradas todavía.
        </div>
      )}

      <div className="space-y-3">
        {sesiones.map((s) => {
          const dif = Number(s.diferencia);
          const necesitaAprobacion = s.estado === 'CERRADA';
          return (
            <div
              key={s.id}
              className={cn(
                'card p-4 hover:shadow-md transition-shadow',
                necesitaAprobacion && 'border-l-4 border-saffron-600',
              )}
            >
              <div className="flex items-baseline justify-between mb-3">
                <Link
                  href={`/admin/cierres/${s.id}`}
                  className="hover:text-teresita-700 transition-colors"
                  title="Ver detalle del cierre"
                >
                  <span className="font-display text-md text-ink-900">
                    {new Date(s.fecha).toLocaleDateString('es-AR', {
                      weekday: 'short',
                      day: '2-digit',
                      month: 'short',
                      timeZone: 'UTC', // fecha es @db.Date (medianoche UTC); sin esto corre 1 día atrás
                    })}{' '}
                    · {s.turno === 'MANANA' ? 'Mañana' : 'Tarde'}
                  </span>
                  <div className="text-xs text-ink-500">
                    {new Date(s.horarioApertura).toLocaleTimeString('es-AR', {
                      timeZone: 'America/Argentina/Buenos_Aires',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    →{' '}
                    {new Date(s.horarioCierre).toLocaleTimeString('es-AR', {
                      timeZone: 'America/Argentina/Buenos_Aires',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {' · cerró '}
                    {s.usuarioCierre?.nombre ?? '—'}
                  </div>
                </Link>
                <span
                  className={cn(
                    'text-2xs font-medium px-2 py-0.5 rounded first-letter:uppercase',
                    s.estado === 'APROBADA' ? 'bg-basil-100 text-basil-600' : 'bg-saffron-100 text-saffron-600',
                  )}
                >
                  {s.estado.toLowerCase()}
                </span>
              </div>

              <Link href={`/admin/cierres/${s.id}`} className="block">
                <div className="grid grid-cols-4 gap-2 sm:gap-3 text-sm">
                  <div className="min-w-0">
                    <div className="text-2xs text-ink-500 first-letter:uppercase">Inicial</div>
                    <MoneyAmount value={s.existenciaInicial} fit />
                  </div>
                  <div className="min-w-0" title="Lo que el sistema calculó que debería haber en la caja física">
                    <div className="text-2xs text-ink-500 first-letter:uppercase">Esperado</div>
                    <MoneyAmount value={s.recaudacionEsperada} fit />
                  </div>
                  <div className="min-w-0" title="Lo que la encargada contó físicamente al cerrar">
                    <div className="text-2xs text-ink-500 first-letter:uppercase">Contado</div>
                    <MoneyAmount value={s.existenciaFinal} fit className="text-teresita-700" />
                  </div>
                  <div className="min-w-0" title="Contado − Esperado">
                    <div className="text-2xs text-ink-500 first-letter:uppercase">Diferencia</div>
                    <MoneyAmount
                      value={s.diferencia}
                      fit
                      className={cn(
                        Math.abs(dif) < 0.01 && 'text-basil-600',
                        dif < 0 && 'text-pomodoro-600 font-semibold',
                        dif > 0 && 'text-saffron-600',
                      )}
                    />
                  </div>
                </div>
                <p className="text-2xs text-teresita-700 mt-2 hover:underline">
                  → Ver detalle del cierre
                </p>
              </Link>

              {s.observaciones && (
                <p className="text-xs text-ink-700 italic mt-3 border-t border-cream-200 pt-2">
                  {s.observaciones}
                </p>
              )}

              {s.estado === 'APROBADA' && s.aprobadaAdmin && (
                <div className="text-2xs text-ink-500 mt-2">
                  ✓ Aprobada por {s.aprobadaAdmin.nombre}
                  {s.fechaAprobacion &&
                    ` el ${new Date(s.fechaAprobacion).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}`}
                </div>
              )}

              {s.emailEnviadoAt && (
                <div className="text-2xs text-basil-600 mt-1">
                  ✉ Enviado a {s.emailEnviadoA} ·{' '}
                  {new Date(s.emailEnviadoAt).toLocaleString('es-AR', {
                    timeZone: 'America/Argentina/Buenos_Aires',
                  })}
                </div>
              )}
              {resultadoEmail?.sesionId !== s.id && <EstadoEnvioEmail envio={s.envioEmail} className="mt-1" />}

              {resultadoEmail?.sesionId === s.id && (
                <div
                  className={cn(
                    'mt-2 px-3 py-2 rounded text-xs',
                    resultadoEmail.tone === 'success' && 'bg-basil-100 text-basil-600',
                    resultadoEmail.tone === 'danger' && 'bg-pomodoro-100 text-pomodoro-600',
                    resultadoEmail.tone === 'info' && 'bg-saffron-100 text-saffron-600',
                  )}
                >
                  {resultadoEmail.mensaje}
                  {resultadoEmail.previewUrl && (
                    <>
                      {' '}
                      <a
                        href={resultadoEmail.previewUrl}
                        target="_blank"
                        rel="noopener"
                        className="underline font-medium"
                      >
                        ver preview
                      </a>
                    </>
                  )}
                </div>
              )}

              {resultadoExcel?.sesionId === s.id && (
                <div
                  className={cn(
                    'mt-2 px-3 py-2 rounded text-xs',
                    resultadoExcel.tone === 'success' && 'bg-basil-100 text-basil-600',
                    resultadoExcel.tone === 'danger' && 'bg-pomodoro-100 text-pomodoro-600',
                  )}
                >
                  {resultadoExcel.mensaje}
                </div>
              )}

              <div className="mt-3 flex justify-end gap-2 flex-wrap">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => sincronizarCashflow(s.id)}
                  disabled={sincronizandoExcel === s.id}
                  title="Actualiza CASHFLOW 2026.xlsx con los datos del día"
                >
                  {sincronizandoExcel === s.id ? 'Sincronizando...' : '📊 Sincronizar CASHFLOW'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => enviarPorEmail(s.id)}
                  disabled={enviandoEmail === s.id}
                >
                  {enviandoEmail === s.id ? 'Enviando...' : '📧 Enviar por email'}
                </Button>
                {necesitaAprobacion && (
                  <Button size="sm" onClick={() => aprobar(s.id)}>
                    ✓ Aprobar cierre
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
