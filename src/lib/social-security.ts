// Seguridad social (PILA): calculo estimado, fechas limite, estado por periodo y
// lectura del PDF "Planilla Resumen" de Aportes en Linea. Funciones puras.

import type { Alert } from "./maintenance-alerts";

export interface SsConfig {
  razon_social: string;
  nit: string;
  dv: string;
  direccion: string | null;
  ciudad: string;
  telefono: string | null;
  representante_legal: string | null;
  cedula_representante: string | null;
  cargo_firmante: string;
  arl: string;
  tipo_planilla: string;
  seguimiento_desde: string;
  dias_aviso: number;
  nota_certificado: string | null;
}

export interface SsYearParams {
  anio: number;
  smmlv: number;
  tarifa_pension: number;
  tarifa_salud: number;
  tarifa_ccf: number;
  notas: string | null;
}

export interface SsWorker {
  id: string;
  tipo_documento: string;
  documento: string;
  apellidos: string;
  nombres: string;
  vinculacion: "FIJO" | "OCASIONAL";
  cargo: string | null;
  conductor_id: string | null;
  telefono: string | null;
  correo: string | null;
  tipo_cotizante: string | null;
  eps: string | null;
  eps_codigo: string | null;
  afp: string | null;
  afp_codigo: string | null;
  cotiza_pension: boolean;
  cotiza_ccf: boolean;
  clase_riesgo: number;
  tarifa_arl: number;
  ibc_mensual: number | null;
  dias_habituales: number;
  fecha_ingreso: string | null;
  fecha_retiro: string | null;
  activo: boolean;
  notas: string | null;
  /** Calculado: el conductor vinculado esta inactivo en Flota. */
  inactivoEnFlota?: boolean;
  /** Valor guardado de "activo" antes de aplicar el estado de Flota. */
  activoRegistro?: boolean;
}

export interface SsPlanilla {
  id: string;
  periodo: string;
  periodo_pension: string | null;
  numero_planilla: string;
  clave_pago: string | null;
  tipo_planilla: string;
  fecha_limite: string | null;
  fecha_pago: string;
  banco: string | null;
  dias_mora: number;
  cotizantes: number;
  total_pension: number;
  total_salud: number;
  total_arl: number;
  total_ccf: number;
  total_parafiscales: number;
  intereses_mora: number;
  valor_total: number;
  pdf_path: string | null;
  origen: "PDF" | "MANUAL";
  observaciones: string | null;
  gasto_id: string | null;
  created_at?: string;
}

export interface SsPlanillaDetail {
  id?: string;
  planilla_id?: string;
  cotizante_id: string | null;
  tipo_documento: string;
  documento: string;
  nombre: string;
  novedades: string | null;
  afp_codigo: string | null;
  eps_codigo: string | null;
  arl_codigo: string | null;
  dias: number;
  ibc: number;
  aporte_pension: number;
  aporte_salud: number;
  aporte_arl: number;
  aporte_ccf: number;
  total: number;
}

export const SS_CONFIG_COLUMNS =
  "razon_social, nit, dv, direccion, ciudad, telefono, representante_legal, cedula_representante, cargo_firmante, arl, tipo_planilla, seguimiento_desde, dias_aviso, nota_certificado";
export const SS_PARAM_COLUMNS = "anio, smmlv, tarifa_pension, tarifa_salud, tarifa_ccf, notas";
export const SS_WORKER_COLUMNS =
  "id, tipo_documento, documento, apellidos, nombres, vinculacion, cargo, conductor_id, telefono, correo, tipo_cotizante, eps, eps_codigo, afp, afp_codigo, cotiza_pension, cotiza_ccf, clase_riesgo, tarifa_arl, ibc_mensual, dias_habituales, fecha_ingreso, fecha_retiro, activo, notas";
export const SS_PLANILLA_COLUMNS =
  "id, periodo, periodo_pension, numero_planilla, clave_pago, tipo_planilla, fecha_limite, fecha_pago, banco, dias_mora, cotizantes, total_pension, total_salud, total_arl, total_ccf, total_parafiscales, intereses_mora, valor_total, pdf_path, origen, observaciones, gasto_id, created_at";
export const SS_DETAIL_COLUMNS =
  "id, planilla_id, cotizante_id, tipo_documento, documento, nombre, novedades, afp_codigo, eps_codigo, arl_codigo, dias, ibc, aporte_pension, aporte_salud, aporte_arl, aporte_ccf, total";

