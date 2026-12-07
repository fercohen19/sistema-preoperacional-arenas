"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeAlerts,
  daysBetween,
  DOCUMENT_LABEL,
  DOCUMENT_NOTICE_DAYS,
  formatDateEs,
  monthLabel,
  monthlyCompliance,
  summarizeAlerts,
  type Alert,
  type DocumentRow,
  type PlanRule,
  type Severity
} from "@/lib/maintenance-alerts";
import { loadControlData, writeCachedSummary, type ControlData } from "@/lib/maintenance-data";
import { authedFetch } from "@/lib/api-client";
import { friendlyDbError, moneyInput, parseMoney } from "@/lib/services";
import { supabase } from "@/lib/supabase";

type Tab = "alertas" | "cumplimiento" | "documentos" | "reglas";

const SEVERITY_LABEL: Record<Severity, [string, string]> = {
  VENCIDO: ["Vencido", "status-pill--danger"],
  PROXIMO: ["Proximo", "status-pill--warn"],
  AL_DIA: ["Al dia", "status-pill--ok"]
};

const CATEGORY_LABEL: Record<string, string> = {
  PREVENTIVO: "Preventivo",
  REVISION: "Revision mensual",
  HALLAZGO: "Hallazgo",
  DOCUMENTO: "Documento",
  PROGRAMADO: "Programado",
  LICENCIA: "Licencia",
  SEGURIDAD_SOCIAL: "Seguridad social"
};

const DOC_TYPES = Object.keys(DOCUMENT_LABEL);

type DocDraft = {
  vehiculo_id: string;
  tipo: string;
  numero: string;
  entidad: string;
  fecha_expedicion: string;
  fecha_vencimiento: string;
  valor: string;
  responsable: string;
  observaciones: string;
};

type PlanDraft = {
  id: string;
  nombre: string;
  tipo_registro: "PREVENTIVO" | "REVISION";
  frecuencia: "CADA_N_MESES" | "DIA_DEL_MES";
  intervalo_meses: string;
  dia_mes: string;
  intervalo_km: string;
  dias_aviso: string;
  vehiculo_id: string;
  responsable: string;
  incluye: string;
  activo: boolean;
};

const planToDraft = (plan?: PlanRule): PlanDraft => ({
  id: plan?.id ?? "",
  nombre: plan?.nombre ?? "",
  tipo_registro: plan?.tipo_registro ?? "PREVENTIVO",
  frecuencia: plan?.frecuencia ?? "CADA_N_MESES",
  intervalo_meses: plan?.intervalo_meses?.toString() ?? "2",
  dia_mes: plan?.dia_mes?.toString() ?? "29",
  intervalo_km: plan?.intervalo_km?.toString() ?? "",
  dias_aviso: plan?.dias_aviso?.toString() ?? "7",
  vehiculo_id: plan?.vehiculo_id ?? "",
  responsable: plan?.responsable ?? "",
  incluye: plan?.incluye ?? "",
  activo: plan?.activo ?? true
});

function describePlan(plan: Pick<PlanRule, "frecuencia" | "intervalo_meses" | "dia_mes" | "intervalo_km" | "dias_aviso">) {
  const base =
    plan.frecuencia === "CADA_N_MESES"
      ? `Cada ${plan.intervalo_meses} ${plan.intervalo_meses === 1 ? "mes" : "meses"}`
      : `Todos los meses el dia ${plan.dia_mes}${(plan.dia_mes ?? 0) > 28 ? " (en febrero, el ultimo dia)" : ""}`;
  return `${base}${plan.intervalo_km ? ` o cada ${plan.intervalo_km.toLocaleString("es-CO")} km, lo que ocurra primero` : ""} · avisa ${plan.dias_aviso} dia(s) antes`;
}

type Contact = { conductorId: string; nombre: string; celular: string | null };

/** Numero colombiano para wa.me: 3001234567 -> 573001234567. */
function whatsappNumber(phone: string | null) {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("3")) return `57${digits}`;
  if (digits.length === 12 && digits.startsWith("57")) return digits;
  return "";
}

