import { NextResponse } from "next/server";
import { sendAlertDigest } from "@/lib/server/alert-email";
import { getAdminClient, requireAdmin } from "@/lib/server/supabase-admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Envio programado (Vercel Cron 7:00 a. m.). Requiere CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const provided = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || provided !== secret) return NextResponse.json({ ok: false, mensaje: "No autorizado." }, { status: 401 });
  const client = getAdminClient();
  if (!client) return NextResponse.json({ ok: false, mensaje: "Falta SUPABASE_SERVICE_ROLE_KEY." }, { status: 500 });
  const result = await sendAlertDigest(client, { origen: "CRON", skipIfSentToday: true });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}

/** Desde la plataforma: { accion: "prueba", email } o { accion: "enviar" }. */
export async function POST(request: Request) {
  const check = await requireAdmin(request);
  if (!check.ok) return NextResponse.json({ ok: false, mensaje: check.message }, { status: check.status });
  const body = (await request.json().catch(() => ({}))) as { accion?: string; email?: string };
  const result =
    body.accion === "prueba"
      ? await sendAlertDigest(check.client, { origen: "PRUEBA", testEmail: body.email?.trim() })
      : await sendAlertDigest(check.client, { origen: "MANUAL" });
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
