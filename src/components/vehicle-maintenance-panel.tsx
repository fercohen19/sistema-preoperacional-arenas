"use client";

import { useEffect, useMemo, useState } from "react";
import {
  generateVehicleHistoryPdf,
  type VehicleHistoryProfile,
  type VehicleMaintenancePdfRecord
} from "@/lib/vehicle-history-pdf";
import { supabase } from "@/lib/supabase";
import { useCurrentAppUser } from "@/lib/current-user";
import { computeAlerts, DOCUMENT_LABEL, type Alert, type PlanRule } from "@/lib/maintenance-alerts";
import { loadControlData, refreshAlertSummary } from "@/lib/maintenance-data";
import { todayBogota } from "@/lib/services";

/** Lista de la revision mensual (dia 29). Las dos primeras se prellenan con los documentos registrados. */
const REVIEW_ITEMS: Array<{ key: string; label: string; doc?: string }> = [
  { key: "soat", label: "SOAT vigente", doc: "SOAT" },
  { key: "tecnomecanica", label: "Revision tecnicomecanica vigente", doc: "TECNOMECANICA" },
  { key: "documentos", label: "Licencia de transito y documentos a bordo" },
  { key: "extintor", label: "Extintor cargado y vigente" },
  { key: "botiquin", label: "Botiquin y kit de carretera completos" },
  { key: "llantas", label: "Llantas y repuesto en buen estado" },
  { key: "luces", label: "Luces, direccionales y pito" },
  { key: "frenos", label: "Frenos" },
  { key: "niveles", label: "Niveles de aceite, refrigerante y liquido de frenos" },
  { key: "cinturones", label: "Cinturones de seguridad" },
  { key: "aseo", label: "Aseo y presentacion del vehiculo" }
];

type ReviewChecklist = Record<string, { estado: "CUMPLE" | "NO_CUMPLE" | ""; nota?: string }>;

type VehicleRecord = {
  id: string;
  placa: string;
  tipo_vehiculo: string;
  capacidad: number | null;
  propietario_afiliado: string | null;
  marca: string | null;
  modelo_anio: number | null;
  numero_interno: string | null;
  numero_pasajeros: number | null;
  tipo_carroceria: string | null;
  cilindraje: string | null;
  linea: string | null;
  numero_motor: string | null;
  numero_chasis: string | null;
  identificacion_propietario: string | null;
  email_propietario: string | null;
  celular_propietario: string | null;
};

type MaintenanceRecord = {
  id: string;
  vehiculo_id: string;
  fecha: string;
  tipo: "PREVENTIVO" | "CORRECTIVO" | "REVISION";
  asunto: string;
  descripcion: string;
  lugar: string | null;
  kilometraje_actual: number;
  proxima_fecha: string | null;
  proximo_kilometraje: number | null;
  costo: number | null;
  responsable: string | null;
  checklist: ReviewChecklist | null;
  resultado_revision: "CUMPLE" | "CON_HALLAZGOS" | null;
  plan_id: string | null;
};

const TYPE_LABEL: Record<MaintenanceRecord["tipo"], string> = {
  PREVENTIVO: "Preventivo",
  CORRECTIVO: "Correctivo",
  REVISION: "Revision mensual"
};

const MAINTENANCE_COLUMNS =
  "id, vehiculo_id, fecha, tipo, asunto, descripcion, lugar, kilometraje_actual, proxima_fecha, proximo_kilometraje, costo, responsable, checklist, resultado_revision, plan_id";

type MaintenanceDraft = {
  fecha: string;
  tipo: "PREVENTIVO" | "CORRECTIVO" | "REVISION";
  asunto: string;
  descripcion: string;
  lugar: string;
  kilometrajeActual: string;
  proximaFecha: string;
  proximoKilometraje: string;
  costo: string;
  responsable: string;
  planId: string;
  checklist: ReviewChecklist;
};

