"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { contractRecords } from "@/lib/contracts";
import { useCurrentAppUser } from "@/lib/current-user";
import { parseCalendarFile, type CalendarOccurrence } from "@/lib/ics-import";
import { authedFetch } from "@/lib/api-client";
import {
  addMinutesToTime,
  FINANCE_COLUMNS,
  formatCOP,
  loadActiveAssignments,
  loadFinancesFor,
  moneyInput,
  normalizeFinance,
  parseMoney,
  type PaymentStatus,
  type ServiceFinanceRecord
} from "@/lib/services";
import {
  addDays,
  dayLabel,
  findConflicts,
  formatShortDate,
  friendlyDbError,
  hhmm,
  loadFleetOptions,
  loadServicesBetween,
  ROUTE_COLUMNS,
  SERVICE_COLUMNS,
  SERVICE_STATUS_LABEL,
  summarizeByDriver,
  todayBogota,
  weekDays,
  weekRangeLabel,
  weekStartOf,
  type DriverOption,
  type RouteRecord,
  type ServiceRecord,
  type ServiceStatus,
  type VehicleOption
} from "@/lib/services";
import { supabase } from "@/lib/supabase";
import { StatusPill } from "./status-pill";

type Tab = "agenda" | "resumen" | "calendar";

type SyncErrorView = { fecha: string; hora: string; titulo: string; accion: string; motivo: string };

/** Los registros antiguos guardaban el error como texto; los nuevos como objeto. */
function normalizeSyncErrors(value: unknown): SyncErrorView[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (item && typeof item === "object") {
      const row = item as Partial<SyncErrorView>;
      return { fecha: row.fecha ?? "", hora: row.hora ?? "", titulo: row.titulo ?? "", accion: row.accion ?? "", motivo: row.motivo ?? "" };
    }
    const text = String(item);
    const match = text.match(/^(\d{4}-\d{2}-\d{2})\s+(.*?):\s(.*)$/);
    return match
      ? { fecha: match[1], hora: "", titulo: match[2], accion: "", motivo: match[3] }
      : { fecha: "", hora: "", titulo: "", accion: "", motivo: text };
  });
}

const ACTION_LABEL: Record<string, string> = { crear: "No se creo", actualizar: "No se actualizo", cancelar: "No se cancelo" };

