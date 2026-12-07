// Motor de alertas del control de mantenimiento vehicular.
// Funciones puras: reciben los datos ya cargados y devuelven alertas y cumplimiento.

export type Severity = "VENCIDO" | "PROXIMO" | "AL_DIA";

export type AlertCategory = "PREVENTIVO" | "REVISION" | "DOCUMENTO" | "PROGRAMADO" | "LICENCIA" | "HALLAZGO" | "SEGURIDAD_SOCIAL";

import { socialSecurityAlerts, type SocialSecurityInput } from "./social-security";

export interface PlanRule {
  id: string;
  codigo: string | null;
  nombre: string;
  tipo_registro: "PREVENTIVO" | "REVISION";
  frecuencia: "CADA_N_MESES" | "DIA_DEL_MES";
  intervalo_meses: number | null;
  dia_mes: number | null;
  intervalo_km: number | null;
  dias_aviso: number;
  vehiculo_id: string | null;
  responsable: string | null;
  incluye: string | null;
  activo: boolean;
  created_at?: string | null;
}

export interface MaintenanceRow {
  id: string;
  vehiculo_id: string;
  fecha: string;
  tipo: "PREVENTIVO" | "CORRECTIVO" | "REVISION";
  asunto: string;
  kilometraje_actual: number | null;
  proxima_fecha: string | null;
  proximo_kilometraje: number | null;
  responsable: string | null;
  resultado_revision: "CUMPLE" | "CON_HALLAZGOS" | null;
  created_at?: string;
}

export interface DocumentRow {
  id: string;
  vehiculo_id: string;
  tipo: string;
  numero: string | null;
  entidad: string | null;
  fecha_expedicion: string | null;
  fecha_vencimiento: string;
  valor: number | null;
  responsable: string | null;
  observaciones: string | null;
}

export interface VehicleRow {
  id: string;
  placa: string;
  tipo_vehiculo: string;
  estado: string;
}

export interface DriverRow {
  id: string;
  nombre_completo: string;
  vigencia_licencia: string | null;
  estado: string;
}

export interface Alert {
  key: string;
  categoria: AlertCategory;
  severidad: Severity;
  vehiculoId: string | null;
  placa: string;
  titulo: string;
  detalle: string;
  fechaLimite: string | null;
  diasRestantes: number | null;
  kmRestantes: number | null;
  responsable: string | null;
  planId: string | null;
  tipoRegistro: "PREVENTIVO" | "REVISION" | null;
  documentoTipo: string | null;
  conductorId: string | null;
}

export const DOCUMENT_LABEL: Record<string, string> = {
  SOAT: "SOAT",
  TECNOMECANICA: "Revision tecnicomecanica",
  TARJETA_OPERACION: "Tarjeta de operacion",
  POLIZA_RCC: "Poliza RC contractual",
  POLIZA_RCE: "Poliza RC extracontractual",
  EXTINTOR: "Recarga de extintor",
  OTRO: "Otro documento"
};

/** Documentos que se exigen a todos los vehiculos aunque no se hayan registrado. */
export const REQUIRED_DOCUMENTS = ["SOAT", "TECNOMECANICA"];
export const DOCUMENT_NOTICE_DAYS = 30;
export const LICENSE_NOTICE_DAYS = 30;
export const KM_NOTICE = 500;

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// ---------------------------------------------------------------------
// Fechas (YYYY-MM-DD, sin zona horaria)
// ---------------------------------------------------------------------

function parts(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return { y, m, d };
}

function iso(y: number, m: number, d: number) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function lastDayOfMonth(y: number, m: number) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Suma meses conservando el dia (31 ene + 1 mes = 28/29 feb). */
export function addMonths(date: string, months: number) {
  const { y, m, d } = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return iso(ny, nm, Math.min(d, lastDayOfMonth(ny, nm)));
}