export const DEFAULT_CONFIG: SsConfig = {
  razon_social: "ARENAS TRANSPORTE Y TURISMO S.A.S.",
  nit: "901788126",
  dv: "1",
  direccion: "Calle 63 # 27-46",
  ciudad: "Barranquilla",
  telefono: "3015437915",
  representante_legal: null,
  cedula_representante: null,
  cargo_firmante: "Representante Legal",
  arl: "ARL SURA",
  tipo_planilla: "Y",
  seguimiento_desde: "2026-01",
  dias_aviso: 10,
  nota_certificado: "La empresa se encuentra exonerada de aportes a SENA e ICBF, segun consta en las planillas de pago."
};

/** Tarifas ARL por clase de riesgo (Decreto 1772 de 1994, tarifa minima de cada clase). */
export const ARL_RATES: Record<number, number> = { 1: 0.00522, 2: 0.01044, 3: 0.02436, 4: 0.0435, 5: 0.0696 };

/** Nombres de administradoras que vienen por codigo en la planilla. */
export const ADMIN_NAMES: Record<string, string> = {
  "230201": "PROTECCION",
  "231001": "COLFONDOS",
  "230301": "PORVENIR",
  "230901": "SKANDIA",
  "25-14": "COLPENSIONES",
  EPS001: "ALIANSALUD EPS (ANTES COLMEDICA)",
  EPS002: "SALUD TOTAL",
  EPS005: "SANITAS",
  EPS008: "COMPENSAR",
  EPS010: "EPS SURA (ANTES SUSALUD)",
  EPS012: "COMFENALCO VALLE",
  EPS017: "FAMISANAR",
  EPS018: "S.O.S. SERVICIO OCCIDENTAL DE SALUD S.A.",
  EPS037: "NUEVA E.P.S.",
  EPS042: "COOSALUD EPS",
  EPS048: "MUTUAL SER",
  CCFC55: "CAJACOPI ATLANTICO",
  "14-11": "ARL SURA",
  "14-23": "POSITIVA",
  "14-25": "AXA COLPATRIA",
  "14-29": "LA EQUIDAD",
  "14-8": "SEGUROS BOLIVAR"
};

// ---------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------

const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

export function periodKey(date: string) {
  return date.slice(0, 7);
}