function SyncErrorList({ errors, onGoTo }: { errors: SyncErrorView[]; onGoTo?: (fecha: string) => void }) {
  return (
    <div className="sync-errors">
      {errors.map((error, index) => (
        <div className="sync-error" key={`${error.fecha}-${error.titulo}-${index}`}>
          <div>
            <strong>
              {error.fecha ? formatShortDate(error.fecha) : "Sin fecha"}
              {error.hora ? ` · ${error.hora}` : ""} — {error.titulo || "Evento"}
            </strong>
            <p>
              {ACTION_LABEL[error.accion] ? <span className="status-pill status-pill--danger">{ACTION_LABEL[error.accion]}</span> : null} {error.motivo}
            </p>
          </div>
          {onGoTo && error.fecha ? (
            <button className="ghost-button small-button" onClick={() => onGoTo(error.fecha)} type="button">
              Ver dia
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

type Draft = {
  id: string;
  fecha: string;
  hora_inicio: string;
  hora_fin: string;
  titulo: string;
  cliente: string;
  contrato_referencia: string;
  origen: string;
  destino: string;
  pasajeros: string;
  descripcion: string;
  ruta_id: string;
  vehiculo_id: string;
  conductor_id: string;
  estado: ServiceStatus;
  valor: string;
  costo_conductor: string;
  peajes_cantidad: string;
  costo_peajes: string;
  otros_costos: string;
  estado_pago: PaymentStatus;
  tercerizado: boolean;
  tercero_nombre: string;
  tercero_placa: string;
  tercero_conductor: string;
  tercero_telefono: string;
  pago_tercero: string;
  estado_pago_tercero: PaymentStatus;
};

const financeDraft = (finance?: ServiceFinanceRecord) => ({
  valor: moneyInput(finance?.valor_servicio ?? 0),
  costo_conductor: moneyInput(finance?.costo_conductor ?? 0),
  peajes_cantidad: finance?.peajes_cantidad ? String(finance.peajes_cantidad) : "",
  costo_peajes: moneyInput(finance?.costo_peajes ?? 0),
  otros_costos: moneyInput(finance?.otros_costos ?? 0),
  estado_pago: finance?.estado_pago ?? ("PENDIENTE" as PaymentStatus),
  pago_tercero: moneyInput(finance?.pago_tercero ?? 0),
  estado_pago_tercero: finance?.estado_pago_tercero ?? ("PENDIENTE" as PaymentStatus)
});

const emptyThirdParty = {
  tercerizado: false,
  tercero_nombre: "",
  tercero_placa: "",
  tercero_conductor: "",
  tercero_telefono: ""
};

const emptyDraft = (fecha: string): Draft => ({
  id: "",
  fecha,
  hora_inicio: "06:00",
  hora_fin: "",
  titulo: "",
  cliente: "",
  contrato_referencia: "",
  origen: "",
  destino: "",
  pasajeros: "",
  descripcion: "",
  ruta_id: "",
  vehiculo_id: "",
  conductor_id: "",
  estado: "PROGRAMADO",
  ...emptyThirdParty,
  ...financeDraft()
});

function draftFromService(service: ServiceRecord, finance?: ServiceFinanceRecord): Draft {
  return {
    ...financeDraft(finance),
    id: service.id,
    fecha: service.fecha,
    hora_inicio: hhmm(service.hora_inicio),
    hora_fin: hhmm(service.hora_fin),
    titulo: service.titulo,
    cliente: service.cliente ?? "",
    contrato_referencia: service.contrato_referencia ?? "",
    origen: service.origen ?? "",
    destino: service.destino ?? "",
    pasajeros: service.pasajeros?.toString() ?? "",
    descripcion: service.descripcion ?? "",
    ruta_id: service.ruta_id ?? "",
    vehiculo_id: service.vehiculo_id ?? "",
    conductor_id: service.conductor_id ?? "",
    estado: service.estado,
    tercerizado: Boolean(service.tercerizado),
    tercero_nombre: service.tercero_nombre ?? "",
    tercero_placa: service.tercero_placa ?? "",
    tercero_conductor: service.tercero_conductor ?? "",
    tercero_telefono: service.tercero_telefono ?? ""
  };
}

function draftToRow(draft: Draft) {
  return {
    fecha: draft.fecha,
    hora_inicio: draft.hora_inicio,
    hora_fin: draft.hora_fin || null,
    titulo: draft.titulo.trim(),
    cliente: draft.cliente.trim() || null,
    contrato_referencia: draft.contrato_referencia.trim() || null,
    origen: draft.origen.trim() || null,
    destino: draft.destino.trim() || null,
    pasajeros: draft.pasajeros.trim() ? Number(draft.pasajeros) : null,
    descripcion: draft.descripcion.trim() || null,
    ruta_id: draft.ruta_id || null,
    vehiculo_id: draft.tercerizado ? null : draft.vehiculo_id || null,
    conductor_id: draft.tercerizado ? null : draft.conductor_id || null,
    estado: draft.estado,
    tercerizado: draft.tercerizado,
    tercero_nombre: draft.tercerizado ? draft.tercero_nombre.trim() || null : null,
    tercero_placa: draft.tercerizado ? draft.tercero_placa.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || null : null,
    tercero_conductor: draft.tercerizado ? draft.tercero_conductor.trim() || null : null,
    tercero_telefono: draft.tercerizado ? draft.tercero_telefono.trim() || null : null,
    updated_at: new Date().toISOString()
  };
}

export function ServicesAdminPanel() {
  const { user } = useCurrentAppUser();
  const [tab, setTab] = useState<Tab>("agenda");
  const [weekStart, setWeekStart] = useState(() => weekStartOf(todayBogota()));
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [vehicles, setVehicles] = useState<VehicleOption[]>([]);
  const [routes, setRoutes] = useState<RouteRecord[]>([]);
  const [filterDriver, setFilterDriver] = useState("");
  const [filterVehicle, setFilterVehicle] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "danger" | "warn"; text: string } | null>(null);
  const [finances, setFinances] = useState<Record<string, ServiceFinanceRecord>>({});
  const [assignments, setAssignments] = useState<Array<{ vehiculo_id: string; conductor_id: string }>>([]);
  const [syncState, setSyncState] = useState<{
    running: boolean;
    text: string;
    tone: "ok" | "warn" | "danger" | "muted";
    errors: SyncErrorView[];
  }>({
    running: false,
    text: "",
    tone: "muted",
    errors: []
  });
  const [showSyncErrors, setShowSyncErrors] = useState(false);
  const [thirdPartyHistory, setThirdPartyHistory] = useState<string[]>([]);
  const today = todayBogota();
  const days = useMemo(() => weekDays(weekStart), [weekStart]);

  const loadWeek = useCallback(async () => {
    setIsLoading(true);
    const { data, error } = await loadServicesBetween(weekStart, addDays(weekStart, 6));
    setServices(data);
    setFinances(await loadFinancesFor(data.map((service) => service.id)));
    if (error) setMessage({ tone: "danger", text: error });
    setIsLoading(false);
  }, [weekStart]);

  useEffect(() => {
    void loadWeek();
  }, [loadWeek]);

  const runCalendarSync = useCallback(
    async (origen: "MANUAL" | "AUTOMATICA") => {
      setSyncState({ running: true, text: "Sincronizando con Google Calendar...", tone: "muted", errors: [] });
      const { data, status } = await authedFetch<{
        ok?: boolean;
        omitida?: boolean;
        configurado?: boolean;
        mensaje?: string;
        creados?: number;
        actualizados?: number;
        cancelados?: number;
        errores?: unknown[];
        ultima?: { iniciado_at: string; ok: boolean; mensaje: string | null };
      }>("/api/calendar-sync", { method: "POST", body: JSON.stringify({ origen }) });
      if (status === 400 && data.configurado === false) {
        setSyncState({ running: false, text: "Google Calendar aun no esta enlazado.", tone: "warn", errors: [] });
        return;
      }
      if (!data.ok) {
        setSyncState({ running: false, text: data.mensaje ?? "No fue posible sincronizar.", tone: "danger", errors: normalizeSyncErrors(data.errores) });
        return;
      }
      if (data.omitida) {
        const pending = normalizeSyncErrors(data.errores);
        const when = data.ultima?.iniciado_at
          ? new Date(data.ultima.iniciado_at).toLocaleTimeString("es-CO", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit" })
          : "";
        setSyncState({
          running: false,
          text: `Google Calendar al dia (ultima lectura ${when})${pending.length ? `, ${pending.length} evento(s) con error` : ""}.`,
          tone: pending.length ? "warn" : "ok",
          errors: pending
        });
        return;
      }
      const changes = (data.creados ?? 0) + (data.actualizados ?? 0) + (data.cancelados ?? 0);
      setSyncState({
        running: false,
        text: `Google Calendar sincronizado: ${data.creados ?? 0} nuevos, ${data.actualizados ?? 0} actualizados, ${data.cancelados ?? 0} cancelados${data.errores?.length ? `, ${data.errores.length} con error` : ""}.`,
        tone: data.errores?.length ? "warn" : "ok",
        errors: normalizeSyncErrors(data.errores)
      });
      if (changes) void loadWeek();
    },
    [loadWeek]
  );

  // Al abrir la agenda se sincroniza (el servidor la omite si se hizo hace menos de 10 min).
  useEffect(() => {
    void runCalendarSync("AUTOMATICA");
  }, [runCalendarSync]);

  useEffect(() => {
    async function loadCatalogs() {
      const fleet = await loadFleetOptions();
      setDrivers(fleet.drivers);
      setVehicles(fleet.vehicles);
      setAssignments(await loadActiveAssignments());
      if (supabase) {
        const { data: thirdRows } = await supabase
          .from("servicios")
          .select("tercero_nombre")
          .eq("tercerizado", true)
          .not("tercero_nombre", "is", null)
          .order("fecha", { ascending: false })
          .limit(300);
        setThirdPartyHistory((thirdRows ?? []).map((row) => row.tercero_nombre as string));
      }
      if (supabase) {
        const { data } = await supabase.from("rutas").select(ROUTE_COLUMNS).eq("activa", true).order("nombre");
        setRoutes((data ?? []) as RouteRecord[]);
      }
    }
    void loadCatalogs();
  }, []);

  const driverName = useCallback(
    (id: string | null) => drivers.find((driver) => driver.id === id)?.nombre_completo ?? "Sin conductor",
    [drivers]
  );
  const vehiclePlate = useCallback(
    (id: string | null) => vehicles.find((vehicle) => vehicle.id === id)?.placa ?? "Sin vehiculo",
    [vehicles]
  );

  const visibleServices = useMemo(
    () =>
      services.filter(
        (service) =>
          (!filterDriver ||
            (filterDriver === "NONE"
              ? !service.conductor_id && !service.tercerizado
              : filterDriver === "TERCERO"
                ? service.tercerizado
                : service.conductor_id === filterDriver)) &&
          (!filterVehicle || service.vehiculo_id === filterVehicle)
      ),
    [filterDriver, filterVehicle, services]
  );

  const stats = useMemo(() => {
    const active = services.filter((service) => service.estado !== "CANCELADO");
    return {
      total: active.length,
      completados: active.filter((service) => service.estado === "COMPLETADO").length,
      sinAsignar: active.filter((service) =>
        service.tercerizado ? !service.tercero_nombre : !service.conductor_id || !service.vehiculo_id
      ).length,
      hoy: active.filter((service) => service.fecha === today).length
    };
  }, [services, today]);

  const conflicts = useMemo(() => {
    if (!draft) return [];
    return findConflicts(
      {
        id: draft.id,
        fecha: draft.fecha,
        hora_inicio: draft.hora_inicio,
        hora_fin: draft.hora_fin || null,
        conductor_id: draft.conductor_id || null,
        vehiculo_id: draft.vehiculo_id || null,
        estado: draft.estado
      },
      services
    );
  }, [draft, services]);

  const capacityWarning = useMemo(() => {
    if (!draft?.vehiculo_id || !draft.pasajeros) return "";
    const capacity = vehicles.find((vehicle) => vehicle.id === draft.vehiculo_id)?.capacidad;
    return capacity && Number(draft.pasajeros) > capacity
      ? `El vehiculo tiene capacidad para ${capacity} pasajeros y el servicio indica ${draft.pasajeros}.`
      : "";
  }, [draft, vehicles]);

  const applyRoute = (routeId: string) => {
    if (!draft) return;
    const route = routes.find((item) => item.id === routeId);
    if (!route) {
      setDraft({ ...draft, ruta_id: "" });
      return;
    }
    const next: Draft = { ...draft, ruta_id: routeId };
    if (!next.titulo) next.titulo = route.nombre;
    if (!next.cliente && route.cliente) next.cliente = route.cliente;
    if (route.tipo === "RECOGIDA") {
      if (route.destino_nombre) next.destino = route.destino_nombre;
    } else if (route.destino_nombre) {
      next.origen = route.destino_nombre;
    }
    if (route.hora_objetivo && route.duracion_estimada_min) {
      const objetivo = hhmm(route.hora_objetivo);
      if (route.tipo === "RECOGIDA") {
        next.hora_inicio = addMinutesToTime(objetivo, -route.duracion_estimada_min);
        next.hora_fin = objetivo;
      } else {
        next.hora_inicio = objetivo;
        next.hora_fin = addMinutesToTime(objetivo, route.duracion_estimada_min);
      }
    }
    setDraft(next);
  };

  const applyContract = (value: string) => {
    if (!draft) return;
    const contract = contractRecords.find((item) => item.numeroContrato === value.trim().padStart(4, "0"));
    setDraft({
      ...draft,
      contrato_referencia: value,
      cliente: draft.cliente || contract?.nombreSuscritoContrato || "",
      origen: draft.origen || contract?.lugarRecogida || "",
      titulo: draft.titulo || contract?.detalleRecorrido || ""
    });
  };

  const saveDraft = async () => {
    if (!supabase || !draft) return;
    if (!draft.titulo.trim() || !draft.fecha || !draft.hora_inicio) {
      setMessage({ tone: "danger", text: "Completa fecha, hora de inicio y nombre del servicio." });
      return;
    }
    if (draft.hora_fin && draft.hora_fin <= draft.hora_inicio) {
      setMessage({ tone: "danger", text: "La hora final debe ser mayor que la hora de inicio." });
      return;
    }
    setIsSaving(true);
    const row = draftToRow(draft);
    const result = draft.id
      ? await supabase.from("servicios").update(row).eq("id", draft.id).select(SERVICE_COLUMNS).single()
      : await supabase
          .from("servicios")
          .insert({ ...row, origen_registro: "MANUAL" })
          .select(SERVICE_COLUMNS)
          .single();
    setIsSaving(false);

    if (result.error || !result.data) {
      setMessage({ tone: "danger", text: friendlyDbError(result.error?.message) });
      return;
    }
    const saved = result.data as ServiceRecord;
    const financeRow = {
      servicio_id: saved.id,
      valor_servicio: parseMoney(draft.valor),
      costo_conductor: parseMoney(draft.costo_conductor),
      peajes_cantidad: Number(draft.peajes_cantidad) || 0,
      costo_peajes: parseMoney(draft.costo_peajes),
      otros_costos: parseMoney(draft.otros_costos),
      estado_pago: draft.estado_pago,
      pago_tercero: draft.tercerizado ? parseMoney(draft.pago_tercero) : 0,
      estado_pago_tercero: draft.tercerizado ? draft.estado_pago_tercero : "NO_APLICA",
      updated_at: new Date().toISOString()
    };
    if (draft.tercerizado) {
      // En un servicio tercerizado la empresa no asume conductor, peajes ni otros costos.
      financeRow.costo_conductor = 0;
      financeRow.peajes_cantidad = 0;
      financeRow.costo_peajes = 0;
      financeRow.otros_costos = 0;
    }
    const hasFinance =
      finances[saved.id] ||
      financeRow.pago_tercero ||
      financeRow.valor_servicio ||
      financeRow.costo_conductor ||
      financeRow.costo_peajes ||
      financeRow.otros_costos;
    if (hasFinance) {
      const financeResult = await supabase.from("servicio_finanzas").upsert(financeRow).select(FINANCE_COLUMNS).single();
      if (financeResult.error) {
        setMessage({ tone: "warn", text: `El servicio se guardo, pero no el valor: ${friendlyDbError(financeResult.error.message)}` });
      } else if (financeResult.data) {
        setFinances((current) => ({ ...current, [saved.id]: normalizeFinance(financeResult.data as ServiceFinanceRecord) }));
      }
    }
    setServices((current) =>
      [...current.filter((service) => service.id !== saved.id), saved].sort((a, b) =>
        `${a.fecha}${a.hora_inicio}`.localeCompare(`${b.fecha}${b.hora_inicio}`)
      )
    );
    setDraft(null);
    setMessage((current) =>
      current?.tone === "warn" && current.text.startsWith("El servicio se guardo")
        ? current
        : { tone: "ok", text: draft.id ? "Servicio actualizado." : "Servicio agendado y visible para el conductor." }
    );
  };

  const deleteService = async () => {
    if (!supabase || !draft?.id) return;
    if (!window.confirm("Eliminar este servicio definitivamente? Si ya se presto, mejor marcalo como cancelado.")) return;
    const { error } = await supabase.from("servicios").delete().eq("id", draft.id);
    if (error) {
      setMessage({ tone: "danger", text: friendlyDbError(error.message) });
      return;
    }
    setServices((current) => current.filter((service) => service.id !== draft.id));
    setDraft(null);
    setMessage({ tone: "ok", text: "Servicio eliminado." });
  };

  const copyWeek = async () => {
    if (!supabase) return;
    const source = services.filter((service) => service.estado !== "CANCELADO");
    if (!source.length) return;
    if (!window.confirm(`Copiar ${source.length} servicio(s) a la semana siguiente con el mismo conductor y vehiculo?`)) return;
    let ok = 0;
    const errors: string[] = [];
    for (const service of source) {
      const { data: copied, error } = await supabase
        .from("servicios")
        .insert({
          ...draftToRow(draftFromService(service)),
          fecha: addDays(service.fecha, 7),
          estado: "PROGRAMADO",
          origen_registro: "MANUAL"
        })
        .select("id")
        .single();
      if (error || !copied) errors.push(`${service.titulo}: ${friendlyDbError(error?.message)}`);
      else {
        ok += 1;
        const finance = finances[service.id];
        if (finance) {
          await supabase.from("servicio_finanzas").insert({
            servicio_id: copied.id,
            valor_servicio: finance.valor_servicio,
            costo_conductor: finance.costo_conductor,
            costo_peajes: finance.costo_peajes,
            peajes_cantidad: finance.peajes_cantidad,
            otros_costos: finance.otros_costos,
            pago_tercero: finance.pago_tercero,
            estado_pago_tercero: finance.pago_tercero ? "PENDIENTE" : finance.estado_pago_tercero
          });
        }
      }
    }
    setMessage({
      tone: errors.length ? "warn" : "ok",
      text: `${ok} servicio(s) copiados a la semana siguiente.${errors.length ? ` No se copiaron ${errors.length}: ${errors.slice(0, 3).join(" | ")}` : ""}`
    });
  };

  const summary = useMemo(() => summarizeByDriver(services), [services]);
  const knownThirdParties = useMemo(
    () =>
      [...new Set([...thirdPartyHistory, ...services.map((service) => service.tercero_nombre ?? "")].map((name) => name.trim()).filter(Boolean))].sort(),
    [services, thirdPartyHistory]
  );
  const vehicleUsage = useMemo(() => {
    const map = new Map<string, number>();
    services
      .filter((service) => service.estado !== "CANCELADO" && service.vehiculo_id)
      .forEach((service) => map.set(service.vehiculo_id as string, (map.get(service.vehiculo_id as string) ?? 0) + 1));
    return vehicles.map((vehicle) => ({ vehicle, count: map.get(vehicle.id) ?? 0 })).sort((a, b) => b.count - a.count);
  }, [services, vehicles]);

  return (
    <div className="stack-lg">
      <div className="stats-grid">
        <article className="stat-card">
          <p className="eyebrow">Semana</p>
          <p className="stat-value">{stats.total}</p>
          <p className="muted">Servicios programados</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Hoy</p>
          <p className="stat-value">{stats.hoy}</p>
          <p className="muted">{formatShortDate(today)}</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Completados</p>
          <p className="stat-value">{stats.completados}</p>
          <p className="muted">Cerrados por el conductor</p>
        </article>
        <article className="stat-card">
          <p className="eyebrow">Por asignar</p>
          <p className="stat-value" style={{ color: stats.sinAsignar ? "var(--coral-strong)" : undefined }}>
            {stats.sinAsignar}
          </p>
          <p className="muted">Sin conductor o vehiculo</p>
        </article>
      </div>

      {message ? (
        <p className={`admin-alert ${message.tone === "danger" ? "admin-alert--danger" : message.tone === "warn" ? "admin-alert--warn" : ""}`}>
          {message.text}
        </p>
      ) : null}

      {syncState.text ? (
        <div className="sync-line">
          <span className={`sync-dot sync-dot--${syncState.running ? "running" : syncState.tone}`} />
          <span>{syncState.text}</span>
          {!syncState.running ? (
            <button className="link-button" onClick={() => (syncState.tone === "warn" && syncState.text.includes("enlazado") ? setTab("calendar") : void runCalendarSync("MANUAL"))} type="button">
              {syncState.tone === "warn" && syncState.text.includes("enlazado") ? "Como enlazarlo" : "Sincronizar ahora"}
            </button>
          ) : null}
          {syncState.errors.length ? (
            <button className="link-button link-button--danger" onClick={() => setShowSyncErrors(!showSyncErrors)} type="button">
              {showSyncErrors ? "Ocultar errores" : `Ver ${syncState.errors.length === 1 ? "el error" : `los ${syncState.errors.length} errores`}`}
            </button>
          ) : null}
        </div>
      ) : null}
      {showSyncErrors && syncState.errors.length ? (
        <SyncErrorList
          errors={syncState.errors}
          onGoTo={(fecha) => {
            setWeekStart(weekStartOf(fecha));
            setTab("agenda");
          }}
        />
      ) : null}

      <div className="tabs" role="tablist">
        {(
          [
            ["agenda", "Agenda semanal"],
            ["resumen", "Resumen por conductor"],
            ["calendar", "Google Calendar"]
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <button className={tab === key ? "tab is-active" : "tab"} key={key} onClick={() => setTab(key)} role="tab" type="button">
            {label}
          </button>
        ))}
      </div>

      {tab !== "calendar" ? (
        <div className="toolbar">
          <button className="icon-button" onClick={() => setWeekStart(addDays(weekStart, -7))} title="Semana anterior" type="button">
            ‹
          </button>
          <span className="week-label">{weekRangeLabel(weekStart)}</span>
          <button className="icon-button" onClick={() => setWeekStart(addDays(weekStart, 7))} title="Semana siguiente" type="button">
            ›
          </button>
          <button className="ghost-button small-button" onClick={() => setWeekStart(weekStartOf(today))} type="button">
            Hoy
          </button>
          {tab === "agenda" ? (
            <>
              <select className="select-field" onChange={(event) => setFilterDriver(event.target.value)} value={filterDriver}>
                <option value="">Todos los conductores</option>
                <option value="NONE">Sin conductor asignado</option>
                <option value="TERCERO">Solo tercerizados</option>
                {drivers.map((driver) => (
                  <option key={driver.id} value={driver.id}>
                    {driver.nombre_completo}
                  </option>
                ))}
              </select>
              <select className="select-field" onChange={(event) => setFilterVehicle(event.target.value)} value={filterVehicle}>
                <option value="">Todos los vehiculos</option>
                {vehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>
                    {vehicle.placa}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <span className="spacer" />
          <button className="ghost-button small-button" disabled={!services.length} onClick={() => void copyWeek()} type="button">
            Copiar a semana siguiente
          </button>
          <button className="primary-button small-button" onClick={() => setDraft(emptyDraft(days.includes(today) ? today : weekStart))} type="button">
            + Nuevo servicio
          </button>
        </div>
      ) : null}

      {tab === "agenda" ? (
        isLoading ? (
          <p className="muted">Cargando agenda...</p>
        ) : (
          <div className="week-grid">
            {days.map((day) => {
              const label = dayLabel(day);
              const dayServices = visibleServices.filter((service) => service.fecha === day);
              return (
                <section className={day === today ? "day-column is-today" : "day-column"} key={day}>
                  <div className="day-column__head">
                    <strong>{label.dia}</strong>
                    <span className="day-number">{label.numero}</span>
                  </div>
                  {dayServices.map((service) => {
                    const unassigned = service.tercerizado ? !service.tercero_nombre : !service.conductor_id || !service.vehiculo_id;
                    return (
                      <button
                        className={`service-card service-card--${service.estado}${service.tercerizado ? " service-card--outsourced" : ""}${unassigned && service.estado === "PROGRAMADO" ? " service-card--unassigned" : ""}`}
                        key={service.id}
                        onClick={() => setDraft(draftFromService(service, finances[service.id]))}
                        type="button"
                      >
                        <span className="service-card__time">
                          {hhmm(service.hora_inicio)}
                          {service.hora_fin ? ` - ${hhmm(service.hora_fin)}` : ""}
                        </span>
                        <strong>{service.titulo}</strong>
                        {service.tercerizado ? (
                          <>
                            <span className="outsourced-tag">Tercerizado</span>
                            <span className="muted">{service.tercero_nombre || "Sin proveedor"}</span>
                            <span className="muted">
                              {service.tercero_placa || "Sin placa"}
                              {service.origen_registro === "GOOGLE_CALENDAR" ? " · Calendar" : ""}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="muted">{driverName(service.conductor_id)}</span>
                            <span className="muted">
                              {vehiclePlate(service.vehiculo_id)}
                              {service.ruta_id ? " · Ruta" : ""}
                              {service.origen_registro === "GOOGLE_CALENDAR" ? " · Calendar" : ""}
                            </span>
                          </>
                        )}
                        {finances[service.id]?.valor_servicio ? (
                          <span className="service-card__money">
                            {formatCOP(finances[service.id].valor_servicio)}
                            {service.tercerizado && finances[service.id].pago_tercero ? (
                              <small> · gana {formatCOP(finances[service.id].valor_servicio - finances[service.id].pago_tercero)}</small>
                            ) : null}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                  <button className="day-add" onClick={() => setDraft(emptyDraft(day))} type="button">
                    + Agregar
                  </button>
                </section>
              );
            })}
          </div>
        )
      ) : null}

      {tab === "resumen" ? (
        <div className="grid-two two-columns">
          <article className="table-card">
            <div className="table-card__header">
              <div>
                <p className="eyebrow">Conductores</p>
                <h2>Servicios de la semana</h2>
              </div>
            </div>
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Conductor</th>
                  <th>Asignados</th>
                  <th>Hechos</th>
                  <th>Avance</th>
                </tr>
              </thead>
              <tbody>
                {summary.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      Sin servicios esta semana.
                    </td>
                  </tr>
                ) : (
                  summary
                    .sort((a, b) => b.asignados - a.asignados)
                    .map((row) => (
                      <tr key={row.conductorId ?? (row.tercerizado ? "terceros" : "none")}>
                        <td>
                          <strong>{row.conductorId ? driverName(row.conductorId) : row.tercerizado ? "Tercerizados" : "Sin asignar"}</strong>
                          {row.cancelados ? <div className="muted">{row.cancelados} cancelado(s)</div> : null}
                        </td>
                        <td>{row.asignados}</td>
                        <td>{row.completados}</td>
                        <td>
                          <div className="progress" title={`${row.completados} de ${row.asignados}`}>
                            <span style={{ width: `${row.asignados ? (row.completados / row.asignados) * 100 : 0}%` }} />
                          </div>
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </article>
          <article className="table-card">
            <div className="table-card__header">
              <div>
                <p className="eyebrow">Recursos</p>
                <h2>Uso de vehiculos</h2>
              </div>
            </div>
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Vehiculo</th>
                  <th>Capacidad</th>
                  <th>Servicios</th>
                </tr>
              </thead>
              <tbody>
                {vehicleUsage.map(({ vehicle, count }) => (
                  <tr key={vehicle.id}>
                    <td>
                      <strong>{vehicle.placa}</strong> <span className="muted">{vehicle.tipo_vehiculo}</span>
                    </td>
                    <td>{vehicle.capacidad ?? "-"}</td>
                    <td>{count === 0 ? <span className="status-pill status-pill--muted">Libre</span> : count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </div>
      ) : null}

      {tab === "calendar" ? (
        <CalendarSyncCard onSync={() => void runCalendarSync("MANUAL")} syncState={syncState} />
      ) : null}

      {tab === "calendar" ? (
        <CalendarImport
          drivers={drivers}
          onImported={(count) => {
            setMessage({ tone: "ok", text: `${count} servicio(s) importados desde Google Calendar. Asigna conductor y vehiculo en la agenda.` });
            setTab("agenda");
            void loadWeek();
          }}
          userDocument={user?.documento ?? ""}
          vehicles={vehicles}
        />
      ) : null}

      {draft ? (
        <div className="drawer-backdrop" onClick={(event) => event.target === event.currentTarget && setDraft(null)}>
          <aside aria-label="Servicio" className="drawer">
            <div className="drawer__head">
              <div>
                <p className="eyebrow">{draft.id ? "Editar servicio" : "Nuevo servicio"}</p>
                <h2>{draft.titulo || "Servicio sin nombre"}</h2>
              </div>
              <button className="icon-button" onClick={() => setDraft(null)} type="button">
                ✕
              </button>
            </div>

            <div className="form-grid">
              <label className="field">
                <span>Fecha</span>
                <input onChange={(event) => setDraft({ ...draft, fecha: event.target.value })} type="date" value={draft.fecha} />
              </label>
              <label className="field">
                <span>Hora inicio</span>
                <input onChange={(event) => setDraft({ ...draft, hora_inicio: event.target.value })} type="time" value={draft.hora_inicio} />
              </label>
              <label className="field">
                <span>Hora fin</span>
                <input onChange={(event) => setDraft({ ...draft, hora_fin: event.target.value })} type="time" value={draft.hora_fin} />
              </label>
              <label className="field span-all">
                <span>Nombre del servicio</span>
                <input onChange={(event) => setDraft({ ...draft, titulo: event.target.value })} placeholder="Ej: Ruta personal planta - turno A" value={draft.titulo} />
              </label>
              <div className="field span-all">
                <span>Quien presta el servicio</span>
                <div className="segmented-control" role="radiogroup">
                  <button
                    aria-checked={!draft.tercerizado}
                    className={!draft.tercerizado ? "segment is-active" : "segment"}
                    onClick={() => setDraft({ ...draft, tercerizado: false })}
                    role="radio"
                    type="button"
                  >
                    Flota propia
                  </button>
                  <button
                    aria-checked={draft.tercerizado}
                    className={draft.tercerizado ? "segment is-active" : "segment"}
                    onClick={() => setDraft({ ...draft, tercerizado: true, conductor_id: "", vehiculo_id: "", ruta_id: "" })}
                    role="radio"
                    type="button"
                  >
                    Tercerizado (vehiculo subcontratado)
                  </button>
                </div>
              </div>
              {draft.tercerizado ? (
                <>
                  <label className="field span-2">
                    <span>Empresa o propietario subcontratado</span>
                    <input list="terceros-lista" onChange={(event) => setDraft({ ...draft, tercero_nombre: event.target.value })} placeholder="Ej: Transportes del Caribe" value={draft.tercero_nombre} />
                    <datalist id="terceros-lista">
                      {knownThirdParties.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </label>
                  <label className="field">
                    <span>Placa del vehiculo</span>
                    <input onChange={(event) => setDraft({ ...draft, tercero_placa: event.target.value.toUpperCase() })} value={draft.tercero_placa} />
                  </label>
                  <label className="field span-2">
                    <span>Conductor del tercero</span>
                    <input onChange={(event) => setDraft({ ...draft, tercero_conductor: event.target.value })} value={draft.tercero_conductor} />
                  </label>
                  <label className="field">
                    <span>Telefono</span>
                    <input inputMode="tel" onChange={(event) => setDraft({ ...draft, tercero_telefono: event.target.value })} value={draft.tercero_telefono} />
                  </label>
                </>
              ) : null}
              {!draft.tercerizado ? (
              <label className="field span-all">
                <span>Ruta predefinida (opcional)</span>
                <select className="select-field" onChange={(event) => applyRoute(event.target.value)} value={draft.ruta_id}>
                  <option value="">Sin ruta (servicio punto a punto)</option>
                  {routes.map((route) => (
                    <option key={route.id} value={route.id}>
                      {route.nombre} · {route.tipo === "RECOGIDA" ? "llegada" : "salida"} {hhmm(route.hora_objetivo)}
                    </option>
                  ))}
                </select>
                <span className="field-hint">Al elegir ruta se calculan las horas con el tiempo estimado del recorrido.</span>
              </label>
              ) : null}
              {!draft.tercerizado ? (
              <>
              <label className="field">
                <span>Conductor</span>
                <select
                  className="select-field"
                  onChange={(event) => {
                    const conductorId = event.target.value;
                    const assigned = assignments.filter((row) => row.conductor_id === conductorId);
                    setDraft({
                      ...draft,
                      conductor_id: conductorId,
                      vehiculo_id: draft.vehiculo_id || (assigned.length === 1 ? assigned[0].vehiculo_id : "")
                    });
                  }}
                  value={draft.conductor_id}
                >
                  <option value="">Sin asignar</option>
                  {drivers.map((driver) => (
                    <option key={driver.id} value={driver.id}>
                      {driver.nombre_completo}
                      {driver.estado !== "ACTIVO" ? " (inactivo)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Vehiculo</span>
                <select className="select-field" onChange={(event) => setDraft({ ...draft, vehiculo_id: event.target.value })} value={draft.vehiculo_id}>
                  <option value="">Sin asignar</option>
                  {vehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>
                      {vehicle.placa} · {vehicle.capacidad ?? "?"} pax
                      {vehicle.estado !== "ACTIVO" ? " (inactivo)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              </>
              ) : null}
              <label className="field">
                <span>Pasajeros</span>
                <input inputMode="numeric" onChange={(event) => setDraft({ ...draft, pasajeros: event.target.value.replace(/\D/g, "") })} value={draft.pasajeros} />
              </label>
              <label className="field">
                <span>Contrato</span>
                <input list="contratos-servicio" onChange={(event) => applyContract(event.target.value)} placeholder="Ej: 0012" value={draft.contrato_referencia} />
                <datalist id="contratos-servicio">
                  {contractRecords.map((contract) => (
                    <option key={contract.numeroContrato} value={contract.numeroContrato}>
                      {contract.nombreSuscritoContrato}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="field span-2">
                <span>Cliente</span>
                <input onChange={(event) => setDraft({ ...draft, cliente: event.target.value })} value={draft.cliente} />
              </label>
              <label className="field span-2">
                <span>Origen / recogida</span>
                <input onChange={(event) => setDraft({ ...draft, origen: event.target.value })} value={draft.origen} />
              </label>
              <label className="field">
                <span>Estado</span>
                <select className="select-field" onChange={(event) => setDraft({ ...draft, estado: event.target.value as ServiceStatus })} value={draft.estado}>
                  {(Object.keys(SERVICE_STATUS_LABEL) as ServiceStatus[]).map((status) => (
                    <option key={status} value={status}>
                      {SERVICE_STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field span-all">
                <span>Destino</span>
                <input onChange={(event) => setDraft({ ...draft, destino: event.target.value })} value={draft.destino} />
              </label>
              <label className="field span-all">
                <span>Indicaciones para el conductor</span>
                <textarea className="text-area" onChange={(event) => setDraft({ ...draft, descripcion: event.target.value })} rows={3} value={draft.descripcion} />
              </label>
            </div>

            {draft.tercerizado ? (
            <div className="finance-box">
              <div className="section-title-row">
                <div>
                  <p className="eyebrow">Valor y utilidad (solo administradores)</p>
                  <strong>Utilidad: {formatCOP(parseMoney(draft.valor) - parseMoney(draft.pago_tercero))}</strong>
                </div>
              </div>
              <div className="form-grid">
                <MoneyField label="Cobrado al cliente" onChange={(value) => setDraft({ ...draft, valor: value })} value={draft.valor} />
                <MoneyField label="Pago al tercero" onChange={(value) => setDraft({ ...draft, pago_tercero: value })} value={draft.pago_tercero} />
                <label className="field">
                  <span>Cobro al cliente</span>
                  <select className="select-field" onChange={(event) => setDraft({ ...draft, estado_pago: event.target.value as PaymentStatus })} value={draft.estado_pago}>
                    <option value="PENDIENTE">Por cobrar</option>
                    <option value="PAGADO">Cobrado</option>
                    <option value="NO_APLICA">No aplica</option>
                  </select>
                </label>
                <label className="field">
                  <span>Pago al tercero</span>
                  <select className="select-field" onChange={(event) => setDraft({ ...draft, estado_pago_tercero: event.target.value as PaymentStatus })} value={draft.estado_pago_tercero}>
                    <option value="PENDIENTE">Por pagar</option>
                    <option value="PAGADO">Pagado</option>
                  </select>
                </label>
              </div>
              <p className="field-hint">En un servicio tercerizado no se registran combustible, viaticos ni peajes: los asume el tercero.</p>
            </div>
            ) : (
            <div className="finance-box">
              <div className="section-title-row">
                <div>
                  <p className="eyebrow">Valor y costos (solo administradores)</p>
                  <strong>
                    Margen: {formatCOP(parseMoney(draft.valor) - parseMoney(draft.costo_conductor) - parseMoney(draft.costo_peajes) - parseMoney(draft.otros_costos))}
                  </strong>
                </div>
              </div>
              <div className="form-grid">
                <MoneyField label="Valor del servicio" onChange={(value) => setDraft({ ...draft, valor: value })} value={draft.valor} />
                <MoneyField label="Conductor + aux. transporte" onChange={(value) => setDraft({ ...draft, costo_conductor: value })} value={draft.costo_conductor} />
                <label className="field">
                  <span>Estado de pago</span>
                  <select className="select-field" onChange={(event) => setDraft({ ...draft, estado_pago: event.target.value as PaymentStatus })} value={draft.estado_pago}>
                    <option value="PENDIENTE">Por cobrar</option>
                    <option value="PAGADO">Pagado</option>
                    <option value="NO_APLICA">No aplica</option>
                  </select>
                </label>
                <label className="field">
                  <span>Cantidad de peajes</span>
                  <input inputMode="numeric" onChange={(event) => setDraft({ ...draft, peajes_cantidad: event.target.value.replace(/\D/g, "") })} value={draft.peajes_cantidad} />
                </label>
                <MoneyField label="Valor peajes" onChange={(value) => setDraft({ ...draft, costo_peajes: value })} value={draft.costo_peajes} />
                <MoneyField label="Otros costos del servicio" onChange={(value) => setDraft({ ...draft, otros_costos: value })} value={draft.otros_costos} />
              </div>
              <p className="field-hint">El combustible se registra aparte en Costos y gastos (por tanqueo y vehiculo).</p>
            </div>
            )}

            {conflicts.length ? (
              <div className="conflict-box">
                <strong>Cruce de horario.</strong>{" "}
                {conflicts.map((service) => `${hhmm(service.hora_inicio)} ${service.titulo} (${driverName(service.conductor_id)} / ${vehiclePlate(service.vehiculo_id)})`).join("; ")}
                . La base de datos rechazara el guardado mientras exista el cruce.
              </div>
            ) : null}
            {capacityWarning ? <p className="admin-alert admin-alert--warn">{capacityWarning}</p> : null}

            <div className="action-row">
              <button className="primary-button" disabled={isSaving} onClick={() => void saveDraft()} type="button">
                {isSaving ? "Guardando..." : draft.id ? "Guardar cambios" : "Agendar servicio"}
              </button>
              <button className="ghost-button" onClick={() => setDraft(null)} type="button">
                Cerrar
              </button>
              <span className="spacer" />
              {draft.id ? (
                <button className="danger-button small-button" onClick={() => void deleteService()} type="button">
                  Eliminar
                </button>
              ) : null}
            </div>

            {draft.id ? <ServiceStopLog serviceId={draft.id} /> : null}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

export function MoneyField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <div className="money-input">
        <span>$</span>
        <input
          inputMode="numeric"
          onChange={(event) => onChange(moneyInput(parseMoney(event.target.value)))}
          placeholder="0"
          value={value}
        />
      </div>
    </label>
  );
}

type DiagnosticRow = {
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

function DayDiagnostic() {
  const [fecha, setFecha] = useState(todayBogota());
  const [rows, setRows] = useState<DiagnosticRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const run = async () => {
    setLoading(true);
    setError("");
    const { data } = await authedFetch<{ ok?: boolean; mensaje?: string; filas?: DiagnosticRow[] }>("/api/calendar-sync", {
      method: "POST",
      body: JSON.stringify({ accion: "diagnostico", fecha })
    });
    setLoading(false);
    if (!data.ok) {
      setError(data.mensaje ?? "No fue posible revisar el dia.");
      setRows(null);
      return;
    }
    setRows(data.filas ?? []);
  };

  const label: Record<DiagnosticRow["estadoAgenda"], [string, string]> = {
    EN_AGENDA: ["En la agenda", "status-pill--ok"],
    NO_ESTA: ["Falta en la agenda", "status-pill--danger"],
    SOLO_EN_AGENDA: ["Solo en la agenda", "status-pill--info"]
  };

  return (
    <article className="table-card stack-md" style={{ gridColumn: "1 / -1" }}>
      <div className="section-title-row">
        <div>
          <p className="eyebrow">Diagnostico</p>
          <h2>Comparar un dia: Google Calendar vs agenda</h2>
          <p className="muted">Muestra cada evento de Google ese dia y si esta en la agenda, para encontrar cual falta y por que.</p>
        </div>
        <div className="action-row">
          <input className="input" onChange={(event) => setFecha(event.target.value)} style={{ width: 170 }} type="date" value={fecha} />
          <button className="primary-button small-button" disabled={loading} onClick={() => void run()} type="button">
            {loading ? "Revisando..." : "Revisar dia"}
          </button>
        </div>
      </div>
      {error ? <p className="admin-alert admin-alert--danger">{error}</p> : null}
      {rows ? (
        rows.length === 0 ? (
          <p className="muted">Ni Google Calendar ni la agenda tienen servicios ese dia.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Evento / servicio</th>
                  <th>Resultado</th>
                  <th>Conductor / placa</th>
                  <th>Observacion</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.titulo}-${index}`}>
                    <td>{row.hora}</td>
                    <td>
                      <strong>{row.titulo}</strong>
                      {row.servicioEstado ? <div className="muted">{SERVICE_STATUS_LABEL[row.servicioEstado as ServiceStatus] ?? row.servicioEstado}</div> : null}
                    </td>
                    <td>
                      <span className={`status-pill ${label[row.estadoAgenda][1]}`}>{label[row.estadoAgenda][0]}</span>
                    </td>
                    <td>{[row.conductor, row.placa].filter(Boolean).join(" · ") || "-"}</td>
                    <td style={{ whiteSpace: "normal", minWidth: 220 }}>{row.nota || "Correcto"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </article>
  );
}

function CalendarSyncCard({
  syncState,
  onSync
}: {
  syncState: { running: boolean; text: string; tone: string };
  onSync: () => void;
}) {
  const [history, setHistory] = useState<
    Array<{ id: string; iniciado_at: string; origen: string; ok: boolean; creados: number; actualizados: number; cancelados: number; mensaje: string | null; errores: unknown[] }>
  >([]);

  useEffect(() => {
    if (!supabase || syncState.running) return;
    void supabase
      .from("calendario_sincronizaciones")
      .select("id, iniciado_at, origen, ok, creados, actualizados, cancelados, mensaje, errores")
      .order("iniciado_at", { ascending: false })
      .limit(6)
      .then(({ data }) => setHistory((data ?? []) as typeof history));
  }, [syncState.running]);

  const linked = !(syncState.tone === "warn" && syncState.text.includes("enlazado"));

  return (
    <div className="grid-two two-columns">
      <article className="table-card stack-md">
        <div className="section-title-row">
          <div>
            <p className="eyebrow">Sincronizacion automatica</p>
            <h2>{linked ? "Google Calendar enlazado" : "Enlazar Google Calendar"}</h2>
          </div>
          <span className={`status-pill ${linked ? "status-pill--ok" : "status-pill--warn"}`}>{linked ? "Activo" : "Pendiente"}</span>
        </div>
        <p className="muted">
          Los eventos del calendario de servicios se convierten en servicios de la agenda: al abrir esta pagina, con el boton y de
          forma programada. Si cambias la hora en Google, se actualiza aqui; si borras el evento, el servicio futuro se cancela.
          Lo que ya inicio o se completo no se toca.
        </p>
        <p className="muted">
          Escribe en la descripcion del evento <strong>Valor: 470.000</strong>, <strong>Conductor: Nombre</strong>,{" "}
          <strong>Placa: ABC123</strong> o <strong>Pasajeros: 12</strong> (una por linea) y se llenan solos al crear el servicio. Para un
          vehiculo subcontratado escribe <strong>Tercero: Nombre de la empresa</strong> y <strong>Pago tercero: 700.000</strong>.
        </p>
        <div className="action-row">
          <button className="primary-button" disabled={syncState.running || !linked} onClick={onSync} type="button">
            {syncState.running ? "Sincronizando..." : "Sincronizar ahora"}
          </button>
        </div>
        {!linked ? (
          <ol className="setup-steps">
            <li>En Google Calendar (computador) abre Configuracion del calendario de servicios.</li>
            <li>En “Integrar el calendario” copia la <strong>Direccion secreta en formato iCal</strong>.</li>
            <li>En Vercel → Settings → Environment Variables crea GOOGLE_CALENDAR_ICS_URL con esa direccion, mas SUPABASE_SERVICE_ROLE_KEY y CRON_SECRET.</li>
            <li>Vuelve a publicar el sistema (Redeploy).</li>
          </ol>
        ) : null}
      </article>
      <article className="table-card stack-md">
        <div>
          <p className="eyebrow">Historial</p>
          <h2>Ultimas sincronizaciones</h2>
        </div>
        {history.length === 0 ? <p className="muted">Aun no hay sincronizaciones registradas.</p> : null}
        {history.map((row) => (
          <div className="table-row compact" key={row.id}>
            <div>
              <strong>
                {new Date(row.iniciado_at).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })}
              </strong>
              <p className="muted">{row.mensaje ?? "En proceso"}</p>
              {row.errores?.length ? (
                <details className="sync-details">
                  <summary>{row.errores.length} evento(s) con error</summary>
                  <SyncErrorList errors={normalizeSyncErrors(row.errores)} />
                </details>
              ) : null}
            </div>
            <span className={`status-pill ${row.ok ? "status-pill--ok" : "status-pill--danger"}`}>
              {row.origen === "CRON" ? "Programada" : row.origen === "AUTOMATICA" ? "Automatica" : "Manual"}
            </span>
          </div>
        ))}
      </article>
      {linked ? <DayDiagnostic /> : null}
    </div>
  );
}

/** Puntualidad registrada por el conductor en cada parada. */
function ServiceStopLog({ serviceId }: { serviceId: string }) {
  const [rows, setRows] = useState<Array<{ id: string; parada_nombre: string; estado: string; registrado_at: string; hora_programada: string | null; minutos_diferencia: number | null }>>([]);

  useEffect(() => {
    async function load() {
      if (!supabase) return;
      const { data } = await supabase
        .from("servicio_parada_registros")
        .select("id, parada_nombre, estado, registrado_at, hora_programada, minutos_diferencia, orden")
        .eq("servicio_id", serviceId)
        .order("orden");
      setRows(data ?? []);
    }
    void load();
  }, [serviceId]);

  if (!rows.length) return null;
  return (
    <div className="stack-sm">
      <p className="eyebrow">Seguimiento de recogidas</p>
      {rows.map((row) => (
        <div className="table-row compact" key={row.id}>
          <div>
            <strong>{row.parada_nombre}</strong>
            <p className="muted">
              Programada {hhmm(row.hora_programada) || "-"} · Registrada{" "}
              {new Date(row.registrado_at).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" })}
            </p>
          </div>
          <div className="action-row">
            <StatusPill value={row.estado} />
            {row.minutos_diferencia !== null ? (
              <span className={`status-pill ${row.minutos_diferencia > 5 ? "status-pill--danger" : "status-pill--ok"}`}>
                {row.minutos_diferencia > 0 ? `+${row.minutos_diferencia}` : row.minutos_diferencia} min
              </span>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function CalendarImport({
  drivers,
  vehicles,
  onImported
}: {
  drivers: DriverOption[];
  vehicles: VehicleOption[];
  userDocument: string;
  onImported: (count: number) => void;
}) {
  const today = todayBogota();
  const [desde, setDesde] = useState(weekStartOf(today));
  const [hasta, setHasta] = useState(addDays(weekStartOf(today), 27));
  const [fileText, setFileText] = useState("");
  const [fileName, setFileName] = useState("");
  const [items, setItems] = useState<CalendarOccurrence[]>([]);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [defaultDriver, setDefaultDriver] = useState("");
  const [defaultVehicle, setDefaultVehicle] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function parse() {
      if (!fileText) return;
      try {
        const parsed = parseCalendarFile(fileText, desde, hasta).filter((item) => !item.cancelado);
        setItems(parsed);
        setError(parsed.length ? "" : "No hay eventos en el rango de fechas elegido.");
        let known = new Set<string>();
        if (supabase && parsed.length) {
          const keys = parsed.map((item) => item.importKey);
          for (let index = 0; index < keys.length; index += 150) {
            const { data } = await supabase
              .from("servicios")
              .select("google_event_uid")
              .in("google_event_uid", keys.slice(index, index + 150));
            (data ?? []).forEach((row) => known.add(row.google_event_uid as string));
          }
        }
        known = new Set(known);
        setExisting(known);
        setSelected(new Set(parsed.filter((item) => !known.has(item.importKey)).map((item) => item.importKey)));
      } catch (parseError) {
        setError(parseError instanceof Error ? parseError.message : "No fue posible leer el archivo.");
      }
    }
    void parse();
  }, [desde, fileText, hasta]);

  const importSelected = async () => {
    if (!supabase) return;
    const rows = items
      .filter((item) => selected.has(item.importKey))
      .map((item) => ({
        fecha: item.fecha,
        hora_inicio: item.horaInicio,
        hora_fin: item.horaFin,
        titulo: item.titulo.slice(0, 200),
        descripcion: item.descripcion || null,
        origen: item.ubicacion ? item.ubicacion.slice(0, 250) : null,
        conductor_id: defaultDriver || null,
        vehiculo_id: defaultVehicle || null,
        estado: "PROGRAMADO",
        origen_registro: "GOOGLE_CALENDAR",
        google_event_uid: item.importKey.slice(0, 300)
      }));
    if (!rows.length) return;
    setIsImporting(true);
    setError("");
    let imported = 0;
    const failures: string[] = [];
    // Se insertan uno a uno para que un cruce de horario no detenga el resto.
    for (const row of rows) {
      const { error: insertError } = await supabase
        .from("servicios")
        .upsert(row, { onConflict: "google_event_uid", ignoreDuplicates: true });
      if (insertError) {
        // Reintenta sin asignacion si el problema fue un cruce.
        if (/Cruce de horario/.test(insertError.message) && (row.conductor_id || row.vehiculo_id)) {
          const retry = await supabase
            .from("servicios")
            .upsert({ ...row, conductor_id: null, vehiculo_id: null }, { onConflict: "google_event_uid", ignoreDuplicates: true });
          if (!retry.error) {
            imported += 1;
            continue;
          }
        }
        failures.push(`${row.fecha} ${row.titulo}: ${friendlyDbError(insertError.message)}`);
      } else {
        imported += 1;
      }
    }
    setIsImporting(false);
    if (failures.length) setError(`No se importaron ${failures.length}: ${failures.slice(0, 3).join(" | ")}`);
    if (imported) onImported(imported);
  };

  return (
    <div className="stack-md">
      <article className="banner">
        <strong>Alternativa: importar un archivo .ics</strong>
        <p>
          Util para cargar otro calendario o meses anteriores. En Google Calendar (computador): Configuracion → Importar y exportar → Exportar. Se descarga un .zip con un
          archivo .ics por calendario; descomprimelo y carga aqui el del calendario de servicios. Al volver a importar,
          los eventos ya cargados se omiten automaticamente.
        </p>
      </article>

      <div className="form-grid">
        <label className="field">
          <span>Desde</span>
          <input onChange={(event) => setDesde(event.target.value)} type="date" value={desde} />
        </label>
        <label className="field">
          <span>Hasta</span>
          <input onChange={(event) => setHasta(event.target.value)} type="date" value={hasta} />
        </label>
        <div className="field">
          <span>Archivo .ics</span>
          <button className="secondary-button" onClick={() => inputRef.current?.click()} type="button">
            {fileName || "Seleccionar archivo"}
          </button>
          <input
            accept=".ics,text/calendar"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setFileName(file.name);
              setFileText(await file.text());
            }}
            ref={inputRef}
            type="file"
          />
        </div>
        <label className="field">
          <span>Conductor por defecto (opcional)</span>
          <select className="select-field" onChange={(event) => setDefaultDriver(event.target.value)} value={defaultDriver}>
            <option value="">Asignar despues</option>
            {drivers.map((driver) => (
              <option key={driver.id} value={driver.id}>
                {driver.nombre_completo}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Vehiculo por defecto (opcional)</span>
          <select className="select-field" onChange={(event) => setDefaultVehicle(event.target.value)} value={defaultVehicle}>
            <option value="">Asignar despues</option>
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicle.placa}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? <p className="admin-alert admin-alert--danger">{error}</p> : null}

      {items.length ? (
        <>
          <div className="action-row">
            <strong>{items.length} evento(s) encontrados</strong>
            <span className="muted">· {selected.size} seleccionados · {existing.size} ya existian</span>
            <span className="spacer" />
            <button
              className="ghost-button small-button"
              onClick={() => setSelected(new Set(items.filter((item) => !existing.has(item.importKey)).map((item) => item.importKey)))}
              type="button"
            >
              Seleccionar nuevos
            </button>
            <button className="ghost-button small-button" onClick={() => setSelected(new Set())} type="button">
              Ninguno
            </button>
          </div>
          <div className="import-list">
            {items.map((item) => {
              const duplicate = existing.has(item.importKey);
              return (
                <label className={duplicate ? "import-row is-duplicate" : "import-row"} key={item.importKey}>
                  <input
                    checked={selected.has(item.importKey)}
                    disabled={duplicate}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(item.importKey);
                      else next.delete(item.importKey);
                      setSelected(next);
                    }}
                    type="checkbox"
                  />
                  <span>
                    <strong>{formatShortDate(item.fecha)}</strong>
                    <br />
                    <span className="muted">
                      {item.todoElDia ? "Todo el dia" : `${item.horaInicio}${item.horaFin ? ` - ${item.horaFin}` : ""}`}
                    </span>
                  </span>
                  <span>
                    <strong>{item.titulo}</strong>
                    {item.ubicacion ? <span className="muted"> · {item.ubicacion}</span> : null}
                  </span>
                  {duplicate ? <span className="status-pill status-pill--muted">Ya importado</span> : <span className="status-pill status-pill--info">Nuevo</span>}
                </label>
              );
            })}
          </div>
          <div className="action-row">
            <button className="primary-button" disabled={isImporting || selected.size === 0} onClick={() => void importSelected()} type="button">
              {isImporting ? "Importando..." : `Importar ${selected.size} servicio(s)`}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