export function daysBetween(from: string, to: string) {
  const a = parts(from);
  const b = parts(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

/** Fecha limite de un mes para una regla "dia X" (si el mes es mas corto, el ultimo dia). */
export function dueDateInMonth(y: number, m: number, day: number) {
  return iso(y, m, Math.min(day, lastDayOfMonth(y, m)));
}

export function monthKey(date: string) {
  return date.slice(0, 7);
}

export function monthLabel(key: string) {
  const { y, m } = parts(`${key}-01`);
  return `${MONTHS[m - 1]} ${y}`;
}

export function previousMonths(today: string, count: number) {
  const { y, m } = parts(today);
  return Array.from({ length: count }, (_, index) => {
    const total = y * 12 + (m - 1) - index;
    return iso(Math.floor(total / 12), (total % 12) + 1, 1).slice(0, 7);
  }).reverse();
}

function severityFor(days: number, notice: number): Severity {
  if (days < 0) return "VENCIDO";
  if (days <= notice) return "PROXIMO";
  return "AL_DIA";
}

function describeDays(days: number) {
  if (days < 0) return `vencido hace ${Math.abs(days)} dia(s)`;
  if (days === 0) return "vence hoy";
  if (days === 1) return "vence manana";
  return `faltan ${days} dias`;
}

export function formatDateEs(date: string | null) {
  if (!date) return "-";
  const { y, m, d } = parts(date);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

// ---------------------------------------------------------------------
// Calculo
// ---------------------------------------------------------------------

export interface AlertInput {
  today: string;
  vehicles: VehicleRow[];
  plans: PlanRule[];
  maintenances: MaintenanceRow[];
  documents: DocumentRow[];
  drivers?: DriverRow[];
  currentKm?: Record<string, number>;
  /** Seguridad social (solo administradores). */
  socialSecurity?: SocialSecurityInput | null;
}

function appliesTo(plan: PlanRule, vehicleId: string) {
  return plan.activo && (!plan.vehiculo_id || plan.vehiculo_id === vehicleId);
}

function sortByDateDesc<T extends { fecha: string; created_at?: string }>(rows: T[]) {
  return [...rows].sort((a, b) => `${b.fecha}${b.created_at ?? ""}`.localeCompare(`${a.fecha}${a.created_at ?? ""}`));
}

export function computeAlerts(input: AlertInput): Alert[] {
  const { today, plans, documents } = input;
  const vehicles = input.vehicles.filter((vehicle) => vehicle.estado === "ACTIVO");
  const alerts: Alert[] = [];
  const todayParts = parts(today);

  for (const vehicle of vehicles) {
    const history = sortByDateDesc(input.maintenances.filter((row) => row.vehiculo_id === vehicle.id));
    const km = input.currentKm?.[vehicle.id] ?? Math.max(0, ...history.map((row) => row.kilometraje_actual ?? 0));
    const base = { vehiculoId: vehicle.id, placa: vehicle.placa, conductorId: null };

    for (const plan of plans.filter((item) => appliesTo(item, vehicle.id))) {
      if (plan.frecuencia === "CADA_N_MESES" && plan.intervalo_meses) {
        const last = history.find((row) => row.tipo === plan.tipo_registro);
        if (!last) {
          alerts.push({
            ...base,
            key: `${plan.id}-${vehicle.id}`,
            categoria: plan.tipo_registro,
            severidad: "VENCIDO",
            titulo: plan.nombre,
            detalle: `No hay ${plan.tipo_registro === "PREVENTIVO" ? "mantenimiento preventivo" : "revision"} registrado. Frecuencia: cada ${plan.intervalo_meses} meses.`,
            fechaLimite: today,
            diasRestantes: 0,
            kmRestantes: null,
            responsable: plan.responsable,
            planId: plan.id,
            tipoRegistro: plan.tipo_registro,
            documentoTipo: null
          });
          continue;
        }
        const due = addMonths(last.fecha, plan.intervalo_meses);
        const days = daysBetween(today, due);
        let severity = severityFor(days, plan.dias_aviso);
        let kmLeft: number | null = null;
        if (plan.intervalo_km && last.kilometraje_actual !== null && km) {
          kmLeft = last.kilometraje_actual + plan.intervalo_km - km;
          const kmSeverity: Severity = kmLeft <= 0 ? "VENCIDO" : kmLeft <= KM_NOTICE ? "PROXIMO" : "AL_DIA";
          const rank = { VENCIDO: 2, PROXIMO: 1, AL_DIA: 0 };
          if (rank[kmSeverity] > rank[severity]) severity = kmSeverity;
        }
        alerts.push({
          ...base,
          key: `${plan.id}-${vehicle.id}`,
          categoria: plan.tipo_registro,
          severidad: severity,
          titulo: plan.nombre,
          detalle: `Ultimo: ${formatDateEs(last.fecha)}${last.kilometraje_actual ? ` (${last.kilometraje_actual.toLocaleString("es-CO")} km)` : ""}. Proximo: ${formatDateEs(due)}, ${describeDays(days)}${kmLeft !== null ? ` · ${kmLeft <= 0 ? `excedido ${Math.abs(kmLeft).toLocaleString("es-CO")} km` : `faltan ${kmLeft.toLocaleString("es-CO")} km`}` : ""}.`,
          fechaLimite: due,
          diasRestantes: days,
          kmRestantes: kmLeft,
          responsable: plan.responsable ?? last.responsable,
          planId: plan.id,
          tipoRegistro: plan.tipo_registro,
          documentoTipo: null
        });
      }

      if (plan.frecuencia === "DIA_DEL_MES" && plan.dia_mes) {
        const currentMonth = monthKey(today);
        const due = dueDateInMonth(todayParts.y, todayParts.m, plan.dia_mes);
        const thisMonth = history.find((row) => row.tipo === plan.tipo_registro && monthKey(row.fecha) === currentMonth);
        if (thisMonth) {
          const nextDue = (() => {
            const next = addMonths(`${currentMonth}-01`, 1);
            const { y, m } = parts(next);
            return dueDateInMonth(y, m, plan.dia_mes);
          })();
          const withFindings = thisMonth.resultado_revision === "CON_HALLAZGOS";
          alerts.push({
            ...base,
            key: `${plan.id}-${vehicle.id}`,
            categoria: withFindings ? "HALLAZGO" : plan.tipo_registro,
            severidad: withFindings ? "PROXIMO" : "AL_DIA",
            titulo: withFindings ? `${plan.nombre}: con hallazgos` : plan.nombre,
            detalle: withFindings
              ? `Revision del ${formatDateEs(thisMonth.fecha)} con hallazgos por corregir${thisMonth.responsable ? ` (responsable: ${thisMonth.responsable})` : ""}.`
              : `Cumplida el ${formatDateEs(thisMonth.fecha)}. Proxima: ${formatDateEs(nextDue)}.`,
            fechaLimite: withFindings ? thisMonth.fecha : nextDue,
            diasRestantes: daysBetween(today, withFindings ? thisMonth.fecha : nextDue),
            kmRestantes: null,
            responsable: thisMonth.responsable ?? plan.responsable,
            planId: plan.id,
            tipoRegistro: plan.tipo_registro,
            documentoTipo: null
          });
        } else {
          const days = daysBetween(today, due);
          alerts.push({
            ...base,
            key: `${plan.id}-${vehicle.id}`,
            categoria: plan.tipo_registro,
            severidad: severityFor(days, plan.dias_aviso),
            titulo: plan.nombre,
            detalle: `Revision de ${monthLabel(currentMonth)} sin registrar; fecha: ${formatDateEs(due)} (${describeDays(days)}).`,
            fechaLimite: due,
            diasRestantes: days,
            kmRestantes: null,
            responsable: plan.responsable,
            planId: plan.id,
            tipoRegistro: plan.tipo_registro,
            documentoTipo: null
          });
        }

        // Primeros 10 dias del mes: recordar si la revision del mes anterior quedo sin hacer.
        if (todayParts.d <= 10) {
          const prevMonth = monthKey(addMonths(`${currentMonth}-01`, -1));
          const done = history.some((row) => row.tipo === plan.tipo_registro && monthKey(row.fecha) === prevMonth);
          if (!done) {
            const { y, m } = parts(`${prevMonth}-01`);
            const prevDue = dueDateInMonth(y, m, plan.dia_mes);
            alerts.push({
              ...base,
              key: `${plan.id}-${vehicle.id}-prev`,
              categoria: plan.tipo_registro,
              severidad: "VENCIDO",
              titulo: `${plan.nombre}: ${monthLabel(prevMonth)} no realizada`,
              detalle: `No se registro la revision de ${monthLabel(prevMonth)} (fecha ${formatDateEs(prevDue)}). Si se hizo, registrala con esa fecha.`,
              fechaLimite: prevDue,
              diasRestantes: daysBetween(today, prevDue),
              kmRestantes: null,
              responsable: plan.responsable,
              planId: plan.id,
              tipoRegistro: plan.tipo_registro,
              documentoTipo: null
            });
          }
        }
      }
    }

    // Proxima fecha o kilometraje escrito en el ultimo registro de mantenimiento.
    const lastWithNext = history.find((row) => row.tipo !== "REVISION" && (row.proxima_fecha || row.proximo_kilometraje));
    const lastAny = history.find((row) => row.tipo !== "REVISION");
    if (lastWithNext && lastWithNext === lastAny) {
      const days = lastWithNext.proxima_fecha ? daysBetween(today, lastWithNext.proxima_fecha) : null;
      const kmLeft = lastWithNext.proximo_kilometraje && km ? lastWithNext.proximo_kilometraje - km : null;
      const byDate: Severity = days === null ? "AL_DIA" : severityFor(days, 7);
      const byKm: Severity = kmLeft === null ? "AL_DIA" : kmLeft <= 0 ? "VENCIDO" : kmLeft <= KM_NOTICE ? "PROXIMO" : "AL_DIA";
      const severity: Severity = byDate === "VENCIDO" || byKm === "VENCIDO" ? "VENCIDO" : byDate === "PROXIMO" || byKm === "PROXIMO" ? "PROXIMO" : "AL_DIA";
      alerts.push({
        ...base,
        key: `next-${lastWithNext.id}`,
        categoria: "PROGRAMADO",
        severidad: severity,
        titulo: `Proximo mantenimiento indicado: ${lastWithNext.asunto}`,
        detalle: [
          lastWithNext.proxima_fecha ? `Fecha ${formatDateEs(lastWithNext.proxima_fecha)} (${describeDays(days ?? 0)})` : "",
          lastWithNext.proximo_kilometraje
            ? `a los ${lastWithNext.proximo_kilometraje.toLocaleString("es-CO")} km${kmLeft !== null ? ` (${kmLeft <= 0 ? `excedido ${Math.abs(kmLeft).toLocaleString("es-CO")} km` : `faltan ${kmLeft.toLocaleString("es-CO")} km`})` : ""}`
            : ""
        ]
          .filter(Boolean)
          .join(" · "),
        fechaLimite: lastWithNext.proxima_fecha,
        diasRestantes: days,
        kmRestantes: kmLeft,
        responsable: lastWithNext.responsable,
        planId: null,
        tipoRegistro: "PREVENTIVO",
        documentoTipo: null
      });
    }

    // Documentos
    const vehicleDocs = documents.filter((doc) => doc.vehiculo_id === vehicle.id);
    const types = new Set([...REQUIRED_DOCUMENTS, ...vehicleDocs.map((doc) => doc.tipo)]);
    for (const type of types) {
      const latest = vehicleDocs
        .filter((doc) => doc.tipo === type)
        .sort((a, b) => b.fecha_vencimiento.localeCompare(a.fecha_vencimiento))[0];
      const label = DOCUMENT_LABEL[type] ?? type;
      if (!latest) {
        alerts.push({
          ...base,
          key: `doc-${type}-${vehicle.id}`,
          categoria: "DOCUMENTO",
          severidad: "PROXIMO",
          titulo: `${label} sin registrar`,
          detalle: `Registra la fecha de vencimiento (${label}) para que el sistema avise antes de que venza.`,
          fechaLimite: null,
          diasRestantes: null,
          kmRestantes: null,
          responsable: null,
          planId: null,
          tipoRegistro: null,
          documentoTipo: type
        });
        continue;
      }
      const days = daysBetween(today, latest.fecha_vencimiento);
      alerts.push({
        ...base,
        key: `doc-${type}-${vehicle.id}`,
        categoria: "DOCUMENTO",
        severidad: severityFor(days, DOCUMENT_NOTICE_DAYS),
        titulo: label,
        detalle: `${latest.entidad ? `${latest.entidad} · ` : ""}${latest.numero ? `N. ${latest.numero} · ` : ""}vence ${formatDateEs(latest.fecha_vencimiento)} (${describeDays(days)}).`,
        fechaLimite: latest.fecha_vencimiento,
        diasRestantes: days,
        kmRestantes: null,
        responsable: latest.responsable,
        planId: null,
        tipoRegistro: null,
        documentoTipo: type
      });
    }
  }

  for (const driver of (input.drivers ?? []).filter((row) => row.estado === "ACTIVO")) {
    if (!driver.vigencia_licencia) continue;
    const days = daysBetween(today, driver.vigencia_licencia);
    alerts.push({
      key: `lic-${driver.id}`,
      categoria: "LICENCIA",
      severidad: severityFor(days, LICENSE_NOTICE_DAYS),
      vehiculoId: null,
      placa: "",
      titulo: `Licencia de ${driver.nombre_completo}`,
      detalle: `Vence ${formatDateEs(driver.vigencia_licencia)} (${describeDays(days)}).`,
      fechaLimite: driver.vigencia_licencia,
      diasRestantes: days,
      kmRestantes: null,
      responsable: null,
      planId: null,
      tipoRegistro: null,
      documentoTipo: null,
      conductorId: driver.id
    });
  }

  if (input.socialSecurity) alerts.push(...socialSecurityAlerts(input.socialSecurity));

  const rank = { VENCIDO: 0, PROXIMO: 1, AL_DIA: 2 };
  return alerts.sort(
    (a, b) =>
      rank[a.severidad] - rank[b.severidad] ||
      (a.diasRestantes ?? 9999) - (b.diasRestantes ?? 9999) ||
      a.placa.localeCompare(b.placa)
  );
}

export type MonthCell = { estado: "CUMPLIDA" | "CON_HALLAZGOS" | "NO_REALIZADA" | "PENDIENTE" | "SIN_DATO"; fecha?: string; responsable?: string | null };

/** Matriz de cumplimiento de una regla mensual: vehiculo x ultimos N meses. */
export function monthlyCompliance(input: AlertInput, plan: PlanRule, months = 6) {
  const keys = previousMonths(input.today, months);
  const todayParts = parts(input.today);
  const vehicles = input.vehicles.filter((vehicle) => vehicle.estado === "ACTIVO" && appliesTo(plan, vehicle.id));
  let due = 0;
  let done = 0;
  const planStart = plan.created_at ? monthKey(plan.created_at) : null;
  const rows = vehicles.map((vehicle) => {
    const cells: Record<string, MonthCell> = {};
    // No se cuentan como incumplidos los meses anteriores al primer registro o a la creacion de la regla.
    const firstRecord = input.maintenances
      .filter((row) => row.vehiculo_id === vehicle.id && row.tipo === plan.tipo_registro)
      .map((row) => monthKey(row.fecha))
      .sort()[0];
    const start = [firstRecord, planStart].filter(Boolean).sort()[0] ?? monthKey(input.today);
    for (const key of keys) {
      if (key < start) {
        cells[key] = { estado: "SIN_DATO" };
        continue;
      }
      const record = input.maintenances.find(
        (row) => row.vehiculo_id === vehicle.id && row.tipo === plan.tipo_registro && monthKey(row.fecha) === key
      );
      const { y, m } = parts(`${key}-01`);
      const dueDate = dueDateInMonth(y, m, plan.dia_mes ?? 28);
      if (record) {
        cells[key] = { estado: record.resultado_revision === "CON_HALLAZGOS" ? "CON_HALLAZGOS" : "CUMPLIDA", fecha: record.fecha, responsable: record.responsable };
        due += 1;
        done += 1;
      } else if (key === `${todayParts.y}-${String(todayParts.m).padStart(2, "0")}` && input.today <= dueDate) {
        cells[key] = { estado: "PENDIENTE" };
      } else {
        cells[key] = { estado: "NO_REALIZADA" };
        due += 1;
      }
    }
    return { vehicle, cells };
  });
  return { months: keys, rows, porcentaje: due ? Math.round((done / due) * 100) : 100 };
}

export function summarizeAlerts(alerts: Alert[]) {
  const vencidas = alerts.filter((alert) => alert.severidad === "VENCIDO").length;
  const proximas = alerts.filter((alert) => alert.severidad === "PROXIMO").length;
  return { vencidas, proximas, total: vencidas + proximas };
}
