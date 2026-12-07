import type { SupabaseClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";
import { computeAlerts, DOCUMENT_LABEL, formatDateEs, summarizeAlerts, type Alert } from "@/lib/maintenance-alerts";
import { loadControlData } from "@/lib/maintenance-data";

// Resumen diario de alertas por correo, enviado desde el correo corporativo (SMTP).
// Variables en Vercel (solo servidor):
//   SMTP_HOST   ej: smtp.hostinger.com | smtp.gmail.com | smtp.office365.com
//   SMTP_PORT   465 (SSL) o 587 (STARTTLS)
//   SMTP_USER   la cuenta corporativa que envia, ej: alertas@arenastransporte.com
//   SMTP_PASS   la contrasena de esa cuenta (o contrasena de aplicacion)
//   ALERTAS_EMAIL_REMITENTE (opcional) ej: "Arenas Alertas <alertas@arenastransporte.com>"

export type DigestResult = { ok: boolean; mensaje: string; enviados: string[]; vencidas: number; proximas: number };

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function alertLabel(alert: Alert) {
  return alert.documentoTipo ? DOCUMENT_LABEL[alert.documentoTipo] ?? alert.titulo : alert.titulo;
}

function daysText(alert: Alert) {
  if (alert.diasRestantes === null) return "";
  if (alert.diasRestantes < 0) return `${Math.abs(alert.diasRestantes)} dias de retraso`;
  if (alert.diasRestantes === 0) return "Hoy";
  return `Faltan ${alert.diasRestantes} dias`;
}

export function buildDigest(alerts: Alert[], today: string, appUrl: string, onlyOverdue = false) {
  const pending = alerts.filter((alert) => (onlyOverdue ? alert.severidad === "VENCIDO" : alert.severidad !== "AL_DIA"));
  const overdue = pending.filter((alert) => alert.severidad === "VENCIDO");
  const upcoming = pending.filter((alert) => alert.severidad === "PROXIMO");

  const section = (title: string, color: string, rows: Alert[]) =>
    rows.length
      ? `<tr><td style="padding:18px 24px 6px;font:700 13px Arial,sans-serif;color:${color};text-transform:uppercase;letter-spacing:.06em">${title} (${rows.length})</td></tr>
${rows
  .map(
    (alert) => `<tr><td style="padding:6px 24px">
  <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e7ee;border-left:5px solid ${color};border-radius:8px">
    <tr><td style="padding:10px 12px;font:14px Arial,sans-serif;color:#15212d">
      <strong>${alert.placa ? `${escapeHtml(alert.placa)} · ` : ""}${escapeHtml(alertLabel(alert))}</strong>
      <span style="float:right;font-weight:700;color:${color}">${escapeHtml(daysText(alert))}</span><br>
      <span style="color:#5f6d7a;font-size:13px">${escapeHtml(alert.detalle)}${alert.responsable ? `<br>Responsable: ${escapeHtml(alert.responsable)}` : ""}</span>
    </td></tr>
  </table>
</td></tr>`
  )
  .join("\n")}`
      : "";

  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f3f5f9">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f9;padding:20px 0"><tr><td align="center">
<table width="620" cellpadding="0" cellspacing="0" style="max-width:620px;background:#ffffff;border-radius:12px;overflow:hidden">
  <tr><td style="background:#0f2438;padding:20px 24px;font:700 18px Arial,sans-serif;color:#ffffff">
    Arenas Transporte y Turismo<br><span style="font:13px Arial,sans-serif;color:#e6ae2e">Alertas de mantenimiento, documentos y seguridad social · ${escapeHtml(formatDateEs(today))}</span>
  </td></tr>
  <tr><td style="padding:18px 24px 0;font:15px Arial,sans-serif;color:#15212d">
    Hay <strong style="color:#c4321f">${overdue.length} vencida(s)</strong> y <strong style="color:#b9850f">${upcoming.length} proxima(s)</strong>.
  </td></tr>
  ${section("Vencidas", "#c4321f", overdue)}
  ${section("Proximas", "#b9850f", upcoming)}
  <tr><td style="padding:22px 24px">
    <a href="${appUrl}/admin/alertas" style="display:inline-block;background:#e6ae2e;color:#0f2438;font:700 14px Arial,sans-serif;text-decoration:none;padding:11px 18px;border-radius:8px">Ver alertas en la plataforma</a>
  </td></tr>
  <tr><td style="padding:0 24px 20px;font:12px Arial,sans-serif;color:#8a96a3">Mensaje automatico de app.arenastransporte.com. Para dejar de recibirlo, un administrador puede quitar tu correo en Alertas → Recordatorios.</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `Arenas - Alertas ${today}: ${overdue.length} vencidas, ${upcoming.length} proximas.`,
    ...pending.map((alert) => `- [${alert.severidad === "VENCIDO" ? "VENCIDO" : "PROXIMO"}] ${alert.placa ? `${alert.placa} · ` : ""}${alertLabel(alert)}: ${alert.detalle}`),
    "",
    `${appUrl}/admin/alertas`
  ].join("\n");

  const subject = overdue.length
    ? `⚠ Arenas: ${overdue.length} alerta(s) vencida(s) y ${upcoming.length} proxima(s)`
    : `Arenas: ${upcoming.length} alerta(s) proxima(s)`;

  return { html, text, subject, total: pending.length };
}

