import type { AlertInput, DocumentRow, DriverRow, MaintenanceRow, PlanRule, VehicleRow } from "./maintenance-alerts";
import { addMonths } from "./maintenance-alerts";
import { todayBogota } from "./services";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase as browserClient } from "./supabase";
import {
  DEFAULT_CONFIG,
  SS_CONFIG_COLUMNS,
  SS_PARAM_COLUMNS,
  SS_PLANILLA_COLUMNS,
  SS_WORKER_COLUMNS,
  applyDriverStatus,
  type SocialSecurityInput,
  type SsDriverRef
} from "./social-security";

/** Carga los datos de seguridad social; si la migracion no existe devuelve null sin error. */
export async function loadSocialSecurityInput(client: SupabaseClient | null, today: string): Promise<SocialSecurityInput | null> {
  if (!client) return null;
  const [config, params, workers, planillas, days, drivers] = await Promise.all([
    client.from("ss_configuracion").select(SS_CONFIG_COLUMNS).eq("id", 1).maybeSingle(),
    client.from("ss_parametros_anuales").select(SS_PARAM_COLUMNS).order("anio"),
    client.from("ss_cotizantes").select(SS_WORKER_COLUMNS).order("apellidos"),
    client.from("ss_planillas").select(SS_PLANILLA_COLUMNS).order("periodo", { ascending: false }),
    client.from("ss_periodo_dias").select("periodo, cotizante_id, dias"),
    client.from("conductores").select("id, documento, nombre_completo, estado")
  ]);
  const driverRefs = (drivers.data ?? []) as SsDriverRef[];
  if (config.error || params.error || workers.error || planillas.error) return null;
  const num = <T extends Record<string, unknown>>(row: T, keys: string[]) => {
    const copy: Record<string, unknown> = { ...row };
    keys.forEach((key) => {
      if (copy[key] !== null && copy[key] !== undefined) copy[key] = Number(copy[key]);
    });
    return copy as T;
  };
  return {
    today,
    config: { ...DEFAULT_CONFIG, ...((config.data ?? {}) as Partial<SocialSecurityInput["config"]>) },
    params: ((params.data ?? []) as Record<string, unknown>[]).map((row) => num(row, ["anio", "smmlv", "tarifa_pension", "tarifa_salud", "tarifa_ccf"])) as unknown as SocialSecurityInput["params"],
    // Solo cuentan los empleados activos: tambien se mira el estado del conductor en Flota.
    workers: applyDriverStatus(
      ((workers.data ?? []) as Record<string, unknown>[]).map((row) => num(row, ["clase_riesgo", "tarifa_arl", "ibc_mensual", "dias_habituales"])) as unknown as SocialSecurityInput["workers"],
      driverRefs
    ),
    drivers: driverRefs,
    planillas: ((planillas.data ?? []) as Record<string, unknown>[]).map((row) =>
      num(row, ["dias_mora", "cotizantes", "total_pension", "total_salud", "total_arl", "total_ccf", "total_parafiscales", "intereses_mora", "valor_total"])
    ) as unknown as SocialSecurityInput["planillas"],
    dayRows: ((days.data ?? []) as Array<{ periodo: string; cotizante_id: string; dias: number }>).map((row) => ({ ...row, dias: Number(row.dias) }))
  };
}

export const PLAN_COLUMNS =
  "id, codigo, nombre, tipo_registro, frecuencia, intervalo_meses, dia_mes, intervalo_km, dias_aviso, vehiculo_id, responsable, incluye, activo, created_at";
export const DOCUMENT_COLUMNS =
  "id, vehiculo_id, tipo, numero, entidad, fecha_expedicion, fecha_vencimiento, valor, responsable, observaciones";
const MAINTENANCE_ALERT_COLUMNS =
  "id, vehiculo_id, fecha, tipo, asunto, kilometraje_actual, proxima_fecha, proximo_kilometraje, responsable, resultado_revision, created_at";

export type ControlData = AlertInput & { error: string | null };

/**
 * Carga todo lo necesario para calcular alertas.
 * vehicleIds limita la consulta (vista del conductor).
 */
