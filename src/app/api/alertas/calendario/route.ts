import { addPeriods, dueDateForPeriod, estimatePeriod, periodLabel, periodStatuses } from "@/lib/social-security";
import { computeAlerts, DOCUMENT_LABEL, dueDateInMonth, addMonths, type Alert } from "@/lib/maintenance-alerts";
import { loadControlData } from "@/lib/maintenance-data";
import { getAdminClient } from "@/lib/server/supabase-admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Calendario de recordatorios para suscribirse desde Google Calendar:
//   Otros calendarios (+) > Desde URL > https://<dominio>/api/alertas/calendario?token=...
// Requiere la variable ALERTAS_CALENDARIO_TOKEN en Vercel.

function escapeText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function fold(line: string) {
  const parts: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    parts.push(rest.slice(0, 74));
    rest = ` ${rest.slice(74)}`;
  }
  parts.push(rest);
  return parts.join("\r\n");
}

const compact = (date: string) => date.replace(/-/g, "");

function allDayEvent(params: { uid: string; date: string; summary: string; description: string; alarmDays?: number }) {
  const next = new Date(`${params.date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VEVENT",
    `UID:${params.uid}@arenastransporte.com`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compact(params.date)}`,
    `DTEND;VALUE=DATE:${compact(next.toISOString().slice(0, 10))}`,
    `SUMMARY:${escapeText(params.summary)}`,
    `DESCRIPTION:${escapeText(params.description)}`,
    "TRANSP:TRANSPARENT"
  ];
  if (params.alarmDays !== undefined) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(params.summary)}`,
      // Aviso a las 8:00 a. m. del dia indicado (o N dias antes).
      params.alarmDays > 0 ? `TRIGGER:-PT${params.alarmDays * 24 - 8}H` : "TRIGGER:PT8H",
      "END:VALARM"
    );
  }
  lines.push("END:VEVENT");
  return lines.map(fold).join("\r\n");
}

function iconFor(alert: Alert) {
  if (alert.categoria === "DOCUMENTO") return "📄";
  if (alert.categoria === "LICENCIA") return "🪪";
  if (alert.categoria === "SEGURIDAD_SOCIAL") return "🧾";
  if (alert.categoria === "REVISION" || alert.categoria === "HALLAZGO") return "📋";
  return "🔧";
}

export async function GET(request: Request) {
  const expected = process.env.ALERTAS_CALENDARIO_TOKEN?.trim();
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!expected || token !== expected) {
    return new Response("No autorizado", { status: 401 });
  }
  const client = getAdminClient();
  if (!client) return new Response("Falta SUPABASE_SERVICE_ROLE_KEY", { status: 500 });

  const data = await loadControlData({ includeDrivers: true }, client);
  if (data.error) return new Response(data.error, { status: 500 });

  const alerts = computeAlerts(data);
  const events: string[] = [];
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "https://app.arenastransporte.com").replace(/\/$/, "");

  for (const alert of alerts) {
    if (!alert.fechaLimite) continue;
    // Lo vencido se muestra hoy para que no se pierda; lo demas en su fecha.
    const overdue = alert.severidad === "VENCIDO";
    const date = overdue ? data.today : alert.fechaLimite;
    const prefix = overdue ? "VENCIDO · " : "";
    const label = alert.documentoTipo ? DOCUMENT_LABEL[alert.documentoTipo] : alert.titulo;
    const who = alert.placa ? `${alert.placa} · ` : "";
    const description = `${alert.detalle}${alert.responsable ? `\nResponsable: ${alert.responsable}` : ""}\n\nVer en la plataforma: ${appUrl}${alert.categoria === "SEGURIDAD_SOCIAL" ? "/admin/seguridad-social" : "/admin/alertas"}`;

    // La revision mensual se agrupa en un solo evento por mes (abajo).
    if (alert.planId && (alert.categoria === "REVISION" || alert.categoria === "HALLAZGO") && !overdue) continue;

    events.push(
      allDayEvent({
        uid: `${alert.key}-${date}`,
        date,
        summary: `${iconFor(alert)} ${prefix}${who}${label}`,
        description,
        alarmDays: overdue ? 0 : alert.categoria === "DOCUMENTO" ? 1 : 1
      })
    );

    // Documentos: aviso adicional 30 dias antes del vencimiento.
    if (alert.categoria === "DOCUMENTO" && !overdue) {
      const early = new Date(`${alert.fechaLimite}T12:00:00Z`);
      early.setUTCDate(early.getUTCDate() - 30);
      const earlyDate = early.toISOString().slice(0, 10);
      if (earlyDate >= data.today) {
        events.push(
          allDayEvent({
            uid: `${alert.key}-aviso30-${alert.fechaLimite}`,
            date: earlyDate,
            summary: `📄 ${who}${label} vence en 30 dias`,
            description,
            alarmDays: 0
          })
        );
      }
    }
  }

  // Revision mensual: un evento por mes (12 meses) con la lista de vehiculos.
  const placas = data.vehicles.filter((vehicle) => vehicle.estado === "ACTIVO").map((vehicle) => vehicle.placa);
  for (const plan of data.plans.filter((item) => item.activo && item.frecuencia === "DIA_DEL_MES" && item.dia_mes)) {
    for (let offset = 0; offset < 12; offset += 1) {
      const month = addMonths(`${data.today.slice(0, 7)}-01`, offset);
      const [y, m] = month.split("-").map(Number);
      const date = dueDateInMonth(y, m, plan.dia_mes as number);
      if (date < data.today) continue;
      events.push(
        allDayEvent({
          uid: `${plan.id}-${month.slice(0, 7)}`,
          date,
          summary: `📋 ${plan.nombre}`,
          description: `${plan.incluye ?? ""}\nVehiculos: ${placas.join(", ")}${plan.responsable ? `\nResponsable: ${plan.responsable}` : ""}\n\nRegistrar en: ${appUrl}/admin/mantenimientos`,
          alarmDays: plan.dias_aviso
        })
      );
    }
  }

  // Seguridad social: fecha limite de los periodos aun no pagados (los vencidos/proximos ya vienen en las alertas).
  if (data.socialSecurity) {
    const ss = data.socialSecurity;
    const pending = periodStatuses(ss).filter((row) => row.estado === "PENDIENTE");
    const nextPeriod = addPeriods(data.today.slice(0, 7), 1);
    const nextDue = dueDateForPeriod(nextPeriod, ss.config.nit);
    const items = [...pending.map((row) => ({ periodo: row.periodo, fecha: row.fechaLimite, estimado: row.estimado }))];
    if (!ss.planillas.some((row) => row.periodo === nextPeriod)) {
      items.push({ periodo: nextPeriod, fecha: nextDue, estimado: estimatePeriod(nextPeriod, ss.workers, ss.params, ss.dayRows).total });
    }
    for (const item of items) {
      events.push(
        allDayEvent({
          uid: `ss-${item.periodo}-${item.fecha}`,
          date: item.fecha,
          summary: `🧾 Pagar seguridad social ${periodLabel(item.periodo)}`,
          description: `Planilla PILA en Aportes en Linea. Estimado $${Math.round(item.estimado).toLocaleString("es-CO")}.\nDespues de pagar, carga el PDF en: ${appUrl}/admin/seguridad-social`,
          alarmDays: ss.config.dias_aviso
        })
      );
    }
  }

  const body = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Arenas Transporte//Alertas de mantenimiento//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Arenas · Alertas de mantenimiento",
    "X-WR-TIMEZONE:America/Bogota",
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    "X-PUBLISHED-TTL:PT6H",
    ...events,
    "END:VCALENDAR"
  ].join("\r\n");

  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="arenas-alertas.ics"',
      "Cache-Control": "no-store"
    }
  });
}
