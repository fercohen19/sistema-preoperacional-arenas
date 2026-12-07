"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { loadSocialSecurityInput, refreshAlertSummary } from "@/lib/maintenance-data";
import {
  ADMIN_NAMES,
  ARL_RATES,
  activeDriversWithoutSocialSecurity,
  addPeriods,
  businessDayForNit,
  certificationPeriods,
  daysUntil,
  dueDateForPeriod,
  estimatePeriod,
  estimateWorker,
  paramsForPeriod,
  periodDays,
  periodLabel,
  periodStatuses,
  SS_DETAIL_COLUMNS,
  type ParsedPlanilla,
  type PeriodState,
  type PeriodStatus,
  type SocialSecurityInput,
  type SsConfig,
  type SsPlanilla,
  type SsPlanillaDetail,
  type SsWorker,
  type SsYearParams
} from "@/lib/social-security";
import { formatCOP, friendlyDbError, moneyInput, parseMoney, todayBogota } from "@/lib/services";
import { supabase } from "@/lib/supabase";

type Tab = "resumen" | "planillas" | "trabajadores" | "certificados";
type Message = { tone: "ok" | "warn" | "danger"; text: string } | null;

const BUCKET = "seguridad-social";

const STATE_LABEL: Record<PeriodState, [string, string]> = {
  PAGADO: ["Pagado", "status-pill--ok"],
  PAGADO_TARDE: ["Pagado con mora", "status-pill--warn"],
  VENCIDO: ["Vencido", "status-pill--danger"],
  PROXIMO: ["Por pagar", "status-pill--warn"],
  PENDIENTE: ["Pendiente", "status-pill--info"],
  SIN_TRABAJADORES: ["Sin trabajadores", "status-pill--muted"]
};

const EPS_OPTIONS = [
  "COOSALUD EPS",
  "SANITAS",
  "NUEVA E.P.S.",
  "SALUD TOTAL",
  "EPS SURA (ANTES SUSALUD)",
  "MUTUAL SER",
  "FAMISANAR",
  "COMPENSAR",
  "CAJACOPI ATLANTICO",
  "ALIANSALUD EPS (ANTES COLMEDICA)"
];
const AFP_OPTIONS = ["PROTECCION", "COLFONDOS", "PORVENIR", "SKANDIA", "COLPENSIONES"];
const COTIZANTE_TYPES = ["1. DEPENDIENTE", "3. INDEPENDIENTE", "59. INDEPENDIENTE CON CONTRATO DE PRESTACIÓN DE SERVICIOS SUPERIOR A 1 MES"];

const codeFor = (name: string, prefix: string) =>
  Object.entries(ADMIN_NAMES).find(([code, value]) => value === name && (prefix === "" || code.startsWith(prefix)))?.[0] ?? null;

interface WorkerDraft {
  id: string | null;
  tipo_documento: string;
  documento: string;
  apellidos: string;
  nombres: string;
  vinculacion: "FIJO" | "OCASIONAL";
  cargo: string;
  conductor_id: string;
  telefono: string;
  correo: string;
  tipo_cotizante: string;
  eps: string;
  afp: string;
  cotiza_pension: boolean;
  cotiza_ccf: boolean;
  clase_riesgo: number;
  ibc_mensual: string;
  dias_habituales: number;
  fecha_ingreso: string;
  fecha_retiro: string;
  activo: boolean;
  notas: string;
}

function workerDraft(worker?: SsWorker): WorkerDraft {
  return {
    id: worker?.id ?? null,
    tipo_documento: worker?.tipo_documento ?? "CC",
    documento: worker?.documento ?? "",
    apellidos: worker?.apellidos ?? "",
    nombres: worker?.nombres ?? "",
    vinculacion: worker?.vinculacion ?? "FIJO",
    cargo: worker?.cargo ?? "Conductor",
    conductor_id: worker?.conductor_id ?? "",
    telefono: worker?.telefono ?? "",
    correo: worker?.correo ?? "",
    tipo_cotizante: worker?.tipo_cotizante ?? "",
    eps: worker?.eps ?? "",
    afp: worker?.afp ?? "",
    cotiza_pension: worker?.cotiza_pension ?? true,
    cotiza_ccf: worker?.cotiza_ccf ?? false,
    clase_riesgo: worker?.clase_riesgo ?? 4,
    ibc_mensual: worker?.ibc_mensual ? moneyInput(worker.ibc_mensual) : "",
    dias_habituales: worker?.dias_habituales ?? 30,
    fecha_ingreso: worker?.fecha_ingreso ?? "",
    fecha_retiro: worker?.fecha_retiro ?? "",
    activo: worker?.activoRegistro ?? worker?.activo ?? true,
    notas: worker?.notas ?? ""
  };
}

type DetailDraft = SsPlanillaDetail & { apellidos?: string; nombres?: string };

interface PlanillaDraft {
  id: string | null;
  periodo: string;
  periodo_pension: string;
  numero_planilla: string;
  clave_pago: string;
  tipo_planilla: string;
  fecha_limite: string;
  fecha_pago: string;
  banco: string;
  dias_mora: number;
  intereses_mora: string;
  total_pension: string;
  total_salud: string;
  total_arl: string;
  total_ccf: string;
  total_parafiscales: string;
  valor_total: string;
  observaciones: string;
  origen: "PDF" | "MANUAL";
  file: File | null;
  pdf_path: string | null;
  detalle: DetailDraft[];
  advertencias: string[];
  razonSocialPdf: string | null;
  nitPdf: string | null;
}

function emptyPlanilla(periodo: string, today: string, nit: string, tipo: string): PlanillaDraft {
  return {
    id: null,
    periodo,
    periodo_pension: periodo,
    numero_planilla: "",
    clave_pago: "",
    tipo_planilla: tipo,
    fecha_limite: dueDateForPeriod(periodo, nit),
    fecha_pago: today,
    banco: "",
    dias_mora: 0,
    intereses_mora: "",
    total_pension: "",
    total_salud: "",
    total_arl: "",
    total_ccf: "",
    total_parafiscales: "",
    valor_total: "",
    observaciones: "",
    origen: "MANUAL",
    file: null,
    pdf_path: null,
    detalle: [],
    advertencias: [],
    razonSocialPdf: null,
    nitPdf: null
  };
}

function fromParsed(parsed: ParsedPlanilla, file: File, fallback: PlanillaDraft): PlanillaDraft {
  return {
    ...fallback,
    periodo: parsed.periodo ?? fallback.periodo,
    periodo_pension: parsed.periodoPension ?? parsed.periodo ?? fallback.periodo,
    numero_planilla: parsed.numeroPlanilla ?? "",
    clave_pago: parsed.clavePago ?? "",
    tipo_planilla: parsed.tipoPlanilla ?? fallback.tipo_planilla,
    fecha_limite: parsed.fechaLimite ?? fallback.fecha_limite,
    fecha_pago: parsed.fechaPago ?? fallback.fecha_pago,
    banco: parsed.banco ?? "",
    dias_mora: parsed.diasMora,
    intereses_mora: moneyInput(parsed.interesesMora),
    total_pension: moneyInput(parsed.totalPension),
    total_salud: moneyInput(parsed.totalSalud),
    total_arl: moneyInput(parsed.totalArl),
    total_ccf: moneyInput(parsed.totalCcf),
    total_parafiscales: moneyInput(parsed.totalParafiscales),
    valor_total: moneyInput(parsed.valorTotal),
    origen: "PDF",
    file,
    detalle: parsed.detalle.map((row) => ({ ...row, cotizante_id: null })),
    advertencias: parsed.advertencias,
    razonSocialPdf: parsed.razonSocial,
    nitPdf: parsed.nit
  };
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0);