export function addPeriods(period: string, delta: number) {
  const [y, m] = period.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export function periodRange(from: string, to: string) {
  const out: string[] = [];
  let current = from;
  let guard = 0;
  while (current <= to && guard++ < 240) {
    out.push(current);
    current = addPeriods(current, 1);
  }
  return out;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function periodLabel(period: string, short = false) {
  const [y, m] = period.split("-").map(Number);
  const name = MONTHS[m - 1] ?? period;
  return short ? `${name.slice(0, 3)} ${y}` : `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
}

export function periodDays(period: string) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function easterSunday(year: number) {
  // Algoritmo de Meeus/Jones/Butcher.
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

function nextMonday(date: Date) {
  const result = new Date(date);
  const weekday = result.getUTCDay();
  if (weekday !== 1) result.setUTCDate(result.getUTCDate() + ((8 - weekday) % 7));
  return result;
}

function shift(date: Date, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

const holidayCache = new Map<number, Set<string>>();

/** Festivos de Colombia (Ley 51 de 1983, ley Emiliani). */
export function colombianHolidays(year: number) {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const days: Date[] = [
    utc(year, 1, 1),
    utc(year, 5, 1),
    utc(year, 7, 20),
    utc(year, 8, 7),
    utc(year, 12, 8),
    utc(year, 12, 25),
    shift(easter, -3), // jueves santo
    shift(easter, -2), // viernes santo
    nextMonday(utc(year, 1, 6)),
    nextMonday(utc(year, 3, 19)),
    nextMonday(utc(year, 6, 29)),
    nextMonday(utc(year, 8, 15)),
    nextMonday(utc(year, 10, 12)),
    nextMonday(utc(year, 11, 1)),
    nextMonday(utc(year, 11, 11)),
    shift(easter, 43), // ascension
    shift(easter, 64), // corpus christi
    shift(easter, 71) // sagrado corazon
  ];
  const set = new Set(days.map(iso));
  holidayCache.set(year, set);
  return set;
}

export function isBusinessDay(date: Date) {
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return !colombianHolidays(date.getUTCFullYear()).has(iso(date));
}

/** n-esimo dia habil del mes (1 = primero). */
export function nthBusinessDay(year: number, month: number, n: number) {
  let count = 0;
  for (let day = 1; day <= 31; day += 1) {
    const date = utc(year, month, day);
    if (date.getUTCMonth() !== month - 1) break;
    if (isBusinessDay(date)) {
      count += 1;
      if (count === n) return iso(date);
    }
  }
  return iso(utc(year, month, 28));
}

/** Dia habil de pago segun los dos ultimos digitos del NIT (Decreto 780 de 2016, art. 3.2.2.1). */
export function businessDayForNit(nit: string) {
  const digits = nit.replace(/\D/g, "");
  const last = Number(digits.slice(-2) || "0");
  const table: Array<[number, number]> = [
    [7, 2], [14, 3], [21, 4], [28, 5], [35, 6], [42, 7], [49, 8], [56, 9],
    [63, 10], [69, 11], [75, 12], [81, 13], [87, 14], [93, 15], [99, 16]
  ];
  return table.find(([max]) => last <= max)?.[1] ?? 16;
}

/** Fecha limite del periodo: dia habil segun NIT del mes siguiente al periodo. */
export function dueDateForPeriod(period: string, nit: string) {
  const next = addPeriods(period, 1);
  const [y, m] = next.split("-").map(Number);
  return nthBusinessDay(y, m, businessDayForNit(nit));
}

export function daysUntil(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

// ---------------------------------------------------------------------
// Calculo
// ---------------------------------------------------------------------

/** Los aportes se aproximan al multiplo de 100 superior (Decreto 1990 de 2016). */
export const roundUp100 = (value: number) => (value <= 0 ? 0 : Math.ceil(Math.round(value * 100) / 100 / 100) * 100);

export interface WorkerEstimate {
  cotizanteId: string;
  nombre: string;
  documento: string;
  vinculacion: "FIJO" | "OCASIONAL";
  dias: number;
  ibc: number;
  pension: number;
  salud: number;
  arl: number;
  ccf: number;
  total: number;
}

export function paramsForPeriod(period: string, params: SsYearParams[]) {
  const year = Number(period.slice(0, 4));
  const sorted = [...params].sort((a, b) => b.anio - a.anio);
  return sorted.find((row) => row.anio === year) ?? sorted.find((row) => row.anio < year) ?? sorted[0] ?? null;
}

export function workerActiveIn(worker: SsWorker, period: string) {
  if (!worker.activo && !worker.fecha_retiro) return false;
  const start = `${period}-01`;
  const end = `${period}-${String(periodDays(period)).padStart(2, "0")}`;
  if (worker.fecha_ingreso && worker.fecha_ingreso > end) return false;
  if (worker.fecha_retiro && worker.fecha_retiro < start) return false;
  return true;
}

/**
 * Dias en que el trabajador estuvo activo dentro del periodo (mes PILA de 30 dias).
 * Ingreso a mitad de mes: desde el dia de ingreso. Retiro: hasta el dia de retiro.
 */
export function activeDaysInPeriod(worker: SsWorker, period: string) {
  if (!workerActiveIn(worker, period)) return 0;
  let from = 1;
  let to = 30;
  if (worker.fecha_ingreso && worker.fecha_ingreso.slice(0, 7) === period) from = Number(worker.fecha_ingreso.slice(8, 10));
  if (worker.fecha_retiro && worker.fecha_retiro.slice(0, 7) === period) to = Math.min(30, Number(worker.fecha_retiro.slice(8, 10)));
  return Math.max(0, Math.min(30, to - from + 1));
}

export function estimateWorker(worker: SsWorker, dias: number, params: SsYearParams): WorkerEstimate {
  const days = Math.max(0, Math.min(30, Math.round(dias)));
  const base = Math.max(Number(worker.ibc_mensual ?? 0), params.smmlv);
  const ibc = days ? Math.ceil((base * days) / 30) : 0;
  const pension = worker.cotiza_pension ? roundUp100(ibc * params.tarifa_pension) : 0;
  const salud = roundUp100(ibc * params.tarifa_salud);
  const arl = roundUp100(ibc * Number(worker.tarifa_arl || ARL_RATES[worker.clase_riesgo] || 0));
  const ccf = worker.cotiza_ccf ? roundUp100(ibc * (params.tarifa_ccf || 0.04)) : 0;
  return {
    cotizanteId: worker.id,
    nombre: `${worker.nombres} ${worker.apellidos}`.trim(),
    documento: worker.documento,
    vinculacion: worker.vinculacion,
    dias: days,
    ibc,
    pension,
    salud,
    arl,
    ccf,
    total: pension + salud + arl + ccf
  };
}

export interface PeriodDaysRow {
  periodo: string;
  cotizante_id: string;
  dias: number;
}

export function estimatePeriod(period: string, workers: SsWorker[], params: SsYearParams[], dayRows: PeriodDaysRow[]) {
  const rowParams = paramsForPeriod(period, params);
  if (!rowParams) return { rows: [] as WorkerEstimate[], total: 0, params: null };
  const rows = workers
    .filter((worker) => workerActiveIn(worker, period))
    .map((worker) => {
      const custom = dayRows.find((row) => row.periodo === period && row.cotizante_id === worker.id);
      // Solo cuentan los dias en que el empleado estuvo activo en el mes.
      const requested = custom ? custom.dias : worker.dias_habituales;
      return estimateWorker(worker, Math.min(requested, activeDaysInPeriod(worker, period)), rowParams);
    })
    .filter((row) => row.dias > 0);
  return { rows, total: rows.reduce((sum, row) => sum + row.total, 0), params: rowParams };
}

// ---------------------------------------------------------------------
// Estado por periodo y alertas
// ---------------------------------------------------------------------

export type PeriodState = "PAGADO" | "PAGADO_TARDE" | "VENCIDO" | "PROXIMO" | "PENDIENTE" | "SIN_TRABAJADORES";

export interface PeriodStatus {
  periodo: string;
  fechaLimite: string;
  diasRestantes: number;
  estado: PeriodState;
  planillas: SsPlanilla[];
  pagado: number;
  estimado: number;
  trabajadores: number;
  conPdf: boolean;
}

export interface SsDriverRef {
  id: string;
  documento: string | null;
  nombre_completo: string;
  estado: string;
}

export interface SocialSecurityInput {
  today: string;
  /** Conductores de Flota (para vincular por cedula y detectar activos sin afiliacion). */
  drivers?: SsDriverRef[];
  config: SsConfig;
  params: SsYearParams[];
  workers: SsWorker[];
  planillas: SsPlanilla[];
  dayRows: PeriodDaysRow[];
}

export function periodStatuses(input: SocialSecurityInput): PeriodStatus[] {
  const { today, config } = input;
  const current = periodKey(today);
  const firstPaid = input.planillas.map((row) => row.periodo).sort()[0];
  const from = [config.seguimiento_desde, firstPaid].filter(Boolean).sort()[0] ?? current;
  return periodRange(from, current)
    .map((period) => {
      const planillas = input.planillas.filter((row) => row.periodo === period);
      const fechaLimite = dueDateForPeriod(period, config.nit);
      const diasRestantes = daysUntil(today, fechaLimite);
      const estimate = estimatePeriod(period, input.workers, input.params, input.dayRows);
      const pagado = planillas.reduce((sum, row) => sum + Number(row.valor_total || 0), 0);
      let estado: PeriodState;
      if (planillas.length) {
        const lastPayment = planillas.map((row) => row.fecha_pago).sort().reverse()[0];
        estado = lastPayment > fechaLimite || planillas.some((row) => row.dias_mora > 0) ? "PAGADO_TARDE" : "PAGADO";
      } else if (period < config.seguimiento_desde) {
        estado = "SIN_TRABAJADORES";
      } else if (!estimate.rows.length) {
        estado = "SIN_TRABAJADORES";
      } else if (diasRestantes < 0) {
        estado = "VENCIDO";
      } else if (diasRestantes <= config.dias_aviso || period === current) {
        estado = diasRestantes <= config.dias_aviso ? "PROXIMO" : "PENDIENTE";
      } else {
        estado = "PENDIENTE";
      }
      return {
        periodo: period,
        fechaLimite,
        diasRestantes,
        estado,
        planillas,
        pagado,
        estimado: estimate.total,
        trabajadores: planillas.length ? Math.max(...planillas.map((row) => row.cotizantes)) : estimate.rows.length,
        conPdf: planillas.length > 0 && planillas.every((row) => Boolean(row.pdf_path))
      };
    })
    .reverse();
}

const money = (value: number) => `$${Math.round(value).toLocaleString("es-CO")}`;

export function socialSecurityAlerts(input: SocialSecurityInput): Alert[] {
  const alerts: Alert[] = [];
  for (const status of periodStatuses(input)) {
    if (status.estado !== "VENCIDO" && status.estado !== "PROXIMO") {
      if ((status.estado === "PAGADO" || status.estado === "PAGADO_TARDE") && !status.conPdf && status.periodo >= input.config.seguimiento_desde) {
        alerts.push({
          key: `ss-pdf-${status.periodo}`,
          categoria: "SEGURIDAD_SOCIAL",
          severidad: "PROXIMO",
          vehiculoId: null,
          placa: "",
          titulo: `Falta el PDF de la planilla de ${periodLabel(status.periodo)}`,
          detalle: "El pago esta registrado pero sin el soporte PDF. Cargalo para poder enviarlo a los clientes.",
          fechaLimite: null,
          diasRestantes: null,
          kmRestantes: null,
          responsable: null,
          planId: null,
          tipoRegistro: null,
          documentoTipo: null,
          conductorId: null
        });
      }
      continue;
    }
    alerts.push({
      key: `ss-${status.periodo}`,
      categoria: "SEGURIDAD_SOCIAL",
      severidad: status.estado === "VENCIDO" ? "VENCIDO" : "PROXIMO",
      vehiculoId: null,
      placa: "",
      titulo: `Seguridad social ${periodLabel(status.periodo)}`,
      detalle: `Pago PILA pendiente (${status.trabajadores} trabajador(es)). Estimado ${money(status.estimado)}. Fecha limite ${status.fechaLimite}${
        status.estado === "VENCIDO" ? " — se causan intereses de mora" : ""
      }.`,
      fechaLimite: status.fechaLimite,
      diasRestantes: status.diasRestantes,
      kmRestantes: null,
      responsable: null,
      planId: null,
      tipoRegistro: null,
      documentoTipo: null,
      conductorId: null
    });
  }
  return alerts;
}

/** Periodos que soportan una certificacion: los ultimos N periodos ya exigibles. */
export function certificationPeriods(input: SocialSecurityInput, months = 6) {
  const statuses = periodStatuses(input);
  const exigibles = statuses.filter((row) => row.diasRestantes < 0 || row.planillas.length);
  return exigibles.slice(0, months);
}

// ---------------------------------------------------------------------
// Lectura de la "Planilla Resumen" de Aportes en Linea
// ---------------------------------------------------------------------

export interface ParsedPlanilla {
  nit: string | null;
  razonSocial: string | null;
  periodoPension: string | null;
  periodo: string | null;
  clavePago: string | null;
  numeroPlanilla: string | null;
  tipoPlanilla: string | null;
  fechaLimite: string | null;
  fechaPago: string | null;
  banco: string | null;
  diasMora: number;
  valorTotal: number;
  totalPension: number;
  totalSalud: number;
  totalArl: number;
  totalCcf: number;
  totalParafiscales: number;
  interesesMora: number;
  detalle: Array<Omit<SsPlanillaDetail, "cotizante_id"> & { apellidos: string; nombres: string }>;
  advertencias: string[];
}

const toNumber = (value: string | undefined) => Number(String(value ?? "").replace(/[$,\s]/g, "")) || 0;
const toDate = (value: string | undefined) => (value && /^\d{4}\/\d{2}\/\d{2}$/.test(value) ? value.replace(/\//g, "-") : null);

/**
 * Recibe las lineas del PDF (celdas separadas por " | ", en orden de lectura)
 * y devuelve los datos de la planilla. Tolerante: lo que no encuentre queda vacio.
 */
export function parsePlanillaLines(lines: string[]): ParsedPlanilla {
  const result: ParsedPlanilla = {
    nit: null,
    razonSocial: null,
    periodoPension: null,
    periodo: null,
    clavePago: null,
    numeroPlanilla: null,
    tipoPlanilla: null,
    fechaLimite: null,
    fechaPago: null,
    banco: null,
    diasMora: 0,
    valorTotal: 0,
    totalPension: 0,
    totalSalud: 0,
    totalArl: 0,
    totalCcf: 0,
    totalParafiscales: 0,
    interesesMora: 0,
    detalle: [],
    advertencias: []
  };
  const cells = lines.map((line) => line.split("|").map((cell) => cell.trim()).filter(Boolean));

  // Aportante: "NIT 901788126 | 1 | RAZON SOCIAL ... | B - ..."
  for (let index = 0; index < cells.length; index += 1) {
    const row = cells[index];
    const nitMatch = row[0]?.match(/^NIT\s*([\d.]+)/i);
    if (nitMatch && !result.nit) {
      result.nit = nitMatch[1].replace(/\D/g, "");
      const continuation = cells[index + 1]?.length === 1 && !/DATOS/i.test(cells[index + 1][0]) ? ` ${cells[index + 1][0]}` : "";
      result.razonSocial = row[2] ? `${row[2]}${continuation}`.trim() : null;
    }
  }

  // Liquidacion: "2026-01 | 2026-01 | clave | planilla | Y | 2026/02/06 | 2026/01/06 | BANCO | 0 | $983,200"
  const liquidation = cells.find((row) => /^\d{4}-\d{2}$/.test(row[0] ?? "") && /^\d{4}-\d{2}$/.test(row[1] ?? ""));
  if (liquidation) {
    result.periodoPension = liquidation[0];
    result.periodo = liquidation[1];
    result.clavePago = liquidation[2] ?? null;
    result.numeroPlanilla = liquidation[3] ?? null;
    result.tipoPlanilla = liquidation[4] ?? null;
    result.fechaLimite = toDate(liquidation[5]);
    result.fechaPago = toDate(liquidation[6]);
    result.banco = liquidation[7] ?? null;
    result.diasMora = toNumber(liquidation[8]);
    result.valorTotal = toNumber(liquidation[9]);
  } else {
    result.advertencias.push("No se encontraron los datos generales de la liquidacion (periodo, planilla, fechas).");
  }

  // Detalle por cotizante: "1 | CC | 1095790211 | APELLIDOS | [marcas de novedad] | codigoAFP | dias | IBC | aporte | ..."
  for (let index = 0; index < cells.length; index += 1) {
    const row = cells[index];
    if (!/^\d+$/.test(row[0] ?? "") || !/^(CC|CE|TI|PA|PT|PE|NU|CD|SC)$/.test(row[1] ?? "") || !/^\d{4,}$/.test(row[2] ?? "")) continue;
    const apellidos = row[3] ?? "";
    let cursor = 4;
    const marks: string[] = [];
    while (cursor < row.length && /^[XT]$/.test(row[cursor])) {
      marks.push(row[cursor]);
      cursor += 1;
    }
    const rest = row.slice(cursor);
    // Pension: codigo|dias|ibc|aporte  o  0|$0|$0 (sin pension)
    let pension = { codigo: null as string | null, dias: 0, ibc: 0, aporte: 0 };
    if (rest[0] && /^[\d-]{5,}$/.test(rest[0]) && rest[0] !== "0") {
      pension = { codigo: rest[0], dias: toNumber(rest[1]), ibc: toNumber(rest[2]), aporte: toNumber(rest[3]) };
      rest.splice(0, 4);
    } else {
      rest.splice(0, 3);
    }
    const salud = { codigo: rest[0] ?? null, dias: toNumber(rest[1]), ibc: toNumber(rest[2]), aporte: toNumber(rest[3]) };
    rest.splice(0, 4);
    // CCF: codigo(0)|dias? ... en la planilla viene "0 | $0 | $0" cuando no aporta
    let ccf = 0;
    if (rest[0] === "0") {
      ccf = toNumber(rest[2]);
      rest.splice(0, 3);
    } else {
      ccf = toNumber(rest[3]);
      rest.splice(0, 4);
    }
    const riesgos = { codigo: rest[0] ?? null, dias: toNumber(rest[1]), ibc: toNumber(rest[2]), aporte: toNumber(rest[3]) };
    const total = toNumber(row[row.length - 1]);
    const nombres = cells[index + 1] && cells[index + 1].length === 1 && !/^\d/.test(cells[index + 1][0]) ? cells[index + 1][0] : "";
    // Marcas: "X" en la primera columna de novedades (ING) indica ingreso del trabajador.
    const novedades = marks[0] === "X" ? "ING" : null;
    result.detalle.push({
      tipo_documento: row[1],
      documento: row[2],
      apellidos,
      nombres,
      nombre: `${nombres} ${apellidos}`.trim(),
      novedades,
      afp_codigo: pension.codigo,
      eps_codigo: salud.codigo,
      arl_codigo: riesgos.codigo,
      dias: Math.max(pension.dias, salud.dias, riesgos.dias),
      ibc: Math.max(pension.ibc, salud.ibc, riesgos.ibc),
      aporte_pension: pension.aporte,
      aporte_salud: salud.aporte,
      aporte_arl: riesgos.aporte,
      aporte_ccf: ccf,
      total: total || pension.aporte + salud.aporte + riesgos.aporte + ccf
    });
  }

  const totalRow = cells.find((row) => /^Total$/i.test(row[0] ?? "") && /Afiliados/i.test(row[1] ?? ""));
  if (totalRow) {
    const amounts = totalRow.slice(2).map(toNumber);
    // IBC pension, aporte pension, IBC salud, aporte salud, ccf ibc, ccf aporte, IBC riesgos, aporte riesgos, ibc paraf, aporte paraf, total
    result.totalPension = amounts[1] ?? 0;
    result.totalSalud = amounts[3] ?? 0;
    result.totalCcf = amounts[5] ?? 0;
    result.totalArl = amounts[7] ?? 0;
    result.totalParafiscales = amounts[9] ?? 0;
  } else {
    result.totalPension = result.detalle.reduce((sum, row) => sum + row.aporte_pension, 0);
    result.totalSalud = result.detalle.reduce((sum, row) => sum + row.aporte_salud, 0);
    result.totalArl = result.detalle.reduce((sum, row) => sum + row.aporte_arl, 0);
    result.totalCcf = result.detalle.reduce((sum, row) => sum + row.aporte_ccf, 0);
  }

  const moraRow = cells.find((row) => /^TOTAL$/.test(row[0] ?? "") && row.length >= 5);
  if (moraRow) result.interesesMora = toNumber(moraRow[3]);

  if (!result.detalle.length) result.advertencias.push("No se encontro el detalle de trabajadores; podras escribirlo a mano.");
  const sum = result.detalle.reduce((acc, row) => acc + row.total, 0);
  if (result.detalle.length && result.valorTotal && Math.abs(sum - result.valorTotal) > 100) {
    result.advertencias.push(`La suma por trabajador (${money(sum)}) no coincide con el valor pagado (${money(result.valorTotal)}). Revisa antes de guardar.`);
  }
  return result;
}

/** Agrupa los fragmentos de texto de pdf.js en lineas (misma altura) con celdas separadas por " | ". */
export function groupPdfItems(items: Array<{ str: string; x: number; y: number }>) {
  const rows: Array<{ y: number; items: Array<{ str: string; x: number }> }> = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
    if (row) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((row) =>
      row.items
        .sort((a, b) => a.x - b.x)
        .map((item) => item.str.trim())
        .join(" | ")
    );
}

/**
 * Aplica el estado de Flota: un trabajador vinculado a un conductor inactivo deja de
 * contar en el estimado; los trabajadores sin vinculo se enlazan por cedula.
 */
export function applyDriverStatus(workers: SsWorker[], drivers: SsDriverRef[]) {
  return workers.map((worker) => {
    const driver =
      drivers.find((item) => item.id === worker.conductor_id) ??
      (!worker.conductor_id ? drivers.find((item) => item.documento && item.documento.replace(/\D/g, "") === worker.documento) : undefined);
    if (!driver) return worker;
    const activeInFleet = driver.estado === "ACTIVO";
    return { ...worker, conductor_id: worker.conductor_id ?? driver.id, activo: worker.activo && activeInFleet, activoRegistro: worker.activo, inactivoEnFlota: !activeInFleet } as SsWorker;
  });
}

/** Conductores activos en Flota que no tienen registro de seguridad social. */
export function activeDriversWithoutSocialSecurity(workers: SsWorker[], drivers: SsDriverRef[]) {
  return drivers.filter(
    (driver) =>
      driver.estado === "ACTIVO" &&
      !workers.some((worker) => worker.conductor_id === driver.id || (driver.documento && worker.documento === driver.documento.replace(/\D/g, "")))
  );
}