async function sendEmail(to: string[], subject: string, html: string, text: string) {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) {
    throw new Error("Falta configurar el correo corporativo en Vercel (SMTP_HOST, SMTP_USER y SMTP_PASS).");
  }
  const port = Number(process.env.SMTP_PORT ?? 465);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 15000
  });
  const from = process.env.ALERTAS_EMAIL_REMITENTE?.trim() || `Arenas Alertas <${user}>`;
  try {
    // Un solo correo con los destinatarios en copia oculta para no exponer las direcciones.
    await transporter.sendMail({ from, to: user, bcc: to, subject, html, text });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Invalid login|auth|535/i.test(message)) {
      throw new Error("El servidor de correo rechazo el usuario o la contrasena (SMTP_USER / SMTP_PASS).");
    }
    throw new Error(`No fue posible enviar por el correo corporativo: ${message.slice(0, 200)}`);
  }
}

export async function sendAlertDigest(
  client: SupabaseClient,
  options: { origen: "CRON" | "MANUAL" | "PRUEBA"; testEmail?: string; skipIfSentToday?: boolean }
): Promise<DigestResult> {
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "https://app.arenastransporte.com").replace(/\/$/, "");
  const data = await loadControlData({ includeDrivers: true }, client);
  if (data.error) return { ok: false, mensaje: data.error, enviados: [], vencidas: 0, proximas: 0 };

  const alerts = computeAlerts(data);
  const summary = summarizeAlerts(alerts);
  const result: DigestResult = { ok: true, mensaje: "", enviados: [], vencidas: summary.vencidas, proximas: summary.proximas };

  const log = async () => {
    await client.from("alertas_envios").insert({
      fecha: data.today,
      origen: options.origen,
      destinatarios: result.enviados,
      vencidas: summary.vencidas,
      proximas: summary.proximas,
      ok: result.ok,
      mensaje: result.mensaje
    });
  };

  if (options.skipIfSentToday) {
    const { data: sent } = await client.from("alertas_envios").select("id").eq("fecha", data.today).eq("ok", true).neq("origen", "PRUEBA").limit(1);
    if (sent?.length) return { ...result, mensaje: "Ya se envio el resumen de hoy." };
  }

  try {
    if (options.origen === "PRUEBA") {
      if (!options.testEmail) throw new Error("Indica un correo para la prueba.");
      const digest = buildDigest(alerts, data.today, appUrl);
      await sendEmail([options.testEmail], `[Prueba] ${digest.subject}`, digest.html, digest.text);
      result.enviados = [options.testEmail];
      result.mensaje = `Correo de prueba enviado a ${options.testEmail}.`;
      await log();
      return result;
    }

    if (summary.total === 0) {
      result.mensaje = "No hay alertas pendientes; no se envio correo.";
      await log();
      return result;
    }

    const { data: recipients } = await client.from("alertas_destinatarios").select("email, nivel").eq("activo", true);
    const all = (recipients ?? []).filter((row) => row.nivel === "TODAS").map((row) => row.email as string);
    const overdueOnly = (recipients ?? []).filter((row) => row.nivel === "VENCIDAS").map((row) => row.email as string);
    if (!all.length && !overdueOnly.length) throw new Error("No hay destinatarios activos. Agregalos en Alertas → Recordatorios.");

    if (all.length) {
      const digest = buildDigest(alerts, data.today, appUrl);
      await sendEmail(all, digest.subject, digest.html, digest.text);
      result.enviados.push(...all);
    }
    if (overdueOnly.length && summary.vencidas > 0) {
      const digest = buildDigest(alerts, data.today, appUrl, true);
      await sendEmail(overdueOnly, digest.subject, digest.html, digest.text);
      result.enviados.push(...overdueOnly);
    }
    result.mensaje = result.enviados.length
      ? `Resumen enviado a ${result.enviados.length} persona(s).`
      : "Solo hay alertas proximas y los destinatarios reciben unicamente vencidas.";
  } catch (error) {
    result.ok = false;
    result.mensaje = error instanceof Error ? error.message : "No fue posible enviar el correo.";
  }
  await log();
  return result;
}