const defaultDraft = (): MaintenanceDraft => ({
  fecha: todayBogota(),
  tipo: "PREVENTIVO",
  asunto: "",
  descripcion: "",
  lugar: "",
  kilometrajeActual: "",
  proximaFecha: "",
  proximoKilometraje: "",
  costo: "",
  responsable: "",
  planId: "",
  checklist: {}
});

function formatDate(value: string | null) {
  if (!value) return "Sin fecha";
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
}

function asOptionalNumber(value: string) {
  return value.trim() ? Number(value) : null;
}

function downloadPdf(bytes: Uint8Array, fileName: string) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function VehicleMaintenancePanel({ role = "administrador" }: { role?: "administrador" | "conductor" }) {
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([]);
  const [records, setRecords] = useState<MaintenanceRecord[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState("");
  const [draft, setDraft] = useState<MaintenanceDraft>(defaultDraft);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingMaintenance, setIsSavingMaintenance] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [message, setMessage] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [vehicleAlerts, setVehicleAlerts] = useState<Alert[]>([]);
  const [plans, setPlans] = useState<PlanRule[]>([]);
  const [docStatus, setDocStatus] = useState<Record<string, { vigente: boolean; vence: string } | undefined>>({});
  const [statusVersion, setStatusVersion] = useState(0);
  const { user: currentUser, loading: isLoadingUser } = useCurrentAppUser();

  useEffect(() => {
    async function loadData() {
      if (isLoadingUser) return;
      if (!supabase) {
        setMessage("Supabase no esta configurado para el modulo de mantenimientos.");
        setIsLoading(false);
        return;
      }

      let assignedVehicleIds: string[] | null = null;

      if (role === "conductor") {
        if (!currentUser?.documento) {
          setMessage("No fue posible identificar al conductor de esta sesion.");
          setIsLoading(false);
          return;
        }

        const { data: driver, error: driverError } = await supabase
          .from("conductores")
          .select("id")
          .eq("documento", currentUser.documento)
          .maybeSingle();

        if (driverError || !driver) {
          setMessage("Tu usuario no esta asociado a un conductor activo.");
          setIsLoading(false);
          return;
        }

        const { data: assignments, error: assignmentError } = await supabase
          .from("asignaciones_vehiculo_conductor")
          .select("vehiculo_id")
          .eq("conductor_id", driver.id)
          .eq("activa", true)
          .or("fecha_fin.is.null,fecha_fin.gte." + new Date().toISOString().slice(0, 10));

        if (assignmentError) {
          setMessage("No fue posible consultar el vehiculo asignado.");
          setIsLoading(false);
          return;
        }

        assignedVehicleIds = (assignments ?? []).map((assignment) => assignment.vehiculo_id);
      }

      let vehicleQuery = supabase
        .from("vehiculos")
        .select("id, placa, tipo_vehiculo, capacidad, propietario_afiliado, marca, modelo_anio, numero_interno, numero_pasajeros, tipo_carroceria, cilindraje, linea, numero_motor, numero_chasis, identificacion_propietario, email_propietario, celular_propietario")
        .order("placa");

      if (assignedVehicleIds) {
        if (assignedVehicleIds.length === 0) {
          setVehicles([]);
          setRecords([]);
          setMessage("No tienes un vehiculo activo asignado para registrar mantenimientos.");
          setIsLoading(false);
          return;
        }
        vehicleQuery = vehicleQuery.in("id", assignedVehicleIds);
      }

      const [{ data: vehicleRows, error: vehicleError }, { data: maintenanceRows, error: maintenanceError }] = await Promise.all([
        vehicleQuery,
        supabase
          .from("mantenimientos_vehiculo")
          .select(MAINTENANCE_COLUMNS)
          .order("fecha", { ascending: false })
          .order("created_at", { ascending: false })
      ]);

      if (vehicleError || maintenanceError) {
        setMessage(
          "No fue posible cargar mantenimientos. Confirma que ejecutaste la migracion del modulo en Supabase."
        );
        setIsLoading(false);
        return;
      }

      const nextVehicles = (vehicleRows ?? []) as VehicleRecord[];
      setVehicles(nextVehicles);
      setRecords((maintenanceRows ?? []) as MaintenanceRecord[]);
      // Permite llegar desde Alertas con ?vehiculo=...&tipo=...&plan=...
      const params = new URLSearchParams(window.location.search);
      const requestedVehicle = params.get("vehiculo");
      const requestedType = params.get("tipo");
      setSelectedVehicleId(
        requestedVehicle && nextVehicles.some((vehicle) => vehicle.id === requestedVehicle) ? requestedVehicle : nextVehicles[0]?.id ?? ""
      );
      if (requestedType === "PREVENTIVO" || requestedType === "REVISION") {
        setDraft((current) => ({
          ...current,
          tipo: requestedType,
          planId: params.get("plan") ?? "",
          asunto: requestedType === "REVISION" ? "Revision mensual" : current.asunto
        }));
      }
      setIsLoading(false);
    }

    void loadData();
  }, [currentUser?.documento, isLoadingUser, role]);

  // Estado de cumplimiento del vehiculo seleccionado (alertas, documentos y reglas).
  useEffect(() => {
    if (!selectedVehicleId) return;
    let cancelled = false;
    void loadControlData({ vehicleIds: [selectedVehicleId] }).then((data) => {
      if (cancelled || data.error) return;
      setPlans(data.plans.filter((plan) => plan.activo));
      setVehicleAlerts(computeAlerts(data));
      const status: Record<string, { vigente: boolean; vence: string } | undefined> = {};
      for (const type of ["SOAT", "TECNOMECANICA"]) {
        const latest = data.documents
          .filter((doc) => doc.tipo === type)
          .sort((a, b) => b.fecha_vencimiento.localeCompare(a.fecha_vencimiento))[0];
        status[type] = latest ? { vigente: latest.fecha_vencimiento >= data.today, vence: latest.fecha_vencimiento } : undefined;
      }
      setDocStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedVehicleId, statusVersion]);

  // Al elegir "Revision" se prellena SOAT y tecnomecanica segun los documentos registrados.
  useEffect(() => {
    if (draft.tipo !== "REVISION" || editingId) return;
    setDraft((current) => {
      const checklist = { ...current.checklist };
      for (const item of REVIEW_ITEMS.filter((entry) => entry.doc)) {
        const status = docStatus[item.doc as string];
        if (!checklist[item.key]?.estado && status) {
          checklist[item.key] = { estado: status.vigente ? "CUMPLE" : "NO_CUMPLE", nota: `Vence ${formatDate(status.vence)}` };
        }
      }
      const reviewPlan = plans.find((plan) => plan.tipo_registro === "REVISION");
      return { ...current, checklist, planId: current.planId || reviewPlan?.id || "", asunto: current.asunto || "Revision mensual" };
    });
  }, [docStatus, draft.tipo, editingId, plans]);

  const selectedVehicle = useMemo(
    () => vehicles.find((vehicle) => vehicle.id === selectedVehicleId) ?? null,
    [selectedVehicleId, vehicles]
  );
  const vehicleRecords = useMemo(
    () => records.filter((record) => record.vehiculo_id === selectedVehicleId),
    [records, selectedVehicleId]
  );

  const updateProfile = (field: keyof VehicleRecord, value: string | number | null) => {
    if (!selectedVehicle) return;
    setVehicles((current) =>
      current.map((vehicle) =>
        vehicle.id === selectedVehicle.id ? { ...vehicle, [field]: value } : vehicle
      )
    );
  };

  const saveProfile = async () => {
    if (!supabase || !selectedVehicle) return;
    setIsSavingProfile(true);
    setMessage("");

    const { error } = await supabase
      .from("vehiculos")
      .update({
        marca: selectedVehicle.marca || null,
        modelo_anio: selectedVehicle.modelo_anio,
        numero_interno: selectedVehicle.numero_interno || null,
        numero_pasajeros: selectedVehicle.numero_pasajeros,
        tipo_carroceria: selectedVehicle.tipo_carroceria || null,
        cilindraje: selectedVehicle.cilindraje || null,
        linea: selectedVehicle.linea || null,
        numero_motor: selectedVehicle.numero_motor || null,
        numero_chasis: selectedVehicle.numero_chasis || null,
        propietario_afiliado: selectedVehicle.propietario_afiliado || null,
        identificacion_propietario: selectedVehicle.identificacion_propietario || null,
        email_propietario: selectedVehicle.email_propietario || null,
        celular_propietario: selectedVehicle.celular_propietario || null,
        updated_at: new Date().toISOString()
      })
      .eq("id", selectedVehicle.id);

    setIsSavingProfile(false);
    setMessage(error ? error.message : "Ficha tecnica del vehiculo actualizada.");
  };

  const saveMaintenance = async () => {
    if (!supabase || !selectedVehicle) return;
    const kilometrajeActual = Number(draft.kilometrajeActual);
    const proximoKilometraje = asOptionalNumber(draft.proximoKilometraje);

    const isReview = draft.tipo === "REVISION";
    const findings = REVIEW_ITEMS.filter((item) => draft.checklist[item.key]?.estado === "NO_CUMPLE");
    const unanswered = REVIEW_ITEMS.filter((item) => !draft.checklist[item.key]?.estado);
    if (isReview && unanswered.length) {
      setMessage(`Completa la revision: falta marcar ${unanswered.map((item) => item.label).slice(0, 3).join(", ")}${unanswered.length > 3 ? "..." : ""}.`);
      return;
    }
    if (isReview && !draft.descripcion.trim()) {
      draft.descripcion = findings.length
        ? `No cumple: ${findings.map((item) => `${item.label}${draft.checklist[item.key]?.nota ? ` (${draft.checklist[item.key]?.nota})` : ""}`).join("; ")}.`
        : "Revision mensual sin hallazgos.";
    }
    if (!draft.asunto.trim() || !draft.descripcion.trim() || !Number.isFinite(kilometrajeActual)) {
      setMessage("Completa asunto, descripcion y kilometraje actual para guardar el mantenimiento.");
      return;
    }

    if (proximoKilometraje !== null && proximoKilometraje < kilometrajeActual) {
      setMessage("El proximo kilometraje no puede ser menor que el kilometraje actual.");
      return;
    }

    setIsSavingMaintenance(true);
    setMessage("");
    const costDigits = draft.costo.replace(/\D/g, "");
    const row = {
      fecha: draft.fecha,
      tipo: draft.tipo,
      asunto: draft.asunto.trim(),
      descripcion: draft.descripcion.trim(),
      lugar: draft.lugar.trim() || null,
      kilometraje_actual: kilometrajeActual,
      proxima_fecha: draft.proximaFecha || null,
      proximo_kilometraje: proximoKilometraje,
      costo: costDigits ? Number(costDigits) : null,
      responsable: draft.responsable.trim() || null,
      plan_id: draft.planId || null,
      checklist: isReview ? draft.checklist : null,
      resultado_revision: isReview ? (findings.length ? "CON_HALLAZGOS" : "CUMPLE") : null
    };
    const { data, error } = editingId
      ? await supabase
          .from("mantenimientos_vehiculo")
          .update({ ...row, updated_at: new Date().toISOString() })
          .eq("id", editingId)
          .select(MAINTENANCE_COLUMNS)
          .single()
      : await supabase
          .from("mantenimientos_vehiculo")
          .insert({ ...row, vehiculo_id: selectedVehicle.id })
          .select(MAINTENANCE_COLUMNS)
          .single();

    setIsSavingMaintenance(false);
    if (error || !data) {
      const errorText = error ? String(error.message) : "";
      setMessage(
        editingId && /row-level|0 rows|PGRST116|multiple \(or no\) rows/i.test(errorText)
          ? "No tienes permiso para corregir este mantenimiento. Pide a un administrador que lo edite."
          : errorText || "No fue posible guardar el mantenimiento."
      );
      return;
    }

    const saved = data as MaintenanceRecord;
    setRecords((current) =>
      editingId ? current.map((record) => (record.id === saved.id ? saved : record)) : [saved, ...current]
    );
    setDraft(defaultDraft());
    setMessage(editingId ? "Mantenimiento corregido." : "Mantenimiento registrado correctamente.");
    setEditingId(null);
    setStatusVersion((version) => version + 1);
    if (role === "administrador") void refreshAlertSummary();
  };

  const startEdit = (record: MaintenanceRecord) => {
    setEditingId(record.id);
    setDraft({
      ...defaultDraft(),
      fecha: record.fecha.slice(0, 10),
      tipo: record.tipo,
      asunto: record.asunto,
      descripcion: record.descripcion,
      lugar: record.lugar ?? "",
      kilometrajeActual: String(record.kilometraje_actual ?? ""),
      proximaFecha: record.proxima_fecha?.slice(0, 10) ?? "",
      proximoKilometraje: record.proximo_kilometraje ? String(record.proximo_kilometraje) : "",
      costo: record.costo ? new Intl.NumberFormat("es-CO").format(Number(record.costo)) : "",
      responsable: record.responsable ?? "",
      planId: record.plan_id ?? "",
      checklist: (record.checklist as ReviewChecklist | null) ?? {}
    });
    setMessage("");
    document.getElementById("maintenance-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(defaultDraft());
  };

  const deleteMaintenance = async (record: MaintenanceRecord) => {
    if (!supabase) return;
    if (!window.confirm(`Eliminar el mantenimiento "${record.asunto}" del ${formatDate(record.fecha)}? Esta accion no se puede deshacer.`)) return;
    const { error } = await supabase.from("mantenimientos_vehiculo").delete().eq("id", record.id);
    if (error) {
      setMessage(error.message);
      return;
    }
    setRecords((current) => current.filter((item) => item.id !== record.id));
    if (editingId === record.id) cancelEdit();
    setMessage("Mantenimiento eliminado.");
  };

  const exportHistoryPdf = async () => {
    if (!selectedVehicle) return;
    setIsExporting(true);
    setMessage("");

    try {
      const vehicle: VehicleHistoryProfile = {
        placa: selectedVehicle.placa,
        tipoVehiculo: selectedVehicle.tipo_vehiculo,
        capacidad: selectedVehicle.capacidad,
        propietario: selectedVehicle.propietario_afiliado,
        marca: selectedVehicle.marca,
        modeloAnio: selectedVehicle.modelo_anio,
        numeroInterno: selectedVehicle.numero_interno,
        numeroPasajeros: selectedVehicle.numero_pasajeros,
        tipoCarroceria: selectedVehicle.tipo_carroceria,
        cilindraje: selectedVehicle.cilindraje,
        linea: selectedVehicle.linea,
        numeroMotor: selectedVehicle.numero_motor,
        numeroChasis: selectedVehicle.numero_chasis,
        identificacionPropietario: selectedVehicle.identificacion_propietario,
        emailPropietario: selectedVehicle.email_propietario,
        celularPropietario: selectedVehicle.celular_propietario
      };
      const history: VehicleMaintenancePdfRecord[] = vehicleRecords.map((record) => ({
        fecha: record.fecha,
        tipo: record.tipo,
        asunto: record.asunto,
        descripcion: record.descripcion,
        lugar: record.lugar,
        kilometrajeActual: record.kilometraje_actual,
        proximaFecha: record.proxima_fecha,
        proximoKilometraje: record.proximo_kilometraje
      }));
      const pdfBytes = await generateVehicleHistoryPdf({ vehicle, records: history });
      downloadPdf(pdfBytes, `hoja-vida-${selectedVehicle.placa}.pdf`);
      setMessage("Hoja de vida en PDF generada correctamente.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No fue posible generar el PDF.");
    } finally {
      setIsExporting(false);
    }
  };

  if (isLoading) return <p className="muted">Cargando hoja de vida de vehiculos...</p>;

  return (
    <div className="stack-lg">
      <section className="content-card maintenance-header">
        <div>
          <p className="eyebrow">Flota</p>
          <h2>Hoja de vida y mantenimientos</h2>
          <p className="muted">{role === "conductor" ? "Registra mantenimientos para el vehiculo que tienes asignado." : "Registra mantenimientos preventivos o correctivos y exporta el historial de cada vehiculo."}</p>
        </div>
        <label className="field maintenance-vehicle-select">
          <span>Vehiculo</span>
          <select className="select-field" onChange={(event) => setSelectedVehicleId(event.target.value)} value={selectedVehicleId}>
            {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.placa} - {vehicle.tipo_vehiculo}</option>)}
          </select>
        </label>
      </section>

      {!selectedVehicle ? <p className="admin-alert admin-alert--danger">No hay vehiculos registrados para crear la hoja de vida.</p> : <>
        {role === "administrador" ? <section className="content-card stack-md">
          <div className="section-title-row">
            <div><p className="eyebrow">Ficha tecnica</p><h2>{selectedVehicle.placa}</h2></div>
            <button className="secondary-button" disabled={isSavingProfile} onClick={() => void saveProfile()} type="button">{isSavingProfile ? "Guardando..." : "Guardar ficha"}</button>
          </div>
          <div className="form-grid maintenance-profile-grid">
            <label className="field"><span>Marca</span><input onChange={(event) => updateProfile("marca", event.target.value)} value={selectedVehicle.marca ?? ""} /></label>
            <label className="field"><span>Modelo</span><input inputMode="numeric" onChange={(event) => updateProfile("modelo_anio", asOptionalNumber(event.target.value))} value={selectedVehicle.modelo_anio ?? ""} /></label>
            <label className="field"><span>No. interno</span><input onChange={(event) => updateProfile("numero_interno", event.target.value)} value={selectedVehicle.numero_interno ?? ""} /></label>
            <label className="field"><span>No. pasajeros</span><input inputMode="numeric" onChange={(event) => updateProfile("numero_pasajeros", asOptionalNumber(event.target.value))} value={selectedVehicle.numero_pasajeros ?? ""} /></label>
            <label className="field"><span>Tipo carroceria</span><input onChange={(event) => updateProfile("tipo_carroceria", event.target.value)} value={selectedVehicle.tipo_carroceria ?? ""} /></label>
            <label className="field"><span>Cilindraje</span><input onChange={(event) => updateProfile("cilindraje", event.target.value)} value={selectedVehicle.cilindraje ?? ""} /></label>
            <label className="field"><span>Linea</span><input onChange={(event) => updateProfile("linea", event.target.value)} value={selectedVehicle.linea ?? ""} /></label>
            <label className="field"><span>No. motor</span><input onChange={(event) => updateProfile("numero_motor", event.target.value)} value={selectedVehicle.numero_motor ?? ""} /></label>
            <label className="field"><span>No. chasis</span><input onChange={(event) => updateProfile("numero_chasis", event.target.value)} value={selectedVehicle.numero_chasis ?? ""} /></label>
            <label className="field"><span>Propietario</span><input onChange={(event) => updateProfile("propietario_afiliado", event.target.value)} value={selectedVehicle.propietario_afiliado ?? ""} /></label>
            <label className="field"><span>Identificacion propietario</span><input onChange={(event) => updateProfile("identificacion_propietario", event.target.value)} value={selectedVehicle.identificacion_propietario ?? ""} /></label>
            <label className="field"><span>Correo propietario</span><input onChange={(event) => updateProfile("email_propietario", event.target.value)} value={selectedVehicle.email_propietario ?? ""} /></label>
            <label className="field"><span>Celular propietario</span><input onChange={(event) => updateProfile("celular_propietario", event.target.value)} value={selectedVehicle.celular_propietario ?? ""} /></label>
          </div>
        </section> : null}

        {vehicleAlerts.length ? (
          <section className="content-card stack-md">
            <div className="section-title-row">
              <div>
                <p className="eyebrow">Seguimiento</p>
                <h2>Estado de cumplimiento</h2>
              </div>
              {role === "administrador" ? <a className="ghost-button small-button" href="/admin/alertas">Ver todas las alertas</a> : null}
            </div>
            <div className="vehicle-status">
              {vehicleAlerts.filter((alert) => alert.categoria !== "LICENCIA").map((alert) => (
                <div className={`vehicle-status__item vehicle-status__item--${alert.severidad}`} key={alert.key}>
                  <strong>{alert.documentoTipo ? DOCUMENT_LABEL[alert.documentoTipo] ?? alert.titulo : alert.titulo}</strong>
                  <span className={`status-pill ${alert.severidad === "VENCIDO" ? "status-pill--danger" : alert.severidad === "PROXIMO" ? "status-pill--warn" : "status-pill--ok"}`} style={{ justifySelf: "start" }}>
                    {alert.severidad === "VENCIDO" ? "Vencido" : alert.severidad === "PROXIMO" ? "Proximo" : "Al dia"}
                  </span>
                  <span className="muted">{alert.detalle}</span>
                  {alert.responsable ? <span className="muted">Responsable: {alert.responsable}</span> : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className={editingId ? "content-card stack-md maintenance-editing" : "content-card stack-md"} id="maintenance-form">
          <div className="section-title-row"><div><p className="eyebrow">{editingId ? "Correccion" : "Nuevo registro"}</p><h2>{editingId ? "Editar mantenimiento" : "Registrar mantenimiento"}</h2></div></div>
          <div className="form-grid maintenance-form-grid">
            <label className="field"><span>Fecha</span><input onChange={(event) => setDraft((current) => ({ ...current, fecha: event.target.value }))} type="date" value={draft.fecha} /></label>
            <label className="field"><span>Tipo</span><select className="select-field" onChange={(event) => setDraft((current) => ({ ...current, tipo: event.target.value as MaintenanceDraft["tipo"] }))} value={draft.tipo}><option value="PREVENTIVO">Preventivo</option><option value="CORRECTIVO">Correctivo</option><option value="REVISION">Revision mensual</option></select></label>
            <label className="field"><span>Asunto</span><input onChange={(event) => setDraft((current) => ({ ...current, asunto: event.target.value }))} placeholder="Ej: Cambio de aceite" value={draft.asunto} /></label>
            <label className="field"><span>Lugar o taller</span><input onChange={(event) => setDraft((current) => ({ ...current, lugar: event.target.value }))} placeholder="Ej: Taller central" value={draft.lugar} /></label>
            <label className="field"><span>Responsable</span><input onChange={(event) => setDraft((current) => ({ ...current, responsable: event.target.value }))} placeholder="Quien lo hizo o verifico" value={draft.responsable} /></label>
            <label className="field"><span>Costo (opcional)</span><input inputMode="numeric" onChange={(event) => { const digits = event.target.value.replace(/\D/g, ""); setDraft((current) => ({ ...current, costo: digits ? new Intl.NumberFormat("es-CO").format(Number(digits)) : "" })); }} placeholder="$ 0" value={draft.costo} /></label>
            <label className="field"><span>Kilometraje actual</span><input inputMode="numeric" onChange={(event) => setDraft((current) => ({ ...current, kilometrajeActual: event.target.value }))} value={draft.kilometrajeActual} /></label>
            <label className="field"><span>Proxima fecha</span><input onChange={(event) => setDraft((current) => ({ ...current, proximaFecha: event.target.value }))} type="date" value={draft.proximaFecha} /></label>
            <label className="field"><span>Proximo kilometraje</span><input inputMode="numeric" onChange={(event) => setDraft((current) => ({ ...current, proximoKilometraje: event.target.value }))} value={draft.proximoKilometraje} /></label>
            {draft.tipo === "REVISION" ? (
              <div className="field span-all maintenance-checklist">
                <span>Lista de revision mensual</span>
                <div className="checklist-grid">
                  {REVIEW_ITEMS.map((item) => {
                    const value = draft.checklist[item.key]?.estado ?? "";
                    const setValue = (estado: "CUMPLE" | "NO_CUMPLE") =>
                      setDraft((current) => ({ ...current, checklist: { ...current.checklist, [item.key]: { ...current.checklist[item.key], estado } } }));
                    return (
                      <div className="checklist-item" key={item.key}>
                        <div>
                          {item.label}
                          {draft.checklist[item.key]?.nota ? <small>{draft.checklist[item.key]?.nota}</small> : item.doc && !docStatus[item.doc] ? <small>Sin registrar en Alertas</small> : null}
                        </div>
                        <div className="mini-toggle">
                          <button className={value === "CUMPLE" ? "is-ok" : ""} onClick={() => setValue("CUMPLE")} type="button">Cumple</button>
                          <button className={value === "NO_CUMPLE" ? "is-bad" : ""} onClick={() => setValue("NO_CUMPLE")} type="button">No</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <span className="field-hint">Si algo no cumple, describe el hallazgo abajo; la revision quedara &quot;con hallazgos&quot; y aparecera en Alertas hasta corregirla.</span>
              </div>
            ) : null}
            <label className="field maintenance-description"><span>Descripcion del trabajo realizado</span><textarea className="text-area" onChange={(event) => setDraft((current) => ({ ...current, descripcion: event.target.value }))} rows={3} value={draft.descripcion} /></label>
          </div>
          <div className="action-row"><button className="primary-button" disabled={isSavingMaintenance} onClick={() => void saveMaintenance()} type="button">{isSavingMaintenance ? "Guardando..." : editingId ? "Guardar correccion" : draft.tipo === "REVISION" ? "Registrar revision" : "Registrar mantenimiento"}</button>{editingId ? <button className="ghost-button" onClick={cancelEdit} type="button">Cancelar edicion</button> : null}</div>
        </section>

        <section className="content-card stack-md">
          <div className="section-title-row"><div><p className="eyebrow">Historial</p><h2>{vehicleRecords.length} mantenimiento(s) registrados</h2></div>{role === "administrador" ? <button className="primary-button" disabled={isExporting} onClick={() => void exportHistoryPdf()} type="button">{isExporting ? "Generando PDF..." : "Exportar hoja de vida PDF"}</button> : null}</div>
          <div className="maintenance-history">
            {vehicleRecords.length === 0 ? <p className="muted">Aun no hay mantenimientos para este vehiculo.</p> : vehicleRecords.map((record) => <article className={record.id === editingId ? "maintenance-record is-editing" : "maintenance-record"} key={record.id}><div><strong>{formatDate(record.fecha)} | {TYPE_LABEL[record.tipo] ?? record.tipo}</strong>{record.resultado_revision ? <span className={`status-pill ${record.resultado_revision === "CUMPLE" ? "status-pill--ok" : "status-pill--warn"}`} style={{ marginLeft: 8 }}>{record.resultado_revision === "CUMPLE" ? "Cumple" : "Con hallazgos"}</span> : null}<p>{record.asunto}</p><p className="muted">{record.descripcion}</p></div><div className="maintenance-record__meta"><span>{record.lugar || "Sin lugar"}</span>{record.responsable ? <span>Responsable: {record.responsable}</span> : null}<span>KM {record.kilometraje_actual}</span>{record.proxima_fecha ? <span>Proxima: {formatDate(record.proxima_fecha)}</span> : null}{record.proximo_kilometraje ? <span>KM proximo: {record.proximo_kilometraje}</span> : null}{record.costo ? <span>Costo: {new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(Number(record.costo))}</span> : null}{role === "administrador" ? <span className="action-row" style={{ justifyContent: "flex-end", marginTop: 6 }}><button className="ghost-button small-button" onClick={() => startEdit(record)} type="button">Editar</button><button className="danger-button small-button" onClick={() => void deleteMaintenance(record)} type="button">Eliminar</button></span> : null}</div></article>)}
          </div>
        </section>
      </>}
      {message ? <p className={message.includes("correctamente") || message.includes("actualizada") ? "admin-alert" : "admin-alert admin-alert--danger"}>{message}</p> : null}
    </div>
  );
}