export function SocialSecurityPanel() {
  const [tab, setTab] = useState<Tab>("resumen");
  const [data, setData] = useState<SocialSecurityInput | null>(null);
  const [details, setDetails] = useState<SsPlanillaDetail[]>([]);
  const [drivers, setDrivers] = useState<Array<{ id: string; nombre_completo: string }>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const [targetPeriod, setTargetPeriod] = useState<string>("");
  const [serviceDays, setServiceDays] = useState<Record<string, number>>({});
  const [workerEdit, setWorkerEdit] = useState<WorkerDraft | null>(null);
  const [planillaEdit, setPlanillaEdit] = useState<PlanillaDraft | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [certMonths, setCertMonths] = useState(6);
  const [certTo, setCertTo] = useState("");
  const [certDate, setCertDate] = useState(todayBogota());
  const [configDraft, setConfigDraft] = useState<SsConfig | null>(null);
  const [paramDraft, setParamDraft] = useState<SsYearParams[]>([]);

  const today = data?.today ?? todayBogota();

  const load = useCallback(async () => {
    if (!supabase) {
      setLoadError("Supabase no esta configurado.");
      return;
    }
    const input = await loadSocialSecurityInput(supabase, todayBogota());
    if (!input) {
      setLoadError("Falta ejecutar en Supabase la migracion 2026-12-08_seguridad_social.sql.");
      return;
    }
    const [detailRows, driverRows] = await Promise.all([
      supabase.from("ss_planilla_detalle").select(SS_DETAIL_COLUMNS),
      supabase.from("conductores").select("id, nombre_completo").order("nombre_completo")
    ]);
    setLoadError(null);
    setData(input);
    setConfigDraft(input.config);
    setParamDraft(input.params);
    setDetails(
      ((detailRows.data ?? []) as SsPlanillaDetail[]).map((row) => ({
        ...row,
        dias: Number(row.dias),
        ibc: Number(row.ibc),
        aporte_pension: Number(row.aporte_pension),
        aporte_salud: Number(row.aporte_salud),
        aporte_arl: Number(row.aporte_arl),
        aporte_ccf: Number(row.aporte_ccf),
        total: Number(row.total)
      }))
    );
    setDrivers((driverRows.data ?? []) as Array<{ id: string; nombre_completo: string }>);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const statuses = useMemo(() => (data ? periodStatuses(data) : []), [data]);

  // Periodo a liquidar: el pendiente mas antiguo, o el mes actual.
  const defaultTarget = useMemo(() => {
    const open = statuses.filter((row) => ["VENCIDO", "PROXIMO", "PENDIENTE"].includes(row.estado));
    return open.length ? open[open.length - 1].periodo : today.slice(0, 7);
  }, [statuses, today]);
  const period = targetPeriod || defaultTarget;

  const estimate = useMemo(() => (data ? estimatePeriod(period, data.workers, data.params, data.dayRows) : null), [data, period]);
  const activeWorkers = useMemo(() => (data?.workers ?? []).filter((worker) => worker.activo), [data]);

  // Dias con servicios en el periodo (sugerencia para trabajadores ocasionales vinculados a un conductor).
  useEffect(() => {
    if (!supabase || !data) return;
    const linked = data.workers.filter((worker) => worker.conductor_id);
    if (!linked.length) {
      setServiceDays({});
      return;
    }
    const start = `${period}-01`;
    const end = `${period}-${String(periodDays(period)).padStart(2, "0")}`;
    void supabase
      .from("servicios")
      .select("fecha, conductor_id, estado")
      .gte("fecha", start)
      .lte("fecha", end)
      .in(
        "conductor_id",
        linked.map((worker) => worker.conductor_id as string)
      )
      .then(({ data: rows }) => {
        const map: Record<string, Set<string>> = {};
        ((rows ?? []) as Array<{ fecha: string; conductor_id: string; estado: string }>)
          .filter((row) => row.estado !== "CANCELADO")
          .forEach((row) => {
            map[row.conductor_id] = map[row.conductor_id] ?? new Set();
            map[row.conductor_id].add(row.fecha);
          });
        const result: Record<string, number> = {};
        linked.forEach((worker) => {
          result[worker.id] = map[worker.conductor_id as string]?.size ?? 0;
        });
        setServiceDays(result);
      });
  }, [data, period]);

  // El proximo pago es el periodo pendiente mas antiguo (statuses viene del mas reciente al mas antiguo).
  const next = [...statuses].reverse().find((row) => ["VENCIDO", "PROXIMO", "PENDIENTE"].includes(row.estado));
  const overdue = statuses.filter((row) => row.estado === "VENCIDO");
  const year = today.slice(0, 4);
  const paidThisYear = sum((data?.planillas ?? []).filter((row) => row.fecha_pago.startsWith(year)).map((row) => Number(row.valor_total)));
  const missingPdf = statuses.filter((row) => row.planillas.length && !row.conPdf);

  async function setDays(workerId: string, dias: number) {
    if (!supabase || !data) return;
    const value = Math.max(0, Math.min(30, Math.round(dias)));
    const worker = data.workers.find((item) => item.id === workerId);
    const { error } =
      worker && value === worker.dias_habituales
        ? await supabase.from("ss_periodo_dias").delete().eq("periodo", period).eq("cotizante_id", workerId)
        : await supabase.from("ss_periodo_dias").upsert({ periodo: period, cotizante_id: workerId, dias: value, updated_at: new Date().toISOString() });
    if (error) {
      setMessage({ tone: "danger", text: friendlyDbError(error.message) });
      return;
    }
    setData({
      ...data,
      dayRows: [...data.dayRows.filter((row) => !(row.periodo === period && row.cotizante_id === workerId)), { periodo: period, cotizante_id: workerId, dias: value }]
    });
    void refreshAlertSummary();
  }

  async function signedUrl(path: string) {
    if (!supabase) return null;
    const { data: signed, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
    if (error || !signed) {
      setMessage({ tone: "danger", text: `No fue posible abrir el PDF: ${error?.message ?? "sin respuesta"}` });
      return null;
    }
    return signed.signedUrl;
  }

  async function openPdf(path: string) {
    const url = await signedUrl(path);
    if (url) window.open(url, "_blank", "noopener");
  }

  // -------------------------------------------------------------------
  // Registrar / editar planilla
  // -------------------------------------------------------------------

  function newPlanilla(periodo?: string) {
    if (!data) return;
    setPlanillaEdit(emptyPlanilla(periodo ?? period, today, data.config.nit, data.config.tipo_planilla));
  }

  function editPlanilla(planilla: SsPlanilla) {
    setPlanillaEdit({
      ...emptyPlanilla(planilla.periodo, today, data?.config.nit ?? "", planilla.tipo_planilla),
      id: planilla.id,
      periodo_pension: planilla.periodo_pension ?? planilla.periodo,
      numero_planilla: planilla.numero_planilla,
      clave_pago: planilla.clave_pago ?? "",
      fecha_limite: planilla.fecha_limite ?? "",
      fecha_pago: planilla.fecha_pago,
      banco: planilla.banco ?? "",
      dias_mora: planilla.dias_mora,
      intereses_mora: moneyInput(planilla.intereses_mora),
      total_pension: moneyInput(planilla.total_pension),
      total_salud: moneyInput(planilla.total_salud),
      total_arl: moneyInput(planilla.total_arl),
      total_ccf: moneyInput(planilla.total_ccf),
      total_parafiscales: moneyInput(planilla.total_parafiscales),
      valor_total: moneyInput(planilla.valor_total),
      observaciones: planilla.observaciones ?? "",
      origen: planilla.origen,
      pdf_path: planilla.pdf_path,
      detalle: details.filter((row) => row.planilla_id === planilla.id)
    });
  }

  async function readPdf(file: File) {
    if (!data || !planillaEdit) return;
    setBusy(true);
    try {
      const { readPlanillaPdf } = await import("@/lib/social-security-docs");
      const parsed = await readPlanillaPdf(file);
      const draft = fromParsed(parsed, file, { ...planillaEdit, id: planillaEdit.id });
      if (!parsed.numeroPlanilla && !parsed.detalle.length) {
        draft.advertencias = ["No se reconocio el formato de la planilla. Completa los datos a mano; el PDF se guardara igual."];
        draft.origen = "MANUAL";
      }
      setPlanillaEdit(draft);
    } catch (error) {
      setPlanillaEdit({
        ...planillaEdit,
        file,
        advertencias: [`No fue posible leer el PDF (${error instanceof Error ? error.message : "error"}). Completa los datos a mano.`]
      });
    } finally {
      setBusy(false);
    }
  }

  function useEstimateAsDetail() {
    if (!data || !planillaEdit) return;
    const est = estimatePeriod(planillaEdit.periodo, data.workers, data.params, data.dayRows);
    const detalle: DetailDraft[] = est.rows.map((row) => {
      const worker = data.workers.find((item) => item.id === row.cotizanteId) as SsWorker;
      return {
        cotizante_id: worker.id,
        tipo_documento: worker.tipo_documento,
        documento: worker.documento,
        nombre: row.nombre,
        novedades: null,
        afp_codigo: worker.cotiza_pension ? worker.afp_codigo : null,
        eps_codigo: worker.eps_codigo,
        arl_codigo: "14-11",
        dias: row.dias,
        ibc: row.ibc,
        aporte_pension: row.pension,
        aporte_salud: row.salud,
        aporte_arl: row.arl,
        aporte_ccf: row.ccf,
        total: row.total
      };
    });
    setPlanillaEdit({
      ...planillaEdit,
      detalle,
      total_pension: moneyInput(sum(detalle.map((row) => row.aporte_pension))),
      total_salud: moneyInput(sum(detalle.map((row) => row.aporte_salud))),
      total_arl: moneyInput(sum(detalle.map((row) => row.aporte_arl))),
      total_ccf: moneyInput(sum(detalle.map((row) => row.aporte_ccf))),
      valor_total: planillaEdit.valor_total || moneyInput(est.total)
    });
  }

  async function savePlanilla() {
    if (!supabase || !data || !planillaEdit) return;
    const draft = planillaEdit;
    if (!/^\d{4}-\d{2}$/.test(draft.periodo)) return setMessage({ tone: "danger", text: "Indica el periodo (mes) de la planilla." });
    if (!draft.numero_planilla.trim()) return setMessage({ tone: "danger", text: "Indica el numero de planilla." });
    if (!draft.fecha_pago) return setMessage({ tone: "danger", text: "Indica la fecha de pago." });
    const valor = parseMoney(draft.valor_total);
    if (!valor) return setMessage({ tone: "danger", text: "Indica el valor pagado." });

    setBusy(true);
    setMessage(null);
    try {
      // 1. PDF
      let pdfPath = draft.pdf_path;
      if (draft.file) {
        pdfPath = `${draft.periodo}/planilla-${draft.numero_planilla.replace(/[^\w-]/g, "")}.pdf`;
        const { error } = await supabase.storage.from(BUCKET).upload(pdfPath, draft.file, { upsert: true, contentType: "application/pdf" });
        if (error) throw new Error(`No se pudo guardar el PDF: ${error.message}`);
      }

      // 2. Trabajadores: vincula por documento y crea los que no existan.
      const workers = [...data.workers];
      const detailRows: DetailDraft[] = [];
      for (const row of draft.detalle) {
        let worker = workers.find((item) => item.documento === row.documento);
        if (!worker) {
          const eps = row.eps_codigo ? ADMIN_NAMES[row.eps_codigo] ?? null : null;
          const afp = row.afp_codigo ? ADMIN_NAMES[row.afp_codigo] ?? null : null;
          const parts = row.nombre.split(" ");
          const { data: created, error } = await supabase
            .from("ss_cotizantes")
            .insert({
              tipo_documento: row.tipo_documento || "CC",
              documento: row.documento,
              apellidos: row.apellidos || parts.slice(-2).join(" ") || row.nombre,
              nombres: row.nombres || parts.slice(0, -2).join(" ") || row.nombre,
              vinculacion: row.dias >= 30 ? "FIJO" : "OCASIONAL",
              cargo: "Conductor",
              eps,
              eps_codigo: row.eps_codigo,
              afp,
              afp_codigo: row.afp_codigo,
              cotiza_pension: Boolean(row.afp_codigo),
              dias_habituales: Math.max(1, Math.min(30, row.dias || 30)),
              fecha_ingreso: row.novedades === "ING" ? `${draft.periodo}-01` : null
            })
            .select("*")
            .single();
          if (error) throw new Error(`No se pudo crear el trabajador ${row.nombre}: ${friendlyDbError(error.message)}`);
          worker = created as SsWorker;
          workers.push(worker);
        }
        detailRows.push({ ...row, cotizante_id: worker.id });
      }

      // 3. Planilla
      const payload = {
        periodo: draft.periodo,
        periodo_pension: draft.periodo_pension || draft.periodo,
        numero_planilla: draft.numero_planilla.trim(),
        clave_pago: draft.clave_pago.trim() || null,
        tipo_planilla: draft.tipo_planilla || "Y",
        fecha_limite: draft.fecha_limite || null,
        fecha_pago: draft.fecha_pago,
        banco: draft.banco.trim() || null,
        dias_mora: Number(draft.dias_mora) || 0,
        cotizantes: detailRows.length || data.planillas.find((row) => row.id === draft.id)?.cotizantes || 0,
        total_pension: parseMoney(draft.total_pension),
        total_salud: parseMoney(draft.total_salud),
        total_arl: parseMoney(draft.total_arl),
        total_ccf: parseMoney(draft.total_ccf),
        total_parafiscales: parseMoney(draft.total_parafiscales),
        intereses_mora: parseMoney(draft.intereses_mora),
        valor_total: valor,
        pdf_path: pdfPath,
        origen: draft.origen,
        observaciones: draft.observaciones.trim() || null
      };
      const saved = draft.id
        ? await supabase.from("ss_planillas").update(payload).eq("id", draft.id).select("id").single()
        : await supabase.from("ss_planillas").insert(payload).select("id").single();
      if (saved.error) {
        if (/duplicate|unique/i.test(saved.error.message)) throw new Error(`La planilla ${payload.numero_planilla} ya esta registrada.`);
        throw new Error(friendlyDbError(saved.error.message));
      }
      const planillaId = (saved.data as { id: string }).id;

      // 4. Detalle
      if (draft.detalle.length || !draft.id) {
        await supabase.from("ss_planilla_detalle").delete().eq("planilla_id", planillaId);
        if (detailRows.length) {
          const { error } = await supabase.from("ss_planilla_detalle").insert(
            detailRows.map((row) => ({
              planilla_id: planillaId,
              cotizante_id: row.cotizante_id,
              tipo_documento: row.tipo_documento,
              documento: row.documento,
              nombre: row.nombre,
              novedades: row.novedades,
              afp_codigo: row.afp_codigo,
              eps_codigo: row.eps_codigo,
              arl_codigo: row.arl_codigo,
              dias: row.dias,
              ibc: row.ibc,
              aporte_pension: row.aporte_pension,
              aporte_salud: row.aporte_salud,
              aporte_arl: row.aporte_arl,
              aporte_ccf: row.aporte_ccf,
              total: row.total
            }))
          );
          if (error) throw new Error(`La planilla se guardo, pero no el detalle: ${friendlyDbError(error.message)}`);
        }
      }

      setPlanillaEdit(null);
      setMessage({
        tone: "ok",
        text: `Planilla ${payload.numero_planilla} de ${periodLabel(payload.periodo)} registrada por ${formatCOP(valor)}. Ya aparece en Costos y gastos (Seguridad social).${
          pdfPath ? "" : " Recuerda cargar el PDF para poder enviarlo a clientes."
        }`
      });
      await load();
      void refreshAlertSummary();
    } catch (error) {
      setMessage({ tone: "danger", text: error instanceof Error ? error.message : "No fue posible guardar la planilla." });
    } finally {
      setBusy(false);
    }
  }

  async function deletePlanilla(planilla: SsPlanilla) {
    if (!supabase) return;
    if (!window.confirm(`Eliminar la planilla ${planilla.numero_planilla} de ${periodLabel(planilla.periodo)}? Tambien se elimina el gasto asociado y el PDF.`)) return;
    const { error } = await supabase.from("ss_planillas").delete().eq("id", planilla.id);
    if (error) return setMessage({ tone: "danger", text: friendlyDbError(error.message) });
    if (planilla.pdf_path) await supabase.storage.from(BUCKET).remove([planilla.pdf_path]);
    setMessage({ tone: "ok", text: "Planilla eliminada." });
    await load();
    void refreshAlertSummary();
  }

  // -------------------------------------------------------------------
  // Trabajadores
  // -------------------------------------------------------------------

  async function saveWorker() {
    if (!supabase || !workerEdit) return;
    const draft = workerEdit;
    if (!draft.documento.trim() || !draft.apellidos.trim() || !draft.nombres.trim()) {
      return setMessage({ tone: "danger", text: "Documento, apellidos y nombres son obligatorios." });
    }
    const payload = {
      tipo_documento: draft.tipo_documento,
      documento: draft.documento.replace(/\D/g, "") || draft.documento.trim(),
      apellidos: draft.apellidos.trim().toUpperCase(),
      nombres: draft.nombres.trim().toUpperCase(),
      vinculacion: draft.vinculacion,
      cargo: draft.cargo.trim() || null,
      conductor_id: draft.conductor_id || null,
      telefono: draft.telefono.trim() || null,
      correo: draft.correo.trim() || null,
      tipo_cotizante: draft.tipo_cotizante || null,
      eps: draft.eps.trim().toUpperCase() || null,
      eps_codigo: codeFor(draft.eps.trim().toUpperCase(), "EPS"),
      afp: draft.cotiza_pension ? draft.afp.trim().toUpperCase() || null : null,
      afp_codigo: draft.cotiza_pension ? codeFor(draft.afp.trim().toUpperCase(), "") : null,
      cotiza_pension: draft.cotiza_pension,
      cotiza_ccf: draft.cotiza_ccf,
      clase_riesgo: draft.clase_riesgo,
      tarifa_arl: ARL_RATES[draft.clase_riesgo],
      ibc_mensual: parseMoney(draft.ibc_mensual) || null,
      dias_habituales: draft.dias_habituales,
      fecha_ingreso: draft.fecha_ingreso || null,
      fecha_retiro: draft.fecha_retiro || null,
      activo: draft.fecha_retiro && draft.fecha_retiro < today ? false : draft.activo,
      notas: draft.notas.trim() || null,
      updated_at: new Date().toISOString()
    };
    setBusy(true);
    const { error } = draft.id
      ? await supabase.from("ss_cotizantes").update(payload).eq("id", draft.id)
      : await supabase.from("ss_cotizantes").insert(payload);
    setBusy(false);
    if (error) {
      return setMessage({ tone: "danger", text: /duplicate|unique/i.test(error.message) ? "Ya existe un trabajador con ese documento." : friendlyDbError(error.message) });
    }
    setWorkerEdit(null);
    setMessage({ tone: "ok", text: `${payload.nombres} ${payload.apellidos} guardado.` });
    await load();
    void refreshAlertSummary();
  }

  // -------------------------------------------------------------------
  // Exportaciones y documentos
  // -------------------------------------------------------------------

  async function exportTemplate() {
    if (!data || !estimate?.params) return;
    setBusy(true);
    try {
      const { exportAportesTemplate, downloadBytes } = await import("@/lib/social-security-docs");
      const rows = estimate.rows.map((row) => ({ worker: data.workers.find((item) => item.id === row.cotizanteId) as SsWorker, estimate: row }));
      const bytes = await exportAportesTemplate(rows, estimate.params.smmlv);
      downloadBytes(bytes, `Aportes_en_linea_${period}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      setMessage({
        tone: "ok",
        text: `Plantilla de ${periodLabel(period)} descargada con ${rows.length} trabajador(es). Revisa el tipo de cotizante y las novedades antes de cargarla en Aportes en Linea.`
      });
    } catch (error) {
      setMessage({ tone: "danger", text: error instanceof Error ? error.message : "No fue posible generar la plantilla." });
    } finally {
      setBusy(false);
    }
  }

  async function exportHistory() {
    if (!data) return;
    const XLSX = await import("xlsx");
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.json_to_sheet(
        statuses.map((row) => ({
          Periodo: row.periodo,
          Mes: periodLabel(row.periodo),
          Estado: STATE_LABEL[row.estado][0],
          "Fecha limite": row.fechaLimite,
          Trabajadores: row.trabajadores,
          Estimado: row.estimado,
          Pagado: row.pagado,
          Planillas: row.planillas.map((item) => item.numero_planilla).join(", "),
          "Fecha de pago": row.planillas.map((item) => item.fecha_pago).join(", "),
          "PDF cargado": row.planillas.length ? (row.conPdf ? "Si" : "No") : ""
        }))
      ),
      "Periodos"
    );
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.json_to_sheet(
        data.planillas.map((row) => ({
          Periodo: row.periodo,
          Planilla: row.numero_planilla,
          "Clave de pago": row.clave_pago ?? "",
          Tipo: row.tipo_planilla,
          "Fecha limite": row.fecha_limite ?? "",
          "Fecha de pago": row.fecha_pago,
          Banco: row.banco ?? "",
          "Dias mora": row.dias_mora,
          Cotizantes: row.cotizantes,
          Pension: row.total_pension,
          Salud: row.total_salud,
          ARL: row.total_arl,
          CCF: row.total_ccf,
          Parafiscales: row.total_parafiscales,
          "Intereses mora": row.intereses_mora,
          Total: row.valor_total
        }))
      ),
      "Planillas"
    );
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.json_to_sheet(
        details.map((row) => {
          const planilla = data.planillas.find((item) => item.id === row.planilla_id);
          return {
            Periodo: planilla?.periodo ?? "",
            Planilla: planilla?.numero_planilla ?? "",
            Documento: row.documento,
            Nombre: row.nombre,
            Novedad: row.novedades ?? "",
            Dias: row.dias,
            IBC: row.ibc,
            AFP: row.afp_codigo ? ADMIN_NAMES[row.afp_codigo] ?? row.afp_codigo : "",
            Pension: row.aporte_pension,
            EPS: row.eps_codigo ? ADMIN_NAMES[row.eps_codigo] ?? row.eps_codigo : "",
            Salud: row.aporte_salud,
            ARL: row.aporte_arl,
            CCF: row.aporte_ccf,
            Total: row.total
          };
        })
      ),
      "Detalle por trabajador"
    );
    XLSX.writeFile(book, `Seguridad_social_${today}.xlsx`);
  }

  const certStatuses = useMemo(() => {
    if (!data) return [];
    const all = certificationPeriods(data, 36);
    const to = certTo || all[0]?.periodo || "";
    return all.filter((row) => !to || row.periodo <= to).slice(0, certMonths);
  }, [data, certMonths, certTo]);
  const certUnpaid = certStatuses.filter((row) => !row.planillas.length);
  const certNoPdf = certStatuses.filter((row) => row.planillas.length && !row.conPdf);

  async function downloadCertificate(withPlanillas: boolean, onlyPlanillas = false) {
    if (!data || !supabase || !certStatuses.length) return;
    setBusy(true);
    try {
      const docs = await import("@/lib/social-security-docs");
      const config = configDraft ?? data.config;
      const pdfs: Array<{ periodo: string; bytes: Uint8Array }> = [];
      if (withPlanillas || onlyPlanillas) {
        for (const status of certStatuses) {
          for (const planilla of status.planillas) {
            if (!planilla.pdf_path) continue;
            const { data: blob, error } = await supabase.storage.from(BUCKET).download(planilla.pdf_path);
            if (error || !blob) throw new Error(`No se pudo descargar el PDF de ${periodLabel(status.periodo)}.`);
            pdfs.push({ periodo: status.periodo, bytes: new Uint8Array(await blob.arrayBuffer()) });
          }
        }
      }
      const range = `${certStatuses[certStatuses.length - 1].periodo}_a_${certStatuses[0].periodo}`;
      if (onlyPlanillas) {
        const { PDFDocument } = await import("pdf-lib");
        const merged = await PDFDocument.create();
        for (const item of [...pdfs].sort((a, b) => a.periodo.localeCompare(b.periodo))) {
          const source = await PDFDocument.load(item.bytes, { ignoreEncryption: true });
          (await merged.copyPages(source, source.getPageIndices())).forEach((page) => merged.addPage(page));
        }
        docs.downloadBytes(await merged.save(), `Planillas_PILA_${range}.pdf`);
      } else {
        const certificate = await docs.buildCertificatePdf({ config, periods: certStatuses, fechaExpedicion: certDate || today });
        const bytes = withPlanillas ? await docs.buildClientBundle(certificate, pdfs) : certificate;
        docs.downloadBytes(bytes, `${withPlanillas ? "Soportes" : "Certificacion"}_seguridad_social_${range}.pdf`);
      }
    } catch (error) {
      setMessage({ tone: "danger", text: error instanceof Error ? error.message : "No fue posible generar el documento." });
    } finally {
      setBusy(false);
    }
  }

  async function saveConfig() {
    if (!supabase || !configDraft) return;
    setBusy(true);
    const { error } = await supabase.from("ss_configuracion").upsert({ id: 1, ...configDraft, updated_at: new Date().toISOString() });
    let paramError: string | null = null;
    for (const row of paramDraft) {
      const { error: e } = await supabase.from("ss_parametros_anuales").upsert({ ...row, updated_at: new Date().toISOString() });
      if (e) paramError = e.message;
    }
    setBusy(false);
    if (error || paramError) return setMessage({ tone: "danger", text: friendlyDbError(error?.message ?? paramError ?? undefined) });
    setMessage({ tone: "ok", text: "Configuracion guardada." });
    await load();
    void refreshAlertSummary();
  }

  // -------------------------------------------------------------------

  if (loadError) return <p className="admin-alert admin-alert--danger">{loadError}</p>;
  if (!data || !configDraft) return <p className="muted">Cargando seguridad social...</p>;

  const lastPaid = (workerId: string) => {
    const periods = details
      .filter((row) => row.cotizante_id === workerId)
      .map((row) => data.planillas.find((item) => item.id === row.planilla_id)?.periodo ?? "")
      .filter(Boolean)
      .sort();
    return periods[periods.length - 1] ?? null;
  };
  const periodOptions = Array.from(new Set([...statuses.map((row) => row.periodo), addPeriods(today.slice(0, 7), 1)])).sort().reverse();
  const visibleWorkers = data.workers.filter((worker) => showInactive || worker.activo);
  const unregisteredDrivers = activeDriversWithoutSocialSecurity(data.workers, data.drivers ?? []);
  const fleetInactive = data.workers.filter((worker) => worker.inactivoEnFlota);

  return (
    <div className="stack-lg">
      <div className="stats-grid">
        <article className="stat-card">
          <p className="eyebrow">Proximo pago</p>
          <p className="stat-value" style={{ fontSize: "1.45rem" }}>
            {next ? periodLabel(next.periodo) : "Al dia"}
          </p>
          <p className="muted">
            {next
              ? `Limite ${next.fechaLimite} · ${next.diasRestantes < 0 ? `${Math.abs(next.diasRestantes)} dias de retraso` : next.diasRestantes === 0 ? "vence hoy" : `faltan ${next.diasRestantes} dias`}`
              : "No hay periodos pendientes"}
          </p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Estimado a pagar</p>
          <p className="stat-value" style={{ color: next?.estado === "VENCIDO" ? "var(--danger)" : undefined }}>
            {next ? formatCOP(next.estimado) : "$0"}
          </p>
          <p className="muted">{next ? `${next.trabajadores} trabajador(es) sobre salario minimo` : "Sin trabajadores pendientes"}</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Periodos vencidos</p>
          <p className="stat-value" style={{ color: overdue.length ? "var(--danger)" : undefined }}>
            {overdue.length}
          </p>
          <p className="muted">{overdue.length ? overdue.map((row) => periodLabel(row.periodo, true)).join(", ") : "Ninguno"}</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Pagado en {year}</p>
          <p className="stat-value">{formatCOP(paidThisYear)}</p>
          <p className="muted">{missingPdf.length ? `${missingPdf.length} periodo(s) sin PDF` : "Todos los pagos con soporte"}</p>
        </article>
      </div>

      {message ? (
        <p className={`admin-alert ${message.tone === "danger" ? "admin-alert--danger" : message.tone === "warn" ? "admin-alert--warn" : ""}`}>{message.text}</p>
      ) : null}

      <div className="tabs" role="tablist">
        {(
          [
            ["resumen", "Periodos y estimado"],
            ["planillas", `Planillas pagadas (${data.planillas.length})`],
            ["trabajadores", `Trabajadores (${activeWorkers.length})`],
            ["certificados", "Certificados y configuracion"]
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button className={tab === key ? "tab is-active" : "tab"} key={key} onClick={() => setTab(key)} role="tab" type="button">
            {label}
          </button>
        ))}
      </div>

      {tab === "resumen" ? (
        <div className="stack-lg">
          <section className="table-card stack-md">
            <div className="toolbar">
              <div>
                <p className="eyebrow">Liquidacion estimada</p>
                <h2 style={{ margin: 0 }}>{periodLabel(period)}</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Fecha limite {dueDateForPeriod(period, data.config.nit)} · salario minimo {formatCOP(paramsForPeriod(period, data.params)?.smmlv ?? 0)} · pension{" "}
                  {((paramsForPeriod(period, data.params)?.tarifa_pension ?? 0) * 100).toFixed(1)}% · salud {((paramsForPeriod(period, data.params)?.tarifa_salud ?? 0) * 100).toFixed(1)}%
                </p>
              </div>
              <span className="spacer" />
              <select className="select-field" onChange={(event) => setTargetPeriod(event.target.value)} value={period}>
                {periodOptions.map((option) => (
                  <option key={option} value={option}>
                    {periodLabel(option)}
                  </option>
                ))}
              </select>
              <button className="ghost-button small-button" disabled={busy || !estimate?.rows.length} onClick={() => void exportTemplate()} type="button">
                ⬇ Plantilla Aportes en Linea
              </button>
              <button className="accent-button primary-button small-button" onClick={() => newPlanilla(period)} type="button">
                Registrar pago
              </button>
            </div>

            {unregisteredDrivers.length ? (
              <p className="admin-alert admin-alert--warn">
                {unregisteredDrivers.length} conductor(es) activo(s) en Flota sin seguridad social registrada:{" "}
                {unregisteredDrivers.map((driver, index) => (
                  <span key={driver.id}>
                    {index ? ", " : ""}
                    <button
                      className="link-button"
                      onClick={() => {
                        const parts = driver.nombre_completo.trim().split(/\s+/);
                        setWorkerEdit({
                          ...workerDraft(),
                          documento: driver.documento ?? "",
                          nombres: parts.slice(0, Math.max(1, parts.length - 2)).join(" "),
                          apellidos: parts.slice(Math.max(1, parts.length - 2)).join(" "),
                          conductor_id: driver.id,
                          fecha_ingreso: `${period}-01`
                        });
                      }}
                      type="button"
                    >
                      {driver.nombre_completo}
                    </button>
                  </span>
                ))}
                . Si trabajan este mes, agregalos para que entren en el estimado.
              </p>
            ) : null}
            {fleetInactive.length ? (
              <p className="muted" style={{ margin: 0 }}>
                No se incluyen por estar inactivos en Flota: {fleetInactive.map((worker) => `${worker.nombres} ${worker.apellidos}`).join(", ")}.
              </p>
            ) : null}

            {!activeWorkers.length ? (
              <p className="admin-alert admin-alert--warn">
                Aun no hay trabajadores. Carga el PDF de una planilla pagada (se crean solos) o agregalos en la pestana Trabajadores.
              </p>
            ) : (
              <div className="data-table-wrap">
                <table className="summary-table">
                  <thead>
                    <tr>
                      <th>Trabajador</th>
                      <th>Tipo</th>
                      <th style={{ width: 120 }}>Dias</th>
                      <th>IBC</th>
                      <th>Pension</th>
                      <th>Salud</th>
                      <th>ARL</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.workers
                      .filter((worker) => worker.activo || estimate?.rows.some((row) => row.cotizanteId === worker.id))
                      .map((worker) => {
                        const row = estimate?.rows.find((item) => item.cotizanteId === worker.id);
                        const custom = data.dayRows.find((item) => item.periodo === period && item.cotizante_id === worker.id);
                        const days = custom ? custom.dias : worker.dias_habituales;
                        const suggestion = serviceDays[worker.id];
                        return (
                          <tr key={worker.id}>
                            <td>
                              <strong>
                                {worker.nombres} {worker.apellidos}
                              </strong>
                              <br />
                              <span className="muted">
                                {worker.tipo_documento} {worker.documento}
                                {worker.cotiza_pension ? "" : " · sin pension"}
                              </span>
                            </td>
                            <td>
                              <span className="chip">{worker.vinculacion === "FIJO" ? "Fijo" : "Ocasional"}</span>
                            </td>
                            <td>
                              <input
                                aria-label={`Dias de ${worker.nombres}`}
                                className="input-compact"
                                defaultValue={days}
                                key={`${period}-${worker.id}-${days}`}
                                max={30}
                                min={0}
                                onBlur={(event) => {
                                  const value = Number(event.target.value);
                                  if (value !== days) void setDays(worker.id, value);
                                }}
                                style={{ width: 64 }}
                                type="number"
                              />
                              {suggestion !== undefined && suggestion > 0 && worker.vinculacion === "OCASIONAL" && suggestion !== days ? (
                                <button className="link-button" onClick={() => void setDays(worker.id, suggestion)} title="Dias con servicios en el mes" type="button">
                                  {suggestion} con servicios
                                </button>
                              ) : null}
                            </td>
                            <td>{row ? formatCOP(row.ibc) : "-"}</td>
                            <td>{row ? formatCOP(row.pension) : "-"}</td>
                            <td>{row ? formatCOP(row.salud) : "-"}</td>
                            <td>{row ? formatCOP(row.arl) : "-"}</td>
                            <td>
                              <strong>{row ? formatCOP(row.total) : "-"}</strong>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>
                        <strong>Total estimado ({estimate?.rows.length ?? 0} trabajadores)</strong>
                      </td>
                      <td>{formatCOP(sum((estimate?.rows ?? []).map((row) => row.ibc)))}</td>
                      <td>{formatCOP(sum((estimate?.rows ?? []).map((row) => row.pension)))}</td>
                      <td>{formatCOP(sum((estimate?.rows ?? []).map((row) => row.salud)))}</td>
                      <td>{formatCOP(sum((estimate?.rows ?? []).map((row) => row.arl)))}</td>
                      <td>
                        <strong>{formatCOP(estimate?.total ?? 0)}</strong>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              Solo se incluyen empleados activos (y activos en Flota si estan vinculados a un conductor); si alguien ingresa o se retira en el mes, cuentan solo esos dias. Calculo: IBC = salario minimo × dias / 30. Cada aporte se redondea a la centena superior, como lo hace la planilla. Cambia los dias si un ocasional
              trabajo menos o mas; el cambio aplica solo a este mes.
            </p>
          </section>

          <section className="table-card stack-md">
            <div className="toolbar">
              <h2 style={{ margin: 0 }}>Seguimiento por periodo</h2>
              <span className="spacer" />
              <button className="ghost-button small-button" onClick={() => void exportHistory()} type="button">
                ⬇ Exportar Excel
              </button>
            </div>
            <div className="data-table-wrap">
              <table className="summary-table">
                <thead>
                  <tr>
                    <th>Periodo</th>
                    <th>Fecha limite</th>
                    <th>Estado</th>
                    <th>Trab.</th>
                    <th>Estimado</th>
                    <th>Pagado</th>
                    <th>Planilla</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {statuses.map((row: PeriodStatus) => (
                    <tr key={row.periodo}>
                      <td>
                        <strong>{periodLabel(row.periodo)}</strong>
                      </td>
                      <td>
                        {row.fechaLimite}
                        {!row.planillas.length && row.diasRestantes >= 0 && row.estado !== "SIN_TRABAJADORES" ? (
                          <span className="muted"> · {row.diasRestantes === 0 ? "hoy" : `${row.diasRestantes} d`}</span>
                        ) : null}
                      </td>
                      <td>
                        <span className={`status-pill ${STATE_LABEL[row.estado][1]}`}>{STATE_LABEL[row.estado][0]}</span>
                      </td>
                      <td>{row.trabajadores || "-"}</td>
                      <td>{row.estimado ? formatCOP(row.estimado) : "-"}</td>
                      <td>{row.pagado ? <strong>{formatCOP(row.pagado)}</strong> : "-"}</td>
                      <td>
                        {row.planillas.map((planilla) => (
                          <div key={planilla.id}>
                            {planilla.numero_planilla} · {planilla.fecha_pago}{" "}
                            {planilla.pdf_path ? (
                              <button className="link-button" onClick={() => void openPdf(planilla.pdf_path as string)} type="button">
                                PDF
                              </button>
                            ) : (
                              <button className="link-button" onClick={() => editPlanilla(planilla)} style={{ color: "var(--danger)" }} type="button">
                                Sin PDF · cargar
                              </button>
                            )}
                          </div>
                        ))}
                      </td>
                      <td>
                        {!row.planillas.length && row.estado !== "SIN_TRABAJADORES" ? (
                          <button className="secondary-button small-button" onClick={() => newPlanilla(row.periodo)} type="button">
                            Registrar pago
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}

      {tab === "planillas" ? (
        <section className="table-card stack-md">
          <div className="toolbar">
            <p className="muted" style={{ margin: 0 }}>
              Cada vez que paguen en Aportes en Linea, descarguen la <strong>Planilla Resumen</strong> en PDF y carguenla aqui: se leen los datos solos, se crea el gasto del mes y
              queda el soporte para los clientes.
            </p>
            <span className="spacer" />
            <button className="accent-button primary-button small-button" onClick={() => newPlanilla()} type="button">
              + Cargar planilla PDF
            </button>
          </div>
          {!data.planillas.length ? <p className="muted">Todavia no hay planillas registradas.</p> : null}
          <div className="stack-sm">
            {data.planillas.map((planilla) => {
              const rows = details.filter((row) => row.planilla_id === planilla.id);
              const open = expanded === planilla.id;
              return (
                <article className="alert-item" key={planilla.id} style={{ display: "block" }}>
                  <div className="toolbar">
                    <div>
                      <strong>{periodLabel(planilla.periodo)}</strong> <span className="muted">· planilla {planilla.numero_planilla} · tipo {planilla.tipo_planilla}</span>
                      <br />
                      <span className="muted">
                        Pagada {planilla.fecha_pago}
                        {planilla.banco ? ` por ${planilla.banco}` : ""} · {planilla.cotizantes} cotizante(s)
                        {planilla.dias_mora ? ` · ${planilla.dias_mora} dias de mora` : ""}
                      </span>
                    </div>
                    <span className="spacer" />
                    <strong style={{ fontSize: "1.1rem" }}>{formatCOP(planilla.valor_total)}</strong>
                    {planilla.pdf_path ? (
                      <button className="ghost-button small-button" onClick={() => void openPdf(planilla.pdf_path as string)} type="button">
                        Ver PDF
                      </button>
                    ) : (
                      <span className="status-pill status-pill--warn">Sin PDF</span>
                    )}
                    <button className="ghost-button small-button" onClick={() => setExpanded(open ? null : planilla.id)} type="button">
                      {open ? "Ocultar" : "Detalle"}
                    </button>
                    <button className="secondary-button small-button" onClick={() => editPlanilla(planilla)} type="button">
                      Editar
                    </button>
                    <button className="ghost-button small-button" onClick={() => void deletePlanilla(planilla)} type="button">
                      Eliminar
                    </button>
                  </div>
                  {open ? (
                    <div className="data-table-wrap" style={{ marginTop: 10 }}>
                      <table className="summary-table">
                        <thead>
                          <tr>
                            <th>Trabajador</th>
                            <th>Dias</th>
                            <th>IBC</th>
                            <th>Pension</th>
                            <th>Salud</th>
                            <th>ARL</th>
                            <th>Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => (
                            <tr key={row.id ?? row.documento}>
                              <td>
                                {row.nombre}
                                <br />
                                <span className="muted">
                                  {row.tipo_documento} {row.documento}
                                  {row.novedades ? ` · ${row.novedades}` : ""}
                                  {row.eps_codigo ? ` · ${ADMIN_NAMES[row.eps_codigo] ?? row.eps_codigo}` : ""}
                                  {row.afp_codigo ? ` · ${ADMIN_NAMES[row.afp_codigo] ?? row.afp_codigo}` : ""}
                                </span>
                              </td>
                              <td>{row.dias}</td>
                              <td>{formatCOP(row.ibc)}</td>
                              <td>{formatCOP(row.aporte_pension)}</td>
                              <td>{formatCOP(row.aporte_salud)}</td>
                              <td>{formatCOP(row.aporte_arl)}</td>
                              <td>
                                <strong>{formatCOP(row.total)}</strong>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td colSpan={3}>Totales de la planilla</td>
                            <td>{formatCOP(planilla.total_pension)}</td>
                            <td>{formatCOP(planilla.total_salud)}</td>
                            <td>{formatCOP(planilla.total_arl)}</td>
                            <td>
                              <strong>{formatCOP(planilla.valor_total)}</strong>
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "trabajadores" ? (
        <section className="table-card stack-md">
          <div className="toolbar">
            <label className="check-option">
              <input checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} type="checkbox" /> Mostrar retirados
            </label>
            <span className="spacer" />
            <button className="accent-button primary-button small-button" onClick={() => setWorkerEdit(workerDraft())} type="button">
              + Nuevo trabajador
            </button>
          </div>
          <div className="data-table-wrap">
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Trabajador</th>
                  <th>Vinculacion</th>
                  <th>EPS</th>
                  <th>Pension</th>
                  <th>ARL</th>
                  <th>Dias/mes</th>
                  <th>Ultimo pago</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visibleWorkers.map((worker) => {
                  const paid = lastPaid(worker.id);
                  const estimateRow = paramsForPeriod(period, data.params) ? estimateWorker(worker, worker.dias_habituales, paramsForPeriod(period, data.params) as SsYearParams) : null;
                  return (
                    <tr key={worker.id} style={{ opacity: worker.activo ? 1 : 0.55 }}>
                      <td>
                        <strong>
                          {worker.nombres} {worker.apellidos}
                        </strong>
                        <br />
                        <span className="muted">
                          {worker.tipo_documento} {worker.documento}
                          {worker.conductor_id ? ` · conductor: ${drivers.find((driver) => driver.id === worker.conductor_id)?.nombre_completo ?? ""}` : ""}
                        </span>
                      </td>
                      <td>
                        <span className="chip">{worker.vinculacion === "FIJO" ? "Fijo" : "Ocasional"}</span>
                        {worker.inactivoEnFlota ? (
                          <span className="status-pill status-pill--muted">Inactivo en Flota</span>
                        ) : !worker.activo ? (
                          <span className="status-pill status-pill--muted">Retirado</span>
                        ) : null}
                      </td>
                      <td>{worker.eps ?? "-"}</td>
                      <td>{worker.cotiza_pension ? worker.afp ?? "-" : "No cotiza"}</td>
                      <td>Clase {worker.clase_riesgo}</td>
                      <td>
                        {worker.dias_habituales}
                        {estimateRow ? <span className="muted"> · {formatCOP(estimateRow.total)}</span> : null}
                      </td>
                      <td>{paid ? periodLabel(paid, true) : <span className="muted">Sin pagos</span>}</td>
                      <td>
                        <button className="secondary-button small-button" onClick={() => setWorkerEdit(workerDraft(worker))} type="button">
                          Editar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === "certificados" ? (
        <div className="stack-lg">
          <section className="table-card stack-md">
            <div>
              <p className="eyebrow">Para clientes corporativos</p>
              <h2 style={{ margin: 0 }}>Certificacion de aportes (art. 50 Ley 789 de 2002)</h2>
              <p className="muted">
                Genera la certificacion firmada por el representante legal con los ultimos meses pagados y, si quieres, un solo PDF con la certificacion y todas las
                planillas de soporte para enviar al cliente.
              </p>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>Meses a certificar</span>
                <select className="select-field" onChange={(event) => setCertMonths(Number(event.target.value))} value={certMonths}>
                  {[1, 3, 6, 12].map((value) => (
                    <option key={value} value={value}>
                      Ultimos {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Hasta el periodo</span>
                <select className="select-field" onChange={(event) => setCertTo(event.target.value)} value={certTo}>
                  <option value="">Ultimo exigible</option>
                  {statuses.map((row) => (
                    <option key={row.periodo} value={row.periodo}>
                      {periodLabel(row.periodo)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Fecha de expedicion</span>
                <input onChange={(event) => setCertDate(event.target.value)} type="date" value={certDate} />
              </label>
            </div>
            <div className="data-table-wrap">
              <table className="summary-table">
                <thead>
                  <tr>
                    <th>Periodo</th>
                    <th>Planilla</th>
                    <th>Fecha de pago</th>
                    <th>Valor</th>
                    <th>Soporte</th>
                  </tr>
                </thead>
                <tbody>
                  {certStatuses.map((row) => (
                    <tr key={row.periodo}>
                      <td>{periodLabel(row.periodo)}</td>
                      <td>{row.planillas.map((item) => item.numero_planilla).join(", ") || <span style={{ color: "var(--danger)" }}>Sin pago</span>}</td>
                      <td>{row.planillas.map((item) => item.fecha_pago).join(", ") || "-"}</td>
                      <td>{row.pagado ? formatCOP(row.pagado) : "-"}</td>
                      <td>
                        {row.planillas.length ? (
                          row.conPdf ? (
                            <span className="status-pill status-pill--ok">PDF</span>
                          ) : (
                            <span className="status-pill status-pill--warn">Falta PDF</span>
                          )
                        ) : (
                          <span className="status-pill status-pill--danger">Pendiente</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!configDraft.representante_legal || !configDraft.cedula_representante ? (
              <p className="admin-alert admin-alert--warn">Completa abajo el nombre y la cedula del representante legal para que salgan en la certificacion.</p>
            ) : null}
            {certUnpaid.length ? (
              <p className="admin-alert admin-alert--danger">
                Hay periodos sin pago registrado ({certUnpaid.map((row) => periodLabel(row.periodo, true)).join(", ")}). Saldran como &quot;SIN PAGO&quot; en la
                certificacion: registra el pago primero o elige otro rango.
              </p>
            ) : null}
            {certNoPdf.length ? (
              <p className="admin-alert admin-alert--warn">
                Faltan los PDF de {certNoPdf.map((row) => periodLabel(row.periodo, true)).join(", ")}; el paquete para el cliente saldra sin esas planillas.
              </p>
            ) : null}
            <div className="toolbar">
              <button className="accent-button primary-button" disabled={busy || !certStatuses.length} onClick={() => void downloadCertificate(true)} type="button">
                ⬇ Paquete para cliente (certificacion + planillas)
              </button>
              <button className="secondary-button" disabled={busy || !certStatuses.length} onClick={() => void downloadCertificate(false)} type="button">
                Solo certificacion
              </button>
              <button className="ghost-button" disabled={busy || !certStatuses.some((row) => row.conPdf)} onClick={() => void downloadCertificate(false, true)} type="button">
                Solo planillas
              </button>
            </div>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              La certificacion sale lista para firmar (a mano o con firma digital). Si un cliente exige revisor fiscal, cambia el cargo del firmante abajo.
            </p>
          </section>

          <section className="table-card stack-md">
            <h2 style={{ margin: 0 }}>Datos de la empresa y parametros</h2>
            <div className="form-grid">
              <label className="field span-2">
                <span>Razon social (como aparece en la planilla)</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, razon_social: event.target.value })} value={configDraft.razon_social} />
              </label>
              <label className="field">
                <span>NIT</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, nit: event.target.value.replace(/\D/g, "") })} value={configDraft.nit} />
              </label>
              <label className="field">
                <span>DV</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, dv: event.target.value })} value={configDraft.dv} />
              </label>
              <label className="field span-2">
                <span>Direccion</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, direccion: event.target.value })} value={configDraft.direccion ?? ""} />
              </label>
              <label className="field">
                <span>Ciudad</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, ciudad: event.target.value })} value={configDraft.ciudad} />
              </label>
              <label className="field">
                <span>ARL</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, arl: event.target.value })} value={configDraft.arl} />
              </label>
              <label className="field span-2">
                <span>Firmante (representante legal)</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, representante_legal: event.target.value })} value={configDraft.representante_legal ?? ""} />
              </label>
              <label className="field">
                <span>Cedula del firmante</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, cedula_representante: event.target.value })} value={configDraft.cedula_representante ?? ""} />
              </label>
              <label className="field">
                <span>Cargo del firmante</span>
                <select className="select-field" onChange={(event) => setConfigDraft({ ...configDraft, cargo_firmante: event.target.value })} value={configDraft.cargo_firmante}>
                  <option>Representante Legal</option>
                  <option>Revisor Fiscal</option>
                  <option>Representante Legal Suplente</option>
                </select>
              </label>
              <label className="field">
                <span>Controlar desde</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, seguimiento_desde: event.target.value })} type="month" value={configDraft.seguimiento_desde} />
              </label>
              <label className="field">
                <span>Avisar con (dias)</span>
                <input
                  max={31}
                  min={0}
                  onChange={(event) => setConfigDraft({ ...configDraft, dias_aviso: Number(event.target.value) })}
                  type="number"
                  value={configDraft.dias_aviso}
                />
              </label>
              <label className="field">
                <span>Tipo de planilla</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, tipo_planilla: event.target.value.toUpperCase().slice(0, 2) })} value={configDraft.tipo_planilla} />
              </label>
              <label className="field span-all">
                <span>Nota de la certificacion</span>
                <input onChange={(event) => setConfigDraft({ ...configDraft, nota_certificado: event.target.value })} value={configDraft.nota_certificado ?? ""} />
              </label>
            </div>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              Fecha limite: {businessDayForNit(configDraft.nit)}° dia habil del mes siguiente al periodo (segun los dos ultimos digitos del NIT, {configDraft.nit.slice(-2)}),
              descontando sabados, domingos y festivos. Ejemplo: {periodLabel(today.slice(0, 7))} vence el {dueDateForPeriod(today.slice(0, 7), configDraft.nit)}.
            </p>

            <div className="data-table-wrap">
              <table className="summary-table">
                <thead>
                  <tr>
                    <th>Anio</th>
                    <th>Salario minimo</th>
                    <th>Pension</th>
                    <th>Salud</th>
                    <th>Caja (si aplica)</th>
                  </tr>
                </thead>
                <tbody>
                  {paramDraft.map((row, index) => (
                    <tr key={row.anio}>
                      <td>{row.anio}</td>
                      <td>
                        <input
                          className="input-compact"
                          inputMode="numeric"
                          onChange={(event) => setParamDraft(paramDraft.map((item, i) => (i === index ? { ...item, smmlv: parseMoney(event.target.value) } : item)))}
                          value={moneyInput(row.smmlv)}
                        />
                      </td>
                      {(["tarifa_pension", "tarifa_salud", "tarifa_ccf"] as const).map((key) => (
                        <td key={key}>
                          <input
                            className="input-compact"
                            onChange={(event) =>
                              setParamDraft(paramDraft.map((item, i) => (i === index ? { ...item, [key]: Number(event.target.value.replace(",", ".")) / 100 } : item)))
                            }
                            step="0.01"
                            style={{ width: 80 }}
                            type="number"
                            value={Number((row[key] * 100).toFixed(3))}
                          />{" "}
                          %
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="toolbar">
              <button
                className="ghost-button small-button"
                onClick={() => {
                  const last = [...paramDraft].sort((a, b) => b.anio - a.anio)[0];
                  if (!last) return;
                  setParamDraft([...paramDraft, { ...last, anio: last.anio + 1, notas: null }]);
                }}
                type="button"
              >
                + Agregar anio
              </button>
              <span className="spacer" />
              <button className="accent-button primary-button" disabled={busy} onClick={() => void saveConfig()} type="button">
                Guardar configuracion
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {workerEdit ? (
        <div className="drawer-backdrop" onClick={(event) => event.target === event.currentTarget && setWorkerEdit(null)}>
          <aside className="drawer">
            <div className="drawer__head">
              <div>
                <p className="eyebrow">{workerEdit.id ? "Editar trabajador" : "Nuevo trabajador"}</p>
                <h2>{workerEdit.nombres || workerEdit.apellidos ? `${workerEdit.nombres} ${workerEdit.apellidos}` : "Datos para la PILA"}</h2>
              </div>
              <button className="icon-button" onClick={() => setWorkerEdit(null)} type="button">
                ✕
              </button>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>Tipo doc.</span>
                <select className="select-field" onChange={(event) => setWorkerEdit({ ...workerEdit, tipo_documento: event.target.value })} value={workerEdit.tipo_documento}>
                  {["CC", "CE", "PT", "PA", "TI"].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Documento</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, documento: event.target.value })} value={workerEdit.documento} />
              </label>
              <label className="field">
                <span>Apellidos</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, apellidos: event.target.value })} value={workerEdit.apellidos} />
              </label>
              <label className="field">
                <span>Nombres</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, nombres: event.target.value })} value={workerEdit.nombres} />
              </label>
              <label className="field">
                <span>Vinculacion</span>
                <select
                  className="select-field"
                  onChange={(event) => setWorkerEdit({ ...workerEdit, vinculacion: event.target.value as WorkerDraft["vinculacion"] })}
                  value={workerEdit.vinculacion}
                >
                  <option value="FIJO">Fijo (todos los meses)</option>
                  <option value="OCASIONAL">Ocasional (dias variables)</option>
                </select>
              </label>
              <label className="field">
                <span>Dias habituales al mes</span>
                <input
                  max={30}
                  min={1}
                  onChange={(event) => setWorkerEdit({ ...workerEdit, dias_habituales: Math.max(1, Math.min(30, Number(event.target.value) || 1)) })}
                  type="number"
                  value={workerEdit.dias_habituales}
                />
              </label>
              <label className="field">
                <span>Cargo</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, cargo: event.target.value })} value={workerEdit.cargo} />
              </label>
              <label className="field">
                <span>Conductor en la plataforma</span>
                <select className="select-field" onChange={(event) => setWorkerEdit({ ...workerEdit, conductor_id: event.target.value })} value={workerEdit.conductor_id}>
                  <option value="">No vinculado</option>
                  {drivers.map((driver) => (
                    <option key={driver.id} value={driver.id}>
                      {driver.nombre_completo}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>EPS</span>
                <input list="ss-eps" onChange={(event) => setWorkerEdit({ ...workerEdit, eps: event.target.value })} value={workerEdit.eps} />
                <datalist id="ss-eps">
                  {EPS_OPTIONS.map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>Fondo de pension</span>
                <input
                  disabled={!workerEdit.cotiza_pension}
                  list="ss-afp"
                  onChange={(event) => setWorkerEdit({ ...workerEdit, afp: event.target.value })}
                  value={workerEdit.cotiza_pension ? workerEdit.afp : "No cotiza"}
                />
                <datalist id="ss-afp">
                  {AFP_OPTIONS.map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
              </label>
              <label className="check-option">
                <input checked={workerEdit.cotiza_pension} onChange={(event) => setWorkerEdit({ ...workerEdit, cotiza_pension: event.target.checked })} type="checkbox" /> Cotiza
                pension
              </label>
              <label className="check-option">
                <input checked={workerEdit.cotiza_ccf} onChange={(event) => setWorkerEdit({ ...workerEdit, cotiza_ccf: event.target.checked })} type="checkbox" /> Aporta a caja de
                compensacion
              </label>
              <label className="field">
                <span>Clase de riesgo ARL</span>
                <select className="select-field" onChange={(event) => setWorkerEdit({ ...workerEdit, clase_riesgo: Number(event.target.value) })} value={workerEdit.clase_riesgo}>
                  {[1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>
                      Clase {value} · {(ARL_RATES[value] * 100).toFixed(3)}%
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>IBC mensual (vacio = salario minimo)</span>
                <input inputMode="numeric" onChange={(event) => setWorkerEdit({ ...workerEdit, ibc_mensual: moneyInput(parseMoney(event.target.value)) })} placeholder="Salario minimo" value={workerEdit.ibc_mensual} />
              </label>
              <label className="field span-2">
                <span>Tipo de cotizante (plantilla Aportes en Linea)</span>
                <input list="ss-tipos" onChange={(event) => setWorkerEdit({ ...workerEdit, tipo_cotizante: event.target.value })} value={workerEdit.tipo_cotizante} />
                <datalist id="ss-tipos">
                  {COTIZANTE_TYPES.map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>Fecha de ingreso</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, fecha_ingreso: event.target.value })} type="date" value={workerEdit.fecha_ingreso} />
              </label>
              <label className="field">
                <span>Fecha de retiro</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, fecha_retiro: event.target.value })} type="date" value={workerEdit.fecha_retiro} />
              </label>
              <label className="field">
                <span>Telefono</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, telefono: event.target.value })} value={workerEdit.telefono} />
              </label>
              <label className="field">
                <span>Correo</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, correo: event.target.value })} type="email" value={workerEdit.correo} />
              </label>
              <label className="check-option">
                <input checked={workerEdit.activo} onChange={(event) => setWorkerEdit({ ...workerEdit, activo: event.target.checked })} type="checkbox" /> Activo (se incluye en
                el estimado)
              </label>
              <label className="field span-all">
                <span>Notas</span>
                <input onChange={(event) => setWorkerEdit({ ...workerEdit, notas: event.target.value })} value={workerEdit.notas} />
              </label>
            </div>
            <div className="drawer__foot">
              <button className="ghost-button" onClick={() => setWorkerEdit(null)} type="button">
                Cancelar
              </button>
              <button className="accent-button primary-button" disabled={busy} onClick={() => void saveWorker()} type="button">
                Guardar trabajador
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {planillaEdit ? (
        <div className="drawer-backdrop" onClick={(event) => event.target === event.currentTarget && !busy && setPlanillaEdit(null)}>
          <aside className="drawer drawer--wide">
            <div className="drawer__head">
              <div>
                <p className="eyebrow">{planillaEdit.id ? "Editar planilla" : "Registrar pago de seguridad social"}</p>
                <h2>{planillaEdit.periodo ? periodLabel(planillaEdit.periodo) : "Planilla PILA"}</h2>
              </div>
              <button className="icon-button" disabled={busy} onClick={() => setPlanillaEdit(null)} type="button">
                ✕
              </button>
            </div>

            <label className="upload-drop">
              <input
                accept="application/pdf"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void readPdf(file);
                  event.target.value = "";
                }}
                type="file"
              />
              <strong>{planillaEdit.file ? `📄 ${planillaEdit.file.name}` : planillaEdit.pdf_path ? "📄 PDF cargado · cambiar" : "📄 Seleccionar el PDF de la planilla"}</strong>
              <span className="muted">Planilla Resumen de Aportes en Linea. Los datos se llenan solos; revisalos antes de guardar.</span>
            </label>
            {busy ? <p className="muted">Procesando...</p> : null}
            {planillaEdit.advertencias.map((text) => (
              <p className="admin-alert admin-alert--warn" key={text}>
                {text}
              </p>
            ))}
            {planillaEdit.nitPdf && planillaEdit.nitPdf !== data.config.nit ? (
              <p className="admin-alert admin-alert--danger">
                El NIT del PDF ({planillaEdit.nitPdf}) no coincide con el de la empresa ({data.config.nit}). Verifica que sea la planilla correcta.
              </p>
            ) : null}
            {planillaEdit.razonSocialPdf && planillaEdit.razonSocialPdf.toUpperCase() !== data.config.razon_social.toUpperCase() ? (
              <p className="admin-alert admin-alert--warn">
                En la planilla la razon social es &quot;{planillaEdit.razonSocialPdf}&quot; y en la configuracion es &quot;{data.config.razon_social}&quot;. La certificacion usa la
                de la configuracion.{" "}
                <button
                  className="link-button"
                  onClick={() => {
                    setConfigDraft({ ...configDraft, razon_social: planillaEdit.razonSocialPdf as string });
                    setMessage({ tone: "warn", text: "Razon social copiada de la planilla. Guardala en Certificados y configuracion." });
                  }}
                  type="button"
                >
                  Usar la de la planilla
                </button>
              </p>
            ) : null}
            {!planillaEdit.id && data.planillas.some((row) => row.periodo === planillaEdit.periodo) ? (
              <p className="admin-alert admin-alert--warn">
                Ya hay una planilla registrada para {periodLabel(planillaEdit.periodo)}. Guarda esta solo si es una planilla adicional o de correccion.
              </p>
            ) : null}

            <div className="form-grid">
              <label className="field">
                <span>Periodo salud</span>
                <input
                  onChange={(event) =>
                    setPlanillaEdit({ ...planillaEdit, periodo: event.target.value, fecha_limite: event.target.value ? dueDateForPeriod(event.target.value, data.config.nit) : "" })
                  }
                  type="month"
                  value={planillaEdit.periodo}
                />
              </label>
              <label className="field">
                <span>Periodo pension</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, periodo_pension: event.target.value })} type="month" value={planillaEdit.periodo_pension} />
              </label>
              <label className="field">
                <span>No. planilla</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, numero_planilla: event.target.value })} value={planillaEdit.numero_planilla} />
              </label>
              <label className="field">
                <span>Clave de pago</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, clave_pago: event.target.value })} value={planillaEdit.clave_pago} />
              </label>
              <label className="field">
                <span>Fecha de pago</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, fecha_pago: event.target.value })} type="date" value={planillaEdit.fecha_pago} />
              </label>
              <label className="field">
                <span>Fecha limite</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, fecha_limite: event.target.value })} type="date" value={planillaEdit.fecha_limite} />
              </label>
              <label className="field">
                <span>Banco</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, banco: event.target.value })} value={planillaEdit.banco} />
              </label>
              <label className="field">
                <span>Dias de mora</span>
                <input min={0} onChange={(event) => setPlanillaEdit({ ...planillaEdit, dias_mora: Number(event.target.value) || 0 })} type="number" value={planillaEdit.dias_mora} />
              </label>
              {(
                [
                  ["total_pension", "Pension"],
                  ["total_salud", "Salud"],
                  ["total_arl", "ARL"],
                  ["total_ccf", "Caja (CCF)"],
                  ["total_parafiscales", "SENA / ICBF"],
                  ["intereses_mora", "Intereses de mora"]
                ] as Array<[keyof PlanillaDraft, string]>
              ).map(([key, label]) => (
                <label className="field" key={key}>
                  <span>{label}</span>
                  <input
                    inputMode="numeric"
                    onChange={(event) => setPlanillaEdit({ ...planillaEdit, [key]: moneyInput(parseMoney(event.target.value)) })}
                    placeholder="$ 0"
                    value={planillaEdit[key] as string}
                  />
                </label>
              ))}
              <label className="field span-2">
                <span>Valor total pagado</span>
                <input
                  inputMode="numeric"
                  onChange={(event) => setPlanillaEdit({ ...planillaEdit, valor_total: moneyInput(parseMoney(event.target.value)) })}
                  placeholder="$ 0"
                  style={{ fontWeight: 700 }}
                  value={planillaEdit.valor_total}
                />
              </label>
              <label className="field span-all">
                <span>Observaciones</span>
                <input onChange={(event) => setPlanillaEdit({ ...planillaEdit, observaciones: event.target.value })} value={planillaEdit.observaciones} />
              </label>
            </div>

            <div className="stack-sm">
              <div className="toolbar">
                <strong>Trabajadores en la planilla ({planillaEdit.detalle.length})</strong>
                <span className="spacer" />
                {planillaEdit.origen === "MANUAL" ? (
                  <button className="ghost-button small-button" onClick={useEstimateAsDetail} type="button">
                    Usar el estimado del periodo
                  </button>
                ) : null}
              </div>
              {planillaEdit.detalle.length ? (
                <div className="data-table-wrap">
                  <table className="summary-table">
                    <thead>
                      <tr>
                        <th>Trabajador</th>
                        <th>Dias</th>
                        <th>IBC</th>
                        <th>Pension</th>
                        <th>Salud</th>
                        <th>ARL</th>
                        <th>Total</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {planillaEdit.detalle.map((row, index) => {
                        const known = data.workers.find((worker) => worker.documento === row.documento);
                        return (
                          <tr key={`${row.documento}-${index}`}>
                            <td>
                              {row.nombre}
                              <br />
                              <span className="muted">
                                {row.tipo_documento} {row.documento} {known ? "" : "· se creara como trabajador nuevo"}
                                {row.novedades ? ` · ${row.novedades}` : ""}
                              </span>
                            </td>
                            <td>{row.dias}</td>
                            <td>{formatCOP(row.ibc)}</td>
                            <td>{formatCOP(row.aporte_pension)}</td>
                            <td>{formatCOP(row.aporte_salud)}</td>
                            <td>{formatCOP(row.aporte_arl)}</td>
                            <td>
                              <strong>{formatCOP(row.total)}</strong>
                            </td>
                            <td>
                              <button
                                className="link-button"
                                onClick={() => setPlanillaEdit({ ...planillaEdit, detalle: planillaEdit.detalle.filter((_, i) => i !== index) })}
                                type="button"
                              >
                                Quitar
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">
                  {planillaEdit.id ? "Sin cambios en el detalle." : "Sin detalle. Con el PDF se llena solo; si registras a mano puedes usar el estimado del periodo."}
                </p>
              )}
            </div>

            <div className="drawer__foot">
              <span className="muted">Al guardar se crea o actualiza el gasto en Costos y gastos (categoria Seguridad social).</span>
              <span className="spacer" />
              <button className="ghost-button" disabled={busy} onClick={() => setPlanillaEdit(null)} type="button">
                Cancelar
              </button>
              <button className="accent-button primary-button" disabled={busy} onClick={() => void savePlanilla()} type="button">
                {busy ? "Guardando..." : "Guardar planilla"}
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      <p className="muted" style={{ fontSize: "0.82rem" }}>
        Tarifas de referencia: pension 16%, salud 12,5% y ARL clase IV 4,35% (las mismas de la planilla de enero). Cuando cambie el salario minimo, actualizalo en
        Certificados y configuracion. El periodo actual vence en {daysUntil(today, dueDateForPeriod(today.slice(0, 7), data.config.nit))} dias.
      </p>
    </div>
  );
}