export async function loadControlData(
  options: { vehicleIds?: string[]; includeDrivers?: boolean } = {},
  client: SupabaseClient | null = browserClient
): Promise<ControlData> {
  const supabase = client;
  const today = todayBogota();
  const empty: ControlData = { today, vehicles: [], plans: [], maintenances: [], documents: [], drivers: [], currentKm: {}, error: null };
  if (!supabase) return { ...empty, error: "Supabase no esta configurado." };
  if (options.vehicleIds && options.vehicleIds.length === 0) return empty;

  const since = addMonths(today, -14);
  const ids = options.vehicleIds;

  const [vehicles, plans, maintenances, documents, drivers, inspections] = await Promise.all([
    ids
      ? supabase.from("vehiculos").select("id, placa, tipo_vehiculo, estado").in("id", ids).order("placa")
      : supabase.from("vehiculos").select("id, placa, tipo_vehiculo, estado").order("placa"),
    supabase.from("planes_mantenimiento").select(PLAN_COLUMNS).order("created_at"),
    ids
      ? supabase.from("mantenimientos_vehiculo").select(MAINTENANCE_ALERT_COLUMNS).in("vehiculo_id", ids).gte("fecha", since).order("fecha", { ascending: false })
      : supabase.from("mantenimientos_vehiculo").select(MAINTENANCE_ALERT_COLUMNS).gte("fecha", since).order("fecha", { ascending: false }),
    ids
      ? supabase.from("vehiculo_documentos").select(DOCUMENT_COLUMNS).in("vehiculo_id", ids).order("fecha_vencimiento", { ascending: false })
      : supabase.from("vehiculo_documentos").select(DOCUMENT_COLUMNS).order("fecha_vencimiento", { ascending: false }),
    options.includeDrivers
      ? supabase.from("conductores").select("id, nombre_completo, vigencia_licencia, estado")
      : Promise.resolve({ data: [], error: null }),
    (ids
      ? supabase.from("inspecciones_preoperacionales").select("vehiculo_id, kilometraje, fecha_operacion").in("vehiculo_id", ids)
      : supabase.from("inspecciones_preoperacionales").select("vehiculo_id, kilometraje, fecha_operacion")
    )
      .gte("fecha_operacion", addMonths(today, -2))
      .order("fecha_operacion", { ascending: false })
      .limit(3000)
  ]);

  const socialSecurity = options.includeDrivers && !ids ? await loadSocialSecurityInput(supabase, today) : null;

  const error = plans.error?.message ?? documents.error?.message ?? maintenances.error?.message ?? null;
  const currentKm: Record<string, number> = {};
  ((inspections.data ?? []) as Array<{ vehiculo_id: string; kilometraje: number }>).forEach((row) => {
    currentKm[row.vehiculo_id] = Math.max(currentKm[row.vehiculo_id] ?? 0, Number(row.kilometraje) || 0);
  });
  ((maintenances.data ?? []) as MaintenanceRow[]).forEach((row) => {
    currentKm[row.vehiculo_id] = Math.max(currentKm[row.vehiculo_id] ?? 0, Number(row.kilometraje_actual) || 0);
  });

  return {
    today,
    vehicles: (vehicles.data ?? []) as VehicleRow[],
    plans: (plans.data ?? []) as PlanRule[],
    maintenances: ((maintenances.data ?? []) as MaintenanceRow[]).map((row) => ({
      ...row,
      kilometraje_actual: row.kilometraje_actual === null ? null : Number(row.kilometraje_actual)
    })),
    documents: (documents.data ?? []) as DocumentRow[],
    drivers: (drivers.data ?? []) as DriverRow[],
    currentKm,
    socialSecurity,
    error: error
      ? /does not exist|Could not find/i.test(error)
        ? "Falta ejecutar en Supabase la migracion 2026-12-07_control_mantenimiento_alertas.sql."
        : error
      : null
  };
}

const CACHE_KEY = "arenas-alert-summary";

export function readCachedSummary(): { vencidas: number; proximas: number; at: number } | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { vencidas: number; proximas: number; at: number };
    return Date.now() - parsed.at < 10 * 60000 ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedSummary(summary: { vencidas: number; proximas: number }) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...summary, at: Date.now() }));
    window.dispatchEvent(new Event("arenas-alerts-updated"));
  } catch {
    /* almacenamiento no disponible */
  }
}

/** Recalcula el contador del menu despues de registrar algo. */
export async function refreshAlertSummary() {
  const { computeAlerts, summarizeAlerts } = await import("./maintenance-alerts");
  const data = await loadControlData({ includeDrivers: true });
  if (!data.error) writeCachedSummary(summarizeAlerts(computeAlerts(data)));
}
