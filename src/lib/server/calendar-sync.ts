import type { SupabaseClient } from "@supabase/supabase-js";
import { parseCalendarFile, type CalendarOccurrence } from "@/lib/ics-import";

// Sincronizacion de Google Calendar -> servicios.
// Fuente: "Direccion secreta en formato iCal" del calendario (solo lectura).
// Reglas:
//  * Evento nuevo            -> se crea el servicio (PROGRAMADO).
//  * Evento modificado       -> se actualizan fecha/horas/titulo/lugar si el servicio sigue PROGRAMADO.
//  * Evento movido de dia    -> se conserva el servicio (y su conductor/vehiculo) si el evento no se repite.
//  * Evento borrado/cancelado-> el servicio futuro PROGRAMADO pasa a CANCELADO.
//  * Servicios EN_CURSO, COMPLETADOS o creados a mano nunca se tocan.
//  * Se leen los ultimos 45 dias y los proximos 90 (configurable).

export interface SyncError {
  fecha: string;
  hora: string;
  titulo: string;
  accion: "crear" | "actualizar" | "cancelar";
  motivo: string;
}

export interface SyncResult {
  ok: boolean;
  eventosLeidos: number;
  creados: number;
  actualizados: number;
  cancelados: number;
  errores: SyncError[];
  mensaje: string;
}

/** Traduce el error de la base a una explicacion para el administrador. */
export function explainDbError(message: string | undefined) {
  const text = message ?? "Sin respuesta de la base de datos.";
  if (/Cruce de horario/i.test(text)) {
    return `${text.replace(/\.$/, "")}. Cambia el conductor o el vehiculo en la agenda, o la hora en Google Calendar.`;
  }
  if (/google_event_uid|duplicate key/i.test(text)) {
    return "El evento ya existe en la agenda con otro registro (posible duplicado de una importacion manual).";
  }
  if (/servicios_horas_validas/i.test(text)) {
    return "La hora final quedo antes que la inicial. Revisa el evento en Google Calendar.";
  }
  if (/value too long/i.test(text)) return "Un texto del evento es demasiado largo.";
  if (/row-level security/i.test(text)) return "Permisos insuficientes (revisa la clave secreta de Supabase en Vercel).";
  return text;
}

type ExistingService = {
  id: string;
  fecha: string;
  hora_inicio: string;
  hora_fin: string | null;
  titulo: string;
  descripcion: string | null;
  origen: string | null;
  estado: string;
  google_event_uid: string;
};

function todayBogota() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
}

function shiftDate(iso: string, days: number) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const uidOf = (key: string) => key.slice(0, key.lastIndexOf("|"));
const hm = (value: string | null) => (value ? value.slice(0, 5) : null);
const fail = (item: CalendarOccurrence, accion: SyncError["accion"], message: string | undefined): SyncError => ({
  fecha: item.fecha,
  hora: item.todoElDia ? "Todo el dia" : `${item.horaInicio}${item.horaFin ? ` - ${item.horaFin}` : ""}`,
  titulo: item.titulo,
  accion,
  motivo: explainDbError(message)
});

/** Lee "Valor: $470.000", "Conductor: Williams", "Placa: WMK123", "Pasajeros: 12", "Cliente: X". */
export function parseEventDetails(text: string) {
  // Google guarda a veces la descripcion en HTML (<br>, <b>, &nbsp;).
  const clean = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
  const find = (label: string) => {
    const match = clean.match(new RegExp(`(?:^|\\n)[ \\t*•-]*(?:${label})\\s*[:=]\\s*([^\\n]+)`, "i"));
    return match ? match[1].trim() : "";
  };
  const money = find("valor|tarifa|precio");
  const valor = money ? Number(money.replace(/[^\d,]/g, "").replace(/,\d{1,2}$/, "").replace(/,/g, "")) : 0;
  const pasajeros = Number(find("pasajeros|pax").replace(/\D/g, "")) || null;
  const pagoText = find("pago tercero|pago al tercero|costo tercero|pago proveedor");
  const pagoTercero = pagoText ? Number(pagoText.replace(/[^\d,]/g, "").replace(/,\d{1,2}$/, "").replace(/,/g, "")) : 0;
  return {
    tercero: find("tercero|tercerizado|subcontratado|proveedor").slice(0, 150),
    pagoTercero: Number.isFinite(pagoTercero) ? pagoTercero : 0,
    telefono: find("telefono|teléfono|celular").slice(0, 30),
    valor: Number.isFinite(valor) ? valor : 0,
    conductor: find("conductor"),
    placa: find("placa|vehiculo|vehículo").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10),
    pasajeros,
    cliente: find("cliente").slice(0, 150)
  };
}