function whatsappLink(alert: Alert, contact?: Contact) {
  const label = alert.documentoTipo ? DOCUMENT_LABEL[alert.documentoTipo] ?? alert.titulo : alert.titulo;
  const greeting = contact ? `Hola ${contact.nombre.split(" ")[0]},` : "Hola,";
  const status =
    alert.severidad === "VENCIDO" ? "esta VENCIDO" : alert.diasRestantes !== null ? `vence en ${alert.diasRestantes} dia(s)` : "esta pendiente";
  const text = `${greeting} recordatorio de Arenas Transporte: ${label}${alert.placa ? ` del vehiculo ${alert.placa}` : ""} ${status}. ${alert.detalle}`;
  const number = whatsappNumber(contact?.celular ?? null);
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

type Recipient = { id: string; nombre: string; email: string; nivel: "TODAS" | "VENCIDAS"; activo: boolean };
type Delivery = { id: string; enviado_at: string; origen: string; destinatarios: string[]; vencidas: number; proximas: number; ok: boolean; mensaje: string | null };

function EmailDigestCard() {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [draft, setDraft] = useState({ nombre: "", email: "", nivel: "TODAS" as Recipient["nivel"] });
  const [testEmail, setTestEmail] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    const [r, d] = await Promise.all([
      supabase.from("alertas_destinatarios").select("id, nombre, email, nivel, activo").order("nombre"),
      supabase.from("alertas_envios").select("id, enviado_at, origen, destinatarios, vencidas, proximas, ok, mensaje").order("enviado_at", { ascending: false }).limit(5)
    ]);
    if (r.error) setNote({ ok: false, text: friendlyDbError(r.error.message).replace("2026-11-25_modulo_servicios_y_rutas.sql", "2026-12-07b_alertas_por_correo.sql") });
    setRecipients((r.data ?? []) as Recipient[]);
    setDeliveries((d.data ?? []) as Delivery[]);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    if (!supabase) return;
    const email = draft.email.trim().toLowerCase();
    if (!draft.nombre.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setNote({ ok: false, text: "Escribe el nombre y un correo valido." });
      return;
    }
    const { error } = await supabase.from("alertas_destinatarios").insert({ nombre: draft.nombre.trim(), email, nivel: draft.nivel });
    if (error) {
      setNote({ ok: false, text: /duplicate|unique/i.test(error.message) ? "Ese correo ya esta en la lista." : friendlyDbError(error.message) });
      return;
    }
    setDraft({ nombre: "", email: "", nivel: "TODAS" });
    setNote({ ok: true, text: `${email} recibira el resumen diario.` });
    await load();
  };

  const update = async (recipient: Recipient, patch: Partial<Recipient>) => {
    if (!supabase) return;
    await supabase.from("alertas_destinatarios").update(patch).eq("id", recipient.id);
    await load();
  };

  const remove = async (recipient: Recipient) => {
    if (!supabase || !window.confirm(`Quitar a ${recipient.email} del resumen diario?`)) return;
    await supabase.from("alertas_destinatarios").delete().eq("id", recipient.id);
    await load();
  };

  const send = async (accion: "prueba" | "enviar") => {
    setBusy(accion);
    setNote(null);
    const { data } = await authedFetch<{ ok?: boolean; mensaje?: string }>("/api/alertas/correo", {
      method: "POST",
      body: JSON.stringify({ accion, email: testEmail })
    });
    setBusy("");
    setNote({ ok: Boolean(data.ok), text: data.mensaje ?? (data.ok ? "Listo." : "No fue posible enviar.") });
    await load();
  };

  return (
    <article className="table-card stack-md">
      <div className="section-title-row">
        <div>
          <p className="eyebrow">Correo diario · 7:00 a. m.</p>
          <h2>Quienes reciben las alertas por correo</h2>
          <p className="muted">
            Se envia desde el correo corporativo cada manana, solo si hay alertas vencidas o proximas. Cada persona puede recibir
            todo el resumen o solo lo vencido.
          </p>
        </div>
      </div>
      {note ? <p className={note.ok ? "admin-alert" : "admin-alert admin-alert--danger"}>{note.text}</p> : null}
      <div className="form-grid">
        <label className="field">
          <span>Nombre</span>
          <input onChange={(event) => setDraft({ ...draft, nombre: event.target.value })} value={draft.nombre} />
        </label>
        <label className="field">
          <span>Correo</span>
          <input inputMode="email" onChange={(event) => setDraft({ ...draft, email: event.target.value })} value={draft.email} />
        </label>
        <label className="field">
          <span>Recibe</span>
          <select className="select-field" onChange={(event) => setDraft({ ...draft, nivel: event.target.value as Recipient["nivel"] })} value={draft.nivel}>
            <option value="TODAS">Vencidas y proximas</option>
            <option value="VENCIDAS">Solo vencidas</option>
          </select>
        </label>
      </div>
      <div className="action-row">
        <button className="primary-button small-button" onClick={() => void add()} type="button">
          + Agregar destinatario
        </button>
      </div>
      {recipients.length ? (
        <div className="stack-sm">
          {recipients.map((recipient) => (
            <div className="table-row compact" key={recipient.id}>
              <div>
                <strong>{recipient.nombre}</strong>
                <p className="muted">
                  {recipient.email} · {recipient.nivel === "TODAS" ? "Vencidas y proximas" : "Solo vencidas"}
                </p>
              </div>
              <div className="action-row">
                <label className="check-option">
                  <input checked={recipient.activo} onChange={(event) => void update(recipient, { activo: event.target.checked })} type="checkbox" />
                  Activo
                </label>
                <button className="icon-button" onClick={() => void remove(recipient)} title="Quitar" type="button">
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">Aun no hay destinatarios.</p>
      )}
      <div className="action-row">
        <input className="input" onChange={(event) => setTestEmail(event.target.value)} placeholder="correo para la prueba" style={{ maxWidth: 260 }} value={testEmail} />
        <button className="ghost-button small-button" disabled={Boolean(busy) || !testEmail} onClick={() => void send("prueba")} type="button">
          {busy === "prueba" ? "Enviando..." : "Enviar prueba"}
        </button>
        <button className="secondary-button small-button" disabled={Boolean(busy) || !recipients.length} onClick={() => void send("enviar")} type="button">
          {busy === "enviar" ? "Enviando..." : "Enviar resumen ahora"}
        </button>
      </div>
      {deliveries.length ? (
        <div className="stack-sm">
          <span className="field-hint">Ultimos envios</span>
          {deliveries.map((row) => (
            <div className="table-row compact" key={row.id}>
              <div>
                <strong>
                  {new Date(row.enviado_at).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })}
                </strong>
                <p className="muted">{row.mensaje}</p>
              </div>
              <span className={`status-pill ${row.ok ? "status-pill--ok" : "status-pill--danger"}`}>
                {row.origen === "CRON" ? "Automatico" : row.origen === "PRUEBA" ? "Prueba" : "Manual"}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function maintenanceLink(alert: Alert) {
  const params = new URLSearchParams();
  if (alert.vehiculoId) params.set("vehiculo", alert.vehiculoId);
  if (alert.tipoRegistro) params.set("tipo", alert.tipoRegistro);
  if (alert.planId) params.set("plan", alert.planId);
  return `/admin/mantenimientos?${params.toString()}`;
}

export function MaintenanceAlertsPanel() {
  const [tab, setTab] = useState<Tab>("alertas");
  const [data, setData] = useState<ControlData | null>(null);
  const [severityFilter, setSeverityFilter] = useState<"PENDIENTES" | Severity | "TODAS">("PENDIENTES");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [vehicleFilter, setVehicleFilter] = useState("");
  const [docDraft, setDocDraft] = useState<DocDraft | null>(null);
  const [planDraft, setPlanDraft] = useState<PlanDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "danger" | "warn"; text: string } | null>(null);

  const [contacts, setContacts] = useState<{ byVehicle: Record<string, Contact[]>; byDriver: Record<string, Contact> }>({ byVehicle: {}, byDriver: {} });

  const load = useCallback(async () => {
    const result = await loadControlData({ includeDrivers: true });
    setData(result);
    if (supabase) {
      const [assignments, drivers] = await Promise.all([
        supabase.from("asignaciones_vehiculo_conductor").select("vehiculo_id, conductor_id").eq("activa", true),
        supabase.from("conductores").select("id, nombre_completo, celular").eq("estado", "ACTIVO")
      ]);
      const byDriver: Record<string, Contact> = {};
      ((drivers.data ?? []) as Array<{ id: string; nombre_completo: string; celular: string | null }>).forEach((row) => {
        byDriver[row.id] = { conductorId: row.id, nombre: row.nombre_completo, celular: row.celular };
      });
      const byVehicle: Record<string, Contact[]> = {};
      ((assignments.data ?? []) as Array<{ vehiculo_id: string; conductor_id: string }>).forEach((row) => {
        if (byDriver[row.conductor_id]) byVehicle[row.vehiculo_id] = [...(byVehicle[row.vehiculo_id] ?? []), byDriver[row.conductor_id]];
      });
      setContacts({ byVehicle, byDriver });
    }
    if (result.error) setMessage({ tone: "danger", text: result.error });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const alerts = useMemo(() => (data ? computeAlerts(data) : []), [data]);
  const summary = useMemo(() => summarizeAlerts(alerts), [alerts]);

  useEffect(() => {
    if (data && !data.error) writeCachedSummary(summary);
  }, [data, summary]);

  const visibleAlerts = alerts.filter(
    (alert) =>
      (severityFilter === "TODAS" ||
        (severityFilter === "PENDIENTES" ? alert.severidad !== "AL_DIA" : alert.severidad === severityFilter)) &&
      (!categoryFilter || alert.categoria === categoryFilter || (categoryFilter === "REVISION" && alert.categoria === "HALLAZGO")) &&
      (!vehicleFilter || alert.vehiculoId === vehicleFilter)
  );

  const activeVehicles = data?.vehicles.filter((vehicle) => vehicle.estado === "ACTIVO") ?? [];
  const vehiclesOk = activeVehicles.filter(
    (vehicle) => !alerts.some((alert) => alert.vehiculoId === vehicle.id && alert.severidad === "VENCIDO")
  ).length;
  const monthlyPlans = useMemo(() => (data?.plans ?? []).filter((plan) => plan.activo && plan.frecuencia === "DIA_DEL_MES"), [data]);
  const intervalPlans = useMemo(() => (data?.plans ?? []).filter((plan) => plan.activo && plan.frecuencia === "CADA_N_MESES"), [data]);
  const compliance = useMemo(() => (data ? monthlyPlans.map((plan) => ({ plan, ...monthlyCompliance(data, plan, 6) })) : []), [data, monthlyPlans]);

  const plate = (id: string | null) => data?.vehicles.find((vehicle) => vehicle.id === id)?.placa ?? "";

  const openDoc = (vehiculoId: string, tipo: string) => {
    const current = data?.documents
      .filter((doc) => doc.vehiculo_id === vehiculoId && doc.tipo === tipo)
      .sort((a, b) => b.fecha_vencimiento.localeCompare(a.fecha_vencimiento))[0];
    setDocDraft({
      vehiculo_id: vehiculoId,
      tipo,
      numero: "",
      entidad: current?.entidad ?? "",
      fecha_expedicion: data?.today ?? "",
      fecha_vencimiento: "",
      valor: "",
      responsable: current?.responsable ?? "",
      observaciones: ""
    });
  };

  const saveDoc = async () => {
    if (!supabase || !docDraft) return;
    if (!docDraft.vehiculo_id || !docDraft.fecha_vencimiento) {
      setMessage({ tone: "danger", text: "Elige el vehiculo y la fecha de vencimiento." });
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("vehiculo_documentos").insert({
      vehiculo_id: docDraft.vehiculo_id,
      tipo: docDraft.tipo,
      numero: docDraft.numero.trim() || null,
      entidad: docDraft.entidad.trim() || null,
      fecha_expedicion: docDraft.fecha_expedicion || null,
      fecha_vencimiento: docDraft.fecha_vencimiento,
      valor: docDraft.valor ? parseMoney(docDraft.valor) : null,
      responsable: docDraft.responsable.trim() || null,
      observaciones: docDraft.observaciones.trim() || null
    });
    setBusy(false);
    if (error) {
      setMessage({ tone: "danger", text: friendlyDbError(error.message) });
      return;
    }
    setMessage({ tone: "ok", text: `${DOCUMENT_LABEL[docDraft.tipo]} de ${plate(docDraft.vehiculo_id)} registrado. Vence ${formatDateEs(docDraft.fecha_vencimiento)}.` });
    setDocDraft(null);
    await load();
  };

  const deleteDoc = async (doc: DocumentRow) => {
    if (!supabase || !window.confirm(`Eliminar el registro de ${DOCUMENT_LABEL[doc.tipo]} que vence el ${formatDateEs(doc.fecha_vencimiento)}?`)) return;
    const { error } = await supabase.from("vehiculo_documentos").delete().eq("id", doc.id);
    if (error) setMessage({ tone: "danger", text: friendlyDbError(error.message) });
    else await load();
  };

  const savePlan = async () => {
    if (!supabase || !planDraft) return;
    if (!planDraft.nombre.trim()) {
      setMessage({ tone: "danger", text: "La regla necesita un nombre." });
      return;
    }
    const meses = Number(planDraft.intervalo_meses);
    const dia = Number(planDraft.dia_mes);
    if (planDraft.frecuencia === "CADA_N_MESES" && !(meses >= 1 && meses <= 24)) {
      setMessage({ tone: "danger", text: "El intervalo debe estar entre 1 y 24 meses." });
      return;
    }
    if (planDraft.frecuencia === "DIA_DEL_MES" && !(dia >= 1 && dia <= 31)) {
      setMessage({ tone: "danger", text: "El dia del mes debe estar entre 1 y 31." });
      return;
    }
    setBusy(true);
    const row = {
      nombre: planDraft.nombre.trim(),
      tipo_registro: planDraft.tipo_registro,
      frecuencia: planDraft.frecuencia,
      intervalo_meses: planDraft.frecuencia === "CADA_N_MESES" ? meses : null,
      dia_mes: planDraft.frecuencia === "DIA_DEL_MES" ? dia : null,
      intervalo_km: planDraft.intervalo_km ? Number(planDraft.intervalo_km.replace(/\D/g, "")) : null,
      dias_aviso: Math.min(Math.max(Number(planDraft.dias_aviso) || 0, 0), 60),
      vehiculo_id: planDraft.vehiculo_id || null,
      responsable: planDraft.responsable.trim() || null,
      incluye: planDraft.incluye.trim() || null,
      activo: planDraft.activo,
      updated_at: new Date().toISOString()
    };
    const { error } = planDraft.id
      ? await supabase.from("planes_mantenimiento").update(row).eq("id", planDraft.id)
      : await supabase.from("planes_mantenimiento").insert(row);
    setBusy(false);
    if (error) {
      setMessage({ tone: "danger", text: friendlyDbError(error.message) });
      return;
    }
    setPlanDraft(null);
    setMessage({ tone: "ok", text: "Regla guardada. Las alertas se recalcularon." });
    await load();
  };

  const exportExcel = async () => {
    if (!data) return;
    const XLSX = await import("xlsx");
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        alerts.map((alert) => ({
          Estado: SEVERITY_LABEL[alert.severidad][0],
          Tipo: CATEGORY_LABEL[alert.categoria],
          Placa: alert.placa,
          Alerta: alert.titulo,
          Detalle: alert.detalle,
          "Fecha limite": alert.fechaLimite ?? "",
          "Dias restantes": alert.diasRestantes ?? "",
          "Km restantes": alert.kmRestantes ?? "",
          Responsable: alert.responsable ?? ""
        }))
      ),
      "Alertas"
    );
    compliance.forEach(({ plan, months, rows }) => {
      XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.json_to_sheet(
          rows.map(({ vehicle, cells }) => ({
            Placa: vehicle.placa,
            ...Object.fromEntries(
              months.map((key) => [
                monthLabel(key),
                cells[key].estado === "CUMPLIDA"
                  ? `Cumplida ${cells[key].fecha ?? ""}`
                  : cells[key].estado === "CON_HALLAZGOS"
                    ? `Con hallazgos ${cells[key].fecha ?? ""}`
                    : cells[key].estado === "PENDIENTE"
                      ? "Pendiente"
                      : cells[key].estado === "SIN_DATO"
                        ? "Sin seguimiento"
                        : "No realizada"
              ])
            )
          }))
        ),
        `Cumplimiento ${plan.dia_mes}`.slice(0, 31)
      );
    });
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        data.maintenances.map((row) => ({
          Fecha: row.fecha,
          Placa: plate(row.vehiculo_id),
          Tipo: row.tipo,
          Asunto: row.asunto,
          Kilometraje: row.kilometraje_actual ?? "",
          "Proxima fecha": row.proxima_fecha ?? "",
          "Proximo km": row.proximo_kilometraje ?? "",
          Responsable: row.responsable ?? "",
          Resultado: row.resultado_revision ?? ""
        }))
      ),
      "Historial"
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        data.documents.map((doc) => ({
          Placa: plate(doc.vehiculo_id),
          Documento: DOCUMENT_LABEL[doc.tipo] ?? doc.tipo,
          Numero: doc.numero ?? "",
          Entidad: doc.entidad ?? "",
          Expedicion: doc.fecha_expedicion ?? "",
          Vencimiento: doc.fecha_vencimiento,
          "Dias para vencer": daysBetween(data.today, doc.fecha_vencimiento),
          Responsable: doc.responsable ?? ""
        }))
      ),
      "Documentos"
    );
    XLSX.writeFile(workbook, `arenas-control-mantenimiento-${data.today}.xlsx`);
  };

  if (!data) return <p className="muted">Calculando alertas...</p>;

  return (
    <div className="stack-lg">
      <div className="stats-grid">
        <article className="stat-card">
          <p className="eyebrow">Vencidas</p>
          <p className="stat-value" style={{ color: summary.vencidas ? "var(--danger)" : undefined }}>{summary.vencidas}</p>
          <p className="muted">Requieren accion ya</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Proximas</p>
          <p className="stat-value" style={{ color: summary.proximas ? "var(--gold-strong)" : undefined }}>{summary.proximas}</p>
          <p className="muted">Dentro del periodo de aviso</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Vehiculos al dia</p>
          <p className="stat-value">
            {vehiclesOk}/{activeVehicles.length}
          </p>
          <p className="muted">Sin alertas vencidas</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Cumplimiento revision</p>
          <p className="stat-value">{compliance[0] ? `${compliance[0].porcentaje}%` : "-"}</p>
          <p className="muted">Ultimos 6 meses</p>
        </article>
      </div>

      {message ? (
        <p className={`admin-alert ${message.tone === "danger" ? "admin-alert--danger" : message.tone === "warn" ? "admin-alert--warn" : ""}`}>{message.text}</p>
      ) : null}

      <div className="tabs" role="tablist">
        {(
          [
            ["alertas", `Alertas (${summary.total})`],
            ["cumplimiento", "Cumplimiento"],
            ["documentos", "SOAT y documentos"],
            ["reglas", "Recordatorios y correo"]
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button className={tab === key ? "tab is-active" : "tab"} key={key} onClick={() => setTab(key)} role="tab" type="button">
            {label}
          </button>
        ))}
      </div>

      {tab === "alertas" ? (
        <div className="stack-md">
          <div className="toolbar">
            <select className="select-field" onChange={(event) => setSeverityFilter(event.target.value as typeof severityFilter)} value={severityFilter}>
              <option value="PENDIENTES">Vencidas y proximas</option>
              <option value="VENCIDO">Solo vencidas</option>
              <option value="PROXIMO">Solo proximas</option>
              <option value="AL_DIA">Al dia</option>
              <option value="TODAS">Todas</option>
            </select>
            <select className="select-field" onChange={(event) => setCategoryFilter(event.target.value)} value={categoryFilter}>
              <option value="">Todos los tipos</option>
              <option value="PREVENTIVO">Mantenimiento preventivo</option>
              <option value="REVISION">Revision mensual</option>
              <option value="DOCUMENTO">SOAT y documentos</option>
              <option value="PROGRAMADO">Programado en registro</option>
              <option value="LICENCIA">Licencias de conduccion</option>
              <option value="SEGURIDAD_SOCIAL">Seguridad social (PILA)</option>
            </select>
            <select className="select-field" onChange={(event) => setVehicleFilter(event.target.value)} value={vehicleFilter}>
              <option value="">Todos los vehiculos</option>
              {activeVehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.placa}
                </option>
              ))}
            </select>
            <span className="spacer" />
            <button className="accent-button primary-button small-button" onClick={() => void exportExcel()} type="button">
              ⬇ Exportar Excel
            </button>
          </div>

          {visibleAlerts.length === 0 ? (
            <div className="empty-state">
              <strong>Todo al dia</strong>
              <span>No hay alertas con este filtro.</span>
            </div>
          ) : (
            <div className="alert-list">
              {visibleAlerts.map((alert) => (
                <article className={`alert-item alert-item--${alert.severidad}`} key={alert.key}>
                  <div className="alert-item__main">
                    <div className="action-row">
                      <span className={`status-pill ${SEVERITY_LABEL[alert.severidad][1]}`}>{SEVERITY_LABEL[alert.severidad][0]}</span>
                      <span className="chip">{CATEGORY_LABEL[alert.categoria]}</span>
                      {alert.placa ? <strong className="alert-item__plate">{alert.placa}</strong> : null}
                    </div>
                    <strong>{alert.titulo}</strong>
                    <p className="muted">{alert.detalle}</p>
                    {alert.responsable ? <p className="muted">Responsable: {alert.responsable}</p> : null}
                  </div>
                  <div className="alert-item__side">
                    {(() => {
                      const contact = alert.conductorId
                        ? contacts.byDriver[alert.conductorId]
                        : alert.vehiculoId
                          ? contacts.byVehicle[alert.vehiculoId]?.[0]
                          : undefined;
                      return (
                        <a
                          className="whatsapp-button"
                          href={whatsappLink(alert, contact)}
                          rel="noreferrer"
                          target="_blank"
                          title={contact ? `Enviar a ${contact.nombre}${contact.celular ? "" : " (sin celular registrado)"}` : "Elegir contacto en WhatsApp"}
                        >
                          WhatsApp{contact ? ` · ${contact.nombre.split(" ")[0]}` : ""}
                        </a>
                      );
                    })()}
                    {alert.diasRestantes !== null ? (
                      <span className="alert-item__days">
                        {alert.diasRestantes < 0 ? `${Math.abs(alert.diasRestantes)} d` : alert.diasRestantes === 0 ? "Hoy" : `${alert.diasRestantes} d`}
                        <small>{alert.diasRestantes < 0 ? "de retraso" : alert.diasRestantes === 0 ? "" : "restantes"}</small>
                      </span>
                    ) : null}
                    {alert.categoria === "DOCUMENTO" && alert.vehiculoId && alert.documentoTipo ? (
                      <button className="secondary-button small-button" onClick={() => openDoc(alert.vehiculoId as string, alert.documentoTipo as string)} type="button">
                        {alert.fechaLimite ? "Renovar" : "Registrar"}
                      </button>
                    ) : alert.categoria === "SEGURIDAD_SOCIAL" ? (
                      <Link className="secondary-button small-button" href="/admin/seguridad-social">
                        {alert.key.startsWith("ss-pdf-") ? "Cargar PDF" : "Registrar pago"}
                      </Link>
                    ) : alert.categoria === "LICENCIA" ? (
                      <Link className="ghost-button small-button" href="/admin/flota">
                        Actualizar
                      </Link>
                    ) : alert.vehiculoId ? (
                      <Link className="secondary-button small-button" href={maintenanceLink(alert)}>
                        Registrar {alert.tipoRegistro === "REVISION" ? "revision" : "mantenimiento"}
                      </Link>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {tab === "cumplimiento" ? (
        <div className="stack-lg">
          {compliance.map(({ plan, months, rows, porcentaje }) => (
            <article className="table-card stack-md" key={plan.id}>
              <div className="section-title-row">
                <div>
                  <p className="eyebrow">{describePlan(plan)}</p>
                  <h2>{plan.nombre}</h2>
                  {plan.incluye ? <p className="muted">Incluye: {plan.incluye}</p> : null}
                </div>
                <span className={`status-pill ${porcentaje >= 90 ? "status-pill--ok" : porcentaje >= 70 ? "status-pill--warn" : "status-pill--danger"}`}>
                  Cumplimiento {porcentaje}%
                </span>
              </div>
              <div className="data-table-wrap">
                <table className="summary-table compliance-table">
                  <thead>
                    <tr>
                      <th>Vehiculo</th>
                      {months.map((key) => (
                        <th key={key}>{monthLabel(key)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ vehicle, cells }) => (
                      <tr key={vehicle.id}>
                        <td>
                          <strong>{vehicle.placa}</strong>
                        </td>
                        {months.map((key) => {
                          const cell = cells[key];
                          return (
                            <td key={key}>
                              <span className={`compliance-cell compliance-cell--${cell.estado}`} title={cell.responsable ? `Responsable: ${cell.responsable}` : undefined}>
                                {cell.estado === "CUMPLIDA"
                                  ? `✓ ${cell.fecha?.slice(8, 10)}/${cell.fecha?.slice(5, 7)}`
                                  : cell.estado === "CON_HALLAZGOS"
                                    ? `! ${cell.fecha?.slice(8, 10)}/${cell.fecha?.slice(5, 7)}`
                                    : cell.estado === "PENDIENTE"
                                      ? "Pendiente"
                                      : cell.estado === "SIN_DATO"
                                        ? "—"
                                        : "✕ No"}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          ))}

          {intervalPlans.map((plan) => {
            const planAlerts = alerts.filter((alert) => alert.planId === plan.id);
            const onTime = planAlerts.filter((alert) => alert.severidad !== "VENCIDO").length;
            return (
              <article className="table-card stack-md" key={plan.id}>
                <div className="section-title-row">
                  <div>
                    <p className="eyebrow">{describePlan(plan)}</p>
                    <h2>{plan.nombre}</h2>
                    {plan.incluye ? <p className="muted">Incluye: {plan.incluye}</p> : null}
                  </div>
                  <span className={`status-pill ${onTime === planAlerts.length ? "status-pill--ok" : "status-pill--warn"}`}>
                    {onTime}/{planAlerts.length} vehiculos al dia
                  </span>
                </div>
                <div className="data-table-wrap">
                  <table className="summary-table">
                    <thead>
                      <tr>
                        <th>Vehiculo</th>
                        <th>Estado</th>
                        <th>Seguimiento</th>
                        <th>Responsable</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {planAlerts.map((alert) => (
                        <tr key={alert.key}>
                          <td>
                            <strong>{alert.placa}</strong>
                          </td>
                          <td>
                            <span className={`status-pill ${SEVERITY_LABEL[alert.severidad][1]}`}>{SEVERITY_LABEL[alert.severidad][0]}</span>
                          </td>
                          <td style={{ whiteSpace: "normal" }}>{alert.detalle}</td>
                          <td>{alert.responsable ?? "-"}</td>
                          <td>
                            <Link className="ghost-button small-button" href={maintenanceLink(alert)}>
                              Registrar
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {tab === "documentos" ? (
        <div className="stack-md">
          <p className="muted">
            Avisa {DOCUMENT_NOTICE_DAYS} dias antes del vencimiento. Al renovar se agrega un registro nuevo y se conserva el historial.
          </p>
          <div className="data-table-wrap">
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Vehiculo</th>
                  {["SOAT", "TECNOMECANICA", "POLIZA_RCC", "POLIZA_RCE", "TARJETA_OPERACION", "EXTINTOR"].map((type) => (
                    <th key={type}>{DOCUMENT_LABEL[type]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeVehicles.map((vehicle) => (
                  <tr key={vehicle.id}>
                    <td>
                      <strong>{vehicle.placa}</strong>
                    </td>
                    {["SOAT", "TECNOMECANICA", "POLIZA_RCC", "POLIZA_RCE", "TARJETA_OPERACION", "EXTINTOR"].map((type) => {
                      const latest = data.documents
                        .filter((doc) => doc.vehiculo_id === vehicle.id && doc.tipo === type)
                        .sort((a, b) => b.fecha_vencimiento.localeCompare(a.fecha_vencimiento))[0];
                      const days = latest ? daysBetween(data.today, latest.fecha_vencimiento) : null;
                      const tone = days === null ? "muted" : days < 0 ? "danger" : days <= DOCUMENT_NOTICE_DAYS ? "warn" : "ok";
                      return (
                        <td key={type}>
                          <button className={`doc-cell doc-cell--${tone}`} onClick={() => openDoc(vehicle.id, type)} title="Registrar o renovar" type="button">
                            {latest ? formatDateEs(latest.fecha_vencimiento) : "+ Registrar"}
                            {latest && days !== null ? <small>{days < 0 ? "Vencido" : `${days} d`}</small> : null}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.documents.length ? (
            <details className="table-card">
              <summary style={{ cursor: "pointer", fontWeight: 700 }}>Historial de documentos ({data.documents.length})</summary>
              <div className="stack-sm" style={{ marginTop: 12 }}>
                {data.documents.map((doc) => (
                  <div className="table-row compact" key={doc.id}>
                    <div>
                      <strong>
                        {plate(doc.vehiculo_id)} · {DOCUMENT_LABEL[doc.tipo] ?? doc.tipo}
                      </strong>
                      <p className="muted">
                        Vence {formatDateEs(doc.fecha_vencimiento)}
                        {doc.entidad ? ` · ${doc.entidad}` : ""}
                        {doc.numero ? ` · N. ${doc.numero}` : ""}
                        {doc.responsable ? ` · Responsable: ${doc.responsable}` : ""}
                      </p>
                    </div>
                    <button className="danger-button small-button" onClick={() => void deleteDoc(doc)} type="button">
                      Eliminar
                    </button>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      {tab === "reglas" ? (
        <div className="stack-md">
          <div className="action-row">
            <p className="muted" style={{ flex: 1 }}>
              Los recordatorios se repiten solos: el sistema calcula la proxima fecha a partir del ultimo registro de cada vehiculo.
            </p>
            <button className="primary-button small-button" onClick={() => setPlanDraft(planToDraft())} type="button">
              + Nuevo recordatorio
            </button>
          </div>
          <EmailDigestCard />
          <article className="banner">
            <strong>Recibir estos recordatorios en Google Calendar (celular)</strong>
            <p>
              En Google Calendar (computador): Otros calendarios → + → Desde URL, y pega
              <code> {typeof window !== "undefined" ? window.location.origin : "https://app.arenastransporte.com"}/api/alertas/calendario?token=TU_TOKEN</code>.
              TU_TOKEN es el valor de la variable ALERTAS_CALENDARIO_TOKEN en Vercel. Aparecen la revision del dia 29, los
              preventivos, el SOAT y la tecnomecanica (con aviso 30 dias antes). Google actualiza los calendarios suscritos cada
              pocas horas; activa las notificaciones de ese calendario en la configuracion de Google Calendar.
            </p>
          </article>
          <div className="cards-grid">
            {data.plans.map((plan) => (
              <article className={plan.activo ? "person-card" : "person-card is-inactive"} key={plan.id}>
                <div className="person-card__head">
                  <div>
                    <strong>{plan.nombre}</strong>
                    <p className="muted">{describePlan(plan)}</p>
                  </div>
                  <span className={`status-pill ${plan.activo ? "status-pill--ok" : "status-pill--muted"}`}>{plan.activo ? "Activo" : "Pausado"}</span>
                </div>
                <div className="action-row">
                  <span className="chip">{plan.tipo_registro === "REVISION" ? "Revision" : "Preventivo"}</span>
                  <span className="chip">{plan.vehiculo_id ? plate(plan.vehiculo_id) : "Toda la flota"}</span>
                  {plan.responsable ? <span className="chip">Responsable: {plan.responsable}</span> : null}
                </div>
                {plan.incluye ? <p className="muted">Incluye: {plan.incluye}</p> : null}
                <div className="action-row">
                  <button className="ghost-button small-button" onClick={() => setPlanDraft(planToDraft(plan))} type="button">
                    Editar
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      ) : null}

      {docDraft ? (
        <div className="drawer-backdrop" onClick={(event) => event.target === event.currentTarget && setDocDraft(null)}>
          <aside className="drawer">
            <div className="drawer__head">
              <div>
                <p className="eyebrow">Registrar o renovar</p>
                <h2>
                  {DOCUMENT_LABEL[docDraft.tipo]} · {plate(docDraft.vehiculo_id)}
                </h2>
              </div>
              <button className="icon-button" onClick={() => setDocDraft(null)} type="button">
                ✕
              </button>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>Vehiculo</span>
                <select className="select-field" onChange={(event) => setDocDraft({ ...docDraft, vehiculo_id: event.target.value })} value={docDraft.vehiculo_id}>
                  {activeVehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>
                      {vehicle.placa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Documento</span>
                <select className="select-field" onChange={(event) => setDocDraft({ ...docDraft, tipo: event.target.value })} value={docDraft.tipo}>
                  {DOC_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {DOCUMENT_LABEL[type]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Numero</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, numero: event.target.value })} value={docDraft.numero} />
              </label>
              <label className="field span-2">
                <span>Aseguradora / CDA / entidad</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, entidad: event.target.value })} value={docDraft.entidad} />
              </label>
              <label className="field">
                <span>Valor</span>
                <input inputMode="numeric" onChange={(event) => setDocDraft({ ...docDraft, valor: moneyInput(parseMoney(event.target.value)) })} placeholder="$ 0" value={docDraft.valor} />
              </label>
              <label className="field">
                <span>Expedicion</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, fecha_expedicion: event.target.value })} type="date" value={docDraft.fecha_expedicion} />
              </label>
              <label className="field">
                <span>Vencimiento</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, fecha_vencimiento: event.target.value })} type="date" value={docDraft.fecha_vencimiento} />
              </label>
              <label className="field">
                <span>Responsable de renovar</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, responsable: event.target.value })} value={docDraft.responsable} />
              </label>
              <label className="field span-all">
                <span>Observaciones</span>
                <input onChange={(event) => setDocDraft({ ...docDraft, observaciones: event.target.value })} value={docDraft.observaciones} />
              </label>
            </div>
            {docDraft.tipo === "SOAT" && docDraft.fecha_expedicion && !docDraft.fecha_vencimiento ? (
              <button
                className="link-button"
                onClick={() => {
                  const [y, m, d] = docDraft.fecha_expedicion.split("-").map(Number);
                  const next = new Date(Date.UTC(y + 1, m - 1, d - 1)).toISOString().slice(0, 10);
                  setDocDraft({ ...docDraft, fecha_vencimiento: next });
                }}
                type="button"
              >
                Calcular vencimiento a un ano
              </button>
            ) : null}
            <div className="action-row">
              <button className="primary-button" disabled={busy} onClick={() => void saveDoc()} type="button">
                {busy ? "Guardando..." : "Guardar"}
              </button>
              <button className="ghost-button" onClick={() => setDocDraft(null)} type="button">
                Cancelar
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {planDraft ? (
        <div className="drawer-backdrop" onClick={(event) => event.target === event.currentTarget && setPlanDraft(null)}>
          <aside className="drawer">
            <div className="drawer__head">
              <div>
                <p className="eyebrow">{planDraft.id ? "Editar recordatorio" : "Nuevo recordatorio"}</p>
                <h2>{planDraft.nombre || "Recordatorio"}</h2>
              </div>
              <button className="icon-button" onClick={() => setPlanDraft(null)} type="button">
                ✕
              </button>
            </div>
            <div className="form-grid">
              <label className="field span-2">
                <span>Nombre</span>
                <input onChange={(event) => setPlanDraft({ ...planDraft, nombre: event.target.value })} placeholder="Ej: Cambio de aceite" value={planDraft.nombre} />
              </label>
              <label className="field">
                <span>Se registra como</span>
                <select className="select-field" onChange={(event) => setPlanDraft({ ...planDraft, tipo_registro: event.target.value as PlanDraft["tipo_registro"] })} value={planDraft.tipo_registro}>
                  <option value="PREVENTIVO">Mantenimiento preventivo</option>
                  <option value="REVISION">Revision</option>
                </select>
              </label>
              <label className="field">
                <span>Frecuencia</span>
                <select className="select-field" onChange={(event) => setPlanDraft({ ...planDraft, frecuencia: event.target.value as PlanDraft["frecuencia"] })} value={planDraft.frecuencia}>
                  <option value="CADA_N_MESES">Cada N meses desde el ultimo</option>
                  <option value="DIA_DEL_MES">Un dia fijo de cada mes</option>
                </select>
              </label>
              {planDraft.frecuencia === "CADA_N_MESES" ? (
                <label className="field">
                  <span>Cada cuantos meses</span>
                  <input inputMode="numeric" onChange={(event) => setPlanDraft({ ...planDraft, intervalo_meses: event.target.value.replace(/\D/g, "") })} value={planDraft.intervalo_meses} />
                </label>
              ) : (
                <label className="field">
                  <span>Dia del mes</span>
                  <input inputMode="numeric" onChange={(event) => setPlanDraft({ ...planDraft, dia_mes: event.target.value.replace(/\D/g, "") })} value={planDraft.dia_mes} />
                </label>
              )}
              <label className="field">
                <span>O cada (km, opcional)</span>
                <input inputMode="numeric" onChange={(event) => setPlanDraft({ ...planDraft, intervalo_km: event.target.value.replace(/\D/g, "") })} placeholder="Ej: 5000" value={planDraft.intervalo_km} />
              </label>
              <label className="field">
                <span>Avisar con (dias)</span>
                <input inputMode="numeric" onChange={(event) => setPlanDraft({ ...planDraft, dias_aviso: event.target.value.replace(/\D/g, "") })} value={planDraft.dias_aviso} />
              </label>
              <label className="field">
                <span>Aplica a</span>
                <select className="select-field" onChange={(event) => setPlanDraft({ ...planDraft, vehiculo_id: event.target.value })} value={planDraft.vehiculo_id}>
                  <option value="">Toda la flota activa</option>
                  {activeVehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>
                      {vehicle.placa}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field span-2">
                <span>Responsable</span>
                <input onChange={(event) => setPlanDraft({ ...planDraft, responsable: event.target.value })} placeholder="Quien debe ejecutarlo o verificarlo" value={planDraft.responsable} />
              </label>
              <label className="field span-all">
                <span>Que incluye</span>
                <textarea className="text-area" onChange={(event) => setPlanDraft({ ...planDraft, incluye: event.target.value })} rows={3} value={planDraft.incluye} />
              </label>
              <label className="check-option" style={{ justifySelf: "start" }}>
                <input checked={planDraft.activo} onChange={(event) => setPlanDraft({ ...planDraft, activo: event.target.checked })} type="checkbox" />
                Recordatorio activo
              </label>
            </div>
            <p className="field-hint">
              {describePlan({
                frecuencia: planDraft.frecuencia,
                intervalo_meses: Number(planDraft.intervalo_meses) || 0,
                dia_mes: Number(planDraft.dia_mes) || 0,
                intervalo_km: Number(planDraft.intervalo_km) || null,
                dias_aviso: Number(planDraft.dias_aviso) || 0
              })}
            </p>
            <div className="action-row">
              <button className="primary-button" disabled={busy} onClick={() => void savePlan()} type="button">
                {busy ? "Guardando..." : "Guardar"}
              </button>
              <button className="ghost-button" onClick={() => setPlanDraft(null)} type="button">
                Cancelar
              </button>
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}