function normalize(text: string) {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export async function syncCalendar(
  client: SupabaseClient,
  icsUrl: string,
  origen: "MANUAL" | "AUTOMATICA" | "CRON"
): Promise<SyncResult> {
  const result: SyncResult = { ok: false, eventosLeidos: 0, creados: 0, actualizados: 0, cancelados: 0, errores: [], mensaje: "" };
  const { data: logRow } = await client
    .from("calendario_sincronizaciones")
    .insert({ origen })
    .select("id")
    .single();

  try {
    const today = todayBogota();
    const desde = shiftDate(today, -Number(process.env.CALENDAR_SYNC_DAYS_BACK ?? 45));
    const hasta = shiftDate(today, Number(process.env.CALENDAR_SYNC_DAYS_AHEAD ?? 90));

    const response = await fetch(icsUrl, { cache: "no-store" });
    if (!response.ok) throw new Error(`Google Calendar respondio ${response.status}. Revisa la direccion secreta iCal.`);
    const text = await response.text();
    if (!text.includes("BEGIN:VCALENDAR")) throw new Error("La direccion configurada no devolvio un calendario iCal.");

    const occurrences = parseCalendarFile(text, desde, hasta);
    result.eventosLeidos = occurrences.length;

    const [{ data: existingRows, error: existingError }, { data: drivers }, { data: vehicles }] = await Promise.all([
      client
        .from("servicios")
        .select("id, fecha, hora_inicio, hora_fin, titulo, descripcion, origen, estado, google_event_uid")
        .eq("origen_registro", "GOOGLE_CALENDAR")
        .gte("fecha", shiftDate(desde, -30))
        .lte("fecha", shiftDate(hasta, 30)),
      client.from("conductores").select("id, nombre_completo, estado"),
      client.from("vehiculos").select("id, placa")
    ]);
    if (existingError) throw new Error(existingError.message);

    const existing = (existingRows ?? []) as ExistingService[];
    const byKey = new Map(existing.map((row) => [row.google_event_uid, row]));
    const occurrencesByUid = new Map<string, CalendarOccurrence[]>();
    occurrences.forEach((item) => occurrencesByUid.set(item.uid, [...(occurrencesByUid.get(item.uid) ?? []), item]));
    const existingByUid = new Map<string, ExistingService[]>();
    existing.forEach((row) => {
      const uid = uidOf(row.google_event_uid);
      existingByUid.set(uid, [...(existingByUid.get(uid) ?? []), row]);
    });

    const matched = new Set<string>();

    for (const item of occurrences) {
      let current = byKey.get(item.importKey);
      // Evento no recurrente movido a otro dia: mismo UID, una sola ocurrencia.
      if (!current) {
        const sameUid = existingByUid.get(item.uid) ?? [];
        if (sameUid.length === 1 && (occurrencesByUid.get(item.uid)?.length ?? 0) === 1 && !matched.has(sameUid[0].id)) {
          current = sameUid[0];
        }
      }

      if (current) {
        matched.add(current.id);
        if (current.estado !== "PROGRAMADO") continue;
        if (item.cancelado) {
          const { error } = await client.from("servicios").update({ estado: "CANCELADO", updated_at: new Date().toISOString() }).eq("id", current.id);
          if (error) result.errores.push(fail(item, "cancelar", error.message));
          else result.cancelados += 1;
          continue;
        }
        const patch = {
          fecha: item.fecha,
          hora_inicio: item.horaInicio,
          hora_fin: item.horaFin,
          titulo: item.titulo.slice(0, 200),
          descripcion: item.descripcion || null,
          origen: item.ubicacion ? item.ubicacion.slice(0, 250) : null,
          google_event_uid: item.importKey.slice(0, 300)
        };
        const changed =
          current.fecha !== patch.fecha ||
          hm(current.hora_inicio) !== patch.hora_inicio ||
          hm(current.hora_fin) !== patch.hora_fin ||
          current.titulo !== patch.titulo ||
          (current.descripcion ?? null) !== patch.descripcion ||
          (current.origen ?? null) !== patch.origen ||
          current.google_event_uid !== patch.google_event_uid;
        if (!changed) continue;
        const { error } = await client.from("servicios").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", current.id);
        if (error) result.errores.push(fail(item, "actualizar", error.message));
        else result.actualizados += 1;
        continue;
      }

      if (item.cancelado) continue;

      // Servicio nuevo: se intenta leer conductor, placa, valor y pasajeros de la descripcion.
      const details = parseEventDetails(`${item.descripcion}\n`);
      const outsourced = Boolean(details.tercero);
      const driver = details.conductor && !outsourced
        ? (drivers ?? []).find(
            (row) => row.estado === "ACTIVO" && normalize(row.nombre_completo as string).includes(normalize(details.conductor))
          )
        : undefined;
      const vehicle = details.placa && !outsourced ? (vehicles ?? []).find((row) => (row.placa as string).toUpperCase() === details.placa) : undefined;

      const row = {
        fecha: item.fecha,
        hora_inicio: item.horaInicio,
        hora_fin: item.horaFin,
        titulo: item.titulo.slice(0, 200),
        descripcion: item.descripcion || null,
        origen: item.ubicacion ? item.ubicacion.slice(0, 250) : null,
        cliente: details.cliente || null,
        pasajeros: details.pasajeros,
        conductor_id: (driver?.id as string | undefined) ?? null,
        vehiculo_id: (vehicle?.id as string | undefined) ?? null,
        ...(outsourced
          ? {
              tercerizado: true,
              tercero_nombre: details.tercero,
              tercero_placa: details.placa || null,
              tercero_conductor: details.conductor.slice(0, 150) || null,
              tercero_telefono: details.telefono || null
            }
          : {}),
        estado: "PROGRAMADO",
        origen_registro: "GOOGLE_CALENDAR",
        google_event_uid: item.importKey.slice(0, 300)
      };

      let insert = await client.from("servicios").insert(row).select("id").single();
      if (insert.error && /Cruce de horario/.test(insert.error.message)) {
        // Si la asignacion leida del evento se cruza, se crea sin asignar.
        insert = await client.from("servicios").insert({ ...row, conductor_id: null, vehiculo_id: null }).select("id").single();
      }
      if (insert.error || !insert.data) {
        result.errores.push(fail(item, "crear", insert.error?.message));
        continue;
      }
      result.creados += 1;
      if (details.valor > 0 || details.pagoTercero > 0) {
        await client.from("servicio_finanzas").upsert({
          servicio_id: insert.data.id,
          valor_servicio: details.valor,
          ...(outsourced ? { pago_tercero: details.pagoTercero } : {})
        });
      }
    }

    // Eventos que ya no estan en el calendario: cancelar servicios futuros sin iniciar.
    const orphanIds = existing
      .filter((row) => !matched.has(row.id) && row.estado === "PROGRAMADO" && row.fecha >= today && row.fecha <= hasta)
      .map((row) => row.id);
    // Proteccion: si el calendario llega vacio (direccion cambiada o error de Google) no se cancela nada.
    if (orphanIds.length && occurrences.length === 0) {
      throw new Error(
        `El calendario no trajo eventos y hay ${orphanIds.length} servicio(s) futuros que se cancelarian. No se cancelo nada; revisa la direccion iCal.`
      );
    }
    if (orphanIds.length) {
      const { error } = await client
        .from("servicios")
        .update({ estado: "CANCELADO", updated_at: new Date().toISOString() })
        .in("id", orphanIds);
      if (error) {
        result.errores.push({ fecha: today, hora: "", titulo: "Eventos eliminados en Google", accion: "cancelar", motivo: explainDbError(error.message) });
      }
      else result.cancelados += orphanIds.length;
    }

    result.ok = true;
    result.mensaje = `Leidos ${result.eventosLeidos} eventos: ${result.creados} nuevos, ${result.actualizados} actualizados, ${result.cancelados} cancelados.`;
  } catch (error) {
    result.ok = false;
    result.mensaje = error instanceof Error ? error.message : "Error inesperado en la sincronizacion.";
  }

  if (logRow?.id) {
    await client
      .from("calendario_sincronizaciones")
      .update({
        finalizado_at: new Date().toISOString(),
        ok: result.ok,
        eventos_leidos: result.eventosLeidos,
        creados: result.creados,
        actualizados: result.actualizados,
        cancelados: result.cancelados,
        errores: result.errores.slice(0, 50),
        mensaje: result.mensaje
      })
      .eq("id", logRow.id);
  }

  return result;
}


export type DiagnosticRow = {
  titulo: string;
  hora: string;
  enCalendar: boolean;
  canceladoEnCalendar: boolean;
  estadoAgenda: "EN_AGENDA" | "NO_ESTA" | "SOLO_EN_AGENDA";
  servicioEstado: string | null;
  conductor: string | null;
  placa: string | null;
  nota: string;
};

/** Compara, para un dia, los eventos de Google Calendar contra los servicios de la agenda. */
export async function diagnoseDay(client: SupabaseClient, icsUrl: string, fecha: string) {
  const response = await fetch(icsUrl, { cache: "no-store" });
  if (!response.ok) throw new Error(`Google Calendar respondio ${response.status}.`);
  const occurrences = parseCalendarFile(await response.text(), fecha, fecha);

  const { data } = await client
    .from("servicios")
    .select("id, titulo, hora_inicio, hora_fin, estado, google_event_uid, origen_registro, conductor_id, vehiculo_id, conductores(nombre_completo), vehiculos(placa)")
    .eq("fecha", fecha)
    .order("hora_inicio");
  type Row = {
    id: string;
    titulo: string;
    hora_inicio: string;
    hora_fin: string | null;
    estado: string;
    google_event_uid: string | null;
    origen_registro: string;
    conductores: { nombre_completo: string } | null;
    vehiculos: { placa: string } | null;
  };
  const services = (data ?? []) as unknown as Row[];
  const used = new Set<string>();
  const rows: DiagnosticRow[] = [];

  for (const item of occurrences) {
    const match =
      services.find((row) => row.google_event_uid === item.importKey) ??
      services.find((row) => row.google_event_uid && uidOf(row.google_event_uid) === item.uid && !used.has(row.id));
    if (match) used.add(match.id);
    const hora = item.todoElDia ? "Todo el dia" : `${item.horaInicio}${item.horaFin ? ` - ${item.horaFin}` : ""}`;
    let nota = "";
    if (!match) {
      nota = item.cancelado
        ? "Cancelado en Google; no se crea."
        : "No esta en la agenda. Presiona Sincronizar; si sigue sin aparecer, revisa el historial de errores.";
    } else if (match.estado === "CANCELADO" && !item.cancelado) {
      nota = "Esta en Google pero aparece cancelado en la agenda (se cancelo a mano o se borro y volvio a crear el evento).";
    } else if (hm(match.hora_inicio) !== (item.todoElDia ? "06:00" : item.horaInicio) && match.estado === "PROGRAMADO") {
      nota = "La hora es distinta; se corrige en la proxima sincronizacion.";
    } else if (match.estado !== "PROGRAMADO") {
      nota = "Ya inicio o se completo; la sincronizacion no lo modifica.";
    }
    rows.push({
      titulo: item.titulo,
      hora,
      enCalendar: true,
      canceladoEnCalendar: item.cancelado,
      estadoAgenda: match ? "EN_AGENDA" : "NO_ESTA",
      servicioEstado: match?.estado ?? null,
      conductor: match?.conductores?.nombre_completo ?? null,
      placa: match?.vehiculos?.placa ?? null,
      nota
    });
  }

  services
    .filter((row) => !used.has(row.id))
    .forEach((row) =>
      rows.push({
        titulo: row.titulo,
        hora: `${hm(row.hora_inicio)}${row.hora_fin ? ` - ${hm(row.hora_fin)}` : ""}`,
        enCalendar: false,
        canceladoEnCalendar: false,
        estadoAgenda: "SOLO_EN_AGENDA",
        servicioEstado: row.estado,
        conductor: row.conductores?.nombre_completo ?? null,
        placa: row.vehiculos?.placa ?? null,
        nota: row.origen_registro === "MANUAL" ? "Creado a mano en la plataforma." : "Viene de Calendar pero ya no esta en ese dia en Google."
      })
    );

  return { fecha, eventos: occurrences.length, filas: rows };
}
